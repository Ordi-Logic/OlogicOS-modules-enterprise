// Client de l'API Kubernetes : tout passe par ctx.connectors.rest / websocket (certificat client ou jeton du kubeconfig).
// Le kubeconfig est lu depuis la config déchiffrée à chaque création de client ; il n'est ni mémorisé ni journalisé.
import { parseKubeconfig } from './kubeconfig.js';
import { KubeError, apiUrlOf } from './validate.js';

const PAGE = 500;
const MAX_ITEMS = 10_000;
const MAX_BYTES = 32 * 1024 * 1024;

function codeOf(status) {
  if (status === 401) return 'AUTH';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'conflict';
  if (status === 429) return 'too_many_requests';
  if (status === 400 || status === 415 || status === 422) return 'invalid_request';
  return `http_${status}`;
}
const messageOf = (body) => {
  const m = typeof body === 'string' ? body : body?.message;
  return typeof m === 'string' ? m.slice(0, 1000) : undefined;
};

export function createClient(instance, ctx, { timeoutMs = 15_000 } = {}) {
  const cfg = instance.config ?? {};
  const kc = parseKubeconfig(cfg.kubeconfig);
  const baseUrl = apiUrlOf(cfg.apiUrl || kc.server);
  const tls = { insecure: cfg.ignoreSslErrors === true || kc.insecure, ...(kc.ca ? { ca: kc.ca } : {}), ...(kc.cert && kc.key ? { cert: kc.cert, key: kc.key } : {}) };
  const auth = kc.token ? { auth: { type: 'bearer', token: kc.token } } : {};

  async function request(method, path, { query, json, body, contentType, accept, responseType, maxBytes = MAX_BYTES, timeout } = {}) {
    let res;
    try {
      res = await ctx.connectors.rest.request({
        baseUrl, path, method, query, ...tls, ...auth, maxBytes, timeoutMs: timeout ?? timeoutMs, responseType,
        headers: { ...(contentType ? { 'content-type': contentType } : {}), ...(accept ? { accept } : {}) },
        ...(json !== undefined ? { json } : {}), ...(body !== undefined ? { body } : {}),
      });
    } catch (e) {
      throw new KubeError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
    if (!res.ok) throw new KubeError(codeOf(res.status), res.status, messageOf(res.body));
    return res.body ?? null;
  }

  return {
    baseUrl,
    expiresAt: kc.expiresAt,
    get: (path, query, o = {}) => request('GET', path, { ...o, query }),
    post: (path, json, query) => request('POST', path, { json, query }),
    put: (path, json, query) => request('PUT', path, { json, query }),
    patch: (path, json, contentType = 'application/merge-patch+json', query) => request('PATCH', path, { json, contentType, query }),
    del: (path, json, query) => request('DELETE', path, { json, query }),
    /** Liste paginée ; `truncated` si la borne d'objets est atteinte. */
    async list(path, query = {}, o = {}) {
      const items = [];
      let cont;
      do {
        const r = await request('GET', path, { ...o, query: { ...query, limit: PAGE, continue: cont } });
        items.push(...(r?.items ?? []));
        cont = r?.metadata?.continue || undefined;
      } while (cont && items.length < MAX_ITEMS);
      return { items, truncated: Boolean(cont) };
    },
    /** Flux de lignes (logs) : `{ lines }`. `idleMs` = silence toléré, `signal` arrête. */
    async stream(path, query, { signal, idleMs, maxBytes }) {
      let r;
      try { r = await ctx.connectors.rest.stream({ baseUrl, path, query, ...tls, ...auth, signal, timeoutMs: idleMs, maxBytes, headers: { accept: '*/*' } }); }
      catch (e) { throw new KubeError(e.code ?? 'CONNECT'); }
      if (!r.ok) throw new KubeError(codeOf(r.status), r.status);
      return r.lines;
    },
    /** WebSocket binaire (exec), sous-protocole `v4.channel.k8s.io`. */
    async socket(path, params) {
      const u = new URL(path, baseUrl);
      u.protocol = 'wss:';
      for (const [k, v] of params) u.searchParams.append(k, v);
      try {
        return await ctx.connectors.websocket.connect({
          url: u.href, ...tls, protocols: ['v4.channel.k8s.io'], raw: true, pingIntervalMs: 30_000,
          headers: kc.token ? { authorization: `Bearer ${kc.token}` } : {},
        });
      } catch (e) { throw new KubeError(e.code ?? 'CONNECT'); }
    },
  };
}
