import { apiFetch, ApiError, useLiveData } from '@ologicos/sdk';

export const base = '/api/modules/ldap-server';

export interface ServerStatus {
  instanceId: string; name: string; state: 'ok' | 'degraded' | 'down' | 'unknown'; issues: string[];
  port: number | null; ldapsPort: number | null; publicHost: string | null; baseDn: string | null; tlsMode: 'required' | 'optional' | null;
  tlsSource: 'vault' | 'selfsigned' | null; certNotAfter: string | null; listening: { ldap: boolean; ldaps: boolean };
  users: number; groups: number; connections: number; recentFailures: number;
}
export interface Entries { users: { dn: string; uid: string; name: string | null; mail: string | null; uidNumber: number }[]; groups: { id: string; name: string; members: number }[] }
export interface ClientSettings {
  host: string | null; ldapPort: number | null; ldapsPort: number | null; baseDn: string; userBaseDn: string; groupBaseDn: string;
  bindDn: string | null; userFilter: string; loginFilter: string; groupFilter: string;
}
export interface AuthLog { ts: string; ip?: string; user: string; ok: boolean; service: boolean; reason?: string | null }

export const errCode = (e: unknown) => (e instanceof ApiError ? e.message : 'FAILED');

/** GET périodique d'une route du module, en pause hors écran. `path` null = inactif. */
export function usePolled<T>(path: string | null, refreshMs = 10_000) {
  const { data, error, reload, updatedAt, stale } = useLiveData<T>(path ? (signal) => apiFetch<T>(path, { signal }) : null, { key: path ?? '', everyMs: refreshMs });
  return { data: data ?? null, error: error ? errCode(error) : null, reload, updatedAt, stale };
}
