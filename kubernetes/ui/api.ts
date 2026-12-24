import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'kubernetes';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface NodeUse { name: string; ready: boolean; schedulable: boolean; roles: string[]; pressure: string[]; cpuPct: number | null; memPct: number | null }
export interface Snapshot {
  status: InstanceStatus; at: number; error?: string; version?: string | null; partial?: boolean; credentialExpiresAt?: number | null;
  nodes?: { total: number; ready: number; items: NodeUse[] };
  pods?: { total: number; phases: Record<string, number>; failing: { namespace: string; name: string; reason: string }[]; failingCount: number };
  workloads?: { total: number; degraded: { kind: string; namespace: string; name: string; desired: number; ready: number }[]; degradedCount: number };
  usage?: { cpuPct: number | null; memPct: number | null } | null;
}
export type Row = Record<string, unknown> & { name: string; namespace?: string };
export interface Ref { apiVersion: string; kind: string; name: string; namespace?: string }

export const errCode = (e: unknown): string => (e instanceof ApiError ? e.message : (e as { code?: string })?.code) ?? 'error';
export const errText = (t: TFunction, code: string): string => t(`errors.${code}`, { defaultValue: t('errors.error') });

const THROTTLE_MS = 2000;
/** Dernier instantané ; rechargé (throttle 2 s) à chaque collecte. */
export function useSnapshot(instanceId: string) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [readOnly, setReadOnly] = useState(true);
  const [error, setError] = useState(false);
  const alive = useRef(true);
  const last = useRef(0);
  const load = useCallback(async () => {
    last.current = Date.now();
    try {
      const l = await apiFetch<{ snapshot: Snapshot | null; readOnlyMode: boolean }>(`${base(instanceId)}/latest`);
      if (alive.current) { setSnapshot(l.snapshot); setReadOnly(l.readOnlyMode !== false); setError(false); }
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [load]);
  useModuleEvents(MODULE, instanceId, (e) => { if (/\.(metrics|down)$/.test(e.type) && Date.now() - last.current >= THROTTLE_MS) void load(); });
  const refresh = useCallback(async () => { await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST', json: {} }).catch(() => undefined); await load(); }, [instanceId, load]);
  return { snapshot, readOnly, error, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Lecture d'une route d'instance, rechargée à intervalle fixe ; une réponse d'une ancienne sélection est ignorée. */
export function useLoad<T>(url: string, everyMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cur = useRef(url);
  const load = useCallback(async () => {
    try { const r = await apiFetch<T>(url); if (cur.current === url) { setData(r); setError(null); } } catch (e) { if (cur.current === url) setError(errCode(e)); }
  }, [url]);
  useEffect(() => {
    cur.current = url; setData(null); setError(null); void load();
    const timer = everyMs ? setInterval(() => { if (!document.hidden) void load(); }, everyMs) : undefined;
    return () => { cur.current = ''; clearInterval(timer); };
  }, [url, load, everyMs]);
  return { data, error, reload: load };
}

export const runAction = <T = Record<string, unknown>>(instanceId: string, action: string, body: Record<string, unknown>) => apiFetch<T>(`${base(instanceId)}/actions/${action}`, { method: 'POST', json: body });

export const fmtBytes = (n: unknown): string => {
  let v = Number(n); if (!Number.isFinite(v)) return '—';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
};
/** Âge compact, comme `kubectl` : 45s, 12m, 3h, 8d. */
export const fmtAge = (v: unknown): string => {
  const at = typeof v === 'number' ? v : Date.parse(String(v ?? ''));
  if (!Number.isFinite(at)) return '—';
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86_400)}d`;
};
export const pctClass = (p: number | null | undefined) => (p == null ? 'text-hud-muted' : p >= 90 ? 'text-hud-danger' : p >= 75 ? 'text-hud-warn' : 'text-hud-ok');
