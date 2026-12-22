// Find the DMN table of a DMN decision in the project — like the domain (see
// findDomain in projectImport.ts): in the remembered project folders, its own
// first (its name is the start of the process ID). The tables live next to
// the BPMN: `src/main/resources/camunda`, for Camunda 8 `…/camunda8`.
import type { EngineId, Model, ProcessSpec, ProjectFolder } from './types';
import { handleFor } from './projects';
import { diffDmn, dmnEngine, findDecision, syncDecision, type DmnDiff } from './dmn';

export interface DmnHit {
  xml: string;
  /** file name in the project */
  file: string;
  /** in which project folder */
  project: string;
}

const RESOURCES = ['src', 'main', 'resources'];

async function dirAt(root: FileSystemDirectoryHandle, path: string[]): Promise<FileSystemDirectoryHandle | null> {
  let dir = root;
  for (const p of path) {
    try { dir = await dir.getDirectoryHandle(p); } catch { return null; }
  }
  return dir;
}

/** In a folder, the DMN file with this decision */
async function inFolder(dir: FileSystemDirectoryHandle, decisionId: string): Promise<{ xml: string; file: string } | null> {
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== 'file' || !name.toLowerCase().endsWith('.dmn')) continue;
    const xml = await (handle as FileSystemFileHandle).getFile().then(f => f.text());
    if (findDecision(xml, decisionId)) return { xml, file: name };
  }
  return null;
}

/**
 * The table with the decision `decisionId` — `null` if no remembered
 * project folder has it. If the browser asks for read permission, this happens
 * once per folder (the call must come from a click).
 */
export async function findDmnInProject(
  decisionId: string, processId: string, model: Model | null, engine: EngineId | undefined,
  onProgress?: (text: string) => void,
  /**
   * `ownOnly`: only the own project folder; `roots`: share the roots across several calls;
   * `noAccess`: collects the folders that are not readable (no access in this browser)
   */
  opts: { ownOnly?: boolean; roots?: Map<string, FileSystemDirectoryHandle | null>; noAccess?: string[] } = {},
): Promise<DmnHit | null> {
  const folders: ProjectFolder[] = model?.projects ?? [];
  const own = folders.filter(p => processId.startsWith(`${p.name}-`));
  const ordered = opts.ownOnly ? own : [...own, ...folders.filter(p => !own.includes(p))];
  const sub = engine === 'c8' ? 'camunda8' : 'camunda';
  const roots = opts.roots ?? new Map<string, FileSystemDirectoryHandle | null>();
  for (const p of ordered) {
    onProgress?.(`${p.name} wird durchsucht …`);
    const handle = await handleFor(p, roots);
    if (!handle) { opts.noAccess?.push(p.name); continue; }
    const dir = await dirAt(handle, [...RESOURCES, sub]);
    if (!dir) continue;
    const hit = await inFolder(dir, decisionId);
    if (hit) return { ...hit, project: p.name };
  }
  return null;
}

/** A table of a matched decision, found in the own project folder — not saved yet. */
export interface FoundDmn {
  iaId: string;
  /** the interaction, e.g. `MapActionsFromSubStatusDmn` */
  name: string;
  decisionId: string;
  /** file name in the project */
  file: string;
  xml: string;
  /** to replace: the stored table as it was compared - `null`: there was none (or it could not be read) */
  before?: string | null;
}

export type SaveDmn = (slug: string, decisionId: string, xml: string, opts?: { createOnly?: boolean })
  => Promise<{ ok: true } | { ok: false; message: string; exists?: boolean }>;

/**
 * On create and on sync: the tables of the matched decisions that the spec
 * does not hold yet, from the own project folder. Only reads — saving is
 * `saveProjectDmns`, once the spec is written. Not found (or no access) is
 * no failure — the step offers to fetch it; a folder that cannot be read is.
 */
export async function findProjectDmns(
  spec: ProcessSpec, model: Model | null, onProgress?: (text: string) => void,
): Promise<{ found: FoundDmn[]; failed: string[] }> {
  const open = (spec.interactions ?? []).filter(i => i.kind === 'decision' && !i.dmnFile && i.key);
  const roots = new Map<string, FileSystemDirectoryHandle | null>();
  const found: FoundDmn[] = [];
  const failed: string[] = [];
  for (const ia of open) {
    try {
      const hit = await findDmnInProject(ia.key, spec.processId ?? '', model, spec.engine, onProgress, { ownOnly: true, roots });
      if (hit) found.push({ iaId: ia.id, name: ia.name, decisionId: ia.key, file: hit.file, xml: hit.xml });
    } catch (e) {
      failed.push(`${ia.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { found, failed };
}

export interface SavedDmns {
  /** saved from the project */
  saved: FoundDmn[];
  /** `createOnly`: a table was already stored beside the spec — kept and linked, not overwritten */
  kept: FoundDmn[];
  /** not saved, with the reason (`MapActionsDmn: …`) */
  failed: string[];
}

/**
 * Save the found tables beside the spec. `createOnly` (on sync) never
 * overwrites a stored table — it is linked as it is.
 */
export async function saveProjectDmns(slug: string, found: FoundDmn[], saveDmn: SaveDmn, opts: { createOnly?: boolean } = {}): Promise<SavedDmns> {
  const out: SavedDmns = { saved: [], kept: [], failed: [] };
  for (const f of found) {
    try {
      const w = await saveDmn(slug, f.decisionId, f.xml, opts.createOnly ? { createOnly: true } : undefined);
      if (w.ok) out.saved.push(f);
      else if (w.exists) out.kept.push(f);
      else out.failed.push(`${f.name}: ${w.message}`);
    } catch (e) {
      out.failed.push(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/**
 * The spec referencing the given tables (`dmnFile`) — only where it has none
 * yet; an interaction that is gone meanwhile is skipped.
 */
export function withDmnFiles(spec: ProcessSpec, tables: FoundDmn[]): ProcessSpec {
  const files = new Map(tables.map(t => [t.iaId, t.file]));
  if (!(spec.interactions ?? []).some(i => files.has(i.id) && !i.dmnFile)) return spec;
  return { ...spec, interactions: (spec.interactions ?? []).map(i => (files.has(i.id) && !i.dmnFile ? { ...i, dmnFile: files.get(i.id) } : i)) };
}

/** A table the spec already holds, compared with the one in the project. */
export interface DmnCheck {
  iaId: string;
  name: string;
  decisionId: string;
  /** the table of the project — `null`: the project has none for this engine */
  project: FoundDmn | null;
  /** what differs — `null` with a `project`: the same content, but made for the other engine, or not stored */
  diff: DmnDiff | null;
  /** referenced, but not stored beside the spec */
  missing: boolean;
  /** stored, but not readable (no DMN, or without this decision) */
  unreadable?: boolean;
  /** the engine of the stored table, if it is not the one of the process */
  otherEngine?: EngineId;
  /**
   * take it by default: missing, not readable, or made for the other engine as its file says.
   * Otherwise it may be edited here on purpose — the user decides. Also where the file does not
   * name its engine: the engine the process had is only a guess, and replacing overwrites.
   */
  take: boolean;
}

export interface DmnChecks {
  /** only those with something to say — a table like the one in the project is counted in `same` */
  checks: DmnCheck[];
  same: number;
  failed: string[];
  /** own project folders this browser cannot read */
  noAccess: string[];
}

/**
 * On sync: the tables the spec already holds against those of the own project
 * folder, for the engine the process has **after** the sync — a process that
 * goes from Camunda 8 to 7 gets the table under `camunda`. Only reads.
 */
export async function checkProjectDmns(
  spec: ProcessSpec, engineBefore: EngineId | undefined, model: Model | null,
  loadDmn: (slug: string, decisionId: string) => Promise<string | null>, onProgress?: (text: string) => void,
): Promise<DmnChecks> {
  const engine: EngineId = spec.engine ?? 'c7';
  const roots = new Map<string, FileSystemDirectoryHandle | null>();
  const out: DmnChecks = { checks: [], same: 0, failed: [], noAccess: [] };
  for (const ia of spec.interactions ?? []) {
    if (ia.kind !== 'decision' || !ia.dmnFile || !ia.key) continue;
    try {
      const stored = await loadDmn(spec.slug, ia.key);
      const noAccess: string[] = [];
      const hit = await findDmnInProject(ia.key, spec.processId ?? '', model, engine, onProgress, { ownOnly: true, roots, noAccess });
      for (const n of noAccess) if (!out.noAccess.includes(n)) out.noAccess.push(n);
      // the file says its engine; if not, the process had it until now
      const said = stored == null ? undefined : dmnEngine(stored);
      const made = stored == null ? undefined : said ?? engineBefore ?? 'c7';
      const otherEngine = made && made !== engine ? made : undefined;
      const missing = stored == null;
      // a broken file reads as a table without rows - say so instead of a difference
      const unreadable = stored != null && !findDecision(stored, ia.key);
      const diff = stored != null && !unreadable && hit ? diffDmn(stored, hit.xml, ia.key) : null;
      if (!missing && !unreadable && !diff && !otherEngine) { if (hit) out.same++; continue; }
      out.checks.push({
        iaId: ia.id, name: ia.name, decisionId: ia.key, diff, missing,
        project: hit ? { iaId: ia.id, name: ia.name, decisionId: ia.key, file: hit.file, xml: hit.xml, before: stored } : null,
        ...(otherEngine ? { otherEngine } : {}),
        ...(unreadable ? { unreadable } : {}),
        take: !!hit && (missing || unreadable || (!!otherEngine && !!said)),
      });
    } catch (e) {
      out.failed.push(`${ia.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/**
 * Replace stored tables by those of the project, as the user ticked them - only where the stored one
 * is still the one that was compared, read again right before writing: one saved since the compare
 * (edited at the step while the panel was open) is `stale`, not written. The backends have no
 * write-if-unchanged for these files, so a save in the moment between that read and the write is
 * not caught. One that was not there is only created: if it is there after all (it could not be
 * read when compared), it stays as it is.
 */
export async function replaceProjectDmns(
  slug: string, tables: FoundDmn[], loadDmn: (slug: string, decisionId: string) => Promise<string | null>, saveDmn: SaveDmn,
): Promise<SavedDmns & { stale: FoundDmn[] }> {
  const out: SavedDmns & { stale: FoundDmn[] } = { saved: [], kept: [], failed: [], stale: [] };
  for (const t of tables) {
    try {
      const before = t.before ?? null;
      if (before != null && await loadDmn(slug, t.decisionId) !== before) { out.stale.push(t); continue; }
      const w = await saveDmn(slug, t.decisionId, t.xml, before == null ? { createOnly: true } : undefined);
      if (w.ok) out.saved.push(t);
      else if (w.exists) out.stale.push(t);
      else out.failed.push(`${t.name}: ${w.message}`);
    } catch (e) {
      out.failed.push(`${t.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/** The spec with the tables taken from the project: file name, In, Out and result form follow the table. */
export function withProjectTables(spec: ProcessSpec, tables: FoundDmn[]): ProcessSpec {
  return tables.reduce((s, t) => {
    const d = findDecision(t.xml, t.decisionId);
    if (!d || !(s.interactions ?? []).some(i => i.id === t.iaId)) return s;
    const named = { ...s, interactions: (s.interactions ?? []).map(i => (i.id === t.iaId ? { ...i, dmnFile: t.file } : i)) };
    return syncDecision(named, t.iaId, d).spec;
  }, spec);
}

/**
 * Why the table was not found — no remembered folders, no access to the own
 * one (access is remembered per browser and address), or really not there.
 */
export function notFoundMessage(decisionId: string, processId: string, model: Model | null, engine: EngineId | undefined, noAccess: string[]): string {
  const folders = model?.projects ?? [];
  const sub = engine === 'c8' ? 'camunda8' : 'camunda';
  if (!folders.length) return 'Keine Projekt-Ordner gemerkt — unter Admin → Katalog die Projekte verbinden, oder Datei wählen.';
  const own = folders.filter(p => processId.startsWith(`${p.name}-`)).map(p => p.name);
  const blocked = own.filter(n => noAccess.includes(n));
  if (blocked.length) {
    return `Kein Zugriff auf den Projekt-Ordner «${blocked.join('», «')}» in diesem Browser — unter Admin → Katalog verbinden (der Zugriff gilt je Adresse, auch je Port), oder Datei wählen.`;
  }
  const others = noAccess.length ? ` Ohne Zugriff, nicht durchsucht: ${noAccess.join(', ')}.` : '';
  // all readable folders were searched — that no folder matches the process ID is only a hint
  const noOwn = own.length ? '' : ` Keiner der Ordner ist der Anfang der Prozess-ID «${processId}».`;
  return `In den gemerkten Projekt-Ordnern (Admin → Katalog) liegt unter src/main/resources/${sub} keine Tabelle «${decisionId}» — Datei wählen oder neu anlegen.${noOwn}${others}`;
}
