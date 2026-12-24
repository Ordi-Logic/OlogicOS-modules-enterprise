import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import Settings from './Settings';
import Widget from './Widget';
import Workspace from './Workspace';

const snapshot = {
  status: 'degraded', at: 1, version: 'v1.31.1+k3s1', credentialExpiresAt: null, usage: { cpuPct: 25, memPct: 50 },
  nodes: { total: 2, ready: 1, items: [{ name: 'n1', ready: true, schedulable: true, roles: ['control-plane'], pressure: [], cpuPct: 25, memPct: 50 }] },
  pods: { total: 3, phases: {}, failing: [{ namespace: 'web', name: 'api-1', reason: 'CrashLoopBackOff' }], failingCount: 1 }, workloads: { total: 1, degraded: [], degradedCount: 0 },
};
const apiFetch = vi.fn();
const sendModuleMessage = vi.fn();
let readOnlyMode = false; let role = 'admin'; let userEvent: (e: unknown) => void = () => {};

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a), sendModuleMessage: (...a: unknown[]) => sendModuleMessage(...a),
  useModuleEvents: () => undefined, useUserEvents: (_m: string, h: (e: unknown) => void) => { userEvent = h; },
  useAuthRole: (roles: string[]) => roles.includes(role), InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'K3s-Lab', enabled: true, status: 'ok', config: {} }] }),
}));
vi.mock('./components/YamlEditor', () => ({ default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <textarea data-testid="yaml" defaultValue={value} onChange={(e) => onChange(e.target.value)} /> }));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:kubernetes', fr, true, true); i18n.addResourceBundle('en', 'mod:kubernetes', en, true, true);
  await i18n.changeLanguage('fr');
});
const posts = () => apiFetch.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => [String(c[0]).split('/instances/a')[1] ?? c[0], c[1].json]);
beforeEach(() => {
  apiFetch.mockReset(); sendModuleMessage.mockReset(); readOnlyMode = false; role = 'admin';
  sendModuleMessage.mockResolvedValue({ streamId: 's1' });
  apiFetch.mockImplementation(async (url: string, o?: { json?: { force?: boolean } }) => {
    if (url.endsWith('/latest')) return { snapshot, readOnlyMode };
    if (url.includes('/r/namespaces')) return { items: [{ name: 'web' }] };
    if (url.includes('/r/deployments')) return { items: [{ name: 'api', namespace: 'web', desired: 2, ready: 1, images: ['nginx:1'] }] };
    if (url.includes('/r/pods')) return { items: [{ name: 'api-1', namespace: 'web', status: 'CrashLoopBackOff', ready: '0/1', restarts: 9, containers: ['app'] }] };
    if (url.includes('/r/nodes')) return { items: [{ name: 'n1', ready: true, schedulable: true, roles: [] }] };
    if (url.includes('/r/secrets')) return { items: [{ name: 's', namespace: 'web', type: 'Opaque', keys: ['pw'] }] };
    if (url.includes('/logs?')) return { lines: [{ ts: null, text: '\u001b[31mrouge\u001b[0m' }] };
    if (url.includes('/yaml?')) return { yaml: url.includes('reveal=true') ? 'data: {pw: x}' : 'data: {pw: "********"}' };
    if (url.endsWith('/yaml/preview')) return { ok: true, items: [{ kind: 'ConfigMap', name: 'c', namespace: 'web', ok: true, action: 'update', changed: ['data.a'] }] };
    if (url.endsWith('/yaml/apply')) return { ok: true, applied: 1, items: [] };
    if (url.endsWith('/actions/node')) return o?.json?.force ? { ok: true } : { ok: false, needsForce: true, blockers: [{ namespace: 'web', name: 'solo', reason: 'unmanaged' }] };
    if (url.endsWith('/test-connection')) return { ok: true, version: 'v1.31.1', nodes: 2 };
    return { ok: true, items: [] };
  });
});
const tab = async (name: string) => fireEvent.click(await screen.findByRole('tab', { name }));

describe('kubernetes', () => {
  it('Widget : nœuds, pods en échec, usage', async () => {
    render(<Widget instanceId="a" mode="single" />);
    expect((await screen.findByTestId('k8s-widget-nodes')).textContent).toContain('1/2');
    expect(screen.getByText(/K3s-Lab/)).toBeTruthy();
  });

  it('Vue d\'ensemble : compteurs et problèmes', async () => {
    render(<Workspace />);
    expect((await screen.findByTestId('k8s-stat-failing')).textContent).toBe('1');
    expect(screen.getByTestId('k8s-issues').textContent).toContain('CrashLoopBackOff');
    expect(screen.getByTestId('k8s-mode').textContent).toBe(fr.mode.readWrite);
  });

  it('Charges : changement de réplicas confirmé', async () => {
    render(<Workspace />); await tab(fr.tabs.workloads);
    fireEvent.click(await screen.findByRole('button', { name: 'Réplicas api' }));
    fireEvent.change(screen.getByTestId('k8s-replicas'), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('k8s-confirm'));
    await waitFor(() => expect(posts()).toContainEqual(['/actions/scale', { kind: 'Deployment', namespace: 'web', name: 'api', replicas: 4 }]));
  });

  it('Suppression : le nom doit être retapé', async () => {
    render(<Workspace />); await tab(fr.tabs.workloads);
    fireEvent.click(await screen.findByRole('button', { name: 'Supprimer api' }));
    expect(screen.getByTestId('k8s-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('k8s-retype'), { target: { value: 'api' } });
    fireEvent.click(screen.getByTestId('k8s-confirm'));
    await waitFor(() => expect(posts()[0]?.[0]).toBe('/actions/delete_resource'));
  });

  it('Lecture seule et rôles : aucune action proposée', async () => {
    readOnlyMode = true;
    const a = render(<Workspace />); await tab(fr.tabs.pods);
    await screen.findByTestId('k8s-table-pods');
    expect(screen.queryByRole('button', { name: /Supprimer|Console/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: fr.tabs.deploy })).toBeNull();
    a.unmount(); readOnlyMode = false; role = 'operator';
    render(<Workspace />); await tab(fr.tabs.pods);
    expect(await screen.findByRole('button', { name: 'Supprimer api-1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Console/ })).toBeNull();
  });

  it('Drain : les pods bloquants sont montrés avant de forcer', async () => {
    render(<Workspace />); await tab(fr.tabs.nodes);
    fireEvent.click(await screen.findByRole('button', { name: 'Vider n1' }));
    fireEvent.click(screen.getByTestId('k8s-confirm'));
    expect(await screen.findByText(/web\/solo/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: fr.drain.force }));
    await waitFor(() => expect(posts().at(-1)).toEqual(['/actions/node', { name: 'n1', action: 'drain', force: true }]));
  });

  it('Logs : couleurs ANSI retirées, suivi en direct filtré par flux, désabonnement', async () => {
    const v = render(<Workspace />); await tab(fr.tabs.pods);
    fireEvent.click(await screen.findByRole('button', { name: 'Logs api-1' }));
    await waitFor(() => expect(screen.getByTestId('k8s-logs').textContent).toBe('rouge'));
    fireEvent.click(screen.getByTestId('k8s-live'));
    await waitFor(() => expect(sendModuleMessage).toHaveBeenCalled());
    await waitFor(() => { userEvent({ type: 'kubernetes.log-lines', payload: { streamId: 's1', lines: [{ ts: null, text: 'direct' }] } }); expect(screen.getByTestId('k8s-logs').textContent).toContain('direct'); });
    userEvent({ type: 'kubernetes.log-lines', payload: { streamId: 'autre', lines: [{ ts: null, text: 'intrus' }] } });
    expect(screen.getByTestId('k8s-logs').textContent).not.toContain('intrus');
    v.unmount();
    expect(sendModuleMessage.mock.calls.at(-1)?.slice(1, 3)).toEqual(['kubernetes.logs-unsubscribe', { instanceId: 'a', streamId: 's1' }]);
  });

  it('YAML : simulation obligatoire, refaite si le texte change', async () => {
    render(<Workspace />); await tab(fr.tabs.deploy);
    const area = await screen.findByTestId('yaml');
    fireEvent.change(area, { target: { value: 'a: 1' } });
    expect(screen.getByTestId('k8s-apply')).toBeDisabled();
    fireEvent.click(screen.getByTestId('k8s-preview'));
    await waitFor(() => expect(screen.getByTestId('k8s-apply')).toBeEnabled());
    expect(screen.getByTestId('k8s-yaml-result').textContent).toContain('data.a');
    fireEvent.change(area, { target: { value: 'a: 2' } });
    expect(screen.getByTestId('k8s-apply')).toBeDisabled();
  });

  it('Secret : masqué et non enregistrable, puis révélé à la demande', async () => {
    render(<Workspace />); await tab(fr.tabs.config);
    fireEvent.click(await screen.findByRole('button', { name: fr.res.secrets }));
    fireEvent.click(await screen.findByRole('button', { name: 'YAML s' }));
    expect(await screen.findByText(fr.yaml.masked)).toBeTruthy();
    expect(screen.getByTestId('k8s-preview')).toBeDisabled();
    fireEvent.click(screen.getByTestId('k8s-reveal'));
    await waitFor(() => expect(screen.getByTestId('k8s-preview')).toBeEnabled());
  });

  it('Settings : adresse reprise du kubeconfig, avertissement 127.0.0.1, ressaisie si la cible change', async () => {
    const a = render(<Settings moduleId="kubernetes" onClose={() => {}} />);
    fireEvent.change(screen.getByTestId('k8s-f-kubeconfig'), { target: { value: 'clusters:\n- cluster:\n    server: https://127.0.0.1:6443\n' } });
    expect((screen.getByTestId('k8s-f-apiUrl') as HTMLInputElement).value).toBe('https://127.0.0.1:6443');
    expect(screen.getByTestId('k8s-localhost')).toBeTruthy();
    expect((screen.getByTestId('k8s-f-readOnlyMode') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId('k8s-test'));
    expect((await screen.findByTestId('k8s-test-result')).textContent).toContain('v1.31.1');
    a.unmount();
    const instance = { id: 'a', name: 'K', moduleId: 'kubernetes', enabled: true, status: 'ok', config: { apiUrl: 'https://k:6443', kubeconfig: '********' } } as never;
    render(<Settings moduleId="kubernetes" instance={instance} onClose={() => {}} />);
    expect((screen.getByTestId('k8s-f-kubeconfig') as HTMLTextAreaElement).value).toBe('');
    fireEvent.change(screen.getByTestId('k8s-f-apiUrl'), { target: { value: 'https://autre:6443' } });
    expect(screen.getByText(fr.settings.reenter)).toBeTruthy();
  });

  it('aucune couleur hexadécimale ; seules dépendances permises', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
    for (const f of walk(__dirname).filter((x) => /\.tsx?$/.test(x) && !x.includes('.test.'))) {
      const s = readFileSync(f, 'utf8');
      expect(s, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/); expect(s, f).not.toMatch(/core\/frontend/);
    }
  });
});
