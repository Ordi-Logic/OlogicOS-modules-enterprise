import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { errText, MODULE, pctClass, useSnapshot } from './api';

function Single({ instanceId, compact }: { instanceId: string; compact: boolean }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const { data: instances = [] } = useInstances(MODULE);
  const { snapshot: s, status } = useSnapshot(instanceId);
  const name = instances.find((i) => i.id === instanceId)?.name;
  const problems = (s?.pods?.failingCount ?? 0) + (s?.workloads?.degradedCount ?? 0);
  return (
    <div className={`border border-hud-accent bg-hud-surface text-hud-primary ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">{name ?? t('widget.title')}</span><StatusDot status={status} label={!compact} /></div>
      {s?.error ? <p className="mt-1 text-hud-danger">{errText(t, s.error)}</p> : s && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-hud-muted">
          <span className={s.nodes?.ready === s.nodes?.total ? 'text-hud-ok' : 'text-hud-danger'} data-testid="k8s-widget-nodes">{t('stats.nodes')} {s.nodes?.ready}/{s.nodes?.total}</span>
          <span>{t('stats.pods')} {s.pods?.total}</span>
          {problems > 0 && <span className="text-hud-danger">{t('stats.failing')} {s.pods?.failingCount} · {t('stats.degraded')} {s.workloads?.degradedCount}</span>}
          {s.usage && <><span className={pctClass(s.usage.cpuPct)}>{t('stats.cpu')} {s.usage.cpuPct} %</span><span className={pctClass(s.usage.memPct)}>{t('stats.memory')} {s.usage.memPct} %</span></>}
        </div>)}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation(`mod:${MODULE}`);
  if (mode === 'aggregate') return <div className="border border-hud-accent bg-hud-surface p-3 text-hud-primary">{t('widget.title')} : {instanceIds?.length ?? 0} {t('widget.aggregate')}</div>;
  return instanceId ? <Single instanceId={instanceId} compact={compact} /> : null;
}
