// Formulaire d'instance : zone de texte pour le kubeconfig (jamais pré-rempli) et test de connexion.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps } from '@ologicos/sdk';
import { errCode, errText, MODULE } from './api';

const LOCAL = /^https:\/\/(127\.|localhost|\[::1\]|0\.0\.0\.0)/i;
const isHttps = (v: string) => { try { return new URL(v).protocol === 'https:'; } catch { return false; } };
interface Probe { ok: boolean; error?: string; version?: string | null; nodes?: number | null }

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation(`mod:${MODULE}`);
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState({
    name: instance?.name ?? defaults?.name ?? '', apiUrl: String(c.apiUrl ?? ''), kubeconfig: '', ignoreSslErrors: c.ignoreSslErrors === true, readOnlyMode: c.readOnlyMode !== false,
    pollingIntervalSec: String(c.pollingIntervalSec ?? 30), certWarnDays: String(c.certWarnDays ?? 30),
  });
  const [probe, setProbe] = useState<Probe | 'running' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (p: Partial<typeof f>) => { setF((cur) => ({ ...cur, ...p })); setProbe(null); };
  const url = f.apiUrl.trim();
  const moved = !!instance && url !== String(c.apiUrl ?? '');
  const range = (v: string, min: number, max: number) => !Number.isInteger(Number(v)) || v === '' || Number(v) < min || Number(v) > max;
  const bad = { name: !f.name.trim(), apiUrl: !isHttps(url), kubeconfig: !f.kubeconfig.trim() && (!instance || moved), poll: range(f.pollingIntervalSec, 10, 3600), days: range(f.certWarnDays, 1, 365) };
  const invalid = Object.values(bad).some(Boolean);

  // L'adresse du kubeconfig est proposée si le champ est vide (k3s écrit 127.0.0.1 : à corriger).
  const paste = (kubeconfig: string) => { const server = /^\s*server:\s*["']?(https:\/\/[^\s"']+)/m.exec(kubeconfig)?.[1]; set({ kubeconfig, ...(!url && server ? { apiUrl: server } : {}) }); };
  const secret = f.kubeconfig.trim() ? { kubeconfig: f.kubeconfig } : {};
  const test = async () => {
    setProbe('running');
    try { setProbe(await apiFetch<Probe>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: { ...(instance ? { instanceId: instance.id } : {}), apiUrl: url, ignoreSslErrors: f.ignoreSslErrors, ...secret } })); } catch (e) { setProbe({ ok: false, error: errCode(e) }); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (invalid) return;
    setSaving(true); setError(null);
    const body = { name: f.name.trim(), config: { apiUrl: url, ignoreSslErrors: f.ignoreSslErrors, readOnlyMode: f.readOnlyMode, pollingIntervalSec: Number(f.pollingIntervalSec), certWarnDays: Number(f.certWarnDays), ...secret } };
    try {
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: body }); else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body } });
      onClose();
    } catch (x) { setError(x instanceof ApiError ? x.message : t('settings.saveError')); setSaving(false); }
  };
  const num = (k: 'pollingIntervalSec' | 'certWarnDays', isBad: boolean, min: number, max: number) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span><input type="number" min={min} max={max} className={inputClass} aria-invalid={isBad} value={f[k]} onChange={(e) => set({ [k]: e.target.value })} />{isBad && <span className="text-xs text-hud-danger">{t('settings.range', { min, max })}</span>}</label>);
  const flag = (k: 'ignoreSslErrors' | 'readOnlyMode') => <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid={`k8s-f-${k}`} checked={f[k]} onChange={(e) => set({ [k]: e.target.checked })} />{t(`module.fields.${k}`)}</label>;
  return (
    <form className="flex flex-col gap-3" data-testid="k8s-settings" onSubmit={(e) => void submit(e)}>
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('settings.name')}</span><input className={inputClass} data-testid="k8s-f-name" value={f.name} aria-invalid={bad.name} onChange={(e) => set({ name: e.target.value })} />{bad.name && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}</label>
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.kubeconfig')}</span>
        <textarea rows={8} spellCheck={false} autoComplete="off" className={`${inputClass} font-mono`} data-testid="k8s-f-kubeconfig" aria-invalid={bad.kubeconfig} value={f.kubeconfig} placeholder={instance && !moved ? t('settings.unchanged') : ''} onChange={(e) => paste(e.target.value)} />
        <span className="text-xs text-hud-muted">{t('settings.kubeconfigHint')}</span>
        {bad.kubeconfig && <span className="text-xs text-hud-danger">{t(moved ? 'settings.reenter' : 'settings.required')}</span>}</label>
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.apiUrl')}</span><input type="url" className={inputClass} data-testid="k8s-f-apiUrl" aria-invalid={bad.apiUrl} value={f.apiUrl} onChange={(e) => set({ apiUrl: e.target.value })} />
        <span className="text-xs text-hud-muted">{t('settings.apiUrlHint')}</span>
        {bad.apiUrl ? <span className="text-xs text-hud-danger">{t('settings.httpsOnly')}</span> : LOCAL.test(url) && <span className="text-xs text-hud-warn" data-testid="k8s-localhost">{t('settings.localhost')}</span>}</label>
      {flag('ignoreSslErrors')}{flag('readOnlyMode')}
      {num('pollingIntervalSec', bad.poll, 10, 3600)}{num('certWarnDays', bad.days, 1, 365)}
      <div className="flex flex-wrap items-center gap-3">
        <Button data-testid="k8s-test" disabled={bad.apiUrl || bad.kubeconfig || probe === 'running'} onClick={() => void test()}>{t(probe === 'running' ? 'settings.testing' : 'settings.test')}</Button>
        {probe && probe !== 'running' && <span role="status" className={`text-sm ${probe.ok ? 'text-hud-ok' : 'text-hud-danger'}`} data-testid="k8s-test-result">{probe.ok ? t('settings.testOk', { version: probe.version ?? '—', nodes: probe.nodes ?? '—' }) : t('settings.testFail', { reason: errText(t, probe.error ?? 'error') })}</span>}
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{error}</p>}
      <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={invalid || saving}>{t('save')}</Button></div>
    </form>
  );
}
