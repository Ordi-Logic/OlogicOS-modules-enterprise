// Helm sans binaire : releases lues dans les Secrets `helm.sh/release.v1`, écritures par la ressource `HelmChart`
// (contrôleur Helm intégré à k3s/RKE2). Une release posée par `helm` en ligne de commande reste en lecture seule.
import { gunzipSync } from 'node:zlib';
import { parse, stringify } from 'yaml';
import { KubeError, MASK, chartSource, chartVersion, confirmName, int, namespace, releaseName } from './validate.js';
import { mapLimit } from './actions.js';

const CHARTS = 'apis/helm.cattle.io/v1/namespaces/kube-system/helmcharts';
const META_ONLY = 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1';
const MAX_RELEASES = 200;
const MAX_INFLATED = 32 * 1024 * 1024;
const secretsPath = (ns) => (ns ? `api/v1/namespaces/${encodeURIComponent(ns)}/secrets` : 'api/v1/secrets');

/** Contenu d'un Secret de release : base64 (Kubernetes) → base64 (Helm) → gzip → JSON. */
export function decodeRelease(data) {
  try {
    let buf = Buffer.from(Buffer.from(String(data), 'base64').toString('latin1'), 'base64');
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf, { maxOutputLength: MAX_INFLATED });
    return JSON.parse(buf.toString('utf8'));
  } catch { throw new KubeError('helm_release_unreadable'); }
}

/** HelmChart du cluster ; `null` si le contrôleur Helm (k3s/RKE2) est absent. */
async function charts(c) {
  try { return (await c.list('apis/helm.cattle.io/v1/helmcharts')).items; } catch (e) { if (e.code === 'NOT_FOUND') return null; throw e; }
}
const targetNs = (h) => h.spec?.targetNamespace || h.metadata.namespace;
/** Addons livrés avec k3s/RKE2 (Traefik…) : rétablis au redémarrage du serveur, donc non modifiables ici. */
const isAddon = (h) => /Kind=Addon/.test(h.metadata?.annotations?.['objectset.rio.cattle.io/owner-gvk'] ?? '');
const managedBy = (h) => (!h ? 'helm' : isAddon(h) ? 'addon' : h.metadata.namespace === 'kube-system' ? 'helmchart' : 'other');

async function revisions(c, ns, name) {
  const r = await c.list(secretsPath(ns), { labelSelector: `owner=helm${name ? `,name=${name}` : ''}` }, { accept: META_ONLY });
  return r.items.map((s) => ({ secret: s.metadata.name, namespace: s.metadata.namespace, name: s.metadata.labels?.name, revision: Number(s.metadata.labels?.version), status: s.metadata.labels?.status ?? null, updatedAt: Number(s.metadata.labels?.modifiedAt) * 1000 || Date.parse(s.metadata.creationTimestamp) || null }))
    .filter((x) => x.name && x.namespace && Number.isInteger(x.revision)).sort((a, b) => b.revision - a.revision);
}
const load = async (c, rev) => decodeRelease((await c.get(`${secretsPath(rev.namespace)}/${encodeURIComponent(rev.secret)}`)).data?.release);
const chartOf = (rel) => ({ chart: rel.chart?.metadata?.name ?? null, version: rel.chart?.metadata?.version ?? null, appVersion: rel.chart?.metadata?.appVersion ?? null });

export async function list(c) {
  const [all, hc] = await Promise.all([revisions(c), charts(c)]);
  const latest = new Map();
  for (const r of all) { const k = `${r.namespace}/${r.name}`; if (!latest.has(k)) latest.set(k, r); }
  const items = await mapLimit([...latest.values()].slice(0, MAX_RELEASES), 5, async (r) => {
    const info = await load(c, r).then(chartOf, () => ({ chart: null, version: null, appVersion: null }));
    const h = hc?.find((x) => x.metadata.name === r.name && targetNs(x) === r.namespace);
    return { namespace: r.namespace, name: r.name, revision: r.revision, status: r.status, updatedAt: r.updatedAt, ...info, managedBy: managedBy(h) };
  });
  // Installation demandée mais pas encore faite (ou en échec) : pas de Secret de release.
  for (const h of hc ?? []) {
    if (latest.has(`${targetNs(h)}/${h.metadata.name}`)) continue;
    items.push({ namespace: targetNs(h), name: h.metadata.name, revision: null, status: 'pending', updatedAt: Date.parse(h.metadata.creationTimestamp) || null, chart: h.spec?.chart ?? null, version: h.spec?.version ?? null, appVersion: null, managedBy: managedBy(h) });
  }
  items.sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
  return { supported: hc !== null, items, truncated: latest.size > MAX_RELEASES };
}

/** Historique d'une release ; valeurs et manifeste (mots de passe possibles) seulement avec `full` (administrateur). */
export async function detail(c, { namespace: ns, name, revision }, { full = false } = {}) {
  namespace(ns); releaseName(name);
  const revs = await revisions(c, ns, name);
  const h = (await charts(c))?.find((x) => x.metadata.name === name && targetNs(x) === ns);
  const rev = revision ? revs.find((r) => r.revision === revision) : revs[0];
  if (!rev && (revision || !h)) throw new KubeError('NOT_FOUND', 404);
  const rel = rev ? await load(c, rev) : null;
  return {
    namespace: ns, name, managedBy: managedBy(h), history: revs.map(({ revision: n, status, updatedAt }) => ({ revision: n, status, updatedAt })),
    ...(rel ? { revision: rev.revision, ...chartOf(rel), notes: full ? String(rel.info?.notes ?? '').slice(0, 20_000) : null } : { revision: null, chart: h.spec?.chart ?? null, version: h.spec?.version ?? null, appVersion: null, notes: null }),
    repo: h?.spec?.repo ?? null, source: h?.spec?.chart ?? null, job: h?.status?.jobName ? `${h.metadata.namespace}/${h.status.jobName}` : null,
    ...(full ? { values: rel ? (rel.config && Object.keys(rel.config).length ? stringify(rel.config) : '') : h.spec?.valuesContent ?? '', manifest: String(rel?.manifest ?? '').slice(0, 512 * 1024) } : {}),
  };
}

/** HelmChart modifiable de cette release, ou `null` s'il n'existe pas encore. */
async function owned(c, ns, name) {
  const hc = await charts(c);
  if (hc === null) throw new KubeError('helm_unsupported');
  const h = hc.find((x) => x.metadata.name === name && targetNs(x) === ns);
  if (h) { if (managedBy(h) !== 'helmchart') throw new KubeError(managedBy(h) === 'addon' ? 'helm_addon' : 'helm_not_managed'); return h; }
  // Même nom dans kube-system pour un autre namespace : l'écraser déplacerait une release existante.
  if (hc.some((x) => x.metadata.namespace === 'kube-system' && x.metadata.name === name)) throw new KubeError('helm_name_taken');
  return null;
}

export async function install(c, a) {
  const ns = namespace(a.namespace); const name = releaseName(a.name);
  const src = chartSource(a);
  const version = a.version ? chartVersion(a.version) : undefined;
  let values;
  if (a.values !== undefined && a.values !== '') {
    if (typeof a.values !== 'string' || a.values.length > 256 * 1024) throw new KubeError('invalid_input');
    if (a.values.includes(MASK)) throw new KubeError('manifest_masked');
    let v; try { v = parse(a.values, { maxAliasCount: 50 }); } catch { throw new KubeError('values_invalid'); }
    if (v !== null && (typeof v !== 'object' || Array.isArray(v))) throw new KubeError('values_invalid');
    if (v !== null) values = a.values;
  }
  const h = await owned(c, ns, name);
  if (!h && (await revisions(c, ns, name)).length) throw new KubeError('helm_not_managed');
  const spec = { ...src, targetNamespace: ns, createNamespace: true, ...(version ? { version } : {}), ...(values ? { valuesContent: values } : {}) };
  if (h) {
    // Champs vidés explicitement (merge-patch) ; les autres réglages du HelmChart sont conservés.
    await c.patch(`${CHARTS}/${encodeURIComponent(name)}`, { spec: { repo: null, version: null, valuesContent: null, ...spec } });
  } else {
    await c.post(CHARTS, { apiVersion: 'helm.cattle.io/v1', kind: 'HelmChart', metadata: { name, namespace: 'kube-system', labels: { 'app.kubernetes.io/managed-by': 'ologicos' } }, spec });
  }
  return { ok: true, namespace: ns, name, action: h ? 'upgrade' : 'install' };
}

export async function uninstall(c, a) {
  const ns = namespace(a.namespace); const name = releaseName(a.name);
  confirmName(name, a.confirm);
  if (!(await owned(c, ns, name))) throw new KubeError('helm_not_managed');
  await c.del(`${CHARTS}/${encodeURIComponent(name)}`); // le finaliseur du contrôleur lance `helm uninstall`
  return { ok: true };
}

/** Réapplique version et valeurs d'une révision passée (crée une nouvelle révision, comme `helm rollback`). */
export async function rollback(c, a) {
  const ns = namespace(a.namespace); const name = releaseName(a.name);
  const revision = int(a.revision, 1, 1_000_000);
  if (!(await owned(c, ns, name))) throw new KubeError('helm_not_managed');
  const rev = (await revisions(c, ns, name)).find((r) => r.revision === revision);
  if (!rev) throw new KubeError('NOT_FOUND', 404);
  const rel = await load(c, rev);
  const version = chartOf(rel).version;
  if (!version) throw new KubeError('helm_release_unreadable');
  const values = rel.config && Object.keys(rel.config).length ? stringify(rel.config) : null;
  await c.patch(`${CHARTS}/${encodeURIComponent(name)}`, { spec: { version, valuesContent: values } });
  return { ok: true, revision, version };
}
