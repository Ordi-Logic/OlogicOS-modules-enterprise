// Console dans un conteneur (administrateur) : WebSocket d'exec de Kubernetes ↔ navigateur de l'utilisateur (salle privée).
// Sous-protocole v4.channel.k8s.io : le premier octet de chaque trame est le canal. Ouverture et fermeture auditées, frappes jamais journalisées.
import { randomUUID } from 'node:crypto';
import { createClient } from './client.js';
import { RESOURCES, pathOf } from './resources.js';
import { audit } from './state.js';
import { KubeError, assertVisible, assertWritable, clampInt, containerName, dnsName, namespace } from './validate.js';

const CH = { stdin: 0, stdout: 1, stderr: 2, status: 3, resize: 4 };
const FLUSH_MS = 16;
const FLUSH_BYTES = 4096;
const MAX_INPUT = 64 * 1024;
// Commande fixe : aucune saisie n'y entre.
const SHELL = ['/bin/sh', '-c', 'export TERM=xterm-256color; if [ -x /bin/bash ]; then exec /bin/bash; else exec /bin/sh; fi'];
const frame = (ch, data) => Buffer.concat([Buffer.from([ch]), Buffer.isBuffer(data) ? data : Buffer.from(data)]);

export function registerExec(ctx, { maxPerUser = 3, maxTotal = 20, idleMs = 30 * 60_000, sweepMs = 30_000 } = {}) {
  const sessions = new Map();
  const toUser = (s, type, payload) => { try { ctx.realtime.emitToUser(s.userId, type, { sessionId: s.id, ...payload }); } catch { /* socket absent */ } };

  function flush(s) {
    clearTimeout(s.flushTimer); s.flushTimer = null;
    if (!s.out.length) return;
    const data = Buffer.concat(s.out).toString('base64');
    s.out = []; s.bytes = 0;
    toUser(s, 'kubernetes.exec-data', { data });
  }
  function finish(s, reason) {
    if (s.ended) return;
    s.ended = true;
    flush(s);
    sessions.delete(s.id);
    try { s.ws?.close(); } catch { /* déjà fermé */ }
    toUser(s, 'kubernetes.exec-closed', { reason });
    audit(ctx, { id: s.instanceId }, 'exec_close', s.target, reason, s.userId);
  }
  function onFrame(s, buf) {
    if (!buf.length) return;
    s.last = Date.now();
    if (buf[0] === CH.stdout || buf[0] === CH.stderr) {
      if (buf.length === 1) return;
      s.out.push(buf.subarray(1)); s.bytes += buf.length;
      if (s.bytes >= FLUSH_BYTES) flush(s); else s.flushTimer ??= setTimeout(() => flush(s), FLUSH_MS);
    } else if (buf[0] === CH.status) {
      let st = {}; try { st = JSON.parse(buf.subarray(1).toString('utf8')); } catch { /* statut illisible */ }
      // Image sans shell (distroless) : le motif de Kubernetes le dit, on n'en garde que le code.
      const noShell = st.status === 'Failure' && /no such file|not found|executable file/i.test(String(st.message ?? ''));
      finish(s, noShell ? 'no_shell' : 'ended');
    }
  }

  async function open({ user, socketId }, a = {}) {
    if (user?.role !== 'admin') throw new KubeError('FORBIDDEN');
    if (typeof a.instanceId !== 'string') throw new KubeError('invalid_input');
    const inst = await ctx.getInstance(a.instanceId);
    assertVisible(user, inst);
    assertWritable(inst);
    const path = `${pathOf(RESOURCES.pods, namespace(a.namespace), dnsName(a.pod))}/exec`;
    const container = containerName(a.container);
    if (sessions.size >= maxTotal || [...sessions.values()].filter((s) => s.userId === user.id).length >= maxPerUser) throw new KubeError('too_many_sessions');
    const s = { id: randomUUID(), userId: user.id, socketId, instanceId: inst.id, target: `Pod/${a.namespace}/${a.pod}/${container}`, last: Date.now(), out: [], bytes: 0, flushTimer: null, ended: false, ws: null };
    sessions.set(s.id, s); // réservé avant l'await
    try {
      s.ws = await createClient(inst, ctx).socket(path, [['container', container], ['stdin', 'true'], ['stdout', 'true'], ['tty', 'true'], ...SHELL.map((x) => ['command', x])]);
    } catch (e) {
      sessions.delete(s.id);
      audit(ctx, inst, 'exec_open', s.target, e.code ?? 'error', user.id);
      throw e;
    }
    audit(ctx, inst, 'exec_open', s.target, 'ok', user.id);
    if (s.ended) { s.ws.close(); throw new KubeError('CLOSED'); } // socket du navigateur parti pendant l'ouverture
    s.ws.onClose(() => finish(s, 'ended'));
    resize(s, a);
    // Après l'accusé : le navigateur doit connaître sessionId avant de recevoir la première sortie.
    setTimeout(() => { if (!s.ended) s.ws.onMessage((b) => onFrame(s, b)); }, 20);
    return { sessionId: s.id };
  }
  const resize = (s, a) => s.ws.send(frame(CH.resize, JSON.stringify({ Width: clampInt(a.cols, 2, 500, 80), Height: clampInt(a.rows, 2, 300, 24) })));
  const own = (user, socketId, id) => {
    const s = sessions.get(id);
    if (!s || s.userId !== user?.id || s.socketId !== socketId) throw new KubeError('session_not_found');
    return s;
  };

  ctx.realtime.onClientMessage('kubernetes.exec-open', open);
  ctx.realtime.onClientMessage('kubernetes.exec-input', async ({ user, socketId }, a = {}) => {
    const s = own(user, socketId, a.sessionId);
    if (typeof a.data !== 'string' || a.data.length > MAX_INPUT) throw new KubeError('invalid_input');
    s.last = Date.now();
    s.ws.send(frame(CH.stdin, a.data));
    return {};
  });
  ctx.realtime.onClientMessage('kubernetes.exec-resize', async ({ user, socketId }, a = {}) => { resize(own(user, socketId, a.sessionId), a); return {}; });
  ctx.realtime.onClientMessage('kubernetes.exec-close', async ({ user, socketId }, a = {}) => { finish(own(user, socketId, a.sessionId), 'closed'); return {}; });
  const closeWhere = (fn, reason) => { for (const s of [...sessions.values()]) if (fn(s)) finish(s, reason); };
  ctx.realtime.onSocketDisconnect(({ socketId }) => closeWhere((s) => s.socketId === socketId, 'disconnected'));
  const sweep = setInterval(() => closeWhere((s) => Date.now() - s.last > idleMs, 'idle'), sweepMs);
  sweep.unref?.();
  return { closeInstance: (id) => closeWhere((s) => s.instanceId === String(id), 'closed'), count: () => sessions.size };
}
