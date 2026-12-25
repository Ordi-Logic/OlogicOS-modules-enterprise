import { useCallback, useEffect, useState } from 'react';
import { apiFetch, ApiError } from '@ologicos/sdk';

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

/** GET périodique d'une route du module. `path` null = inactif. */
export function usePolled<T>(path: string | null, refreshMs = 10_000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!path) return Promise.resolve();
    return apiFetch<T>(path).then((d) => { setData(d); setError(null); }).catch((e) => setError(errCode(e)));
  }, [path]);
  useEffect(() => {
    setData(null); setError(null);
    if (!path) return undefined;
    void load();
    const id = setInterval(() => void load(), refreshMs);
    return () => clearInterval(id);
  }, [path, load, refreshMs]);
  return { data, error, reload: load };
}
