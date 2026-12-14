// The spec in the studio (P15, step 6.6): a project can keep its spec here instead of in a local folder or
// in SharePoint - orch-spec then reads and writes it over REST (routes.ts). A store holds folders of text
// files, as orch-spec knows them from its other storages: `config/model.json`, `processes/<slug>.json`, …
//
// Two stores behind one interface: files in the workspace (this file - without a setting, as the runs), or
// Postgres with `STUDIO_DB_URL` (postgres.ts). The «version» of a file is an opaque text for conflict
// detection - who writes names the version they read (`ifMatch`).
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

export type SpecEntry = { path: string; version: string };
export type SpecRead = { text: string; version: string };
/** `conflict`: the file is not at the version named (`currentVersion` - none: it is gone); `exists`: it is there already. */
export type Written = { ok: true; version: string } | { ok: false; reason: 'conflict' | 'exists'; currentVersion?: string };
export type Removed = { ok: true } | { ok: false; reason: 'conflict'; currentVersion: string };
export type WriteOptions = { ifMatch?: string; createOnly?: boolean; by?: string };

export type SpecStore = {
  kind: 'files' | 'postgres';
  /** where it keeps the spec, for the log - without credentials */
  where: string;
  read(folder: string, path: string): Promise<SpecRead | undefined>;
  /** every file of the folder - empty for a folder nothing was written to yet */
  list(folder: string): Promise<SpecEntry[]>;
  write(folder: string, path: string, text: string, opts?: WriteOptions): Promise<Written>;
  /** a file that is not there counts as removed */
  remove(folder: string, path: string, opts?: { ifMatch?: string }): Promise<Removed>;
  close(): Promise<void>;
};

/** The name of a folder of the store - as the name of a project. */
export const FOLDER = /^[a-z0-9][a-z0-9-]*$/;
const MAX_PATH = 512;

/** The path of a file in a folder as given - or undefined for what is none: empty, absolute, with `.`, `..`,
  * `\`, a control character or an empty part. */
export function specPath(raw: string | undefined): string | undefined {
  if (!raw || raw.length > MAX_PATH || /[\\\u0000-\u001f\u007f]/.test(raw)) return undefined;
  const parts = raw.split('/');
  return parts.every((p) => p !== '' && p !== '.' && p !== '..' && p.trim() === p) ? raw : undefined;
}

/** The files of a store in the folder `dir` of it (`` the root) - and the names of its folders. */
export function inDir(entries: SpecEntry[], dir: string): { files: { name: string; version: string }[]; dirs: string[] } {
  const prefix = dir ? `${dir}/` : '';
  const rest = entries.filter((e) => e.path.startsWith(prefix)).map((e) => ({ rest: e.path.slice(prefix.length), version: e.version }));
  return {
    files: rest.filter((e) => !e.rest.includes('/')).map((e) => ({ name: e.rest, version: e.version })).sort((a, b) => a.name.localeCompare(b.name)),
    dirs: [...new Set(rest.filter((e) => e.rest.includes('/')).map((e) => e.rest.split('/')[0]))].sort(),
  };
}

const missing = (e: unknown) => typeof e === 'object' && e !== null && 'code' in e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');

/** Files under `dir`: `<dir>/<folder>/<path>`. The version of a file is its time of change (in
  * nanoseconds) and its size. One process: a check and the write after it are not interleaved. */
export function fileStore(dir: string): SpecStore {
  const fileOf = (folder: string, path: string) => join(dir, folder, ...path.split('/'));
  const versionAt = (file: string): string | undefined => {
    try {
      const s = statSync(file, { bigint: true });
      // a write is a new file (renamed over the old one): with its number two writes of the same size in
      // the same tick of the clock still have two versions
      return s.isFile() ? `${s.mtimeNs.toString(36)}-${s.size.toString(36)}-${s.ino.toString(36)}` : undefined;
    } catch (e) {
      if (missing(e)) return undefined;
      throw e;
    }
  };
  const walk = (base: string, rel: string): string[] => {
    const entries = (() => {
      try {
        return readdirSync(join(base, rel), { withFileTypes: true });
      } catch (e) {
        if (missing(e)) return [];
        throw e;
      }
    })();
    return entries.flatMap((e) => {
      const path = rel ? `${rel}/${e.name}` : e.name;
      return e.isDirectory() ? walk(base, path) : e.isFile() ? [path] : [];
    });
  };
  return {
    kind: 'files',
    where: `files in ${dir}`,
    read: async (folder, path) => {
      const file = fileOf(folder, path);
      const version = versionAt(file);
      return version === undefined ? undefined : { text: readFileSync(file, 'utf8'), version };
    },
    list: async (folder) => walk(join(dir, folder), '').flatMap((path) => {
      const version = versionAt(fileOf(folder, path));
      return version === undefined ? [] : [{ path, version }];
    }).sort((a, b) => a.path.localeCompare(b.path)),
    write: async (folder, path, text, opts = {}) => {
      const file = fileOf(folder, path);
      const current = versionAt(file);
      // «only if it is new» decides alone - a version next to it says nothing about a file that is not there
      if (opts.createOnly && current !== undefined) return { ok: false, reason: 'exists', currentVersion: current };
      if (!opts.createOnly && opts.ifMatch !== undefined && current !== opts.ifMatch) return { ok: false, reason: 'conflict', ...(current === undefined ? {} : { currentVersion: current }) };
      // written beside the folders, then renamed - a reader never sees half a file
      mkdirSync(dirname(file), { recursive: true });
      const tmp = join(dir, `.tmp-${process.pid}-${randomUUID()}`);
      writeFileSync(tmp, text);
      renameSync(tmp, file);
      return { ok: true, version: versionAt(file)! };
    },
    remove: async (folder, path, opts = {}) => {
      const file = fileOf(folder, path);
      const current = versionAt(file);
      if (current === undefined) return { ok: true };
      if (opts.ifMatch !== undefined && current !== opts.ifMatch) return { ok: false, reason: 'conflict', currentVersion: current };
      rmSync(file, { force: true });
      return { ok: true };
    },
    close: async () => {},
  };
}
