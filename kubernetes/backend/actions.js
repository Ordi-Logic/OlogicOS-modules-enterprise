// Actions courantes sur le cluster. Registre unique (`ACTIONS`) partagé par les routes HTTP et les outils MCP.
import { createClient } from './client.js';
import { RESOURCES, pathOf, resolveKind } from './resources.js';
import * as H from './helm.js';
import { KubeError, apiVersion, assertWritable, confirmName, dnsName, enumOf, int, kindName, namespace, objectName } from './validate.js';
import { audited } from './state.js';

const SCALABLE = { Deployment: 'deployments', StatefulSet: 'statefulsets' };
const RESTARTABLE = { ...SCALABLE, DaemonSet: 'daemonsets' };
const PROTECTED_NAMESPACES = ['default', 'kube-system', 'kube-public', 'kube-node-lease'];
const EVICT_CONCURRENCY = 5;

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const n = i++; out[n] = await fn(items[n]); } }));
  return out;
}

const workload = (a, table) => pathOf(RESOURCES[table[enumOf(a.kind, Object.keys(table))]], namespace(a.namespace), dnsName(a.name));

/** Pods d'un nœud, triés comme `kubectl drain` : à évincer, ignorés (DaemonSet, statiques, terminés), bloquants sans `force`. */
export function planDrain(pods) {
  const plan = { evict: [], skipped: [], blockers: [] };
  for (const p of pods) {
    const ref = { namespace: p.metadata.namespace, name: p.metadata.name };
    const owner = (p.metadata.ownerReferences ?? []).find((o) => o.controller) ?? p.metadata.ownerReferences?.[0];
    if (owner?.kind === 'DaemonSet' || p.metadata.annotations?.['kubernetes.io/config.mirror'] || ['Succeeded', 'Failed'].includes(p.status?.phase)) { plan.skipped.push(ref); continue; }
    const reason = !owner ? 'unmanaged' : (p.spec?.volumes ?? []).some((v) => v.emptyDir) ? 'local_data' : null;
    if (reason) plan.blockers.push({ ...ref, reason });
    plan.evict.push(ref);
  }
  return plan;
}

async function node(c, a) {
  const name = dnsName(a.name);
  const action = enumOf(a.action, ['cordon', 'uncordon', 'drain']);
  if (a.force !== undefined && typeof a.force !== 'boolean') throw new KubeError('invalid_input');
  const path = pathOf(RESOURCES.nodes, undefined, name);
  let plan = null;
  if (action === 'drain') {
    plan = planDrain((await c.list(pathOf(RESOURCES.pods), { fieldSelector: `spec.nodeName=${name}` })).items);
    // Pods sans contrôleur (perdus) ou avec données locales (effacées) : rien n'est touché sans accord explicite.
    if (plan.blockers.length && a.force !== true) return { ok: false, node: name, action, needsForce: true, blockers: plan.blockers.slice(0, 50) };
  }
  await c.patch(path, { spec: { unschedulable: action === 'uncordon' ? null : true } });
  if (!plan) return { ok: true, node: name, action };
  const results = await mapLimit(plan.evict, EVICT_CONCURRENCY, async (p) => {
    try {
      await c.post(`${pathOf(RESOURCES.pods, p.namespace, p.name)}/eviction`, { apiVersion: 'policy/v1', kind: 'Eviction', metadata: { name: p.name, namespace: p.namespace } });
      return { ...p, ok: true };
    } catch (e) {
      if (e.code === 'NOT_FOUND') return { ...p, ok: true };
      return { ...p, ok: false, reason: e.code === 'too_many_requests' ? 'disruption_budget' : e.code ?? 'error' };
    }
  });
  const refused = results.filter((r) => !r.ok);
  return { ok: refused.length === 0, node: name, action, evicted: results.length - refused.length, skipped: plan.skipped.length, refused: refused.slice(0, 50).map(({ ok, ...r }) => r) };
}

const ref = (a) => [a.kind, a.namespace, a.name].filter((x) => typeof x === 'string').join('/').slice(0, 300);

export const ACTIONS = {
  scale: {
    target: ref,
    async run(c, a) {
      const replicas = int(a.replicas, 0, 1000);
      await c.patch(`${workload(a, SCALABLE)}/scale`, { spec: { replicas } });
      return { ok: true, replicas };
    },
  },
  restart: {
    target: ref,
    async run(c, a) {
      await c.patch(workload(a, RESTARTABLE), { spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } } });
      return { ok: true };
    },
  },
  delete_pod: {
    target: (a) => ref({ ...a, kind: 'Pod' }),
    async run(c, a) { await c.del(pathOf(RESOURCES.pods, namespace(a.namespace), dnsName(a.name))); return { ok: true }; },
  },
  node: { target: (a) => `Node/${a.name}:${a.action}`.slice(0, 300), run: node },
  delete_resource: {
    admin: true,
    target: ref,
    async run(c, a) {
      apiVersion(a.apiVersion); kindName(a.kind); objectName(a.name);
      confirmName(a.name, a.confirm);
      if (a.kind === 'Namespace' && PROTECTED_NAMESPACES.includes(a.name)) throw new KubeError('protected_namespace');
      const def = await resolveKind(c, a.apiVersion, a.kind);
      if (def.namespaced && !a.namespace) throw new KubeError('invalid_input');
      await c.del(pathOf(def, a.namespace, a.name), { apiVersion: 'v1', kind: 'DeleteOptions', propagationPolicy: 'Background' });
      return { ok: true };
    },
  },
  helm_install: { admin: true, target: (a) => `Helm/${a.namespace}/${a.name}`.slice(0, 300), run: H.install },
  helm_uninstall: { admin: true, target: (a) => `Helm/${a.namespace}/${a.name}`.slice(0, 300), run: H.uninstall },
  helm_rollback: { admin: true, target: (a) => `Helm/${a.namespace}/${a.name}@${a.revision}`.slice(0, 300), run: H.rollback },
};

/** Exécute une action auditée. `user` = { id, role } ; `role` absent (clé API) = jamais administrateur. */
export async function act(name, instance, ctx, args, user) {
  if (!Object.hasOwn(ACTIONS, name)) throw new KubeError('NOT_FOUND', 404);
  const def = ACTIONS[name];
  if (user?.role === 'viewer' || (def.admin && user?.role !== 'admin')) throw new KubeError('FORBIDDEN', 403);
  assertWritable(instance);
  const a = args ?? {};
  return audited(ctx, instance, name, def.target(a), user?.id, () => def.run(createClient(instance, ctx), a));
}
