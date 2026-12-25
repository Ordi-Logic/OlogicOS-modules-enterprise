// Formulaire d'un serveur LDAP. Les secrets ne sont jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, HudPanel, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';
import { base } from './api';

type Kind = 'text' | 'number' | 'boolean' | 'select' | 'secret' | 'textarea';
interface Field { key: string; kind: Kind; default?: string | number; options?: string[] }
const F = (key: string, kind: Kind = 'text', o: Partial<Field> = {}): Field => ({ key, kind, ...o });

const SECTIONS: { id: 'server' | 'directory' | 'tls' | 'limits'; fields: Field[] }[] = [
  { id: 'server', fields: [F('port', 'number', { default: 389 }), F('ldapsPort', 'number', { default: 636 }), F('bindAddress'), F('publicHost')] },
  { id: 'directory', fields: [F('baseDn', 'text', { default: 'dc=ologicos,dc=local' }), F('bindDn'), F('bindPassword', 'secret'), F('requireAppPassword', 'boolean'), F('uidStart', 'number', { default: 20000 }), F('loginShell', 'text', { default: '/bin/bash' }), F('homeTemplate', 'text', { default: '/home/%u' })] },
  { id: 'tls', fields: [F('tlsMode', 'select', { default: 'required', options: ['required', 'optional'] }), F('tlsSource', 'select', { default: 'selfsigned', options: ['selfsigned', 'vault'] }), F('certificatePem', 'textarea'), F('privateKeyPem', 'secret'), F('passphrase', 'secret')] },
  { id: 'limits', fields: [F('maxConnections', 'number', { default: 200 }), F('maxPerIp', 'number', { default: 50 }), F('connectionsPerMin', 'number', { default: 600 }), F('idleTimeoutSec', 'number', { default: 300 }), F('ipAllow'), F('ipDeny')] },
];
const ALL = SECTIONS.flatMap((s) => s.fields);
const PANEL = 'shrink-0 [&>div]:overflow-visible';
const csv = (v: unknown) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const CERT_FIELDS = new Set(['certificatePem', 'privateKeyPem', 'passphrase']);

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:ldap-server');
  const c = instance?.config ?? defaults?.config ?? {};
  const [name, setName] = useState(instance?.name ?? defaults?.name ?? '');
  const [values, setValues] = useState<Record<string, string | boolean>>(() => Object.fromEntries(
    ALL.filter((f) => f.kind !== 'secret' && c[f.key] !== undefined).map((f) => [f.key, f.kind === 'boolean' ? c[f.key] === true || c[f.key] === 'true' : String(c[f.key])]),
  ));
  const [groups, setGroups] = useState<{ id: string; name: string }[] | null>([]);
  const [groupSel, setGroupSel] = useState<string[]>(() => csv(c.ologicosGroups));
  const [check, setCheck] = useState<{ ok: boolean; problems: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);

  // La liste des groupes est réservée aux administrateurs : à défaut, saisie manuelle des identifiants.
  useEffect(() => { apiFetch<{ id: string; name: string }[]>('/api/system/groups').then((g) => setGroups(Array.isArray(g) ? g : [])).catch(() => setGroups(null)); }, []);

  const set = (k: string, v: string | boolean) => { setValues((cur) => ({ ...cur, [k]: v })); setCheck(null); };
  const valueOf = (f: Field) => values[f.key] ?? (f.kind === 'boolean' ? false : f.default !== undefined ? String(f.default) : '');
  const tlsSource = String(valueOf(F('tlsSource', 'select', { default: 'selfsigned' })));
  const invalid = !name.trim() || groupSel.length === 0;

  const config = () => {
    const out: Record<string, unknown> = { ologicosGroups: groupSel.join(',') };
    for (const f of ALL) {
      if (vault.covers(f.key)) continue;
      const v = valueOf(f);
      if (f.kind === 'boolean') { out[f.key] = v === true; continue; }
      const s = String(v);
      if (f.kind === 'secret') { if (s) out[f.key] = s; continue; }
      if (f.kind === 'number') { if (s.trim()) out[f.key] = Number(s); continue; }
      if (s.trim() || instance) out[f.key] = s.trim();
    }
    return out;
  };
  const describe = (e: unknown) => (e instanceof ApiError ? [e.message, ...e.details].join(' — ') : t('errors.FAILED'));
  const runCheck = async () => {
    setErr(null);
    try { setCheck(await apiFetch(`${base}/check-config`, { method: 'POST', json: { instanceId: instance?.id, config: { ...config(), ...vault.testPayload() } } })); } catch (e) { setErr(describe(e)); }
  };
  const certMissing = tlsSource === 'vault' && vault.incomplete;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid || certMissing) return;
    setSaving(true); setErr(null);
    try {
      const body = { name: name.trim(), config: config(), ...vault.payload() };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: body });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body } });
      onClose();
    } catch (x) { setErr(describe(x)); setSaving(false); }
  };

  const field = (f: Field) => {
    if (vault.covers(f.key) || (CERT_FIELDS.has(f.key) && tlsSource !== 'vault')) return null;
    const label = t(`module.fields.${f.key}`);
    if (f.kind === 'boolean') return <label key={f.key} className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-[var(--hud-accent)]" checked={valueOf(f) === true} onChange={(e) => set(f.key, e.target.checked)} />{label}</label>;
    const value = String(valueOf(f));
    return (
      <label key={f.key} className="flex flex-col gap-1 text-sm">{label}
        {f.kind === 'select' ? <select className={inputClass} value={value} onChange={(e) => set(f.key, e.target.value)}>{f.options!.map((o) => <option key={o} value={o}>{t(`module.options.${f.key}.${o}`)}</option>)}</select>
          : f.kind === 'textarea' ? <textarea className={`${inputClass} h-24 font-mono text-xs`} value={value} spellCheck={false} onChange={(e) => set(f.key, e.target.value)} />
            : <input className={inputClass} type={f.kind === 'secret' ? 'password' : f.kind === 'number' ? 'number' : 'text'} autoComplete={f.kind === 'secret' ? 'new-password' : 'off'} value={value} placeholder={f.kind === 'secret' && instance ? t('settings.keep') : undefined} onChange={(e) => set(f.key, e.target.value)} />}
      </label>
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 text-hud-text" data-testid="ldap-settings">
      <label className="flex flex-col gap-1 text-sm">{t('settings.name')}<input className={inputClass} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
      <fieldset className="flex flex-col gap-1.5 rounded-md border border-hud-border p-2 text-sm">
        <legend className="hud-label">{t('module.fields.ologicosGroups')}</legend>
        {groups === null ? (
          <label className="flex flex-col gap-1">{t('settings.groupsManual')}<input className={`${inputClass} font-mono text-xs`} value={groupSel.join(',')} onChange={(e) => { setGroupSel(csv(e.target.value)); setCheck(null); }} /></label>
        ) : groups.length === 0 ? <p className="text-xs text-hud-muted">{t('settings.groupsNone')}</p> : groups.map((g) => (
          <label key={g.id} className="flex items-center gap-2"><input type="checkbox" className="accent-[var(--hud-accent)]" checked={groupSel.includes(g.id)} onChange={() => { setGroupSel((cur) => (cur.includes(g.id) ? cur.filter((x) => x !== g.id) : [...cur, g.id])); setCheck(null); }} />{g.name}</label>
        ))}
      </fieldset>
      {SECTIONS.map((s) => (
        <HudPanel key={s.id} title={t(`settings.${s.id}`)} collapsible defaultOpen={false} className={PANEL}>
          <div className="flex flex-col gap-2">
            {s.id === 'tls' && tlsSource === 'vault' && <CredentialSourcePicker vault={vault} />}
            {s.fields.map(field)}
          </div>
        </HudPanel>
      ))}
      {check && <p className={`text-sm ${check.ok ? 'text-hud-ok' : 'text-hud-danger'}`} role="status">{check.ok ? t('settings.valid') : check.problems.map((p) => t(`errors.${p}`, { defaultValue: p })).join(' · ')}</p>}
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>{t('actions.cancel')}</Button>
        <Button type="button" onClick={() => void runCheck()}>{t('actions.check')}</Button>
        <Button variant="primary" type="submit" disabled={invalid || saving || certMissing}>{t('actions.save')}</Button>
      </div>
    </form>
  );
}
