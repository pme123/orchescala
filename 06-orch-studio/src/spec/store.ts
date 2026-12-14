// The spec in the studio (P15, step 6.6): a studio keeps ONE spec - the projects that say so keep theirs in
// it instead of in a local folder or in SharePoint, and orch-spec reads and writes it over REST (routes.ts).
// The store holds the text files of that spec, as orch-spec knows them from its other storages:
// `config/model.json`, `processes/<slug>.json`, … - every entry names its project.
//
// Two stores behind one interface: files in a folder (this file - `STUDIO_SPEC_STORE_DIR`, by default
// `<STUDIO_WORKSPACE>/_spec`), or Postgres with `STUDIO_DB_URL` (postgres.ts). The «version» of a file is an
// opaque text for conflict detection - who writes names the version they read (`ifMatch`).
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  read(path: string): Promise<SpecRead | undefined>;
  /** every file of the spec - empty while nothing was written */
  list(): Promise<SpecEntry[]>;
  write(path: string, text: string, opts?: WriteOptions): Promise<Written>;
  /** a file that is not there counts as removed */
  remove(path: string, opts?: { ifMatch?: string }): Promise<Removed>;
  close(): Promise<void>;
};

const MAX_PATH = 512;

/** The path of a file of the spec as given - or undefined for what is none: empty, absolute, with `\`, a
  * control character, an empty part or a hidden one (`.`, `..`, `.git` - the folder of a store in files can
  * be the spec folder of a repo). */
export function specPath(raw: string | undefined): string | undefined {
  if (!raw || raw.length > MAX_PATH || /[\\\u0000-\u001f\u007f]/.test(raw)) return undefined;
  const parts = raw.split('/');
  return parts.every((p) => p !== '' && !p.startsWith('.') && p.trim() === p) ? raw : undefined;
}

/** The files of a store in the folder `dir` of it (`` the root) - and the names of its folders. Only paths
  * of the spec (specPath): a row of the database with a hidden part is not listed - as in files. */
export function inDir(entries: SpecEntry[], dir: string): { files: { name: string; version: string }[]; dirs: string[] } {
  const prefix = dir ? `${dir}/` : '';
  const rest = entries.filter((e) => specPath(e.path) === e.path && e.path.startsWith(prefix)).map((e) => ({ rest: e.path.slice(prefix.length), version: e.version }));
  return {
    files: rest.filter((e) => !e.rest.includes('/')).map((e) => ({ name: e.rest, version: e.version })).sort((a, b) => a.name.localeCompare(b.name)),
    dirs: [...new Set(rest.filter((e) => e.rest.includes('/')).map((e) => e.rest.split('/')[0]))].sort(),
  };
}

const missing = (e: unknown) => typeof e === 'object' && e !== null && 'code' in e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');

/** Files under `dir`: `<dir>/<path>` - `dir` can be the spec folder of a repo as it is. The version of a file
  * is its time of change (in nanoseconds) and its size. One process: a check and the write after it are not
  * interleaved. Hidden files and folders (`.git`, `.DS_Store`, the half-written files of this store) are no
  * part of the spec - orch-spec leaves them behind as well when it copies a folder. Links neither (`walk`
  * skips them): a link below `dir` could lead out of it - read as not there, not written or removed. The check
  * is made before each access (best effort): a link another tool puts in place meanwhile is not caught.
  * `named`: the folder is a setting (`STUDIO_SPEC_STORE_DIR`) - gone, it is a defect, not an empty spec; the
  * folder of the workspace is made with the first file. */
export function fileStore(dir: string, opts: { named?: boolean } = {}): SpecStore {
  const fileOf = (path: string) => join(dir, ...path.split('/'));
  const there = () => {
    if (opts.named && !existsSync(dir)) throw new Error(`the folder of the spec is gone: «${dir}» (STUDIO_SPEC_STORE_DIR)`);
  };
  /** a part of `path` below `dir` is a link */
  const throughLink = (path: string): boolean => path.split('/').some((_, i, parts) => {
    try {
      return lstatSync(join(dir, ...parts.slice(0, i + 1))).isSymbolicLink();
    } catch (e) {
      if (missing(e)) return false;
      throw e;
    }
  });
  /** the folders of `path` - for a named folder only below it: one that is gone is not made anew */
  const parents = (path: string) => opts.named
    ? path.split('/').slice(0, -1).forEach((_, i, ps) => {
      try {
        mkdirSync(join(dir, ...ps.slice(0, i + 1)));
      } catch (e) {
        if (!(typeof e === 'object' && e !== null && 'code' in e && e.code === 'EEXIST')) throw e;
      }
    })
    : mkdirSync(dirname(fileOf(path)), { recursive: true });
  const noLink = (path: string) => {
    if (throughLink(path)) throw new Error(`«${path}» leads through a link - no part of the spec, not written or removed`);
  };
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
    return entries.filter((e) => !e.name.startsWith('.')).flatMap((e) => {
      const path = rel ? `${rel}/${e.name}` : e.name;
      return e.isDirectory() ? walk(base, path) : e.isFile() ? [path] : [];
    });
  };
  return {
    kind: 'files',
    where: `files in ${dir}`,
    read: async (path) => {
      there();
      if (throughLink(path)) return undefined;
      const file = fileOf(path);
      const version = versionAt(file);
      return version === undefined ? undefined : { text: readFileSync(file, 'utf8'), version };
    },
    list: async () => (there(), walk(dir, '')).flatMap((path) => {
      const version = versionAt(fileOf(path));
      return version === undefined ? [] : [{ path, version }];
    }).sort((a, b) => a.path.localeCompare(b.path)),
    write: async (path, text, opts = {}) => {
      there();
      noLink(path);
      const file = fileOf(path);
      const current = versionAt(file);
      // «only if it is new» decides alone - a version next to it says nothing about a file that is not there
      if (opts.createOnly && current !== undefined) return { ok: false, reason: 'exists', currentVersion: current };
      if (!opts.createOnly && opts.ifMatch !== undefined && current !== opts.ifMatch) return { ok: false, reason: 'conflict', ...(current === undefined ? {} : { currentVersion: current }) };
      // written as a hidden file (no part of the spec), then renamed - a reader never sees half a file
      parents(path);
      const tmp = join(dir, `.tmp-${process.pid}-${randomUUID()}`);
      try {
        writeFileSync(tmp, text);
        renameSync(tmp, file);
      } catch (e) {
        // the disk is full, … - no hidden half file stays behind
        rmSync(tmp, { force: true });
        throw e;
      }
      return { ok: true, version: versionAt(file)! };
    },
    remove: async (path, opts = {}) => {
      there();
      noLink(path);
      const file = fileOf(path);
      const current = versionAt(file);
      if (current === undefined) return { ok: true };
      if (opts.ifMatch !== undefined && current !== opts.ifMatch) return { ok: false, reason: 'conflict', currentVersion: current };
      rmSync(file, { force: true });
      return { ok: true };
    },
    close: async () => {},
  };
}
