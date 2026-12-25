// Module ldap-server : protocole, annuaire et runtime réel (service d'écoute du cœur) face à de vrais clients LDAP.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Client, InvalidCredentialsError } from 'ldapts';
import { createListenerManager } from '../../../core/backend/src/listeners/index.js';
import { createScopedDb } from '../../../core/backend/src/module-loader/scoped-db.js';
import { createUsersFacade } from '../../../core/backend/src/module-loader/users-facade.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { ldapAuthenticate, ldapTest, LDAP_PRESETS } from '../../../core/backend/src/auth/external/ldap.js';
import { createHash, randomUUID } from 'node:crypto';
import { createRuntime } from '../backend/runtime.js';
import { readConfig } from '../backend/config.js';
import { parseDn, normalizeDn, escapeDnValue } from '../backend/ldap/dn.js';

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const BASE = 'dc=example,dc=test';
const SEARCH_DN = `cn=ldap-search,${BASE}`;
const SEARCH_PW = 'recherche-secrete-1';
const PWD = 'mot-de-passe-portail';

function fakeDb() {
  const cols = new Map();
  const match = (r, f) => Object.entries(f).every(([k, v]) => r[k] === v);
  const make = (name) => {
    const rows = [];
    return {
      rows, collectionName: name, createIndex: async () => 'ok',
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      findOne: async (f) => rows.find((r) => match(r, f)) ?? null,
      updateOne: async (f, u, o) => { const r = rows.find((x) => match(x, f)); if (r) Object.assign(r, u.$set); else if (o?.upsert) rows.push({ ...f, ...u.$set }); return {}; },
      find: (f = {}) => { let r = rows.filter((x) => match(x, f)); const c = { sort(s) { const [[k, d]] = Object.entries(s); r.sort((a, b) => (a[k] > b[k] ? 1 : -1) * d); return c; }, limit(n) { r = r.slice(0, n); return c; }, toArray: async () => r.map((x) => structuredClone(x)) }; return c; },
    };
  };
  return { cols, collection: (n) => { if (!cols.has(n)) cols.set(n, make(n)); return cols.get(n); } };
}

const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const appPassword = (value) => ({ id: randomUUID(), scope: 'ldap', label: 't', hash: createHash('sha256').update(value).digest('hex') });

async function setup(config = {}, { licensed = true } = {}) {
  const repos = memoryRepos();
  const passwordHash = await hashPassword(PWD);
  const mk = (d) => repos.users.create({ passwordHash, role: 'viewer', groupIds: ['g1'], ...d });
  const alice = await mk({ email: 'alice@example.com', username: 'alice', displayName: 'Alice Martin', firstName: 'Alice', lastName: 'Martin', sshPublicKeys: ['ssh-ed25519 AAAAC3Nza alice@pc'] });
  const bob = await mk({ email: 'bob@example.com', twoFactor: { enabled: true }, appPasswords: [appPassword('bob-app-secret')] });
  const carol = await mk({ email: 'carol@example.com', username: 'carol', groupIds: ['autre'] });
  const off = await mk({ email: 'off@example.com', username: 'off', isActive: false });
  const groupDocs = { g1: { id: 'g1', name: 'Équipe, réseau' }, autre: { id: 'autre', name: 'Autre' } };
  const users = createUsersFacade({ users: repos.users, crypto: {}, groups: { findById: async (id) => groupDocs[id] ?? null } });
  const listeners = createListenerManager({ log: { warn() {} }, policy: { minPort: 1, denyPorts: [] } });
  const events = []; const raw = fakeDb();
  const license = { on: licensed, hasFeature() { return this.on; } };
  const ctx = {
    moduleId: 'ldap-server', logger: { warn() {} }, db: createScopedDb(raw, 'ldap-server'), listeners: listeners.forModule('ldap-server'), users, license,
    crypto: createCrypto({ masterKey: 'a'.repeat(64) }), events: { emit: (type, payload) => events.push({ type, payload }) }, getInstanceAlertThreshold: async () => null,
  };
  const rt = createRuntime({ failDelayMs: 0 }); rt.init(ctx);
  cleanups.push(async () => { await rt.release('l1'); await listeners.closeAll(); });
  const instance = { id: 'l1', name: 'annuaire', config: { bindAddress: '127.0.0.1', port: await freePort(), ldapsPort: await freePort(), baseDn: BASE, ologicosGroups: 'g1', bindPassword: SEARCH_PW, ...config } };
  const st = await rt.apply(instance);
  return { rt, st, instance, repos, alice, bob, carol, off, events, raw, license, port: instance.config.port, ldapsPort: instance.config.ldapsPort };
}

const insecure = () => ({ rejectUnauthorized: false }); // ldapts mute l’objet reçu : un neuf à chaque fois
function client(url) {
  const c = new Client({ url, timeout: 10_000, connectTimeout: 5_000, ...(url.startsWith('ldaps:') ? { tlsOptions: insecure() } : {}) });
  cleanups.push(async () => { await c.unbind().catch(() => {}); });
  return c;
}
const ldaps = (s) => client(`ldaps://127.0.0.1:${s.ldapsPort}`);
async function searcher(s) { const c = ldaps(s); await c.bind(SEARCH_DN, SEARCH_PW); return c; }
const dnOf = (uid) => `uid=${uid},ou=users,${BASE}`;
const canBind = async (s, dn, pw) => { try { await ldaps(s).bind(dn, pw); return true; } catch (e) { if (e instanceof InvalidCredentialsError) return false; throw e; } };

test('DN : échappements, casse et formes illisibles', () => {
  assert.deepEqual(parseDn('uid=a\\,b , OU=Users,dc=x'), [['uid', 'a,b '.trim()], ['ou', 'Users'], ['dc', 'x']]);
  assert.equal(normalizeDn('UID=Alice, ou=Users,DC=x'), 'uid=alice,ou=users,dc=x');
  assert.equal(parseDn(`cn=${escapeDnValue('Équipe, réseau #1')},dc=x`)[0][1], 'Équipe, réseau #1');
  for (const bad of ['uid', 'uid=a,,dc=x', 'uid=a+cn=b,dc=x', 'uid=a\\', '=x']) assert.equal(parseDn(bad), null, bad);
});

test('configuration : groupes et certificat obligatoires, ports distincts, mot de passe de recherche long', () => {
  assert.deepEqual(readConfig({ ologicosGroups: 'g1' }).errors, []);
  assert.deepEqual(readConfig({}).errors, ['NO_GROUPS']);
  assert.deepEqual(readConfig({ ologicosGroups: 'g1', port: 700, ldapsPort: 700 }).errors, ['PORT']);
  assert.deepEqual(readConfig({ ologicosGroups: 'g1', bindPassword: 'court' }).errors, ['SEARCH_PASSWORD']);
  assert.deepEqual(readConfig({ ologicosGroups: 'g1', tlsSource: 'vault' }).errors, ['TLS_CERT_MISSING']);
  assert.deepEqual(readConfig({ ologicosGroups: 'g1', baseDn: 'nimporte' }).errors, ['BASE_DN']);
});

test('binds : mot de passe portail, mot de passe d’application, refus 2FA / hors groupe / inactif / inconnu / vide', async () => {
  const s = await setup();
  assert.equal(await canBind(s, dnOf('alice'), PWD), true);
  assert.equal(await canBind(s, `UID=Alice, ou=Users, ${BASE}`, PWD), true);
  assert.equal(await canBind(s, dnOf('alice'), 'faux'), false);
  assert.equal(await canBind(s, dnOf('bob'), PWD), false, 'compte 2FA : mot de passe principal refusé');
  assert.equal(await canBind(s, dnOf('bob'), 'bob-app-secret'), true);
  assert.equal(await canBind(s, dnOf('carol'), PWD), false);
  assert.equal(await canBind(s, dnOf('off'), PWD), false);
  assert.equal(await canBind(s, dnOf('nobody'), PWD), false);
  await assert.rejects(ldaps(s).bind(dnOf('alice'), ''), /unauthenticated|Unwilling/i);
  const logs = JSON.stringify(await s.rt.logs('l1'));
  assert.ok(logs.includes('TWO_FACTOR') && !logs.includes(PWD) && !logs.includes('bob-app-secret'));
});

test('requireAppPassword : le mot de passe portail n’est plus accepté', async () => {
  const s = await setup({ requireAppPassword: true });
  assert.equal(await canBind(s, dnOf('alice'), PWD), false);
  assert.equal(await canBind(s, dnOf('bob'), 'bob-app-secret'), true);
});

test('retrait du groupe ou désactivation : effet immédiat, sans attendre la synchronisation', async () => {
  const s = await setup();
  s.alice.groupIds = [];
  assert.equal(await canBind(s, dnOf('alice'), PWD), false);
  s.alice.groupIds = ['g1']; s.alice.isActive = false;
  assert.equal(await canBind(s, dnOf('alice'), PWD), false);
});

test('recherche : membres des groupes choisis seulement, attributs POSIX, filtres et portées', async () => {
  const s = await setup();
  const c = await searcher(s);
  const { searchEntries } = await c.search(BASE, { scope: 'sub', filter: '(objectClass=inetOrgPerson)' });
  assert.deepEqual(searchEntries.map((e) => e.uid).sort(), ['alice', 'bob']);
  const a = searchEntries.find((e) => e.uid === 'alice');
  assert.deepEqual([a.cn, a.sn, a.givenName, a.mail, a.homeDirectory, a.loginShell, a.gidNumber], ['Alice Martin', 'Martin', 'Alice', 'alice@example.com', '/home/alice', '/bin/bash', '20000']);
  assert.match(a.uidNumber, /^2000[12]$/);
  assert.equal(a.sshPublicKey, 'ssh-ed25519 AAAAC3Nza alice@pc');
  assert.equal(a.entryUUID, undefined, 'attribut opérationnel : sur demande seulement');
  const asked = (await c.search(dnOf('alice'), { scope: 'base', attributes: ['entryUUID', 'memberOf'] })).searchEntries[0];
  assert.match(asked.entryUUID, /^[0-9a-f-]{36}$/);
  assert.equal(asked.memberOf, `cn=Équipe\\, réseau,ou=groups,${BASE}`);
  const by = async (filter, base = BASE, scope = 'sub') => (await c.search(base, { scope, filter })).searchEntries.map((e) => e.dn);
  assert.equal((await by('(&(objectClass=inetOrgPerson)(|(uid=ALICE)(mail=alice)))')).length, 1);
  assert.equal((await by('(mail=ali*@*.com)')).length, 1);
  assert.equal((await by('(&(objectClass=posixAccount)(!(uid=alice)))')).length, 1);
  assert.equal((await by(`(memberOf=cn=Équipe\\5c, réseau,ou=groups,${BASE})`)).length, 2);
  assert.equal((await by(`(&(objectClass=groupOfNames)(member=${dnOf('alice')}))`)).length, 1);
  assert.equal((await by('(uid=carol)')).length, 0);
  assert.deepEqual((await by('(objectClass=*)', BASE, 'one')).sort(), [`ou=groups,${BASE}`, `ou=users,${BASE}`]);
  await assert.rejects(c.search(`ou=rien,${BASE}`, {}), /NoSuchObject|No Such Object|0x20/i);
});

test('numéros POSIX : stables et jamais réattribués', async () => {
  const s = await setup();
  const uids = async () => Object.fromEntries(s.rt.entries(s.st).users.map((u) => [u.uid, u.uidNumber]));
  const before = await uids();
  s.alice.groupIds = [];
  await s.rt.apply(s.instance, { force: true });
  s.carol.groupIds = ['g1'];
  await s.rt.apply(s.instance, { force: true });
  const after = await uids();
  assert.equal(after.bob, before.bob);
  assert.ok(!Object.values(before).includes(after.carol));
  s.alice.groupIds = ['g1'];
  await s.rt.apply(s.instance, { force: true });
  assert.equal((await uids()).alice, before.alice);
});

test('pagination, limite de taille, compare, whoami et écritures refusées', async () => {
  const s = await setup();
  const c = await searcher(s);
  const paged = await c.search(BASE, { scope: 'sub', paged: { pageSize: 2 } });
  const all = await c.search(BASE, { scope: 'sub' });
  assert.equal(paged.searchEntries.length, all.searchEntries.length);
  assert.ok(all.searchEntries.length > 4);
  assert.equal((await c.search(BASE, { scope: 'sub', sizeLimit: 2 })).searchEntries.length, 2);
  assert.equal(await c.compare(dnOf('alice'), 'mail', 'ALICE@example.com'), true);
  assert.equal(await c.compare(dnOf('alice'), 'mail', 'x@y'), false);
  assert.equal((await c.exop('1.3.6.1.4.1.4203.1.11.3')).value, `dn:${SEARCH_DN}`);
  await assert.rejects(c.del(dnOf('alice')), /Unwilling|read-only/i);
});

test('droits : anonyme limité au RootDSE ; un utilisateur ne lit que sa fiche', async () => {
  const s = await setup();
  const anon = ldaps(s);
  const root = (await anon.search('', { scope: 'base', attributes: ['+'] })).searchEntries[0];
  assert.equal(root.namingContexts, BASE);
  await assert.rejects(anon.search(BASE, { scope: 'sub' }), /InsufficientAccess|authentication required/i);
  const me = ldaps(s);
  await me.bind(dnOf('alice'), PWD);
  assert.deepEqual((await me.search(BASE, { scope: 'sub' })).searchEntries.map((e) => e.dn), [dnOf('alice')]);
});

test('TLS : bind en clair refusé par défaut, StartTLS et LDAPS acceptés ; « facultatif » accepte le clair', async () => {
  const s = await setup();
  const plain = client(`ldap://127.0.0.1:${s.port}`);
  await assert.rejects(plain.bind(dnOf('alice'), PWD), /Confidentiality|TLS required/i);
  const st = client(`ldap://127.0.0.1:${s.port}`);
  await st.startTLS(insecure());
  await st.bind(dnOf('alice'), PWD);
  const o = await setup({ tlsMode: 'optional' });
  await client(`ldap://127.0.0.1:${o.port}`).bind(dnOf('alice'), PWD);
});

test('notre propre client LDAP (fournisseur d’identité) fonctionne contre le serveur', async () => {
  const s = await setup();
  const cfg = { ...LDAP_PRESETS.openldap, groupBaseDn: `ou=groups,${BASE}`, url: `ldaps://127.0.0.1:${s.ldapsPort}`, tlsRejectUnauthorized: false, bindDn: SEARCH_DN, baseDn: BASE, preset: 'openldap' };
  const secrets = { bindPassword: SEARCH_PW };
  assert.deepEqual(await ldapTest({ ...cfg, ...secrets }, {}), { ok: true });
  const r = await ldapAuthenticate({ ...cfg, ...secrets }, { username: 'alice', password: PWD });
  assert.ok(r, 'authentifié');
});

test('verrouillage après une rafale d’échecs', async () => {
  const s = await setup();
  for (let i = 0; i < 5; i++) await canBind(s, dnOf('alice'), 'faux');
  assert.equal(await canBind(s, dnOf('alice'), PWD), false);
});

test('sans licence : aucun port ouvert ; licence retirée : ports fermés', async () => {
  const s = await setup({}, { licensed: false });
  assert.deepEqual(s.rt.status(s.st).listening, { ldap: false, ldaps: false });
  assert.ok(s.rt.health(s.st, { force: true }).issues.includes('LICENSE_REQUIRED'));
  s.license.on = true;
  await s.rt.apply(s.instance);
  assert.deepEqual(s.rt.status(s.st).listening, { ldap: true, ldaps: true });
  s.license.on = false;
  await s.rt.apply(s.instance);
  await assert.rejects(searcher(s));
});

test('trames malformées : connexion fermée, serveur toujours vivant', async () => {
  const s = await setup();
  const send = (bytes) => new Promise((resolve, reject) => {
    const sock = net.connect(s.port, '127.0.0.1', () => sock.write(bytes));
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('connexion non fermée')); }, 5000);
    sock.on('data', () => {}); sock.on('error', () => {}); sock.on('close', () => { clearTimeout(timer); resolve(); });
  });
  const nested = (n) => { let f = Buffer.from([0x87, 0x02, 0x63, 0x6e]); for (let i = 0; i < n; i++) f = Buffer.concat([Buffer.from([0xa2, 0x81, f.length]), f]); return f; };
  await send(Buffer.from('GET / HTTP/1.1\r\n\r\n'));
  await send(Buffer.from([0x30, 0x84, 0xff, 0xff, 0xff, 0xff]));
  await send(Buffer.from([0x30, 0x80, 0x00, 0x00]));
  await send(Buffer.from([0x30, 0x03, 0x02, 0x05, 0x01]));
  const deep = nested(40);
  const body = Buffer.concat([Buffer.from([0x04, 0x00, 0x0a, 0x01, 0x00, 0x0a, 0x01, 0x00, 0x02, 0x01, 0x00, 0x02, 0x01, 0x00, 0x01, 0x01, 0x00]), deep, Buffer.from([0x30, 0x00])]);
  await send(Buffer.concat([Buffer.from([0x30, 0x81, body.length + 6, 0x02, 0x01, 0x01, 0x63, 0x81, body.length]), body]));
  assert.equal(await canBind(s, dnOf('alice'), PWD), true);
});

test('StartTLS : octets en clair collés à la demande = connexion coupée', async () => {
  const s = await setup();
  const oid = Buffer.from('1.3.6.1.4.1.1466.20037');
  const req = Buffer.concat([Buffer.from([0x30, oid.length + 7, 0x02, 0x01, 0x01, 0x77, oid.length + 2, 0x80, oid.length]), oid]);
  const got = await new Promise((resolve) => {
    const chunks = [];
    const sock = net.connect(s.port, '127.0.0.1', () => sock.write(Buffer.concat([req, req])));
    sock.on('data', (d) => chunks.push(d)); sock.on('error', () => {}); sock.on('close', () => resolve(Buffer.concat(chunks)));
  });
  assert.ok(got.includes(Buffer.from('1.3.6.1.4.1.1466.20036')) && !got.includes(oid));
});

test('certificat auto-signé : chiffré au repos et réutilisé', async () => {
  const s = await setup();
  const [doc] = s.raw.cols.get('mod_ldap_server_certs').rows;
  assert.ok(doc.payload.ct && !JSON.stringify(doc).includes('PRIVATE KEY'));
  const pem = s.rt.certificate(s.st);
  await s.rt.apply(s.instance);
  assert.equal(s.rt.certificate(s.st), pem);
});
