// The spec in Postgres (`STUDIO_DB_URL`, P15): one table, a row per file - `orch_spec_file`, made at the
// start if it is not there. The version of a file is the hash of its text: who writes with the version
// they read changes the row only if it still has that text - one statement, so two studios on one
// database do not write over each other.
import { createHash } from 'node:crypto';
import postgres from 'postgres';
import type { SpecStore } from './store.ts';

const versionOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);

/** Where the database is, for the log - without user and password. */
export function describeDb(url: string): string {
  try {
    const u = new URL(url);
    return `postgres ${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname}`;
  } catch {
    return 'postgres';
  }
}

/** The store on the database of `url` - connects and makes its table; a database that is not there rejects. */
export async function postgresStore(url: string): Promise<SpecStore> {
  const sql = postgres(url, { max: 5, connect_timeout: 10, onnotice: false, connection: { application_name: 'orch-studio' } });
  try {
    await sql`
      create table if not exists orch_spec_file (
        folder     text        not null,
        path       text        not null,
        content    text        not null,
        version    text        not null,
        updated_at timestamptz not null default now(),
        updated_by text,
        primary key (folder, path)
      )`;
  } catch (e) {
    await sql.end({ timeout: 1 }).catch(() => {});
    throw e;
  }
  const current = async (folder: string, path: string): Promise<string | undefined> =>
    (await sql<{ version: string }[]>`select version from orch_spec_file where folder = ${folder} and path = ${path}`)[0]?.version;
  return {
    kind: 'postgres',
    where: describeDb(url),
    read: async (folder, path) => {
      const [row] = await sql<{ content: string; version: string }[]>`select content, version from orch_spec_file where folder = ${folder} and path = ${path}`;
      return row && { text: row.content, version: row.version };
    },
    list: async (folder) => (await sql<{ path: string; version: string }[]>`select path, version from orch_spec_file where folder = ${folder} order by path`)
      .map((r) => ({ path: r.path, version: r.version })),
    write: async (folder, path, text, opts = {}) => {
      const version = versionOf(text);
      const by = opts.by ?? null;
      if (opts.createOnly) {
        const made = await sql`
          insert into orch_spec_file (folder, path, content, version, updated_by) values (${folder}, ${path}, ${text}, ${version}, ${by})
          on conflict (folder, path) do nothing returning version`;
        return made.length ? { ok: true, version } : { ok: false, reason: 'exists', currentVersion: await current(folder, path) };
      }
      if (opts.ifMatch !== undefined) {
        const changed = await sql`
          update orch_spec_file set content = ${text}, version = ${version}, updated_at = now(), updated_by = ${by}
          where folder = ${folder} and path = ${path} and version = ${opts.ifMatch} returning version`;
        if (changed.length) return { ok: true, version };
        const now = await current(folder, path);
        return { ok: false, reason: 'conflict', ...(now === undefined ? {} : { currentVersion: now }) };
      }
      await sql`
        insert into orch_spec_file (folder, path, content, version, updated_by) values (${folder}, ${path}, ${text}, ${version}, ${by})
        on conflict (folder, path) do update set content = excluded.content, version = excluded.version, updated_at = now(), updated_by = excluded.updated_by`;
      return { ok: true, version };
    },
    remove: async (folder, path, opts = {}) => {
      if (opts.ifMatch === undefined) {
        await sql`delete from orch_spec_file where folder = ${folder} and path = ${path}`;
        return { ok: true };
      }
      const gone = await sql`delete from orch_spec_file where folder = ${folder} and path = ${path} and version = ${opts.ifMatch} returning path`;
      if (gone.length) return { ok: true };
      const now = await current(folder, path);
      return now === undefined ? { ok: true } : { ok: false, reason: 'conflict', currentVersion: now };
    },
    close: () => sql.end({ timeout: 5 }),
  };
}
