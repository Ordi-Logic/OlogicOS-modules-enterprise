// État mémoire par instance : dernier instantané + ensembles déjà signalés (événements sur transition seulement).
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) { s = { snapshot: null, lastAt: 0, prevStatus: null, nodesDown: new Set(), podsFailing: new Set(), degraded: new Map(), certWarned: false }; states.set(id, s); }
  return s;
}
export const forget = (id) => { states.delete(String(id)); };

/** Trace d'audit (événement persistant). `target` = type/namespace/nom, jamais de contenu. */
export function audit(ctx, instance, action, target, result, userId) {
  ctx.events.emit('kubernetes.action', { action, target, result, by: userId ?? null }, { instanceId: instance.id, severity: 'info', persist: true });
}
/** Exécute une mutation en l'auditant, succès comme échec. */
export async function audited(ctx, instance, action, target, userId, fn) {
  try {
    const r = await fn();
    audit(ctx, instance, action, target, 'ok', userId);
    return r;
  } catch (e) { audit(ctx, instance, action, target, e.code ?? 'error', userId); throw e; }
}
