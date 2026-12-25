/**
 * Une connexion LDAP sur un socket fourni par le cœur. Traitement sériel des messages ; lecture seule.
 * `opts` : `{ secureContext, requireTls, secure, authenticate(dn, password), view(identity), rootDse(secure), idleMs, onSearch() }`.
 */
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import { OP, OID, RESULT, frameLength, parseMessage, parsePagedControl, pagedControl, result, extendedResult, searchEntry } from './protocol.js';
import { matches } from './filter.js';
import { normalizeDn, parseDn } from './dn.js';

const MAX_PENDING = 100;
const MAX_CURSORS = 5;
const MAX_RESULTS = 10_000;
const WRITE_OPS = new Map([[OP.modifyRequest, OP.modifyResponse], [OP.addRequest, OP.addResponse], [OP.delRequest, OP.delResponse], [OP.modifyDnRequest, OP.modifyDnResponse]]);

/** Attributs demandés (RFC 4511 §4.5.1.8) : vide ou `*` = utilisateurs, `+` = opérationnels, `1.1` = aucun. */
function select(entry, requested, typesOnly) {
  const wanted = new Set(requested.map((a) => a.toLowerCase()));
  const user = wanted.size === 0 || wanted.has('*');
  const out = [];
  for (const [key, a] of entry.attrs) {
    if (wanted.has(key) || (a.operational ? wanted.has('+') : user)) out.push([a.name, typesOnly ? [] : a.values]);
  }
  return out;
}

function inScope(ndn, base, scope) {
  if (scope === 0) return ndn === base;
  const under = base === '' ? ndn !== '' : ndn.endsWith(`,${base}`);
  if (scope === 2) return under || ndn === base;
  return under && parseDn(ndn).length === parseDn(base).length + 1;
}

export function handleConnection(raw, opts) {
  let socket = raw;
  let secure = !!opts.secure;
  let identity = null;
  let buf = Buffer.alloc(0);
  let pending = 0;
  let closed = false;
  let chain = Promise.resolve();
  const cursors = new Map();

  const close = () => { closed = true; socket.destroy(); };
  const send = (data) => new Promise((resolve) => {
    if (closed || socket.destroyed) return resolve();
    if (socket.write(data)) return resolve();
    const done = () => { socket.off('drain', done); socket.off('close', done); resolve(); };
    socket.once('drain', done); socket.once('close', done);
  });
  const disconnect = () => { if (!closed && !socket.destroyed) socket.write(extendedResult(0, RESULT.protocolError, { name: OID.notice })); close(); };

  async function search(msg) {
    const done = (code, diag, controls) => send(result(msg.id, OP.searchDone, code, diag, controls));
    const base = normalizeDn(msg.base);
    if (base === null) return done(RESULT.protocolError, 'invalid DN');
    const paged = msg.controls.find((c) => c.type === OID.paged);
    let entries; let limited = false; let cursorId = null; let size = Infinity; let offset = 0;
    if (base === '' && msg.scope === 0) entries = [opts.rootDse(secure)].filter((e) => matches(e, msg.filter));
    else {
      if (!identity) return done(RESULT.insufficientAccessRights, 'authentication required');
      if (paged) {
        let p;
        try { p = parsePagedControl(paged.value); } catch { return done(RESULT.protocolError, 'invalid paged control'); }
        const cur = p.cookie ? cursors.get(p.cookie) : null;
        if (p.cookie && (!cur || cur.signature !== msg.signature)) return done(RESULT.unwillingToPerform, 'invalid cookie');
        if (p.cookie) cursors.delete(p.cookie);
        if (p.size <= 0 && p.cookie) return done(RESULT.success, '', [pagedControl(0, '')]);
        size = p.size > 0 ? p.size : Infinity;
        if (cur) ({ entries, offset, limited } = cur);
      }
      if (!entries) {
        const visible = opts.view(identity);
        if (base !== '' && !visible.some((e) => e.ndn === base)) return done(RESULT.noSuchObject);
        entries = visible.filter((e) => (!e.hidden || (e.ndn === base && e.ndn === 'cn=subschema')) && inScope(e.ndn, base, msg.scope) && matches(e, msg.filter));
        const max = msg.sizeLimit > 0 ? Math.min(msg.sizeLimit, MAX_RESULTS) : MAX_RESULTS;
        if (entries.length > max) { entries = entries.slice(0, max); limited = true; }
        opts.onSearch?.();
      }
    }
    const page = entries.slice(offset, offset + size);
    for (const e of page) { if (closed) return; await send(searchEntry(msg.id, e.dn, select(e, msg.attributes, msg.typesOnly))); }
    const next = offset + page.length;
    if (paged && next < entries.length) {
      cursorId = randomBytes(8).toString('hex');
      if (cursors.size >= MAX_CURSORS) cursors.delete(cursors.keys().next().value);
      cursors.set(cursorId, { entries, offset: next, limited, signature: msg.signature });
    }
    return done(limited && !cursorId ? RESULT.sizeLimitExceeded : RESULT.success, '', paged ? [pagedControl(entries.length, cursorId ?? '')] : []);
  }

  async function bind(msg) {
    identity = null; cursors.clear(); // RFC 4511 §4.2.1 : tout bind annule l'état précédent
    const reply = (code, diag) => send(result(msg.id, OP.bindResponse, code, diag));
    if (msg.version !== 3) return reply(RESULT.protocolError, 'LDAPv3 only');
    if (msg.simple === null) return reply(RESULT.authMethodNotSupported, 'simple bind only');
    if (!msg.name && !msg.simple) return reply(RESULT.success); // anonyme : seul le RootDSE reste lisible
    if (!msg.name || !msg.simple) return reply(RESULT.unwillingToPerform, 'unauthenticated bind refused');
    if (opts.requireTls && !secure) return reply(RESULT.confidentialityRequired, 'TLS required');
    const who = await opts.authenticate(msg.name, msg.simple);
    if (!who) return reply(RESULT.invalidCredentials);
    identity = who;
    return reply(RESULT.success);
  }

  async function extended(msg) {
    if (msg.name === OID.whoAmI) return send(extendedResult(msg.id, RESULT.success, { value: identity ? `dn:${identity.dn}` : '' }));
    if (msg.name !== OID.startTls) return send(extendedResult(msg.id, RESULT.protocolError, { diag: 'unsupported operation' }));
    if (secure || !opts.secureContext) return send(extendedResult(msg.id, secure ? RESULT.unwillingToPerform : RESULT.unavailable, { name: OID.startTls }));
    // Aucun octet en clair ne doit suivre la demande : sinon il serait traité comme reçu sous TLS (injection).
    if (buf.length || pending > 1) return disconnect();
    raw.removeListener('data', onData);
    await send(extendedResult(msg.id, RESULT.success, { name: OID.startTls }));
    identity = null; cursors.clear(); secure = true;
    socket = new tls.TLSSocket(raw, { isServer: true, secureContext: opts.secureContext });
    attach(socket);
  }

  async function handle(frame) {
    let msg;
    try { msg = parseMessage(frame); } catch { return disconnect(); }
    if (msg.op === OP.unbindRequest) { closed = true; socket.end(); return; }
    if (msg.op === OP.abandonRequest) return;
    const known = msg.controls.every((c) => !c.critical || (c.type === OID.paged && msg.op === OP.searchRequest));
    const responseTag = msg.op === OP.bindRequest ? OP.bindResponse : msg.op === OP.searchRequest ? OP.searchDone : msg.op === OP.compareRequest ? OP.compareResponse : WRITE_OPS.get(msg.op);
    if (msg.op === OP.extendedRequest) return extended(msg);
    if (responseTag === undefined) return disconnect();
    if (!known) return send(result(msg.id, responseTag, RESULT.unavailableCriticalExtension));
    if (msg.op === OP.bindRequest) return bind(msg);
    if (msg.op === OP.searchRequest) return search(msg);
    if (msg.op === OP.compareRequest) {
      const answer = (code) => send(result(msg.id, responseTag, code));
      if (!identity) return answer(RESULT.insufficientAccessRights);
      const ndn = normalizeDn(msg.entry);
      const entry = opts.view(identity).find((e) => e.ndn === ndn);
      if (!entry) return answer(RESULT.noSuchObject);
      if (!entry.attrs.has(msg.attr)) return answer(RESULT.noSuchAttribute);
      return answer(matches(entry, { type: 'eq', attr: msg.attr, value: msg.value }) ? RESULT.compareTrue : RESULT.compareFalse);
    }
    return send(result(msg.id, responseTag, RESULT.unwillingToPerform, 'read-only directory'));
  }

  function onData(chunk) {
    if (closed) return;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    try {
      let n;
      while ((n = frameLength(buf)) !== null) {
        const frame = buf.subarray(0, n);
        buf = buf.subarray(n);
        if (++pending > MAX_PENDING) return close();
        chain = chain.then(() => (closed ? null : handle(frame))).catch(() => close()).finally(() => { pending--; });
      }
    } catch { disconnect(); }
  }

  function attach(s) {
    s.on('data', onData);
    s.on('error', () => close());
  }

  raw.setTimeout?.(opts.idleMs ?? 300_000, () => close());
  attach(raw);
  return { close };
}
