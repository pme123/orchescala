// The spec of a project for a run of the studio - every file of it, not only those orch-spec writes:
// the studio takes the spec as it is into the repo, and what is missing there is removed.
// A folder can hold the specs of several projects: the processes, pages and services of the other
// projects stay here (`ofOtherProject`) - what belongs to no entry (config, catalog, themes, the app
// of the pages) is part of every project's spec.
// Left out too: hidden files and folders, and the people of the folder (`users.json` - no part of the spec).
import type { StorageBackend } from '../backend';
import type { SpecFolder } from '../specExport';
import type { SpecFile } from './config';

/** Text files of a spec - what else lies in the folder is not sent, and named. */
const TEXT = /\.(json|jsonl|bpmn|dmn|ya?ml|md|txt|xml|svg|csv|feel)$/i;
const left = (name: string) => name.startsWith('.') || /^users(\.|$)/.test(name);
/** The folders orch-spec knows - for a backend that cannot list folders. */
const KNOWN_DIRS = ['config', 'processes', 'pages', 'services', 'services/openapi', 'catalog', 'themes'];

export type Collected = { files: SpecFile[]; skipped: string[] };

/** An entry names its project: a process, a page (`spec.project`), a service - `<folder>/<slug>.json`. */
const ENTRY = /^(processes|pages|services)\/([^/]+)\.json$/;
/** The app of the pages (title, start page, theme): no page - part of the spec of every project. */
const NO_ENTRY = new Set(['pages/app.json']);

type Entry = { base: string; mine: boolean; stored: string[] };
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const parsed = (text: string | undefined): unknown => {
  try { return JSON.parse(text ?? ''); } catch { return undefined; }
};

function entryOf(file: SpecFile, project: string): Entry[] {
  const m = ENTRY.exec(file.path);
  if (!m || NO_ENTRY.has(file.path)) return [];
  const base = `${m[1]}/${m[2]}`;
  const data = parsed(file.text);
  // not readable: nobody can tell whose it is - it goes along, and the export names the problem
  if (!isRecord(data)) return [{ base, mine: true, stored: [] }];
  const named = m[1] === 'pages' ? (isRecord(data.spec) ? data.spec.project : undefined) : data.project;
  // the API a service was read from (`services/openapi/…`) belongs to the service
  const stored = isRecord(data.source) && typeof data.source.stored === 'string' ? [data.source.stored] : [];
  return [{ base, mine: typeof named === 'string' && named.trim() === project, stored }];
}

/** Is the file at a path part of the spec of another project? An entry that names another project
  * or none, and what lies next to it: `<slug>.bpmn`, `<slug>.audit.jsonl`, the folder `<slug>/` of
  * its DMNs, the API of a service. What no entry owns is shared - it is no other project's. */
export function ofOtherProject(files: SpecFile[], project: string): (path: string) => boolean {
  const entries = files.flatMap(f => entryOf(f, project));
  const mine = new Set(entries.filter(e => e.mine).flatMap(e => e.stored));
  const others = new Set(entries.filter(e => !e.mine).flatMap(e => e.stored).filter(p => !mine.has(p)));
  // the longest slug that fits: `order-v2.bpmn` is not a file of the process `order`
  const owner = (path: string) => entries
    .filter(e => path.startsWith(`${e.base}.`) || path.startsWith(`${e.base}/`))
    .reduce<Entry | undefined>((best, e) => (!best || e.base.length > best.base.length ? e : best), undefined);
  return path => others.has(path) || owner(path)?.mine === false;
}

/** The files of the spec of `project` - without what belongs to another project. */
export function specOf(files: SpecFile[], project: string): SpecFile[] {
  const other = ofOtherProject(files, project);
  return files.filter(f => !other(f.path));
}

/** Every file of the spec of `project` in the folder behind `be`, with its text. */
export async function collectSpec(be: StorageBackend, project: string): Promise<Collected> {
  const walk = async (dir: string): Promise<string[]> => {
    const sub = be.dirs ? (await be.dirs(dir)).filter(n => !left(n)).map(n => (dir ? `${dir}/${n}` : n)) : [];
    return [dir, ...(await Promise.all(sub.map(walk))).flat()];
  };
  const dirs = be.dirs
    ? await walk('')
    // without folders: the known ones, and the folder of each process (its DMNs)
    : ['', ...KNOWN_DIRS, ...(await be.list('processes')).filter(f => f.name.endsWith('.json')).map(f => `processes/${f.name.slice(0, -'.json'.length)}`)];
  const paths = (await Promise.all(dirs.map(async dir => (await be.list(dir)).filter(f => !left(f.name)).map(f => (dir ? `${dir}/${f.name}` : f.name))))).flat().sort();
  const read = await Promise.all(paths.filter(p => TEXT.test(p)).map(async (path): Promise<SpecFile[]> => {
    const r = await be.read(path);
    return r ? [{ path, text: r.text }] : [];
  }));
  const other = ofOtherProject(read.flat(), project);
  return { files: read.flat().filter(f => !other(f.path)), skipped: paths.filter(p => !TEXT.test(p) && !other(p)) };
}

/** The files as a folder for the comparison of two specs (specDiff.ts). */
export function memoryFolder(files: SpecFile[]): SpecFolder {
  const texts = new Map(files.flatMap((f): [string, string][] => (typeof f.text === 'string' ? [[f.path, f.text]] : [])));
  const under = (dir: string) => [...texts.keys()].filter(p => (dir ? p.startsWith(`${dir}/`) : true)).map(p => (dir ? p.slice(dir.length + 1) : p));
  return {
    read: path => texts.get(path) ?? null,
    list: dir => under(dir).filter(rest => !rest.includes('/')).sort(),
    dirs: dir => [...new Set(under(dir).filter(rest => rest.includes('/')).map(rest => rest.split('/')[0]))].sort(),
  };
}
