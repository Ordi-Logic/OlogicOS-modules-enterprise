import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, InstancePicker, StatusDot, useAuthRole, useInstances, useOpenInstanceCreator, StaleBadge } from '@ologicos/sdk';
import { base, errCode, usePolled, type AuthLog, type ClientSettings, type Entries, type ServerStatus } from './api';

type Tab = 'status' | 'entries' | 'client' | 'log';

function Row({ k, children }: { k: string; children: ReactNode }) {
  return <div className="flex justify-between gap-3 border-t border-hud-border/50 py-1 text-sm first:border-0"><dt className="text-hud-muted">{k}</dt><dd className="min-w-0 break-all text-right">{children}</dd></div>;
}
function Fail({ code }: { code: string }) {
  const { t } = useTranslation('mod:ldap-server');
  return <p className="p-3 text-sm text-hud-danger" role="alert">{t(`errors.${code}`, { defaultValue: code })}</p>;
}

function Status({ id }: { id: string }) {
  const { t } = useTranslation('mod:ldap-server');
  const canAct = useAuthRole(['admin', 'operator']);
  const isAdmin = useAuthRole(['admin']);
  const { data: st, error, reload, updatedAt, stale } = usePolled<ServerStatus>(`${base}/instances/${id}/status`, 8_000);
  const [msg, setMsg] = useState<string | null>(null);
  const post = async (action: string) => { setMsg(null); try { await apiFetch(`${base}/instances/${id}/${action}`, { method: 'POST', json: {} }); await reload(); } catch (e) { setMsg(errCode(e)); } };
  if (error && !st) return <Fail code={error} />;
  if (!st) return <p className="p-3 text-sm text-hud-muted">…</p>;
  const port = (n: number | null, on: boolean) => (n ? <span className={on ? 'text-hud-ok' : 'text-hud-danger'}>{n} · {on ? t('status.listening') : t('status.closed')}</span> : <span className="text-hud-muted">{t('status.off')}</span>);
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="ldap-status">
      <div className="flex items-center gap-3"><StatusDot status={st.state} /><StaleBadge stale={stale} updatedAt={updatedAt} />{st.issues.length > 0 && <span className="text-sm text-hud-warn">{st.issues.map((i) => t(`errors.${i}`, { defaultValue: i })).join(' · ')}</span>}</div>
      <dl>
        <Row k={t('status.ldap')}>{port(st.port, st.listening.ldap)}</Row>
        <Row k={t('status.ldaps')}>{port(st.ldapsPort, st.listening.ldaps)}</Row>
        <Row k={t('status.baseDn')}>{st.baseDn ?? '—'}</Row>
        <Row k={t('status.tls')}>{st.tlsMode ? t(`module.options.tlsMode.${st.tlsMode}`) : '—'}{st.certNotAfter ? ` · ${t('status.certUntil', { date: new Date(st.certNotAfter).toLocaleDateString() })}` : ''}</Row>
        <Row k={t('status.users')}>{st.users}</Row>
        <Row k={t('status.groups')}>{st.groups}</Row>
        <Row k={t('status.connections')}>{st.connections}</Row>
        <Row k={t('status.failures')}>{st.recentFailures}</Row>
      </dl>
      <div className="flex gap-2">
        {canAct && <Button onClick={() => void post('apply')}>{t('actions.apply')}</Button>}
        {isAdmin && st.tlsSource === 'selfsigned' && <Button onClick={() => void post('self-signed')}>{t('actions.regenerateCert')}</Button>}
      </div>
      {msg && <Fail code={msg} />}
    </div>
  );
}

function Published({ id }: { id: string }) {
  const { t } = useTranslation('mod:ldap-server');
  const { data, error } = usePolled<Entries>(`${base}/instances/${id}/entries`, 30_000);
  if (error) return <Fail code={error} />;
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="ldap-entries">
      <h4 className="hud-label">{t('entries.users')}</h4>
      {data && data.users.length === 0 ? <p className="text-sm text-hud-muted">{t('entries.none')}</p> : (
        <table className="w-full text-xs"><thead><tr className="text-left text-hud-muted"><th>{t('entries.login')}</th><th>{t('entries.name')}</th><th>{t('entries.mail')}</th><th>{t('entries.uidNumber')}</th></tr></thead>
          <tbody>{(data?.users ?? []).map((u) => <tr key={u.dn} className="border-t border-hud-border/40" title={u.dn}><td>{u.uid}</td><td>{u.name}</td><td>{u.mail}</td><td className="tabular-nums">{u.uidNumber}</td></tr>)}</tbody></table>
      )}
      <h4 className="hud-label">{t('entries.groups')}</h4>
      <ul className="text-sm">{(data?.groups ?? []).map((g) => <li key={g.id} className="flex justify-between border-t border-hud-border/40 py-1 first:border-0"><span>{g.name}</span><span className="text-hud-muted">{t('entries.members', { count: g.members })}</span></li>)}</ul>
    </div>
  );
}

function ConnectClient({ id }: { id: string }) {
  const { t } = useTranslation('mod:ldap-server');
  const { data, error } = usePolled<{ settings: ClientSettings | null; certificatePem: string | null }>(`${base}/instances/${id}/client-settings`, 30_000);
  const [copied, setCopied] = useState(false);
  if (error) return <Fail code={error} />;
  const s = data?.settings;
  if (!s) return <p className="p-3 text-sm text-hud-muted">…</p>;
  const pem = data?.certificatePem ?? '';
  const copy = async () => { try { await navigator.clipboard.writeText(pem); setCopied(true); } catch { /* HTTP : le texte reste sélectionnable */ } };
  const rows: [string, string | number | null][] = [
    ['host', s.host ?? t('client.thisHost')], ['ldapPort', s.ldapPort], ['ldapsPort', s.ldapsPort], ['baseDn', s.baseDn], ['userBaseDn', s.userBaseDn],
    ['groupBaseDn', s.groupBaseDn], ['bindDn', s.bindDn ?? t('client.noBindDn')], ['userFilter', s.userFilter], ['loginFilter', s.loginFilter], ['groupFilter', s.groupFilter],
  ];
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="ldap-client">
      <p className="text-xs text-hud-muted">{t('client.intro')}</p>
      <dl>{rows.filter(([, v]) => v !== null).map(([k, v]) => <Row key={k} k={t(`client.${k}`)}><code>{v}</code></Row>)}</dl>
      {pem && (<>
        <h4 className="hud-label">{t('client.certificate')}</h4>
        <textarea readOnly className="h-32 w-full rounded-md border border-hud-border bg-hud-surface p-2 font-mono text-xs" value={pem} aria-label={t('client.certificate')} onFocus={(e) => e.target.select()} />
        <div><Button onClick={() => void copy()}>{copied ? t('client.copied') : t('client.copy')}</Button></div>
      </>)}
    </div>
  );
}

function Log({ id }: { id: string }) {
  const { t } = useTranslation('mod:ldap-server');
  const { data, error } = usePolled<{ logs: AuthLog[] }>(`${base}/instances/${id}/logs?limit=100`, 5_000);
  if (error) return <Fail code={error} />;
  return (
    <div className="p-3" data-testid="ldap-log">
      <table className="w-full text-xs"><thead><tr className="text-left text-hud-muted"><th>{t('log.time')}</th><th>IP</th><th>{t('log.user')}</th><th>{t('log.result')}</th><th>{t('log.reason')}</th></tr></thead>
        <tbody>{(data?.logs ?? []).map((l, i) => (
          <tr key={i} className="border-t border-hud-border/40"><td className="whitespace-nowrap">{new Date(l.ts).toLocaleString()}</td><td>{l.ip ?? ''}</td><td>{l.user}{l.service ? ` (${t('log.service')})` : ''}</td>
            <td className={l.ok ? 'text-hud-ok' : 'text-hud-danger'}>{l.ok ? t('log.ok') : t('log.refused')}</td>
            <td className="text-hud-muted">{!l.ok && l.reason ? t(`log.reasons.${l.reason}`, { defaultValue: l.reason }) : ''}</td></tr>
        ))}</tbody></table>
      {data && data.logs.length === 0 && <p className="p-2 text-sm text-hud-muted">{t('log.empty')}</p>}
    </div>
  );
}

export default function Workspace({ initialInstanceId }: { initialInstanceId?: string }) {
  const { t } = useTranslation('mod:ldap-server');
  const { data: instances = [] } = useInstances('ldap-server');
  const canAct = useAuthRole(['admin', 'operator']);
  const openCreator = useOpenInstanceCreator();
  const [picked, setPicked] = useState(initialInstanceId ?? '');
  const [tab, setTab] = useState<Tab>('status');
  const id = picked || instances[0]?.id || '';
  // Comptes, paramètres et journal : réservés aux administrateurs et opérateurs (le serveur l'impose aussi).
  const tabs: Tab[] = canAct ? ['status', 'entries', 'client', 'log'] : ['status'];
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="ldap-server" value={id} onChange={(v) => setPicked(v ?? '')} /></div>
      </div>
      {!id ? <div className="flex flex-col items-start gap-3 p-3"><p className="text-sm text-hud-muted">{t('empty')}</p>{canAct && <Button variant="primary" onClick={() => openCreator('ldap-server')}>{t('addInstance')}</Button>}</div> : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div role="tablist" className="flex gap-1 border-b border-hud-border px-2">
            {tabs.map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>)}
          </div>
          <div className="min-h-0 flex-1 overflow-auto" role="tabpanel">
            {tab === 'status' && <Status id={id} />}{tab === 'entries' && <Published id={id} />}{tab === 'client' && <ConnectClient id={id} />}{tab === 'log' && <Log id={id} />}
          </div>
        </div>
      )}
    </div>
  );
}
