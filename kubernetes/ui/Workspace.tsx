import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, inputClass, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import YamlPane from './components/YamlPane';
import { tabClass } from './components/Drawer';
import { base, errText, MODULE, useLoad, useSnapshot, type Row } from './api';
import Helm from './tabs/Helm';
import Overview from './tabs/Overview';
import Resources from './tabs/Resources';

const TABS = ['overview', 'nodes', 'workloads', 'pods', 'network', 'config', 'storage', 'events', 'helm'];

function Cluster({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const { snapshot, readOnly, error, status, refresh } = useSnapshot(instanceId);
  const operator = useAuthRole(['admin', 'operator']);
  const admin = useAuthRole(['admin']);
  const { data: spaces } = useLoad<{ items: Row[] }>(`${base(instanceId)}/r/namespaces`, 60_000);
  const [tab, setTab] = useState('overview');
  const [ns, setNs] = useState('');
  const tabs = [...TABS, ...(admin && !readOnly ? ['deploy'] : [])];
  const current = tabs.includes(tab) ? tab : 'overview';
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        <span className={`rounded border px-2 py-0.5 text-xs ${readOnly ? 'border-hud-ok text-hud-ok' : 'border-hud-warn text-hud-warn'}`} data-testid="k8s-mode">{readOnly ? t('mode.readOnly') : t('mode.readWrite')}</span>
        <select className={`${inputClass} !w-auto`} aria-label={t('namespace.label')} data-testid="k8s-ns" value={ns} onChange={(e) => setNs(e.target.value)}>
          <option value="">{t('namespace.all')}</option>{(spaces?.items ?? []).map((n) => <option key={n.name}>{n.name}</option>)}
        </select>
        {operator && <Button className="ml-auto" onClick={() => void refresh()}>{t('refresh')}</Button>}
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      {snapshot?.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, snapshot.error)}</p>}
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {tabs.map((x) => <button key={x} role="tab" type="button" aria-selected={current === x} className={tabClass(current === x)} onClick={() => setTab(x)}>{t(`tabs.${x}`)}</button>)}
      </div>
      <div role="tabpanel" className="flex min-h-0 flex-1 flex-col overflow-auto">
        {current === 'overview' ? (snapshot && snapshot.status !== 'down' ? <Overview snapshot={snapshot} /> : !snapshot && !error && <p className="text-sm text-hud-muted">{t('loading')}</p>)
          : current === 'helm' ? <Helm instanceId={instanceId} namespace={ns} readOnly={readOnly} />
            : current === 'deploy' ? <YamlPane instanceId={instanceId} namespace={ns || 'default'} canWrite={!readOnly} />
              : <Resources key={current} instanceId={instanceId} group={current} namespace={ns} readOnly={readOnly} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const { data: instances = [] } = useInstances(MODULE);
  const [picked, setPicked] = useState<string | undefined>(initialInstanceId);
  const current = picked ?? instances[0]?.id;
  return (
    <div className="relative flex h-full flex-col gap-3 bg-hud-surface p-4 text-hud-text">
      <div className="flex items-center gap-3"><h2 className="text-hud-primary">{t('title')}</h2><div className="w-60"><InstancePicker moduleId={MODULE} value={current} onChange={setPicked} /></div></div>
      {current ? <Cluster key={current} instanceId={current} /> : <p className="text-sm text-hud-muted">{t('noInstance')}</p>}
    </div>
  );
}
