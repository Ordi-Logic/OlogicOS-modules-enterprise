// Validation stricte des entrées (listes blanches). Les erreurs exposées sont des codes, jamais de texte brut.
export class KubeError extends Error {
  /** `detail` : message de l'API Kubernetes, réservé aux réponses d'aperçu/application YAML (administrateur). */
  constructor(code, status, detail) { super(code); this.code = code; this.status = status; if (detail) this.detail = detail; }
}

export const MASK = '********';
const DNS = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;         // sous-domaine DNS (RFC 1123)
const LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;          // namespace, conteneur
const RELEASE = /^[a-z0-9]([-a-z0-9.]{0,51}[a-z0-9])?$/;       // Helm : 53 caractères max
const OBJECT = /^(?!\.{1,2}$)[A-Za-z0-9:._-]{1,253}$/;         // noms RBAC compris (`system:node`)
const API_VERSION = /^([a-z0-9]([-a-z0-9.]{0,200}[a-z0-9])?\/)?v[a-z0-9]{1,30}$/;
const KIND = /^[A-Z][A-Za-z0-9]{0,62}$/;
const CHART_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const CHART_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

const check = (re) => (v) => {
  if (typeof v !== 'string' || !re.test(v) || v.includes('..')) throw new KubeError('invalid_input');
  return v;
};
export const dnsName = check(DNS);
export const namespace = check(LABEL);
export const containerName = check(LABEL);
export const objectName = check(OBJECT);
export const releaseName = check(RELEASE);
export const apiVersion = check(API_VERSION);
export const kindName = check(KIND);
export const chartVersion = check(CHART_VERSION);

/** Chart : nom (avec `repo` https) ou référence `oci://`. Le téléchargement est fait par le cluster, pas par OlogicOS. */
export function chartSource({ chart, repo }) {
  if (typeof chart !== 'string') throw new KubeError('invalid_input');
  if (chart.startsWith('oci://')) {
    if (repo || !/^oci:\/\/[A-Za-z0-9][A-Za-z0-9.:-]{0,200}(\/[A-Za-z0-9._-]{1,128}){1,8}$/.test(chart) || chart.includes('..')) throw new KubeError('invalid_input');
    return { chart };
  }
  if (!CHART_NAME.test(chart) || chart.includes('..')) throw new KubeError('invalid_input');
  let u;
  try { u = new URL(repo); } catch { throw new KubeError('invalid_input'); }
  if (u.protocol !== 'https:' || u.username || u.password || String(repo).length > 500) throw new KubeError('invalid_input');
  return { chart, repo: String(repo) };
}

export function enumOf(v, list) {
  if (!list.includes(v)) throw new KubeError('invalid_input');
  return v;
}
export function int(v, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) throw new KubeError('invalid_input');
  return v;
}
export function clampInt(v, min, max, dflt) {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : dflt;
}
/** Confirmation explicite d'une suppression : le nom saisi doit être identique à la cible. */
export function confirmName(target, confirm) {
  if (confirm !== target) throw new KubeError('confirmation_required');
}

/** URL de l'API : https obligatoire, sans identifiants ni requête ; un préfixe de chemin est permis (proxy Rancher). */
export function apiUrlOf(v) {
  let u;
  try { u = new URL(String(v ?? '').trim()); } catch { throw new KubeError('invalid_target'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) throw new KubeError('invalid_target');
  return u.href.endsWith('/') ? u.href : `${u.href}/`;
}

/** Garde unique des écritures : tout sauf `readOnlyMode === false` est traité comme lecture seule. */
export function assertWritable(inst) {
  if (inst.config?.readOnlyMode !== false) throw new KubeError('read_only');
}
/** Instance privée d'un autre utilisateur : indiscernable d'une instance inexistante (les messages temps réel ne passent pas par le filtre HTTP). */
export function assertVisible(user, inst) {
  if (user?.role === 'admin' || inst.visibility !== 'private' || String(inst.ownerId ?? '') === String(user?.id ?? user?._id ?? '-')) return;
  throw new KubeError('NOT_FOUND', 404);
}
