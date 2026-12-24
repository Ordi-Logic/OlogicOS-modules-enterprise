// Le module chargé par le vrai serveur : manifeste, routes, chiffrement du kubeconfig, visibilité des outils MCP selon le rôle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';

test('serveur réel : instance créée, secret masqué, droits, cible changée sans ressaisie', async () => {
  const repos = memoryRepos(); const pw = await hashPassword('correct-horse');
  for (const role of ['admin', 'viewer']) await repos.users.create({ email: `${role}@x.io`, passwordHash: pw, role });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: 'root-key-0123456789-abcdefghij', SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  app.license.canAddInstance = async () => ({ ok: true, limit: -1, current: 0, edition: 'enterprise', state: 'active' });
  try {
    const login = async (r) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${r}@x.io`, password: 'correct-horse' } })).json().accessToken}` });
    const admin = await login('admin'); const viewer = await login('viewer');
    const call = (method, url, headers, payload) => app.inject({ method, url, headers, payload });
    const kubeconfig = 'current-context: c\ncontexts: [{name: c, context: {cluster: k, user: u}}]\nclusters: [{name: k, cluster: {server: "https://127.0.0.1:1"}}]\nusers: [{name: u, user: {token: SECRET-TOKEN}}]\n';
    const made = await call('POST', '/api/instances', admin, { moduleId: 'kubernetes', name: 'k', config: { apiUrl: 'https://127.0.0.1:1', kubeconfig } });
    assert.equal(made.statusCode, 201, made.body); assert.ok(!made.body.includes('SECRET-TOKEN'));
    const { id } = made.json(); const base = `/api/modules/kubernetes/instances/${id}`;
    assert.ok(!JSON.stringify(await repos.instances.findById(id)).includes('SECRET-TOKEN')); // chiffré au repos

    const latest = await call('GET', `${base}/latest`, viewer);
    assert.deepEqual([latest.statusCode, latest.json().readOnlyMode], [200, true]);
    assert.equal((await call('GET', `${base}/r/secrets`, viewer)).statusCode, 403);
    assert.equal((await call('POST', `${base}/actions/restart`, admin, {})).json().message, 'read_only');
    const down = await call('GET', `${base}/r/pods`, admin);
    assert.deepEqual([down.statusCode, down.json().message], [502, 'CONNECT']);
    assert.equal((await call('PATCH', `/api/instances/${id}`, admin, { config: { apiUrl: 'https://evil.example' } })).statusCode, 400);
  } finally { await app.close(); }
});
