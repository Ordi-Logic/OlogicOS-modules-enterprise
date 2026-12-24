// Description des tableaux : une entrée par type de ressource, regroupées en onglets.
export type Fmt = 'text' | 'age' | 'bytes' | 'bool' | 'list' | 'replicas' | 'status' | 'ready';
export interface Col { key: string; label?: string; fmt?: Fmt }
export interface ResDef { id: string; apiVersion: string; kind: string; namespaced: boolean; cols: Col[]; scale?: boolean; restart?: boolean; operator?: boolean; noYaml?: boolean }

const c = (key: string, fmt: Fmt = 'text', label = key): Col => ({ key, fmt, label });
const age = c('createdAt', 'age', 'age');
const w = (id: string, kind: string, o: Partial<ResDef> = {}): ResDef => ({ id, apiVersion: 'apps/v1', kind, namespaced: true, restart: true, cols: [c('ready', 'replicas'), c('images', 'list'), age], ...o });
const r = (id: string, kind: string, cols: Col[], o: Partial<ResDef> = {}): ResDef => ({ id, apiVersion: 'v1', kind, namespaced: true, cols: [...cols, age], ...o });

export const GROUPS: Record<string, ResDef[]> = {
  nodes: [
    r('nodes', 'Node', [c('ready', 'ready', 'status'), c('schedulable', 'bool'), c('roles', 'list'), c('version'), c('ip'), c('cpu'), c('memory', 'bytes')], { namespaced: false }),
    r('namespaces', 'Namespace', [c('status', 'status')], { namespaced: false }),
  ],
  workloads: [
    w('deployments', 'Deployment', { scale: true }), w('statefulsets', 'StatefulSet', { scale: true }), w('daemonsets', 'DaemonSet'),
    w('jobs', 'Job', { apiVersion: 'batch/v1', restart: false }),
    r('cronjobs', 'CronJob', [c('schedule'), c('suspended', 'bool'), c('lastRun', 'age')], { apiVersion: 'batch/v1' }),
  ],
  pods: [r('pods', 'Pod', [c('status', 'status'), c('ready'), c('restarts'), c('node'), c('ip')])],
  network: [
    r('services', 'Service', [c('type'), c('clusterIP'), c('external', 'list'), c('ports', 'list')]),
    r('ingresses', 'Ingress', [c('className'), c('hosts', 'list'), c('external', 'list'), c('tls', 'bool')], { apiVersion: 'networking.k8s.io/v1' }),
  ],
  config: [r('configmaps', 'ConfigMap', [c('keys', 'list')]), r('secrets', 'Secret', [c('type'), c('keys', 'list')], { operator: true })],
  storage: [
    r('persistentvolumeclaims', 'PersistentVolumeClaim', [c('status', 'status'), c('capacity'), c('storageClass'), c('volume')]),
    r('persistentvolumes', 'PersistentVolume', [c('status', 'status'), c('capacity'), c('storageClass'), c('claim'), c('reclaim')], { namespaced: false }),
    r('storageclasses', 'StorageClass', [c('provisioner'), c('reclaim'), c('isDefault', 'bool')], { apiVersion: 'storage.k8s.io/v1', namespaced: false }),
  ],
  events: [{ id: 'events', apiVersion: 'v1', kind: 'Event', namespaced: true, noYaml: true, cols: [c('type', 'status'), c('reason'), c('object'), c('message'), c('count'), c('lastSeen', 'age')] }],
};
