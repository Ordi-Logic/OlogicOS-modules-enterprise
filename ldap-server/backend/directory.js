/**
 * Arbre publié : `<base>` → `ou=users`, `ou=groups`. Construit à partir des seuls membres actifs des groupes choisis.
 * Aucune E/S hormis l'attribution des numéros POSIX (collection `ids`, jamais réattribués).
 */
import { createHash } from 'node:crypto';
import { escapeDnValue, normalizeDn, parseDn } from './ldap/dn.js';

/** UUID stable dérivé de l'identifiant interne (entryUUID). */
export function entryUuid(seed) {
  const h = createHash('sha256').update(`ologicos-ldap:${seed}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Numéros POSIX : `refs` → Map ref → numéro. Un numéro attribué reste réservé, même si le compte disparaît. */
export async function allocateIds(col, kind, refs, start) {
  const rows = await col.find({ kind }).toArray();
  const map = new Map(rows.map((r) => [r.ref, r.num]));
  let next = rows.reduce((m, r) => Math.max(m, r.num), start);
  for (const ref of refs) {
    if (map.has(ref)) continue;
    const num = ++next;
    await col.insertOne({ kind, ref, num });
    map.set(ref, num);
  }
  return map;
}

function entry(dn, attributes, { operational = {}, ref = null, hidden = false } = {}) {
  const attrs = new Map();
  const add = (name, value, op) => {
    const values = (Array.isArray(value) ? value : [value]).filter((v) => v !== null && v !== undefined && String(v) !== '').map(String);
    if (values.length) attrs.set(name.toLowerCase(), { name, values, operational: op });
  };
  for (const [name, v] of Object.entries(attributes)) add(name, v, false);
  for (const [name, v] of Object.entries(operational)) add(name, v, true);
  add('entryDN', dn, true);
  return { dn, ndn: normalizeDn(dn), attrs, ref, hidden };
}

export function rootDse(base, { startTls }) {
  return entry('', { objectClass: ['top'] }, {
    operational: {
      namingContexts: base, supportedLDAPVersion: '3', subschemaSubentry: 'cn=subschema', vendorName: 'OlogicOS',
      supportedControl: '1.2.840.113556.1.4.319',
      supportedExtension: [...(startTls ? ['1.3.6.1.4.1.1466.20037'] : []), '1.3.6.1.4.1.4203.1.11.3'],
    },
  });
}

/** `cn=subschema` minimal : lu par certains clients avant toute recherche. Invisible aux recherches sur la base. */
const subschema = () => entry('cn=subschema', { objectClass: ['top', 'subschema'], cn: 'subschema' }, {
  hidden: true, // lisible par une recherche sur sa propre base seulement
  operational: { objectClasses: ["( 2.5.6.0 NAME 'top' ABSTRACT MUST objectClass )"], attributeTypes: ["( 2.5.4.0 NAME 'objectClass' )"] },
});

const clean = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim(); // eslint-disable-line no-control-regex
const posixName = (s) => clean(s).toLowerCase().replace(/@.*$/, '').replace(/[^a-z0-9._-]/g, '-').replace(/^[^a-z_]+/, '').slice(0, 32) || 'user';

/** Login unique : l'identifiant OlogicOS s'il existe, sinon la partie locale du courriel (suffixée du numéro en cas de collision). */
function logins(users, uids) {
  const taken = new Set(users.map((u) => u.username?.toLowerCase()).filter(Boolean));
  const out = new Map();
  for (const u of [...users].sort((a, b) => uids.get(a.id) - uids.get(b.id))) {
    let name = u.username?.toLowerCase();
    if (!name) { name = posixName(u.email); if (taken.has(name)) name = `${name}-${uids.get(u.id)}`; taken.add(name); }
    out.set(u.id, name);
  }
  return out;
}

/**
 * @param users comptes `{ id, username, email, displayName, firstName, lastName, sshPublicKeys }`
 * @param groups `{ id, name, memberIds }` (groupes choisis seulement)
 */
export function buildDirectory({ base, users, groups, uids, gids, primaryGid, loginShell, homeTemplate }) {
  const [rdnAttr, rdnValue] = parseDn(base)[0];
  const baseClass = rdnAttr === 'dc' ? ['top', 'dcObject', 'organization'] : rdnAttr === 'ou' ? ['top', 'organizationalUnit'] : ['top', 'organization'];
  const usersDn = `ou=users,${base}`;
  const groupsDn = `ou=groups,${base}`;
  const names = logins(users, uids);
  const userDn = (id) => `uid=${escapeDnValue(names.get(id))},${usersDn}`;

  const used = new Set(['ologicos']);
  const published = groups.map((g) => {
    let cn = clean(g.name) || g.id;
    if (used.has(cn.toLowerCase())) cn = `${cn}-${gids.get(g.id)}`;
    used.add(cn.toLowerCase());
    const members = g.memberIds.filter((id) => names.has(id));
    return { ...g, cn, members, dn: `cn=${escapeDnValue(cn)},${groupsDn}` };
  });

  const entries = [
    entry(base, { objectClass: baseClass, [rdnAttr]: rdnValue, ...(rdnAttr === 'dc' ? { o: rdnValue } : {}) }, { operational: { entryUUID: entryUuid(base), hasSubordinates: 'TRUE' } }),
    entry(usersDn, { objectClass: ['top', 'organizationalUnit'], ou: 'users' }, { operational: { entryUUID: entryUuid(usersDn) } }),
    entry(groupsDn, { objectClass: ['top', 'organizationalUnit'], ou: 'groups' }, { operational: { entryUUID: entryUuid(groupsDn) } }),
    subschema(),
  ];
  for (const u of users) {
    const uid = names.get(u.id);
    const display = clean(u.displayName) || uid;
    const keys = (u.sshPublicKeys ?? []).map(clean);
    entries.push(entry(userDn(u.id), {
      objectClass: ['top', 'person', 'organizationalPerson', 'inetOrgPerson', 'posixAccount', ...(keys.length ? ['ldapPublicKey'] : [])],
      uid, cn: display, sn: clean(u.lastName) || display, givenName: clean(u.firstName), displayName: display, mail: clean(u.email),
      uidNumber: uids.get(u.id), gidNumber: primaryGid, homeDirectory: homeTemplate.replaceAll('%u', uid), loginShell,
      sshPublicKey: keys, memberOf: published.filter((g) => g.members.includes(u.id)).map((g) => g.dn),
    }, { operational: { entryUUID: entryUuid(u.id) }, ref: u.id }));
  }
  entries.push(entry(`cn=ologicos,${groupsDn}`, { objectClass: ['top', 'posixGroup'], cn: 'ologicos', gidNumber: primaryGid }, { operational: { entryUUID: entryUuid('primary') } }));
  for (const g of published) {
    entries.push(entry(g.dn, {
      objectClass: ['top', 'posixGroup', ...(g.members.length ? ['groupOfNames'] : [])], cn: g.cn, gidNumber: gids.get(g.id),
      member: g.members.map(userDn), memberUid: g.members.map((id) => names.get(id)),
    }, { operational: { entryUUID: entryUuid(g.id) } }));
  }
  return { entries, users: entries.filter((e) => e.ref), groups: published.map((g) => ({ id: g.id, name: g.cn, members: g.members.length })) };
}
