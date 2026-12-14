// The spec in the studio (P15, step 6.6): the one spec of the studio - its store, files and Postgres with
// STUDIO_TEST_DB_URL - and its routes without a port (app.request), with the lock of an open run.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import postgres from 'postgres';
import { studioApp } from '../src/app.ts';
import { memoryLog } from '../src/log.ts';
import type { Project } from '../src/run/project.ts';
import { inStudio, parseProject } from '../src/run/project.ts';
import { pathsOf, writeJson } from '../src/run/status.ts';
import { siteOf } from '../src/site.ts';
import { describeDb, postgresStore } from '../src/spec/postgres.ts';
import { MAX_SPEC_FILE } from '../src/spec/routes.ts';
import { specPlaceFromEnv, specStoreFromEnv } from '../src/spec/setup.ts';
import { fileStore, inDir, specPath, type SpecStore } from '../src/spec/store.ts';
import { fixture } from './runFixture.ts';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const tmp = () => mkdtempSync(join(tmpdir(), 'spec-'));
const files = (dir: string, all: Record<string, string>) => Object.entries(all).forEach(([path, text]) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
});

test('specPath - a path of a file in the spec, nothing that leaves it or is hidden', () => {
  assert.deepEqual(['config/model.json', 'processes/a b/x.dmn', 'model.json', 'a.b/c'].map(specPath), ['config/model.json', 'processes/a b/x.dmn', 'model.json', 'a.b/c']);
  assert.deepEqual(['', undefined, '/etc/passwd', '../x', 'a/../b', 'a//b', 'a/./b', 'a\\b', 'a/', ' a', 'a\u0000b', 'x'.repeat(513), '.git/config', 'a/.DS_Store', '.tmp-1']
    .map(specPath), Array(15).fill(undefined));
});

test('inDir - the files of a folder and the names of its folders', () => {
  const entries = [{ path: 'model.json', version: '1' }, { path: 'processes/a.json', version: '2' }, { path: 'processes/a/x.dmn', version: '3' }, { path: 'processes/b.json', version: '4' }];
  assert.deepEqual(inDir(entries, ''), { files: [{ name: 'model.json', version: '1' }], dirs: ['processes'] });
  assert.deepEqual(inDir(entries, 'processes'), { files: [{ name: 'a.json', version: '2' }, { name: 'b.json', version: '4' }], dirs: ['a'] });
  assert.deepEqual(inDir(entries, 'pages'), { files: [], dirs: [] });
  // a row of the database with a hidden part is no part of the spec - as in files, where `walk` skips it
  assert.deepEqual(inDir([...entries, { path: '.foo/x.json', version: '5' }, { path: 'processes/.DS_Store', version: '6' }], 'processes').files.map((f) => f.name), ['a.json', 'b.json']);
  assert.deepEqual(inDir([...entries, { path: '.foo/x.json', version: '5' }], '').dirs, ['processes']);
  // `process` is no folder of `processes/…`
  assert.deepEqual(inDir(entries, 'process'), { files: [], dirs: [] });
});

test('a project keeps its spec in the studio with "spec": "studio" - where is a setting of the studio', () => {
  const project = (spec?: unknown) => parseProject({ name: 'app', repo: 'git@host:company.git', commands: { deploy: 'true' }, ...(spec === undefined ? {} : { spec }) });
  assert.equal((project() as Project).specInStudio, undefined);
  assert.equal((project('studio') as Project).specInStudio, true);
  for (const wrong of ['sharepoint', {}, { folder: 'bank' }, true])
    assert.equal(project(wrong), 'the spec of the project «app» is not "studio" - the studio keeps one spec for all its projects (STUDIO_SPEC_STORE_DIR or STUDIO_DB_URL)');
  const a = project('studio') as Project;
  const b = { ...a, name: 'other' };
  assert.deepEqual(inStudio([a, project() as Project, b]), [a, b]);
});

test('where the spec of the studio lives - a folder, the database, or the workspace', async () => {
  const dir = tmp();
  try {
    assert.deepEqual(specPlaceFromEnv({}, '/ws'), { kind: 'files', dir: '/ws/_spec' });
    assert.deepEqual(specPlaceFromEnv({ STUDIO_SPEC_STORE_DIR: ` ${dir} ` }, '/ws'), { kind: 'files', dir, named: true });
    // relative to where the studio starts - e.g. the spec folder of a repo
    mkdirSync(join(dir, 'bank/spec'), { recursive: true });
    assert.deepEqual(specPlaceFromEnv({ STUDIO_SPEC_STORE_DIR: 'bank/spec' }, '/ws', dir), { kind: 'files', dir: join(dir, 'bank/spec'), named: true });
    assert.deepEqual(specPlaceFromEnv({ STUDIO_DB_URL: 'postgres://db/orch', STUDIO_SPEC_STORE_DIR: ' ' }, '/ws'), { kind: 'postgres', url: 'postgres://db/orch' });
    assert.throws(() => specPlaceFromEnv({ STUDIO_SPEC_STORE_DIR: join(dir, 'nope') }, '/ws'), { message: `STUDIO_SPEC_STORE_DIR is no folder: «${join(dir, 'nope')}»` });
    assert.throws(() => specPlaceFromEnv({ STUDIO_DB_URL: 'postgres://db/orch', STUDIO_SPEC_STORE_DIR: dir }, '/ws'),
      { message: 'STUDIO_DB_URL and STUDIO_SPEC_STORE_DIR are both set - the studio keeps its one spec in one place' });

    // a store only for a project that keeps its spec in the studio
    const f = fixture({ spec: 'studio' });
    try {
      const store = await specStoreFromEnv({ STUDIO_SPEC_STORE_DIR: dir }, { projects: [f.project], deps: f.deps });
      assert.equal(store?.where, `files in ${dir}`);
      assert.equal(await specStoreFromEnv({ STUDIO_SPEC_STORE_DIR: dir }, { projects: [{ ...f.project, specInStudio: undefined }], deps: f.deps }), undefined);
      assert.equal(await specStoreFromEnv({}, undefined), undefined);
      // wrong settings end the start also when no project keeps its spec in the studio
      await assert.rejects(specStoreFromEnv({ STUDIO_SPEC_STORE_DIR: join(dir, 'nope') }, undefined), /STUDIO_SPEC_STORE_DIR is no folder/);
      await assert.rejects(specStoreFromEnv({ STUDIO_DB_URL: 'postgres://db/orch', STUDIO_SPEC_STORE_DIR: dir }, { projects: [], deps: f.deps }), /are both set/);
      // projects from Git (step 6.8): a found one may keep its spec in the studio later - the store is there
      const found = await specStoreFromEnv({ STUDIO_SPEC_STORE_DIR: dir }, { projects: [], deps: f.deps, refresh: async () => [] });
      assert.equal(found?.where, `files in ${dir}`);
    } finally {
      f.done();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** What every store does - the same for files and for the database. */
async function contract(store: SpecStore) {
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.read('config/model.json'), undefined);
  // a file that is not there is removed
  assert.deepEqual(await store.remove('config/model.json'), { ok: true });

  const first = await store.write('config/model.json', '{"v":1}\n', { by: 'Rita RE' });
  assert.ok(first.ok);
  assert.deepEqual(await store.read('config/model.json'), { text: '{"v":1}\n', version: first.version });
  await store.write('processes/a.json', '{}');
  await store.write('processes/a/rule.dmn', '<dmn/>');
  assert.deepEqual((await store.list()).map((e) => e.path), ['config/model.json', 'processes/a.json', 'processes/a/rule.dmn']);
  assert.equal((await store.list())[0]!.version, first.version);

  // only if it is new
  const again = await store.write('config/model.json', 'x', { createOnly: true });
  assert.deepEqual(again, { ok: false, reason: 'exists', currentVersion: first.version });
  assert.ok((await store.write('config/new.json', 'x', { createOnly: true })).ok);
  // «only if it is new» with a version next to it: the version says nothing
  assert.ok((await store.write('config/both.json', 'x', { createOnly: true, ifMatch: first.version })).ok);
  assert.deepEqual(await store.write('config/both.json', 'y', { createOnly: true, ifMatch: first.version }).then((w) => [w.ok, w.ok ? '' : w.reason]), [false, 'exists']);
  assert.deepEqual(await store.remove('config/both.json'), { ok: true });

  // only over the version read
  const second = await store.write('config/model.json', '{"v":22}\n', { ifMatch: first.version });
  assert.ok(second.ok);
  assert.notEqual(second.version, first.version);
  assert.deepEqual(await store.write('config/model.json', '{"v":333}\n', { ifMatch: first.version }), { ok: false, reason: 'conflict', currentVersion: second.version });
  assert.equal((await store.read('config/model.json'))!.text, '{"v":22}\n');
  // two write over the same version at once, with the same size: one wins, the other has a conflict
  const race = await Promise.all(['{"v":44}\n', '{"v":55}\n'].map((t) => store.write('config/model.json', t, { ifMatch: second.version })));
  assert.deepEqual(race.map((w) => w.ok).sort(), [false, true]);
  const won = race.find((w) => w.ok)!;
  assert.deepEqual(race.find((w) => !w.ok), { ok: false, reason: 'conflict', currentVersion: won.version });
  const third = await store.write('config/model.json', '{"v":22}\n', { ifMatch: won.version });
  assert.ok(third.ok);
  // a file that is gone meanwhile is a conflict too
  assert.deepEqual(await store.write('config/gone.json', 'x', { ifMatch: first.version }), { ok: false, reason: 'conflict' });

  assert.deepEqual(await store.remove('config/model.json', { ifMatch: first.version }), { ok: false, reason: 'conflict', currentVersion: third.version });
  assert.deepEqual(await store.remove('config/model.json', { ifMatch: third.version }), { ok: true });
  assert.equal(await store.read('config/model.json'), undefined);
  assert.deepEqual(await store.remove('processes/a.json'), { ok: true });
  assert.deepEqual((await store.list()).map((e) => e.path), ['config/new.json', 'processes/a/rule.dmn']);
  // umlauts and what a JSON has
  const text = '{"name": "Müller «Zürich» \\u00e9 \u{1F600}"}\n';
  await store.write('pages/über uns.json', text);
  assert.equal((await store.read('pages/über uns.json'))!.text, text);
}

test('the store in files - read, write, list, remove; conflicts by version', async () => {
  const dir = tmp();
  try {
    const store = fileStore(dir);
    assert.deepEqual([store.kind, store.where], ['files', `files in ${dir}`]);
    await contract(store);
    // two writes of the same size right after each other still differ in their version
    const a = await store.write('x.json', 'aaaa');
    const b = await store.write('x.json', 'bbbb');
    assert.ok(a.ok && b.ok && a.version !== b.version);
    // a folder where a file is expected is no file
    assert.equal(await store.read('processes'), undefined);
    // nothing half-written stays behind, and no hidden file shows
    assert.deepEqual((await store.list()).map((e) => e.path), ['config/new.json', 'pages/über uns.json', 'processes/a/rule.dmn', 'x.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the store in files on the spec folder of a repo as it is - its files are the spec, hidden ones are not', async () => {
  const repo = tmp();
  try {
    const dir = join(repo, 'spec');
    files(repo, { '.git/config': '[core]', 'README.md': '# repo' });
    files(dir, { 'config/model.json': '{"company":"bank"}', 'processes/order.json': '{"project":"app"}', 'processes/order.bpmn': '<bpmn/>', '.DS_Store': 'x', 'pages/.hidden/a.json': '{}' });
    const store = fileStore(dir);
    assert.deepEqual((await store.list()).map((e) => e.path), ['config/model.json', 'processes/order.bpmn', 'processes/order.json']);
    assert.equal((await store.read('config/model.json'))?.text, '{"company":"bank"}');
    assert.ok((await store.write('processes/order.json', '{"project":"app","v":2}')).ok);
    assert.equal((await store.read('processes/order.json'))?.text, '{"project":"app","v":2}');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('the store in files - links are no part of the spec, a failed write leaves nothing, a named folder that is gone is a defect', async () => {
  const root = tmp();
  try {
    const dir = join(root, 'spec');
    files(dir, { 'config/model.json': '{}' });
    files(root, { 'outside/secret.txt': 'secret', 'outside/sub/a.json': '{}' });
    symlinkSync(join(root, 'outside/secret.txt'), join(dir, 'config/link.json'));
    symlinkSync(join(root, 'outside'), join(dir, 'pages'));
    const store = fileStore(dir, { named: true });
    // a link - to a file or to a folder - is not listed, not read, not written through, not removed
    assert.deepEqual((await store.list()).map((e) => e.path), ['config/model.json']);
    assert.equal(await store.read('config/link.json'), undefined);
    assert.equal(await store.read('pages/sub/a.json'), undefined);
    await assert.rejects(store.write('config/link.json', 'x'), /leads through a link/);
    await assert.rejects(store.write('pages/sub/b.json', '{}'), /leads through a link/);
    await assert.rejects(store.remove('pages/sub/a.json'), /leads through a link/);
    assert.equal(readFileSync(join(root, 'outside/secret.txt'), 'utf8'), 'secret');
    assert.deepEqual(readdirSync(join(root, 'outside/sub')), ['a.json']);

    // a write that fails (here: a folder that is not empty where the file goes) leaves no hidden half file
    files(dir, { 'processes/x.json/inner.json': '{}' });
    await assert.rejects(store.write('processes/x.json', '{}'));
    assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('.tmp-')), []);

    // the folder of the setting is gone: a defect, not an empty spec that invites to fill it anew
    rmSync(dir, { recursive: true, force: true });
    await assert.rejects(store.list(), { message: `the folder of the spec is gone: «${dir}» (STUDIO_SPEC_STORE_DIR)` });
    await assert.rejects(store.write('config/model.json', '{}'), /is gone/);
    assert.equal(existsSync(dir), false);
    // the folder of the workspace is made with the first file
    const ws = fileStore(join(root, '_spec'));
    assert.deepEqual(await ws.list(), []);
    assert.ok((await ws.write('config/model.json', '{}')).ok);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the database in the log - without user and password', () => {
  assert.equal(describeDb('postgres://studio:geheim@db.bank.example:5433/orch?sslmode=require'), 'postgres db.bank.example:5433/orch');
  assert.equal(describeDb('postgres://studio@localhost/orch'), 'postgres localhost/orch');
  assert.equal(describeDb('not a url'), 'postgres');
});

const DB = process.env.STUDIO_TEST_DB_URL?.trim();

/** A schema of its own for a test - the database may be one that is used - and the URL that works in it. */
async function inSchema(run: (url: string, sql: postgres.Sql) => Promise<void>): Promise<void> {
  const sql = postgres(DB!, { max: 1, onnotice: () => {} });
  const schema = `orch_spec_test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    await sql`create schema ${sql(schema)}`;
    const url = new URL(DB!);
    url.searchParams.set('search_path', schema);
    await run(url.toString(), sql);
  } finally {
    await sql`drop schema if exists ${sql(schema)} cascade`;
    await sql.end({ timeout: 5 });
  }
}

test('the store in Postgres - the same contract (STUDIO_TEST_DB_URL)', { skip: DB ? false : 'no STUDIO_TEST_DB_URL' }, () => inSchema(async (url) => {
  const store = await postgresStore(url);
  try {
    assert.equal(store.kind, 'postgres');
    await contract(store);
    // a search_path without a schema that exists: no place for the table - refused, not a silent skip
    const none = new URL(url);
    none.searchParams.set('search_path', 'orch_spec_test_not_there');
    await assert.rejects(postgresStore(none.toString()), /has no schema for the table orch_spec_file/);
    // a second studio on the same database: the table is there, the files too
    const second = await postgresStore(url);
    try {
      assert.deepEqual((await second.list()).map((e) => e.path), ['config/new.json', 'pages/über uns.json', 'processes/a/rule.dmn']);
    } finally {
      await second.close();
    }
  } finally {
    await store.close();
  }
}));

test('the store in Postgres - a table of an older studio (a spec per folder): empty it is made anew, with rows the start is refused', { skip: DB ? false : 'no STUDIO_TEST_DB_URL' }, () => inSchema(async (url) => {
  const old = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const make = () => old`create table orch_spec_file (folder text not null, path text not null, content text not null, version text not null,
      updated_at timestamptz not null default now(), updated_by text, primary key (folder, path))`;
    await make();
    await old`insert into orch_spec_file (folder, path, content, version) values ('bank', 'config/model.json', '{}', 'v1')`;
    await assert.rejects(postgresStore(url), {
      message: 'the table orch_spec_file is of an older studio (a spec per folder, column «folder») and has 1 rows - '
        + 'rename it (alter table orch_spec_file rename to orch_spec_file_old) or drop it; the studio then makes its table for one spec',
    });
    // nothing lost
    assert.deepEqual([...await old`select folder, path from orch_spec_file`], [{ folder: 'bank', path: 'config/model.json' }]);

    await old`delete from orch_spec_file`;
    const store = await postgresStore(url);
    try {
      assert.deepEqual(await store.list(), []);
      assert.ok((await store.write('config/model.json', '{}')).ok);
      const columns = await old<{ column_name: string }[]>`
        select column_name from information_schema.columns where table_schema = current_schema() and table_name = 'orch_spec_file' order by ordinal_position`;
      assert.deepEqual(columns.map((c) => c.column_name), ['path', 'content', 'version', 'updated_at', 'updated_by']);
    } finally {
      await store.close();
    }

    // studios that start at once on the empty older table: one makes the new table, none drops it again
    await old`drop table orch_spec_file`;
    await make();
    // the older table held by someone else: all starts are under way before one of them may change it
    const holder = postgres(url, { max: 1, onnotice: () => {} });
    const starting = await holder.begin(async (tx) => {
      await tx`lock table orch_spec_file in access exclusive mode`;
      const all = [1, 2, 3, 4].map(() => postgresStore(url).then((s) => ({ s }), (e: unknown) => ({ e })));
      await new Promise((r) => setTimeout(r, 300));
      return all;
    });
    await holder.end({ timeout: 5 });
    const started = await Promise.all(starting);
    assert.deepEqual(started.map((r) => ('e' in r ? String(r.e) : 'ok')), ['ok', 'ok', 'ok', 'ok']);
    const stores = started.map((r) => (r as { s: SpecStore }).s);
    try {
      assert.ok((await stores[0]!.write('config/model.json', '{}')).ok);
      const late = await postgresStore(url);
      await late.close();
      for (const s of stores) assert.deepEqual((await s.list()).map((f) => f.path), ['config/model.json']);
    } finally {
      await Promise.all(stores.map((s) => s.close()));
    }
  } finally {
    await old.end({ timeout: 5 });
  }
}));

/** The studio with the project of a fixture, its spec in the studio - shared with a second project `other`,
  * a store in files. */
function studio() {
  const f = fixture({ spec: 'studio' });
  const other: Project = { ...f.project, name: 'other' };
  const log = memoryLog();
  const store = fileStore(join(f.deps.workspace, '_spec'));
  const app = studioApp({ site: siteOf([]), skills: [], log, platform: { projects: [f.project, other], deps: f.deps }, specStore: store });
  return { f, app, log, store, other };
}
const put = (path: string, text: string | Uint8Array, headers: Record<string, string> = {}) =>
  new Request(`http://studio/spec/file?path=${encodeURIComponent(path)}`, { method: 'PUT', body: text, headers });
const del = (path: string, headers: Record<string, string> = {}) => new Request(`http://studio/spec/file?path=${encodeURIComponent(path)}`, { method: 'DELETE', headers });
const answer = async (r: Response) => [r.status, await r.json()] as [number, Json];

test('the routes of the spec - read, write with the version, list, remove', async () => {
  const { f, app } = studio();
  try {
    // orch-spec learns that the studio keeps a spec, and for which projects
    const config = (await (await app.request('/platform/config')).json()) as Json;
    assert.deepEqual(config.studioSpec, { projects: ['app', 'other'] });
    assert.deepEqual(config.projects.map((p: Json) => Object.keys(p)), [['name', 'testUrl', 'handOver'], ['name', 'testUrl', 'handOver']]);
    assert.deepEqual(await answer(await app.request('/spec/files')), [200, { files: [], dirs: [] }]);
    assert.deepEqual(await answer(await app.request('/spec/file?path=config/model.json')), [404, { error: 'In der Spez im Studio gibt es «config/model.json» nicht.' }]);

    const written = await app.request(put('config/model.json', '{"v":1}\n'));
    const { version } = (await written.json()) as Json;
    assert.deepEqual([written.status, written.headers.get('etag')], [200, `"${version}"`]);
    const read = await app.request('/spec/file?path=config/model.json');
    assert.deepEqual([read.status, read.headers.get('etag'), read.headers.get('content-type'), read.headers.get('cache-control'), await read.text()],
      [200, `"${version}"`, 'text/plain; charset=utf-8', 'no-store', '{"v":1}\n']);
    await app.request(put('processes/a/rule.dmn', '<dmn/>'));
    assert.deepEqual(await answer(await app.request('/spec/files')), [200, { files: [], dirs: ['config', 'processes'] }]);
    assert.deepEqual(await answer(await app.request('/spec/files?dir=config')), [200, { files: [{ name: 'model.json', version }], dirs: [] }]);
    assert.deepEqual((await answer(await app.request('/spec/files?dir=processes')))[1].dirs, ['a']);

    // only if it is new, only over the version read
    assert.deepEqual(await answer(await app.request(put('config/model.json', 'x', { 'if-none-match': '*' }))), [409, { error: 'Die Datei gibt es schon.', reason: 'exists', currentVersion: version }]);
    const next = (await (await app.request(put('config/model.json', '{"v":22}\n', { 'if-match': `"${version}"` }))).json()) as Json;
    assert.notEqual(next.version, version);
    assert.deepEqual(await answer(await app.request(put('config/model.json', '{"v":333}\n', { 'if-match': `"${version}"` }))),
      [409, { error: 'Die Datei wurde inzwischen geändert.', reason: 'conflict', currentVersion: next.version }]);
    assert.deepEqual(await answer(await app.request(del('config/model.json', { 'if-match': `"${version}"` }))),
      [409, { error: 'Die Datei wurde inzwischen geändert.', reason: 'conflict', currentVersion: next.version }]);
    assert.deepEqual(await answer(await app.request(del('config/model.json', { 'if-match': `"${next.version}"` }))), [200, {}]);
    assert.deepEqual(await answer(await app.request(del('config/model.json'))), [200, {}]);
    assert.equal((await app.request('/spec/file?path=config/model.json')).status, 404);
  } finally {
    f.done();
  }
});

test('the routes of the spec - what is refused: no spec, no path, no text, too large', async () => {
  const { f, app } = studio();
  try {
    assert.deepEqual(await answer(await app.request('/spec/files?dir=../x')), [400, { error: 'Die Anfrage nennt keinen Ordner (dir).' }]);
    for (const path of ['', '../../etc/passwd', '/etc/passwd', 'a//b', 'a\\b', '.git/config'])
      assert.deepEqual([path, ...(await answer(await app.request(put(path, 'x'))))], [path, 400, { error: 'Die Anfrage nennt keinen Pfad einer Datei (path).' }]);
    assert.equal((await app.request('/spec/file')).status, 400);
    assert.equal((await app.request(del('../x'))).status, 400);
    assert.deepEqual(await answer(await app.request(put('logo.png', new Uint8Array([0xff, 0xd8, 0xff])))), [400, { error: 'Die Datei ist kein Text (UTF-8).' }]);
    assert.deepEqual(await answer(await app.request(put('nul.json', 'a\u0000b'))), [400, { error: 'Die Datei ist kein Text (UTF-8).' }]);
    assert.deepEqual(await answer(await app.request(put('big.json', 'x'.repeat(MAX_SPEC_FILE + 1)))), [413, { error: 'Die Datei ist grösser als 8 MB.' }]);
    // nothing of it was written
    assert.deepEqual(await answer(await app.request('/spec/files')), [200, { files: [], dirs: [] }]);

    // no project keeps its spec in the studio: the routes are off
    const off = studioApp({ site: siteOf([]), skills: [], log: memoryLog(), platform: { projects: [{ ...f.project, specInStudio: undefined }], deps: f.deps } });
    assert.deepEqual(await answer(await off.request('/spec/files')), [404, { error: 'Im Studio liegt keine Spez (kein Projekt mit "spec": "studio").' }]);
    assert.equal((await off.request(put('config/model.json', 'x'))).status, 404);

    // projects from Git (step 6.8): the routes go by the projects as they are now
    const now: { list: Project[] } = { list: [] };
    const found = studioApp({ site: siteOf([]), skills: [], log: memoryLog(), platform: { get projects() { return now.list; }, deps: f.deps, refresh: async () => [] }, specStore: fileStore(join(f.deps.workspace, '_spec')) });
    assert.equal((await found.request('/spec/files')).status, 404);
    assert.equal(((await answer(await found.request('/platform/config')))[1] as { studioSpec?: unknown }).studioSpec, undefined);
    now.list = [f.project];
    assert.deepEqual(await answer(await found.request('/spec/files')), [200, { files: [], dirs: [] }]);
    // orch-spec learns of it without a restart of the studio
    assert.deepEqual(((await answer(await found.request('/platform/config')))[1] as { studioSpec?: unknown }).studioSpec, { projects: ['app'] });
  } finally {
    f.done();
  }
});

test('an open run locks the spec of its project in the studio - the other project and what is shared stay free', async () => {
  const { f, app, other } = studio();
  try {
    const entry = (project: string) => JSON.stringify({ project });
    await app.request(put('processes/order.json', entry('app')));
    await app.request(put('processes/order.bpmn', '<bpmn/>'));
    await app.request(put('processes/order-v2.json', entry('other')));
    await app.request(put('pages/start.json', JSON.stringify({ spec: { project: 'app' } })));
    await app.request(put('config/model.json', '{}'));

    const status = { runId: '20261118-0900', kind: 'test', project: 'app', state: 'waiting', pid: process.pid, steps: [], step: null };
    writeJson(pathsOf(f.deps.workspace, f.project).status, status);
    const locked = [423, { error: 'Für das Projekt «app» ist ein Lauf offen – seine Spez ist solange gesperrt.' }];
    // its entries and what lies next to them - also a new file of it
    for (const path of ['processes/order.json', 'processes/order.bpmn', 'processes/order/rule.dmn', 'processes/order.audit.jsonl', 'pages/start.json'])
      assert.deepEqual([path, ...(await answer(await app.request(put(path, '{}'))))], [path, ...locked]);
    assert.deepEqual(await answer(await app.request(del('processes/order.bpmn'))), locked);
    // a new entry of the project, and one that would become its
    assert.deepEqual(await answer(await app.request(put('processes/new.json', entry('app')))), locked);
    assert.deepEqual(await answer(await app.request(put('processes/order-v2.json', entry('app')))), locked);
    // the other project, what is shared, and reading
    assert.equal((await app.request(put('processes/order-v2.json', entry('other')))).status, 200);
    assert.equal((await app.request(put('processes/order-v2.bpmn', '<bpmn/>'))).status, 200);
    assert.equal((await app.request(put('config/model.json', '{"v":2}'))).status, 200);
    assert.equal((await app.request('/spec/file?path=processes/order.json')).status, 200);
    assert.equal(await (await app.request('/spec/file?path=processes/order.bpmn')).text(), '<bpmn/>');

    // a run of the other project locks that one
    writeJson(pathsOf(f.deps.workspace, other).status, { ...status, project: 'other', state: 'running' });
    assert.equal((await answer(await app.request(put('processes/order-v2.json', entry('other')))))[1].error, 'Für das Projekt «other» ist ein Lauf offen – seine Spez ist solange gesperrt.');

    // the run is done: free again
    writeJson(pathsOf(f.deps.workspace, f.project).status, { ...status, state: 'ok' });
    assert.equal((await app.request(put('processes/order.json', entry('app')))).status, 200);
    assert.equal((await app.request(del('processes/order.bpmn'))).status, 200);
  } finally {
    f.done();
  }
});

test('a store that does not answer - one line in the log, a 500 that says so', async () => {
  const f = fixture({ spec: 'studio' });
  try {
    const log = memoryLog();
    const down = (): never => { throw new Error('connect ECONNREFUSED 127.0.0.1:5432'); };
    const store: SpecStore = { kind: 'postgres', where: 'postgres db/orch', read: down, list: down, write: down, remove: down, close: async () => undefined };
    const app = studioApp({ site: siteOf([]), skills: [], log, platform: { projects: [f.project], deps: f.deps }, specStore: store });
    const broken = [500, { error: 'Der Speicher der Spez im Studio antwortet nicht.' }];
    assert.deepEqual(await answer(await app.request('/spec/files')), broken);
    assert.deepEqual(await answer(await app.request('/spec/file?path=a.json')), broken);
    assert.deepEqual(await answer(await app.request(new Request('http://studio/spec/file?path=a.json', { method: 'PUT', body: 'x' }))), broken);
    assert.deepEqual(await answer(await app.request(new Request('http://studio/spec/file?path=a.json', { method: 'DELETE' }))), broken);
    assert.deepEqual(log.lines, [
      'ERROR spec - the list failed: connect ECONNREFUSED 127.0.0.1:5432',
      'ERROR spec - reading a.json failed: connect ECONNREFUSED 127.0.0.1:5432',
      'ERROR spec - writing a.json failed: connect ECONNREFUSED 127.0.0.1:5432',
      'ERROR spec - removing a.json failed: connect ECONNREFUSED 127.0.0.1:5432',
    ]);
  } finally {
    f.done();
  }
});
