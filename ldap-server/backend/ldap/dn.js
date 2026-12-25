/** Noms distinctifs (RFC 4514) : découpage, échappement et forme de comparaison. */

/** `uid=a\,b,ou=users,dc=x` → `[['uid','a,b'],['ou','users'],['dc','x']]`, ou null si illisible (les RDN multi-valués sont refusés). */
export function parseDn(dn) {
  const s = String(dn ?? '');
  if (s.length > 2048) return null;
  if (!s.trim()) return [];
  const rdns = []; let attr = null; let bytes = []; let trailing = 0;
  const push = () => {
    if (attr === null) return false;
    const value = Buffer.from(bytes.slice(0, bytes.length - trailing)).toString('utf8');
    if (!attr || !value) return false;
    rdns.push([attr, value]); attr = null; bytes = []; trailing = 0;
    return true;
  };
  let name = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (attr === null) {
      if (c === '=') { attr = name.trim().toLowerCase(); name = ''; } else if (c === ',' || c === '+') return null; else name += c;
      continue;
    }
    if (c === '\\') {
      const hex = s.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) { bytes.push(parseInt(hex, 16)); i += 2; } else if (i + 1 < s.length) { bytes.push(...Buffer.from(s[++i])); } else return null;
      trailing = 0;
      continue;
    }
    if (c === ',' || c === ';') { if (!push()) return null; continue; }
    if (c === '+') return null;
    if (c === ' ' && !bytes.length) continue;
    const ch = /[\ud800-\udbff]/.test(c) ? s.slice(i, ++i + 1) : c;
    bytes.push(...Buffer.from(ch));
    trailing = c === ' ' ? trailing + 1 : 0;
  }
  return push() ? rdns : null;
}

export const escapeDnValue = (v) => String(v).replace(/[\\,+"<>;=]/g, '\\$&').replace(/\0/g, '\\00').replace(/^[ #]/, '\\$&').replace(/ $/, '\\ ');

/** Forme de comparaison (insensible à la casse et aux espaces), ou null. */
export function normalizeDn(dn) {
  const p = Array.isArray(dn) ? dn : parseDn(dn);
  return p ? p.map(([a, v]) => `${a}=${escapeDnValue(v.toLowerCase())}`).join(',') : null;
}
