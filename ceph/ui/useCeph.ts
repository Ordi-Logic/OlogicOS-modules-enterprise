import { useCallback, useEffect, useState } from 'react';
import { apiFetch, useModuleSnapshot, ApiError, type InstanceStatus, useAction as useSdkAction } from '@ologicos/sdk';

export const MODULE = 'ceph';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface Check { code: string; severity?: string; message?: string }
export interface Snapshot {
  status: InstanceStatus; at: number; error?: string; health?: string; checks?: Check[];
  osd?: { total: number; up: number; in: number; down: number[] };
  mon?: { total: number; quorum: number };
  pg?: { total: number; clean: number; states: Record<string, number> };
  capacity?: { totalBytes: number; usedBytes: number; usedPct: number | null; warnPct: number };
  perf?: { readBytesSec: number; writeBytesSec: number; readOpsSec: number; writeOpsSec: number };
}

const THROTTLE_MS = 2000;

/** Dernier instantané ; rechargé (throttle 2 s) à chaque événement `ceph.metrics`. */
export function useSnapshot(instanceId: string | undefined) {
  const fetch = useCallback(async (signal: AbortSignal) => {
    const l = await apiFetch<{ snapshot: Snapshot | null; readOnlyMode: boolean }>(`${base(instanceId!)}/latest`, { signal });
    return { snapshot: l.snapshot, readOnly: l.readOnlyMode !== false };
  }, [instanceId]);
  const { data, error: failure, reload } = useModuleSnapshot({ moduleId: MODULE, instanceId, fetch, events: `${MODULE}.metrics`, throttleMs: THROTTLE_MS });
  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST', json: {} }).catch(() => undefined);
    await reload();
  }, [instanceId, reload]);
  const snapshot = data?.snapshot ?? null;
  const readOnly = data?.readOnly ?? true;
  const error = failure !== null;
  return { snapshot, readOnly, error, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Charge une ressource à la demande (osds, pools, flags…). */
export function useResource<T = Record<string, unknown>>(instanceId: string, resource: string) {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ items: T[] }>(`${base(instanceId)}/r/${resource}`);
      setItems(Array.isArray(r.items) ? r.items : []); setError(null);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'error'); }
  }, [instanceId, resource]);
  useEffect(() => { setItems(null); void load(); }, [load]);
  return { items, error, reload: load };
}

/** Exécute une mutation ; expose l'état occupé et le code d'erreur (jamais de message brut). */
export function useAction(instanceId: string, onDone?: () => void) {
  const { run: exec, busy, error } = useSdkAction();
  const run = useCallback(async (action: string, body: Record<string, unknown>) => {
    await exec(async () => { await apiFetch(`${base(instanceId)}/actions/${action}`, { method: 'POST', json: body }); onDone?.(); }, { success: true });
  }, [exec, instanceId, onDone]);
  return { run, busy, error };
}

export const fmtBytes = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return '—';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
};
export const pctClass = (p: number | null | undefined) => (p == null ? 'text-hud-muted' : p >= 90 ? 'text-hud-danger' : p >= 75 ? 'text-hud-warn' : 'text-hud-ok');
export const healthClass = (h?: string) => (h === 'HEALTH_OK' ? 'text-hud-ok' : h === 'HEALTH_WARN' ? 'text-hud-warn' : h ? 'text-hud-danger' : 'text-hud-muted');
