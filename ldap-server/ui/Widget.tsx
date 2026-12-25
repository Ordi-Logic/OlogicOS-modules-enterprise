import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { usePolled, base, type ServerStatus } from './api';

const tone = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' } as const;

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:ldap-server');
  const { data: st } = usePolled<ServerStatus>(`${base}/instances/${instanceId}/status`, 15_000);
  const state = st?.state ?? 'unknown';
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="ldap-widget">
      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium">{st?.name ?? '—'}</span><StatusDot status={state} /></div>
      <p className="truncate text-xs text-hud-muted">{st?.baseDn ?? ''}</p>
      <p className={`text-2xl tabular-nums ${tone[state]}`}>{st?.connections ?? 0}<span className="ml-1 text-sm text-hud-muted">{t('widget.connections')}</span></p>
      <p className="text-xs text-hud-muted">{t('widget.summary', { users: st?.users ?? 0, fail: st?.recentFailures ?? 0 })}</p>
    </div>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:ldap-server');
  const { data = [] } = useInstances('ldap-server');
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  const down = list.filter((i) => i.status === 'down').length;
  return (
    <div className="flex h-full flex-col p-3">
      <p className="mb-1 text-xs text-hud-muted">{t('widget.servers', { count: list.length, down })}</p>
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : (
        <ul className="hud-instance-list min-h-0 flex-1 overflow-auto">
          {list.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0"><span className="truncate text-sm">{i.name}</span><StatusDot status={i.status} label={false} /></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} /> : <Aggregate ids={instanceIds} />;
}
