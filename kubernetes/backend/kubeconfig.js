// Lecture d'un kubeconfig collé (contexte courant). Tout reste en mémoire : ni fichier temporaire, ni exécution de plugin.
import { X509Certificate } from 'node:crypto';
import { parse } from 'yaml';
import { KubeError } from './validate.js';

const MAX = 256 * 1024;
const fail = (code) => { throw new KubeError(code); };
const b64 = (v) => {
  const s = Buffer.from(String(v), 'base64').toString('utf8');
  if (!s.includes('-----BEGIN ')) fail('kubeconfig_invalid');
  return s;
};
const named = (list, name, key) => (Array.isArray(list) ? list.find((x) => x?.name === name)?.[key] : null) ?? null;

/** → { server, ca, cert, key, token, insecure, context, expiresAt } ; refuse plugins `exec` et chemins de fichiers. */
export function parseKubeconfig(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX) fail('kubeconfig_invalid');
  let doc;
  try { doc = parse(text, { maxAliasCount: 20 }); } catch { fail('kubeconfig_invalid'); }
  if (!doc || typeof doc !== 'object') fail('kubeconfig_invalid');
  const name = doc['current-context'] || (doc.contexts?.length === 1 ? doc.contexts[0]?.name : null);
  const context = named(doc.contexts, name, 'context');
  const cluster = context && named(doc.clusters, context.cluster, 'cluster');
  const user = context && named(doc.users, context.user, 'user');
  if (!cluster || !user) fail('kubeconfig_context');
  if (user.exec || user['auth-provider']) fail('kubeconfig_exec');
  if (cluster['certificate-authority'] || user['client-certificate'] || user['client-key'] || user.tokenFile) fail('kubeconfig_files');

  const ca = cluster['certificate-authority-data'] ? b64(cluster['certificate-authority-data']) : null;
  const cert = user['client-certificate-data'] ? b64(user['client-certificate-data']) : null;
  const key = user['client-key-data'] ? b64(user['client-key-data']) : null;
  const token = typeof user.token === 'string' && user.token.trim() ? user.token.trim() : null;
  if (!token && !(cert && key)) fail('kubeconfig_no_auth');
  if (token && !/^[\x21-\x7e]+$/.test(token)) fail('kubeconfig_invalid');
  return {
    server: typeof cluster.server === 'string' ? cluster.server : null, context: String(name),
    ca, cert, key, token, insecure: cluster['insecure-skip-tls-verify'] === true,
    expiresAt: expiryOf({ cert, token }),
  };
}

/** Échéance (ms) du certificat client, sinon du jeton JWT ; `null` si inconnue. */
export function expiryOf({ cert, token }) {
  try {
    if (cert) return Date.parse(new X509Certificate(cert).validTo) || null;
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return Number.isFinite(claims.exp) ? claims.exp * 1000 : null;
  } catch { return null; }
}
