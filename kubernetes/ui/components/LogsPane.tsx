import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, sendModuleMessage, useUserEvents } from '@ologicos/sdk';
import { base, errCode, errText, MODULE } from '../api';

interface Line { ts: string | null; text: string }
interface Batch { streamId?: string; lines?: Line[]; dropped?: number; ended?: boolean }
const MAX_LINES = 5000;
// Séquences ANSI (couleurs, curseur) : retirées à l'affichage.
const ANSI = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g; // eslint-disable-line no-control-regex

export default function LogsPane({ instanceId, namespace, pod, containers }: { instanceId: string; namespace: string; pod: string; containers: string[] }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const [container, setContainer] = useState(containers[0] ?? '');
  const [live, setLive] = useState(false);
  const [previous, setPrevious] = useState(false);
  const [tail, setTail] = useState(200);
  const [q, setQ] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [dropped, setDropped] = useState(0);
  const [ended, setEnded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stream = useRef<string | null>(null);
  const early = useRef<Batch[]>([]); // lots arrivés avant l'accusé d'abonnement
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const take = (p: Batch) => {
    if (p.lines?.length) setLines((cur) => [...cur, ...p.lines!].slice(-MAX_LINES));
    if (p.dropped) setDropped((d) => d + p.dropped!);
    if (p.ended) setEnded(true);
  };
  useEffect(() => {
    let off = false; let id: string | null = null;
    stream.current = null; early.current = []; setLines([]); setDropped(0); setEnded(false); setError(null);
    const stop = (streamId: string) => { void sendModuleMessage(MODULE, 'kubernetes.logs-unsubscribe', { instanceId, streamId }).catch(() => {}); };
    if (live) {
      sendModuleMessage<{ streamId: string }>(MODULE, 'kubernetes.logs-subscribe', { instanceId, namespace, pod, container, tail }, 20_000).then((r) => {
        if (off) { stop(r.streamId); return; }
        id = r.streamId; stream.current = id;
        early.current.filter((b) => b.streamId === id).forEach(take); early.current = [];
      }, (e) => { if (!off) { setError(errCode(e)); setLive(false); } });
    } else {
      const p = new URLSearchParams({ namespace, pod, tail: String(tail), ...(container ? { container } : {}), ...(previous ? { previous: 'true' } : {}) });
      apiFetch<{ lines: Line[] }>(`${base(instanceId)}/logs?${p}`).then((r) => { if (!off) setLines(r.lines); }, (e) => { if (!off) setError(errCode(e)); });
    }
    return () => { off = true; if (id) stop(id); stream.current = null; };
  }, [instanceId, namespace, pod, container, tail, live, previous]);
  useUserEvents(MODULE, (e) => {
    if (e.type !== 'kubernetes.log-lines' || !live) return;
    const p = e.payload as Batch;
    if (!stream.current) { if (early.current.length < 50) early.current.push(p); } else if (p.streamId === stream.current) take(p);
  });

  const shown = useMemo(() => { const s = q.trim().toLowerCase(); return lines.map((l) => ({ ...l, text: l.text.replace(ANSI, '') })).filter((l) => !s || l.text.toLowerCase().includes(s)); }, [lines, q]);
  useEffect(() => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [shown]);
  const download = () => {
    const url = URL.createObjectURL(new Blob([shown.map((l) => `${l.ts ?? ''} ${l.text}`.trim()).join('\n')], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `${pod}.log`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {containers.length > 1 && <select className={`${inputClass} !w-auto`} aria-label={t('logs.container')} value={container} onChange={(e) => setContainer(e.target.value)}>{containers.map((c) => <option key={c}>{c}</option>)}</select>}
        <select className={`${inputClass} !w-auto`} aria-label={t('act.logs')} value={tail} onChange={(e) => setTail(Number(e.target.value))}>{[100, 200, 500, 1000].map((n) => <option key={n} value={n}>{t('logs.tail', { n })}</option>)}</select>
        <input type="search" className={`${inputClass} !w-40`} placeholder={t('search')} aria-label={t('search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-1.5"><input type="checkbox" data-testid="k8s-live" checked={live} onChange={(e) => { setLive(e.target.checked); setPrevious(false); }} />{t('logs.live')}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={previous} onChange={(e) => { setPrevious(e.target.checked); setLive(false); }} />{t('logs.previous')}</label>
        <Button className="ml-auto" disabled={!shown.length} onClick={download}>{t('logs.download')}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {dropped > 0 && <p className="text-xs text-hud-warn">{t('logs.dropped', { count: dropped })}</p>}
      {ended && <p role="status" className="text-xs text-hud-warn">{t('logs.ended')}</p>}
      <div ref={box} role="log" aria-live="off" aria-label={t('act.logs')} tabIndex={0} data-testid="k8s-logs" onScroll={() => { const el = box.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
        className="min-h-[14rem] flex-1 overflow-auto rounded border border-hud-border bg-hud-bg p-2 font-mono text-xs leading-relaxed">
        {!shown.length ? <p className="text-hud-muted">{t('empty')}</p> : shown.map((l, i) => <div key={i} className="whitespace-pre-wrap break-all">{l.ts && <span className="mr-2 text-hud-muted">{l.ts.slice(0, 19).replace('T', ' ')}</span>}{l.text}</div>)}
      </div>
    </div>
  );
}
