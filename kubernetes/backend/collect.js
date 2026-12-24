import { createClient } from './client.js';
import { FAILING, RESOURCES, nodeReady, pathOf, podReady, podStatus, quantity } from './resources.js';
import { stateOf } from './state.js';

const MAX_EVENTS = 10; // par type et par collecte : la perte d'un nœud ne doit pas inonder le bus
const DAY = 86_400_000;
const pct = (used, total) => (total > 0 ? Math.round((used / total) * 1000) / 10 : null);

/** Lecture tolérante : un droit manquant (compte limité) rend `null`, une panne remonte. */
const optional = (p, codes = ['FORBIDDEN']) => p.catch((e) => { if (codes.includes(e.code)) return null; throw e; });

export function summarize({ version, nodes, pods, workloads, metrics, expiresAt }) {
  const usage = new Map((metrics?.items ?? []).map((m) => [m.metadata?.name, m.usage]));
  const nodeRows = (nodes?.items ?? []).map((n) => {
    const row = RESOURCES.nodes.map(n);
    const u = usage.get(row.name);
    return { name: row.name, ready: nodeReady(n), schedulable: row.schedulable, roles: row.roles, pressure: row.pressure, cpuPct: u ? pct(quantity(u.cpu), row.cpu) : null, memPct: u ? pct(quantity(u.memory), row.memory) : null, cpu: row.cpu, memory: row.memory, cpuUsed: u ? quantity(u.cpu) : null, memUsed: u ? quantity(u.memory) : null };
  });
  const sum = (k) => nodeRows.reduce((a, n) => a + (n[k] ?? 0), 0);
  const phases = {};
  const failing = [];
  for (const p of pods?.items ?? []) {
    const s = p.status?.phase ?? 'Unknown';
    phases[s] = (phases[s] ?? 0) + 1;
    const st = podStatus(p);
    if (FAILING.has(st)) failing.push({ namespace: p.metadata.namespace, name: p.metadata.name, reason: st });
  }
  const all = [];
  for (const [key, list] of Object.entries(workloads)) for (const o of list?.items ?? []) { const r = RESOURCES[key].map(o); all.push({ kind: RESOURCES[key].kind, namespace: r.namespace, name: r.name, desired: r.desired, ready: r.ready }); }
  const degraded = all.filter((w) => w.ready < w.desired);
  const hasUsage = nodeRows.some((n) => n.cpuUsed !== null);
  return {
    status: nodeRows.some((n) => !n.ready) || degraded.length || failing.length ? 'degraded' : 'ok',
    version: version?.gitVersion ?? null,
    nodes: { total: nodeRows.length, ready: nodeRows.filter((n) => n.ready).length, items: nodeRows.slice(0, 200) },
    pods: { total: pods?.items.length ?? 0, phases, failing: failing.slice(0, 50), failingCount: failing.length },
    workloads: { total: all.length, degraded: degraded.slice(0, 50), degradedCount: degraded.length },
    usage: hasUsage ? { cpuPct: pct(sum('cpuUsed'), sum('cpu')), memPct: pct(sum('memUsed'), sum('memory')) } : null,
    credentialExpiresAt: expiresAt,
    partial: nodes === null || pods === null,
  };
}

function emitTransitions(ctx, inst, snap, raw, st) {
  const ev = (name, data, severity) => ctx.events.emit(`kubernetes.${name}`, data, { instanceId: inst.id, severity });
  const capped = (list, fn) => list.slice(0, MAX_EVENTS).forEach(fn);

  if (raw.nodes) {
    const down = new Set(snap.nodes.items.filter((n) => !n.ready).map((n) => n.name));
    const present = new Set(snap.nodes.items.map((n) => n.name));
    capped([...down].filter((n) => !st.nodesDown.has(n)), (node) => ev('node_not_ready', { node }, 'critical'));
    capped([...st.nodesDown].filter((n) => !down.has(n) && present.has(n)), (node) => ev('node_recovered', { node }, 'info'));
    st.nodesDown = down;
  }
  if (raw.pods) {
    // Un pod en CrashLoopBackOff repasse brièvement par Running : il n'est « sorti » que prêt, ou disparu.
    const byKey = new Map(raw.pods.items.map((p) => [`${p.metadata.namespace}/${p.metadata.name}`, p]));
    for (const k of st.podsFailing) { const p = byKey.get(k); if (!p || (podReady(p) && !FAILING.has(podStatus(p)))) st.podsFailing.delete(k); }
    const fresh = [...byKey].filter(([k, p]) => FAILING.has(podStatus(p)) && !st.podsFailing.has(k));
    capped(fresh, ([, p]) => ev('pod_failing', { namespace: p.metadata.namespace, pod: p.metadata.name, reason: podStatus(p) }, 'warning'));
    for (const [k] of fresh) st.podsFailing.add(k);
  }
  // Deux collectes de suite : un déploiement en cours de mise à jour n'est pas une panne.
  const next = new Map();
  for (const w of snap.workloads.degraded) { const k = `${w.kind}/${w.namespace}/${w.name}`; next.set(k, (st.degraded.get(k) ?? 0) + 1); }
  capped(snap.workloads.degraded.filter((w) => next.get(`${w.kind}/${w.namespace}/${w.name}`) === 2), (w) => ev('workload_degraded', w, 'warning'));
  st.degraded = next;

  const days = snap.credentialExpiresAt ? Math.floor((snap.credentialExpiresAt - Date.now()) / DAY) : null;
  const soon = days !== null && days <= (Number(inst.config?.certWarnDays) || 30);
  if (soon && !st.certWarned) ev('credential_expiring', { days }, 'warning');
  st.certWarned = soon;
}

export async function collect(instance, ctx, { force = false } = {}) {
  const st = stateOf(instance.id);
  const every = Math.max(10, Number(instance.config?.pollingIntervalSec) || 30) * 1000;
  if (!force && Date.now() - st.lastAt < every - 500) return { status: 'unknown', skipped: true };
  st.lastAt = Date.now();
  let snap; let raw;
  try {
    const c = createClient(instance, ctx);
    const version = await c.get('version'); // premier appel seul : cible injoignable = un seul délai d'attente
    const list = (key) => optional(c.list(pathOf(RESOURCES[key])));
    const [nodes, pods, deployments, statefulsets, daemonsets, metrics] = await Promise.all([
      list('nodes'), list('pods'), list('deployments'), list('statefulsets'), list('daemonsets'),
      optional(c.list('apis/metrics.k8s.io/v1beta1/nodes'), ['FORBIDDEN', 'NOT_FOUND', 'http_503']), // metrics-server absent ou en démarrage
    ]);
    raw = { nodes, pods };
    snap = { ...summarize({ version, nodes, pods, workloads: { deployments, statefulsets, daemonsets }, metrics, expiresAt: c.expiresAt }), at: Date.now() };
  } catch (e) {
    const code = e.code ?? 'CONNECT';
    if (st.prevStatus !== 'down') ctx.events.emit('kubernetes.down', { error: code }, { instanceId: instance.id, severity: 'critical' });
    st.prevStatus = 'down';
    st.snapshot = { status: 'down', error: code, at: Date.now() };
    return { status: 'down', error: code };
  }
  if (st.prevStatus === 'down') ctx.events.emit('kubernetes.recovered', {}, { instanceId: instance.id, severity: 'info' });
  emitTransitions(ctx, instance, snap, raw, st);
  st.prevStatus = snap.status;
  st.snapshot = snap;
  ctx.events.emit('kubernetes.metrics', { status: snap.status, nodesReady: snap.nodes.ready, nodesTotal: snap.nodes.total, pods: snap.pods.total, podsFailing: snap.pods.failingCount, cpuPct: snap.usage?.cpuPct ?? null, memPct: snap.usage?.memPct ?? null }, { instanceId: instance.id, severity: 'info' });
  return { status: snap.status };
}
