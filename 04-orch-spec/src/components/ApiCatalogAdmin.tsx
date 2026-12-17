// Admin → API-Katalog: the sources of OpenAPIs, loading them again, and what that changes.
//
// Two ways in, as in apiCatalog/catalog.ts: the catalogue of Finnova as one bundle - a script that
// runs where the login is saves it -, and single OpenAPI files of any other system. Both show what
// they change before anything is written. A source belongs to a service project: new collections
// from it go there, and the OpenAPIs that project keeps (`openApi-….json`) load with one click.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, ClipboardCopy, ExternalLink, FileJson, FolderOpen, Library, Link2, Loader2, Plus, RefreshCw, Trash2, Upload } from 'lucide-react';
import { apiOfFile, isBundle, readBundle, type BundleApi } from '../apiCatalog/bundle';
import { affected, apiOf, linked, planBundle, planImport, sourceId, type AffectedCollection, type ApiChange, type CatalogSource, type ImportPlan, type LinkedApi } from '../apiCatalog/catalog';
import { asBookmark, FINNOVA_URL, finnovaScript } from '../apiCatalog/finnovaScript';
import type { ApiCatalog } from '../apiCatalog/useApiCatalog';
import { chooseFile } from '../filePick';
import { useServices } from '../services/store';
import { knownProjects } from '../services/catalogCollections';
import { PROJECT_NAME, PROJECT_NAME_RULE } from '../services/collection';
import { projectOpenApis, type ProjectOpenApi } from '../services/projectOpenApis';
import { isServiceProcess } from '../services/serviceProcess';
import { ownFolders } from '../projectImport';
import { useStore } from '../store';
import ProjectPicker from './ProjectPicker';
import { LEVEL_LABEL, updateCollection, type CollectionUpdate } from '../apiCatalog/update';
import ApiUpdateDialog from '../services/ApiUpdateDialog';
import { isCollection } from '../services/types';
import type { Model } from '../types';
import { cls } from '../ui';
import { AdminSection, FieldLabel, StateChip, useFlash, type AdminTone, type Flash } from './adminUi';
import { useConfirm } from './Confirm';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string | undefined) => (iso ? new Date(iso).toLocaleDateString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '');
const STALE_DAYS = 90;
const isStale = (iso: string | undefined) => !!iso && Date.now() - Date.parse(iso) > STALE_DAYS * 86400000;

/** The state of the section - for its header and for the overview of the admin area. */
export function apiCatalogState({ index, loading, problem }: ApiCatalog): { tone: AdminTone; label: string; detail?: string } {
  const apis = index.sources.reduce((n, s) => n + s.apis.length, 0);
  if (problem) return { tone: 'error', label: 'nicht lesbar', detail: problem };
  if (loading) return { tone: 'off', label: '…' };
  if (!apis) return { tone: 'off', label: 'leer', detail: 'OpenAPIs für neue Services' };
  const old = index.sources.filter(s => isStale(s.loadedAt));
  const names = index.sources.map(s => s.title).join(', ');
  return old.length
    ? { tone: 'warn', label: count(apis, 'API', 'APIs'), detail: `älter als ${STALE_DAYS} Tage: ${old.map(s => s.title).join(', ')}` }
    : { tone: 'ok', label: count(apis, 'API', 'APIs'), detail: names };
}

export default function ApiCatalogAdmin({ catalog, model, isDark }: { catalog: ApiCatalog; model: Model; isDark: boolean }) {
  const c = cls(isDark);
  const { index, loading, problem } = catalog;
  const { specs } = useStore();
  const { services } = useServices();
  // the same choice as for a new collection: the projects with services first
  const projects = useMemo(() => knownProjects(model, services.map(s => s.data.project), specs.map(s => s.data.project)), [model, specs, services]);
  const used = useMemo(() => {
    const names = [...services.map(s => s.data.project), ...specs.filter(x => isServiceProcess(x.data)).map(x => x.data.project)].filter((p): p is string => !!p);
    return new Map(names.map(p => [p, names.filter(x => x === p).length]));
  }, [services, specs]);
  const [title, setTitle] = useState('');
  const [flash, setFlash] = useFlash();
  const state = apiCatalogState(catalog);
  const add = async (kind: CatalogSource['kind'], name: string) => {
    const r = await catalog.saveSource({ id: sourceId(name, index), title: name, kind, apis: [] });
    if (r.ok) setTitle(''); else setFlash({ ok: false, text: r.message });
  };
  return (
    <AdminSection id="api-catalog" icon={<Library size={13} />} title="API-Katalog" isDark={isDark}
      state={<StateChip isDark={isDark} tone={state.tone} label={state.label} title={state.detail} />}
      hint="OpenAPIs der Umsysteme, aus denen neue Services entstehen — unter «Services» mit «Aus dem API-Katalog»."
      more={<>Liegt in <span className="font-mono">api-catalog/</span> des Ordners. Jede Quelle gehört zu einem Projekt: neue Collections aus ihren
        APIs kommen dorthin, und die OpenAPIs, die das Projekt neben seinem Helper hält (<span className="font-mono">openApi-….json</span>),
        lassen sich mit einem Klick laden. Neu laden ändert keinen Service: eine Collection behält die OpenAPI,
        aus der sie entstanden ist, und der Import zeigt vorher, welche Collections geänderte Operationen haben. In die Läufe
        «Auf Testumgebung» geht der API-Katalog nicht mit.</>}>
      {problem && <p className="text-[11px] text-rose-500 flex items-center gap-1.5"><AlertTriangle size={11} /> {problem} — er wird nicht überschrieben.</p>}
      {index.sources.map(s => <Source key={s.id} source={s} catalog={catalog} model={model} projects={projects} used={used} isDark={isDark} />)}
      {!loading && !problem && state.label !== 'leer' && <Links catalog={catalog} model={model} isDark={isDark} />}
      {!loading && !problem && (
        <div className="flex items-center gap-2 flex-wrap">
          {!index.sources.some(s => s.kind === 'finnova') && (
            <button onClick={() => void add('finnova', 'Finnova')} className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border ${c.btn}`}>
              <Plus size={12} /> Finnova-Katalog
            </button>
          )}
          <form className="flex items-center gap-1.5" onSubmit={e => { e.preventDefault(); if (title.trim()) void add('files', title.trim()); }}>
            <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Andere Quelle, z. B. CRM" aria-label="Name der Quelle"
              className={`w-56 text-[11px] px-2 py-1.5 rounded border outline-none ${c.input}`} />
            <button disabled={!title.trim()} className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border disabled:opacity-40 ${c.btn}`}>
              <Plus size={12} /> Quelle mit Dateien
            </button>
          </form>
          {flash && <StateChip tone="error" label={flash.text} isDark={isDark} />}
        </div>
      )}
    </AdminSection>
  );
}

function Source({ source, catalog, model, projects, used, isDark }: {
  source: CatalogSource; catalog: ApiCatalog; model: Model; projects: string[]; used: ReadonlyMap<string, number>; isDark: boolean;
}) {
  const c = cls(isDark);
  const confirm = useConfirm();
  const { services } = useServices();
  const collections = useMemo(() => services.map(s => s.data).filter(isCollection), [services]);
  const input = useRef<HTMLInputElement>(null);
  const [flash, setFlash] = useFlash();
  const [busy, setBusy] = useState('');
  const [preview, setPreview] = useState<{ plan: ImportPlan; hit: AffectedCollection[]; notes: string[] } | null>(null);
  const finnova = source.kind === 'finnova';
  const operations = source.apis.reduce((n, a) => n + a.operations.length, 0);

  const read = async (files: File[]) => {
    setFlash(null); setBusy('Dateien werden gelesen …');
    try {
      const texts = await Promise.all(files.map(async f => ({ name: f.name, text: await f.text() })));
      const raw = texts.map(t => { try { return JSON.parse(t.text) as unknown; } catch { return null; } });
      const at = raw.findIndex(isBundle);
      if (at >= 0 && files.length > 1) throw new Error('Ein Paket ist der ganze Katalog — bitte nur diese eine Datei wählen.');
      if (at >= 0 && !finnova) throw new Error('Das ist das Paket eines ganzen Katalogs — es gehört zur Quelle «Finnova-Katalog».');
      if (at < 0 && finnova) throw new Error('Das ist kein Paket des Lade-Skripts. Einzelne OpenAPIs gehören in eine «Quelle mit Dateien».');
      if (at >= 0) {
        const b = readBundle(raw[at]);
        if (!b.ok) throw new Error(b.message);
        const plan = planBundle(source, b.value);
        const notes = b.value.notYet.length ? [`${count(b.value.notYet.length, 'API gibt', 'APIs gibt')} es im Stand ${b.value.stand} noch nicht: ${b.value.notYet.join(', ')}`] : [];
        setPreview({ plan, hit: affected(source, plan, collections), notes });
      } else {
        const apis: BundleApi[] = [];
        const failed: ImportPlan['failed'] = [];
        for (const t of texts) {
          const r = apiOfFile(t.text, t.name);
          if (r.ok) apis.push(r.value); else failed.push({ id: t.name, problem: r.message });
        }
        const plan = planImport(source, apis, { replace: false, failed });
        setPreview({ plan: { ...plan, next: { ...plan.next, loadedAt: new Date().toISOString() } }, hit: affected(source, plan, collections), notes: [] });
      }
    } catch (e) {
      setFlash({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally { setBusy(''); }
  };

  const apply = async () => {
    if (!preview) return;
    setBusy('wird gespeichert …');
    const r = await catalog.apply(preview.plan, (done, of) => setBusy(`${done} von ${of} gespeichert …`));
    setBusy('');
    if (!r.ok) { setFlash({ ok: false, text: r.message }); setPreview(null); return; }
    setFlash({ ok: true, text: `Importiert: ${count(preview.plan.next.apis.length, 'API', 'APIs')}` });
    setPreview(null);
  };

  return (
    <div className={`rounded border px-3 py-2.5 space-y-2.5 ${c.border2}`}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`text-[11px] font-semibold ${c.text}`}>{source.title}</span>
        <span className={`text-[10px] ${c.muted}`}>
          {source.apis.length
            ? `${count(source.apis.length, 'API', 'APIs')} · ${count(operations, 'Operation', 'Operationen')}${finnova ? ` · Stand ${source.stand || 'neuste Version'}` : ''}${source.loadedAt ? ` · geladen ${day(source.loadedAt)}` : ''}`
            : 'noch nichts geladen'}
        </span>
        {isStale(source.loadedAt) && <StateChip tone="warn" isDark={isDark} label={`älter als ${STALE_DAYS} Tage`} title="Zeit, den Katalog neu zu laden" />}
        <span className="ml-auto flex items-center gap-2">
          {busy && <span className={`flex items-center gap-1.5 text-[10px] ${c.muted}`}><Loader2 size={10} className="animate-spin" /> {busy}</span>}
          <input ref={input} type="file" multiple={!finnova} accept={finnova ? '.json' : '.json,.yml,.yaml'} className="hidden" aria-label={`Dateien für ${source.title}`}
            onChange={e => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) void read(files); }} />
          <button disabled={!!busy} onClick={() => void chooseFile(input.current)}
            className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border disabled:opacity-40 ${c.btn}`}>
            <Upload size={12} /> {finnova ? 'Paket importieren' : 'OpenAPI-Dateien'}
          </button>
          <button disabled={!!busy} title="Quelle entfernen"
            onClick={async () => {
              if (!await confirm({ title: `Quelle «${source.title}» entfernen?`, text: `${count(source.apis.length, 'API geht', 'APIs gehen')} aus dem API-Katalog. Collections, die daraus entstanden sind, bleiben mit ihrer OpenAPI, wie sie sind.`, confirmLabel: 'Entfernen' })) return;
              const r = await catalog.removeSource(source);
              if (!r.ok) setFlash({ ok: false, text: r.message });
            }}
            className={`p-1.5 rounded ${c.muted} hover:text-rose-500`}><Trash2 size={12} /></button>
        </span>
      </div>
      <SourceProject source={source} catalog={catalog} projects={projects} used={used} isDark={isDark} onError={text => setFlash({ ok: false, text })} />
      {!finnova && source.project && (
        <ProjectFiles key={source.project} project={source.project} model={model} busy={!!busy} isDark={isDark}
          onRead={async f => { try { await read([await f.file.getFile()]); } catch (e) { setFlash({ ok: false, text: `${f.path}: ${e instanceof Error ? e.message : String(e)}` }); } }} />
      )}
      {flash && <FlashLine flash={flash} isDark={isDark} />}
      {finnova && <FinnovaLoader source={source} catalog={catalog} isDark={isDark} onError={text => setFlash({ ok: false, text })} />}
      {preview && <Preview {...preview} isDark={isDark} busy={busy} onCancel={() => setPreview(null)} onApply={() => void apply()} />}
    </div>
  );
}

/**
 * Which collection belongs to which API - one list, whatever way its OpenAPI came. What is from before
 * the catalog is linked here: only the link is added, services and mappings stay.
 */
function Links({ catalog, model, isDark }: { catalog: ApiCatalog; model: Model; isDark: boolean }) {
  const c = cls(isDark);
  const { services, saveService, loadOpenApi, saveOpenApi } = useServices();
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useFlash();
  const rows = useMemo(() => services.flatMap(s => (isCollection(s.data) ? [{ spec: s.data, version: s.version, of: apiOf(s.data, catalog.index) }] : [])), [services, catalog.index]);
  const open = rows.filter(r => r.of?.via === 'match');
  const [updating, setUpdating] = useState<{ row: (typeof rows)[number]; of: LinkedApi } | null>(null);
  // what the update would be, for those with a newer version - the OpenAPI a collection keeps can be
  // older than its services, so its version alone does not tell where the collection is
  const [updates, setUpdates] = useState<ReadonlyMap<string, CollectionUpdate>>(new Map());
  const { load } = catalog;
  useEffect(() => {
    const alive = { current: true };
    const read = async () => {
      const found = await Promise.all(rows.map(async ({ spec, of }): Promise<[string, CollectionUpdate][]> => {
        const { stored, file } = spec.source ?? {};
        if (!of || of.version === of.api.version || !stored || !file) return [];
        // not readable: the dialog says so
        const [kept, now] = await Promise.all([loadOpenApi(stored, file), load(of.source, of.api)]).catch(() => [null, null] as const);
        try { return kept && now?.ok ? [[spec.slug, updateCollection(spec, kept.doc, now.value.doc, model.domainTypes)]] : []; } catch { return []; }
      }));
      if (alive.current) setUpdates(new Map(found.flat()));
    };
    void read();
    return () => { alive.current = false; };
  }, [rows, load, loadOpenApi, model.domainTypes]);
  if (!rows.length) return null;

  const link = async (which: typeof rows) => {
    setBusy(true); setFlash(null);
    const problems: string[] = [];
    for (const { spec, version, of } of which) {
      if (!of) continue;
      try {
        const { stored, file } = spec.source ?? {};
        const kept = stored && file ? await loadOpenApi(stored, file) : null;
        let next = linked(spec, of, kept?.doc);
        // nothing kept so far: the catalog has exactly that version - then it is kept like for a new one
        if (!kept && of.version && of.version === of.api.version) {
          const r = await catalog.load(of.source, of.api);
          const path = r.ok ? await saveOpenApi(spec.slug, r.value, stored) : null;
          if (r.ok && path) next = { ...next, source: { ...next.source, file: r.value.file, stored: path } };
        }
        const saved = await saveService(next, version);
        if (saved.status !== 'saved') problems.push(`${spec.title}: ${saved.status === 'conflict' ? 'inzwischen anderswo geändert' : saved.message}`);
      } catch (e) { problems.push(`${spec.title}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    setBusy(false);
    setFlash(problems.length ? { ok: false, text: problems.join(' · ') } : { ok: true, text: `${count(which.length, 'Collection', 'Collections')} verknüpft` });
  };

  return (
    <div className={`rounded border px-3 py-2.5 space-y-1.5 ${c.border2}`} data-testid="api-links">
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`text-[11px] font-semibold ${c.text}`}>Verknüpfte Collections</span>
        <span className={`text-[10px] ${c.muted}`}>{rows.filter(r => r.of?.via === 'link').length} von {rows.length}</span>
        {open.length > 0 && (
          <button disabled={busy} onClick={() => void link(open)} title="Ergänzt nur die Verknüpfung — Services, Typen und Mappings bleiben"
            className={`ml-auto flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border disabled:opacity-40 ${c.btn}`}>
            {busy ? <Loader2 size={11} className="animate-spin" /> : <Link2 size={11} />} {open.length === 1 ? '1 verknüpfen' : `Alle ${open.length} verknüpfen`}
          </button>
        )}
      </div>
      {flash && <FlashLine flash={flash} isDark={isDark} />}
      {updating && (
        <ApiUpdateDialog spec={updating.row.spec} of={updating.of} catalog={catalog} model={model} isDark={isDark} onClose={() => setUpdating(null)}
          onSave={async next => {
            const r = await saveService(next, updating.row.version);
            if (r.status === 'saved') { setFlash({ ok: true, text: `«${next.title}» ist auf dem Stand ${updating.of.api.version}` }); return null; }
            return r.status === 'conflict' ? 'Die Collection wurde inzwischen anderswo geändert — Seite neu laden.' : r.message;
          }} />
      )}
      {rows.map(row => { const { spec, of } = row; const update = updates.get(spec.slug); const version = update?.ahead ? of?.api.version : of?.version; return (
        <div key={spec.slug} className="flex items-center gap-2 text-[11px]">
          <span className={`min-w-0 truncate ${c.text}`} title={spec.title}>{spec.title}</span>
          <span className={`min-w-0 flex-1 truncate text-[10px] ${c.muted}`}>
            {of ? `${[of.api.service, of.api.name].filter(Boolean).join(' · ')}${version ? ` ${version}` : ''}${update?.ahead ? ` · hinterlegte OpenAPI noch ${of.version}` : ''}${of.found < of.of ? ` · ${of.found} von ${of.of} Services gefunden` : ''}` : 'keine passende API im Katalog'}
          </span>
          {of && of.version !== of.api.version && (
            <button onClick={() => setUpdating({ row, of })} title={update?.ahead ? 'Die Services sind schon auf diesem Stand, die hinterlegte OpenAPI nicht' : 'Zeigt, was geändert hat, und was das für die Version des Projekts heisst'}
              className={`flex items-center gap-1 whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded border ${isDark ? 'border-amber-500/40 bg-amber-500/10 text-amber-300' : 'border-amber-300 bg-amber-50 text-amber-800'} hover:underline`}>
              <RefreshCw size={9} /> {update?.ahead ? 'OpenAPI nachführen …' : <>Update auf {of.api.version}{update ? ` · ${LEVEL_LABEL[update.level]}` : ''} …</>}
            </button>
          )}
          <StateChip isDark={isDark} tone={of?.via === 'link' ? 'ok' : 'off'} label={of?.via === 'link' ? 'verknüpft' : of ? 'nicht verknüpft' : 'eigene'} />
        </div>
      ); })}
    </div>
  );
}

/** The project of a source - saved when one is chosen from the list, or when the field is left. */
function SourceProject({ source, catalog, projects, used, isDark, onError }: {
  source: CatalogSource; catalog: ApiCatalog; projects: string[]; used: ReadonlyMap<string, number>; isDark: boolean; onError: (text: string) => void;
}) {
  const c = cls(isDark);
  const [value, setValue] = useState(source.project ?? '');
  /** what is saved or being saved - chosen from the list and then leaving the field saves once */
  const saved = useRef(source.project ?? '');
  useEffect(() => { setValue(source.project ?? ''); saved.current = source.project ?? ''; }, [source.project]);
  const save = async (next: string) => {
    const project = next.trim();
    if (project === saved.current) return;
    if (project && !PROJECT_NAME.test(project)) { onError(PROJECT_NAME_RULE); return; }
    const before = saved.current;
    saved.current = project;
    // without a project the field goes: JSON drops `undefined`
    const r = await catalog.saveSource({ ...source, project: project || undefined });
    if (!r.ok) { saved.current = before; onError(r.message); }
  };
  return (
    <div className="flex items-center gap-2 flex-wrap" data-testid={`project-of-${source.id}`}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) void save(value); }}>
      <span className={`text-[10px] ${c.muted}`}>Projekt</span>
      <div className="w-64">
        <ProjectPicker value={value} known={projects} used={used} onChange={v => { setValue(v); if (projects.includes(v.trim())) void save(v); }} />
      </div>
      <span className={`text-[10px] ${c.muted}`}>{source.project ? 'Neue Collections aus diesen APIs kommen in dieses Projekt.' : 'Leer: das Projekt je Collection wählen.'}</span>
    </div>
  );
}

/**
 * The OpenAPIs the project keeps (`04-helper/src/main/resources/openApi-….json`) - the ones it wraps,
 * not its own generated documentation. Read without asking; a click may ask for access.
 */
function ProjectFiles({ project, model, busy, isDark, onRead }: {
  project: string; model: Model; busy: boolean; isDark: boolean; onRead: (f: ProjectOpenApi) => Promise<void>;
}) {
  const c = cls(isDark);
  const folders = ownFolders(model, project);
  const [found, setFound] = useState<Awaited<ReturnType<typeof projectOpenApis>> | undefined>(undefined);
  const look = async (ask: boolean) => {
    try { setFound(await projectOpenApis(model, project, ask)); } catch { setFound(null); }
  };
  useEffect(() => { if (folders.length) void look(false); }, [project, folders.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!folders.length) {
    return <p className={`text-[10px] ${c.muted}`}>Kein Projekt-Ordner für «{project}» — unter «Katalog» hinterlegen, dann stehen seine OpenAPIs hier zum Laden.</p>;
  }
  if (found === undefined) return <p className={`text-[10px] ${c.muted}`}>Projekt-Ordner «{folders[0].name}» wird gelesen …</p>;
  if (found === null) {
    return (
      <button onClick={() => void look(true)} className={`flex items-center gap-1.5 text-[10px] hover:underline ${c.muted2}`}>
        <FolderOpen size={10} /> OpenAPIs im Projekt-Ordner «{folders[0].name}» lesen
      </button>
    );
  }
  const wrapped = found.files.filter(f => !f.generated);
  return (
    <div className="flex items-center gap-1.5 flex-wrap" data-testid="project-openapis">
      <span className={`text-[10px] ${c.muted}`}>{wrapped.length ? <>Im Projekt-Ordner «{found.folder}»:</> : <>Keine OpenAPI im Projekt-Ordner «{found.folder}» (<span className="font-mono">04-helper/src/main/resources/openApi-….json</span>).</>}</span>
      {wrapped.map(f => (
        <button key={f.path} disabled={busy} title={`${f.path} laden`} onClick={() => void onRead(f)}
          className={`flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded border disabled:opacity-40 ${c.btn}`}>
          <FileJson size={10} /> {f.name}
        </button>
      ))}
    </div>
  );
}

const FlashLine = ({ flash, isDark }: { flash: Flash; isDark: boolean }) =>
  <p className={`text-[11px] ${flash.ok ? (isDark ? 'text-emerald-300' : 'text-emerald-700') : 'text-rose-500'}`}>{flash.text}</p>;

/** What to load, and the script that does it. */
function FinnovaLoader({ source, catalog, isDark, onError }: { source: CatalogSource; catalog: ApiCatalog; isDark: boolean; onError: (text: string) => void }) {
  const c = cls(isDark);
  const [open, setOpen] = useState(!source.apis.length);
  const [stand, setStand] = useState(source.stand ?? '');
  const [copied, setCopied] = useState(false);
  const only = source.only ?? [];
  const bookmark = useRef<HTMLAnchorElement>(null);
  const validStand = !stand.trim() || /^\d{6}[a-z]?$/.test(stand.trim());
  const script = useMemo(() => finnovaScript({ stand: validStand ? stand.trim() : '', only, file: `finnova-apis-${stand.trim() || 'neuste'}.json` }), [stand, validStand, only.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  // React refuses a `javascript:` address - here it is the point: the link is dragged to the bookmarks
  useEffect(() => { bookmark.current?.setAttribute('href', asBookmark(script)); }, [script, open]);
  const save = async (change: Partial<CatalogSource>) => {
    const r = await catalog.saveSource({ ...source, ...change });
    if (!r.ok) onError(r.message);
  };
  return (
    <div>
      <button onClick={() => setOpen(!open)} className={`flex items-center gap-1 text-[11px] hover:underline ${c.muted2}`}>
        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />} Vom Finnova-Katalog laden
      </button>
      {open && (
        <div className="mt-2 space-y-3">
          <div className="flex gap-6 flex-wrap">
            <div>
              <FieldLabel isDark={isDark} hint="leer: die neuste Version">Stand</FieldLabel>
              <input value={stand} list={`stands-${source.id}`} placeholder="z. B. 260605" aria-label="Stand" onChange={e => setStand(e.target.value)}
                className={`w-32 text-[11px] font-mono px-2 py-1.5 rounded border outline-none ${c.input} ${validStand ? '' : 'border-rose-500'}`} />
              <datalist id={`stands-${source.id}`}>{(source.stands ?? []).slice(0, 12).map(s => <option key={s.version} value={s.version}>{count(s.apis, 'API', 'APIs')}</option>)}</datalist>
              <p className={`mt-1 text-[10px] max-w-56 ${c.muted}`}>
                {validStand ? 'Je API gilt ihre neuste Version bis zu diesem Stand.' : 'Ein Stand sind sechs Ziffern (JJMMTT), allenfalls mit einem Buchstaben.'}
              </p>
            </div>
            <div className="flex-1 min-w-64">
              <FieldLabel isDark={isDark} hint={only.length ? `${only.length} gewählt` : 'alle'}>Services</FieldLabel>
              {source.services?.length ? (
                <div className="flex flex-wrap gap-1">
                  {source.services.map(s => {
                    const on = only.includes(s.id);
                    return (
                      <button key={s.id} aria-pressed={on} onClick={() => void save({ only: on ? only.filter(x => x !== s.id) : [...only, s.id] })}
                        className={`text-[10px] px-1.5 py-0.5 rounded border ${on ? (isDark ? 'border-teal-400/60 bg-teal-400/10 text-teal-200' : 'border-teal-600/60 bg-teal-600/10 text-teal-800') : c.btn}`}>{s.name}</button>
                    );
                  })}
                </div>
              ) : <p className={`text-[10px] ${c.muted}`}>Nach dem ersten Import lassen sich einzelne Services wählen.</p>}
            </div>
          </div>
          <ol className={`text-[11px] leading-relaxed space-y-1.5 list-decimal pl-4 ${c.muted2}`}>
            <li><a ref={bookmark} onClick={e => e.preventDefault()} draggable title="In die Lesezeichenleiste ziehen"
              className={`inline-block cursor-grab px-2 py-0.5 rounded border font-semibold ${c.border2} ${c.text}`}>Finnova-APIs laden</a>{' '}
              in die Lesezeichenleiste ziehen. Nach einer Änderung an Stand oder Services das alte Lesezeichen ersetzen.</li>
            <li><a href={FINNOVA_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">Finnova-Katalog öffnen <ExternalLink size={10} /></a> und anmelden.</li>
            <li>Dort auf das Lesezeichen klicken — es speichert eine Datei, die du hier mit «Paket importieren» einliest.</li>
          </ol>
          <div className="flex items-center gap-2">
            <button onClick={() => void navigator.clipboard.writeText(script).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 3000); }, () => onError('Kopieren ging nicht.'))}
              className={`flex items-center gap-1.5 text-[10px] px-2 py-1 rounded border ${c.btn}`}><ClipboardCopy size={10} /> {copied ? 'kopiert' : 'Skript kopieren'}</button>
            <span className={`text-[10px] ${c.muted}`}>ohne Lesezeichen: in die Konsole der Entwicklertools einfügen. Das Skript liest nur den Katalog und sendet nichts weiter.</span>
          </div>
        </div>
      )}
    </div>
  );
}

function Preview({ plan, hit, notes, isDark, busy, onCancel, onApply }: {
  plan: ImportPlan; hit: AffectedCollection[]; notes: string[]; isDark: boolean; busy: string; onCancel: () => void; onApply: () => void;
}) {
  const c = cls(isDark);
  const nothing = !plan.added.length && !plan.changed.length && !plan.removed.length;
  const contract = plan.changed.filter(x => x.added.length || x.changed.length || x.removed.length);
  const texts = plan.changed.length - contract.length;
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-6" onClick={busy ? undefined : onCancel}>
      <div role="dialog" aria-label="Import in den API-Katalog" onClick={e => e.stopPropagation()}
        className={`max-w-2xl w-full max-h-[80vh] flex flex-col rounded-xl border p-5 gap-3 ${c.border2} ${c.panelStrong}`}>
        <h3 className={`text-sm font-semibold ${c.text}`}>Import in «{plan.next.title}»</h3>
        <div className="flex gap-1.5 flex-wrap">
          <StateChip isDark={isDark} tone="off" label={`${plan.added.length} neu`} />
          <StateChip isDark={isDark} tone="off" label={`${plan.changed.length} geändert`} />
          <StateChip isDark={isDark} tone={plan.removed.length ? 'warn' : 'off'} label={`${plan.removed.length} entfallen`} />
          <StateChip isDark={isDark} tone="off" label={`${plan.unchanged} unverändert`} />
          {plan.failed.length > 0 && <StateChip isDark={isDark} tone="error" label={`${plan.failed.length} nicht lesbar`} />}
        </div>
        <div className={`flex-1 min-h-0 overflow-y-auto space-y-3 text-[11px] ${c.muted2}`}>
          {hit.length > 0 && (
            <div className={`rounded border px-3 py-2 ${isDark ? 'border-amber-500/40 bg-amber-500/10' : 'border-amber-300 bg-amber-50'}`}>
              <p className={`font-semibold flex items-center gap-1.5 ${c.text}`}><AlertTriangle size={11} /> Betroffene Collections</p>
              {hit.map(h => (
                <p key={h.slug} className="mt-1"><span className={c.text}>{h.title}</span> ({h.project}):{' '}
                  {[h.changed.length ? `geändert ${h.changed.join(', ')}` : '', h.removed.length ? `entfallen ${h.removed.join(', ')}` : ''].filter(Boolean).join(' · ')}</p>
              ))}
              <p className={`mt-1 text-[10px] ${c.muted}`}>Der Import ändert sie nicht — danach unter «Verknüpfte Collections» das Update ansehen und übernehmen.</p>
            </div>
          )}
          {!hit.length && plan.changed.length > 0 && <p>Keine Collection verwendet eine geänderte Operation.</p>}
          <Changes title="Geändert" rows={contract} isDark={isDark} />
          {texts > 0 && <p>{count(texts, 'weitere API hat', 'weitere APIs haben')} nur eine neue Version oder andere Texte.</p>}
          <Changes title="Entfallen" rows={plan.removed} isDark={isDark} />
          <Changes title="Neu" rows={plan.added} isDark={isDark} />
          {plan.failed.length > 0 && (
            <div><p className="font-semibold text-rose-500">Nicht lesbar — der bisherige Stand bleibt</p>
              {plan.failed.map(f => <p key={f.id}><span className="font-mono">{f.id}</span>: {f.problem}</p>)}</div>
          )}
          {plan.empty.length > 0 && <p>Ohne Operationen, ausgelassen: {plan.empty.join(', ')}</p>}
          {notes.map(n => <p key={n}>{n}</p>)}
          {nothing && <p>Der API-Katalog ist schon auf diesem Stand.</p>}
        </div>
        <div className="flex items-center gap-2">
          {busy && <span className={`text-[10px] ${c.muted}`}>{busy}</span>}
          <button disabled={!!busy} onClick={onCancel} className={`ml-auto text-xs px-3 py-2 rounded border disabled:opacity-40 ${c.btn}`}>Abbrechen</button>
          {/* also without a change: then the date and what the catalogue offers are kept */}
          <button disabled={!!busy || !plan.next.apis.length} onClick={onApply} className={`text-xs px-3 py-2 rounded font-semibold disabled:opacity-40 ${c.btnPrimary}`}>Übernehmen</button>
        </div>
      </div>
    </div>
  );
}

function Changes({ title, rows, isDark }: { title: string; rows: ApiChange[]; isDark: boolean }) {
  const c = cls(isDark);
  if (!rows.length) return null;
  const isNew = title === 'Neu';
  return (
    <div>
      <p className={`font-semibold ${c.text}`}>{title}</p>
      {rows.map(r => (
        <p key={r.id} title={[...r.changed.map(k => `geändert: ${k}`), ...r.removed.map(k => `entfallen: ${k}`), ...(isNew ? [] : r.added.map(k => `neu: ${k}`))].join('\n') || undefined}>
          {r.service ? `${r.service} · ` : ''}{r.name}{' '}
          <span className={c.muted}>
            {r.before && r.after && r.before !== r.after ? `${r.before} → ${r.after}` : r.after ?? r.before}
            {isNew ? ` · ${count(r.added.length, 'Operation', 'Operationen')}`
              : r.after ? ` · ${[r.changed.length ? `${r.changed.length} geändert` : '', r.added.length ? `${r.added.length} neu` : '', r.removed.length ? `${r.removed.length} entfallen` : ''].filter(Boolean).join(', ')}` : ''}
          </span>
        </p>
      ))}
    </div>
  );
}
