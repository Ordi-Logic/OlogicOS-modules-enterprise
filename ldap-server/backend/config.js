import net from 'node:net';
import { normalizeDn, parseDn } from './ldap/dn.js';

/** Configuration d'un serveur LDAP : `instance.config` → objet validé. Aucune E/S. */
const CSV = (v) => String(v ?? '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
const bool = (v) => v === true || v === 'true';
const int = (v, d, min, max) => { if (v === undefined || v === null || v === '') return d; const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : NaN; };
const HOST_RE = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
export const GROUP_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function ipMatcher(list) {
  const bl = new net.BlockList(); let any = false;
  for (const e of list) {
    const [addr, bits] = e.split('/');
    const fam = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
    if (!fam) continue;
    try { if (bits === undefined) bl.addAddress(addr, fam); else bl.addSubnet(addr, Number(bits), fam); any = true; } catch { /* entrée ignorée */ }
  }
  return { any, test: (ip) => { try { return bl.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4'); } catch { return false; } } };
}
const validIp = (e) => { const [a, b] = String(e).split('/'); return (net.isIPv4(a) && (b === undefined || (/^\d+$/.test(b) && +b <= 32))) || (net.isIPv6(a) && (b === undefined || (/^\d+$/.test(b) && +b <= 128))); };

/** @returns {{ cfg: object, errors: string[] }} `errors` = codes génériques. */
export function readConfig(config = {}) {
  const errors = [];
  const baseDn = String(config.baseDn ?? '').trim() || 'dc=ologicos,dc=local';
  const parsedBase = parseDn(baseDn);
  if (!parsedBase?.length || parsedBase.some(([a]) => !['dc', 'o', 'ou'].includes(a))) errors.push('BASE_DN');
  const bindDn = String(config.bindDn ?? '').trim() || `cn=ldap-search,${baseDn}`;
  if (!errors.includes('BASE_DN') && !normalizeDn(bindDn)) errors.push('BIND_DN');
  const cfg = {
    port: int(config.port, 389, 0, 65535),
    ldapsPort: int(config.ldapsPort, 636, 0, 65535),
    bindAddress: String(config.bindAddress ?? '').trim() || '0.0.0.0',
    publicHost: String(config.publicHost ?? '').trim(),
    baseDn,
    groups: [...new Set(CSV(config.ologicosGroups))],
    bindDn,
    bindPassword: typeof config.bindPassword === 'string' ? config.bindPassword : '',
    requireAppPassword: bool(config.requireAppPassword),
    tlsMode: config.tlsMode === 'optional' ? 'optional' : 'required',
    tlsSource: config.tlsSource === 'vault' ? 'vault' : 'selfsigned',
    certificatePem: typeof config.certificatePem === 'string' ? config.certificatePem : '',
    privateKeyPem: typeof config.privateKeyPem === 'string' ? config.privateKeyPem : '',
    passphrase: typeof config.passphrase === 'string' ? config.passphrase : '',
    uidStart: int(config.uidStart, 20000, 1000, 2_000_000_000),
    loginShell: String(config.loginShell ?? '').trim() || '/bin/bash',
    homeTemplate: String(config.homeTemplate ?? '').trim() || '/home/%u',
    maxConnections: int(config.maxConnections, 200, 1, 2000),
    maxPerIp: int(config.maxPerIp, 50, 0, 2000),
    connectionsPerMin: int(config.connectionsPerMin, 600, 0, 100000),
    idleTimeoutSec: int(config.idleTimeoutSec, 300, 30, 86400),
    ipAllow: CSV(config.ipAllow), ipDeny: CSV(config.ipDeny),
  };
  if (!Number.isInteger(cfg.port) || !Number.isInteger(cfg.ldapsPort) || (!cfg.port && !cfg.ldapsPort) || cfg.port === cfg.ldapsPort) errors.push('PORT');
  if (!net.isIP(cfg.bindAddress)) errors.push('BIND_ADDRESS');
  if (cfg.publicHost && !net.isIP(cfg.publicHost) && !HOST_RE.test(cfg.publicHost)) errors.push('PUBLIC_HOST');
  if (!cfg.groups.length) errors.push('NO_GROUPS');
  if (cfg.groups.length > 100 || cfg.groups.some((g) => !GROUP_ID_RE.test(g))) errors.push('GROUP_ID');
  if (cfg.bindPassword && (cfg.bindPassword.length < 12 || cfg.bindPassword.length > 256)) errors.push('SEARCH_PASSWORD');
  if (cfg.tlsSource === 'vault' && !(cfg.certificatePem && cfg.privateKeyPem)) errors.push('TLS_CERT_MISSING');
  if (!Number.isInteger(cfg.uidStart)) errors.push('UID_START');
  if (!/^\/[A-Za-z0-9._/-]{1,128}$/.test(cfg.loginShell)) errors.push('LOGIN_SHELL');
  if (!/^\/[A-Za-z0-9._%/-]{1,200}$/.test(cfg.homeTemplate) || cfg.homeTemplate.includes('..')) errors.push('HOME_TEMPLATE');
  for (const k of ['maxConnections', 'maxPerIp', 'connectionsPerMin', 'idleTimeoutSec']) if (!Number.isInteger(cfg[k])) errors.push('LIMITS');
  if (cfg.ipAllow.some((e) => !validIp(e)) || cfg.ipDeny.some((e) => !validIp(e))) errors.push('IP');
  return { cfg, errors: [...new Set(errors)] };
}

export const networkSignature = (c) => `${c.port}|${c.ldapsPort}|${c.bindAddress}`;
/** Ce qui change le comportement des connexions ouvertes (elles sont alors fermées). */
export const policySignature = (c, secretDigest) => JSON.stringify([c.baseDn, c.groups, c.bindDn, secretDigest, c.requireAppPassword, c.tlsMode, c.tlsSource, c.certificatePem.slice(-64), c.ipAllow, c.ipDeny]);
