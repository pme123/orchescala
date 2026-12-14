// The one spec of the studio, from its settings - one place for all projects that keep their spec in the
// studio (`"spec": "studio"`):
//   - `STUDIO_DB_URL`           Postgres (the URL has the password - it is never logged)
//   - `STUDIO_SPEC_STORE_DIR`   files in this folder - also the spec folder of a repo as it is
//   - neither                   files in the workspace of the runs (`<workspace>/_spec`)
// None without a project that keeps its spec in the studio - unless the studio finds its projects in Git
// (step 6.8): a found one may keep it there later, without a restart.
import { statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { Platform } from '../run/setup.ts';
import { postgresStore } from './postgres.ts';
import { fileStore, type SpecStore } from './store.ts';

type Env = Record<string, string | undefined>;

/** Where the spec lives - or what is wrong with the settings. */
export type SpecPlace = { kind: 'postgres'; url: string } | { kind: 'files'; dir: string; named?: boolean };

export function specPlaceFromEnv(env: Env, workspace: string, cwd = process.cwd()): SpecPlace {
  const url = env.STUDIO_DB_URL?.trim();
  const dir = env.STUDIO_SPEC_STORE_DIR?.trim();
  if (url && dir) throw new Error('STUDIO_DB_URL and STUDIO_SPEC_STORE_DIR are both set - the studio keeps its one spec in one place');
  if (url) return { kind: 'postgres', url };
  if (!dir) return { kind: 'files', dir: join(workspace, '_spec') };
  const abs = isAbsolute(dir) ? dir : resolve(cwd, dir);
  // a folder that is named must be there - a typo would start an empty spec without a word
  const isDir = (() => { try { return statSync(abs).isDirectory(); } catch { return false; } })();
  if (!isDir) throw new Error(`STUDIO_SPEC_STORE_DIR is no folder: «${abs}»`);
  return { kind: 'files', dir: abs, named: true };
}

export async function specStoreFromEnv(env: Env, platform: Platform | undefined, cwd = process.cwd()): Promise<SpecStore | undefined> {
  // the settings are checked also when no project uses them - a wrong one ends the start, not a later run
  const place = specPlaceFromEnv(env, platform?.deps.workspace ?? cwd, cwd);
  if (!platform || !(platform.refresh || platform.projects.some((p) => p.specInStudio))) return undefined;
  return place.kind === 'postgres' ? postgresStore(place.url) : fileStore(place.dir, { named: place.named });
}
