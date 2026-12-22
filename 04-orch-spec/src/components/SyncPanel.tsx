// «Mit BPMN abgleichen» — first the preview, then apply.
//
// As when creating from BPMN: the app searches the domain via the process ID
// (catalog, remembered project folders, otherwise choose a folder or ZIP) and shows
// what will be created — here as a difference to the previous state:
//
//  · **Flow**: new, changed, renamed and removed steps,
//  · **Data model**: classes and interactions from the domain, merged
//    with the maintained ones (see `domainMerge.ts`),
//  · **Status**: which status new and changed things get — if the BPMN comes
//    from the implementation, that is e.g. «Umgesetzt»,
//  · **Pattern**: which are added in the new diagram, dropped or have other
//    parameters — recognized as when creating, with the patterns from the admin,
//  · **DMN tables**: the ones the spec holds against those of the project, for
//    the engine of the diagram (see `checkProjectDmns`); a ticked one is replaced,
//  · **Comments**: all stay; what hangs on a removed spot
//    is afterwards in the panel under «Ohne Stelle».
//
// Nothing is applied until «Übernehmen».
//
// **Only with the domain** (`mode: 'domain'`): the same with the stored
// BPMN — the flow stays, classes and interactions are synced,
// e.g. after the domain has grown in the project.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Database, FolderOpen, Loader2, MessageSquare, RefreshCw, Upload, X } from 'lucide-react';
import { allSteps, patternDiff, type MergeReport, type MergeStatus } from '../bpmn';
import { commentTargets } from '../comments';
import { differingPart, mergeDomain, type DomainMergeReport } from '../domainMerge';
import { enrichSpec, findSyncDomain, prepareInteractions, readProjectDir, readProjectZip, rememberOwnFolder, scanDomain, type DomainHit } from '../projectImport';
import { STATUSES, STATUS_META, type Model, type ProcessSpec, type Status } from '../types';
import { cls } from '../ui';
import { patternDefs } from '../patterns';
import { chooseFile } from '../filePick';
import { checkProjectDmns, type DmnCheck, type DmnChecks, type FoundDmn } from '../dmnProject';
import { engineLabel } from '../engineLabels';
import { useStore } from '../store';

export interface SyncPlan {
  spec: ProcessSpec;
  text: string;
  report: MergeReport;
  renames: Array<[string, string]>;
  /** Report of the sync with the domain — for the change log */
  domain?: DomainMergeReport;
  /** stored tables to replace by the ones of the project */
  dmns?: FoundDmn[];
}

interface Props {
  raw: string;
  from: string;
  current: ProcessSpec;
  model: Model | null;
  isDark: boolean;
  plan: (raw: string, from: string, st: MergeStatus) => SyncPlan | null;
  /** `domain`: only the data model — the BPMN is the stored one */
  mode?: 'bpmn' | 'domain';
  onApply: (plan: SyncPlan) => void;
  onClose: () => void;
}

/** A list with a symbol in front — long lists scroll. */
function Lines({ items, isDark }: { items: string[]; isDark: boolean }) {
  const c = cls(isDark);
  if (!items.length) return null;
  return (
    <div className={`font-mono text-[10px] max-h-32 overflow-y-auto ${c.muted}`}>
      {items.map((l, i) => <div key={i} className="truncate" title={l}>{l}</div>)}
    </div>
  );
}

function StatusSelect({ label, value, onChange, isDark }: { label: string; value: Status; onChange: (s: Status) => void; isDark: boolean }) {
  const c = cls(isDark);
  return (
    <label className={`flex items-center gap-1.5 text-[10px] ${c.muted2}`}>
      {label}
      <select value={value} onChange={e => onChange(e.target.value as Status)}
        className={`text-[11px] px-1.5 py-1 rounded border outline-none ${c.input}`}>
        {STATUSES.map(s => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
      </select>
    </label>
  );
}

/** What the table of the project changes — in a few words */
function dmnSummary(d: DmnCheck): string {
  const parts = [
    ...(d.missing ? ['liegt nicht neben der Spezifikation'] : []),
    ...(d.unreadable ? ['die gespeicherte ist nicht lesbar'] : []),
    ...(d.otherEngine ? [`bisher die Tabelle für ${engineLabel(d.otherEngine)}`] : []),
    ...(d.diff?.added.length ? [`${d.diff.added.length} ${d.diff.added.length === 1 ? 'Zeile' : 'Zeilen'} neu`] : []),
    ...(d.diff?.removed.length ? [`${d.diff.removed.length} ${d.diff.removed.length === 1 ? 'Zeile' : 'Zeilen'} entfallen`] : []),
    ...(d.diff?.order ? ['Reihenfolge der Zeilen anders'] : []),
    ...(d.diff?.columns ? ['Spalten oder Typen anders'] : []),
  ];
  return parts.join(' · ');
}

export default function SyncPanel({ raw, from, current, model, isDark, plan, mode = 'bpmn', onApply, onClose }: Props) {
  const domainOnly = mode === 'domain';
  const c = cls(isDark);
  const warn = isDark ? 'text-amber-400' : 'text-amber-600';
  const zipRef = useRef<HTMLInputElement>(null);
  // undefined = being searched, null = none found
  const [hit, setHit] = useState<DomainHit | null | undefined>(undefined);
  // the own project folder is remembered but not readable — no fallback to the catalog
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>('Domain wird gesucht …');
  const [error, setError] = useState('');
  // Only with the domain: what is newly added is already in the project — implemented
  const [st, setSt] = useState<MergeStatus>({ added: domainOnly ? 'implemented' : 'draft', changed: 'changed' });
  const [withDomain, setWithDomain] = useState(true);
  const [removeStale, setRemoveStale] = useState(false);
  const [prepare, setPrepare] = useState(true);
  // fields whose description comes from the domain - a correction made in the code
  const [takeDesc, setTakeDesc] = useState<ReadonlySet<string>>(new Set());
  const toggleDesc = (key: string, on: boolean) => setTakeDesc(prev => {
    const next = new Set(prev);
    if (on) next.add(key); else next.delete(key);
    return next;
  });

  // Search the domain via the process ID of the chosen diagram
  const processId = useMemo(() => {
    try { return plan(raw, from, st)?.spec.processId ?? current.processId ?? ''; } catch { return current.processId ?? ''; }
    // only per file — the status does not change the process ID
  }, [raw, from]); // eslint-disable-line react-hooks/exhaustive-deps
  // a folder or ZIP chosen here stays for this process — a change of the data (model)
  // must not throw it away and block the sync again
  const picked = useRef<string | null>(null);
  useEffect(() => {
    if (picked.current === processId) return;
    picked.current = null;
    let alive = true;
    setHit(undefined);
    setUnreadable([]);
    setError('');
    setBusy('Domain wird gesucht …');
    (processId ? findSyncDomain(processId, model, t => alive && setBusy(t)) : Promise.resolve(null))
      .then(h => {
        if (!alive) return;
        if (h && 'blocked' in h) { setHit(null); setUnreadable(h.unreadable); } else setHit(h);
      })
      .catch(e => { if (alive) { setHit(null); setError(e instanceof Error ? e.message : String(e)); } })
      .finally(() => { if (alive) setBusy(null); });
    return () => { alive = false; };
  }, [processId, model]);

  /** Supply the domain later from a chosen folder or ZIP — a chosen folder with the process is remembered as its project folder. */
  const domainFrom = async (read: () => Promise<Array<{ path: string; text: string }>>, source: string, dir?: FileSystemDirectoryHandle) => {
    try {
      setBusy(`${source} wird gelesen …`);
      const domain = scanDomain(await read());
      if (!domain.some(t => t.processName === processId && t.owner)) {
        setError(`In ${source} gibt es kein Objekt mit \`val processName = "${processId}"\`.`);
      } else {
        if (dir && processId) await rememberOwnFolder(model, processId, dir);
        setError(''); setUnreadable([]); setHit({ domain, source }); picked.current = processId;
      }
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const pickDir = async () => {
    if (!('showDirectoryPicker' in window)) { setError('Ordner wählen geht nur in Chrome oder Edge — als Alternative ein ZIP wählen.'); return; }
    const dir = await window.showDirectoryPicker({ mode: 'read' }).catch(() => null);
    if (dir) await domainFrom(() => readProjectDir(dir), `Ordner ${dir.name}`, dir);
  };

  // The result — recomputed on every setting, nothing is stored
  const result = useMemo(() => {
    try {
      const p = plan(raw, from, st);
      if (!p) return null;
      const enriched = hit && withDomain ? enrichSpec(p.spec, hit.domain, model) : null;
      const dom = enriched ? mergeDomain(p.spec, enriched.spec, { status: st, removeStale, prepare, takeDescriptions: takeDesc }) : null;
      const bare = !enriched && prepare ? prepareInteractions(p.spec, model) : null;
      const spec = dom?.spec ?? bare?.spec ?? p.spec;
      // Comments on spots that no longer exist afterwards — they stay
      const vorher = new Set(commentTargets(current, allSteps(current.steps)).map(t => t.key));
      const nachher = new Set(commentTargets(spec, allSteps(spec.steps)).map(t => t.key));
      const lost = (spec.comments ?? []).filter(t => vorher.has(t.target) && !nachher.has(t.target)).length;
      return { ok: true as const, plan: { ...p, spec, ...(dom ? { domain: dom.report } : {}) }, enriched, dom, prepared: dom?.report.prepared ?? bare?.prepared ?? [], lost, patterns: patternDiff(current, spec) };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  }, [plan, raw, from, st, hit, withDomain, removeStale, prepare, takeDesc, model, current]);

  const r = result?.ok ? result : null;

  // The stored DMN tables against the project — for the engine the process has after the sync.
  // After the search for the domain: both may ask for access to the folders
  const { loadDmn } = useStore();
  const [tables, setTables] = useState<DmnChecks | null>(null);
  // what the user ticked or unticked - kept when the tables are compared again (another folder chosen)
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const takes = (t: DmnCheck) => !!t.project && (chosen.get(t.iaId) ?? t.take);
  const planned = useRef<ProcessSpec | null>(null);
  planned.current = r?.plan.spec ?? null;
  const decisions = r ? JSON.stringify([r.plan.spec.engine, r.plan.spec.processId,
    ...(r.plan.spec.interactions ?? []).filter(i => i.kind === 'decision' && i.dmnFile).map(i => [i.id, i.key])]) : null;
  const searched = hit !== undefined;
  useEffect(() => {
    const spec = planned.current;
    if (!searched || !decisions || !spec) return;
    let alive = true;
    setTables(null);
    void checkProjectDmns(spec, current.engine, model, loadDmn)
      // failed as a whole: said - Übernehmen must not wait for it forever
      .catch((e: unknown) => ({ checks: [], same: 0, noAccess: [], failed: [e instanceof Error ? e.message : String(e)] }))
      .then(t => { if (alive) setTables(t); });
    return () => { alive = false; };
  }, [decisions, searched, hit, model, loadDmn, current.engine]);
  const dmns = (tables?.checks ?? []).flatMap(t => (t.project && takes(t) ? [t.project] : []));
  const hasDmns = !!r?.plan.spec.interactions?.some(i => i.kind === 'decision' && i.dmnFile);
  const showDmns = hasDmns && (!tables || !!tables.checks.length || !!tables.failed.length || !!tables.noAccess.length || tables.same > 0);
  const steps = r?.plan.report;
  const dom = r?.dom?.report;
  const pd = r?.patterns;
  const patternName = (id: string) => patternDefs(model).find(d => d.id === id)?.name ?? id;
  const params = (ps: Record<string, string>) => Object.entries(ps).filter(([, v]) => v !== '').map(([k, v]) => `${k}=${v}`).join(', ');
  const patternLines = pd ? [
    ...pd.added.map(u => `+ ${patternName(u.id)} «${u.where}»${params(u.params) ? ` (${params(u.params)})` : ''}`),
    ...pd.changed.map(({ use, before }) => `~ ${patternName(use.id)} «${use.where}»: ${params(before) || '–'} → ${params(use.params) || '–'}`),
    ...pd.removed.map(u => `− ${patternName(u.id)} «${u.where}»`),
  ] : [];
  const nothing = !!steps && !steps.added.length && !steps.changed.length && !steps.removed.length && !steps.renamed.length
    && !steps.confirmed.length && !patternLines.length;
  const bestaetigt = `→ ${STATUS_META[st.changed].label}`;

  return (
    <div className={`flex-shrink-0 px-3 py-2.5 border-b space-y-2 ${c.border} ${isDark ? 'bg-white/5' : 'bg-black/5'}`}>
      <div className="flex items-center gap-2">
        {domainOnly ? <Database size={12} className={c.muted2} /> : <RefreshCw size={12} className={c.muted2} />}
        <span className={`text-[11px] font-semibold ${c.text}`}>{domainOnly ? 'Mit Domain abgleichen' : 'Mit BPMN abgleichen'}</span>
        {!domainOnly && <span className={`text-[10px] font-mono truncate ${c.muted}`}>{from}</span>}
        {busy && <span className={`flex items-center gap-1 text-[10px] ${c.muted}`}><Loader2 size={10} className="animate-spin" /> {busy}</span>}
        <button onClick={onClose} title="Abbrechen — nichts wird übernommen" className={`ml-auto ${c.muted}`}><X size={12} /></button>
      </div>

      {error && <p className={`text-[10px] ${isDark ? 'text-rose-400' : 'text-rose-600'}`}>{error}</p>}
      {result && !result.ok && <p className={`text-[10px] ${isDark ? 'text-rose-400' : 'text-rose-600'}`}>BPMN nicht lesbar: {result.error}</p>}

      {steps && (
        <div className={`grid gap-3 ${domainOnly && nothing ? '' : 'md:grid-cols-2'}`}>
          {/* Flow — when syncing only with the domain, only if the
              stored BPMN had not been applied yet */}
          {!(domainOnly && nothing) && <div className="space-y-1 min-w-0">
            <p className={`text-[10px] uppercase tracking-wider ${c.muted}`}>Ablauf</p>
            <p className={`text-[10px] ${c.muted2}`}>
              {nothing ? `unverändert · ${steps.kept} Schritte` : <>
                {steps.kept} behalten · {steps.added.length} neu · {steps.changed.length} geändert
                {steps.renamed.length ? ` · ${steps.renamed.length} umbenannt` : ''} · {steps.removed.length} entfallen
                {steps.confirmed.length ? ` · ${steps.confirmed.length} Angepasste ${bestaetigt}` : ''}
              </>}
            </p>
            <Lines isDark={isDark} items={[...steps.added.map(n => `+ ${n}`), ...steps.changed.map(n => `~ ${n}`),
              ...steps.renamed.map(n => `✎ ${n}`), ...steps.removed.map(n => `− ${n}`),
              ...steps.confirmed.map(n => `✓ ${n} ${bestaetigt}`)]} />
            {/* Pattern: recognized as when creating — here as a difference */}
            {!!patternLines.length && (
              <>
                <p className={`text-[10px] pt-1 ${c.muted2}`}>
                  Pattern: {pd!.added.length} neu · {pd!.changed.length} geändert · {pd!.removed.length} entfallen
                </p>
                <Lines isDark={isDark} items={patternLines} />
              </>
            )}
          </div>}

          {/* Data model */}
          <div className="space-y-1 min-w-0">
            <p className={`text-[10px] uppercase tracking-wider ${c.muted}`}>Datenmodell</p>
            {hit === undefined ? (
              <p className={`text-[10px] ${c.muted}`}>Domain wird gesucht …</p>
            ) : hit ? (
              <>
                <label className={`flex items-center gap-1.5 text-[10px] ${c.muted2}`}>
                  {!domainOnly && <input type="checkbox" checked={withDomain} onChange={e => setWithDomain(e.target.checked)} />}
                  {domainOnly ? 'Domain' : 'mit der Domain abgleichen'}
                  {r?.enriched && <> — <span className="font-mono">{r.enriched.object}</span> aus {hit.source}</>}
                </label>
                {hit.note && <p className={`text-[10px] ${warn}`}><AlertTriangle size={10} className="inline mr-1 -mt-0.5" />{hit.note}</p>}
                {/* the catalog is as old as its last build — the current code is in the project folder
                    (e.g. when this browser has no access to the remembered folders yet) */}
                {hit.source === 'Katalog' && (
                  <p className={`flex items-center gap-1.5 text-[10px] ${c.muted}`}>
                    Der Katalog ist so alt wie sein letzter Aufbau — für den aktuellen Stand:
                    <button onClick={pickDir} disabled={!!busy}
                      className={`flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border disabled:opacity-40 ${c.btn}`}>
                      <FolderOpen size={10} /> Projekt-Ordner wählen
                    </button>
                  </p>
                )}
                {withDomain && !r?.enriched && <p className={`text-[10px] ${warn}`}>Die Domain kennt <span className="font-mono">{processId}</span> nicht.</p>}
                {dom && (
                  <>
                    <p className={`text-[10px] ${c.muted2}`}>
                      {dom.kept} unverändert · {dom.added.length} neu · {dom.changed.length} geändert
                      {dom.foreign.length ? ` · ${dom.foreign.length} nicht vom Prozess (entfernt)` : ''}
                      {dom.stale.length ? ` · ${dom.stale.length} ${removeStale ? 'entfernt' : 'nur in der Spezifikation'}` : ''}
                      {dom.confirmed.length ? ` · ${dom.confirmed.length} Angepasste ${bestaetigt}` : ''}
                    </p>
                    <Lines isDark={isDark} items={[...dom.added.map(n => `+ ${n}`), ...dom.changed.map(n => `~ ${n}`),
                      ...dom.confirmed.map(n => `✓ ${n} ${bestaetigt}`),
                      ...dom.foreign.map(n => `− ${n} — Service eines anderen Projekts`),
                      ...dom.stale.map(n => `${removeStale ? '−' : '?'} ${n}`)]} />
                    {!!dom.stale.length && (
                      <label className={`flex items-center gap-1.5 text-[10px] ${c.muted2}`}
                        title="Nur was schon umgesetzt war — Entwürfe sind der Domain voraus und bleiben">
                        <input type="checkbox" checked={removeStale} onChange={e => setRemoveStale(e.target.checked)} />
                        was die Domain nicht mehr kennt, entfernen
                      </label>
                    )}
                    {!!dom.descriptions.length && (
                      <div className="space-y-0.5">
                        <p className={`text-[10px] ${c.muted2}`}
                          title="Beschreibungen gehören der Spezifikation - wurde eine im Code korrigiert, hier anhaken, dann kommt sie aus der Domain">
                          {dom.descriptions.length === 1 ? 'Eine Beschreibung ist' : `${dom.descriptions.length} Beschreibungen sind`} in der Domain anders — angehakt: aus der Domain übernehmen
                          {dom.descriptions.length > 1 && (
                            <button className="ml-1.5 underline"
                              onClick={() => setTakeDesc(dom.descriptions.every(d => takeDesc.has(d.key)) ? new Set() : new Set(dom.descriptions.map(d => d.key)))}>
                              {dom.descriptions.every(d => takeDesc.has(d.key)) ? 'keine' : 'alle'}
                            </button>
                          )}
                        </p>
                        {dom.descriptions.map(d => ({ d, part: differingPart(d.spec, d.code) })).map(({ d, part }) => (
                          <label key={d.key} className={`flex items-start gap-1.5 text-[10px] ${c.muted2}`}
                            title={`Spezifikation:\n${d.spec}\n\nDomain:\n${d.code}`}>
                            <input type="checkbox" className="mt-0.5" checked={takeDesc.has(d.key)} onChange={e => toggleDesc(d.key, e.target.checked)} />
                            <span className="min-w-0">
                              <span className="font-mono">{d.where}</span>
                              <span className={`block truncate ${takeDesc.has(d.key) ? 'line-through opacity-60' : ''}`}>Spez: {part.a}</span>
                              <span className={`block truncate ${takeDesc.has(d.key) ? '' : 'opacity-60'}`}>Domain: {part.b}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {r?.enriched && (r.enriched.warnings.length > 0 || r.enriched.unmatched.length > 0 || r.enriched.unresolved.length > 0) && (
                  <div className={`text-[10px] space-y-0.5 ${warn}`}>
                    {r.enriched.warnings.map((w, i) => <div key={i} className="flex items-start gap-1"><AlertTriangle size={10} className="flex-shrink-0 mt-0.5" /> <span>{w}</span></div>)}
                    {!!r.enriched.unmatched.length && <div>Ohne Schritt im Ablauf: {r.enriched.unmatched.join(', ')}</div>}
                    {!!r.enriched.unresolved.length && <div>Typen weder im Projekt noch im Katalog: {r.enriched.unresolved.join(', ')}</div>}
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-1.5">
                <p className={`text-[10px] ${warn}`}>
                  <AlertTriangle size={10} className="inline mr-1 -mt-0.5" />
                  {unreadable.length ? <>
                    Der Projekt-Ordner {unreadable.map(n => `«${n}»`).join(', ')} liess sich nicht lesen — der Browser merkt sich
                    den Zugriff je Adresse der App. Mit dem Katalog wird nicht abgeglichen, er kann älter sein als das Projekt
                  </> : <>
                    Kein Domain-Objekt mit <span className="font-mono">val processName = "{processId}"</span> im Katalog oder in den
                    gemerkten Projekt-Ordnern
                  </>} — Projekt-Ordner oder ZIP wählen{domainOnly ? '.' : ', oder nur den Ablauf abgleichen.'}
                </p>
                <div className="flex items-center gap-2">
                  <button onClick={pickDir} disabled={!!busy}
                    className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded border disabled:opacity-40 ${c.btn}`}>
                    <FolderOpen size={12} /> Projekt-Ordner wählen
                  </button>
                  <input ref={zipRef} type="file" accept=".zip" className="hidden"
                    onChange={e => {
                      const f = e.target.files?.[0];
                      if (f) void domainFrom(async () => readProjectZip(new Uint8Array(await f.arrayBuffer())), f.name);
                      e.target.value = '';
                    }} />
                  <button onClick={() => void chooseFile(zipRef.current)} disabled={!!busy}
                    className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded border disabled:opacity-40 ${c.btn}`}>
                    <Upload size={12} /> ZIP wählen
                  </button>
                </div>
              </div>
            )}
            {r && (r.prepared.length > 0 || !prepare) && (
              <label className={`flex items-start gap-1.5 text-[10px] ${c.muted2}`}>
                <input type="checkbox" className="mt-0.5" checked={prepare} onChange={e => setPrepare(e.target.checked)} />
                <span>Schritte ohne Interaktion als Entwurf mit In/Out vorbereiten
                  {r.prepared.length ? `: ${r.prepared.join(', ')}` : ''}</span>
              </label>
            )}
          </div>
        </div>
      )}

      {/* DMN tables: the stored ones against the project */}
      {showDmns && (
        <div className="space-y-1 min-w-0">
          <p className={`text-[10px] uppercase tracking-wider ${c.muted}`}>DMN-Tabellen</p>
          {!tables && <p className={`text-[10px] ${c.muted}`}>Werden mit dem Projekt verglichen …</p>}
          {!!tables?.same && <p className={`text-[10px] ${c.muted2}`}>{tables.same} wie im Projekt</p>}
          {tables?.checks.map(t => (t.project ? (
            <div key={t.iaId}>
              <label className={`flex items-start gap-1.5 text-[10px] ${c.muted2}`}
                title="Angehakt: die Tabelle aus dem Projekt ersetzt die gespeicherte — was hier daran geändert wurde, geht verloren">
                <input type="checkbox" className="mt-0.5" checked={takes(t)}
                  onChange={e => setChosen(prev => new Map(prev).set(t.iaId, e.target.checked))} />
                <span className="min-w-0">
                  <span className="font-mono">{t.name}</span> aus dem Projekt übernehmen
                  (<span className="font-mono">{r?.plan.spec.engine === 'c8' ? 'camunda8' : 'camunda'}/{t.project.file}</span>) — {dmnSummary(t)}
                </span>
              </label>
              {t.diff && <Lines isDark={isDark} items={[...t.diff.added.map(x => `+ ${x}`), ...t.diff.removed.map(x => `− ${x}`)]} />}
            </div>
          ) : !tables.noAccess.length && (
            <p key={t.iaId} className={`text-[10px] ${warn}`}>
              <AlertTriangle size={10} className="inline mr-1 -mt-0.5" />
              <span className="font-mono">{t.name}</span>: {dmnSummary(t)} — im Projekt liegt unter{' '}
              <span className="font-mono">src/main/resources/{r?.plan.spec.engine === 'c8' ? 'camunda8' : 'camunda'}</span> keine.
            </p>
          )))}
          {!!tables?.noAccess.length && (
            <p className={`text-[10px] ${warn}`}>
              <AlertTriangle size={10} className="inline mr-1 -mt-0.5" />
              Nicht verglichen — kein Zugriff auf den Projekt-Ordner {tables.noAccess.map(n => `«${n}»`).join(', ')} in diesem Browser (Admin → Katalog).
            </p>
          )}
          {tables?.failed.map(f => <p key={f} className={`text-[10px] ${warn}`}>Nicht gelesen: {f}</p>)}
        </div>
      )}

      {r && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1">
          <StatusSelect label="Status für Neues" value={st.added} onChange={s => setSt({ ...st, added: s })} isDark={isDark} />
          <StatusSelect label="für Geändertes" value={st.changed} onChange={s => setSt({ ...st, changed: s })} isDark={isDark} />
          {!domainOnly && (
            <label className={`flex items-center gap-1.5 text-[10px] ${c.muted2}`}
              title={'Ein- und Ausgaben und Mock aller Schritte so, wie sie im BPMN stehen — auch dort, wo das Diagramm sie nicht geändert hat.\n'
                + 'Für eine Spezifikation, deren gespeicherte Mappings veraltet sind (z. B. aus einer älteren Version importiert). '
                + 'Die Bedeutung der Zeilen bleibt; was du in der Orch Spec an Mappings geändert hast, geht verloren.'}>
              <input type="checkbox" checked={!!st.mappingsFromBpmn} onChange={e => setSt({ ...st, mappingsFromBpmn: e.target.checked || undefined })} />
              Mappings aus dem BPMN übernehmen
            </label>
          )}
          {r.lost > 0 && (
            <span className={`flex items-center gap-1 text-[10px] ${c.muted}`}
              title="Kommentare werden nie gelöscht — sie stehen im Kommentar-Panel unter «Ohne Stelle», bis sie erledigt sind">
              <MessageSquare size={10} /> {r.lost} Kommentar{r.lost === 1 ? '' : 'e'} an entfallenen Stellen bleiben erhalten
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button onClick={onClose} className={`text-[11px] px-2.5 py-1.5 rounded border ${c.btn}`}>Abbrechen</button>
            <button onClick={() => onApply({ ...r.plan, ...(dmns.length ? { dmns } : {}) })} disabled={(hit === undefined && !!busy) || (hasDmns && !tables) || (domainOnly && !r.dom && !r.prepared.length && !dmns.length)}
              title={hit === undefined ? 'Domain wird noch gesucht' : hasDmns && !tables ? 'DMN-Tabellen werden noch verglichen' : domainOnly && !r.dom && !dmns.length ? 'Ohne Domain gibt es nichts abzugleichen' : undefined}
              className={`text-[11px] px-3 py-1.5 rounded font-semibold disabled:opacity-40 ${c.btnPrimary}`}>
              Übernehmen
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
