import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { errCode, errText, MODULE } from '../api';

/** Confirmation avant une action. `retype` : nom à retaper (suppression). `onConfirm` renvoie une promesse ; l'échec s'affiche ici. Échap annule. */
export default function ConfirmDialog({ action, name, retype = false, label, danger = true, disabled, onConfirm, onClose, children }: {
  action: string; name: string; retype?: boolean; label: string; danger?: boolean; disabled?: boolean; onConfirm: () => Promise<unknown>; onClose: () => void; children?: ReactNode;
}) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  const go = async () => { setBusy(true); setError(null); try { await onConfirm(); } catch (e) { setError(errCode(e)); } finally { setBusy(false); } };
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-hud-bg/70 p-4" role="presentation" onClick={onClose}>
      <form role="alertdialog" aria-modal="true" aria-label={t(`confirm.${action}`, { name })} className="hud-glass flex w-full max-w-md flex-col gap-3 rounded-lg border border-hud-border p-4 text-hud-text"
        onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <h3 className="text-hud-primary">{t(`confirm.${action}`, { name })}</h3>
        <p className="text-sm text-hud-muted">{t(`confirm.${action}Hint`)}</p>
        {children}
        {retype && <label className="flex flex-col gap-1 text-sm">{t('confirm.type', { name })}<input autoFocus className={inputClass} value={typed} autoComplete="off" data-testid="k8s-retype" onChange={(e) => setTyped(e.target.value)} /></label>}
        {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button type="submit" variant={danger ? 'danger' : 'primary'} autoFocus={!retype} data-testid="k8s-confirm" disabled={busy || disabled || (retype && typed !== name)}>{label}</Button>
        </div>
      </form>
    </div>
  );
}
