// Project folders of the domain catalog.
//
// The catalog is built from several Orchescala projects. If the same
// package is in two of them (`initech.core.banking.domain.client` and
// `globex.core.banking.domain.client`), it must be decided which one wins — and
// this decision does not belong to the order of random clicks,
// but in a list that you can see and reorder.
//
// **What is on top wins.** The build reads the projects in this
// order; `mergeDomainTypes` keeps what was read first and reports what
// it discarded in doing so.

import { isDomainSource, isSkippedDir, mergeDefaults, mergeDomainTypes, mergeMappers, scanFiles, type DiscardedPackage } from './domainScan.ts';
import { delHandle, ensureRead, getHandle, putHandle, sameFolder } from './handles.ts';
import type { DomainDefault, DomainMapper, DomainType, ProjectFolder } from './types.ts';
import { dependenciesOfConf } from './projectConf.ts';
import { uid } from './util.ts';

/** Key of the remembered folder access. */
export const handleKey = (p: ProjectFolder) => `project:${p.id}`;
/** Key of the folder above the projects. */
export const rootKey = (root: string) => `root:${root}`;

/**
 * Does this folder look like an Orchescala project? The indicator is a
 * `01-domain` next to it; alternatively a `src` with Scala in it.
 */
async function istProjekt(dir: FileSystemDirectoryHandle): Promise<boolean> {
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== 'directory') continue;
    if (name === '01-domain') return true;
  }
  return false;
}

/**
 * Translate what the user chose into projects: either **one**
 * project or a folder above (`~/dev-mycompany/projects`) whose
 * subfolders are the projects. The second case is the usual one.
 */
export async function projectsInFolder(
  dir: FileSystemDirectoryHandle,
  /** the projects of the list - a folder that holds some of them is their folder above */
  known: ProjectFolder[] = [],
): Promise<Array<{ project: ProjectFolder; handle: FileSystemDirectoryHandle }>> {
  if (await istProjekt(dir)) {
    return [{ project: { id: uid('p'), name: dir.name }, handle: dir }];
  }
  // The folder above is remembered as `root`: one access for all
  // projects below — the browser then asks once, not per project.
  // Two folders with the same name (`~/dev-a/projects`, `~/dev-b/projects`)
  // each get a key of their own: «projects», «projects (2)» …
  // The chosen folder may also lie further up (`~/dev-mycompany`, or the folder with all of
  // them): each folder below that holds projects is then a root of its own.
  const gefunden: Array<{ project: ProjectFolder; handle: FileSystemDirectoryHandle }> = [];
  for (const holder of await projectHolders(dir, HOLDER_DEPTH)) {
    const root = await rootLabelFor(holder.dir, holder.inside.map(x => x.name), known);
    await putHandle(rootKey(root), holder.dir);
    gefunden.push(...holder.inside.map(x => ({ project: { id: uid('p'), name: x.name, root } as ProjectFolder, handle: x.handle })));
  }
  gefunden.sort((a, b) => a.project.name.localeCompare(b.project.name));
  return gefunden;
}

/** how far below the chosen folder a folder with projects may lie (`dev/dev-mycompany/projects`) */
const HOLDER_DEPTH = 2;

interface ProjectHolder { dir: FileSystemDirectoryHandle; inside: Array<{ name: string; handle: FileSystemDirectoryHandle }> }

/**
 * The folders that hold projects directly: `dir` itself and those up to `depth` levels below
 * (a project next to the folder with the others does not hide them). Projects are not searched.
 */
async function projectHolders(dir: FileSystemDirectoryHandle, depth: number): Promise<ProjectHolder[]> {
  const subs: FileSystemDirectoryHandle[] = [];
  try {
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'directory' && !isSkippedDir(name) && !name.startsWith('.')) subs.push(handle as FileSystemDirectoryHandle);
    }
  } catch { return []; /* not readable - nothing in it counts */ }
  const inside: ProjectHolder['inside'] = [];
  const others: FileSystemDirectoryHandle[] = [];
  for (const sub of subs) {
    try { if (await istProjekt(sub)) inside.push({ name: sub.name, handle: sub }); else others.push(sub); } catch { /* not readable */ }
  }
  const found: ProjectHolder[] = inside.length ? [{ dir, inside }] : [];
  if (depth > 0) for (const sub of others) found.push(...await projectHolders(sub, depth - 1));
  return found;
}

/**
 * The name under which a folder above the projects is remembered: its
 * own — unless a **different** folder with the same name is already remembered;
 * then «Name (2)», «Name (3)» … The same folder keeps its name.
 */
async function rootLabelFor(dir: FileSystemDirectoryHandle, inside: string[], projects: ProjectFolder[]): Promise<string> {
  // By what is in it first: the folder that holds projects of a remembered root of this name is
  // that root. The browser is not asked - it may not answer for a folder remembered earlier, and
  // every choice would then add a «Name (n)» of its own.
  const names = new Set(inside);
  const labelOf = (root: string) => root === dir.name || (root.startsWith(`${dir.name} (`) && /^\(\d+\)$/.test(root.slice(dir.name.length + 1)));
  const count = new Map<string, number>();
  for (const p of projects) if (p.root && names.has(p.name) && labelOf(p.root)) count.set(p.root, (count.get(p.root) ?? 0) + 1);
  // ... and only with most of that root's projects: one of them that really lies in another
  // folder of this name must not hand that folder the root of the others
  const size = (root: string) => projects.filter(p => p.root === root).length;
  const most = [...count].filter(([root, n]) => n * 2 > size(root)).sort((a, b) => b[1] - a[1])[0];
  if (most) return most[0];
  for (let n = 1; ; n++) {
    const label = n === 1 ? dir.name : `${dir.name} (${n})`;
    const known = await getHandle(rootKey(label));
    if (!known) return label;
    if (await sameFolder(known, dir)) return label;
    // a name no project of the list is under any more is free again
    if (!size(label)) return label;
  }
}

/** Recursively read all Scala sources of a folder. */
export async function readSources(
  dir: FileSystemDirectoryHandle,
  prefix: string,
  out: Array<{ path: string; text: string }>,
  onProgress: (n: number) => void,
): Promise<void> {
  for await (const [name, handle] of dir.entries()) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      if (isSkippedDir(name)) continue;
      await readSources(handle as FileSystemDirectoryHandle, path, out, onProgress);
      continue;
    }
    if (!isDomainSource(path)) continue;
    out.push({ path, text: await (handle as FileSystemFileHandle).getFile().then(f => f.text()) });
    if (out.length % 50 === 0) onProgress(out.length);
  }
}

export interface RebuildResult {
  types: DomainType[];
  /** Example values `default…` — in the order of the projects */
  defaults: DomainDefault[];
  /** the type mappers of the code (extensions, see scanMappers) — in the order of the projects */
  mappers: DomainMapper[];
  /** per project the number of contributed types */
  projects: ProjectFolder[];
  discarded: DiscardedPackage[];
  /** Projects whose folder is not readable (anymore) */
  missing: ProjectFolder[];
  /**
   * Folders above the projects (`root`) that access is missing for. A
   * missing project whose root is readable is not in it (e.g. a
   * second folder with the same name) — it needs its own access.
   */
  rootsWithoutAccess: string[];
  /** the generated OpenAPI of each project read (`03-api/OpenApi.yml`) - its services */
  apis: Array<{ project: string; name: string; text: string }>;
  /** projects whose `03-api` could not be read (no permission …) - the build goes on without their services */
  apiErrors: Array<{ project: string; error: string }>;
  /** the one time of this build - the projects' scannedAt, the services' builtAt */
  scannedAt: string;
  files: number;
  skipped: number;
}

/**
 * The readable folder of a project. If it came from a folder above, its
 * access is used (confirmed once, applies to all below); otherwise
 * its own. `roots` remembers per root whether access is granted — so that a
 * build over 17 projects does not trigger 17 dialogs. With `ask: false` nobody is
 * asked: a folder without access is not readable (see `ensureRead`).
 */
export async function handleFor(
  p: ProjectFolder,
  roots: Map<string, FileSystemDirectoryHandle | null> = new Map(),
  ask = true,
): Promise<FileSystemDirectoryHandle | null> {
  if (p.root) {
    if (!roots.has(p.root)) {
      const root = await getHandle(rootKey(p.root));
      roots.set(p.root, root && (await ensureRead(root, ask)) ? root : null);
    }
    const root = roots.get(p.root);
    if (root) {
      try { return await root.getDirectoryHandle(p.name); } catch { /* renamed or gone — own access */ }
    }
  }
  const own = await getHandle(handleKey(p));
  if (!own || !(await ensureRead(own, ask))) return null;
  return intoProject(own, p.name);
}

/**
 * A remembered folder that is not the project but the folder above it
 * (`…/projects` instead of `…/projects/democompany-services`): the project
 * inside it — otherwise the build reads all projects below through this one,
 * and the others add nothing (same packages).
 *
 * A folder with the project's name, or one that is a project itself (renamed
 * on disk, other case), stays. Without a subfolder of the project's name,
 * the folder stays too (as before) - unless it holds **other** projects: then it
 * is a folder above that the project is not in (`~/dev-a/projects` chosen for a
 * project of `~/dev-b/projects`), and reading it would take all of them as this
 * one. That and any other error (e.g. access to the subfolder denied) give
 * `null`: the project counts as missing instead of reading the projects next to it.
 */
export async function intoProject(dir: FileSystemDirectoryHandle, name: string): Promise<FileSystemDirectoryHandle | null> {
  if (dir.name === name || (await istProjekt(dir))) return dir;
  try {
    return await dir.getDirectoryHandle(name);
  } catch (e) {
    const notThere = e instanceof DOMException && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError');
    return notThere && !(await holdsProjects(dir)) ? dir : null;
  }
}

/** Is this a folder above projects - one of its subfolders is a project? */
async function holdsProjects(dir: FileSystemDirectoryHandle): Promise<boolean> {
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== 'directory' || isSkippedDir(name)) continue;
    try { if (await istProjekt(handle as FileSystemDirectoryHandle)) return true; } catch { /* not readable - no project we know of */ }
  }
  return false;
}

/** the dependencies of the project from its `PROJECT.conf` — undefined without one */
async function readDependencies(dir: FileSystemDirectoryHandle): Promise<string[] | undefined> {
  try {
    const f = await dir.getFileHandle('PROJECT.conf');
    return dependenciesOfConf(await (await f.getFile()).text());
  } catch {
    return undefined;
  }
}

const API_ORDER = ['openapi.yml', 'openapi.yaml', 'openapi.json'];

/**
 * The generated OpenAPI of a project: exactly `03-api/OpenApi.yml` (then `.yaml`, `.json` - in this
 * order, not by the order of the folder) - not the Postman variant. A missing `03-api` is no
 * error; anything else (no permission) is.
 */
async function readOpenApi(dir: FileSystemDirectoryHandle): Promise<{ name: string; text: string } | null> {
  let api: FileSystemDirectoryHandle;
  try {
    api = await dir.getDirectoryHandle('03-api');
  } catch (e) {
    if (e instanceof DOMException && e.name === 'NotFoundError') return null;
    throw e;
  }
  const found: Array<[string, FileSystemFileHandle]> = [];
  for await (const [name, h] of api.entries()) {
    if (h.kind === 'file' && API_ORDER.includes(name.toLowerCase())) found.push([name, h as FileSystemFileHandle]);
  }
  found.sort((a, b) => API_ORDER.indexOf(a[0].toLowerCase()) - API_ORDER.indexOf(b[0].toLowerCase()));
  if (!found.length) return null;
  const [name, h] = found[0];
  return { name, text: await h.getFile().then(f => f.text()) };
}

/**
 * Build the catalog from the projects **anew** — not extend it. Only this way
 * does reordering take effect: when extending, what was read earlier would
 * stay, no matter what the list looks like by now.
 */
export async function rebuild(
  projects: ProjectFolder[],
  onProgress: (text: string) => void,
): Promise<RebuildResult> {
  let types: DomainType[] = [];
  let defaults: DomainDefault[] = [];
  let mappers: DomainMapper[] = [];
  const discarded: DiscardedPackage[] = [];
  const missing: ProjectFolder[] = [];
  const gezaehlt: ProjectFolder[] = [];
  let files = 0;
  let skipped = 0;
  const apis: RebuildResult['apis'] = [];
  const apiErrors: RebuildResult['apiErrors'] = [];
  // one time for the whole build — only projects that were read get it
  const scannedAt = new Date().toISOString();
  // access per root first — while the click still counts as a user action
  const roots = new Map<string, FileSystemDirectoryHandle | null>();
  for (const p of projects) {
    if (!p.root || roots.has(p.root)) continue;
    // the browser may ask here - say so, a build that waits for an answer looks stuck otherwise
    onProgress(`Zugriff auf ${p.root} …`);
    await handleFor(p, roots);
  }

  for (const p of projects) {
    onProgress(`${p.name}: Zugriff …`);
    const handle = await handleFor(p, roots);
    if (!handle) {
      missing.push(p);
      // not read: no types, and no scan time of its own either
      const { scannedAt: _s, ...unread } = p;
      gezaehlt.push({ ...unread, types: 0 });
      continue;
    }
    onProgress(`${p.name}: Dateien lesen …`);
    const quellen: Array<{ path: string; text: string }> = [];
    await readSources(handle, p.name, quellen, n => onProgress(`${p.name}: ${n} Dateien gelesen …`));
    files += quellen.length;
    const gelesen = scanFiles(quellen);
    defaults = mergeDefaults(defaults, gelesen.defaults);
    mappers = mergeMappers(mappers, gelesen.mappers);
    skipped += gelesen.skipped.length;
    discarded.push(...gelesen.discarded);
    const vorher = types.length;
    const zusammen = mergeDomainTypes(types, gelesen.types);
    types = zusammen.types;
    discarded.push(...zusammen.discarded);
    const { dependencies: _d, ...rest } = p;
    const dependencies = await readDependencies(handle);
    try {
      const api = await readOpenApi(handle);
      if (api) apis.push({ project: p.name, ...api });
    } catch (e) {
      apiErrors.push({ project: p.name, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
    }
    gezaehlt.push({ ...rest, types: types.length - vorher, scannedAt, ...(dependencies ? { dependencies } : {}) });
  }
  // A readable root that holds none of its projects is the wrong folder (chosen by mistake):
  // it counts as without access - one choice for it instead of one per project.
  const rootsWithoutAccess = [...roots]
    .filter(([r, h]) => !h || projects.filter(p => p.root === r).every(p => missing.includes(p)))
    .map(([r]) => r);
  return { types, defaults, mappers, projects: gezaehlt, discarded, missing, rootsWithoutAccess, files, skipped, apis, apiErrors, scannedAt };
}

/**
 * Grant access **now** — from within a click, otherwise the browser does
 * not ask. If an access is remembered, you confirm it; if there is none (different
 * browser, different address of the app — remembered per address), you choose the
 * folder right here. `target` is the folder above the projects (`root`)
 * or an individually remembered project.
 */
export async function grantAccess(
  /** `holds`: the projects of the root - a folder with none of them is not that root */
  target: { root: string; holds?: string[] } | { project: ProjectFolder },
  /** the folder chosen here — a folder above can cover the other projects in it as well */
  onPicked?: (dir: FileSystemDirectoryHandle) => Promise<void>,
): Promise<boolean> {
  const key = 'root' in target ? rootKey(target.root) : handleKey(target.project);
  const known = await getHandle(key);
  // a remembered folder that is not the project (a folder above it is not in): choose anew
  const isRoot = async (dir: FileSystemDirectoryHandle) => {
    if (!('root' in target) || !target.holds?.length) return true;
    for (const name of target.holds) {
      try { await dir.getDirectoryHandle(name); return true; } catch { /* not in it */ }
    }
    return false;
  };
  if (known && (await ensureRead(known)) && ('root' in target ? await isRoot(known) : await intoProject(known, target.project.name))) return true;
  const pick = (window as unknown as { showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  if (!pick) return false;
  const dir = await pick({ mode: 'read' }).catch(() => null);
  if (!dir) return false;
  // for a project, the folder above it chosen by mistake: remember the project inside
  // (no access to it: no grant — like the build, never the folder above instead)
  const keep = 'project' in target ? await intoProject(dir, target.project.name) : dir;
  if (!keep) return false;
  // a folder without the root's projects is not remembered as that root - what is in it still
  // counts (`onPicked`)
  if (await isRoot(dir)) await putHandle(key, keep);
  // the access is granted — what follows from the chosen folder must not undo that
  try { await onPicked?.(dir); } catch (e) { console.warn('grantAccess: after the pick', e); }
  return true;
}

/** Remember a project folder, so that the build finds it again without choosing. */
export const rememberProject = (p: ProjectFolder, h: FileSystemDirectoryHandle) => putHandle(handleKey(p), h);
export const forgetProject = (p: ProjectFolder) => delHandle(handleKey(p));

/** Move an element in the list — `dir` is −1 (up) or +1 (down). */
export function move<T>(list: T[], index: number, dir: -1 | 1): T[] {
  const ziel = index + dir;
  if (ziel < 0 || ziel >= list.length) return list;
  const next = [...list];
  [next[index], next[ziel]] = [next[ziel], next[index]];
  return next;
}

/**
 * Colour for a called worker or subprocess — like `colorForId` in
 * Orchescala: the project whose name the identifier starts with, except the
 * own one. The colour on the project folder (admin) takes precedence over the one from the
 * generated catalog (`prepareDocs`). Without a match no colour.
 */
export function projectColor(ref: string | undefined, ownProject: string | undefined, projects: ProjectFolder[] | undefined, generated?: Record<string, string>): string | undefined {
  if (!ref) return undefined;
  const own = ownProject?.trim();
  const colors = new Map<string, string>(Object.entries(generated ?? {}));
  for (const p of projects ?? []) if (p.color && p.name) colors.set(p.name, p.color);
  const hit = [...colors]
    .filter(([name]) => name && ref.startsWith(name) && !(own && ref.startsWith(own)))
    .sort((a, b) => b[0].length - a[0].length)[0];
  return hit?.[1];
}
