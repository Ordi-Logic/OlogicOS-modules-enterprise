// Module kubernetes : vrais connecteurs du cœur contre un faux serveur d'API en mTLS (REST, flux de logs, exec WebSocket).
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import Fastify from 'fastify';
import { parse, stringify } from 'yaml';
import { WebSocketServer } from 'ws';
import { createConnectors } from '../../../core/backend/src/connectors/index.js';
import { parseKubeconfig } from '../backend/kubeconfig.js';
import { act, planDrain } from '../backend/actions.js';
import { collect } from '../backend/collect.js';
import { createClient } from '../backend/client.js';
import * as H from '../backend/helm.js';
import * as Y from '../backend/yaml.js';
import * as mcp from '../backend/mcp.js';
import { listRows, quantity, podStatus } from '../backend/resources.js';
import { registerLogStreams } from '../backend/logs.js';
import { registerExec } from '../backend/exec.js';
import { applyAudited, createRoutes, toHttp } from '../backend/routes.js';
import { forget, stateOf } from '../backend/state.js';
import * as V from '../backend/validate.js';

const manifest = JSON.parse(fs.readFileSync(new URL('../module.json', import.meta.url), 'utf8'));
const b64 = (s) => Buffer.from(s).toString('base64');
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const code = (p) => Promise.resolve().then(() => p).then(() => 'no-error', (e) => e.code ?? e.message);

let dir; let server; let wss; let url; let cert; let key; let connectors;
const calls = []; let routes = {}; let execSeen = [];

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ologicos-k8s-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/k.pem`, '-out', `${dir}/c.pem`, '-days', '10', '-subj', '/CN=admin', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  cert = fs.readFileSync(`${dir}/c.pem`, 'utf8'); key = fs.readFileSync(`${dir}/k.pem`, 'utf8');
  server = https.createServer({ key, cert, ca: cert, requestCert: true, rejectUnauthorized: true }, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url, 'https://x'); const text = Buffer.concat(chunks).toString();
      const call = { method: req.method, path: u.pathname.slice(1), query: Object.fromEntries(u.searchParams), headers: req.headers, body: text ? JSON.parse(text) : undefined };
      calls.push(call);
      const h = routes[`${call.method} ${call.path}`];
      if (typeof h === 'function' && h.raw) return h(call, res);
      const r = typeof h === 'function' ? h(call) : h;
      const [status, body] = r === undefined ? [404, { kind: 'Status', message: 'not found' }] : Array.isArray(r) ? r : [200, r];
      res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body));
    });
  });
  wss = new WebSocketServer({ server, handleProtocols: (s) => (s.has('v4.channel.k8s.io') ? 'v4.channel.k8s.io' : false) });
  wss.on('connection', (s, req) => { const u = new URL(req.url, 'https://x'); execSeen.push({ path: u.pathname, params: [...u.searchParams], frames: [] }); const seen = execSeen.at(-1); seen.ws = s; s.send(Buffer.from('\x01$ ')); s.on('message', (d) => { seen.frames.push(d); if (d[0] === 0) s.send(Buffer.concat([Buffer.from([1]), d.subarray(1)])); }); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  url = `https://127.0.0.1:${server.address().port}`;
  connectors = createConnectors({});
});
after(async () => { await connectors.close(); for (const c of wss.clients) c.terminate(); wss.close(); server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const kubeconfig = (user = { 'client-certificate-data': b64(cert), 'client-key-data': b64(key) }, cluster = {}) => stringify({
  apiVersion: 'v1', kind: 'Config', 'current-context': 'default', contexts: [{ name: 'default', context: { cluster: 'c', user: 'u' } }],
  clusters: [{ name: 'c', cluster: { server: 'https://127.0.0.1:6443', 'certificate-authority-data': b64(cert), ...cluster } }], users: [{ name: 'u', user }],
});
let events; let toUser; let handlers; let gone; let instance;
const ctx = {
  get connectors() { return connectors.forModule(manifest.connectors); },
  events: { emit: (type, payload, o) => { assert.ok(manifest.events.includes(type), type); events.push({ type, payload, ...o }); } },
  realtime: { emitToUser: (id, type, payload) => { assert.ok(manifest.events.includes(type), type); toUser.push({ id, type, payload }); }, onClientMessage: (t, h) => { assert.ok(manifest.events.includes(t), t); handlers[t] = h; }, onSocketDisconnect: (h) => gone.push(h) },
  getInstance: async (id) => { if (id !== 'i1') throw Object.assign(new Error('x'), { statusCode: 404 }); return instance; },
};
const types = () => events.map((e) => e.type.replace('kubernetes.', '')).filter((t) => t !== 'metrics');
const ADMIN = { id: 'u1', role: 'admin' }; const OP = { id: 'u2', role: 'operator' };
beforeEach(() => {
  calls.length = 0; routes = {}; events = []; toUser = []; handlers = {}; gone = []; execSeen = []; forget('i1');
  instance = { id: 'i1', name: 'k3s', enabled: true, config: { apiUrl: url, kubeconfig: kubeconfig(), readOnlyMode: false } };
});
const client = () => createClient(instance, ctx);
const mctx = (principal = ADMIN) => ({ ...ctx, connectors: ctx.connectors, instance, principal: principal && { ...principal, userId: principal.id } });

const meta = (name, o = {}) => ({ metadata: { name, namespace: 'web', creationTimestamp: '2026-01-01T00:00:00Z', ...o } });
const node = (name, ready = true) => ({ metadata: { name, labels: { 'node-role.kubernetes.io/control-plane': 'true' } }, status: { capacity: { cpu: '4', memory: '8Gi' }, conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }], nodeInfo: { kubeletVersion: 'v1.31.1+k3s1' } } });
const pod = (name, o = {}) => ({ ...meta(name, { ownerReferences: [{ kind: 'ReplicaSet', name: 'rs', controller: true }], ...o.metadata }), spec: { nodeName: 'n1', containers: [{ name: 'app' }], ...o.spec }, status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }], containerStatuses: [{ name: 'app', ready: true, restartCount: 0, state: { running: {} } }], ...o.status } });
const crash = (name) => pod(name, { status: { conditions: [{ type: 'Ready', status: 'False' }], containerStatuses: [{ ready: false, restartCount: 9, state: { waiting: { reason: 'CrashLoopBackOff' } } }] } });
const deploy = (name, desired, ready) => ({ ...meta(name), spec: { replicas: desired, template: { spec: { containers: [{ image: 'nginx:1' }] } } }, status: { readyReplicas: ready } });
const cluster = (o = {}) => ({
  'GET version': { gitVersion: 'v1.31.1+k3s1' }, 'GET api/v1/nodes': { items: [node('n1'), node('n2', o.n2 ?? true)] }, 'GET api/v1/pods': { items: o.pods ?? [pod('a')] },
  'GET apis/apps/v1/deployments': { items: o.deployments ?? [deploy('d', 1, 1)] }, 'GET apis/apps/v1/statefulsets': { items: [] }, 'GET apis/apps/v1/daemonsets': { items: [] },
  'GET apis/metrics.k8s.io/v1beta1/nodes': { items: [{ metadata: { name: 'n1' }, usage: { cpu: '1000m', memory: '4Gi' } }] },
});

test('manifeste : outils qualifiés, clés i18n fr/en identiques et complètes', () => {
  for (const t of manifest.mcp.tools) { assert.ok(t.readOnly === true || typeof t.destructive === 'boolean', t.name); assert.equal(typeof mcp[t.handler], 'function', t.handler); }
  const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, `${p}${k}.`) : [`${p}${k}`]));
  const [fr, en] = ['fr', 'en'].map((l) => JSON.parse(fs.readFileSync(new URL(`../locales/${l}.json`, import.meta.url), 'utf8')));
  assert.deepEqual(flat(fr), flat(en));
  for (const e of manifest.events) assert.ok(fr.events[e.replace('kubernetes.', '')], e);
  for (const f of manifest.instanceConfig.schema) assert.ok(fr.module.fields[f.key], f.key);
});

test('kubeconfig : certificat, jeton, refus des plugins, fichiers et contextes absents', async () => {
  const kc = parseKubeconfig(kubeconfig());
  assert.equal(kc.cert, cert); assert.equal(kc.ca, cert); assert.ok(kc.expiresAt > Date.now());
  const exp = Math.floor(Date.now() / 1000) + 3600;
  assert.equal(parseKubeconfig(kubeconfig({ token: `a.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.c` })).expiresAt, exp * 1000);
  const err = (t) => { try { parseKubeconfig(t); return 'no-error'; } catch (e) { return e.code; } };
  assert.equal(err(kubeconfig({ exec: { command: 'aws' } })), 'kubeconfig_exec');
  assert.equal(err(kubeconfig({ 'client-certificate': '/etc/x', 'client-key': '/etc/y' })), 'kubeconfig_files');
  assert.equal(err(kubeconfig({})), 'kubeconfig_no_auth');
  assert.equal(err(kubeconfig({ token: 'a\nb' })), 'kubeconfig_invalid');
  assert.equal(err('current-context: x'), 'kubeconfig_context');
  assert.equal(err(': : ['), 'kubeconfig_invalid');
});

test('client : mTLS réel, pagination, codes génériques, URL https seulement', async () => {
  routes['GET api/v1/pods'] = (c) => (c.query.continue ? { items: [pod('b')], metadata: {} } : { items: [pod('a')], metadata: { continue: 'next' } });
  assert.deepEqual((await listRows(client(), 'pods')).items.map((p) => p.name), ['a', 'b']);
  instance.config.kubeconfig = kubeconfig({ token: 'SECRET-token' });
  assert.match(await code(client().get('version')), /CONNECT|TLS/); // le serveur exige un certificat client
  for (const u of ['http://h:6443', 'https://u:p@h', 'ftp://h', 'x']) assert.throws(() => V.apiUrlOf(u), (e) => e.code === 'invalid_target');
  assert.equal(toHttp(new V.KubeError('AUTH')).statusCode, 502); // jamais 401 : le navigateur croirait sa session expirée
});

test('validation : aucun nom ne peut sortir de son segment de chemin', () => {
  for (const bad of ['../x', 'a/b', 'A', '', 'a..b', '..', 'a?b', 'a%2f']) assert.throws(() => V.dnsName(bad), undefined, bad);
  for (const bad of ['..', '.', 'a/b', 'a?b']) assert.throws(() => V.objectName(bad), undefined, bad);
  assert.equal(V.objectName('system:node'), 'system:node');
  assert.equal(quantity('250m'), 0.25); assert.equal(quantity('2Gi'), 2 * 1024 ** 3); assert.equal(quantity('bogus'), 0);
  assert.throws(() => V.chartSource({ chart: 'x', repo: 'http://r' })); assert.throws(() => V.chartSource({ chart: 'file:///etc' , repo: 'https://r' }));
  assert.deepEqual(V.chartSource({ chart: 'oci://ghcr.io/org/app' }), { chart: 'oci://ghcr.io/org/app' });
});

test('collecte : instantané, événements sur transition, stabilité d\'un pod en boucle', async () => {
  routes = cluster();
  assert.equal((await collect(instance, ctx, { force: true })).status, 'ok');
  const snap = stateOf('i1').snapshot;
  assert.deepEqual([snap.nodes.ready, snap.version, snap.nodes.items[0].cpuPct, snap.nodes.items[0].memPct], [2, 'v1.31.1+k3s1', 25, 50]);
  assert.deepEqual(types(), ['credential_expiring']); // certificat de test : 10 jours

  events = []; routes = cluster({ n2: false, pods: [crash('a')], deployments: [deploy('d', 2, 1)] });
  assert.equal((await collect(instance, ctx, { force: true })).status, 'degraded');
  assert.deepEqual(types(), ['node_not_ready', 'pod_failing']); // déploiement : seulement à la 2e collecte
  events = []; routes = cluster({ n2: false, deployments: [deploy('d', 2, 1)], pods: [pod('a', { status: { conditions: [{ type: 'Ready', status: 'False' }] } })] }); // Running entre deux crashs
  await collect(instance, ctx, { force: true });
  assert.deepEqual(types(), ['workload_degraded']);
  events = []; routes = cluster({ pods: [crash('a')] });
  await collect(instance, ctx, { force: true });
  assert.deepEqual(types(), ['node_recovered']); // même pod : pas de nouvelle alerte

  events = []; routes = {}; routes['GET version'] = [401, {}];
  assert.deepEqual(await collect(instance, ctx, { force: true }), { status: 'down', error: 'AUTH' });
  await collect(instance, ctx, { force: true });
  assert.deepEqual(types(), ['down']);
  events = []; routes = cluster(); await collect(instance, ctx, { force: true });
  assert.ok(types().includes('recovered'));
});

test('collecte : compte limité et metrics-server absent tolérés', async () => {
  routes = cluster(); routes['GET api/v1/nodes'] = [403, {}]; delete routes['GET apis/metrics.k8s.io/v1beta1/nodes'];
  assert.equal((await collect(instance, ctx, { force: true })).status, 'ok');
  const s = stateOf('i1').snapshot; assert.equal(s.partial, true); assert.equal(s.usage, null);
});

test('actions : lecture seule, rôles, corps envoyés, audit', async () => {
  const scale = { kind: 'Deployment', namespace: 'web', name: 'd', replicas: 3 };
  assert.equal(await code(act('scale', { ...instance, config: { ...instance.config, readOnlyMode: undefined } }, ctx, scale, ADMIN)), 'read_only');
  assert.equal(await code(act('scale', instance, ctx, scale, { id: 'v', role: 'viewer' })), 'FORBIDDEN');
  assert.equal(await code(act('delete_resource', instance, ctx, {}, OP)), 'FORBIDDEN');
  assert.equal(await code(act('delete_resource', instance, ctx, {}, { id: 'mcp', role: null })), 'FORBIDDEN'); // clé API
  assert.equal(await code(act('constructor', instance, ctx, {}, ADMIN)), 'NOT_FOUND');
  assert.equal(calls.length, 0);

  routes['PATCH apis/apps/v1/namespaces/web/deployments/d/scale'] = {}; routes['PATCH apis/apps/v1/namespaces/web/deployments/d'] = {};
  await act('scale', instance, ctx, scale, OP);
  assert.deepEqual(calls[0].body, { spec: { replicas: 3 } }); assert.equal(calls[0].headers['content-type'], 'application/merge-patch+json');
  await act('restart', instance, ctx, scale, OP);
  assert.ok(calls[1].body.spec.template.metadata.annotations['kubectl.kubernetes.io/restartedAt']);
  for (const replicas of [-1, 1.5, '3', undefined]) assert.equal(await code(act('scale', instance, ctx, { ...scale, replicas }, OP)), 'invalid_input');
  assert.deepEqual(events[0], { type: 'kubernetes.action', payload: { action: 'scale', target: 'Deployment/web/d', result: 'ok', by: 'u2' }, instanceId: 'i1', severity: 'info', persist: true });
});

test('suppression : nom retapé, namespaces système protégés', async () => {
  const a = { apiVersion: 'v1', kind: 'Namespace', name: 'web' };
  assert.equal(await code(act('delete_resource', instance, ctx, a, ADMIN)), 'confirmation_required');
  assert.equal(await code(act('delete_resource', instance, ctx, { ...a, name: 'kube-system', confirm: 'kube-system' }, ADMIN)), 'protected_namespace');
  routes['DELETE api/v1/namespaces/web'] = {};
  await act('delete_resource', instance, ctx, { ...a, confirm: 'web' }, ADMIN);
  assert.equal(calls.at(-1).body.propagationPolicy, 'Background');
  assert.equal(await code(act('delete_resource', instance, ctx, { apiVersion: 'v1', kind: 'Pod', name: 'p', confirm: 'p' }, ADMIN)), 'invalid_input'); // namespace manquant
});

test('drain : bloqué sans force, DaemonSet ignorés, budget d\'interruption signalé', async () => {
  const pods = [pod('a'), pod('ds', { metadata: { ownerReferences: [{ kind: 'DaemonSet', name: 'x', controller: true }] } }), pod('solo', { metadata: { ownerReferences: undefined } }), pod('tmp', { spec: { volumes: [{ emptyDir: {} }] } })];
  assert.deepEqual(planDrain(pods).blockers.map((b) => [b.name, b.reason]), [['solo', 'unmanaged'], ['tmp', 'local_data']]);
  routes['GET api/v1/pods'] = { items: pods }; routes['PATCH api/v1/nodes/n1'] = {};
  const r = await act('node', instance, ctx, { name: 'n1', action: 'drain' }, OP);
  assert.equal(r.needsForce, true); assert.ok(calls.every((c) => c.method === 'GET')); // rien n'a été modifié
  assert.equal(calls[0].query.fieldSelector, 'spec.nodeName=n1');
  for (const p of ['a', 'solo']) routes[`POST api/v1/namespaces/web/pods/${p}/eviction`] = {};
  routes['POST api/v1/namespaces/web/pods/tmp/eviction'] = [429, { message: 'budget' }];
  const f = await act('node', instance, ctx, { name: 'n1', action: 'drain', force: true }, OP);
  assert.deepEqual([f.ok, f.evicted, f.skipped, f.refused], [false, 2, 1, [{ namespace: 'web', name: 'tmp', reason: 'disruption_budget' }]]);
});

const secret = { apiVersion: 'v1', kind: 'Secret', ...meta('s', { managedFields: [{}], annotations: { 'kubectl.kubernetes.io/last-applied-configuration': '{"data":{"pw":"SFVTSA=="}}' } }), data: { pw: 'SFVTSA==' } };
test('YAML : Secrets masqués (annotation comprise), révélation explicite, variables sensibles', async () => {
  routes['GET api/v1/namespaces/web/secrets/s'] = secret;
  const ref = { apiVersion: 'v1', kind: 'Secret', namespace: 'web', name: 's' };
  const masked = await Y.readYaml(instance, ctx, ref, { strict: false });
  assert.ok(!masked.includes('SFVTSA')); assert.ok(masked.includes(V.MASK)); assert.ok(!masked.includes('managedFields'));
  assert.equal(parse(await Y.readYaml(instance, ctx, ref, { reveal: true, strict: false })).data.pw, 'SFVTSA==');
  const viaMcp = await mcp.getResource(ref, mctx()); assert.ok(!JSON.stringify(viaMcp).includes('SFVTSA'));
  const d = { kind: 'Deployment', spec: { template: { spec: { containers: [{ env: [{ name: 'DB_PASSWORD', value: 'hush' }, { name: 'LANG', value: 'fr' }] }] } } } };
  assert.deepEqual(Y.present(d).spec.template.spec.containers[0].env.map((e) => e.value), [V.MASK, 'fr']);
  assert.equal(Y.present(d, { strict: false }).spec.template.spec.containers[0].env[0].value, 'hush');
  assert.equal(await code(mcp.getResource(ref, mctx({ id: 'v', role: 'viewer' }))), 'FORBIDDEN');
  routes['GET api/v1/secrets'] = { items: [secret] };
  const rows = await listRows(client(), 'secrets'); assert.deepEqual(rows.items[0].keys, ['pw']); assert.ok(!JSON.stringify(rows).includes('SFVTSA'));
});

const CM = 'apiVersion: v1\nkind: ConfigMap\nmetadata: {name: c, namespace: web}\ndata: {a: "2"}\n';
test('YAML : manifeste invalide, masqué, cible changée', () => {
  const err = (t) => { try { Y.parseManifest(t); return 'no-error'; } catch (e) { return e.code; } };
  assert.equal(err(CM.replace('"2"', `"${V.MASK}"`)), 'manifest_masked');
  for (const t of ['', '[1]', 'a: 1', 'a: [', 'kind: X\napiVersion: v1']) assert.equal(err(t), 'manifest_invalid', t);
  assert.equal(err(CM.replace('name: c', 'name: ../x')), 'invalid_input');
  assert.deepEqual(Y.parseManifest(`${CM}---\napiVersion: v1\nkind: Namespace\nmetadata: {name: web}\n`).map((o) => o.kind), ['Namespace', 'ConfigMap']);
});

test('YAML : simulation puis écriture ; un document refusé et rien n\'est écrit', async () => {
  const P = 'api/v1/namespaces/web/configmaps/c';
  routes[`GET ${P}`] = { apiVersion: 'v1', kind: 'ConfigMap', ...meta('c'), data: { a: '1' } };
  routes[`PATCH ${P}`] = (c) => c.body;
  const r = await applyAudited(instance, ctx, { manifest: CM }, 'u1');
  assert.equal(r.ok, true); assert.equal(r.items[0].action, 'update'); assert.ok(r.items[0].changed.includes('data.a'));
  const w = calls.filter((c) => c.method === 'PATCH');
  assert.deepEqual(w.map((c) => c.query.dryRun), ['All', undefined]); assert.equal(w[0].headers['content-type'], 'application/apply-patch+yaml'); assert.equal(w[0].query.fieldManager, 'ologicos');
  assert.equal(events.at(-1).payload.target, 'ConfigMap/web/c');

  calls.length = 0; routes['PATCH api/v1/namespaces/web/services/s'] = [422, { message: 'spec.ports: Required value' }];
  const bad = await applyAudited(instance, ctx, { manifest: `${CM}---\napiVersion: v1\nkind: Service\nmetadata: {name: s, namespace: web}\n` }, 'u1');
  assert.equal(bad.ok, false); assert.equal(bad.applied, 0); assert.match(bad.items[1].detail, /Required value/);
  assert.ok(calls.filter((c) => c.method === 'PATCH').every((c) => c.query.dryRun === 'All')); assert.equal(events.at(-1).payload.result, 'rejected');

  routes['PATCH api/v1/namespaces/web/secrets/s'] = [422, { message: 'bad value SFVTSA' }];
  const sec = await Y.preview(client(), { manifest: 'apiVersion: v1\nkind: Secret\nmetadata: {name: s, namespace: web}\ndata: {pw: SFVTSA}' });
  assert.equal(sec.items[0].detail, undefined); // l'API peut citer la valeur
  assert.equal(await code(applyAudited({ ...instance, config: {} }, ctx, { manifest: CM }, 'u1')), 'read_only');
  assert.equal(await code(mcp.applyManifest({ manifest: CM }, mctx(OP))), 'FORBIDDEN');
});

test('YAML : namespace créé par le même manifeste, CRD découverte, remplacement lié à l\'objet ouvert', async () => {
  let made = false;
  routes['PATCH api/v1/namespaces/new'] = (c) => { if (!c.query.dryRun) made = true; return c.body; };
  routes['PATCH apis/x.io/v1/namespaces/new/foos/f'] = (c) => (made ? c.body : [404, { message: 'namespace' }]);
  routes['GET apis/x.io/v1'] = { resources: [{ name: 'foos/status', kind: 'Foo', namespaced: true }, { name: 'foos', kind: 'Foo', namespaced: true }] };
  const r = await Y.apply(client(), { manifest: 'apiVersion: x.io/v1\nkind: Foo\nmetadata: {name: f, namespace: new}\n---\napiVersion: v1\nkind: Namespace\nmetadata: {name: new}' });
  assert.deepEqual([r.ok, r.items.map((i) => i.action)], [true, ['create', 'deferred']]);
  assert.equal((await Y.preview(client(), { manifest: 'apiVersion: x.io/v1\nkind: Nope\nmetadata: {name: f}' })).items[0].error, 'unknown_kind');

  const P = 'api/v1/namespaces/web/configmaps/c'; const target = { apiVersion: 'v1', kind: 'ConfigMap', namespace: 'web', name: 'c' };
  routes[`GET ${P}`] = { ...meta('c') }; routes[`PUT ${P}`] = (c) => (c.body.metadata.resourceVersion === '7' ? [409, {}] : c.body);
  const m = CM.replace('name: c,', 'name: c, resourceVersion: "7",');
  assert.equal((await Y.apply(client(), { manifest: m, mode: 'replace', target })).items[0].error, 'conflict');
  assert.equal((await Y.apply(client(), { manifest: m, mode: 'replace', target, force: true })).ok, true);
  assert.equal(await code(Y.apply(client(), { manifest: CM.replace('name: c', 'name: other'), mode: 'replace', target })), 'manifest_target_changed');
});

const relData = (version, config) => b64(gzipSync(JSON.stringify({ chart: { metadata: { name: 'nginx', version, appVersion: '1.27' } }, config, manifest: 'M', info: { notes: 'N' } })).toString('base64'));
const relMeta = (name, v, status) => ({ metadata: { name: `sh.helm.release.v1.${name}.v${v}`, namespace: 'web', labels: { owner: 'helm', name, version: String(v), status, modifiedAt: '1767225600' } } });
const helmRoutes = (charts) => {
  routes['GET api/v1/secrets'] = { items: [relMeta('app', 1, 'superseded'), relMeta('app', 2, 'deployed')] };
  routes['GET api/v1/namespaces/web/secrets'] = (c) => ({ items: c.query.labelSelector.endsWith('name=app') ? [relMeta('app', 1, 'superseded'), relMeta('app', 2, 'deployed')] : [] });
  routes['GET api/v1/namespaces/web/secrets/sh.helm.release.v1.app.v1'] = { data: { release: relData('1.0.0', { pw: 'HUSH' }) } };
  routes['GET api/v1/namespaces/web/secrets/sh.helm.release.v1.app.v2'] = { data: { release: relData('2.0.0', {}) } };
  if (charts) routes['GET apis/helm.cattle.io/v1/helmcharts'] = { items: charts };
};
const HC = (name, ns, extra = {}) => ({ metadata: { name, namespace: 'kube-system', ...extra }, spec: { chart: name, targetNamespace: ns } });
const base = 'apis/helm.cattle.io/v1/namespaces/kube-system/helmcharts';

test('Helm : liste, détail, valeurs réservées à l\'administrateur', async () => {
  helmRoutes([HC('app', 'web'), HC('traefik', 'kube-system', { annotations: { 'objectset.rio.cattle.io/owner-gvk': 'k3s.cattle.io/v1, Kind=Addon' } })]);
  const l = await H.list(client());
  assert.deepEqual(l.items.map((i) => [i.name, i.revision, i.version, i.managedBy]), [['traefik', null, null, 'addon'], ['app', 2, '2.0.0', 'helmchart']]);
  assert.match(calls.find((c) => c.path === 'api/v1/secrets').headers.accept, /PartialObjectMetadataList/);
  const op = await H.detail(client(), { namespace: 'web', name: 'app', revision: 1 });
  assert.equal(op.version, '1.0.0'); assert.ok(!JSON.stringify(op).includes('HUSH')); assert.equal(op.manifest, undefined);
  assert.match((await H.detail(client(), { namespace: 'web', name: 'app', revision: 1 }, { full: true })).values, /HUSH/);
  assert.throws(() => H.decodeRelease('zzz'), (e) => e.code === 'helm_release_unreadable');
});

test('Helm : installation, mise à jour, retour arrière, refus', async () => {
  const a = { namespace: 'web', name: 'fresh', chart: 'nginx', repo: 'https://charts.example.org', version: '1.2.3', values: 'a: 1' };
  helmRoutes(null);
  assert.equal((await H.list(client())).supported, false);
  assert.equal(await code(act('helm_install', instance, ctx, a, ADMIN)), 'helm_unsupported');
  helmRoutes([HC('app', 'web'), HC('taken', 'other'), HC('traefik', 'kube-system', { annotations: { 'objectset.rio.cattle.io/owner-gvk': 'k3s.cattle.io/v1, Kind=Addon' } })]);
  routes[`POST ${base}`] = {}; routes[`PATCH ${base}/app`] = {}; routes[`DELETE ${base}/app`] = {};
  await act('helm_install', instance, ctx, a, ADMIN);
  assert.deepEqual(calls.at(-1).body.spec, { chart: 'nginx', repo: a.repo, targetNamespace: 'web', createNamespace: true, version: '1.2.3', valuesContent: 'a: 1' });
  assert.equal((await act('helm_install', instance, ctx, { ...a, name: 'app', values: '' }, ADMIN)).action, 'upgrade');
  assert.equal(calls.at(-1).body.spec.valuesContent, null);
  await act('helm_rollback', instance, ctx, { namespace: 'web', name: 'app', revision: 1 }, ADMIN);
  assert.deepEqual(calls.at(-1).body.spec, { version: '1.0.0', valuesContent: 'pw: HUSH\n' });
  assert.equal(await code(act('helm_install', instance, ctx, { ...a, name: 'taken' }, ADMIN)), 'helm_name_taken');
  assert.equal(await code(act('helm_install', instance, ctx, { ...a, values: '- x' }, ADMIN)), 'values_invalid');
  assert.equal(await code(act('helm_uninstall', instance, ctx, { namespace: 'kube-system', name: 'traefik', confirm: 'traefik' }, ADMIN)), 'helm_addon');
  assert.equal(await code(act('helm_uninstall', instance, ctx, { namespace: 'web', name: 'app' }, ADMIN)), 'confirmation_required');
  assert.equal((await act('helm_uninstall', instance, ctx, { namespace: 'web', name: 'app', confirm: 'app' }, ADMIN)).ok, true);
  helmRoutes([]); // release posée par la ligne de commande helm
  assert.equal(await code(act('helm_install', instance, ctx, { ...a, name: 'app' }, ADMIN)), 'helm_not_managed');
  assert.equal(await code(act('helm_uninstall', instance, ctx, { namespace: 'web', name: 'app', confirm: 'app' }, ADMIN)), 'helm_not_managed');
});

test('logs : lecture, suivi privé, droits, fermeture côté cluster', async () => {
  const P = 'GET api/v1/namespaces/web/pods/a/log'; let closed = false;
  routes[P] = Object.assign((c, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' }); res.write('2026-01-01T00:00:00.123Z hello\n');
    if (!c.query.follow) return res.end('sans date\n');
    res.on('close', () => { closed = true; }); return undefined;
  }, { raw: true });
  const r = await mcp.getPodLogs({ namespace: 'web', pod: 'a' }, mctx(OP));
  assert.deepEqual([r.untrusted, r.lines], [true, ['2026-01-01T00:00:00.123Z hello', 'sans date']]);
  assert.equal(await code(mcp.getPodLogs({ namespace: 'web', pod: 'a' }, mctx({ id: 'v', role: 'viewer' }))), 'FORBIDDEN');

  const streams = registerLogStreams(ctx); const sub = handlers['kubernetes.logs-subscribe']; const a = { instanceId: 'i1', namespace: 'web', pod: 'a' };
  assert.equal(await code(sub({ user: { id: 'v', role: 'viewer' }, socketId: 's' }, a)), 'FORBIDDEN');
  instance.visibility = 'private'; instance.ownerId = 'autre';
  assert.equal(await code(sub({ user: OP, socketId: 's' }, a)), 'NOT_FOUND');
  instance.visibility = 'shared';
  const { streamId } = await sub({ user: OP, socketId: 's' }, a);
  await wait(300);
  assert.deepEqual(toUser[0], { id: 'u2', type: 'kubernetes.log-lines', payload: { streamId, lines: [{ ts: '2026-01-01T00:00:00.123Z', text: 'hello' }] } });
  await handlers['kubernetes.logs-unsubscribe']({ socketId: 'intrus' }, { streamId }); assert.equal(streams.count(), 1);
  gone.forEach((h) => h({ socketId: 's' })); await wait(50);
  assert.equal(streams.count(), 0); assert.equal(closed, true);
});

test('console : administrateur, écriture permise, trames, propriété de session, audit sans contenu', async () => {
  const x = registerExec(ctx); const open = handlers['kubernetes.exec-open']; const a = { instanceId: 'i1', namespace: 'web', pod: 'a', container: 'app', cols: 100, rows: 30 };
  assert.equal(await code(open({ user: OP, socketId: 's' }, a)), 'FORBIDDEN');
  instance.config.readOnlyMode = true; assert.equal(await code(open({ user: ADMIN, socketId: 's' }, a)), 'read_only'); instance.config.readOnlyMode = false;
  assert.equal(await code(open({ user: ADMIN, socketId: 's' }, { ...a, container: '../x' })), 'invalid_input');
  const { sessionId } = await open({ user: ADMIN, socketId: 's' }, a);
  await handlers['kubernetes.exec-input']({ user: ADMIN, socketId: 's' }, { sessionId, data: 'ls é' });
  assert.equal(await code(handlers['kubernetes.exec-input']({ user: { id: 'u9', role: 'admin' }, socketId: 's' }, { sessionId, data: 'x' })), 'session_not_found');
  await wait(120);
  assert.equal(execSeen[0].path, '/api/v1/namespaces/web/pods/a/exec');
  assert.deepEqual(JSON.parse(execSeen[0].frames[0].subarray(1).toString()), { Width: 100, Height: 30 }); assert.equal(execSeen[0].frames[0][0], 4);
  assert.equal(toUser.filter((m) => m.type === 'kubernetes.exec-data').map((m) => Buffer.from(m.payload.data, 'base64').toString()).join(''), '$ ls é');
  execSeen[0].ws.send(Buffer.from(`\x03${JSON.stringify({ status: 'Failure', message: 'exec: "/bin/sh": no such file or directory' })}`)); await wait(50);
  assert.deepEqual(toUser.at(-1), { id: 'u1', type: 'kubernetes.exec-closed', payload: { sessionId, reason: 'no_shell' } });
  assert.equal(x.count(), 0); assert.ok(!JSON.stringify(events).includes('ls é'));
  assert.deepEqual(events.map((e) => [e.payload.action, e.payload.result]), [['exec_open', 'ok'], ['exec_close', 'no_shell']]);
  await open({ user: ADMIN, socketId: 's' }, a); x.closeInstance('i1'); assert.equal(x.count(), 0);
});

test('MCP : filtres, limites, données non fiables, erreurs réduites à un code', async () => {
  routes['GET api/v1/pods'] = { items: [pod('a'), crash('b'), pod('fini', { status: { phase: 'Succeeded', containerStatuses: [] } })] };
  assert.deepEqual((await mcp.listPods({ problemsOnly: true }, mctx())).items.map((p) => p.name), ['b']);
  const l = await mcp.listPods({ limit: 1 }, mctx()); assert.deepEqual([l.total, l.items.length, l.truncated], [3, 1, true]);
  routes['GET api/v1/events'] = { items: [{ ...meta('e1'), type: 'Normal', involvedObject: { kind: 'Pod', name: 'a' }, lastTimestamp: '2026-01-02T00:00:00Z' }, { ...meta('e2'), type: 'Warning', involvedObject: { kind: 'Pod', name: 'b' }, lastTimestamp: '2026-01-01T00:00:00Z' }] };
  const ev = await mcp.listEvents({ warningsOnly: true }, mctx()); assert.deepEqual([ev.untrusted, ev.items.map((e) => e.object)], [true, ['Pod/b']]);
  assert.equal(await code(mcp.listNodes({}, mctx())), 'NOT_FOUND');
  assert.equal(podStatus(pod('x', { metadata: { deletionTimestamp: 'x' } })), 'Terminating');
});

test('routes : schémas valides, rôles, kubeconfig enregistré jamais envoyé vers une autre cible', async () => {
  const app = Fastify(); let role = 'viewer';
  app.addHook('onRequest', async (req) => { req.currentUser = { _id: 'u1', role }; });
  const router = new Proxy(app, { get: (t, k) => (k === 'requireRole' ? (...r) => async (req, reply) => { if (!r.includes(req.currentUser.role)) return reply.code(403).send({ error: 'forbidden' }); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  await createRoutes({ ...ctx, connectors: ctx.connectors, router });
  const call = async (method, p, payload) => { const r = await app.inject({ method, url: p, payload }); return { status: r.statusCode, body: r.json() }; };
  routes['GET api/v1/pods'] = { items: [pod('a')] }; routes['GET api/v1/namespaces/web/secrets/s'] = secret; routes['GET version'] = { gitVersion: 'v1' }; routes['GET api/v1/nodes'] = { items: [] };
  assert.equal((await call('GET', '/instances/i1/latest')).status, 200);
  assert.equal((await call('GET', '/instances/i1/r/pods')).body.items.length, 1);
  assert.equal((await call('GET', '/instances/i1/r/pods?namespace=../x')).status, 400);
  const Y1 = '/instances/i1/yaml?apiVersion=v1&kind=Secret&namespace=web&name=s';
  for (const [m, p, b] of [['GET', '/instances/i1/r/secrets'], ['GET', Y1], ['GET', '/instances/i1/logs?namespace=web&pod=a'], ['POST', '/instances/i1/actions/scale', {}], ['POST', '/instances/i1/yaml/apply', { manifest: CM }]]) assert.equal((await call(m, p, b)).status, 403, p);
  role = 'operator';
  assert.equal((await call('GET', Y1)).status, 200);
  assert.equal((await call('GET', `${Y1}&reveal=true`)).status, 403);
  assert.equal((await call('POST', '/instances/i1/yaml/apply', { manifest: CM })).status, 403);
  assert.equal((await call('POST', '/instances/i1/actions/helm_uninstall', {})).status, 403);
  role = 'admin';
  assert.match((await call('GET', `${Y1}&reveal=true`)).body.yaml, /SFVTSA==/); assert.equal(events.at(-1).payload.action, 'reveal_secret');
  assert.deepEqual((await call('POST', '/instances/i1/yaml/preview', { manifest: 'a: [' })).body.error, 'manifest_invalid');
  assert.equal((await call('POST', '/test-connection', { instanceId: 'i1', apiUrl: url })).body.ok, true);
  calls.length = 0;
  assert.deepEqual((await call('POST', '/test-connection', { instanceId: 'i1', apiUrl: 'https://evil.example:6443' })).body, { ok: false, error: 'kubeconfig_required' });
  assert.equal(calls.length, 0);
  await app.close();
});

test('dépôt : liaison après application réussie, redéploiement en usage système, administrateur seul', async () => {
  const P = 'api/v1/namespaces/web/configmaps/c';
  routes[`GET ${P}`] = { apiVersion: 'v1', kind: 'ConfigMap', ...meta('c'), data: { a: '1' } };
  routes[`PATCH ${P}`] = (c) => c.body;
  const rows = [];
  const col = { find: () => ({ toArray: async () => rows }), findOne: async (f) => rows.find((r) => r.key === f.key) ?? null,
    updateOne: async (f, u) => { const r = rows.find((x) => x.key === f.key); if (r) Object.assign(r, u.$set); else rows.push({ ...u.$set }); } };
  const actors = []; let sha = 'a'.repeat(40);
  const repositories = {
    resolve: async (_s, _r, ref, principal) => { actors.push(principal); return { ref: ref ?? 'main', sha }; },
    readFile: async () => CM,
  };
  const withRepo = (principal) => { const c = mctx(principal); return Object.assign(c, { repositories, db: { forInstance: () => ({ collection: () => col }) }, events: ctx.events }); };
  const args = { source: 'gitea:g1', repo: 'o/r', path: 'k8s/app.yaml' };

  assert.equal(await code(mcp.deployRepository(args, withRepo(OP))), 'FORBIDDEN');
  assert.equal(rows.length, 0);
  assert.equal((await mcp.deployRepository(args, withRepo(ADMIN))).ok, true);
  assert.equal(rows[0].sha, sha);
  sha = 'b'.repeat(40); actors.length = 0;
  const { bindings } = await mcp.listRepositoryLinks({}, withRepo(ADMIN));
  assert.equal((await mcp.redeployRepository({ id: bindings[0].id }, withRepo(ADMIN))).commit, sha);
  assert.deepEqual(actors, [null]);
  assert.equal(rows[0].sha, sha);
  assert.equal(await code(mcp.redeployRepository({ id: 'absent' }, withRepo(ADMIN))), 'no_repository_link');

  routes['PATCH api/v1/namespaces/web/configmaps/c'] = [422, { message: 'refusé' }];
  sha = 'e'.repeat(40);
  assert.equal((await mcp.redeployRepository({ id: bindings[0].id }, withRepo(ADMIN))).ok, false);
  assert.equal(rows[0].sha, 'b'.repeat(40), 'un échec ne change pas la liaison');
});
