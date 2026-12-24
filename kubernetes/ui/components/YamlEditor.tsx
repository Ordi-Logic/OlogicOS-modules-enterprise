// Éditeur YAML (CodeMirror), chargé à la demande. Couleurs : jetons du thème actif uniquement.
import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { yaml } from '@codemirror/lang-yaml';
import { tags } from '@lezer/highlight';

const c = (name: string) => `var(--hud-${name})`;
const mix = (name: string, pct: number) => `color-mix(in srgb, var(--hud-${name}) ${pct}%, transparent)`;
const highlight = HighlightStyle.define([
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: c('series-1') }, { tag: tags.string, color: c('series-2') },
  { tag: [tags.number, tags.bool, tags.null, tags.keyword], color: c('series-3') }, { tag: [tags.comment, tags.meta], color: c('muted'), fontStyle: 'italic' },
]);
const theme = EditorView.theme({
  '&': { height: '100%', color: c('text'), backgroundColor: 'transparent', fontSize: '13px' }, '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }, '.cm-content': { caretColor: c('primary') }, '.cm-cursor': { borderLeftColor: c('primary') },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: mix('accent', 25) },
  '.cm-activeLine': { backgroundColor: mix('accent', 7) }, '.cm-activeLineGutter': { backgroundColor: mix('accent', 12) },
  '.cm-gutters': { backgroundColor: c('surface'), color: c('muted'), borderRight: `1px solid ${c('border')}` },
  '.cm-panels, .cm-tooltip': { backgroundColor: c('surface-strong'), color: c('text') }, '.cm-textfield': { backgroundColor: c('surface'), color: c('text') },
});

/** Non contrôlé : `value` n'est lu qu'au montage (changer `key` pour recharger). */
export default function YamlEditor({ value, readOnly, label, onChange }: { value: string; readOnly: boolean; label: string; onChange: (v: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const cb = useRef(onChange); cb.current = onChange;
  useEffect(() => {
    const view = new EditorView({ parent: host.current!, state: EditorState.create({ doc: value, extensions: [
      basicSetup, yaml(), theme, syntaxHighlighting(highlight), EditorState.readOnly.of(readOnly), EditorView.contentAttributes.of({ 'aria-label': label }),
      EditorView.updateListener.of((u) => { if (u.docChanged) cb.current(u.state.doc.toString()); }),
    ] }) });
    return () => view.destroy();
  }, [readOnly]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={host} className="h-full overflow-hidden" />;
}
