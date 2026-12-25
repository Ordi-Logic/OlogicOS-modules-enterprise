import { readConfig } from './config.js';
import { runtime } from './state.js';

// ctx.instance est résolu par le cœur ; sa configuration brute n'est JAMAIS renvoyée.
const serverOf = async (ctx) => runtime.get(ctx.instance.id) ?? runtime.apply(ctx.instance);
const instanceId = (ctx) => String(ctx.instance.id);

export async function getStatus(_args, ctx) {
  const st = await serverOf(ctx);
  runtime.health(st);
  return runtime.status(st);
}

export async function checkConfig(_args, ctx) {
  const { cfg, errors } = readConfig(ctx.instance.config);
  const st = await serverOf(ctx);
  runtime.health(st);
  return {
    instanceId: instanceId(ctx), valid: errors.length === 0, errors, issues: st.health.issues ?? [],
    port: cfg.port, ldapsPort: cfg.ldapsPort, baseDn: cfg.baseDn, tlsMode: cfg.tlsMode, groups: cfg.groups.length,
    searchAccount: !!st.secretDigest, requireAppPassword: cfg.requireAppPassword,
  };
}

/** Journal d'authentification : adresses IP masquées, jamais de mot de passe. */
export async function tailAuthLog(args, ctx) {
  const limit = Math.min(Math.max(Number(args?.limit) || 50, 1), 200);
  const rows = await runtime.logs(ctx.instance.id, { limit, ok: typeof args?.ok === 'boolean' ? args.ok : undefined });
  const mask = (ip) => String(ip ?? '').replace(/(\d+\.\d+)\.\d+\.\d+$/, '$1.x.x').replace(/(:[0-9a-f]*){4}$/i, ':x:x:x:x');
  return { instanceId: instanceId(ctx), entries: rows.map((r) => ({ ts: r.ts, ip: mask(r.ip), user: r.user, ok: r.ok, service: r.service, reason: r.reason ?? null })) };
}

export async function getClientSettings(_args, ctx) {
  const st = await serverOf(ctx);
  return { instanceId: instanceId(ctx), settings: runtime.clientSettings(st) };
}

export async function reloadServer(_args, ctx) {
  const st = await runtime.apply(ctx.instance, { force: true });
  runtime.health(st, { force: true });
  return runtime.status(st);
}
