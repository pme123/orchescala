// The spec in Postgres (`STUDIO_DB_URL`, P15): one table, a row per file of the one spec of the studio -
// `orch_spec_file` (key `path`), made at the start if it is not there. The version of a file is the hash of
// its text: who writes with the version they read changes the row only if it still has that text - one
// statement, so two studios on one database do not write over each other.
//
// A table of an older studio still has a column `folder` (a spec per folder): empty, it is made anew; with
// rows the studio does not start - it never drops files of a spec without a word.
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

/** The table of the spec - in the schema of the connection (`search_path`). */
async function prepare(sql: postgres.Sql): Promise<void> {
  await sql.begin(async (tx) => {
    // one studio at a time looks at the table and changes it - two that start at once would otherwise both
    // see the older table, and the second would drop the new one the first made (and maybe wrote to).
    // The lock ends with the transaction; per schema, as the table is
    // a studio of the older kind that still writes holds the table: the start ends instead of waiting for ever
    await tx`set local lock_timeout = '15s'`;
    const [schema] = await tx<{ s: string | null }[]>`select current_schema() as s`;
    if (!schema?.s) throw new Error('the database has no schema for the table orch_spec_file - the search_path of STUDIO_DB_URL names none that exists');
    await tx`select pg_advisory_xact_lock(hashtext(${schema.s} || '.orch_spec_file'))`;
    const [old] = await tx<{ n: number }[]>`
      select count(*)::int as n from information_schema.columns
      where table_schema = current_schema() and table_name = 'orch_spec_file' and column_name = 'folder'`;
    if (old!.n > 0) {
      // nobody writes meanwhile - e.g. a studio of the older kind that still runs
      await tx`lock table orch_spec_file in access exclusive mode`;
      const [rows] = await tx<{ n: number }[]>`select count(*)::int as n from orch_spec_file`;
      if (rows!.n > 0)
        throw new Error(`the table orch_spec_file is of an older studio (a spec per folder, column «folder») and has ${rows!.n} rows - `
          + 'rename it (alter table orch_spec_file rename to orch_spec_file_old) or drop it; the studio then makes its table for one spec');
      await tx`drop table orch_spec_file`;
    }
    await tx`
      create table if not exists orch_spec_file (
        path       text        primary key,
        content    text        not null,
        version    text        not null,
        updated_at timestamptz not null default now(),
        updated_by text
      )`;
  });
}

/** The store on the database of `url` - connects and makes its table; a database that is not there, or a
  * table of an older studio with rows, rejects. */
export async function postgresStore(url: string): Promise<SpecStore> {
  const sql = postgres(url, { max: 5, connect_timeout: 10, onnotice: false, connection: { application_name: 'orch-studio' } });
  try {
    await prepare(sql);
  } catch (e) {
    await sql.end({ timeout: 1 }).catch(() => {});
    throw e;
  }
  const current = async (path: string): Promise<string | undefined> =>
    (await sql<{ version: string }[]>`select version from orch_spec_file where path = ${path}`)[0]?.version;
  return {
    kind: 'postgres',
    where: describeDb(url),
    read: async (path) => {
      const [row] = await sql<{ content: string; version: string }[]>`select content, version from orch_spec_file where path = ${path}`;
      return row && { text: row.content, version: row.version };
    },
    list: async () => (await sql<{ path: string; version: string }[]>`select path, version from orch_spec_file order by path`)
      .map((r) => ({ path: r.path, version: r.version })),
    write: async (path, text, opts = {}) => {
      const version = versionOf(text);
      const by = opts.by ?? null;
      if (opts.createOnly) {
        const made = await sql`
          insert into orch_spec_file (path, content, version, updated_by) values (${path}, ${text}, ${version}, ${by})
          on conflict (path) do nothing returning version`;
        return made.length ? { ok: true, version } : { ok: false, reason: 'exists', currentVersion: await current(path) };
      }
      if (opts.ifMatch !== undefined) {
        const changed = await sql`
          update orch_spec_file set content = ${text}, version = ${version}, updated_at = now(), updated_by = ${by}
          where path = ${path} and version = ${opts.ifMatch} returning version`;
        if (changed.length) return { ok: true, version };
        const now = await current(path);
        return { ok: false, reason: 'conflict', ...(now === undefined ? {} : { currentVersion: now }) };
      }
      await sql`
        insert into orch_spec_file (path, content, version, updated_by) values (${path}, ${text}, ${version}, ${by})
        on conflict (path) do update set content = excluded.content, version = excluded.version, updated_at = now(), updated_by = excluded.updated_by`;
      return { ok: true, version };
    },
    remove: async (path, opts = {}) => {
      if (opts.ifMatch === undefined) {
        await sql`delete from orch_spec_file where path = ${path}`;
        return { ok: true };
      }
      const gone = await sql`delete from orch_spec_file where path = ${path} and version = ${opts.ifMatch} returning path`;
      if (gone.length) return { ok: true };
      const now = await current(path);
      return now === undefined ? { ok: true } : { ok: false, reason: 'conflict', currentVersion: now };
    },
    close: () => sql.end({ timeout: 5 }),
  };
}
