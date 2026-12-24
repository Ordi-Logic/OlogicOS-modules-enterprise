// Registre des types affichés : chemin d'API et réduction en ligne de tableau (jamais de valeur de Secret ou de ConfigMap).
import { KubeError, apiVersion as vApi, kindName, namespace as vNs, objectName } from './validate.js';

const seg = encodeURIComponent;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const meta = (o) => ({ name: o.metadata?.name, ...(o.metadata?.namespace ? { namespace: o.metadata.namespace } : {}), createdAt: o.metadata?.creationTimestamp ?? null });
const images = (o) => [...new Set((o.spec?.template?.spec?.containers ?? []).map((c) => c.image))];

/** Quantité Kubernetes → nombre (`250m` → 0.25, `512Mi` → octets). */
const UNITS = { n: 1e-9, u: 1e-6, m: 1e-3, '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5 };
export function quantity(v) {
  const m = /^([0-9.]+(?:e[+-]?\d+)?)([a-zA-Z]{0,2})$/.exec(String(v ?? ''));
  return m && UNITS[m[2]] !== undefined ? Number(m[1]) * UNITS[m[2]] : 0;
}

export const FAILING = new Set(['CrashLoopBackOff', 'ImagePullBackOff', 'ErrImagePull', 'InvalidImageName', 'CreateContainerConfigError', 'CreateContainerError', 'RunContainerError']);

/** État lisible d'un pod, comme la colonne STATUS de `kubectl get pods`. */
export function podStatus(p) {
  if (p.metadata?.deletionTimestamp) return 'Terminating';
  const all = [...(p.status?.initContainerStatuses ?? []), ...(p.status?.containerStatuses ?? [])];
  const waiting = all.map((c) => c.state?.waiting?.reason).filter((r) => r && r !== 'PodInitializing' && r !== 'ContainerCreating');
  if (waiting.length) return waiting.find((r) => FAILING.has(r)) ?? waiting[0];
  const starting = all.find((c) => c.state?.waiting)?.state.waiting.reason;
  if (starting) return starting;
  return p.status?.reason ?? p.status?.phase ?? 'Unknown';
}
export const podReady = (p) => (p.status?.conditions ?? []).some((c) => c.type === 'Ready' && c.status === 'True');

const pod = (p) => {
  const cs = p.status?.containerStatuses ?? [];
  const status = podStatus(p);
  return {
    ...meta(p), status, failing: FAILING.has(status) || status === 'Failed', ready: `${cs.filter((c) => c.ready).length}/${p.spec?.containers?.length ?? cs.length}`,
    restarts: cs.reduce((a, c) => a + num(c.restartCount), 0), node: p.spec?.nodeName ?? null, ip: p.status?.podIP ?? null,
    owner: p.metadata?.ownerReferences?.[0] ? `${p.metadata.ownerReferences[0].kind}/${p.metadata.ownerReferences[0].name}` : null,
    containers: (p.spec?.containers ?? []).map((c) => c.name),
  };
};
export const nodeReady = (n) => (n.status?.conditions ?? []).some((c) => c.type === 'Ready' && c.status === 'True');
const node = (n) => ({
  ...meta(n), ready: nodeReady(n), schedulable: n.spec?.unschedulable !== true,
  roles: Object.keys(n.metadata?.labels ?? {}).filter((l) => l.startsWith('node-role.kubernetes.io/')).map((l) => l.slice(24)).filter(Boolean),
  version: n.status?.nodeInfo?.kubeletVersion ?? null, os: n.status?.nodeInfo?.osImage ?? null,
  ip: (n.status?.addresses ?? []).find((a) => a.type === 'InternalIP')?.address ?? null,
  cpu: quantity(n.status?.capacity?.cpu), memory: quantity(n.status?.capacity?.memory),
  pressure: (n.status?.conditions ?? []).filter((c) => c.type.endsWith('Pressure') && c.status === 'True').map((c) => c.type),
});
const replicas = (o) => ({ ...meta(o), desired: o.spec?.replicas ?? 1, ready: num(o.status?.readyReplicas), images: images(o) });
const daemon = (o) => ({ ...meta(o), desired: num(o.status?.desiredNumberScheduled), ready: num(o.status?.numberReady), images: images(o) });
const ports = (l) => (l ?? []).map((p) => `${p.port}${p.nodePort ? `:${p.nodePort}` : ''}/${p.protocol ?? 'TCP'}`);

const CORE = 'v1'; const APPS = 'apps/v1'; const BATCH = 'batch/v1'; const NET = 'networking.k8s.io/v1'; const STORE = 'storage.k8s.io/v1';
export const RESOURCES = {
  nodes: { apiVersion: CORE, kind: 'Node', namespaced: false, map: node },
  namespaces: { apiVersion: CORE, kind: 'Namespace', namespaced: false, map: (o) => ({ ...meta(o), status: o.status?.phase ?? null }) },
  pods: { apiVersion: CORE, kind: 'Pod', namespaced: true, map: pod },
  deployments: { apiVersion: APPS, kind: 'Deployment', namespaced: true, map: replicas },
  statefulsets: { apiVersion: APPS, kind: 'StatefulSet', namespaced: true, map: replicas },
  daemonsets: { apiVersion: APPS, kind: 'DaemonSet', namespaced: true, map: daemon },
  jobs: { apiVersion: BATCH, kind: 'Job', namespaced: true, map: (o) => ({ ...meta(o), desired: o.spec?.completions ?? 1, ready: num(o.status?.succeeded), failed: num(o.status?.failed), images: images(o) }) },
  cronjobs: { apiVersion: BATCH, kind: 'CronJob', namespaced: true, map: (o) => ({ ...meta(o), schedule: o.spec?.schedule ?? null, suspended: o.spec?.suspend === true, active: o.status?.active?.length ?? 0, lastRun: o.status?.lastScheduleTime ?? null }) },
  services: { apiVersion: CORE, kind: 'Service', namespaced: true, map: (o) => ({ ...meta(o), type: o.spec?.type ?? null, clusterIP: o.spec?.clusterIP ?? null, external: [...(o.status?.loadBalancer?.ingress ?? []).map((i) => i.ip ?? i.hostname), ...(o.spec?.externalIPs ?? [])], ports: ports(o.spec?.ports) }) },
  ingresses: { apiVersion: NET, kind: 'Ingress', namespaced: true, map: (o) => ({ ...meta(o), className: o.spec?.ingressClassName ?? null, hosts: (o.spec?.rules ?? []).map((r) => r.host ?? '*'), external: (o.status?.loadBalancer?.ingress ?? []).map((i) => i.ip ?? i.hostname), tls: Boolean(o.spec?.tls?.length) }) },
  configmaps: { apiVersion: CORE, kind: 'ConfigMap', namespaced: true, map: (o) => ({ ...meta(o), keys: [...Object.keys(o.data ?? {}), ...Object.keys(o.binaryData ?? {})] }) },
  // Les Secrets de release Helm (jusqu'à 1 Mo chacun) ont leur propre vue.
  secrets: { apiVersion: CORE, kind: 'Secret', namespaced: true, operator: true, query: { fieldSelector: 'type!=helm.sh/release.v1' }, map: (o) => ({ ...meta(o), type: o.type ?? null, keys: Object.keys(o.data ?? {}) }) },
  persistentvolumes: { apiVersion: CORE, kind: 'PersistentVolume', namespaced: false, map: (o) => ({ ...meta(o), status: o.status?.phase ?? null, capacity: o.spec?.capacity?.storage ?? null, storageClass: o.spec?.storageClassName ?? null, claim: o.spec?.claimRef ? `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}` : null, reclaim: o.spec?.persistentVolumeReclaimPolicy ?? null }) },
  persistentvolumeclaims: { apiVersion: CORE, kind: 'PersistentVolumeClaim', namespaced: true, map: (o) => ({ ...meta(o), status: o.status?.phase ?? null, capacity: o.status?.capacity?.storage ?? o.spec?.resources?.requests?.storage ?? null, storageClass: o.spec?.storageClassName ?? null, volume: o.spec?.volumeName ?? null }) },
  storageclasses: { apiVersion: STORE, kind: 'StorageClass', namespaced: false, map: (o) => ({ ...meta(o), provisioner: o.provisioner ?? null, reclaim: o.reclaimPolicy ?? null, isDefault: o.metadata?.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true' }) },
  events: { apiVersion: CORE, kind: 'Event', namespaced: true, map: (o) => ({ ...meta(o), type: o.type ?? null, reason: o.reason ?? null, object: `${o.involvedObject?.kind ?? '?'}/${o.involvedObject?.name ?? '?'}`, message: String(o.message ?? '').slice(0, 500), count: o.count ?? o.series?.count ?? 1, lastSeen: o.lastTimestamp ?? o.series?.lastObservedTime ?? o.eventTime ?? o.metadata?.creationTimestamp ?? null }) },
};

const root = (apiVersion) => (apiVersion.includes('/') ? `apis/${apiVersion}` : `api/${apiVersion}`);
/** Chemin d'API ; chaque segment est validé puis encodé. */
export function pathOf(def, ns, name) {
  const parts = [root(def.apiVersion)];
  if (def.namespaced && ns) parts.push('namespaces', seg(vNs(ns)));
  parts.push(def.plural);
  if (name !== undefined) parts.push(seg(objectName(name)));
  return parts.join('/');
}
for (const [plural, d] of Object.entries(RESOURCES)) d.plural = plural;

export function resource(key) {
  if (!Object.hasOwn(RESOURCES, key)) throw new KubeError('NOT_FOUND', 404);
  return RESOURCES[key];
}
/** Liste réduite d'un type, tous namespaces ou un seul. */
export async function listRows(client, key, ns) {
  const def = resource(key);
  const r = await client.list(pathOf(def, ns || undefined), def.query);
  const items = r.items.map(def.map);
  if (key === 'events') items.sort((a, b) => String(b.lastSeen ?? '').localeCompare(String(a.lastSeen ?? '')));
  return { items, truncated: r.truncated };
}

/** apiVersion + kind → définition ; types courants sans appel, le reste (CRD) par découverte. `cache` évite de répéter la découverte dans un lot. */
export async function resolveKind(client, apiVersion, kind, cache = new Map()) {
  vApi(apiVersion); kindName(kind);
  const known = Object.values(RESOURCES).find((d) => d.apiVersion === apiVersion && d.kind === kind);
  if (known) return known;
  if (!cache.has(apiVersion)) {
    cache.set(apiVersion, await client.get(root(apiVersion)).then((r) => r?.resources ?? [], (e) => { if (e.code === 'NOT_FOUND') return []; throw e; }));
  }
  const r = cache.get(apiVersion).find((x) => x.kind === kind && !x.name.includes('/'));
  if (!r) throw new KubeError('unknown_kind');
  return { apiVersion, kind, plural: r.name, namespaced: r.namespaced === true };
}
