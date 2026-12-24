import { useTranslation } from 'react-i18next';
import { Meter } from '@ologicos/sdk';
import { MODULE, pctClass, type Snapshot } from '../api';

export default function Overview({ snapshot: s }: { snapshot: Snapshot }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const days = s.credentialExpiresAt ? Math.floor((s.credentialExpiresAt - Date.now()) / 86_400_000) : null;
  const bad = (n: number | undefined) => (n ? 'text-hud-danger' : 'text-hud-ok');
  const cards: [string, string, string][] = [
    ['version', s.version ?? '—', 'text-hud-text'],
    ['nodes', `${s.nodes?.ready ?? 0}/${s.nodes?.total ?? 0}`, bad((s.nodes?.total ?? 0) - (s.nodes?.ready ?? 0))],
    ['pods', String(s.pods?.total ?? 0), 'text-hud-text'],
    ['failing', String(s.pods?.failingCount ?? 0), bad(s.pods?.failingCount)],
    ['degraded', String(s.workloads?.degradedCount ?? 0), bad(s.workloads?.degradedCount)],
    ...(s.usage ? [['cpu', `${s.usage.cpuPct ?? '—'} %`, pctClass(s.usage.cpuPct)], ['memory', `${s.usage.memPct ?? '—'} %`, pctClass(s.usage.memPct)]] as [string, string, string][] : []),
  ];
  const issues = [...(s.workloads?.degraded ?? []).map((w) => ({ id: `${w.kind}/${w.namespace}/${w.name}`, text: `${w.ready}/${w.desired}` })), ...(s.pods?.failing ?? []).map((p) => ({ id: `Pod/${p.namespace}/${p.name}`, text: p.reason }))];
  return (
    <div className="flex flex-col gap-4">
      {days !== null && days <= 30 && <p role="alert" className="text-sm text-hud-warn">{days < 0 ? t('stats.expired') : t('stats.expires', { days })}</p>}
      {s.partial && <p className="text-sm text-hud-warn">{t('stats.partial')}</p>}
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-3">
        {cards.map(([id, v, cls]) => <div key={id} className="rounded border border-hud-border p-3"><dt className="text-xs text-hud-muted">{t(`stats.${id}`)}</dt><dd className={`truncate text-lg ${cls}`} data-testid={`k8s-stat-${id}`}>{v}</dd></div>)}
      </dl>
      {!s.usage && <p className="text-xs text-hud-muted">{t('stats.noMetrics')}</p>}
      {issues.length ? (
        <ul className="rounded border border-hud-border text-sm" data-testid="k8s-issues">
          {issues.map((i) => <li key={i.id} className="flex justify-between gap-3 border-b border-hud-border px-3 py-1.5 last:border-0"><span className="min-w-0 break-all">{i.id}</span><span className="text-hud-danger">{i.text}</span></li>)}
        </ul>) : <p className="text-sm text-hud-ok">{t('stats.healthy')}</p>}
      <ul className="grid gap-3 md:grid-cols-2">
        {(s.nodes?.items ?? []).map((n) => (
          <li key={n.name} className="rounded border border-hud-border p-3 text-sm">
            <div className="mb-2 flex items-center gap-2"><span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${n.ready ? 'bg-hud-ok' : 'bg-hud-danger'}`} /><span className="min-w-0 flex-1 truncate">{n.name}</span><span className="text-xs text-hud-muted">{n.roles.join(', ')}</span></div>
            {n.pressure.length > 0 && <p className="text-xs text-hud-warn">{n.pressure.join(', ')}</p>}
            {(['cpu', 'mem'] as const).map((k) => (n[`${k}Pct`] === null ? null : <Meter key={k} value={n[`${k}Pct`]} label={t(`stats.${k === 'mem' ? 'memory' : 'cpu'}`)} />))}
          </li>))}
      </ul>
    </div>
  );
}
