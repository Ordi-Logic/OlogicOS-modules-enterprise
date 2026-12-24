import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, useAuthRole } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import Drawer from '../components/Drawer';
import LogsPane from '../components/LogsPane';
import YamlPane from '../components/YamlPane';
import { base, fmtAge, fmtBytes, MODULE, runAction, errText, useLoad, type Row } from '../api';
import { GROUPS, type Col, type ResDef } from '../defs';

const ConsolePane = lazy(() => import('../components/ConsolePane'));
const GOOD = new Set(['Running', 'Succeeded', 'Completed', 'Active', 'Bound', 'Available', 'Normal']);
const WAIT = new Set(['Pending', 'ContainerCreating', 'PodInitializing', 'Terminating', 'Released', 'Warning']);

type Ask = { action: 'scale' | 'restart' | 'delete_pod' | 'delete_resource' | 'cordon' | 'uncordon' | 'drain'; row: Row };
interface DrainResult { ok: boolean; needsForce?: boolean; blockers?: { namespace: string; name: string; reason: string }[]; evicted?: number; refused?: unknown[] }

function Cell({ row, col }: { row: Row; col: Col }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const v = row[col.key];
  switch (col.fmt) {
    case 'age': return <>{fmtAge(v)}</>;
    case 'bytes': return <>{fmtBytes(v)}</>;
    case 'bool': return <>{v ? t('yes') : t('no')}</>;
    case 'list': { const l = Array.isArray(v) ? v.join(', ') : ''; return <span title={l} className="line-clamp-2 break-all">{l || '—'}</span>; }
    case 'replicas': return <span className={Number(v) < Number(row.desired) ? 'text-hud-warn' : 'text-hud-ok'}>{String(v)}/{String(row.desired)}</span>;
    case 'ready': return <span className={v ? 'text-hud-ok' : 'text-hud-danger'}>{v ? 'Ready' : 'NotReady'}</span>;
    case 'status': { const s = String(v ?? '—'); return <span className={GOOD.has(s) ? 'text-hud-ok' : WAIT.has(s) ? 'text-hud-warn' : 'text-hud-danger'}>{s}</span>; }
    default: return <span className="break-words">{v === null || v === undefined || v === '' ? '—' : String(v)}</span>;
  }
}

/** Onglet d'un groupe de ressources : sous-types, filtre, tableau, actions et panneau de détail. */
export default function Resources({ instanceId, group, namespace, readOnly }: { instanceId: string; group: string; namespace: string; readOnly: boolean }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const operator = useAuthRole(['admin', 'operator']);
  const admin = useAuthRole(['admin']);
  const defs = GROUPS[group]!.filter((d) => !d.operator || operator);
  const [picked, setPicked] = useState(defs[0]!.id);
  const def: ResDef = defs.find((d) => d.id === picked) ?? defs[0]!;
  const q = def.namespaced && namespace ? `?namespace=${encodeURIComponent(namespace)}` : '';
  const { data, error, reload } = useLoad<{ items: Row[]; truncated: boolean }>(`${base(instanceId)}/r/${def.id}${q}`, 15_000);
  const [filter, setFilter] = useState('');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [replicas, setReplicas] = useState(0);
  const [drain, setDrain] = useState<DrainResult | null>(null);
  const [open, setOpen] = useState<{ row: Row; tab: string } | null>(null);
  const canWrite = operator && !readOnly;

  const rows = useMemo(() => { const s = filter.trim().toLowerCase(); return (data?.items ?? []).filter((r) => !s || JSON.stringify(Object.values(r)).toLowerCase().includes(s)); }, [data, filter]);
  const showNs = def.namespaced && !namespace;
  const start = (action: Ask['action'], row: Row) => { setDrain(null); setReplicas(Number(row.desired ?? 0)); setAsk({ action, row }); };
  const confirm = async () => {
    const { action, row } = ask!;
    const ref = { kind: def.kind, namespace: row.namespace, name: row.name };
    if (action === 'cordon' || action === 'uncordon' || action === 'drain') {
      const r = await runAction<DrainResult>(instanceId, 'node', { name: row.name, action, ...(drain?.needsForce ? { force: true } : {}) });
      if (!r.ok) { setDrain(r); void reload(); return; }
    } else if (action === 'scale') await runAction(instanceId, 'scale', { ...ref, replicas });
    else if (action === 'restart') await runAction(instanceId, 'restart', ref);
    else if (action === 'delete_pod') await runAction(instanceId, 'delete_pod', { namespace: row.namespace, name: row.name });
    else await runAction(instanceId, 'delete_resource', { ...ref, apiVersion: def.apiVersion, confirm: row.name });
    setAsk(null); void reload();
  };
  const isPod = def.id === 'pods'; const isNode = def.id === 'nodes';
  const buttons = (row: Row): [string, string, () => void][] => [
    ...(isPod && operator ? [['logs', 'act.logs', () => setOpen({ row, tab: 'logs' })]] as [string, string, () => void][] : []),
    ...(isPod && admin && !readOnly ? [['console', 'act.console', () => setOpen({ row, tab: 'console' })]] as [string, string, () => void][] : []),
    ...(def.scale && canWrite ? [['scale', 'act.scale', () => start('scale', row)]] as [string, string, () => void][] : []),
    ...(def.restart && canWrite ? [['restart', 'act.restart', () => start('restart', row)]] as [string, string, () => void][] : []),
    ...(isNode && canWrite ? [[row.schedulable ? 'cordon' : 'uncordon', row.schedulable ? 'act.cordon' : 'act.uncordon', () => start(row.schedulable ? 'cordon' : 'uncordon', row)], ['drain', 'act.drain', () => start('drain', row)]] as [string, string, () => void][] : []),
    ...(!def.noYaml && operator ? [['yaml', 'act.yaml', () => setOpen({ row, tab: 'yaml' })]] as [string, string, () => void][] : []),
    ...(isPod ? canWrite : admin && !readOnly && !def.noYaml && !isNode) ? [['delete', 'act.delete', () => start(isPod ? 'delete_pod' : 'delete_resource', row)]] as [string, string, () => void][] : [],
  ];
  const hasActions = operator && !def.noYaml;
  const label = ask ? t(ask.action === 'drain' && drain?.needsForce ? 'drain.force' : `act.${ask.action.replace(/^delete_.*/, 'delete')}`) : '';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {defs.length > 1 && defs.map((d) => <button key={d.id} type="button" aria-pressed={d.id === def.id} onClick={() => setPicked(d.id)} className={`rounded border px-2 py-1 text-xs ${d.id === def.id ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}>{t(`res.${d.id}`)}</button>)}
        <input type="search" className={`${inputClass} ml-auto !w-48`} placeholder={t('search')} aria-label={t('search')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <Button onClick={() => void reload()}>{t('refresh')}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {data?.truncated && <p className="text-sm text-hud-warn">{t('truncated')}</p>}
      {!data ? !error && <p className="text-sm text-hud-muted">{t('loading')}</p> : !rows.length ? <p className="text-sm text-hud-muted">{t('empty')}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm" data-testid={`k8s-table-${def.id}`}>
            <thead><tr className="text-hud-muted">{def.id !== 'events' && <th className="px-2 py-1 font-normal">{t('col.name')}</th>}{showNs && <th className="px-2 py-1 font-normal">{t('col.namespace')}</th>}{def.cols.map((c) => <th key={c.key} className="px-2 py-1 font-normal">{t(`col.${c.label}`)}</th>)}{hasActions && <th className="px-2 py-1 font-normal">{t('actions')}</th>}</tr></thead>
            <tbody>
              {rows.slice(0, 1000).map((row) => (
                <tr key={`${row.namespace ?? ''}/${row.name}`} className="border-t border-hud-border align-top">
                  {def.id !== 'events' && <td className="break-all px-2 py-1.5 text-hud-text">{row.name}</td>}{showNs && <td className="px-2 py-1.5">{row.namespace}</td>}
                  {def.cols.map((c) => <td key={c.key} className="px-2 py-1.5"><Cell row={row} col={c} /></td>)}
                  {hasActions && <td className="px-2 py-1.5"><span className="flex flex-wrap gap-1">{buttons(row).map(([id, key, fn]) => <Button key={id} className="!px-2 !py-0.5 text-xs" aria-label={`${t(key)} ${row.name}`} onClick={fn}>{t(key)}</Button>)}</span></td>}
                </tr>))}
            </tbody>
          </table>
        </div>)}
      {ask && (
        <ConfirmDialog key={`${ask.action}${drain?.needsForce ?? ''}`} action={ask.action} name={ask.row.name} retype={ask.action === 'delete_resource'} danger={!['uncordon', 'scale'].includes(ask.action)} label={label}
          disabled={ask.action === 'scale' && (!Number.isInteger(replicas) || replicas < 0 || replicas > 1000)} onConfirm={confirm} onClose={() => setAsk(null)}>
          {ask.action === 'scale' && <input type="number" min={0} max={1000} autoFocus className={inputClass} aria-label={t('act.scale')} data-testid="k8s-replicas" value={replicas} onChange={(e) => setReplicas(e.target.valueAsNumber)} />}
          {drain?.needsForce && <div className="text-sm text-hud-warn"><p>{t('drain.blockers')}</p><ul className="max-h-32 overflow-auto">{drain.blockers?.map((b) => <li key={`${b.namespace}/${b.name}`}>{b.namespace}/{b.name} ({t(`drain.${b.reason}`)})</li>)}</ul></div>}
          {drain && !drain.needsForce && <p className="text-sm text-hud-warn">{t('drain.refused', { evicted: drain.evicted, refused: drain.refused?.length })}</p>}
        </ConfirmDialog>)}
      {open && (
        <Drawer title={`${def.kind} ${open.row.namespace ? `${open.row.namespace}/` : ''}${open.row.name}`} tab={open.tab} onTab={(tab) => setOpen({ ...open, tab })} onClose={() => { setOpen(null); void reload(); }}
          tabs={[...(isPod ? [{ id: 'logs', label: t('act.logs') }] : []), ...(isPod && admin && !readOnly ? [{ id: 'console', label: t('act.console') }] : []), { id: 'yaml', label: t('act.yaml') }]}>
          {open.tab === 'yaml' && <YamlPane instanceId={instanceId} canWrite={!readOnly} target={{ apiVersion: def.apiVersion, kind: def.kind, name: open.row.name, ...(open.row.namespace ? { namespace: open.row.namespace } : {}) }} />}
          {open.tab === 'logs' && <LogsPane instanceId={instanceId} namespace={open.row.namespace!} pod={open.row.name} containers={(open.row.containers as string[]) ?? []} />}
          {open.tab === 'console' && <Suspense fallback={<p className="text-sm text-hud-muted">{t('loading')}</p>}><ConsolePane instanceId={instanceId} namespace={open.row.namespace!} pod={open.row.name} containers={(open.row.containers as string[]) ?? []} /></Suspense>}
        </Drawer>)}
    </div>
  );
}
