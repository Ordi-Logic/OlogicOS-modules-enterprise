import { readConfig } from './config.js';

// Routes sous /api/modules/ldap-server (JWT exigé par le cœur). Lecture des comptes et du journal : admin/operator.
const idParams = { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 64 } } } };
const SECRET_KEYS = ['bindPassword', 'privateKeyPem', 'passphrase'];

export async function createRoutes(ctx, runtime) {
  const { router } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };

  /** Instance du module (déchiffrée) ou 404. Jamais renvoyée telle quelle. */
  const instanceOf = async (id, reply) => {
    try { const inst = await ctx.getInstance(id); if (inst) return inst; } catch { /* 404 */ }
    reply.code(404).send({ error: 'NOT_FOUND' });
    return null;
  };

  router.get('/instances/:id/status', { ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    // Un viewer ne déclenche jamais l'ouverture d'un port (c'est le job `sync`).
    const st = runtime.get(inst.id) ?? (['admin', 'operator'].includes(req.currentUser?.role) ? await runtime.apply(inst) : null);
    if (!st) return { instanceId: String(inst.id), name: inst.name, state: 'unknown', issues: [], listening: { ldap: false, ldaps: false }, users: 0, groups: 0, connections: 0, recentFailures: 0 };
    runtime.health(st);
    return runtime.status(st);
  });

  router.get('/instances/:id/entries', { ...act, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    return runtime.entries(runtime.get(inst.id) ?? await runtime.apply(inst));
  });

  router.get('/instances/:id/client-settings', { ...act, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const st = runtime.get(inst.id) ?? await runtime.apply(inst);
    return { settings: runtime.clientSettings(st), certificatePem: runtime.certificate(st) };
  });

  router.get('/instances/:id/logs', {
    ...act, schema: { ...idParams, querystring: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer', minimum: 1, maximum: 500 }, ok: { type: 'boolean' } } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const rows = await runtime.logs(inst.id, { limit: req.query.limit ?? 100, ok: req.query.ok });
    return { logs: rows.map(({ _id, instanceId, ip, ...r }) => (req.currentUser?.role === 'admin' ? { ...r, ip } : r)) };
  });

  router.post('/instances/:id/apply', { ...act, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const st = await runtime.apply(inst, { force: true });
    runtime.health(st, { force: true });
    return runtime.status(st);
  });

  router.post('/instances/:id/self-signed', { ...admin, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    if (inst.config?.tlsSource === 'vault') return reply.code(400).send({ error: 'INVALID_INPUT' });
    const st = await runtime.apply(inst, { regenerateCert: true });
    runtime.health(st, { force: true });
    ctx.events.emit('ldap-server.operation', { action: 'self_signed', instanceId: String(inst.id) }, { instanceId: String(inst.id), persist: true });
    return runtime.status(st);
  });

  router.post('/check-config', {
    ...act, schema: { body: { type: 'object', additionalProperties: false, required: ['config'], properties: { instanceId: { type: 'string', maxLength: 64 }, config: { type: 'object' } } } },
  }, async (req, reply) => {
    const cfgIn = { ...req.body.config };
    for (const k of SECRET_KEYS) if (cfgIn[k] === '********') delete cfgIn[k];
    if (req.body.instanceId) {
      const inst = await instanceOf(req.body.instanceId, reply); if (!inst) return;
      for (const k of SECRET_KEYS) if (cfgIn[k] === undefined && inst.config[k] !== undefined) cfgIn[k] = inst.config[k];
    }
    const { cfg, errors } = readConfig(cfgIn);
    const problems = [...errors];
    if (!ctx.license?.hasFeature('ldap-server')) problems.push('LICENSE_REQUIRED');
    if (!errors.length) {
      const probe = req.body.instanceId ?? '__new__';
      for (const [suffix, port] of [['', cfg.port], [':tls', cfg.ldapsPort]]) {
        if (!port) continue;
        try { ctx.listeners.validateTcp(`${probe}${suffix}`, { port, bindAddress: cfg.bindAddress, handler: () => {} }); } catch (e) { problems.push(typeof e?.code === 'string' ? e.code : 'INVALID'); }
      }
    }
    return { ok: problems.length === 0, problems: [...new Set(problems)] };
  });
}
