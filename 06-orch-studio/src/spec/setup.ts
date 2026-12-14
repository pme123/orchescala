// The store of the spec from the settings of the studio: Postgres with `STUDIO_DB_URL` (the URL has the
// password - it is never logged), otherwise files in the workspace of the runs (`<workspace>/_spec`).
// None without a project that keeps its spec in the studio.
import { join } from 'node:path';
import type { Platform } from '../run/setup.ts';
import { postgresStore } from './postgres.ts';
import { fileStore, type SpecStore } from './store.ts';

type Env = Record<string, string | undefined>;

export async function specStoreFromEnv(env: Env, platform: Platform | undefined): Promise<SpecStore | undefined> {
  if (!platform?.projects.some((p) => p.specFolder)) return undefined;
  const url = env.STUDIO_DB_URL?.trim();
  return url ? postgresStore(url) : fileStore(join(platform.deps.workspace, '_spec'));
}
