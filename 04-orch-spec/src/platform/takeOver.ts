// «Ins Studio übernehmen» (P15, step 6.6): the spec of the open folder - local or SharePoint - goes into the
// one spec of the studio, file by file over its storage (studioBackend.ts). Every text file of the folder,
// also the people of it (`users.json`) and the specs of all its projects; what is no text stays, and is
// named. A spec of the studio that has files already is only replaced when the RE says so - then what the
// source does not have is removed there.
import type { StorageBackend } from '../backend';
import { allFiles } from './collect';

export type TakeOver =
  /** the spec of the studio has files already - nothing was written */
  | { status: 'notEmpty'; existing: number }
  | { status: 'done'; written: number; removed: number; skipped: string[]; failed: { path: string; message: string }[] };

/** Every file path below `dir` of a backend that lists its folders. */
async function pathsIn(be: StorageBackend, dir = ''): Promise<string[]> {
  const [files, dirs] = await Promise.all([be.list(dir), be.dirs ? be.dirs(dir) : Promise.resolve([])]);
  const here = files.map(f => (dir ? `${dir}/${f.name}` : f.name));
  return [...here, ...(await Promise.all(dirs.map(d => pathsIn(be, dir ? `${dir}/${d}` : d)))).flat()];
}

/** Copies the spec of `source` into `target`. `replace`: also when `target` has files - what `source` does
  * not have is removed there. `onProgress`: files done of all. */
export async function takeOver(source: StorageBackend, target: StorageBackend, o: { replace?: boolean; onProgress?: (done: number, of: number) => void } = {}): Promise<TakeOver> {
  const existing = await pathsIn(target);
  if (existing.length && !o.replace) return { status: 'notEmpty', existing: existing.length };
  const { files, skipped } = await allFiles(source);
  // one after the other: the order of a failure is the order of the list, and the studio is not flooded
  const failed = await files.reduce<Promise<{ path: string; message: string }[]>>(async (before, f, i) => {
    const sofar = await before;
    const r = await target.write(f.path, f.text ?? '');
    o.onProgress?.(i + 1, files.length);
    return r.ok ? sofar : [...sofar, { path: f.path, message: r.message }];
  }, Promise.resolve([]));
  const kept = new Set(files.map(f => f.path));
  const gone = existing.filter(p => !kept.has(p));
  const removals = await Promise.all(gone.map(async path => ({ path, r: await target.delete(path) })));
  return {
    status: 'done',
    written: files.length - failed.length,
    removed: removals.filter(x => x.r.ok).length,
    skipped,
    failed: [...failed, ...removals.flatMap(x => (x.r.ok ? [] : [{ path: x.path, message: x.r.message }]))],
  };
}
