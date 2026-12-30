import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, RepoPicker, type RepoSelection } from '@ologicos/sdk';
import { base, errCode, errText, MODULE } from '../api';

export interface RepoLink { source: string; repo: string; ref: string; path: string }
interface Binding extends RepoLink { id: string; sha: string; at: string }

/** Charger un manifeste d'un dépôt GitHub / Gitea dans l'éditeur, et redéployer les manifestes déjà liés. */
export default function RepoManifest({ instanceId, version, link, onLoad, onUnlink }: {
  instanceId: string; version: number; link: RepoLink | null; onLoad: (yaml: string, repository: RepoLink) => void; onUnlink: () => void;
}) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const [picked, setPicked] = useState<RepoSelection>({ source: '', repo: '', ref: '' });
  const [path, setPath] = useState('');
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = useCallback(() => apiFetch<{ bindings: Binding[] }>(`${base(instanceId)}/repository`).then((r) => setBindings(r.bindings ?? []), () => setBindings([])), [instanceId]);
  useEffect(() => { void reload(); }, [reload, version]);

  const post = async <T,>(url: string, json: object): Promise<T | null> => {
    setBusy(true); setMsg(null);
    try { return await apiFetch<T>(`${base(instanceId)}/repository/${url}`, { method: 'POST', json }); }
    catch (e) { setMsg({ ok: false, text: errText(t, errCode(e)) }); return null; }
    finally { setBusy(false); }
  };
  const load = async () => {
    const r = await post<{ yaml: string; repository: RepoLink }>('load', { source: picked.source, repo: picked.repo, path: path.trim(), ...(picked.ref ? { ref: picked.ref } : {}) });
    if (r) onLoad(r.yaml, r.repository);
  };
  const redeploy = async (id: string) => {
    const r = await post<{ ok: boolean; applied?: number; error?: string }>('redeploy', { id });
    if (r) { setMsg({ ok: r.ok, text: r.ok ? t('yaml.applied', { count: r.applied }) : errText(t, r.error ?? 'rejected') }); await reload(); }
  };

  return (
    <details className="rounded border border-hud-border p-2 text-sm" data-testid="k8s-repository">
      <summary className="cursor-pointer">{t('repository.title')}</summary>
      <div className="mt-2 flex flex-col gap-2">
        <RepoPicker moduleId={MODULE} value={picked} disabled={busy} onChange={setPicked} />
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-64 flex-1 flex-col gap-1"><span className="hud-label">{t('repository.path')}</span>
            <input className={inputClass} value={path} placeholder="k8s/app.yaml" data-testid="k8s-repo-path" onChange={(e) => setPath(e.target.value)} /></label>
          <Button data-testid="k8s-repo-load" disabled={busy || !picked.source || !picked.repo || !path.trim()} onClick={() => void load()}>{t('repository.load')}</Button>
        </div>
        {link && (
          <p className="flex flex-wrap items-center gap-2 text-xs">{t('repository.linked')} <span className="font-mono">{link.repo} · {link.ref} · {link.path}</span>
            <Button className="px-2 py-0.5 text-xs" onClick={onUnlink}>{t('repository.unlink')}</Button></p>)}
        {bindings.length > 0 && (
          <ul className="flex flex-col gap-1">{bindings.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{b.repo} · {b.path} · {b.ref} @ {b.sha.slice(0, 7)}</span>
              <Button className="px-2 py-0.5 text-xs" disabled={busy} data-testid={`k8s-repo-redeploy-${b.id}`} onClick={() => void redeploy(b.id)}>{t('repository.redeploy')}</Button></li>))}</ul>)}
        {msg && <p role={msg.ok ? 'status' : 'alert'} className={msg.ok ? 'text-hud-ok' : 'text-hud-danger'}>{msg.text}</p>}
      </div>
    </details>
  );
}
