import { createHash, timingSafeEqual, X509Certificate } from 'node:crypto';
import tls from 'node:tls';
import { readConfig, networkSignature, policySignature, ipMatcher } from './config.js';
import { allocateIds, buildDirectory, rootDse } from './directory.js';
import { createLockout } from './lockout.js';
import { generateSelfSigned } from './selfsigned.js';
import { handleConnection } from './ldap/session.js';
import { normalizeDn } from './ldap/dn.js';

const MOD = 'ldap-server';
export const FEATURE = 'ldap-server';
const DIRECTORY_TTL_MS = 30_000;
const HEALTH_EVERY_MS = 30_000;
const CERT_WARN_DAYS = 14;
const SELF_SIGNED_RENEW_DAYS = 30;
const MAX_VERIFY = 4; // vérifications argon2 simultanées
const DUMMY_ID = '000000000000000000000000';
const sha = (s) => createHash('sha256').update(String(s)).digest();
const stripV6 = (ip) => String(ip ?? '').replace(/^::ffff:/i, '');

/**
 * État d'exécution des serveurs LDAP (un par instance) : écoutes du cœur (`ctx.listeners.bindTcp`), arbre publié,
 * authentification par le portail. Le job `sync` (10 s) rapproche l'état de la configuration.
 */
export function createRuntime({ failDelayMs = 300, now = Date.now } = {}) {
  const servers = new Map();
  const queues = new Map();
  let ctx = null;
  let verifying = 0;
  const db = (id) => ctx.db.forInstance(id);

  function make(id) {
    return {
      id, name: '', cfg: null, errors: [], secure: null, certificatePem: '', certNotAfter: null, volatileCert: null, secretDigest: null,
      directory: null, directoryAt: 0, directoryKey: '', directoryError: null, bound: new Set(), bindError: null, sig: null, polSig: null,
      conns: new Set(), perIp: new Map(), rate: new Map(), allow: null, deny: null, lockout: createLockout(), flags: new Set(),
      counters: { connections: 0, authOk: 0, authFail: 0, searches: 0 }, failures: [],
      health: { status: 'unknown', issues: [] }, lastHealthAt: 0,
    };
  }

  // --- arbre publié -------------------------------------------------------------------------------------------------
  async function loadDirectory(st) {
    const cfg = st.cfg;
    const groups = [];
    for (const gid of cfg.groups) {
      const g = await ctx.users.resolveGroup(gid);
      if (g) groups.push({ id: String(g.id), name: g.name, memberIds: g.memberIds.map(String) });
    }
    const users = [];
    for (const id of [...new Set(groups.flatMap((g) => g.memberIds))].sort()) {
      const u = await ctx.users.resolve(id);
      if (u?.isActive && (u.username || u.email)) users.push(u);
    }
    const col = db(st.id).collection('ids');
    const uids = await allocateIds(col, 'user', users.map((u) => u.id), cfg.uidStart);
    const gids = await allocateIds(col, 'group', groups.map((g) => g.id), cfg.uidStart);
    return buildDirectory({ base: cfg.baseDn, users, groups, uids, gids, primaryGid: cfg.uidStart, loginShell: cfg.loginShell, homeTemplate: cfg.homeTemplate });
  }

  async function refreshDirectory(st, { force = false } = {}) {
    const key = JSON.stringify([st.cfg.baseDn, st.cfg.groups, st.cfg.uidStart, st.cfg.loginShell, st.cfg.homeTemplate]);
    if (!force && st.directory && st.directoryKey === key && now() - st.directoryAt < DIRECTORY_TTL_MS) return;
    try {
      st.directory = await loadDirectory(st); st.directoryAt = now(); st.directoryKey = key; st.directoryError = null;
    } catch (e) {
      // Fermé par défaut : sans arbre fiable, plus aucune entrée n'est publiée.
      st.directory = null; st.directoryError = 'DIRECTORY_UNAVAILABLE';
      ctx.logger.warn?.({ code: e?.code ?? 'FAILED' }, 'ldap-server : annuaire indisponible');
    }
  }

  // --- authentification ---------------------------------------------------------------------------------------------
  async function checkUser(st, target, password) {
    // Compte et groupes revérifiés à chaque bind : un retrait prend effet sans attendre le cycle de synchronisation.
    const u = await ctx.users.resolve(target.ref);
    if (!u?.isActive) return 'INACTIVE';
    if (!(u.groupIds ?? []).some((g) => st.cfg.groups.includes(String(g)))) return 'NOT_IN_GROUP';
    const app = await ctx.users.verifyAppPassword(target.ref, password, 'ldap');
    if (app?.ok) return null;
    if (st.cfg.requireAppPassword) return app?.reason ?? 'BAD_PASSWORD';
    return verifyPortal(target.ref, password);
  }

  async function verifyPortal(id, password) {
    if (verifying >= MAX_VERIFY) return 'BUSY';
    verifying++;
    try { const r = await ctx.users.verifyPassword(id, password); return r?.ok ? null : r?.reason ?? 'BAD_PASSWORD'; } finally { verifying--; }
  }

  function authenticator(st, ip) {
    return async (dn, password) => {
      const ndn = normalizeDn(dn);
      const key = ndn ?? 'invalid';
      const isService = ndn !== null && ndn === normalizeDn(st.cfg.bindDn) && !!st.secretDigest;
      const target = !isService && ndn ? st.directory?.users.find((e) => e.ndn === ndn) : null;
      const name = isService ? st.cfg.bindDn : target?.attrs.get('uid').values[0] ?? String(dn).slice(0, 128);
      const record = (ok, reason) => {
        if (ok) { st.counters.authOk++; st.lockout.success(key, ip); } else { st.counters.authFail++; st.failures.push(now()); if (st.failures.length > 2000) st.failures.shift(); if (reason !== 'LOCKED') st.lockout.failure(key, ip); }
        // Journal : jamais de mot de passe. Les binds réussis du compte de recherche ne sont pas tracés (un par requête d'application).
        if (!ok || !isService) db(st.id).collection('access').insertOne({ ts: new Date(), ip, user: name, ok, service: isService, reason: ok ? null : reason }).catch(() => {});
      };
      if (!st.lockout.allowed(key, ip)) { record(false, 'LOCKED'); return null; }
      let reason = null;
      try {
        if (password.length > 512) reason = 'INVALID';
        else if (isService) reason = timingSafeEqual(sha(password), st.secretDigest) ? null : 'BAD_PASSWORD';
        else if (target) reason = await checkUser(st, target, password);
        else {
          reason = 'UNKNOWN_USER';
          if (!st.cfg.requireAppPassword) await verifyPortal(DUMMY_ID, password); // même travail que pour un compte connu
        }
      } catch { reason = 'UNAVAILABLE'; }
      record(!reason, reason);
      if (reason) { await new Promise((r) => setTimeout(r, failDelayMs)); return null; }
      return isService ? { type: 'service', dn: st.cfg.bindDn } : { type: 'user', ref: target.ref, dn: target.dn };
    };
  }

  /** Entrées lisibles par une identité : tout pour le compte de recherche, sa propre fiche pour un utilisateur. */
  function view(st, identity) {
    const all = st.directory?.entries ?? [];
    if (identity.type === 'service') return all;
    // Les conteneurs restent utilisables comme base de recherche, sans être renvoyés.
    const containers = new Set([st.cfg.baseDn, `ou=users,${st.cfg.baseDn}`].map(normalizeDn));
    return all.flatMap((e) => (e.ref === identity.ref || e.ndn === 'cn=subschema' ? [e] : containers.has(e.ndn) ? [{ ...e, hidden: true }] : []));
  }

  // --- connexions ---------------------------------------------------------------------------------------------------
  function admit(st, ip) {
    const c = st.cfg;
    if (st.deny?.any && st.deny.test(ip)) return false;
    if (st.allow?.any && !st.allow.test(ip)) return false;
    if (st.conns.size >= c.maxConnections) return false;
    if (c.maxPerIp > 0 && (st.perIp.get(ip) ?? 0) >= c.maxPerIp) return false;
    if (c.connectionsPerMin > 0) {
      const t = now(); const e = st.rate.get(ip);
      if (!e || t - e.t > 60_000) { if (st.rate.size > 5000) st.rate.clear(); st.rate.set(ip, { n: 1, t }); } else if (++e.n > c.connectionsPerMin) return false;
    }
    return true;
  }

  function onSocket(st, socket, rawIp, ldaps) {
    const ip = stripV6(rawIp);
    socket.on('error', () => socket.destroy());
    if (!st.cfg || st.errors.length || !st.secure || !admit(st, ip)) { socket.destroy(); return; }
    st.conns.add(socket); st.counters.connections++; st.perIp.set(ip, (st.perIp.get(ip) ?? 0) + 1);
    socket.once('close', () => {
      st.conns.delete(socket);
      const n = (st.perIp.get(ip) ?? 1) - 1; if (n <= 0) st.perIp.delete(ip); else st.perIp.set(ip, n);
    });
    const channel = ldaps ? new tls.TLSSocket(socket, { isServer: true, secureContext: st.secure }) : socket;
    handleConnection(channel, {
      secure: ldaps, secureContext: st.secure, requireTls: st.cfg.tlsMode === 'required', idleMs: st.cfg.idleTimeoutSec * 1000,
      authenticate: authenticator(st, ip),
      view: (identity) => view(st, identity),
      rootDse: (secure) => rootDse(st.cfg.baseDn, { startTls: !secure }),
      onSearch: () => { st.counters.searches++; },
    });
  }

  // --- écoutes ------------------------------------------------------------------------------------------------------
  const endpoints = (st) => [
    { owner: st.id, port: st.cfg.port, ldaps: false },
    { owner: `${st.id}:tls`, port: st.cfg.ldapsPort, ldaps: true },
  ].filter((e) => e.port > 0);

  async function bind(st) {
    let error = null;
    for (const { owner, port, ldaps } of endpoints(st)) {
      try {
        let status;
        if (!st.bound.has(owner)) {
          status = await ctx.listeners.bindTcp(owner, { port, bindAddress: st.cfg.bindAddress, handler: (socket, info) => onSocket(st, socket, info.clientIp, ldaps) });
          st.bound.add(owner);
        } else {
          status = ctx.listeners.status(owner);
          if (!status?.tcp?.listening) status = await ctx.listeners.retry(owner);
        }
        if (status?.tcp && !status.tcp.listening) error = status.tcp.code ?? 'BIND_FAILED';
      } catch (e) { error = typeof e?.code === 'string' ? e.code : 'BIND_FAILED'; }
    }
    st.bindError = error;
  }
  async function unbind(st) {
    for (const s of st.conns) s.destroy();
    for (const owner of st.bound) await ctx.listeners.unbindTcp(owner).catch(() => {});
    st.bound.clear();
  }
  const listeningOn = (st, owner) => st.bound.has(owner) && !!ctx.listeners.status(owner)?.tcp?.listening;

  // --- certificat auto-signé (chiffré, AAD `ldapcert:<instance>`) ---------------------------------------------------
  const daysLeft = (pem) => { try { return (new Date(new X509Certificate(pem).validTo) - now()) / 86_400_000; } catch { return -1; } };
  async function loadSelfSigned(st, cfg, { regenerate = false } = {}) {
    const col = db(st.id).collection('certs');
    const fresh = (c) => c && daysLeft(c.certificatePem) > SELF_SIGNED_RENEW_DAYS;
    if (!regenerate) {
      if (fresh(st.volatileCert)) return st.volatileCert;
      const doc = await col.findOne({ key: 'selfsigned' }).catch(() => null);
      if (doc?.payload) { try { const c = JSON.parse(ctx.crypto.decrypt(doc.payload, `ldapcert:${st.id}`)); if (fresh(c)) return c; } catch { /* régénéré */ } }
    }
    const gen = await generateSelfSigned({ hosts: [...new Set([cfg.publicHost, 'localhost'].filter(Boolean))] });
    const c = { certificatePem: gen.certificatePem, privateKeyPem: gen.privateKeyPem };
    st.volatileCert = null;
    try { await col.updateOne({ key: 'selfsigned' }, { $set: { payload: ctx.crypto.encrypt(JSON.stringify(c), `ldapcert:${st.id}`), notAfter: gen.notAfter, createdAt: new Date() } }, { upsert: true }); } catch { st.volatileCert = c; }
    return c;
  }

  // --- application de la configuration ------------------------------------------------------------------------------
  async function applyNow(instance, { regenerateCert = false, force = false } = {}) {
    const id = String(instance.id);
    const st = servers.get(id) ?? make(id);
    servers.set(id, st);
    const { cfg, errors } = readConfig(instance.config);
    st.name = instance.name;
    if (!ctx.license?.hasFeature(FEATURE)) errors.push('LICENSE_REQUIRED');
    let secure = null; let notAfter = null; let pem = '';
    if (!errors.length) {
      try {
        if (cfg.tlsSource === 'selfsigned') { const c = await loadSelfSigned(st, cfg, { regenerate: regenerateCert }); Object.assign(cfg, c, { passphrase: '' }); }
        secure = tls.createSecureContext({ cert: cfg.certificatePem, key: cfg.privateKeyPem, passphrase: cfg.passphrase || undefined, minVersion: 'TLSv1.2' });
        notAfter = new Date(new X509Certificate(cfg.certificatePem).validTo); pem = cfg.certificatePem;
      } catch { errors.push('TLS_CERT_INVALID'); }
    }
    const digest = cfg.bindPassword ? sha(cfg.bindPassword) : null;
    cfg.bindPassword = ''; // le clair ne reste pas en mémoire
    const pol = policySignature(cfg, digest?.toString('hex') ?? null);
    if (st.polSig !== null && st.polSig !== pol) for (const s of st.conns) s.destroy();
    st.polSig = pol; st.secretDigest = digest;
    st.allow = ipMatcher(cfg.ipAllow); st.deny = ipMatcher(cfg.ipDeny);
    st.cfg = cfg; st.errors = [...new Set(errors)]; st.secure = secure; st.certificatePem = pem; st.certNotAfter = notAfter;
    if (st.errors.length) { await unbind(st); st.directory = null; st.sig = null; st.bindError = null; st.lastHealthAt = 0; return st; }
    await refreshDirectory(st, { force });
    const sig = networkSignature(cfg);
    if (st.sig !== null && st.sig !== sig) await unbind(st);
    const before = `${st.sig}|${st.bindError}`;
    await bind(st);
    st.sig = sig;
    if (before !== `${st.sig}|${st.bindError}`) st.lastHealthAt = 0;
    return st;
  }
  /** Une seule application à la fois par instance (attribution des numéros POSIX, écoutes). */
  function apply(instance, opts) {
    const id = String(instance.id);
    const next = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(() => applyNow(instance, opts));
    queues.set(id, next);
    return next;
  }

  // --- santé --------------------------------------------------------------------------------------------------------
  function health(st, { force = false } = {}) {
    const t = now();
    if (!force && t - st.lastHealthAt < HEALTH_EVERY_MS) return st.health;
    st.lastHealthAt = t;
    let status = 'ok'; const issues = [];
    const degrade = (code) => { if (status === 'ok') status = 'degraded'; issues.push(code); };
    if (st.errors.length) { status = 'down'; issues.push(...st.errors); }
    else if (st.bindError) { status = 'down'; issues.push(st.bindError); }
    else {
      if (st.directoryError) degrade(st.directoryError);
      else if (st.directory && !st.directory.users.length) degrade('NO_USERS');
      if (st.certNotAfter) {
        const days = (st.certNotAfter - t) / 86_400_000;
        if (days < 0) degrade('CERT_EXPIRED'); else if (days < CERT_WARN_DAYS) degrade('CERT_EXPIRING');
      }
    }
    st.health = { status, issues: [...new Set(issues)] };
    return st.health;
  }

  const emit = (st, type, payload, severity) => ctx.events.emit(`${MOD}.${type}`, { instanceId: st.id, ...payload }, { instanceId: st.id, severity });
  function transitions(st, h) {
    const flag = (name, on, up, down, payload) => {
      if (on && !st.flags.has(name)) { st.flags.add(name); emit(st, up, payload, 'warning'); } else if (!on && st.flags.has(name)) { st.flags.delete(name); if (down) emit(st, down, payload, 'info'); }
    };
    const port = st.bindError;
    flag('bind', !!port, 'bind_failed', 'bind_recovered', { code: port });
    flag('down', h.status === 'down' && !port, 'server_down', 'server_recovered', { issues: h.issues });
    flag('cert', h.issues.some((i) => i === 'CERT_EXPIRING' || i === 'CERT_EXPIRED'), 'cert_expiring', null, { expired: h.issues.includes('CERT_EXPIRED'), notAfter: st.certNotAfter?.toISOString() ?? null });
  }
  const recentFailures = (st) => { const limit = now() - 60_000; while (st.failures.length && st.failures[0] < limit) st.failures.shift(); return st.failures.length; };
  async function checkAuth(st) {
    const count = recentFailures(st);
    const threshold = Number(await ctx.getInstanceAlertThreshold(st.id, `${MOD}.auth_failures`)) || 20;
    if (count >= threshold && !st.flags.has('authf')) { st.flags.add('authf'); emit(st, 'auth_failures', { count }, 'warning'); } else if (count < threshold) st.flags.delete('authf');
  }

  return {
    init(c) { ctx = c; },
    servers,
    apply,
    health,
    get: (id) => servers.get(String(id)) ?? null,
    async sync(instance) {
      const st = await apply(instance);
      const h = health(st);
      transitions(st, h);
      await checkAuth(st);
      return { status: h.status === 'unknown' ? 'ok' : h.status };
    },
    async release(id, { forget = false } = {}) {
      const st = servers.get(String(id));
      if (!st) return;
      await unbind(st);
      st.sig = null; st.directory = null;
      if (forget) { servers.delete(String(id)); queues.delete(String(id)); }
    },
    status(st) {
      const c = st.cfg;
      return {
        instanceId: st.id, name: st.name, state: st.health.status, issues: st.health.issues ?? [],
        port: c?.port ?? null, ldapsPort: c?.ldapsPort ?? null, bindAddress: c?.bindAddress ?? null, publicHost: c?.publicHost || null,
        baseDn: c?.baseDn ?? null, tlsMode: c?.tlsMode ?? null, tlsSource: c?.tlsSource ?? null, certNotAfter: st.certNotAfter?.toISOString() ?? null,
        listening: c ? { ldap: listeningOn(st, st.id), ldaps: listeningOn(st, `${st.id}:tls`) } : { ldap: false, ldaps: false },
        users: st.directory?.users.length ?? 0, groups: st.directory?.groups.length ?? 0, connections: st.conns.size,
        counters: { ...st.counters }, recentFailures: recentFailures(st),
      };
    },
    /** Comptes et groupes publiés (aucun secret). */
    entries(st) {
      const one = (e, a) => e.attrs.get(a)?.values[0] ?? null;
      return {
        users: (st.directory?.users ?? []).map((e) => ({ dn: e.dn, uid: one(e, 'uid'), name: one(e, 'cn'), mail: one(e, 'mail'), uidNumber: Number(one(e, 'uidnumber')) })),
        groups: st.directory?.groups ?? [],
      };
    },
    /** Paramètres à recopier dans les clients (jamais le mot de passe de recherche). */
    clientSettings(st) {
      const c = st.cfg;
      if (!c) return null;
      return {
        host: c.publicHost || null, ldapPort: c.port || null, startTls: !!c.port, ldapsPort: c.ldapsPort || null, tlsRequired: c.tlsMode === 'required',
        baseDn: c.baseDn, userBaseDn: `ou=users,${c.baseDn}`, groupBaseDn: `ou=groups,${c.baseDn}`, bindDn: st.secretDigest ? c.bindDn : null,
        userFilter: '(objectClass=inetOrgPerson)', loginFilter: '(&(objectClass=inetOrgPerson)(|(uid={username})(mail={username})))', groupFilter: '(objectClass=groupOfNames)',
        attributes: { login: 'uid', email: 'mail', displayName: 'displayName', memberOf: 'memberOf', member: 'member', uuid: 'entryUUID' },
      };
    },
    certificate: (st) => st.certificatePem || null,
    async logs(id, { limit = 100, ok } = {}) {
      const f = {};
      if (typeof ok === 'boolean') f.ok = ok;
      return db(String(id)).collection('access').find(f).sort({ ts: -1 }).limit(Math.min(Math.max(limit, 1), 500)).toArray();
    },
  };
}
