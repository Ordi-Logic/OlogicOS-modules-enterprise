import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@ologicos/sdk';
import { MODULE } from '../api';

export const tabClass = (on: boolean) => `px-3 py-1.5 text-sm ${on ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`;

/** Panneau de détail recouvrant l'espace de travail, avec onglets. */
export default function Drawer({ title, tabs, tab, onTab, onClose, children }: { title: string; tabs: { id: string; label: string }[]; tab: string; onTab: (id: string) => void; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation(`mod:${MODULE}`);
  return (
    <section aria-label={title} data-testid="k8s-drawer" className="absolute inset-0 z-20 flex flex-col gap-3 bg-hud-surface-strong p-4">
      <div className="flex items-center gap-2"><h3 className="min-w-0 flex-1 truncate text-hud-primary">{title}</h3><IconButton icon="x" label={t('close')} onClick={onClose} /></div>
      <div role="tablist" aria-label={title} className="flex flex-wrap gap-1 border-b border-hud-border">
        {tabs.map((x) => <button key={x.id} type="button" role="tab" aria-selected={x.id === tab} className={tabClass(x.id === tab)} onClick={() => onTab(x.id)}>{x.label}</button>)}
      </div>
      {children}
    </section>
  );
}
