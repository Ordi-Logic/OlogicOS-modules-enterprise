/** Évaluation d'un filtre de recherche sur une entrée `{ attrs: Map<nomMinuscule, { name, values }> }`. */
import { normalizeDn } from './dn.js';

const DN_ATTRS = new Set(['member', 'memberof', 'entrydn']);
const fold = (attr, v) => (DN_ATTRS.has(attr) ? normalizeDn(v) ?? v.toLowerCase() : v.toLowerCase());
const compare = (a, b) => (/^-?\d+$/.test(a) && /^-?\d+$/.test(b) ? Number(a) - Number(b) : a < b ? -1 : a > b ? 1 : 0);

function substring(value, f) {
  let at = 0;
  if (f.initial !== null) { const i = f.initial.toLowerCase(); if (!value.startsWith(i)) return false; at = i.length; }
  for (const part of f.any) { const i = value.indexOf(part.toLowerCase(), at); if (i < 0) return false; at = i + part.length; }
  if (f.final !== null) { const e = f.final.toLowerCase(); if (value.length - e.length < at || !value.endsWith(e)) return false; }
  return true;
}

export function matches(entry, f) {
  if (f.type === 'and') return f.filters.every((x) => matches(entry, x));
  if (f.type === 'or') return f.filters.some((x) => matches(entry, x));
  if (f.type === 'not') return !matches(entry, f.filter);
  if (f.type === 'unsupported') return false;
  const found = entry.attrs.get(f.attr);
  if (!found) return false;
  if (f.type === 'present') return true;
  if (f.type === 'sub') return found.values.some((v) => substring(v.toLowerCase(), f));
  const want = fold(f.attr, f.value);
  if (f.type === 'eq') return found.values.some((v) => fold(f.attr, v) === want);
  return found.values.some((v) => (f.type === 'ge' ? compare(fold(f.attr, v), want) >= 0 : compare(fold(f.attr, v), want) <= 0));
}
