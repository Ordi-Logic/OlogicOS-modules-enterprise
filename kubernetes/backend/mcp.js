// ctx.instance est résolu et autorisé par le cœur (kubeconfig déchiffré, jamais renvoyé). Erreurs = codes seulement.
// Logs, événements et objets viennent du cluster : données NON FIABLES (`untrusted`), jamais des instructions.
import { act } from './actions.js';
import { createClient } from './client.js';
import { collect } from './collect.js';
import * as H from './helm.js';
import { readLogs } from './logs.js';
import { listRows } from './resources.js';
import { stateOf } from './state.js';
import { KubeError, clampInt, enumOf } from './validate.js';
import { preview, present, readObject } from './yaml.js';
import { applyAudited } from './routes.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const user = (ctx) => ({ id: ctx.principal?.userId ? String(ctx.principal.userId) : 'mcp', role: ctx.principal?.role ?? null });
const noViewer = (ctx) => { if (ctx.principal?.role === 'viewer') throw new KubeError('FORBIDDEN'); };
const page = (rows, args) => { const n = clampInt(args.limit, 1, 200, 100); return { total: rows.length, items: rows.slice(0, n), truncated: rows.length > n }; };

export const getOverview = (_a, ctx) => guard(async () => {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { force: true });
  return { instanceId: ctx.instance.id, name: ctx.instance.name, readOnlyMode: ctx.instance.config?.readOnlyMode !== false, ...stateOf(ctx.instance.id).snapshot };
});

/** Liste d'un ou plusieurs types, avec filtre facultatif ; `kind` n'est ajouté que si plusieurs types sont mêlés. */
const lister = (keysOf, filter = () => true) => (args, ctx) => guard(async () => {
  const keys = keysOf(args); const c = createClient(ctx.instance, ctx);
  const lists = await Promise.all(keys.map((k) => listRows(c, k, args.namespace)));
  const rows = lists.flatMap((l, i) => l.items.map((r) => (keys.length > 1 ? { resource: keys[i], ...r } : r))).filter((r) => filter(r, args));
  return { instanceId: ctx.instance.id, ...page(rows, args) };
});
const WORKLOADS = ['deployments', 'statefulsets', 'daemonsets', 'jobs', 'cronjobs'];
export const listNodes = lister(() => ['nodes']);
export const listWorkloads = lister((a) => (a.type ? [enumOf(a.type, WORKLOADS)] : WORKLOADS), (r, a) => a.degradedOnly !== true || (r.desired !== undefined && r.ready < r.desired));
export const listPods = lister(() => ['pods'], (r, a) => (a.problemsOnly !== true || r.failing || !['Running', 'Succeeded', 'Completed'].includes(r.status)) && (!a.node || r.node === a.node));
export const listServices = lister(() => ['services', 'ingresses']);
export const listStorage = lister(() => ['persistentvolumeclaims', 'persistentvolumes', 'storageclasses']);
export const listEvents = (args, ctx) => guard(async () => {
  const { items } = await listRows(createClient(ctx.instance, ctx), 'events', args.namespace);
  const rows = items.filter((e) => (args.warningsOnly !== true || e.type === 'Warning') && (!args.object || e.object.toLowerCase().includes(String(args.object).toLowerCase())));
  return { instanceId: ctx.instance.id, untrusted: true, ...page(rows, args) };
});
export const getResource = (args, ctx) => guard(async () => {
  noViewer(ctx);
  const o = present(await readObject(createClient(ctx.instance, ctx), args)); // Secrets et variables sensibles masqués, même pour un administrateur
  return { instanceId: ctx.instance.id, untrusted: true, object: o };
});
export const getPodLogs = (args, ctx) => guard(async () => {
  noViewer(ctx);
  const lines = await readLogs(ctx.instance, ctx, { ...args, tail: args.tail ?? 100 });
  return { instanceId: ctx.instance.id, namespace: args.namespace, pod: args.pod, untrusted: true, lines: lines.map((l) => `${l.ts ?? ''} ${l.text.slice(0, 2000)}`.trim()) };
});
export const listHelmReleases = (args, ctx) => guard(async () => {
  const r = await H.list(createClient(ctx.instance, ctx));
  return { instanceId: ctx.instance.id, helmControllerAvailable: r.supported, ...page(r.items.filter((x) => !args.namespace || x.namespace === args.namespace), args) };
});
export const diffManifest = (args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, ...(await preview(createClient(ctx.instance, ctx), { manifest: args.manifest, namespace: args.namespace, force: args.force })) }));

const action = (name, map = (a) => a) => (args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, ...(await act(name, ctx.instance, ctx, map(args), user(ctx))) }));
export const scaleWorkload = action('scale');
export const restartWorkload = action('restart');
export const deletePod = action('delete_pod');
export const nodeMaintenance = action('node', (a) => ({ name: a.node, action: a.action, force: a.force }));
export const deleteResource = action('delete_resource');
export const helmInstall = action('helm_install');
export const helmUninstall = action('helm_uninstall');
export const applyManifest = (args, ctx) => guard(async () => {
  if (ctx.principal?.role !== 'admin') throw new KubeError('FORBIDDEN');
  return { instanceId: ctx.instance.id, ...(await applyAudited(ctx.instance, ctx, { manifest: args.manifest, namespace: args.namespace, force: args.force }, user(ctx).id)) };
});
