/** BER restreint à LDAPv3 (RFC 4511 §5.1) : étiquettes sur un octet, longueurs définies seulement. Aucune E/S. */

export class BerError extends Error {}

/** En-tête d'un élément à `off` → `{ tag, start, end }`, ou null s'il manque des octets. */
export function header(buf, off = 0) {
  if (buf.length < off + 2) return null;
  const tag = buf[off];
  if ((tag & 0x1f) === 0x1f) throw new BerError('TAG');
  const first = buf[off + 1];
  let len = first; let start = off + 2;
  if (first & 0x80) {
    const n = first & 0x7f;
    if (n === 0 || n > 4) throw new BerError('LENGTH');
    if (buf.length < start + n) return null;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[start + i];
    start += n;
  }
  return { tag, start, end: start + len };
}

/** Enfants directs d'un contenu construit → `[{ tag, value }]` (vues sur le tampon, sans copie). */
export function children(value, max = 1000) {
  const out = [];
  let off = 0;
  while (off < value.length) {
    const h = header(value, off);
    if (!h || h.end > value.length) throw new BerError('TRUNCATED');
    if (out.length >= max) throw new BerError('TOO_MANY');
    out.push({ tag: h.tag, value: value.subarray(h.start, h.end) });
    off = h.end;
  }
  return out;
}

export function readInt(value) {
  if (!value.length || value.length > 5) throw new BerError('INTEGER');
  let n = value[0] & 0x80 ? -1 : 0;
  for (const b of value) n = n * 256 + b;
  return n;
}

export function tlv(tag, ...parts) {
  const body = parts.length === 1 ? parts[0] : Buffer.concat(parts);
  const len = body.length;
  if (len < 128) return Buffer.concat([Buffer.from([tag, len]), body]);
  const bytes = [];
  for (let n = len; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256);
  return Buffer.concat([Buffer.from([tag, 0x80 | bytes.length, ...bytes]), body]);
}

export function int(n, tag = 0x02) {
  const bytes = [];
  let v = n;
  do { bytes.unshift(v & 0xff); v = Math.floor(v / 256); } while (v > 0);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(tag, Buffer.from(bytes));
}
export const str = (s, tag = 0x04) => tlv(tag, Buffer.from(String(s), 'utf8'));
export const bool = (b, tag = 0x01) => tlv(tag, Buffer.from([b ? 0xff : 0]));
export const seq = (...parts) => tlv(0x30, parts.length ? Buffer.concat(parts) : Buffer.alloc(0));
export const set = (...parts) => tlv(0x31, parts.length ? Buffer.concat(parts) : Buffer.alloc(0));
