// Terminal xterm lié à UNE session d'exec serveur, chargé à la demande. Sortie par `user-event` (salle privée), saisie par `module-message`.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Button, inputClass, sendModuleMessage, useUserEvents } from '@ologicos/sdk';
import { errCode, errText, MODULE } from '../api';

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
/** Couleurs lues à l'exécution dans les variables du thème (aucune valeur en dur). */
function hudTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
  return { background: v('--hud-bg', 'black'), foreground: v('--hud-text', 'white'), cursor: v('--hud-accent', 'white'), selectionBackground: v('--hud-border', 'gray') };
}

export default function ConsolePane({ instanceId, namespace, pod, containers }: { instanceId: string; namespace: string; pod: string; containers: string[] }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const sid = useRef<string | null>(null);
  const [container, setContainer] = useState(containers[0] ?? '');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [why, setWhy] = useState('');

  useUserEvents(MODULE, (e) => {
    const p = e.payload as { sessionId?: string; data?: string; reason?: string };
    if (!sid.current || p.sessionId !== sid.current) return;
    if (e.type === 'kubernetes.exec-data' && p.data) term.current?.write(bytes(p.data));
    if (e.type === 'kubernetes.exec-closed') { sid.current = null; setState('closed'); setWhy(t(`closeReason.${p.reason}`, { defaultValue: t('closeReason.ended') })); }
  });
  useEffect(() => {
    const send = (type: string, payload: Record<string, unknown>) => sendModuleMessage(MODULE, `kubernetes.exec-${type}`, { instanceId, ...payload }).catch(() => {});
    const tm = new Terminal({ cursorBlink: true, fontFamily: 'monospace', fontSize: 13, scrollback: 5000, theme: hudTheme() });
    const fit = new FitAddon(); tm.loadAddon(fit); tm.open(host.current!); term.current = tm;
    const input = tm.onData((data) => { if (sid.current) void send('input', { sessionId: sid.current, data }); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const doFit = () => { try { fit.fit(); } catch { return; } clearTimeout(timer); timer = setTimeout(() => { if (sid.current) void send('resize', { sessionId: sid.current, cols: tm.cols, rows: tm.rows }); }, 100); };
    const ro = new ResizeObserver(doFit); ro.observe(host.current!);
    const mo = new MutationObserver(() => { tm.options.theme = hudTheme(); }); mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    let dead = false; setState('connecting');
    // Différé d'un tick : le double montage de StrictMode n'ouvre pas de session parasite.
    const opener = setTimeout(() => {
      try { fit.fit(); } catch { /* conteneur invisible */ }
      sendModuleMessage<{ sessionId: string }>(MODULE, 'kubernetes.exec-open', { instanceId, namespace, pod, container, cols: tm.cols, rows: tm.rows }, 20_000).then((r) => {
        if (dead) { void send('close', { sessionId: r.sessionId }); return; }
        sid.current = r.sessionId; setState('open'); tm.focus();
      }, (e) => { if (!dead) { setState('closed'); setWhy(errText(t, errCode(e))); } });
    }, 0);
    return () => {
      dead = true; clearTimeout(opener); clearTimeout(timer); ro.disconnect(); mo.disconnect(); input.dispose();
      if (sid.current) void send('close', { sessionId: sid.current });
      sid.current = null; tm.dispose(); term.current = null;
    };
  }, [instanceId, namespace, pod, container, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {containers.length > 1 && <select className={`${inputClass} !w-auto`} aria-label={t('logs.container')} value={container} onChange={(e) => setContainer(e.target.value)}>{containers.map((c) => <option key={c}>{c}</option>)}</select>}
        <span role="status" className={state === 'closed' ? 'text-hud-warn' : 'text-hud-muted'}>{state === 'closed' ? why : state === 'connecting' ? t('console.connecting') : t('console.warning')}</span>
        {state === 'closed' && <Button className="ml-auto" onClick={() => setAttempt((n) => n + 1)}>{t('console.reconnect')}</Button>}
      </div>
      <div className="min-h-[14rem] flex-1 rounded border border-hud-border bg-hud-bg p-1"><div ref={host} className="h-full w-full overflow-hidden" data-testid="k8s-console" /></div>
    </div>
  );
}
