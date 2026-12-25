/** Messages LDAPv3 : décodage des requêtes, encodage des réponses. Aucune E/S. */
import { BerError, children, header, readInt, seq, set, str, int, tlv } from './ber.js';

export const OP = Object.freeze({
  bindRequest: 0x60, bindResponse: 0x61, unbindRequest: 0x42, searchRequest: 0x63, searchEntry: 0x64, searchDone: 0x65,
  modifyRequest: 0x66, modifyResponse: 0x67, addRequest: 0x68, addResponse: 0x69, delRequest: 0x4a, delResponse: 0x6b,
  modifyDnRequest: 0x6c, modifyDnResponse: 0x6d, compareRequest: 0x6e, compareResponse: 0x6f, abandonRequest: 0x50,
  extendedRequest: 0x77, extendedResponse: 0x78,
});
export const RESULT = Object.freeze({
  success: 0, protocolError: 2, sizeLimitExceeded: 4, compareFalse: 5, compareTrue: 6, authMethodNotSupported: 7,
  unavailableCriticalExtension: 12, confidentialityRequired: 13, noSuchAttribute: 16, noSuchObject: 32, invalidCredentials: 49,
  insufficientAccessRights: 50, busy: 51, unavailable: 52, unwillingToPerform: 53, other: 80,
});
export const OID = Object.freeze({
  startTls: '1.3.6.1.4.1.1466.20037', whoAmI: '1.3.6.1.4.1.4203.1.11.3', notice: '1.3.6.1.4.1.1466.20036', paged: '1.2.840.113556.1.4.319',
});
export const MAX_MESSAGE = 64 * 1024;
const MAX_FILTER_DEPTH = 20;
const MAX_FILTER_NODES = 500;

const text = (v) => v.toString('utf8');
const need = (cond) => { if (!cond) throw new BerError('MALFORMED'); };

/** Longueur du premier message complet du tampon, ou null. Lève si le message annoncé est trop gros ou n'est pas une SEQUENCE. */
export function frameLength(buf, max = MAX_MESSAGE) {
  if (buf.length && buf[0] !== 0x30) throw new BerError('NOT_LDAP');
  const h = header(buf);
  if (!h) return null;
  if (h.end > max) throw new BerError('TOO_LARGE');
  return h.end <= buf.length ? h.end : null;
}

function parseFilter(node, depth, budget) {
  need(depth <= MAX_FILTER_DEPTH && budget.n-- > 0);
  const { tag, value } = node;
  if (tag === 0xa0 || tag === 0xa1) return { type: tag === 0xa0 ? 'and' : 'or', filters: children(value).map((c) => parseFilter(c, depth + 1, budget)) };
  if (tag === 0xa2) { const [c, extra] = children(value); need(c && !extra); return { type: 'not', filter: parseFilter(c, depth + 1, budget) }; }
  if (tag === 0x87) return { type: 'present', attr: text(value).toLowerCase() };
  if ([0xa3, 0xa5, 0xa6, 0xa8].includes(tag)) {
    const [a, v] = children(value); need(a && v);
    return { type: { 0xa3: 'eq', 0xa5: 'ge', 0xa6: 'le', 0xa8: 'eq' }[tag], attr: text(a.value).toLowerCase(), value: text(v.value) };
  }
  if (tag === 0xa4) {
    const [a, parts] = children(value); need(a && parts);
    const f = { type: 'sub', attr: text(a.value).toLowerCase(), initial: null, any: [], final: null };
    for (const p of children(parts.value, 20)) {
      if (p.tag === 0x80) f.initial = text(p.value); else if (p.tag === 0x81) f.any.push(text(p.value)); else if (p.tag === 0x82) f.final = text(p.value); else need(false);
    }
    return f;
  }
  if (tag === 0xa9) return { type: 'unsupported' }; // filtres à règle de correspondance : jamais vrais
  throw new BerError('FILTER');
}

function parseControls(node) {
  return children(node.value, 20).map((c) => {
    const [type, ...rest] = children(c.value, 3); need(type);
    let critical = false; let value = null;
    for (const r of rest) { if (r.tag === 0x01) critical = r.value[0] !== 0; else if (r.tag === 0x04) value = r.value; }
    return { type: text(type.value), critical, value };
  });
}

/** Message complet → `{ id, op, controls, …champs de l'opération }`. */
export function parseMessage(buf) {
  const h = header(buf);
  need(h && h.tag === 0x30 && h.end === buf.length);
  const [idNode, opNode, ctl] = children(buf.subarray(h.start, h.end), 3);
  need(idNode?.tag === 0x02 && opNode);
  const id = readInt(idNode.value);
  need(id >= 0 && id <= 0x7fffffff);
  const msg = { id, op: opNode.tag, controls: ctl?.tag === 0xa0 ? parseControls(ctl) : [] };
  if (msg.op === OP.bindRequest) {
    const [ver, name, auth] = children(opNode.value, 3); need(ver && name && auth);
    Object.assign(msg, { version: readInt(ver.value), name: text(name.value), simple: auth.tag === 0x80 ? text(auth.value) : null });
  } else if (msg.op === OP.searchRequest) {
    const f = children(opNode.value, 8); need(f.length === 8);
    Object.assign(msg, {
      base: text(f[0].value), scope: readInt(f[1].value), sizeLimit: readInt(f[3].value), typesOnly: f[5].value[0] !== 0,
      filter: parseFilter(f[6], 0, { n: MAX_FILTER_NODES }), attributes: children(f[7].value, 200).map((a) => text(a.value)),
      signature: Buffer.concat([f[0].value, f[1].value, f[6].value, f[7].value]).toString('base64'),
    });
    need(msg.scope >= 0 && msg.scope <= 2);
  } else if (msg.op === OP.compareRequest) {
    const [entry, ava] = children(opNode.value, 2); need(entry && ava);
    const [a, v] = children(ava.value, 2); need(a && v);
    Object.assign(msg, { entry: text(entry.value), attr: text(a.value).toLowerCase(), value: text(v.value) });
  } else if (msg.op === OP.extendedRequest) {
    const [name] = children(opNode.value, 2); need(name?.tag === 0x80);
    msg.name = text(name.value);
  }
  return msg;
}

export function parsePagedControl(value) {
  const h = header(value ?? Buffer.alloc(0));
  need(h && h.tag === 0x30);
  const [size, cookie] = children(value.subarray(h.start, h.end), 2); need(size && cookie);
  return { size: readInt(size.value), cookie: cookie.value.toString('hex') };
}
export const pagedControl = (total, cookieHex) => ({ type: OID.paged, value: seq(int(total), tlv(0x04, Buffer.from(cookieHex, 'hex'))) });

const message = (id, op, controls = []) => seq(int(id), op, ...(controls.length ? [tlv(0xa0, ...controls.map((c) => seq(str(c.type), tlv(0x04, c.value))))] : []));
const resultFields = (code, diag = '') => [int(code, 0x0a), str(''), str(diag)];

export const result = (id, tag, code, diag, controls) => message(id, tlv(tag, ...resultFields(code, diag)), controls);
export const extendedResult = (id, code, { diag = '', name, value } = {}) => message(id, tlv(OP.extendedResponse, ...resultFields(code, diag), ...(name ? [str(name, 0x8a)] : []), ...(value !== undefined ? [str(value, 0x8b)] : [])));
/** `attributes` : `[[nom, valeurs[]]]`. */
export const searchEntry = (id, dn, attributes) => message(id, tlv(OP.searchEntry, str(dn), seq(...attributes.map(([name, values]) => seq(str(name), set(...values.map((v) => str(v))))))));
