import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, useAuthRole } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import Drawer from '../components/Drawer';
import { base, errCode, errText, fmtAge, MODULE, runAction, useLoad } from '../api';

interface Release { namespace: string; name: string; revision: number | null; status: string | null; updatedAt: number | null; chart: string | null; version: string | null; appVersion: string | null; managedBy: string }
interface Detail extends Omit<Release, 'updatedAt' | 'status'> { history: { revision: number; status: string | null; updatedAt: number | null }[]; repo: string | null; source: string | null; job: string | null; notes: string | null; values?: string; manifest?: string }
interface Form { namespace: string; name: string; repo: string; chart: string; version: string; values: string }

export default function Helm({ instanceId, namespace, readOnly }: { instanceId: string; namespace: string; readOnly: boolean }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const operator = useAuthRole(['admin', 'operator']);
  const canWrite = useAuthRole(['admin']) && !readOnly;
  const { data, error, reload } = useLoad<{ supported: boolean; items: Release[]; truncated: boolean }>(`${base(instanceId)}/helm`, 30_000);
  const [form, setForm] = useState<{ upgrade: boolean; f: Form } | null>(null);
  const [open, setOpen] = useState<Release | null>(null);
  const [removing, setRemoving] = useState<Release | null>(null);
  const [notice, setNotice] = useState(false);
  const rows = (data?.items ?? []).filter((r) => !namespace || r.namespace === namespace);
  const done = () => { setForm(null); setRemoving(null); setOpen(null); setNotice(true); void reload(); };
  if (form) return <InstallForm instanceId={instanceId} upgrade={form.upgrade} initial={form.f} onDone={done} onCancel={() => setForm(null)} />;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {canWrite && data?.supported && <Button variant="primary" onClick={() => { setNotice(false); setForm({ upgrade: false, f: { namespace: namespace || 'default', name: '', repo: '', chart: '', version: '', values: '' } }); }}>{t('helm.install')}</Button>}
        <Button className="ml-auto" onClick={() => void reload()}>{t('refresh')}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {notice && <p role="status" className="text-sm text-hud-ok">{t('helm.async')}</p>}
      {data && !data.supported && <p className="text-sm text-hud-warn">{t('helm.unsupported')}</p>}
      {!data ? !error && <p className="text-sm text-hud-muted">{t('loading')}</p> : !rows.length ? <p className="text-sm text-hud-muted">{t('empty')}</p> : (
        <div className="overflow-x-auto"><table className="w-full text-left text-sm" data-testid="k8s-table-helm">
          <thead><tr className="text-hud-muted">{['name', 'namespace', 'status', 'chart', 'appVersion', 'revision', 'updated', 'managedBy'].map((c) => <th key={c} className="px-2 py-1 font-normal">{t(`col.${c}`)}</th>)}{operator && <th className="px-2 py-1 font-normal">{t('actions')}</th>}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={`${r.namespace}/${r.name}`} className="border-t border-hud-border align-top">
              <td className="px-2 py-1.5 text-hud-text">{r.name}</td><td className="px-2 py-1.5">{r.namespace}</td>
              <td className={`px-2 py-1.5 ${r.status === 'deployed' ? 'text-hud-ok' : r.status === 'failed' ? 'text-hud-danger' : 'text-hud-warn'}`}>{r.status ?? '—'}</td>
              <td className="px-2 py-1.5">{r.chart ?? '—'} {r.version}</td><td className="px-2 py-1.5">{r.appVersion ?? '—'}</td><td className="px-2 py-1.5">{r.revision ?? '—'}</td><td className="px-2 py-1.5">{fmtAge(r.updatedAt)}</td><td className="px-2 py-1.5">{t(`helm.by_${r.managedBy}`)}</td>
              {operator && <td className="px-2 py-1.5"><span className="flex flex-wrap gap-1"><Button className="!px-2 !py-0.5 text-xs" aria-label={`${t('helm.detail')} ${r.name}`} onClick={() => setOpen(r)}>{t('helm.detail')}</Button>
                {canWrite && r.managedBy === 'helmchart' && <Button className="!px-2 !py-0.5 text-xs" aria-label={`${t('helm.uninstall')} ${r.name}`} onClick={() => setRemoving(r)}>{t('helm.uninstall')}</Button>}</span></td>}
            </tr>))}</tbody>
        </table></div>)}
      {removing && <ConfirmDialog action="helm_uninstall" name={removing.name} retype label={t('helm.uninstall')} onClose={() => setRemoving(null)} onConfirm={async () => { await runAction(instanceId, 'helm_uninstall', { namespace: removing.namespace, name: removing.name, confirm: removing.name }); done(); }} />}
      {open && <ReleaseDrawer instanceId={instanceId} r={open} canWrite={canWrite && open.managedBy === 'helmchart'} onClose={() => setOpen(null)} onDone={done}
        onUpgrade={(d) => { setNotice(false); setOpen(null); setForm({ upgrade: true, f: { namespace: d.namespace, name: d.name, repo: d.repo ?? '', chart: d.source ?? d.chart ?? '', version: d.version ?? '', values: d.values ?? '' } }); }} />}
    </div>
  );
}

function ReleaseDrawer({ instanceId, r, canWrite, onClose, onDone, onUpgrade }: { instanceId: string; r: Release; canWrite: boolean; onClose: () => void; onDone: () => void; onUpgrade: (d: Detail) => void }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const { data, error } = useLoad<Detail>(`${base(instanceId)}/helm/${encodeURIComponent(r.namespace)}/${encodeURIComponent(r.name)}`);
  const [tab, setTab] = useState('history');
  const [back, setBack] = useState<number | null>(null);
  const full = data?.values !== undefined; // réservé à l'administrateur par le serveur
  return (
    <Drawer title={`${r.namespace}/${r.name}`} tab={tab} onTab={setTab} onClose={onClose} tabs={['history', ...(full ? ['values', 'manifest'] : [])].map((id) => ({ id, label: t(`helm.${id}`) }))}>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {!data && !error && <p className="text-sm text-hud-muted">{t('loading')}</p>}
      {data && tab === 'history' && (
        <div className="flex flex-col gap-3 overflow-auto text-sm">
          <p>{data.chart} {data.version}{data.repo ? ` (${data.repo})` : ''}</p>
          {data.job && <p className="text-hud-muted">{t('helm.job', { job: data.job })}</p>}
          {canWrite && <div><Button onClick={() => onUpgrade(data)}>{t('helm.upgrade')}</Button></div>}
          <ul>{data.history.map((h, i) => <li key={h.revision} className="flex items-center gap-3 border-t border-hud-border py-1.5"><span className="w-10">{h.revision}</span><span className="flex-1">{h.status}</span><span className="text-hud-muted">{fmtAge(h.updatedAt)}</span>
            {canWrite && i > 0 && <Button className="!px-2 !py-0.5 text-xs" aria-label={`${t('helm.rollback')} ${h.revision}`} onClick={() => setBack(h.revision)}>{t('helm.rollback')}</Button>}</li>)}</ul>
          {data.notes && <pre className="whitespace-pre-wrap rounded border border-hud-border p-2 text-xs text-hud-muted">{data.notes}</pre>}
        </div>)}
      {data && (tab === 'values' || tab === 'manifest') && <pre className="min-h-0 flex-1 overflow-auto rounded border border-hud-border bg-hud-bg p-2 font-mono text-xs">{data[tab] || t('empty')}</pre>}
      {back !== null && <ConfirmDialog action="helm_rollback" name={`${r.name} (${back})`} label={t('helm.rollback')} onClose={() => setBack(null)} onConfirm={async () => { await runAction(instanceId, 'helm_rollback', { namespace: r.namespace, name: r.name, revision: back }); onDone(); }} />}
    </Drawer>
  );
}

function InstallForm({ instanceId, upgrade, initial, onDone, onCancel }: { instanceId: string; upgrade: boolean; initial: Form; onDone: () => void; onCancel: () => void }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const [f, setF] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const oci = f.chart.startsWith('oci://');
  const ready = f.namespace && f.name && f.chart && (oci || f.repo);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    const { repo, version, ...rest } = f;
    try { await runAction(instanceId, 'helm_install', { ...rest, ...(oci ? {} : { repo }), ...(version ? { version } : {}) }); onDone(); } catch (x) { setError(errCode(x)); setBusy(false); }
  };
  const field = (k: 'name' | 'namespace' | 'repo' | 'chart' | 'version', label: string, disabled = false) => <label className="flex flex-col gap-1 text-sm">{label}<input className={inputClass} value={f[k]} disabled={disabled} autoComplete="off" data-testid={`k8s-helm-${k}`} onChange={(e) => setF({ ...f, [k]: e.target.value.trim() })} /></label>;
  return (
    <form className="flex max-w-2xl flex-col gap-3" onSubmit={(e) => void submit(e)}>
      <h3 className="text-hud-primary">{t(upgrade ? 'helm.upgrade' : 'helm.install')}</h3>
      {field('name', t('helm.name'), upgrade)}{field('namespace', t('namespace.label'), upgrade)}{field('chart', t('helm.chart'))}{!oci && field('repo', t('helm.repo'))}{field('version', t('helm.version'))}
      <label className="flex flex-col gap-1 text-sm">{t('helm.values')}<textarea rows={10} spellCheck={false} className={`${inputClass} font-mono`} value={f.values} onChange={(e) => setF({ ...f, values: e.target.value })} /></label>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <div className="flex justify-end gap-2"><Button onClick={onCancel}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={!ready || busy}>{t(upgrade ? 'helm.upgrade' : 'helm.install')}</Button></div>
    </form>
  );
}
