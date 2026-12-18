// A service collection: on the left its services and the types of the API, on
// the right the chosen service — the request (parameters, body), its `In`, the
// response and its `Out`, and between them the mappings in FEEL:
//
//   In ──(parameters, body)──▶ request          response ──(Out mappings)──▶ Out
//
// Saved automatically like a process (version/ETag, a change elsewhere is a
// conflict and nothing is overwritten).
import { AlertTriangle, ArrowLeft, Boxes, Braces, Check, ClipboardCopy, FileCode2, FileUp, FolderOpen, Layers, ListOrdered, Loader2, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { Fragment, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePermissions } from '../auth';
import { useConfirm } from '../components/Confirm';
import FeelInput from '../components/FeelInput';
import { PasteTypeButton, StandaloneTypeEditor } from '../components/TypeBuilder';
import { checkFeel, expectedFor, fieldVariables, isFeel, type VarNode } from '../feel';
import { useStore } from '../store';
import { parseDomainRef } from '../serviceTypes';
import { SCALA_TYPES, STATUSES, STATUS_META, type Field, type Mapping, type Status, type TypeDef } from '../types';
import { PanelWidthHandle, StatusChip, cls } from '../ui';
import { nowIsoWithTimezone, uid } from '../util';
import {
  API_NAME, apiKey, apiList, apiName, apiOf, apisOf, basePathParams, collectionPackage, collectionStatus, collectionTrait, inPathBase, membersOf, normalPathBase, processFrame, sameApi,
  projectSuggestions, renameApi, renameProject, serviceIssues, serviceTopic, suggestPathBase, typeHome, unusedTypes, withoutService, workerPath,
} from './collection';
import OpenApiImport from './OpenApiImport';
import { takeOpenApi, type OpenApiFile } from './openApiFile';
import { catalogProjects, knownProjects, missingApis, syncWithCatalog, withProjectDomain, type CatalogSync, type Stale } from './catalogCollections';
import { adoptHierarchyTypes, type Adopted } from './hierarchy';
import { AdoptDialog, AdoptList } from './AdoptChoice';
import { readSources } from '../projects';
import { findSyncDomainFor, readProjectZip, rememberOwnFolder, scanDomain, serviceProjectTarget, type DomainHit } from '../projectImport';
import CollectionExport from './CollectionExport';
import { transferOf, transferText } from '../transfer';
import { MethodChip } from './ui';
import { headerVar } from './names';
import { useServices } from './store';
import { HTTP_METHODS, isCollection, type BodyRef, type CollectionService, type HttpMethod, type OutCase, type ParamIn, type RequestParam, type ServiceCollectionSpec } from './types';
import { outCaseMapping, outCaseOf, ownCaseFields, prunedOutCases, sharedOutFields, withOutCase } from './outCases';
import { fieldsOnce } from '../scala';
import { ProjectSelect } from '../components/SpecMeta';
import { defaultServiceBasePath } from './scalaCollection';
import { withCollectionTypes } from './serviceProcess';
import type { Model } from '../types';
import { chooseFile } from '../filePick';

type Selection = { kind: 'overview' } | { kind: 'service'; id: string } | { kind: 'type'; id: string };

/** width of the list of services and types — dragged at its edge, kept per browser */
const LIST_W_KEY = 'orch-spec.serviceListWidth';

/** The model of a collection: the catalog with the classes of the other collections — what its types can refer to. */
const TypeModel = createContext<Model | null | undefined>(undefined);
function useTypeModel(): Model | null {
  const { model } = useStore();
  const own = useContext(TypeModel);
  return own === undefined ? model : own;
}

export default function CollectionView({ slug, onBack }: { slug: string; onBack: () => void }) {
  const { isDark, model } = useStore();
  const { loadService, saveService, services, loadOpenApi } = useServices();
  /** «Kopieren» done (or not) - said next to the buttons */
  const [copied, setCopied] = useState<string | null>(null);
  // the classes of the other collections — a type here can refer to them (a copied class to its original)
  const collections = useMemo(() => services.map(x => x.data).filter(isCollection), [services]);
  const typeModel = useMemo(() => withCollectionTypes(model, collections, slug), [model, collections, slug]);
  // read only while a run of the studio is open for the project of this collection
  const { canEdit } = usePermissions(services.find(s => s.slug === slug)?.data.project);
  const c = cls(isDark);
  const [spec, setSpec] = useState<ServiceCollectionSpec | null>(null);
  const [listW, setListW] = useState(() => {
    try { const n = Number(localStorage.getItem(LIST_W_KEY)); return n >= 240 && n <= 720 ? n : 320; } catch { return 320; }
  });
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'dirty' | 'saving' | 'conflict' | 'error'>('saved');
  const [saveError, setSaveError] = useState('');
  const [selection, setSelection] = useState<Selection>({ kind: 'overview' });
  const [importOpen, setImportOpen] = useState(false);
  // the OpenAPI chosen at «Neue Collection» — the import opens with it once the collection is there
  const [importFile, setImportFile] = useState<OpenApiFile | undefined>(undefined);
  useEffect(() => {
    if (!spec) return;
    const o = takeOpenApi(slug);
    if (o) { setImportFile(o); setImportOpen(true); }
  }, [spec?.slug, slug]);
  const [exportOpen, setExportOpen] = useState(false);
  /** the Abgleich to look at before it applies */
  const [syncPreview, setSyncPreview] = useState<SyncShown | null>(null);
  // the types the hierarchy has to choose — the collection before they are taken
  const [adoptFrom, setAdoptFrom] = useState<{ base: ServiceCollectionSpec; intro?: string } | null>(null);
  /** while the domain is searched or read */
  const [syncBusy, setSyncBusy] = useState('');
  /** the own project folder is remembered but not readable — the Abgleich asks for it instead of taking the catalog */
  const [syncBlocked, setSyncBlocked] = useState<string[] | null>(null);
  // what reading the chosen folder or ZIP gave — shown in the dialog, not behind it
  const [blockedNote, setBlockedNote] = useState<{ text: string; ok: boolean } | null>(null);
  /** why the folder is asked for when it is readable: the domain found has nothing to compare with */
  const [syncReason, setSyncReason] = useState<string | null>(null);
  // the part of the service in view — marked in the outline on the left
  const pane = useRef<HTMLDivElement>(null);
  const [activePart, setActivePart] = useState<ServicePart | null>(null);
  const spy = useCallback(() => {
    const el = pane.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + 24;
    let current: ServicePart | null = null;
    for (const node of el.querySelectorAll<HTMLElement>('[data-part]')) if (node.getBoundingClientRect().top <= top) current = node.dataset.part as ServicePart;
    setActivePart(current ?? 'in');
  }, []);
  const jumpTo = useCallback((part: ServicePart) => {
    document.getElementById(partAnchor(part))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  useEffect(() => { setActivePart('in'); pane.current?.scrollTo({ top: 0 }); }, [selection]);
  /** what the last Abgleich did (or that there was nothing to do) */
  const [syncNote, setSyncNote] = useState('');
  const version = useRef<string | null>(null);
  // the last state set — several changes in one event build on each other
  const latest = useRef<ServiceCollectionSpec | null>(null);

  useEffect(() => {
    let gone = false;
    loadService(slug)
      .then(r => {
        if (gone) return;
        if (!r) { setError(`services/${slug}.json gibt es nicht (mehr).`); return; }
        if (!isCollection(r.data)) { setError(`services/${slug}.json ist keine Collection.`); return; }
        version.current = r.version;
        latest.current = r.data;
        setSpec(r.data);
        if (r.data.services[0]) setSelection({ kind: 'service', id: r.data.services[0].id });
      })
      .catch(e => { if (!gone) setError(e instanceof Error ? e.message : String(e)); });
    return () => { gone = true; };
  }, [slug, loadService]);

  const update = useCallback((fn: (s: ServiceCollectionSpec) => ServiceCollectionSpec) => {
    if (!latest.current) return;
    const next = fn(latest.current);
    latest.current = next;
    setSpec(next);
    setSaveState('dirty');
  }, []);

  // autosave — a moment after the last change; one write at a time, what changes
  // meanwhile goes with the next one (otherwise it would conflict with its own version)
  const inFlight = useRef(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (saveState !== 'dirty' || !canEdit || inFlight.current) return;
    const t = setTimeout(async () => {
      const sent = latest.current;
      if (!sent || !version.current) return;
      const data = { ...sent, updatedAt: nowIsoWithTimezone() };
      inFlight.current = true;
      setSaveState('saving');
      const r = await saveService(data, version.current);
      inFlight.current = false;
      if (r.status === 'saved') {
        version.current = r.version;
        if (latest.current === sent) { latest.current = data; setSaveState('saved'); }
        else { setSaveState('dirty'); setTick(n => n + 1); }
      } else if (r.status === 'conflict') setSaveState('conflict');
      else { setSaveState('error'); setSaveError(r.message); }
    }, 800);
    return () => clearTimeout(t);
  }, [spec, saveState, canEdit, saveService, tick]);

  if (error) return <div className="p-6 text-xs text-rose-500 flex items-center gap-2"><AlertTriangle size={12} /> {error}</div>;
  if (!spec) return <div className={`p-6 text-xs ${c.muted} flex items-center gap-2`}><Loader2 size={12} className="animate-spin" /> Lade Collection …</div>;

  const service = selection.kind === 'service' ? spec.services.find(s => s.id === selection.id) : undefined;
  const type = selection.kind === 'type' ? spec.types.find(t => t.id === selection.id) : undefined;
  // the types of the API by name - the list is easier to search that way
  const schemaTypes = spec.types.filter(t => !t.interactionId).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'de'));
  // no hook here (after the returns above) - a walk over the types is cheap
  const unused = unusedTypes(spec);
  const patchService = (id: string, patch: Partial<CollectionService>) =>
    update(s => ({ ...s, services: s.services.map(x => (x.id === id ? { ...x, ...patch } : x)) }));

  // Abgleich with the catalog: what changes is shown first, nothing is deleted without asking
  // as the process sync: the own project folder first (it has the current state), the catalog otherwise
  /** a collection with only classes: the package whose classes the Abgleich takes */
  const classesOf = (cur: ServiceCollectionSpec) => (cur.services.some(s => s.name.trim()) ? null : `${collectionPackage(cur)}.schema`);
  /**
   * opens the preview of the changes — or gives the note why there is none; `missing`: the domain
   * has nothing to compare with - another folder may have it
   */
  const syncFrom = (hit: DomainHit | null): { text: string; missing?: true } | undefined => {
    const cur = latest.current;
    if (!cur) return undefined;
    const source = hit?.source ?? 'Katalog';
    const m = hit && source !== 'Katalog' ? withProjectDomain(model, hit.domain) : model;
    const r = syncWithCatalog(cur, m);
    const classes = classesOf(cur);
    if (!r) {
      // the project is known, but not the API: say which one and what the project has
      const gap = classes ? null : missingApis(cur, m);
      return {
        missing: true,
        text: classes ? `${hit ? source : 'Der Katalog'} hat keine Klassen in ${classes}`
          : gap?.missing.length ? `${hit ? source : 'Der Katalog'} kennt ${gap.missing.length === 1 ? 'die API' : 'die APIs'} ${gap.missing.join(', ')} nicht — das Projekt hat ${gap.known.join(', ') || 'keine REST-Services'}`
          : gap ? `${hit ? source : 'Der Katalog'} ordnet ${gap.apis.length === 1 ? 'die API' : 'die APIs'} ${gap.apis.join(', ')} keiner API des Projekts eindeutig zu — das Projekt hat ${gap.known.join(', ') || 'keine REST-Services'}`
          : hit ? `${source} kennt das Projekt nicht` : 'Weder ein Projekt-Ordner noch der Katalog kennt das Projekt',
      };
    }
    if (!r.added.length && !r.updated.length && !r.addedTypes.length && !r.removedTypes.length && !r.removed.length && !r.adopted.length && !r.renamedApis.length && !r.ambiguousApis.length && !r.stale.length) return { text: `Abgleich: wie ${source === 'Katalog' ? 'im Katalog' : `in ${source}`} — nichts zu ändern` };
    setSyncPreview({ ...r, source, ...(hit?.note ? { note: hit.note } : {}), rerun: (keep, drop) => syncWithCatalog(cur, m, keep, drop) ?? r });
    return undefined;
  };
  const runSync = async () => {
    const cur = latest.current;
    if (!cur) return;
    setSyncNote(''); setSyncBlocked(null); setBlockedNote(null); setSyncBusy('Domain wird gesucht …');
    try {
      const hit = await findSyncDomainFor(serviceProjectTarget(cur.project), model, setSyncBusy);
      if (hit && 'blocked' in hit) { setSyncReason(null); setSyncBlocked(hit.unreadable); return; }
      const r = syncFrom(hit);
      // nothing there to compare with: another project folder (or a ZIP) may have it
      if (r?.missing) { setSyncReason(r.text); setSyncBlocked([]); return; }
      setSyncNote(r?.text ?? '');
    } catch (e) {
      setSyncNote(e instanceof Error ? e.message : String(e));
    } finally { setSyncBusy(''); }
  };
  /**
   * The domain from a chosen folder or ZIP — when the remembered one is not readable. A chosen
   * folder that has the services is remembered as the project folder: the next Abgleich reads it.
   * What it gives stays in the dialog until there is a preview.
   */
  const syncFromFiles = async (read: () => Promise<Array<{ path: string; text: string }>>, source: string, dir?: FileSystemDirectoryHandle) => {
    const cur = latest.current;
    if (!cur) return;
    setBlockedNote(null);
    setSyncBusy(`${source} wird gelesen …`);
    try {
      const domain = scanDomain(await read());
      const classes = classesOf(cur);
      if (classes ? !domain.some(t => t.pkg === classes) : !serviceProjectTarget(cur.project).has(domain)) {
        setBlockedNote({ text: classes ? `In ${source} gibt es keine Klassen in ${classes} — den Ordner des Projekts wählen.` : `In ${source} gibt es keine Services von ${cur.project} — den Ordner dieses Projekts wählen.`, ok: false });
        return;
      }
      const remembered = dir ? await rememberOwnFolder(model, cur.project, dir) : false;
      const note = syncFrom({ domain, source });
      if (!note) { setSyncBlocked(null); return; }
      setBlockedNote({ text: `${note.text}.${remembered ? ' Der Ordner ist gemerkt — der nächste Abgleich liest ihn direkt.' : ''}`, ok: !note.missing });
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) setBlockedNote({ text: e instanceof Error ? e.message : String(e), ok: false });
    } finally { setSyncBusy(''); }
  };
  const applySync = (r: CatalogSync) => {
    update(() => r.spec);
    setSyncPreview(null);
    const deleted = r.stale.filter(x => (x.kind === 'service' ? !r.spec.services.some(s => s.id === x.id) : !r.spec.types.some(t => t.id === x.id))).length;
    const parts = [[deleted, 'gelöscht'], [r.added.length, 'neu'], [r.updated.length, 'aktualisiert'], [r.addedTypes.length, 'neue Typen'], [r.adopted.length, 'aus der Hierarchie'], [r.renamedApis.length, 'API-Pakete'], [r.removedTypes.length, 'Typen entfernt'], [r.removed.length, 'entfernt']] as const;
    setSyncNote(`Abgleich: ${parts.filter(([n]) => n).map(([n, what]) => `${n} ${what}`).join(', ')}`);
  };

  return (
    <TypeModel.Provider value={typeModel}>
    <div className="flex flex-col h-full min-h-0">
      {/* head */}
      <div className={`flex items-center gap-3 px-3 py-2 border-b ${c.border}`}>
        <button onClick={onBack} title="Zurück zu den Services" className={`p-1 rounded ${c.muted} ${c.hover}`}><ArrowLeft size={14} /></button>
        <Boxes size={14} className={isDark ? 'text-teal-300' : 'text-teal-700'} />
        <div className="min-w-[10rem] flex-1">
          <input value={spec.title} disabled={!canEdit} onChange={e => update(s => ({ ...s, title: e.target.value }))}
            className={`w-full bg-transparent outline-none text-sm font-semibold ${c.text}`} />
          <div className={`text-[10px] font-mono truncate ${c.muted}`}>{spec.project}{spec.pathPrefix ? ` · ${spec.pathPrefix}` : ''}{spec.services.length ? ` · ${apiList(spec)}` : ''}</div>
        </div>
        <SaveBadge state={saveState} message={saveError} isDark={isDark} />
        <StatusChip status={collectionStatus(spec)} isDark={isDark} title="tiefster Status der Services" />
        {syncNote && <span className={`text-[10px] truncate max-w-[14rem] cursor-pointer ${c.muted}`} title={`${syncNote} — ausblenden`} onClick={() => setSyncNote('')}>{syncNote}</span>}
        {canEdit && (
          <button onClick={() => void runSync()} disabled={!!syncBusy}
            title="Services, Anfrage und Typen mit der Domain abgleichen — aus dem Projekt-Ordner (Admin → Katalog → Projekt-Ordner), sonst aus dem Katalog; ohne die Collection neu anzulegen"
            className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border disabled:opacity-60 ${c.btn}`}>
            {syncBusy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} {syncBusy || 'Abgleich'}
          </button>
        )}
        {canEdit && (
          <button onClick={() => setImportOpen(true)}
            className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border ${c.btn}`}>
            <FileUp size={12} /> OpenAPI importieren
          </button>
        )}
        {copied && <span className={`text-[10px] ${c.muted2}`}>{copied}</span>}
        <button onClick={() => void (async () => {
          try {
            // the OpenAPI it keeps comes along - the Abgleich of the other place reads it
            const openApi = spec.source?.stored && spec.source.file ? await loadOpenApi(spec.source.stored, spec.source.file) : null;
            await navigator.clipboard.writeText(transferText(transferOf([{ kind: 'collection', slug: spec.slug, spec, ...(openApi ? { openApi } : {}) }], model)));
            setCopied('kopiert — in der anderen Orch Spec unter Services «Einfügen»');
          } catch (e) {
            setCopied(`Kopieren ging nicht: ${e instanceof Error ? e.message : String(e)}`);
          }
        })()} title="Kopieren — mit der OpenAPI; in einer anderen Orch Spec unter Services «Einfügen»"
          className={`p-1.5 rounded border flex-shrink-0 ${c.btn}`}><ClipboardCopy size={12} /></button>
        <button onClick={() => setExportOpen(true)} disabled={!spec.services.length && !schemaTypes.length}
          title="Scala-Code der Services und der Befehl für den Helper"
          className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border border-transparent disabled:opacity-40 ${c.btnPrimary}`}>
          <FileCode2 size={12} /> Export
        </button>
      </div>
      {saveState === 'conflict' && (
        <div className={`px-3 py-1.5 text-[11px] border-b ${isDark ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : 'border-rose-300 bg-rose-50 text-rose-700'}`}>
          Die Collection wurde inzwischen anderswo geändert — deine Änderungen sind NICHT gespeichert. Seite neu laden, um die andere Fassung zu sehen.
        </div>
      )}

      {syncBlocked && (
        <SyncBlocked unreadable={syncBlocked} reason={syncReason} busy={syncBusy} note={blockedNote} isDark={isDark}
          onCancel={() => { if (blockedNote?.ok) setSyncNote(blockedNote.text); setSyncBlocked(null); setBlockedNote(null); setSyncReason(null); }}
          onFolder={async () => {
            if (!('showDirectoryPicker' in window)) { setBlockedNote({ text: 'Ordner wählen geht nur in Chrome oder Edge — als Alternative ein ZIP wählen.', ok: false }); return; }
            const dir = await window.showDirectoryPicker({ mode: 'read' }).catch(() => null);
            if (!dir) return;
            // as the remembered folder: with the count of the files read so far
            const read = async () => { const files: Array<{ path: string; text: string }> = []; await readSources(dir, '', files, n => setSyncBusy(`Ordner ${dir.name}: ${n} Dateien gelesen …`)); return files; };
            await syncFromFiles(read, `Ordner ${dir.name}`, dir);
          }}
          onZip={f => void syncFromFiles(async () => readProjectZip(new Uint8Array(await f.arrayBuffer())), f.name)} />
      )}
      {syncPreview && <SyncPreview sync={syncPreview} isDark={isDark} onCancel={() => setSyncPreview(null)} onApply={applySync} />}
      {adoptFrom && (
        <AdoptDialog base={adoptFrom.base} model={model} isDark={isDark} intro={adoptFrom.intro} onCancel={() => setAdoptFrom(null)}
          onApply={(next, adopted) => {
            update(() => next);
            setAdoptFrom(null);
            if (selection.kind === 'type' && !next.types.some(t => t.id === selection.id)) setSelection({ kind: 'overview' });
            setSyncNote(adopted.length ? adoptedNote(adopted) : 'Aus der Hierarchie: nichts übernommen — eigene Typen');
          }} />
      )}
      {exportOpen && <CollectionExport spec={spec} model={typeModel} isDark={isDark} onClose={() => setExportOpen(false)} />}
      {importOpen && (
        <OpenApiImport spec={spec} model={model} isDark={isDark} initial={importFile} onClose={() => { setImportOpen(false); setImportFile(undefined); }}
          onApply={(next, added) => {
            update(() => next);
            setImportOpen(false);
            // what the hierarchy has already: chosen before it is taken
            if (adoptHierarchyTypes(next, model).adopted.length) setAdoptFrom({ base: next, ...(added.length ? { intro: `${added.length} Service(s) importiert.` } : {}) });
            const first = next.services.find(s => s.name === added[0]);
            if (first) setSelection({ kind: 'service', id: first.id });
          }} />
      )}

      <div className="flex flex-1 min-h-0">
        {/* services and types */}
        <div style={{ width: listW }} className="relative flex-shrink-0 flex">
          <PanelWidthHandle isDark={isDark} side="right" width={listW} min={240} max={720} onWidth={w => {
            setListW(w);
            try { localStorage.setItem(LIST_W_KEY, String(w)); } catch { /* not kept then */ }
          }} />
          <div className={`flex-1 min-w-0 border-r ${c.border} overflow-y-auto p-2 space-y-3`}>
          <button onClick={() => setSelection({ kind: 'overview' })}
            className={`w-full text-left px-2 py-1 rounded text-[11px] ${c.hover} ${selection.kind === 'overview' ? (isDark ? 'bg-white/10' : 'bg-black/10') : ''} ${c.text}`}>
            Übersicht
          </button>
          <div>
            <div className={`flex items-center text-[9px] uppercase tracking-widest px-2 py-1 ${c.muted}`}>
              <span className="flex-1">Services · {spec.services.length}</span>
              {canEdit && (
                <button title="Service von Hand anlegen" onClick={() => {
                  const svc = blankService(spec);
                  update(s => ({ ...s, services: [...s.services, svc.service], types: [...s.types, ...svc.types] }));
                  setSelection({ kind: 'service', id: svc.service.id });
                }} className={`p-0.5 rounded ${c.hover}`}><Plus size={11} /></button>
              )}
            </div>
            {!spec.services.length && (
              <p className={`px-2 text-[10px] ${c.muted}`}>Noch keine — «OpenAPI importieren» und die gewünschten Operationen ankreuzen.</p>
            )}
            {apisOf(spec).map(a => (
              <div key={`${a.api}.${a.apiVersion}`} className="mb-1">
                <div className={`px-2 pt-1 text-[9px] font-mono ${c.muted}`} title={collectionPackage(a)}>{collectionTrait(a)} · {collectionPackage(a)}</div>
            {spec.services.filter(s => sameApi(apiOf(spec, s), a)).map(s => {
              const issues = serviceIssues(spec, s);
              return (
                <Fragment key={s.id}>
                <button onClick={() => setSelection({ kind: 'service', id: s.id })}
                  className={`w-full flex items-center gap-1.5 px-2 py-1 rounded text-left ${c.hover} ${service?.id === s.id ? (isDark ? 'bg-white/10' : 'bg-black/10') : ''}`}>
                  <MethodChip method={s.method} isDark={isDark} />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-[11px] font-mono font-semibold ${c.text}`}>{s.name}</span>
                    <span className={`block truncate text-[9px] font-mono ${c.muted}`}>{s.path}</span>
                  </span>
                  {issues.length > 0 && <span title={issues.join('\n')}><AlertTriangle size={10} className={isDark ? 'text-amber-300' : 'text-amber-600'} /></span>}
                  <StatusChip status={s.status} isDark={isDark} muted={s.status === 'implemented'} />
                </button>
                {service?.id === s.id && <ServiceOutline spec={spec} service={s} active={activePart} isDark={isDark} onJump={jumpTo} />}
                </Fragment>
              );
            })}
              </div>
            ))}
          </div>
          <div>
            <div className={`flex items-center text-[9px] uppercase tracking-widest px-2 py-1 ${c.muted}`}>
              <span className="flex-1">Typen der API · {schemaTypes.length}</span>
              {/* as in the data model of a process: a class, a choice, a class from the clipboard */}
              {canEdit && (
                <>
                  <button title={'Typen aus der Hierarchie übernehmen — eine Klasse gleichen Namens oder gleicher Struktur (Werte, Felder) im schema einer Ebene darüber oder der Domain'}
                    onClick={() => {
                      if (!adoptHierarchyTypes(spec, model).adopted.length) { setSyncNote('Aus der Hierarchie: kein Typ mit gleichem Namen oder gleicher Struktur'); return; }
                      setAdoptFrom({ base: spec });
                    }} className={`p-0.5 rounded ${c.hover}`}><Layers size={11} /></button>
                  <PasteTypeButton spec={processFrame(spec)} model={typeModel} isDark={isDark} onPaste={(types, id) => {
                    update(s => ({ ...s, types }));
                    setSelection({ kind: 'type', id });
                  }} />
                  <button title="Auswahl (enum) anlegen" onClick={() => {
                    const id = uid('e');
                    update(s => ({ ...s, types: [...s.types, { id, name: 'NeueAuswahl', kind: 'enum', status: 'draft', values: [{ name: 'wert1' }] }] }));
                    setSelection({ kind: 'type', id });
                  }} className={`p-0.5 rounded ${c.hover}`}><ListOrdered size={11} /></button>
                  <button title="Klasse anlegen" onClick={() => {
                    const id = uid('t');
                    update(s => ({ ...s, types: [...s.types, { id, name: 'NeueKlasse', kind: 'case', status: 'draft', fields: [{ id: uid('f'), name: '', type: 'String' }] }] }));
                    setSelection({ kind: 'type', id });
                  }} className={`p-0.5 rounded ${c.hover}`}><Plus size={11} /></button>
                </>
              )}
            </div>
            {schemaTypes.map(t => { const idle = unused.has(t.id); return (
              <button key={t.id} onClick={() => setSelection({ kind: 'type', id: t.id })}
                title={idle ? 'Kein Service braucht diesen Typ — weder direkt noch über einen anderen Typ. Überbleibsel?' : undefined}
                className={`w-full flex items-center gap-1.5 px-2 py-0.5 rounded text-left ${c.hover} ${type?.id === t.id ? (isDark ? 'bg-white/10' : 'bg-black/10') : ''}`}>
                {t.kind === 'enum' ? <ListOrdered size={11} className={c.muted} /> : <Braces size={11} className={c.muted} />}
                {/* as in the data model of a process: gray and italic what nothing uses */}
                <span className={`flex-1 truncate text-[11px] font-mono ${idle ? `italic ${c.muted}` : c.text}`}>{t.name}</span>
                <span className={`text-[9px] ${c.muted}`}>{t.kind === 'enum' ? (t.values ?? []).length : (t.fields ?? []).length}{idle ? ' · ungenutzt' : ''}</span>
              </button>
            ); })}
            {unused.size > 0 && (
              <div className={`text-[9px] px-2 pt-1.5 ${c.muted}`} data-testid="unused-types">
                <span className="italic">grau kursiv</span> = von keinem Service verwendet ({unused.size})
              </div>
            )}
          </div>
        </div>
        </div>

        {/* the chosen service, type or the overview */}
        <div ref={pane} onScroll={spy} className="flex-1 min-w-0 overflow-y-auto">
          {service ? (
            <ServiceEditor key={service.id} spec={spec} service={service} canEdit={canEdit}
              onPatch={patch => patchService(service.id, patch)}
              onTypes={types => update(s => ({ ...s, types }))}
              onOpenType={id => setSelection({ kind: 'type', id })}
              onRemove={() => { update(s => withoutService(s, service.id)); setSelection({ kind: 'overview' }); }} />
          ) : type ? (
            <StandaloneTypeEditor key={type.id} type={type} spec={processFrame(spec, typeHome(spec, type.id))} isDark={isDark} canEdit={canEdit} model={typeModel}
              onTypes={types => update(s => ({ ...s, types }))}
              onOpenType={id => setSelection({ kind: 'type', id })} />
          ) : (
            <Overview spec={spec} canEdit={canEdit} onChange={patch => update(s => ({ ...s, ...patch }))} onUpdate={update} />
          )}
        </div>
      </div>
    </div>
    </TypeModel.Provider>
  );
}

export function SaveBadge({ state, message, isDark }: { state: string; message: string; isDark: boolean }) {
  const c = cls(isDark);
  if (state === 'saving' || state === 'dirty') return <span className={`text-[10px] flex items-center gap-1 ${c.muted}`}><Loader2 size={10} className="animate-spin" /> speichert …</span>;
  if (state === 'error') return <span title={message} className="text-[10px] text-rose-500 flex items-center gap-1"><AlertTriangle size={10} /> nicht gespeichert</span>;
  if (state === 'conflict') return <span className="text-[10px] text-rose-500 flex items-center gap-1"><AlertTriangle size={10} /> Konflikt</span>;
  return <span className={`text-[10px] flex items-center gap-1 ${c.muted}`}><Check size={10} /> gespeichert</span>;
}

/** A new service by hand — `GET /`, an empty In and Out. */
function blankService(spec: ServiceCollectionSpec): { service: CollectionService; types: TypeDef[] } {
  const id = uid('svc');
  let name = 'NeuerService', i = 2;
  while (spec.services.some(s => s.name === name)) name = `NeuerService${i++}`;
  const inType: TypeDef = { id: uid('t'), name: 'In', kind: 'case', status: 'draft', interactionId: id, fields: [] };
  const outType: TypeDef = { id: uid('t'), name: 'Out', kind: 'case', status: 'draft', interactionId: id, fields: [] };
  return {
    service: { id, name, api: spec.api, apiVersion: spec.apiVersion, status: 'draft', method: 'GET', path: '/', params: [], inTypeId: inType.id, outTypeId: outType.id },
    types: [inType, outType],
  };
}

function Overview({ spec, canEdit, onChange, onUpdate }: {
  spec: ServiceCollectionSpec; canEdit: boolean;
  onChange: (patch: Partial<ServiceCollectionSpec>) => void;
  onUpdate: (fn: (s: ServiceCollectionSpec) => ServiceCollectionSpec) => void;
}) {
  const { isDark, model, specs } = useStore();
  const { services } = useServices();
  const c = cls(isDark);
  const input = `w-full text-[11px] px-2 py-1 rounded border outline-none ${c.input}`;
  const suggested = useMemo(() => suggestPathBase(spec), [spec]);
  // company/project as for a process: those of the catalog, the processes and the services; the APIs the catalog knows of this project
  const catalog = useMemo(() => catalogProjects(model), [model]);
  const prefixes = useMemo(() => knownProjects(model, services.map(s => s.data.project), specs.map(s => s.data.project)), [model, specs, services]);
  const knownApis = useMemo(() => [...new Set((catalog.find(p => p.project === spec.project)?.apis ?? []).map(a => a.api))].sort(), [catalog, spec.project]);
  // where the OpenAPI brings no URL (Swagger 2.0 without host): what the other collections of the project have
  const fromProject = useMemo(() => projectSuggestions(spec, services.map(s => s.data).filter(isCollection)), [spec, services]);
  const setServiceBasePath = (a: { api: string; apiVersion: number }, value: string) => {
    const next = { ...(spec.serviceBasePaths ?? {}) };
    if (value.trim()) next[apiKey(a)] = value; else delete next[apiKey(a)];
    onChange({ serviceBasePaths: Object.keys(next).length ? next : undefined });
  };
  const take = (value: string, apply: () => void) => canEdit && (
    <button onClick={apply} title="aus einer anderen Collection dieses Projekts"
      className={`text-[10px] px-2 py-1 rounded border whitespace-nowrap max-w-[45%] truncate ${c.btn}`}>{value} übernehmen</button>
  );
  return (
    <div className="p-4 space-y-3 max-w-3xl">
      <div className={`text-[10px] uppercase tracking-widest ${c.muted}`}>Collection</div>
      <div className="flex flex-wrap gap-2 text-[11px] items-start">
        <div className={`flex-[3_1_16rem] rounded border px-2 py-1 ${c.border2}`}>
          <div className={`text-[9px] uppercase tracking-widest ${c.muted}`}>Projekt</div>
          <div className="pt-0.5" title="Firma und Projekt — wie bei einem Prozess wird das alte Präfix überall ersetzt (IDs, Titel, Texte); der Dateiname bleibt">
            <ProjectSelect value={spec.project} prefixes={prefixes} isDark={isDark} canEdit={canEdit}
              onChange={project => { if (project) onUpdate(s => renameProject(s, project)); }} />
          </div>
        </div>
        <div className={`flex-[2_1_14rem] rounded border px-2 py-1 ${c.border2}`}>
          <div className={`text-[9px] uppercase tracking-widest ${c.muted}`} title="Name und Version der API — eine Collection hat eine API; ein Wechsel gilt für alle ihre Services">API</div>
          <datalist id="collection-apis">{knownApis.map(a => <option key={a} value={a} />)}</datalist>
          <ApiField value={{ api: spec.api, apiVersion: spec.apiVersion }} canEdit={canEdit}
            onCommit={to => onUpdate(s => renameApi(s, s, to))} />
        </div>
        <div className="flex-[1_1_6rem]"><Info label="Status" value={STATUS_META[collectionStatus(spec)].label} isDark={isDark} /></div>
      </div>
      {/* without services: a collection of classes - shared ones of a level, from the code or new */}
      {!spec.services.some(s => s.name.trim()) && (
        <p className={`text-[10px] px-2 py-1.5 rounded border ${c.border2} ${c.muted}`}>
          <span className={`font-semibold ${c.text}`}>Nur Klassen</span> (noch keine Services): sie gehen nach{' '}
          <span className="font-mono">{collectionPackage(spec)}.schema</span>. Der Abgleich holt die Klassen dieses Packages aus dem Code;
          Collections, Orchestrierungen und Prozesse des Ordners finden sie im Katalog.
        </p>
      )}
      <label className="block space-y-0.5">
        <span className={`text-[10px] ${c.muted}`}>Service-Bezeichnung (<span className="font-mono">serviceLabel</span> — steht in der Beschreibung jedes Services)</span>
        <input className={input} disabled={!canEdit} value={spec.serviceLabel ?? ''} placeholder={spec.source?.title || spec.title}
          onChange={e => onChange({ serviceLabel: e.target.value || undefined })} />
      </label>
      <label className="block space-y-0.5">
        <span className={`text-[10px] ${c.muted}`}>Basis-URL (<span className="font-mono">serviceBasePath</span> — wo die API läuft; aus <span className="font-mono">servers</span> der OpenAPI)</span>
        <div className="flex items-center gap-2">
          <input className={`${input} font-mono`} disabled={!canEdit} value={spec.source?.basePath ?? ''} list="collection-urls"
            placeholder={spec.source?.file ? `${spec.source.file} nennt keinen Server (host / servers)` : 'https://api.example.com/v1'}
            onChange={e => onChange({ source: { ...(spec.source ?? {}), basePath: e.target.value || undefined } })} />
          <datalist id="collection-urls">{fromProject.urls.map(u => <option key={u} value={u} />)}</datalist>
          {!spec.source?.basePath && fromProject.urls[0] && take(fromProject.urls[0], () => onChange({ source: { ...(spec.source ?? {}), basePath: fromProject.urls[0] } }))}
        </div>
      </label>
      {apisOf(spec).length > 0 && (
        <div className="space-y-1">
          <span className={`text-[10px] ${c.muted}`}>
            <span className="font-mono">def serviceBasePath</span> je API — der Ausdruck im <span className="font-mono">exports.scala</span> des
            Workers; der Abgleich übernimmt ihn aus dem Projekt. Leer: aus Basis-URL und Basispfad.
          </span>
          <datalist id="collection-service-base-paths">{fromProject.serviceBasePaths.map(x => <option key={x} value={x} />)}</datalist>
          {apisOf(spec).map(a => (
            <label key={apiKey(a)} className="flex items-center gap-2">
              <span className={`flex-none whitespace-nowrap text-[10px] font-mono ${c.muted}`}>{collectionTrait(a)}</span>
              <input className={`${input} font-mono min-w-0`} disabled={!canEdit} value={spec.serviceBasePaths?.[apiKey(a)] ?? ''} list="collection-service-base-paths"
                placeholder={defaultServiceBasePath(spec)} title={`leer: ${defaultServiceBasePath(spec)}`}
                onChange={e => setServiceBasePath(a, e.target.value)} />
              {!spec.serviceBasePaths?.[apiKey(a)] && fromProject.serviceBasePaths[0] && take(fromProject.serviceBasePaths[0], () => setServiceBasePath(a, fromProject.serviceBasePaths[0]))}
            </label>
          ))}
        </div>
      )}
      <div className="space-y-0.5">
        <span className={`text-[10px] ${c.muted}`}>
          Basispfad der Firma — der Anfang jedes Pfads, den die Firma schon im <span className="font-mono">serviceBasePath</span> hat
          (<span className="font-mono">…/banks/$bankNumber</span>); seine Platzhalter sind keine Parameter der Services
        </span>
        <div className="flex items-center gap-2">
          <input className={`${input} font-mono`} disabled={!canEdit} value={spec.pathBase ?? ''} placeholder={suggested || '/banks/{bankNumber}'}
            onChange={e => onChange({ pathBase: e.target.value || undefined })} />
          {canEdit && suggested && suggested !== normalPathBase(spec.pathBase) && (
            <button onClick={() => onChange({ pathBase: suggested })} title="aus den Pfaden: was alle teilen, bis zum letzten Platzhalter, den kein In hat"
              className={`text-[10px] px-2 py-1 rounded border whitespace-nowrap ${c.btn}`}>{suggested} übernehmen</button>
          )}
        </div>
      </div>
      <label className="block space-y-0.5">
        <span className={`text-[10px] ${c.muted}`}>Beschreibung</span>
        <textarea className={`${input} resize-y`} rows={4} disabled={!canEdit} value={spec.description ?? ''}
          onChange={e => onChange({ description: e.target.value || undefined })} placeholder="Wofür diese API da ist" />
      </label>
      {spec.source?.file && (
        <p className={`text-[10px] ${c.muted}`}>Zuletzt importiert: <span className="font-mono">{spec.source.file}</span>{spec.source.title ? ` — ${spec.source.title}` : ''}{spec.source.version ? ` ${spec.source.version}` : ''}{spec.source.stored ? ' · hinterlegt' : ''}{spec.source.catalog ? ` · aus dem API-Katalog (${spec.source.catalog.api}${spec.source.catalog.version ? `, Stand ${spec.source.catalog.version}` : ''})` : ''}</p>
      )}
    </div>
  );
}

/** `Gender`, `NaturalPersonGender1 → Gender1` — what was taken from the hierarchy. */
const adoptedNote = (adopted: Adopted[]) =>
  `Aus der Hierarchie übernommen: ${adopted.map(a => `${a.renamed ? `${a.name} → ` : ''}${a.from.split('.domain.').pop()}`).join(', ')}`;

/** What the Abgleich with the catalog changes — before it applies. */
/** The own project folder is remembered but not readable — as in the process sync: choose it, or a ZIP. */
function SyncBlocked({ unreadable, reason, busy, note, isDark, onCancel, onFolder, onZip }: {
  unreadable: string[]; busy: string; note: { text: string; ok: boolean } | null; isDark: boolean;
  /** the folder was read, but has nothing to compare with - instead of «not readable» */
  reason?: string | null;
  onCancel: () => void; onFolder: () => void; onZip: (f: File) => void;
}) {
  const c = cls(isDark);
  const zip = useRef<HTMLInputElement>(null);
  return (
    <div className="fixed inset-0 z-40 bg-black/40 flex items-start justify-center pt-24" onClick={onCancel}>
      <div onClick={e => e.stopPropagation()} className={`w-[36rem] max-w-[95vw] rounded-lg border shadow-xl p-4 space-y-3 ${c.border2} ${c.panelStrong}`}>
        <div className={`flex items-center gap-2 text-xs font-semibold ${c.text}`}><RefreshCw size={13} /> Abgleich</div>
        <p className={`text-[11px] ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>
          <AlertTriangle size={11} className="inline mr-1 -mt-0.5" />
          {reason
            ? <>{reason} — einen anderen Projekt-Ordner oder ein ZIP wählen. Ein gewählter Ordner wird für das Projekt gemerkt.</>
            : <>Der Projekt-Ordner {unreadable.map(n => `«${n}»`).join(', ')} liess sich nicht lesen — der Browser merkt sich den Zugriff je
              Adresse der App. Mit dem Katalog wird nicht abgeglichen, er kann älter sein als das Projekt — Projekt-Ordner oder ZIP wählen.</>}
        </p>
        {busy && <p className={`text-[11px] flex items-center gap-1.5 ${c.muted}`}><Loader2 size={11} className="animate-spin" /> {busy}</p>}
        {!busy && note && (
          <p className={`text-[11px] flex items-start gap-1.5 ${note.ok ? (isDark ? 'text-emerald-300' : 'text-emerald-700') : (isDark ? 'text-rose-300' : 'text-rose-700')}`}>
            {note.ok ? <Check size={11} className="mt-0.5 shrink-0" /> : <AlertTriangle size={11} className="mt-0.5 shrink-0" />} {note.text}
          </p>
        )}
        <div className="flex items-center gap-2">
          <button onClick={onFolder} disabled={!!busy} className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded border disabled:opacity-40 ${c.btn}`}>
            <FolderOpen size={12} /> Projekt-Ordner wählen
          </button>
          <input ref={zip} type="file" accept=".zip" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) onZip(f); e.target.value = ''; }} />
          <button onClick={() => void chooseFile(zip.current)} disabled={!!busy} className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded border disabled:opacity-40 ${c.btn}`}>
            <Upload size={12} /> ZIP wählen
          </button>
          <button onClick={onCancel} className={`ml-auto text-[11px] px-3 py-1 rounded border ${c.btn}`}>{note?.ok ? 'Schliessen' : 'Abbrechen'}</button>
        </div>
      </div>
    </div>
  );
}

/**
 * The preview of an Abgleich — `rerun` gives it again with the types the user keeps as own
 * and what the project does not have that the user deletes.
 */
type SyncShown = CatalogSync & { source: string; note?: string; rerun: (keep: ReadonlySet<string>, drop: ReadonlySet<string>) => CatalogSync };

function SyncPreview({ sync: first, isDark, onCancel, onApply }: { sync: SyncShown; isDark: boolean; onCancel: () => void; onApply: (sync: CatalogSync) => void }) {
  const c = cls(isDark);
  // the found types of the hierarchy: all checked — an unchecked one stays the collection's own
  const [keep, setKeep] = useState<Set<string>>(new Set());
  // what the project does not have: kept unless checked — deleting a service lists its types too
  const [drop, setDrop] = useState<Set<string>>(new Set());
  const sync = useMemo(() => (keep.size || drop.size ? { ...first, ...first.rerun(keep, drop) } : first), [first, keep, drop]);
  const groups: [string, string[], string][] = [
    ['Neue Services', sync.added, isDark ? 'text-emerald-300' : 'text-emerald-700'],
    ['Aktualisiert', sync.updated, isDark ? 'text-sky-300' : 'text-sky-700'],
    ['Neue Typen der API', sync.addedTypes, isDark ? 'text-emerald-300' : 'text-emerald-700'],
    ['API-Paket aus dem Projekt', sync.renamedApis, isDark ? 'text-sky-300' : 'text-sky-700'],
    ['API nicht eindeutig — gleiche Topics im Projekt, nicht umbenannt', sync.ambiguousApis, isDark ? 'text-amber-300' : 'text-amber-700'],
    ['Typen entfernt — kein Service braucht sie mehr, die Domain hat sie jetzt anderswo', sync.removedTypes, 'text-rose-500'],
    ['Entfernt — CustomWorker, kein REST-Service', sync.removed, 'text-rose-500'],
  ];
  return (
    <div className="fixed inset-0 z-40 bg-black/40 flex items-start justify-center pt-24" onClick={onCancel}>
      <div onClick={e => e.stopPropagation()} className={`w-[36rem] max-w-[95vw] rounded-lg border shadow-xl p-4 space-y-3 ${c.border2} ${c.panelStrong}`}>
        <div className={`flex items-center gap-2 text-xs font-semibold ${c.text}`}>
          <RefreshCw size={13} /> Abgleich <span className={`font-normal font-mono text-[10px] ${c.muted}`}>aus {sync.source}</span>
        </div>
        {sync.note && <p className={`text-[10px] ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>{sync.note}</p>}
        <div className="space-y-2 max-h-[50vh] overflow-y-auto">
          {groups.filter(([, names]) => names.length).map(([label, names, tone]) => (
            <div key={label}>
              <div className={`text-[10px] uppercase tracking-widest ${tone}`}>{label} · {names.length}</div>
              <div className={`text-[11px] font-mono ${c.text}`}>{names.join(', ')}</div>
            </div>
          ))}
          {first.adopted.length > 0 && <AdoptList candidates={first.adopted} current={sync.adopted} keep={keep} onKeep={setKeep} isDark={isDark} />}
          {sync.stale.length > 0 && <StaleList stale={sync.stale} drop={drop} onDrop={setDrop} isDark={isDark} />}
        </div>
        <p className={`text-[10px] ${c.muted}`}>
          Was die Domain kennt, gilt: Methode, Pfad, Bodies, die Felder von In und Out, die Typen der API, die Beschreibungen (descr).
          Was nur die Collection hat, bleibt: Mappings, eigene Felder, Query und Header aus einer OpenAPI, Status.
        </p>
        <div className="flex justify-end gap-2">
          <button onClick={onCancel} className={`text-[11px] px-3 py-1.5 rounded border ${c.btn}`}>Abbrechen</button>
          <button onClick={() => onApply(sync)} autoFocus className={`text-[11px] px-3 py-1.5 rounded border border-transparent ${c.btnPrimary}`}>Abgleichen</button>
        </div>
      </div>
    </div>
  );
}

/** What the collection has and the project not (any more) — checked ones are deleted. */
function StaleList({ stale, drop, onDrop, isDark }: { stale: Stale[]; drop: ReadonlySet<string>; onDrop: (drop: Set<string>) => void; isDark: boolean }) {
  const c = cls(isDark);
  const toggle = (id: string) => {
    const next = new Set(drop);
    if (next.has(id)) next.delete(id); else next.add(id);
    onDrop(next);
  };
  const all = stale.every(x => drop.has(x.id));
  const count = stale.filter(x => drop.has(x.id)).length;
  return (
    <div className="space-y-1">
      <label className={`flex items-center gap-1.5 text-[10px] uppercase tracking-widest cursor-pointer ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>
        <input type="checkbox" checked={all} onChange={() => onDrop(all ? new Set() : new Set([...drop, ...stale.map(x => x.id)]))} title="alle löschen bzw. keinen" />
        Nicht im Projekt — gelöscht oder verschoben · {count ? `${count} löschen` : 'bleiben'}
      </label>
      <div className="space-y-0.5 pl-1">
        {stale.map(x => (
          <label key={x.id} className={`flex items-start gap-1.5 text-[11px] font-mono cursor-pointer ${c.text}`}
            title={drop.has(x.id) ? 'wird gelöscht' : 'bleibt in der Collection — anhaken zum Löschen'}>
            <input type="checkbox" className="mt-0.5" checked={drop.has(x.id)} onChange={() => toggle(x.id)} />
            <span className={`min-w-0 ${drop.has(x.id) ? 'line-through text-rose-500' : ''}`}>
              {x.name} <span className={`font-sans ${c.muted}`}>{x.kind === 'service' ? '— Service' : '— Typ, kein Service braucht ihn'}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

/** an API of the collection: name and version — taken over for all its services on leaving the field */
function ApiField({ value, canEdit, onCommit }: { value: { api: string; apiVersion: number }; canEdit: boolean; onCommit: (to: { api: string; apiVersion: number }) => void }) {
  const { isDark } = useStore();
  const c = cls(isDark);
  const [api, setApi] = useState(value.api);
  const [version, setVersion] = useState(value.apiVersion);
  useEffect(() => { setApi(value.api); setVersion(value.apiVersion); }, [value.api, value.apiVersion]);
  const ok = API_NAME.test(api);
  const commit = () => {
    if (!ok) { setApi(value.api); return; }
    if (api !== value.api || version !== value.apiVersion) onCommit({ api, apiVersion: version });
  };
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') e.currentTarget.blur(); };
  return (
    <div className="flex items-center gap-1 font-mono">
      <input value={api} disabled={!canEdit} list="collection-apis" title={ok ? 'API — aus dem Katalog des Projekts wählen oder eintippen' : 'API: ein Name in camelCase, z. B. client — geschachtelt mit «.», z. B. clientMaster.naturalPersons'}
        onChange={e => setApi(apiName(e.target.value))} onBlur={commit} onKeyDown={keys}
        className={`min-w-0 flex-1 bg-transparent outline-none ${ok ? c.text : 'text-rose-500'}`} />
      <span className={c.muted}>v</span>
      <input type="number" min={1} value={version} disabled={!canEdit}
        onChange={e => setVersion(Math.max(1, Number(e.target.value) || 1))} onBlur={commit} onKeyDown={keys}
        className={`w-10 bg-transparent outline-none ${c.text}`} />
    </div>
  );
}

function Info({ label, value, isDark }: { label: string; value: string; isDark: boolean }) {
  const c = cls(isDark);
  return (
    <div className={`rounded border px-2 py-1 ${c.border2}`}>
      <div className={`text-[9px] uppercase tracking-widest ${c.muted}`}>{label}</div>
      <div className={`font-mono ${c.text}`}>{value}</div>
    </div>
  );
}

// ── one service ─────────────────────────────────────────────────────────────

const PARAM_IN: Record<ParamIn, string> = { path: 'Pfad', query: 'Query', header: 'Header' };

function ServiceEditor({ spec, service: s, canEdit, onPatch, onTypes, onOpenType, onRemove }: {
  spec: ServiceCollectionSpec;
  service: CollectionService;
  canEdit: boolean;
  onPatch: (patch: Partial<CollectionService>) => void;
  onTypes: (types: TypeDef[]) => void;
  onOpenType: (id: string) => void;
  onRemove: () => void;
}) {
  const { isDark } = useStore();
  const model = useTypeModel();
  const confirm = useConfirm();
  const c = cls(isDark);
  const frame = useMemo(() => processFrame(spec, collectionPackage(apiOf(spec, s))), [spec, s]);
  const { in: inType, out: outType } = membersOf(spec, s);
  const issues = serviceIssues(spec, s);
  const input = `text-[11px] px-2 py-1 rounded border outline-none ${c.input}`;

  // what the mappings of the request read: the fields of the In
  // of an ADT also the fields of its cases — as for the In of a process
  const inVars = useMemo(() => (s.noIn ? [] : fieldVariables(fieldsOnce(inType), 'In', spec.types, model)), [s.noIn, inType, spec.types, model]);
  // what the Out mappings read: the body of the response, its headers, the In
  const outVars = useMemo((): VarNode[] => {
    const vars: VarNode[] = [];
    if (s.serviceOut) {
      vars.push(...fieldVariables([{ id: 'body', name: 'body', type: s.serviceOut.type, collection: s.serviceOut.collection, optional: s.serviceOut.optional, description: 'Body der Antwort (ServiceOut)' }], 'Antwort', spec.types, model));
    }
    vars.push({
      name: 'headers', type: 'context', label: 'Headers', source: 'Antwort', description: 'Header der Antwort — Gross/Klein egal',
      children: (s.responseHeaders ?? []).map(h => ({ name: headerVar(h), type: 'string' as const, label: 'String', source: 'Header', optional: true, description: h })),
    });
    return [...vars, ...inVars];
  }, [s.serviceOut, s.responseHeaders, spec.types, model, inVars]);

  // `type ServiceIn = In` / `type ServiceOut = Out`: the body is the In or Out as it is — no mapping per field
  const inIsBody = !!s.serviceIn && !s.serviceIn.collection && s.serviceIn.type === s.inTypeId;
  const outIsBody = !!s.serviceOut && !s.serviceOut.collection && s.serviceOut.type === s.outTypeId && !s.noOut;
  const bodyType = s.serviceIn && !s.serviceIn.collection && !inIsBody ? spec.types.find(t => t.id === s.serviceIn!.type && t.kind === 'case') : undefined;

  const fromBase = basePathParams(spec, s);
  /** the parameters of one kind — with their place in `params`, and a button for another one */
  const params = (where: ParamIn, none?: string) => {
    const rows = s.params.map((p, i) => [p, i] as const).filter(([p]) => p.in === where);
    const remove = (i: number) => onPatch({ params: s.params.filter((_, k) => k !== i) });
    return (
      <div className="space-y-1">
        {rows.map(([p, i]) => where === 'path' && fromBase.has(p.name) ? (
          <div key={i} className="flex items-center gap-1.5 opacity-60">
            <span className={`w-14 text-[9px] uppercase tracking-wider ${c.muted}`}>{PARAM_IN[p.in]}</span>
            <span className={`w-40 px-2 font-mono text-[11px] ${c.text}`}>{p.name}</span>
            <span className={`flex-1 text-[10px] ${c.muted}`}>aus dem <span className="font-mono">serviceBasePath</span> (Basispfad der Collection)</span>
            {canEdit && <button onClick={() => remove(i)} title="Parameter entfernen" className={`p-1 rounded ${c.muted} hover:text-rose-500`}><X size={11} /></button>}
          </div>
        ) : (
          <ParamRow key={i} param={p} spec={spec} vars={inVars} canEdit={canEdit} isDark={isDark}
            onChange={patch => setParam(i, patch)} onRemove={() => remove(i)} />
        ))}
        {!rows.length && none && <p className={`text-[10px] font-mono ${c.muted}`}>{none}</p>}
        {canEdit && (
          <button onClick={() => onPatch({ params: [...s.params, { name: '', in: where, type: 'String', expression: '', ...(where === 'path' ? { required: true } : {}) }] })}
            className={`flex items-center gap-1 text-[10px] px-2 py-1 rounded border ${c.btn}`}><Plus size={10} /> {PARAM_IN[where]}</button>
        )}
      </div>
    );
  };
  const setParam = (i: number, patch: Partial<RequestParam>) => onPatch({ params: s.params.map((p, k) => (k === i ? { ...p, ...patch } : p)) });

  return (
    <div className="p-4 space-y-4 max-w-5xl">
      {/* head */}
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className={`text-[10px] uppercase tracking-widest ${c.muted}`}>Service Task</div>
          <input value={s.name} disabled={!canEdit} onChange={e => onPatch({ name: e.target.value.trim() })}
            className={`w-full bg-transparent outline-none text-sm font-semibold font-mono ${c.text}`} />
          <div className={`text-[10px] font-mono ${c.muted}`} title="Topic des Workers — auch die Kennung im Service-Katalog">{serviceTopic(apiOf(spec, s), s)}</div>
        </div>
        {/* the API of the collection - changed in its overview, for all its services */}
        <span className={`flex items-center gap-1 text-[10px] ${c.muted}`} title={`API der Collection (Paket ${collectionPackage(apiOf(spec, s))}) — in der Übersicht ändern`}>
          API <span className={`font-mono ${c.text}`}>{apiOf(spec, s).api}</span> v<span className={`font-mono ${c.text}`}>{apiOf(spec, s).apiVersion}</span>
        </span>
        <select value={s.status} disabled={!canEdit} onChange={e => onPatch({ status: e.target.value as Status })} className={input}>
          {STATUSES.map(x => <option key={x} value={x}>{STATUS_META[x].label}</option>)}
        </select>
        {canEdit && (
          <button title="Service entfernen" onClick={async () => { if (await confirm({ title: `Service «${s.name}» entfernen?` })) onRemove(); }}
            className={`p-1.5 rounded border ${c.btn}`}><Trash2 size={12} /></button>
        )}
      </div>
      {issues.length > 0 && (
        <div className={`text-[10px] px-2 py-1.5 rounded border ${isDark ? 'border-amber-500/30 bg-amber-500/10 text-amber-300' : 'border-amber-300 bg-amber-50 text-amber-800'}`}>
          {issues.map((i, k) => <div key={k}>{i}</div>)}
        </div>
      )}
      <textarea value={s.description ?? ''} disabled={!canEdit} rows={2} placeholder="Was der Service tut (descr)"
        onChange={e => onPatch({ description: e.target.value || undefined })}
        className={`w-full resize-y ${input}`} />

      {/* the ServiceWorkerDsl in the order the worker runs: In → request → ServiceIn … ServiceOut → Out */}
      <Section id="in" title="In" hint="was der Prozess dem Service gibt — die Variablen dazu ergänzen" isDark={isDark}>
        <NothingChoice nothing={!!s.noIn} cls={inType?.kind === 'enum' ? 'enum In' : 'case class In'} none="type In = NoInput" noneHint="der Service braucht nichts vom Prozess"
          canEdit={canEdit} isDark={isDark} onChange={noIn => onPatch({ noIn: noIn || undefined })} />
        {s.noIn ? null : inType
          ? <StandaloneTypeEditor type={inType} spec={frame} isDark={isDark} canEdit={canEdit} model={model} fixed adtSwitch onTypes={onTypes} onOpenType={onOpenType} />
          : <p className={`text-[11px] ${c.muted}`}>kein In</p>}
      </Section>

      <Section id="apiUri" title="apiUri(in)" hint="method und Pfad — die Pfad-Parameter aus dem In" isDark={isDark}>
        <div className="flex items-center gap-2">
          <select value={s.method} disabled={!canEdit} onChange={e => onPatch({ method: e.target.value as HttpMethod })} className={`${input} font-mono`}>
            {HTTP_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <input value={s.path} disabled={!canEdit} onChange={e => onPatch({ path: e.target.value })} className={`flex-1 font-mono ${input}`} placeholder="/clients/{clientKey}" />
        </div>
        {inPathBase(spec, s.path) && (
          <p className={`text-[10px] ${c.muted}`} title="Übersicht der Collection → Basispfad">
            <span className="font-mono">{normalPathBase(spec.pathBase)}</span> setzt die Firma im <span className="font-mono">serviceBasePath</span> —
            der Worker hängt nur <span className={`font-mono ${c.text}`}>{workerPath(spec, s.path) || '/'}</span> an.
          </p>
        )}
        {params('path')}
      </Section>

      <Section id="query" title="querySegments(in)" hint="Query-Parameter aus dem In" isDark={isDark}>
        {params('query', 'keine — Seq.empty')}
      </Section>

      <Section id="headers" title="inputHeaders(in)" hint="Header der Anfrage aus dem In" isDark={isDark}>
        {params('header', 'keine — Map.empty')}
      </Section>

      <Section id="inputMapper" title="inputMapper(in): ServiceIn" hint="der Body der Anfrage aus dem In" isDark={isDark}>
        <BodyPicker label="type ServiceIn" none="kein Body — NoInput" value={s.serviceIn} spec={spec} canEdit={canEdit} isDark={isDark}
          self={s.inTypeId && !s.noIn ? { id: s.inTypeId, label: 'In — das In, wie es ist' } : undefined}
          onChange={serviceIn => onPatch({ serviceIn })} onOpenType={onOpenType}
          onPasteType={(types, id) => { onTypes(types); onPatch({ serviceIn: { type: id } }); }} />
        {inIsBody && <p className={`text-[10px] ${c.muted}`}>Der Body ist das In, wie es ist — <span className="font-mono">inputMapper = Some(in)</span>.</p>}
        {bodyType && (
          <div className="space-y-1 pl-3">
            <div className={`text-[10px] ${c.muted}`}>Felder des ServiceIn — Wert aus dem In (FEEL); leer heisst: das gleichnamige Feld des In</div>
            {(bodyType.fields ?? []).filter(f => f.name).map(f => {
              const m = (s.bodyMappings ?? []).find(x => x.name === f.name);
              return (
                <MappingRow key={f.id} target={f} types={spec.types} value={m?.expression ?? ''} placeholder={`= ${f.name}`}
                  vars={inVars} canEdit={canEdit} isDark={isDark}
                  onChange={expression => onPatch({ bodyMappings: upsert(s.bodyMappings, f.name, expression) })} />
              );
            })}
          </div>
        )}
      </Section>

      <Section id="serviceOut" title="ServiceResponse[ServiceOut]" hint="die Antwort der API — der Body (ServiceOut), Status und Header" isDark={isDark}>
        <BodyPicker label="type ServiceOut" none="kein Body — NoOutput" value={s.serviceOut} spec={spec} canEdit={canEdit} isDark={isDark} allowOptional
          self={s.outTypeId && !s.noOut ? { id: s.outTypeId, label: 'Out — die Antwort ist das Out' } : undefined}
          onChange={serviceOut => onPatch({ serviceOut })} onOpenType={onOpenType}
          onPasteType={(types, id) => { onTypes(types); onPatch({ serviceOut: { ...(s.serviceOut?.optional ? { optional: true } : {}), type: id } }); }} />
        <div className="flex items-center gap-2 text-[11px]">
          <span className={c.muted}>Status</span>
          <input type="number" value={s.responseStatus ?? 200} disabled={!canEdit} onChange={e => onPatch({ responseStatus: Number(e.target.value) || undefined })}
            className={`w-20 font-mono ${input}`} />
          <span className={c.muted}>Header</span>
          <input value={(s.responseHeaders ?? []).join(', ')} disabled={!canEdit} placeholder="etag, location"
            title="wie die API sie nennt — in FEEL camelCase: X-Core-Transaction-Id → headers.xCoreTransactionId"
            onChange={e => onPatch({ responseHeaders: e.target.value.split(',').map(h => h.trim()).filter(Boolean) })}
            className={`flex-1 font-mono ${input}`} />
        </div>
      </Section>

      <Section id="outputMapper" title="outputMapper(serviceOut, in): Out" hint="je Feld des Out, woher es kommt — FEEL auf body, headers und das In" isDark={isDark}>
        {outIsBody
          ? <p className={`text-[10px] ${c.muted}`}>Die Antwort ist das Out, wie es ist — <span className="font-mono">Right(out.outputBody)</span>.</p>
          : s.noOut
          ? <p className={`text-[10px] ${c.muted}`}>Das Out ist <span className="font-mono">NoOutput</span> — {s.serviceOut ? <>der Worker gibt <span className="font-mono">NoOutput()</span> zurück, was die API auch antwortet.</> : 'kein outputMapper.'}</p>
          : outType?.kind === 'enum'
          ? <OutCasesEditor type={outType} cases={s.outCases} types={spec.types} vars={outVars} canEdit={canEdit} isDark={isDark}
              shared={s.outMappings} onShared={(name, expression) => onPatch({ outMappings: upsert(s.outMappings, name, expression) })}
              placeholderOf={() => '= body.…'} onChange={outCases => onPatch({ outCases: outCases.length ? outCases : undefined })}
              noMatch={<>trifft keiner zu, scheitert der Worker mit <span className="font-mono">ServiceMappingError</span></>} />
          : outType && (outType.fields ?? []).some(f => f.name)
          ? (outType.fields ?? []).filter(f => f.name).map(f => {
              const m = (s.outMappings ?? []).find(x => x.name === f.name);
              return (
                <MappingRow key={f.id} target={f} types={spec.types} value={m?.expression ?? ''} placeholder="= body.…"
                  vars={outVars} canEdit={canEdit} isDark={isDark} required
                  onChange={expression => onPatch({ outMappings: upsert(s.outMappings, f.name, expression) })} />
              );
            })
          : <p className={`text-[10px] ${c.muted}`}>Das Out hat keine Felder — <span className="font-mono">NoOutput</span>, kein outputMapper.</p>}
      </Section>

      <Section id="out" title="Out" hint="was der Prozess vom Service bekommt" isDark={isDark}>
        <NothingChoice nothing={!!s.noOut} cls={outType?.kind === 'enum' ? 'enum Out' : 'case class Out'} none="type Out = NoOutput" noneHint="der Prozess bekommt nichts zurück"
          canEdit={canEdit} isDark={isDark} onChange={noOut => onPatch({ noOut: noOut || undefined })} />
        {s.noOut ? null : outType
          ? <StandaloneTypeEditor type={outType} spec={frame} isDark={isDark} canEdit={canEdit} model={model} fixed adtSwitch onTypes={onTypes} onOpenType={onOpenType} />
          : <p className={`text-[11px] ${c.muted}`}>kein Out</p>}
      </Section>
    </div>
  );
}

// ── the parts of a service — as the ServiceWorkerDsl runs ─────────────────────

const SERVICE_PARTS = ['in', 'apiUri', 'query', 'headers', 'inputMapper', 'serviceOut', 'outputMapper', 'out'] as const;
type ServicePart = (typeof SERVICE_PARTS)[number];
const PART_LABEL: Record<ServicePart, string> = {
  in: 'In', apiUri: 'apiUri', query: 'querySegments', headers: 'inputHeaders',
  inputMapper: 'inputMapper → ServiceIn', serviceOut: 'ServiceResponse', outputMapper: 'outputMapper → Out', out: 'Out',
};
const partAnchor = (part: ServicePart) => `service-part-${part}`;

/** Name of a body or field type: an own type, a type of the domain or a scalar. */
function typeLabel(spec: ServiceCollectionSpec, type: string, model: ReturnType<typeof useStore>['model']): string {
  const dom = parseDomainRef(type);
  if (dom) return model?.domainTypes?.find(t => t.id === dom)?.name ?? dom.split('.').pop() ?? dom;
  return spec.types.find(t => t.id === type)?.name ?? type;
}

/** The parts of the selected service in the sidebar — what each holds, a click jumps there. */
function ServiceOutline({ spec, service: s, active, isDark, onJump }: {
  spec: ServiceCollectionSpec; service: CollectionService; active: ServicePart | null; isDark: boolean; onJump: (part: ServicePart) => void;
}) {
  const model = useTypeModel();
  const c = cls(isDark);
  const { in: inType, out: outType } = membersOf(spec, s);
  const fromBase = basePathParams(spec, s);
  const count = (where: 'path' | 'query' | 'header') => s.params.filter(p => p.in === where && !(where === 'path' && fromBase.has(p.name))).length;
  const body = (b: BodyRef | undefined, none: string) => (b ? `${b.collection ? 'Seq[' : ''}${b.type === s.inTypeId ? 'In' : b.type === s.outTypeId ? 'Out' : typeLabel(spec, b.type, model)}${b.collection ? ']' : ''}${b.optional ? '?' : ''}` : none);
  const outFields = (outType?.fields ?? []).filter(f => f.name);
  const mapped = outFields.filter(f => (s.outMappings ?? []).some(m => m.name === f.name && m.expression.trim())).length;
  const outAsBody = !!s.serviceOut && !s.serviceOut.collection && s.serviceOut.type === s.outTypeId && !s.noOut;
  const n = (k: number, one: string, many: string) => (k ? `${k} ${k === 1 ? one : many}` : '—');
  const detail: Record<ServicePart, string> = {
    in: s.noIn ? 'NoInput' : n(fieldsOnce(inType).length, 'Feld', 'Felder'),
    apiUri: `${s.method} · ${n(count('path'), 'Parameter', 'Parameter')}`,
    query: n(count('query'), 'Parameter', 'Parameter'),
    headers: n(count('header'), 'Header', 'Header'),
    inputMapper: body(s.serviceIn, 'NoInput'),
    serviceOut: body(s.serviceOut, 'NoOutput'),
    outputMapper: outAsBody ? 'body' : !s.noOut && outFields.length ? `${mapped}/${outFields.length}` : '—',
    out: s.noOut ? 'NoOutput' : n(outFields.length, 'Feld', 'Felder'),
  };
  const open = s.noOut || outAsBody ? 0 : outFields.length - mapped;
  return (
    <div className={`ml-5 mt-0.5 mb-1 pl-2 border-l ${c.border2}`}>
      {SERVICE_PARTS.map(part => (
        <button key={part} onClick={() => onJump(part)}
          className={`w-full flex items-center gap-2 px-1.5 py-0.5 rounded text-left ${c.hover} ${active === part ? (isDark ? 'bg-white/10' : 'bg-black/5') : ''}`}>
          <span className={`flex-1 truncate text-[10px] font-mono ${active === part ? c.text : c.muted2}`}>{PART_LABEL[part]}</span>
          <span className={`truncate max-w-[9rem] text-[9px] font-mono ${part === 'outputMapper' && open > 0 ? (isDark ? 'text-amber-300' : 'text-amber-700') : c.muted}`}
            title={part === 'outputMapper' && open > 0 ? `${open} Feld(er) des Out ohne Mapping` : detail[part]}>{detail[part]}</span>
        </button>
      ))}
    </div>
  );
}

/** set the expression of a mapping — empty removes it */
function upsert(list: Mapping[] | undefined, name: string, expression: string): Mapping[] | undefined {
  const rest = (list ?? []).filter(m => m.name !== name);
  const next = expression.trim() ? [...rest, { name, expression }] : rest;
  return next.length ? next : undefined;
}

/**
 * The output mapping of an `Out` with cases (enum): the fields all cases share once, then per
 * case when it is that case (FEEL) and the fields of its own. The worker takes the first case
 * whose condition holds; the last one without a condition is the otherwise.
 */
export function OutCasesEditor({ type, cases, shared, types, vars, canEdit, isDark, placeholderOf, requiredOf, noMatch, onChange, onShared }: {
  type: TypeDef; cases: OutCase[] | undefined; types: TypeDef[]; vars: VarNode[]; canEdit: boolean; isDark: boolean;
  /** the mappings of the fields all cases share - the `outMappings` of the service */
  shared: Mapping[] | undefined;
  onShared: (field: string, expression: string) => void;
  /** the placeholder of a field without a mapping */
  placeholderOf: (f: Field) => string;
  /** does the field need a mapping — default: yes */
  requiredOf?: (f: Field) => boolean;
  /** what happens if no condition holds */
  noMatch: React.ReactNode;
  onChange: (cases: OutCase[]) => void;
}) {
  const c = cls(isDark);
  const all = ownCaseFields(type);
  const common = sharedOutFields(type);
  if (!all.length) return <p className={`text-[10px] ${c.muted}`}>Das Out hat noch keine Fälle — unten im Out anlegen.</p>;
  const warn = isDark ? 'text-amber-300' : 'text-amber-700';
  // a case or field the Out no longer has goes with the next change
  const save = (next: OutCase[]) => onChange(prunedOutCases(next, type));
  return (
    <div className="space-y-3">
      <p className={`text-[10px] ${c.muted}`}>Der erste Fall, dessen Bedingung zutrifft, ist das Out — der letzte Fall darf ohne Bedingung sein (sonst); {noMatch}.</p>
      {common.length > 0 && (
        <div className={`space-y-1 pl-3 border-l-2 ${isDark ? 'border-slate-600' : 'border-slate-300'}`}>
          <div className={`text-[11px] font-mono font-semibold ${c.text}`}>Gemeinsame Felder <span className={`font-normal ${c.muted}`}>· in jedem Fall gleich</span></div>
          {common.map(f => (
            <MappingRow key={f.id} target={f} types={types} value={(shared ?? []).find(m => m.name === f.name)?.expression ?? ''} placeholder={placeholderOf(f)}
              vars={vars} canEdit={canEdit} isDark={isDark} required={requiredOf?.(f) ?? true}
              onChange={expression => onShared(f.name, expression)} />
          ))}
        </div>
      )}
      {all.map((cf, i) => {
        const oc = outCaseOf(cases, cf.name);
        const last = i === all.length - 1;
        return (
          <div key={`${i}-${cf.name}`} className={`space-y-1 pl-3 border-l-2 ${isDark ? 'border-sky-700' : 'border-sky-300'}`}>
            <div className="flex items-start gap-2">
              <span className={`w-40 mt-1 text-[11px] font-mono truncate font-semibold ${c.text}`} title={`Fall ${cf.name}`}>Fall {cf.name}</span>
              <div className="flex-1 min-w-0">
                <FeelInput value={oc.condition ?? ''} variables={vars} isDark={isDark} disabled={!canEdit} size="md"
                  placeholder={last ? 'sonst — ohne Bedingung' : 'wann dieser Fall? z. B. = body.client != null'}
                  onChange={condition => save(withOutCase(cases, cf.name, x => ({ ...x, condition: condition.trim() ? condition : undefined })))} />
                {!last && !oc.condition?.trim() && <div className={`text-[10px] ${warn}`}>Keine Bedingung — nur der letzte Fall darf ohne sein.</div>}
              </div>
            </div>
            {cf.fields.map(f => (
              <MappingRow key={f.id} target={f} types={types} value={outCaseMapping(oc, f.name)} placeholder={placeholderOf(f)}
                vars={vars} canEdit={canEdit} isDark={isDark} required={requiredOf?.(f) ?? true}
                onChange={expression => save(withOutCase(cases, cf.name, x => ({ ...x, mappings: upsert(x.mappings, f.name, expression) })))} />
            ))}
            {!cf.fields.length && <div className={`text-[10px] ${c.muted}`}>{common.length ? 'keine eigenen Felder' : 'keine Felder'}</div>}
          </div>
        );
      })}
    </div>
  );
}

/** `case class In` or `type In = NoInput` — the same for Out. */
export function NothingChoice({ nothing, cls: klass, none, noneHint, canEdit, isDark, onChange }: {
  nothing: boolean; cls: string; none: string; noneHint: string; canEdit: boolean; isDark: boolean; onChange: (nothing: boolean) => void;
}) {
  const c = cls(isDark);
  const option = (value: boolean, label: string) => (
    <label className={`flex items-center gap-1.5 text-[11px] font-mono ${canEdit ? 'cursor-pointer' : ''} ${nothing === value ? c.text : c.muted}`}>
      <input type="radio" checked={nothing === value} disabled={!canEdit} onChange={() => onChange(value)} /> {label}
    </label>
  );
  return (
    <div className="flex items-center gap-4">
      {option(false, klass)}
      {option(true, none)}
      {nothing && <span className={`text-[10px] ${c.muted}`}>— {noneHint}</span>}
    </div>
  );
}

function Section({ id, title, hint, isDark, children }: { id: ServicePart; title: string; hint: string; isDark: boolean; children: React.ReactNode }) {
  const c = cls(isDark);
  return (
    <div id={partAnchor(id)} data-part={id} className={`rounded border scroll-mt-3 ${c.border2}`}>
      <div className={`px-3 py-1.5 border-b ${c.border} flex items-baseline gap-2`}>
        <span className={`text-[11px] font-mono font-semibold whitespace-nowrap ${c.text}`}>{title}</span>
        <span className={`text-[10px] ${c.muted}`}>{hint}</span>
      </div>
      <div className="p-3 space-y-2">{children}</div>
    </div>
  );
}

/** the choices for a type: the scalars and the own types of the API */
function TypeSelect({ value, spec, disabled, className, onChange, self }: {
  value: string; spec: ServiceCollectionSpec; disabled?: boolean; className: string; onChange: (v: string) => void;
  /** the In / Out of the service itself — `type ServiceIn = In` */
  self?: Array<{ id: string; label: string }>;
}) {
  const model = useTypeModel();
  const own = spec.types.filter(t => !t.interactionId).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "", "de"));
  const known = (SCALA_TYPES as readonly string[]).includes(value) || own.some(t => t.id === value) || !!self?.some(x => x.id === value);
  // a type of the domain (`dom:<id>`, from the catalog): its name — the project has it already
  const dom = parseDomainRef(value);
  const label = dom ? `${model?.domainTypes?.find(t => t.id === dom)?.name ?? dom.split('.').pop()} (Domain)` : value;
  return (
    <select value={value} disabled={disabled} onChange={e => onChange(e.target.value)} className={className} title={dom ?? undefined}>
      {!known && <option value={value}>{label}</option>}
      {self?.length ? <optgroup label="der Service selbst">{self.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</optgroup> : null}
      <optgroup label="einfach">{SCALA_TYPES.map(t => <option key={t} value={t}>{t}</option>)}</optgroup>
      {own.length > 0 && <optgroup label="Typen der API">{own.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
    </select>
  );
}

function BodyPicker({ label, none, value, spec, canEdit, isDark, allowOptional, self, onChange, onOpenType, onPasteType }: {
  label: string; none: string; value: BodyRef | undefined; spec: ServiceCollectionSpec; canEdit: boolean; isDark: boolean;
  allowOptional?: boolean;
  /** the In or Out of the service — the body as it is */
  self?: { id: string; label: string };
  onChange: (v: BodyRef | undefined) => void; onOpenType: (id: string) => void;
  /** a copied class becomes a type of the collection — and the body */
  onPasteType?: (types: TypeDef[], id: string) => void;
}) {
  const model = useTypeModel();
  const c = cls(isDark);
  const input = `text-[11px] px-2 py-1 rounded border outline-none ${c.input}`;
  const own = value && value.type !== self?.id ? spec.types.find(t => t.id === value.type) : undefined;
  return (
    <div className="flex items-center gap-2 text-[11px] flex-wrap">
      <span className={`w-28 ${c.muted}`}>{label}</span>
      <select value={value ? 'yes' : 'no'} disabled={!canEdit} className={input}
        onChange={e => onChange(e.target.value === 'yes' ? { type: spec.types.find(t => !t.interactionId)?.id ?? 'String' } : undefined)}>
        <option value="no">{none}</option>
        <option value="yes">mit Body</option>
      </select>
      {value && (
        <>
          <TypeSelect value={value.type} spec={spec} disabled={!canEdit} className={`font-mono ${input}`} onChange={type => onChange({ ...value, type })}
            self={self ? [self] : undefined} />
          <label className={`flex items-center gap-1 ${c.muted2}`}>
            <input type="checkbox" checked={!!value.collection} disabled={!canEdit} onChange={e => onChange({ ...value, collection: e.target.checked || undefined })} /> Liste
          </label>
          {allowOptional && (
            <label className={`flex items-center gap-1 ${c.muted2}`} title="Die API antwortet auch ohne Body (z. B. ein POST mit 201 und nur Location)">
              <input type="checkbox" checked={!!value.optional} disabled={!canEdit} onChange={e => onChange({ ...value, optional: e.target.checked || undefined })} /> optional
            </label>
          )}
          {own && <button onClick={() => onOpenType(own.id)} className={`text-[10px] hover:underline ${isDark ? 'text-sky-300' : 'text-sky-700'}`}>{own.name} öffnen →</button>}
        </>
      )}
      {canEdit && onPasteType && <PasteTypeButton spec={processFrame(spec)} model={model} isDark={isDark} label="als Body einfügen" onPaste={onPasteType} />}
    </div>
  );
}

function ParamRow({ param: p, spec, vars, canEdit, isDark, onChange, onRemove }: {
  param: RequestParam; spec: ServiceCollectionSpec; vars: VarNode[]; canEdit: boolean; isDark: boolean;
  onChange: (patch: Partial<RequestParam>) => void; onRemove: () => void;
}) {
  const model = useTypeModel();
  const c = cls(isDark);
  const input = `text-[11px] px-2 py-1 rounded border outline-none ${c.input}`;
  const target: Field = { id: 'p', name: p.name, type: p.type, collection: p.collection, optional: !p.required };
  const check = isFeel(p.expression) ? checkFeel(p.expression, vars, expectedFor(target, spec.types, model)) : null;
  const err = check?.issues.find(i => i.level === 'error') ?? check?.issues[0];
  return (
    <div className={`flex items-start gap-1.5 ${p.disabled ? 'opacity-50' : ''}`}>
      <span className={`w-14 mt-1 text-[9px] uppercase tracking-wider ${c.muted}`}>{PARAM_IN[p.in]}</span>
      <input value={p.name} disabled={!canEdit} onChange={e => onChange({ name: e.target.value.trim() })} title={p.description}
        className={`w-40 font-mono ${input}`} placeholder="name" />
      <TypeSelect value={p.type} spec={spec} disabled={!canEdit} className={`w-32 font-mono ${input}`} onChange={type => onChange({ type })} />
      <label className={`mt-1 flex items-center gap-1 text-[10px] ${c.muted2}`} title="Pflicht — sonst Option im In">
        <input type="checkbox" checked={!!p.required} disabled={!canEdit || p.in === 'path'} onChange={e => onChange({ required: e.target.checked || undefined })} /> Pflicht
      </label>
      <div className="flex-1 min-w-0">
        <FeelInput value={p.expression} onChange={expression => onChange({ expression })} variables={vars} isDark={isDark} disabled={!canEdit || p.disabled}
          placeholder="= feldImIn" size="md" />
        {err && <div className={`text-[10px] ${err.level === 'error' ? 'text-rose-500' : (isDark ? 'text-amber-300' : 'text-amber-700')}`}>{err.text}</div>}
      </div>
      {!p.required && canEdit && (
        <button onClick={() => onChange({ disabled: p.disabled ? undefined : true })} title={p.disabled ? 'wieder senden' : 'nicht senden'}
          className={`mt-0.5 text-[10px] px-1.5 py-1 rounded border ${c.btn}`}>{p.disabled ? 'aus' : 'an'}</button>
      )}
      {canEdit && <button onClick={onRemove} title="Parameter entfernen" className={`mt-0.5 p-1 rounded ${c.muted} hover:text-rose-500`}><X size={11} /></button>}
    </div>
  );
}

export function MappingRow({ target, types, value, placeholder, vars, canEdit, isDark, required, missingText, onChange }: {
  target: Field; types: TypeDef[]; value: string; placeholder: string; vars: VarNode[]; canEdit: boolean; isDark: boolean;
  /** the field needs a value (an Out field) — empty is a finding */
  required?: boolean;
  /** what an empty required field means here — default: for an Out */
  missingText?: string;
  onChange: (v: string) => void;
}) {
  const model = useTypeModel();
  const c = cls(isDark);
  const check = value.trim() && isFeel(value) ? checkFeel(value, vars, expectedFor(target, types, model)) : null;
  const first = check?.issues.find(i => i.level === 'error') ?? check?.issues[0];
  // in the outputMapper a step guards an optional value: no finding, what the worker does
  const guarded = required && first?.code === 'optional';
  const err = guarded ? undefined : first;
  const missing = required && !value.trim() && !target.optional;
  return (
    <div className="flex items-start gap-2">
      <span className={`w-40 mt-1 text-[11px] font-mono truncate ${c.text}`} title={target.description}>{target.name}</span>
      <div className="flex-1 min-w-0">
        <FeelInput value={value} onChange={onChange} variables={vars} isDark={isDark} disabled={!canEdit} placeholder={placeholder} size="md" />
        {err && <div className={`text-[10px] ${err.level === 'error' ? 'text-rose-500' : (isDark ? 'text-amber-300' : 'text-amber-700')}`}>{err.text}</div>}
        {guarded && <div className={`text-[10px] ${c.muted}`}>Fehlt «{first?.path}» in der Antwort, scheitert der Worker mit <span className="font-mono">ServiceMappingError</span>.</div>}
        {missing && <div className={`text-[10px] ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>{missingText ?? 'Pflichtfeld ohne Wert — der Worker kann das Out nicht bauen.'}</div>}
      </div>
    </div>
  );
}
