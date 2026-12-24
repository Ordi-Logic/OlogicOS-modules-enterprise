// Lecture et application de manifestes. Écriture : Server-Side Apply (`apply`) ou remplacement d'un objet ouvert dans l'éditeur (`replace`),
// toujours précédée d'une simulation (`dryRun=All`) de TOUS les documents ; un seul échec et rien n'est écrit.
import { parseAllDocuments, stringify } from 'yaml';
import { createClient } from './client.js';
import { pathOf, resolveKind } from './resources.js';
import { KubeError, MASK, namespace, objectName } from './validate.js';

export const MAX_MANIFEST = 512 * 1024;
const MAX_DOCS = 50;
const MANAGER = 'ologicos';
const LAST_APPLIED = 'kubectl.kubernetes.io/last-applied-configuration';
const SENSITIVE = /pass(word|wd|phrase)?|secret|token|api_?key|private_?key|credential|connection_?string/i;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const maskValues = (o, only = () => true) => { if (isObj(o)) for (const k of Object.keys(o)) if (only(k)) o[k] = MASK; };
/** Variables d'environnement en clair (`name` sensible + `value`), où qu'elles soient dans l'objet. */
function maskEnv(v) {
  if (Array.isArray(v)) { for (const x of v) { if (isObj(x) && typeof x.name === 'string' && typeof x.value === 'string' && SENSITIVE.test(x.name)) x.value = MASK; maskEnv(x); } } else if (isObj(v)) Object.values(v).forEach(maskEnv);
}

/**
 * Objet prêt à afficher : bruit serveur retiré, Secrets toujours masqués sauf `reveal`.
 * `strict` (opérateur, IA) masque aussi les variables sensibles en clair et les valeurs des charts.
 */
export function present(o, { reveal = false, strict = true } = {}) {
  const c = structuredClone(o);
  if (c.metadata) {
    delete c.metadata.managedFields;
    if (c.metadata.annotations) { delete c.metadata.annotations[LAST_APPLIED]; if (!Object.keys(c.metadata.annotations).length) delete c.metadata.annotations; } // copie intégrale de l'objet, valeurs comprises
  }
  if (c.kind === 'Secret' && !reveal) { maskValues(c.data); maskValues(c.stringData); }
  if (strict) {
    maskEnv(c.spec);
    if (c.kind === 'ConfigMap') maskValues(c.data, (k) => SENSITIVE.test(k));
    if (c.kind === 'HelmChart' || c.kind === 'HelmChartConfig') { if (c.spec?.valuesContent) c.spec.valuesContent = MASK; maskValues(c.spec?.set); }
  }
  return c;
}

export async function readObject(client, { apiVersion, kind, namespace: ns, name }) {
  objectName(name);
  const def = await resolveKind(client, apiVersion, kind);
  if (def.namespaced && !ns) throw new KubeError('invalid_input');
  const o = await client.get(pathOf(def, ns, name));
  return { apiVersion, kind, ...o };
}
export async function readYaml(instance, ctx, ref, opts) {
  const o = present(await readObject(createClient(instance, ctx), ref), opts);
  delete o.status;
  return stringify(o, { lineWidth: 0 });
}

export function parseManifest(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_MANIFEST) throw new KubeError('manifest_invalid');
  if (text.includes(MASK)) throw new KubeError('manifest_masked'); // jamais écraser une vraie valeur par le masque
  let docs;
  try {
    docs = parseAllDocuments(text).map((d) => { if (d.errors.length) throw d.errors[0]; return d.toJS({ maxAliasCount: 50 }); });
  } catch (e) { throw new KubeError('manifest_invalid', 400, String(e.message ?? '').split('\n')[0].slice(0, 200)); }
  const items = docs.filter((d) => d !== null && d !== undefined).flatMap((d) => (d?.kind === 'List' && Array.isArray(d.items) ? d.items : [d]));
  if (!items.length || items.length > MAX_DOCS) throw new KubeError('manifest_invalid');
  for (const o of items) {
    if (!isObj(o) || !isObj(o.metadata) || typeof o.apiVersion !== 'string' || typeof o.kind !== 'string') throw new KubeError('manifest_invalid');
    objectName(o.metadata.name);
    if (o.metadata.namespace !== undefined) namespace(o.metadata.namespace);
    for (const k of ['managedFields', 'uid', 'creationTimestamp', 'generation', 'selfLink']) delete o.metadata[k];
    delete o.status;
  }
  // Namespaces et CRD d'abord : les autres documents en dépendent.
  const rank = (o) => (o.kind === 'Namespace' ? 0 : o.kind === 'CustomResourceDefinition' ? 1 : 2);
  return items.map((o, i) => ({ o, i })).sort((a, b) => rank(a.o) - rank(b.o) || a.i - b.i).map((x) => x.o);
}

const IGNORED = new Set(['metadata.managedFields', 'metadata.resourceVersion', 'metadata.generation', 'metadata.creationTimestamp', 'metadata.uid', 'status', `metadata.annotations.${LAST_APPLIED}`]);
/** Chemins modifiés entre deux objets : aucune valeur, donc sans fuite de Secret. */
export function diffPaths(a, b, path = '', out = []) {
  if (IGNORED.has(path) || out.length >= 50 || JSON.stringify(a) === JSON.stringify(b)) return out;
  if ((isObj(a) && isObj(b)) || (Array.isArray(a) && Array.isArray(b) && a.length === b.length)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diffPaths(a[k], b[k], path ? `${path}.${k}` : k, out);
  } else out.push(path);
  return out;
}

async function write(client, o, { mode, force, dryRun, defaultNamespace, cache }) {
  const def = await resolveKind(client, o.apiVersion, o.kind, cache);
  const ns = def.namespaced ? o.metadata.namespace ?? defaultNamespace : undefined;
  const body = structuredClone(o);
  if (ns) body.metadata.namespace = ns; else delete body.metadata.namespace;
  const path = pathOf(def, ns, o.metadata.name);
  const q = { fieldManager: MANAGER, ...(dryRun ? { dryRun: 'All' } : {}) };
  const live = dryRun ? await client.get(path).catch((e) => { if (e.code === 'NOT_FOUND') return null; throw e; }) : undefined;
  if (mode === 'replace') { if (force) delete body.metadata.resourceVersion; } else delete body.metadata.resourceVersion;
  const res = mode === 'replace' ? await client.put(path, body, q) : await client.patch(path, body, 'application/apply-patch+yaml', { ...q, ...(force ? { force: true } : {}) });
  return { live, res };
}

/** Un message d'API peut citer la valeur fautive : jamais relayé pour un Secret. */
const failure = (o, e) => ({ ok: false, error: e.code ?? 'error', ...(e.detail && o.kind !== 'Secret' ? { detail: e.detail.slice(0, 500) } : {}) });
const label = (o, ns) => ({ apiVersion: o.apiVersion, kind: o.kind, name: o.metadata.name, namespace: o.metadata.namespace ?? ns ?? null });

function normalize(input) {
  const docs = parseManifest(input.manifest);
  const mode = input.mode === 'replace' ? 'replace' : 'apply';
  if (mode === 'replace') {
    const t = input.target ?? {}; // l'éditeur modifie l'objet ouvert, pas un autre
    const o = docs[0];
    if (docs.length !== 1 || o.apiVersion !== t.apiVersion || o.kind !== t.kind || o.metadata.name !== t.name || (o.metadata.namespace ?? null) !== (t.namespace ?? null)) throw new KubeError('manifest_target_changed');
  }
  return { docs, mode, force: input.force === true, defaultNamespace: input.namespace ? namespace(input.namespace) : 'default' };
}

/** Simulation : pour chaque document, création / modification / inchangé et chemins touchés. Rien n'est écrit. */
export async function preview(client, input) {
  const { docs, ...opts } = normalize(input);
  const cache = new Map();
  const newNs = new Set(docs.filter((o) => o.kind === 'Namespace').map((o) => o.metadata.name));
  const newKinds = new Set(docs.filter((o) => o.kind === 'CustomResourceDefinition').map((o) => `${o.spec?.group}/${o.spec?.names?.kind}`));
  const items = [];
  for (const o of docs) {
    const base = label(o, opts.defaultNamespace);
    try {
      const { live, res } = await write(client, o, { ...opts, dryRun: true, cache });
      const changed = live ? diffPaths(live, res) : [];
      items.push({ ...base, ok: true, action: !live ? 'create' : changed.length ? 'update' : 'unchanged', changed });
    } catch (e) {
      // Dépend d'un namespace ou d'une CRD créés par ce même manifeste : non simulable avant leur création.
      const deferred = (e.code === 'NOT_FOUND' && newNs.has(base.namespace)) || (e.code === 'unknown_kind' && newKinds.has(`${o.apiVersion.split('/')[0]}/${o.kind}`));
      items.push(deferred ? { ...base, ok: true, action: 'deferred', changed: [] } : { ...base, ...failure(o, e) });
    }
  }
  return { ok: items.every((i) => i.ok), items };
}

/** Simulation puis application. S'arrête au premier échec ; `items` dit ce qui a été appliqué. */
export async function apply(client, input) {
  const plan = await preview(client, input);
  if (!plan.ok) return { ...plan, applied: 0 };
  const { docs, ...opts } = normalize(input);
  let cache = new Map();
  const items = [];
  for (const [i, o] of docs.entries()) {
    const base = { ...label(o, opts.defaultNamespace), action: plan.items[i].action, changed: plan.items[i].changed };
    for (let attempt = 0; ; attempt++) {
      try { await write(client, o, { ...opts, cache }); items.push({ ...base, ok: true }); break; } catch (e) {
        // CRD tout juste créée : l'API met un instant à la servir.
        if (base.action === 'deferred' && ['unknown_kind', 'NOT_FOUND'].includes(e.code) && attempt < 10) { cache = new Map(); await sleep(500); continue; }
        items.push({ ...base, ...failure(o, e) });
        return { ok: false, applied: items.length - 1, items };
      }
    }
  }
  return { ok: true, applied: items.length, items };
}
export const targetsOf = (r) => r.items.map((i) => [i.kind, i.namespace, i.name].filter(Boolean).join('/')).join(', ').slice(0, 300);
