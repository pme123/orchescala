// A collection to the newer version of its API in the API catalog: what changed for its services,
// what that means for the version of the project, and the update itself (apiCatalog/update.ts).
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, ClipboardCopy, Loader2, RefreshCw, X } from 'lucide-react';
import type { LinkedApi } from '../apiCatalog/catalog';
import type { Change, Level } from '../apiCatalog/diff';
import { changelogOf, LEVEL_LABEL, updateCollection, type CollectionUpdate, type ServiceUpdate } from '../apiCatalog/update';
import type { ApiCatalog } from '../apiCatalog/useApiCatalog';
import { StateChip, type AdminTone } from '../components/adminUi';
import type { Model } from '../types';
import { cls } from '../ui';
import type { OpenApiFile } from './openApiFile';
import { readApi } from './openApiRest';
import { useServices } from './store';
import type { ServiceCollectionSpec } from './types';

const MEANS: Record<Level, string> = {
  none: 'Die Services dieser Collection sind nicht betroffen — es braucht kein neues Release.',
  patch: 'Für die Prozesse, die diese Services aufrufen, ändert sich nichts.',
  minor: 'Es kommt etwas dazu, Bestehendes bleibt gültig.',
  major: 'Prozesse, die diese Services aufrufen, müssen allenfalls angepasst werden.',
};
const TONE: Record<Level, AdminTone> = { none: 'off', patch: 'ok', minor: 'ok', major: 'warn' };
const WHERE: Record<Change['where'], string> = { operation: '', request: 'Anfrage', response: 'Antwort' };

type State = { kind: 'loading' } | { kind: 'problem'; text: string } | { kind: 'ready'; kept: OpenApiFile; file: OpenApiFile; update: CollectionUpdate };

export default function ApiUpdateDialog({ spec, of, catalog, model, isDark, onClose, onSave }: {
  spec: ServiceCollectionSpec; of: LinkedApi; catalog: ApiCatalog; model: Model | null; isDark: boolean;
  onClose: () => void;
  /** saves the collection - the message if that does not work */
  onSave: (next: ServiceCollectionSpec) => Promise<string | null>;
}) {
  const c = cls(isDark);
  const { loadOpenApi, saveOpenApi } = useServices();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const alive = { current: true };
    const read = async (): Promise<State> => {
      const { stored, file } = spec.source ?? {};
      const kept = stored && file ? await loadOpenApi(stored, file) : null;
      if (!kept) return { kind: 'problem', text: 'Die bisherige OpenAPI ist bei der Collection nicht hinterlegt — ohne sie lässt sich nicht sagen, was geändert hat. In der Collection unter «OpenAPI importieren» die bisherige Datei wählen und hinterlegen.' };
      const now = await catalog.load(of.source, of.api);
      if (!now.ok) return { kind: 'problem', text: now.message };
      return { kind: 'ready', kept, file: now.value, update: updateCollection(spec, kept.doc, now.value.doc, model?.domainTypes) };
    };
    void read().catch((e: unknown): State => ({ kind: 'problem', text: e instanceof Error ? e.message : String(e) })).then(s => { if (alive.current) setState(s); });
    return () => { alive.current = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- what the dialog was opened with
  }, []);

  const ready = state.kind === 'ready' ? state : null;
  const concerned = useMemo(() => ready?.update.services.filter(s => !s.there) ?? [], [ready]);
  const there = ready?.update.services.filter(s => s.there) ?? [];
  const ahead = !!ready?.update.ahead;
  const before = of.version || 'unbekannt';

  const apply = async () => {
    if (!ready) return;
    setSaving(true); setError('');
    const api = readApi(ready.file.doc);
    // the OpenAPI first: a collection that names the new version must not keep the old one
    const stored = await saveOpenApi(spec.slug, ready.file, spec.source?.stored).catch(() => null);
    const message = !stored ? 'Die OpenAPI liess sich nicht bei der Collection hinterlegen — nichts wurde geändert.'
      : await onSave({
        ...ready.update.next,
        source: { ...(spec.source ?? {}), title: api.title || spec.source?.title, version: api.version ?? spec.source?.version, file: ready.file.file, stored, catalog: ready.file.catalog },
      }).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    // not saved: the OpenAPI goes back too, otherwise the next comparison would find nothing
    if (message && stored) await saveOpenApi(spec.slug, ready.kept, stored).catch(() => null);
    setSaving(false);
    if (message) setError(message); else onClose();
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-6" onClick={saving ? undefined : onClose}>
      <div role="dialog" aria-label="Update der Collection" onClick={e => e.stopPropagation()}
        className={`max-w-3xl w-full max-h-[85vh] flex flex-col rounded-xl border p-5 gap-3 ${c.border2} ${c.panelStrong}`}>
        <div className="flex items-center gap-2">
          <RefreshCw size={13} className={`shrink-0 ${c.muted2}`} />
          <h3 className={`min-w-0 truncate text-sm font-semibold ${c.text}`}>Update «{spec.title}»</h3>
          <span className={`text-[11px] font-mono whitespace-nowrap ${c.muted}`}>{before} → {of.api.version}</span>
          <button onClick={onClose} disabled={saving} aria-label="Schliessen" className={`ml-auto p-1 rounded ${c.muted} ${c.hover}`}><X size={13} /></button>
        </div>
        {state.kind === 'loading' && <p className={`flex items-center gap-1.5 text-[11px] ${c.muted}`}><Loader2 size={11} className="animate-spin" /> wird verglichen …</p>}
        {state.kind === 'problem' && <p className={`flex items-start gap-1.5 text-[11px] ${c.text}`}><AlertTriangle size={11} className="mt-0.5 shrink-0 text-amber-500" /> {state.text}</p>}
        {ready && (
          <>
            <div className={`rounded border px-3 py-2.5 flex items-start gap-2.5 ${c.border2} ${c.panel}`} data-testid="recommendation">
              <StateChip isDark={isDark} tone={TONE[ready.update.level]} label={LEVEL_LABEL[ready.update.level]} />
              <div className="min-w-0 text-[11px]">
                <p className={c.text}>{ahead && <>Die Services sind schon auf dem Stand {of.api.version} — nur die hinterlegte OpenAPI ist noch {before}. Das Update ersetzt sie{ready.update.level === 'none' ? '' : ' und bringt die neuen Texte und Angaben'}. </>}{ready.update.level === 'none' || ahead ? '' : <>Empfehlung für das nächste Release von <span className="font-mono">{spec.project}</span>. </>}{ahead && ready.update.level === 'none' ? '' : MEANS[ready.update.level]}</p>
                {ready.update.level === 'major' && <p className={`mt-0.5 text-[10px] ${c.muted}`}>Solange das Projekt eine Version 0.x hat, zählt dafür die zweite Zahl hoch.</p>}
              </div>
            </div>
            <div className={`flex-1 min-h-0 overflow-y-auto space-y-2.5 text-[11px] ${c.muted2}`}>
              {concerned.map(s => <Service key={s.id} s={s} isDark={isDark} />)}
              {there.length > 0 && <p className="flex items-start gap-1.5"><Check size={11} className="mt-0.5 shrink-0" /> Schon auf dem neuen Stand: {there.map(s => s.name).join(', ')}</p>}
              <More title="Neue Operationen" names={ready.update.added.map(o => o.name)} hint="Wählbar nach dem Update unter «OpenAPI importieren»." isDark={isDark} />
              <More title="Geändert, hier nicht verwendet" names={ready.update.others.map(o => o.before.name)} isDark={isDark} />
            </div>
            <p className={`text-[10px] ${c.muted}`}>Übernommen werden nur die Änderungen der API. Eigene Namen, Mappings und In/Out bleiben; was du prüfen musst, steht beim Service.</p>
          </>
        )}
        {error && <p className="text-[11px] text-rose-500 flex items-center gap-1.5"><AlertTriangle size={11} /> {error}</p>}
        <div className="flex items-center gap-2">
          {ready && concerned.length > 0 && (
            <button onClick={() => void navigator.clipboard.writeText(changelogOf(spec.title, before, of.api.version, ready.update)).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 3000); }, () => setError('Kopieren ging nicht.'))}
              title="Die Änderungen als Text, z. B. für den Changelog des Projekts" className={`flex items-center gap-1.5 text-xs px-3 py-2 rounded border ${c.btn}`}>
              <ClipboardCopy size={12} /> {copied ? 'kopiert' : 'Als Text kopieren'}
            </button>
          )}
          <button disabled={saving} onClick={onClose} className={`ml-auto text-xs px-3 py-2 rounded border disabled:opacity-40 ${c.btn}`}>{ready ? 'Abbrechen' : 'Schliessen'}</button>
          {ready && (
            <button disabled={saving} onClick={() => void apply()} className={`flex items-center gap-1.5 text-xs px-3 py-2 rounded font-semibold disabled:opacity-40 ${c.btnPrimary}`}>
              {saving && <Loader2 size={12} className="animate-spin" />} {ahead ? 'OpenAPI nachführen' : 'Update übernehmen'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Service({ s, isDark }: { s: ServiceUpdate; isDark: boolean }) {
  const c = cls(isDark);
  const [open, setOpen] = useState(true);
  return (
    <div className={`rounded border ${c.border2}`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className={`w-full flex items-center gap-2 px-3 py-2 text-left ${c.hover}`}>
        {open ? <ChevronDown size={11} className="shrink-0" /> : <ChevronRight size={11} className="shrink-0" />}
        <span className={`min-w-0 truncate font-semibold ${c.text}`}>{s.name}</span>
        <StateChip isDark={isDark} tone={TONE[s.level]} label={LEVEL_LABEL[s.level]} />
        <span className={`ml-auto whitespace-nowrap text-[10px] ${c.muted}`}>{s.diff.changes.length} {s.diff.changes.length === 1 ? 'Änderung' : 'Änderungen'}</span>
      </button>
      {open && (
        <div className="px-3 pb-2.5 space-y-1">
          {s.review.map(r => (
            <p key={r} className={`flex items-start gap-1.5 rounded border px-2 py-1 ${c.text} ${isDark ? 'border-amber-500/40 bg-amber-500/10' : 'border-amber-300 bg-amber-50'}`}>
              <AlertTriangle size={10} className="mt-1 shrink-0" /> <span className="min-w-0 break-words">{r}</span>
            </p>
          ))}
          {s.diff.changes.map((x, i) => (
            <div key={i} className="flex items-baseline gap-2" title={x.text}>
              <span aria-label={x.kind === 'added' ? 'neu' : x.kind === 'removed' ? 'entfallen' : 'geändert'}
                className={`w-2 shrink-0 font-mono font-bold ${x.kind === 'added' ? (isDark ? 'text-emerald-300' : 'text-emerald-700') : x.kind === 'removed' ? 'text-rose-500' : (isDark ? 'text-amber-300' : 'text-amber-700')}`}>
                {x.kind === 'added' ? '+' : x.kind === 'removed' ? '−' : '~'}
              </span>
              <span className={`w-12 shrink-0 text-[10px] ${c.muted}`}>{WHERE[x.where]}</span>
              {x.path && <span className={`max-w-[55%] shrink-0 truncate font-mono ${c.text}`} title={x.path}>{x.path}</span>}
              <span className="min-w-0 flex-1 truncate">{x.text}</span>
              <span className={`shrink-0 text-[10px] ${x.level === 'major' ? (isDark ? 'text-amber-300' : 'text-amber-700') : c.muted}`}>{LEVEL_LABEL[x.level]}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function More({ title, names, hint, isDark }: { title: string; names: string[]; hint?: string; isDark: boolean }) {
  const c = cls(isDark);
  const [open, setOpen] = useState(false);
  if (!names.length) return null;
  return (
    <div>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className={`flex items-center gap-1 hover:underline ${c.muted2}`}>
        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />} {title}: {names.length}
      </button>
      {open && <p className="mt-1 pl-4 font-mono text-[10px] break-words">{names.join(', ')}{hint && <span className={`block mt-0.5 font-sans ${c.muted}`}>{hint}</span>}</p>}
    </div>
  );
}
