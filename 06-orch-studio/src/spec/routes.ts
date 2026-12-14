// The spec in the studio over REST (P15, step 6.6) - what the storage «Studio» of orch-spec calls. The studio
// keeps ONE spec (spec/setup.ts: a folder or Postgres); the projects whose configuration says so
// (`"spec": "studio"`) keep theirs in it - every entry names its project, as in a local folder.
//
//   GET    /spec/files?dir=<dir>   `{"files": [{"name", "version"}], "dirs": ["<name>"]}` - what lies in the folder
//                                  `dir` of the spec (none: the root)
//   GET    /spec/file?path=<path>  the text of the file, its version in `ETag`; 404 if it is not there
//   PUT    /spec/file?path=<path>  writes the text of the body: `{"version"}`. `If-Match: "<version>"` only over
//                                  that version, `If-None-Match: *` only if it is new
//   DELETE /spec/file?path=<path>  removes it - `If-Match` as above; a file that is not there is removed
//
// What is refused answers `{"error": "<text for the RE>"}`: 404 the studio keeps no spec (no project with
// `"spec": "studio"`), 400 no path of a file or no text, 409 with `reason` `conflict` (and `currentVersion`)
// or `exists`, 413 too large, 423 the file belongs to a project with an open run - its spec is locked meanwhile.
// With a login (auth.ts) GET asks for the role `spec.view`, PUT and DELETE for `spec.edit`.
import type { Hono } from 'hono';
import { isEntry, ofProject, type SpecFile } from '#core';
import { readBody } from '../ai.ts';
import type { Log } from '../log.ts';
import type { Project } from '../run/project.ts';
import { inDir, specPath, type SpecStore } from './store.ts';

/** One file of a spec - a diagram or a page, some hundred KB at most. */
export const MAX_SPEC_FILE = 8 * 1024 * 1024;

/** The spec the studio keeps: its store, the projects that keep their spec in it, and whether a project has
  * an open run. */
export type SpecAccess = { store: SpecStore; projects: Project[]; openRun: (project: Project) => boolean };

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const refused = (status: number, error: string, more: Record<string, unknown> = {}) => json(status, { error, ...more });
/** `"<version>"` (or `W/"<version>"`) of a header - the version. */
const versionIn = (header: string | undefined): string | undefined => header?.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1') || undefined;

export function specRoutes(app: Hono, spec: SpecAccess | undefined, log: Log, userOf?: (req: Request) => { name: string } | undefined) {
  const off = () => refused(404, 'Im Studio liegt keine Spez (kein Projekt mit "spec": "studio").');
  const fileOf = (c: { req: { query(name: string): string | undefined } }): { spec: SpecAccess; path: string } | Response => {
    if (!spec?.projects.length) return off();
    const path = specPath(c.req.query('path'));
    return path ? { spec, path } : refused(400, 'Die Anfrage nennt keinen Pfad einer Datei (path).');
  };
  /** A defect of the store (the database is away, the disk is full): one line in the log, a 500 that says so. */
  const guarded = async (what: string, run: () => Promise<Response>): Promise<Response> => {
    try {
      return await run();
    } catch (e) {
      log.error(`spec - ${what} failed: ${e instanceof Error ? e.message : String(e)}`);
      return refused(500, 'Der Speicher der Spez im Studio antwortet nicht.');
    }
  };

  /** The project whose open run locks the file - its own entry and what lies next to it, as it is in the
    * store and as it would be with `incoming`. What no entry owns is shared and stays free. */
  const lockedBy = async ({ store, projects, openRun }: SpecAccess, path: string, incoming?: string): Promise<Project | undefined> => {
    const locked = projects.filter(openRun);
    if (!locked.length) return undefined;
    const entries = (await store.list()).filter((e) => isEntry(e.path));
    const now: SpecFile[] = await Promise.all(entries.map(async (e) => ({ path: e.path, text: (await store.read(e.path))?.text })));
    const then: SpecFile[] = incoming === undefined ? now : [...now.filter((f) => f.path !== path), { path, text: incoming }];
    return locked.find((p) => ofProject(now, p.name)(path) || ofProject(then, p.name)(path));
  };
  const lockedAnswer = (project: Project) => refused(423, `Für das Projekt «${project.name}» ist ein Lauf offen – seine Spez ist solange gesperrt.`);

  app.get('/spec/files', (c) => {
    if (!spec?.projects.length) return off();
    const dir = c.req.query('dir') ?? '';
    if (dir && !specPath(dir)) return refused(400, 'Die Anfrage nennt keinen Ordner (dir).');
    return guarded('the list', async () => json(200, inDir(await spec.store.list(), dir)));
  });

  app.get('/spec/file', (c) => {
    const found = fileOf(c);
    if (found instanceof Response) return found;
    return guarded(`reading ${found.path}`, async () => {
      const read = await found.spec.store.read(found.path);
      return read
        ? new Response(read.text, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', etag: `"${read.version}"` } })
        : refused(404, `In der Spez im Studio gibt es «${found.path}» nicht.`);
    });
  });

  app.put('/spec/file', async (c) => {
    const found = fileOf(c);
    if (found instanceof Response) return found;
    const tooLarge = () => refused(413, `Die Datei ist grösser als ${MAX_SPEC_FILE / 1024 / 1024} MB.`);
    if (Number(c.req.header('content-length') ?? 0) > MAX_SPEC_FILE) return tooLarge();
    const bytes = await readBody(c.req.raw, MAX_SPEC_FILE).catch(() => null);
    if (bytes === null) return refused(400, 'Die Anfrage lässt sich nicht lesen.');
    if (bytes === undefined) return tooLarge();
    const text = (() => { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return undefined; } })();
    // a database keeps no NUL in a text - and no file of a spec has one
    if (text === undefined || text.includes('\u0000')) return refused(400, 'Die Datei ist kein Text (UTF-8).');
    return guarded(`writing ${found.path}`, async () => {
      const locked = await lockedBy(found.spec, found.path, text);
      if (locked) return lockedAnswer(locked);
      const written = await found.spec.store.write(found.path, text, {
        ifMatch: versionIn(c.req.header('if-match')),
        createOnly: c.req.header('if-none-match')?.trim() === '*',
        by: userOf?.(c.req.raw)?.name,
      });
      if (written.ok) return json(200, { version: written.version }, { etag: `"${written.version}"` });
      return refused(409, written.reason === 'exists' ? 'Die Datei gibt es schon.' : 'Die Datei wurde inzwischen geändert.',
        { reason: written.reason, ...(written.currentVersion === undefined ? {} : { currentVersion: written.currentVersion }) });
    });
  });

  app.delete('/spec/file', (c) => {
    const found = fileOf(c);
    if (found instanceof Response) return found;
    return guarded(`removing ${found.path}`, async () => {
      const locked = await lockedBy(found.spec, found.path);
      if (locked) return lockedAnswer(locked);
      const removed = await found.spec.store.remove(found.path, { ifMatch: versionIn(c.req.header('if-match')) });
      return removed.ok ? json(200, {}) : refused(409, 'Die Datei wurde inzwischen geändert.', { reason: removed.reason, currentVersion: removed.currentVersion });
    });
  });
}
