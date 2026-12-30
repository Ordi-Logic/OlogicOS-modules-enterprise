// Lecture, simulation et application de YAML : objet ouvert (`target`, remplacement) ou manifeste libre (Server-Side Apply).
import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, useAuthRole } from '@ologicos/sdk';
import { base, errCode, errText, MODULE, type Ref } from '../api';
import RepoManifest, { type RepoLink } from './RepoManifest';

const YamlEditor = lazy(() => import('./YamlEditor'));
const MASK = '********';
interface Item { kind: string; name: string; namespace: string | null; ok: boolean; action?: string; changed?: string[]; error?: string; detail?: string }
interface Result { ok: boolean; items: Item[]; applied?: number; error?: string; detail?: string | null }

export default function YamlPane({ instanceId, target, namespace, canWrite, onApplied }: { instanceId: string; target?: Ref; namespace?: string; canWrite: boolean; onApplied?: () => void }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const admin = useAuthRole(['admin']);
  const [loaded, setLoaded] = useState<{ text: string; n: number } | null>(target ? null : { text: '', n: 0 });
  const [text, setText] = useState('');
  const [reveal, setReveal] = useState(false);
  const [n, setN] = useState(0);
  const [link, setLink] = useState<RepoLink | null>(null);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ kind: 'preview' | 'apply'; text: string; r: Result } | null>(null);

  const key = target ? `${target.apiVersion}|${target.kind}|${target.namespace ?? ''}|${target.name}` : '';
  useEffect(() => {
    if (!target) return;
    let off = false; setLoaded(null); setError(null);
    const q = new URLSearchParams({ apiVersion: target.apiVersion, kind: target.kind, name: target.name, ...(target.namespace ? { namespace: target.namespace } : {}), ...(reveal ? { reveal: 'true' } : {}) });
    apiFetch<{ yaml: string }>(`${base(instanceId)}/yaml?${q}`).then((r) => { if (!off) { setLoaded({ text: r.yaml, n: Date.now() }); setText(r.yaml); } }, (e) => { if (!off) setError(errCode(e)); });
    return () => { off = true; };
  }, [instanceId, key, reveal, n]); // eslint-disable-line react-hooks/exhaustive-deps

  const editable = admin && canWrite;
  const masked = text.includes(MASK);
  const run = async (kind: 'preview' | 'apply') => {
    setBusy(true); setError(null);
    try {
      const r = await apiFetch<Result>(`${base(instanceId)}/yaml/${kind}`, { method: 'POST', json: { manifest: text, force, ...(target ? { mode: 'replace', target: { ...target, namespace: target.namespace ?? null } } : { namespace, ...(link ? { repository: { source: link.source, repo: link.repo, ref: link.ref, path: link.path } } : {}) }) } });
      setResult({ kind, text, r });
      if (kind === 'apply' && (r.ok || r.applied)) { onApplied?.(); setN((x) => (link && !target ? x + 1 : x)); if (r.ok && target) setN((x) => x + 1); }
    } catch (e) { setError(errCode(e)); } finally { setBusy(false); }
  };
  const previewed = result?.kind === 'preview' && result.r.ok && result.text === text;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {!target && <p className="text-sm text-hud-muted">{t('yaml.hint')}</p>}
      {!target && admin && canWrite && (
        <RepoManifest instanceId={instanceId} version={n} link={link} onUnlink={() => setLink(null)}
          onLoad={(yaml, repository) => { setLink(repository); setText(yaml); setLoaded({ text: yaml, n: Date.now() }); setResult(null); }} />)}
      <div className="min-h-[14rem] flex-1 overflow-hidden rounded border border-hud-border bg-hud-bg">
        {loaded ? <Suspense fallback={<p className="p-2 text-sm text-hud-muted">{t('loading')}</p>}><YamlEditor key={loaded.n} value={loaded.text} readOnly={!editable} label={t('yaml.editor')} onChange={setText} /></Suspense>
          : !error && <p className="p-2 text-sm text-hud-muted">{t('yaml.loading')}</p>}
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {editable && masked && <p className="text-sm text-hud-warn">{t('yaml.masked')}</p>}
      {result && <ResultList kind={result.kind} r={result.r} />}
      <div className="flex flex-wrap items-center gap-2">
        {admin && target?.kind === 'Secret' && !reveal && <Button data-testid="k8s-reveal" onClick={() => setReveal(true)}>{t('yaml.reveal')}</Button>}
        {editable && (
          <span className="ml-auto flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={force} onChange={(e) => { setForce(e.target.checked); setResult(null); }} />{t('yaml.force')}</label>
            <Button data-testid="k8s-preview" disabled={busy || masked || !text.trim()} onClick={() => void run('preview')}>{t('yaml.preview')}</Button>
            <Button variant="primary" data-testid="k8s-apply" disabled={busy || !previewed} onClick={() => void run('apply')}>{t('yaml.apply')}</Button>
          </span>)}
      </div>
    </div>
  );
}

function ResultList({ kind, r }: { kind: 'preview' | 'apply'; r: Result }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  return (
    <div role="status" className="max-h-40 overflow-auto rounded border border-hud-border p-2 text-sm" data-testid="k8s-yaml-result">
      {r.error && <p className="text-hud-danger">{errText(t, r.error)} {r.detail}</p>}
      {kind === 'apply' && !r.error && <p className={r.ok ? 'text-hud-ok' : 'text-hud-danger'}>{r.ok ? t('yaml.applied', { count: r.applied }) : r.applied ? t('yaml.partial', { count: r.applied }) : t('yaml.rejected')}</p>}
      <ul>
        {r.items.map((i, n) => (
          <li key={n}>
            <span className={i.ok ? 'text-hud-ok' : 'text-hud-danger'}>{i.ok ? t(`yaml.${i.action}`) : errText(t, i.error ?? 'error')}</span>
            {' '}{i.kind} {i.namespace ? `${i.namespace}/` : ''}{i.name}
            {!!i.changed?.length && <span className="break-all font-mono text-xs text-hud-muted"> {i.changed.join(', ')}</span>}
            {i.detail && <span className="block break-words font-mono text-xs text-hud-warn">{i.detail}</span>}
          </li>))}
      </ul>
    </div>
  );
}
