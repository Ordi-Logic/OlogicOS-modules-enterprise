// Logs de pods : lecture bornée, et suivi en direct PRIVÉ par session (`emitToUser`, jamais le bus).
// Aucune ligne n'est écrite dans les journaux serveur. Le contenu est une donnée non fiable.
import { randomUUID } from 'node:crypto';
import { createClient } from './client.js';
import { RESOURCES, pathOf } from './resources.js';
import { KubeError, assertVisible, clampInt, containerName, dnsName, namespace } from './validate.js';

const MAX_PER_SOCKET = 3;
const MAX_LIFETIME_MS = 60 * 60_000;
const MAX_LINE = 4000;
const FLUSH_MS = 200;
const MAX_PENDING = 1000; // par lot : au-delà, les lignes sont comptées mais pas envoyées
const MAX_BYTES = 512 * 1024 * 1024;

const TS = /^(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)) ?(.*)$/s;
export function parseLine(l) {
  const m = TS.exec(l);
  return { ts: m?.[1] ?? null, text: (m ? m[2] : l).slice(0, MAX_LINE) };
}
const logPath = (a) => `${pathOf(RESOURCES.pods, namespace(a.namespace), dnsName(a.pod))}/log`;
const container = (a) => (a.container ? { container: containerName(a.container) } : {});

export async function readLogs(instance, ctx, a) {
  const text = await createClient(instance, ctx).get(logPath(a), {
    ...container(a), tailLines: clampInt(a.tail, 1, 1000, 200), timestamps: true, limitBytes: 1024 * 1024, ...(a.previous ? { previous: true } : {}),
  }, { responseType: 'text', accept: '*/*' });
  return String(text ?? '').split('\n').filter(Boolean).map(parseLine);
}

export function registerLogStreams(ctx) {
  const sessions = new Map(); // streamId → { socketId, instanceId, ctl, timer }
  const close = (id) => { const s = sessions.get(id); if (!s) return; sessions.delete(id); clearTimeout(s.timer); s.ctl.abort(); };
  const closeWhere = (fn) => { for (const [id, s] of [...sessions]) if (fn(s)) close(id); };

  ctx.realtime.onClientMessage('kubernetes.logs-subscribe', async ({ user, socketId }, a = {}) => {
    if (!['admin', 'operator'].includes(user?.role)) throw new KubeError('FORBIDDEN');
    if (typeof a.instanceId !== 'string') throw new KubeError('invalid_input');
    const inst = await ctx.getInstance(a.instanceId);
    assertVisible(user, inst);
    const path = logPath(a);
    if ([...sessions.values()].filter((s) => s.socketId === socketId).length >= MAX_PER_SOCKET) throw new KubeError('too_many_streams');
    const streamId = randomUUID();
    const s = { socketId, instanceId: inst.id, ctl: new AbortController(), timer: setTimeout(() => close(streamId), MAX_LIFETIME_MS) };
    s.timer.unref?.();
    sessions.set(streamId, s); // réservé avant l'await : la limite reste fiable
    const emit = (extra) => ctx.realtime.emitToUser(user.id, 'kubernetes.log-lines', { streamId, ...extra });
    let lines;
    try {
      lines = await createClient(inst, ctx).stream(path, { ...container(a), follow: true, timestamps: true, tailLines: clampInt(a.tail, 1, 1000, 200) }, { signal: s.ctl.signal, idleMs: MAX_LIFETIME_MS, maxBytes: MAX_BYTES });
    } catch (e) { close(streamId); throw e; }
    void pump(lines, emit, s).then((reason) => { close(streamId); emit({ ended: true, reason }); }).catch(() => close(streamId));
    return { streamId };
  });
  ctx.realtime.onClientMessage('kubernetes.logs-unsubscribe', async ({ socketId }, a = {}) => {
    if (sessions.get(a.streamId)?.socketId === socketId) close(a.streamId);
    return {};
  });
  ctx.realtime.onSocketDisconnect(({ socketId }) => closeWhere((s) => s.socketId === socketId));
  return { closeInstance: (id) => closeWhere((s) => s.instanceId === String(id)), count: () => sessions.size };
}

async function pump(lines, emit, s) {
  let batch = []; let dropped = 0;
  const flush = () => { if (batch.length || dropped) { emit({ lines: batch, ...(dropped ? { dropped } : {}) }); batch = []; dropped = 0; } };
  const timer = setInterval(flush, FLUSH_MS);
  try {
    for await (const l of lines) { if (batch.length < MAX_PENDING) batch.push(parseLine(l)); else dropped++; }
    return 'ended';
  } catch (e) { return s.ctl.signal.aborted ? 'closed' : e.code ?? 'error'; } finally { clearInterval(timer); flush(); }
}
