import { act } from './actions.js';
import { loadManifest, saveBinding, listBindings, redeployInput } from './repository.js';
import { createClient } from './client.js';
import { collect } from './collect.js';
import * as H from './helm.js';
import { readLogs } from './logs.js';
import { listRows, resource } from './resources.js';
import { audited, stateOf } from './state.js';
import { KubeError, MASK, apiUrlOf, assertVisible, assertWritable } from './validate.js';
import { MAX_MANIFEST, apply, preview, readYaml, targetsOf } from './yaml.js';

const STATUS = { no_repository_link: 409, FORBIDDEN: 403, read_only: 403, NOT_FOUND: 404, conflict: 409, too_many_requests: 429 };
const UPSTREAM = /^(AUTH|CONNECT|TIMEOUT|TLS|PROTOCOL|TOO_LARGE|CLOSED|error|http_\d+)$/; // panne du cluster ; AUTH surtout pas en 401 (session OlogicOS)
export const toHttp = (e) => Object.assign(new Error(e.code ?? 'error'), { statusCode: STATUS[e.code] ?? (UPSTREAM.test(e.code) ? 502 : 400) });

const str = (maxLength) => ({ type: 'string', maxLength });
const params = { type: 'object', required: ['id'], properties: { id: str(64), resource: str(32), action: str(40), ns: str(63), name: str(253) } };
const obj = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const refProps = { apiVersion: str(253), kind: str(63), namespace: str(63), name: str(253) };
const repoRef = { source: str(100), repo: str(141), ref: str(200), path: str(300) };
const manifestBody = obj({ repository: obj(repoRef, ['source', 'repo', 'path']), manifest: str(MAX_MANIFEST), namespace: str(63), mode: { enum: ['apply', 'replace'] }, force: { type: 'boolean' }, target: { ...obj({ ...refProps, namespace: { type: ['string', 'null'], maxLength: 63 } }), nullable: true } }, ['manifest']);

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const operator = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const userOf = (req) => ({ id: req.currentUser && String(req.currentUser._id ?? req.currentUser.id), role: req.currentUser?.role });
  const guard = (fn) => async (req) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
    try { return await fn(inst, req); } catch (e) { if (e instanceof KubeError) throw toHttp(e); throw e; }
  };

  router.get('/instances/:id/latest', { schema: { params } }, guard(async (inst) => ({ instanceId: inst.id, readOnlyMode: inst.config?.readOnlyMode !== false, snapshot: stateOf(inst.id).snapshot })));
  router.post('/instances/:id/refresh', { schema: { params }, ...operator }, guard(async (inst) => {
    if (!inst.enabled) throw Object.assign(new Error('disabled'), { statusCode: 409 });
    await collect(inst, ctx, { force: true });
    return { snapshot: stateOf(inst.id).snapshot };
  }));

  router.post('/test-connection', { ...operator, schema: { body: obj({ instanceId: str(64), apiUrl: str(500), kubeconfig: str(256 * 1024), ignoreSslErrors: { type: 'boolean' } }) } }, async (req) => {
    const { instanceId, ...cfg } = req.body;
    try {
      if (!cfg.kubeconfig || cfg.kubeconfig === MASK) {
        if (!instanceId) throw new KubeError('kubeconfig_invalid');
        const stored = await getInstance(instanceId);
        assertVisible(userOf(req), stored);
        // Le kubeconfig enregistré n'est jamais envoyé vers une autre cible que la sienne.
        cfg.apiUrl ??= stored.config?.apiUrl;
        if (apiUrlOf(cfg.apiUrl) !== apiUrlOf(stored.config?.apiUrl)) throw new KubeError('kubeconfig_required');
        cfg.kubeconfig = stored.config?.kubeconfig;
        cfg.ignoreSslErrors ??= stored.config?.ignoreSslErrors;
      }
      const c = createClient({ config: cfg }, ctx, { timeoutMs: 10_000 });
      const version = await c.get('version');
      const nodes = await c.list('api/v1/nodes').then((r) => r.items.length, (e) => { if (e.code === 'FORBIDDEN') return null; throw e; });
      return { ok: true, version: version?.gitVersion ?? null, nodes, expiresAt: c.expiresAt };
    } catch (e) { if (!(e instanceof KubeError)) throw e; return { ok: false, error: e.code }; }
  });

  // Lectures à la demande : /instances/:id/r/:resource?namespace=
  router.get('/instances/:id/r/:resource', { schema: { params, querystring: obj({ namespace: str(63) }) } }, guard(async (inst, req) => {
    if (resource(req.params.resource).operator && !['admin', 'operator'].includes(req.currentUser?.role)) throw new KubeError('FORBIDDEN', 403);
    return listRows(createClient(inst, ctx), req.params.resource, req.query.namespace);
  }));
  router.get('/instances/:id/logs', { ...operator, schema: { params, querystring: obj({ namespace: str(63), pod: str(253), container: str(63), tail: { type: 'integer' }, previous: { type: 'boolean' } }, ['namespace', 'pod']) } },
    guard(async (inst, req) => ({ lines: await readLogs(inst, ctx, req.query) })));

  router.get('/instances/:id/yaml', { ...operator, schema: { params, querystring: obj({ ...refProps, reveal: { type: 'boolean' } }, ['apiVersion', 'kind', 'name']) } }, guard(async (inst, req) => {
    const user = userOf(req);
    const { reveal, ...ref } = req.query;
    const strict = user.role !== 'admin';
    if (!reveal) return { yaml: await readYaml(inst, ctx, ref, { strict }) };
    if (strict) throw new KubeError('FORBIDDEN', 403);
    return { yaml: await audited(ctx, inst, 'reveal_secret', [ref.kind, ref.namespace, ref.name].filter(Boolean).join('/'), user.id, () => readYaml(inst, ctx, ref, { reveal: true, strict: false })) };
  }));
  // Un manifeste refusé n'est pas une erreur HTTP : le détail (message de l'API) est destiné à l'administrateur qui l'a écrit.
  const manifest = (fn) => guard(async (inst, req) => {
    try { return await fn(inst, req); } catch (e) { if (e instanceof KubeError && /^manifest_/.test(e.code)) return { ok: false, error: e.code, detail: e.detail ?? null, items: [] }; throw e; }
  });
  const yamlOpts = { ...admin, bodyLimit: MAX_MANIFEST * 2, schema: { params, body: manifestBody } };
  router.post('/instances/:id/yaml/preview', yamlOpts, manifest((inst, req) => preview(createClient(inst, ctx), req.body)));
  router.post('/instances/:id/yaml/apply', yamlOpts, manifest(async (inst, req) => {
    // La liaison enregistrée est celle que le cœur autorise à cet appelant, vérifiée avant toute écriture.
    const linked = req.body.repository ? (await loadManifest(ctx, req.body.repository, req.currentUser)).repository : null;
    const result = await applyAudited(inst, ctx, req.body, userOf(req).id);
    if (result.ok && linked) await saveBinding(ctx, inst, linked, req.body.namespace);
    return result;
  }));
  router.get('/instances/:id/repository', { ...admin, schema: { params } }, guard(async (inst) => ({ bindings: await listBindings(ctx, inst) })));
  router.post('/instances/:id/repository/load', { ...admin, schema: { params, body: obj(repoRef, ['source', 'repo', 'path']) } }, guard((_inst, req) => loadManifest(ctx, req.body, req.currentUser)));
  router.post('/instances/:id/repository/redeploy', { ...admin, schema: { params, body: obj({ id: str(24) }, ['id']) } }, manifest(async (inst, req) => {
    const { repository, ...input } = await redeployInput(ctx, inst, req.body.id);
    const result = await applyAudited(inst, ctx, input, userOf(req).id);
    if (result.ok) await saveBinding(ctx, inst, repository, input.namespace);
    return result;
  }));

  router.get('/instances/:id/helm', { schema: { params } }, guard((inst) => H.list(createClient(inst, ctx))));
  router.get('/instances/:id/helm/:ns/:name', { ...operator, schema: { params, querystring: obj({ revision: { type: 'integer', minimum: 1 } }) } },
    guard((inst, req) => H.detail(createClient(inst, ctx), { namespace: req.params.ns, name: req.params.name, revision: req.query.revision }, { full: req.currentUser?.role === 'admin' })));

  // Mutations : POST /instances/:id/actions/:action { ...args } ; le rôle `admin` est exigé par action (voir ACTIONS).
  router.post('/instances/:id/actions/:action', { ...operator, schema: { params } }, guard((inst, req) => act(req.params.action, inst, ctx, req.body, userOf(req))));
}

/** Application auditée : cibles et résultat, jamais le contenu. */
export async function applyAudited(inst, ctx, input, userId) {
  assertWritable(inst);
  const r = await apply(createClient(inst, ctx), input);
  await audited(ctx, inst, 'apply_manifest', targetsOf(r), userId, async () => { if (!r.ok) throw new KubeError(r.applied ? 'partially_applied' : 'rejected'); }).catch(() => {});
  return r;
}
