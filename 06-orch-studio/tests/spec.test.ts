// The spec in the studio (P15, step 6.6): the store - files, and Postgres with STUDIO_TEST_DB_URL - and
// its routes without a port (app.request), with the lock of an open run.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { studioApp } from '../src/app.ts';
import { memoryLog } from '../src/log.ts';
import type { Project } from '../src/run/project.ts';
import { parseProject } from '../src/run/project.ts';
import { pathsOf, writeJson } from '../src/run/status.ts';
import { siteOf } from '../src/site.ts';
import { describeDb, postgresStore } from '../src/spec/postgres.ts';
import { MAX_SPEC_FILE, specFolders } from '../src/spec/routes.ts';
import { fileStore, inDir, specPath, type SpecStore } from '../src/spec/store.ts';
import { fixture } from './runFixture.ts';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const tmp = () => mkdtempSync(join(tmpdir(), 'spec-'));

test('specPath - a path of a file in the folder, nothing that leaves it', () => {
  assert.deepEqual(['config/model.json', 'processes/a b/x.dmn', 'model.json'].map(specPath), ['config/model.json', 'processes/a b/x.dmn', 'model.json']);
  assert.deepEqual(['', undefined, '/etc/passwd', '../x', 'a/../b', 'a//b', 'a/./b', 'a\\b', 'a/', ' a', 'a\u0000b', 'x'.repeat(513)].map(specPath), Array(12).fill(undefined));
});

test('inDir - the files of a folder and the names of its folders', () => {
  const entries = [{ path: 'model.json', version: '1' }, { path: 'processes/a.json', version: '2' }, { path: 'processes/a/x.dmn', version: '3' }, { path: 'processes/b.json', version: '4' }];
  assert.deepEqual(inDir(entries, ''), { files: [{ name: 'model.json', version: '1' }], dirs: ['processes'] });
  assert.deepEqual(inDir(entries, 'processes'), { files: [{ name: 'a.json', version: '2' }, { name: 'b.json', version: '4' }], dirs: ['a'] });
  assert.deepEqual(inDir(entries, 'pages'), { files: [], dirs: [] });
  // `process` is no folder of `processes/…`
  assert.deepEqual(inDir(entries, 'process'), { files: [], dirs: [] });
});

test('the project names where its spec is - "studio": its own folder, or one it shares', () => {
  const project = (spec?: unknown) => parseProject({ name: 'app', repo: 'git@host:company.git', commands: { deploy: 'true' }, ...(spec === undefined ? {} : { spec }) });
  assert.equal((project() as Project).specFolder, undefined);
  assert.equal((project('studio') as Project).specFolder, 'app');
  assert.equal((project({ folder: 'bank' }) as Project).specFolder, 'bank');
  for (const wrong of ['sharepoint', {}, { folder: '../x' }, { folder: 'Bank' }, true])
    assert.match(project(wrong) as string, /^the spec of the project «app» is not "studio" or \{"folder": "<name>"\}/);
  const a = { ...(project('studio') as Project) };
  const b = { ...(project({ folder: 'app' }) as Project), name: 'other' };
  assert.deepEqual([...specFolders([a, b, project() as Project])], [['app', [a, b]]]);
});

/** What every store does - the same for files and for the database. */
async function contract(store: SpecStore, folder: string) {
  assert.deepEqual(await store.list(folder), []);
  assert.equal(await store.read(folder, 'config/model.json'), undefined);
  // a file that is not there is removed
  assert.deepEqual(await store.remove(folder, 'config/model.json'), { ok: true });

  const first = await store.write(folder, 'config/model.json', '{"v":1}\n', { by: 'Rita RE' });
  assert.ok(first.ok);
  assert.deepEqual(await store.read(folder, 'config/model.json'), { text: '{"v":1}\n', version: first.version });
  await store.write(folder, 'processes/a.json', '{}');
  await store.write(folder, 'processes/a/rule.dmn', '<dmn/>');
  assert.deepEqual((await store.list(folder)).map((e) => e.path), ['config/model.json', 'processes/a.json', 'processes/a/rule.dmn']);
  assert.equal((await store.list(folder))[0]!.version, first.version);
  // another folder has its own files
  assert.deepEqual(await store.list(`${folder}-2`), []);

  // only if it is new
  const again = await store.write(folder, 'config/model.json', 'x', { createOnly: true });
  assert.deepEqual(again, { ok: false, reason: 'exists', currentVersion: first.version });
  assert.ok((await store.write(folder, 'config/new.json', 'x', { createOnly: true })).ok);
  // «only if it is new» with a version next to it: the version says nothing
  assert.ok((await store.write(folder, 'config/both.json', 'x', { createOnly: true, ifMatch: first.version })).ok);
  assert.deepEqual(await store.write(folder, 'config/both.json', 'y', { createOnly: true, ifMatch: first.version }).then((w) => [w.ok, w.ok ? '' : w.reason]), [false, 'exists']);
  assert.deepEqual(await store.remove(folder, 'config/both.json'), { ok: true });

  // only over the version read
  const second = await store.write(folder, 'config/model.json', '{"v":22}\n', { ifMatch: first.version });
  assert.ok(second.ok);
  assert.notEqual(second.version, first.version);
  assert.deepEqual(await store.write(folder, 'config/model.json', '{"v":333}\n', { ifMatch: first.version }), { ok: false, reason: 'conflict', currentVersion: second.version });
  assert.equal((await store.read(folder, 'config/model.json'))!.text, '{"v":22}\n');
  // two write over the same version at once, with the same size: one wins, the other has a conflict
  const race = await Promise.all(['{"v":44}\n', '{"v":55}\n'].map((t) => store.write(folder, 'config/model.json', t, { ifMatch: second.version })));
  assert.deepEqual(race.map((w) => w.ok).sort(), [false, true]);
  const won = race.find((w) => w.ok)!;
  assert.deepEqual(race.find((w) => !w.ok), { ok: false, reason: 'conflict', currentVersion: won.version });
  const third = await store.write(folder, 'config/model.json', '{"v":22}\n', { ifMatch: won.version });
  assert.ok(third.ok);
  // a file that is gone meanwhile is a conflict too
  assert.deepEqual(await store.write(folder, 'config/gone.json', 'x', { ifMatch: first.version }), { ok: false, reason: 'conflict' });

  assert.deepEqual(await store.remove(folder, 'config/model.json', { ifMatch: first.version }), { ok: false, reason: 'conflict', currentVersion: third.version });
  assert.deepEqual(await store.remove(folder, 'config/model.json', { ifMatch: third.version }), { ok: true });
  assert.equal(await store.read(folder, 'config/model.json'), undefined);
  assert.deepEqual(await store.remove(folder, 'processes/a.json'), { ok: true });
  assert.deepEqual((await store.list(folder)).map((e) => e.path), ['config/new.json', 'processes/a/rule.dmn']);
  // umlauts and what a JSON has
  const text = '{"name": "Müller «Zürich» \\u00e9 \u{1F600}"}\n';
  await store.write(folder, 'pages/über uns.json', text);
  assert.equal((await store.read(folder, 'pages/über uns.json'))!.text, text);
}

test('the store in files - read, write, list, remove; conflicts by version', async () => {
  const dir = tmp();
  try {
    const store = fileStore(dir);
    assert.deepEqual([store.kind, store.where], ['files', `files in ${dir}`]);
    await contract(store, 'bank');
    // two writes of the same size right after each other still differ in their version
    const a = await store.write('bank', 'x.json', 'aaaa');
    const b = await store.write('bank', 'x.json', 'bbbb');
    assert.ok(a.ok && b.ok && a.version !== b.version);
    // a folder where a file is expected is no file
    assert.equal(await store.read('bank', 'processes'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the database in the log - without user and password', () => {
  assert.equal(describeDb('postgres://studio:geheim@db.bank.example:5433/orch?sslmode=require'), 'postgres db.bank.example:5433/orch');
  assert.equal(describeDb('postgres://studio@localhost/orch'), 'postgres localhost/orch');
  assert.equal(describeDb('not a url'), 'postgres');
});

const DB = process.env.STUDIO_TEST_DB_URL?.trim();
test('the store in Postgres - the same contract (STUDIO_TEST_DB_URL)', { skip: DB ? false : 'no STUDIO_TEST_DB_URL' }, async () => {
  const store = await postgresStore(DB!);
  // its own folders: the database may be one that is used
  const folder = `test-${Date.now().toString(36)}`;
  try {
    assert.equal(store.kind, 'postgres');
    await contract(store, folder);
    // a second studio on the same database: the table is there, the files too
    const second = await postgresStore(DB!);
    try {
      assert.deepEqual((await second.list(folder)).map((e) => e.path), ['config/new.json', 'pages/über uns.json', 'processes/a/rule.dmn']);
    } finally {
      await second.close();
    }
  } finally {
    await Promise.all([...(await store.list(folder)), ...(await store.list(`${folder}-2`))].map((e) => store.remove(folder, e.path)));
    await store.close();
  }
});

/** The studio with the project of a fixture, its spec in the folder `bank` of a store in files - shared
  * with a second project `other`. */
function studio() {
  const f = fixture({ spec: { folder: 'bank' } });
  const other: Project = { ...f.project, name: 'other' };
  const log = memoryLog();
  const store = fileStore(join(f.deps.workspace, '_spec'));
  const app = studioApp({ site: siteOf([]), skills: [], log, platform: { projects: [f.project, other], deps: f.deps }, specStore: store });
  return { f, app, log, store, other };
}
const put = (path: string, text: string | Uint8Array, headers: Record<string, string> = {}) =>
  new Request(`http://studio/spec/bank/file?path=${encodeURIComponent(path)}`, { method: 'PUT', body: text, headers });
const del = (path: string, headers: Record<string, string> = {}) => new Request(`http://studio/spec/bank/file?path=${encodeURIComponent(path)}`, { method: 'DELETE', headers });
const answer = async (r: Response) => [r.status, await r.json()] as [number, Json];

test('the routes of the spec - read, write with the version, list, remove', async () => {
  const { f, app } = studio();
  try {
    // orch-spec learns the folder with the projects
    const config = (await (await app.request('/platform/config')).json()) as Json;
    assert.deepEqual(config.projects.map((p: Json) => [p.name, p.specFolder]), [['app', 'bank'], ['other', 'bank']]);
    assert.deepEqual(await answer(await app.request('/spec/bank/files')), [200, { files: [], dirs: [] }]);
    assert.deepEqual(await answer(await app.request('/spec/bank/file?path=config/model.json')), [404, { error: 'Im Ordner «bank» gibt es «config/model.json» nicht.' }]);

    const written = await app.request(put('config/model.json', '{"v":1}\n'));
    const { version } = (await written.json()) as Json;
    assert.deepEqual([written.status, written.headers.get('etag')], [200, `"${version}"`]);
    const read = await app.request('/spec/bank/file?path=config/model.json');
    assert.deepEqual([read.status, read.headers.get('etag'), read.headers.get('content-type'), read.headers.get('cache-control'), await read.text()],
      [200, `"${version}"`, 'text/plain; charset=utf-8', 'no-store', '{"v":1}\n']);
    await app.request(put('processes/a/rule.dmn', '<dmn/>'));
    assert.deepEqual(await answer(await app.request('/spec/bank/files')), [200, { files: [], dirs: ['config', 'processes'] }]);
    assert.deepEqual(await answer(await app.request('/spec/bank/files?dir=config')), [200, { files: [{ name: 'model.json', version }], dirs: [] }]);
    assert.deepEqual((await answer(await app.request('/spec/bank/files?dir=processes')))[1].dirs, ['a']);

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
    assert.equal((await app.request('/spec/bank/file?path=config/model.json')).status, 404);
  } finally {
    f.done();
  }
});

test('the routes of the spec - what is refused: no folder, no path, no text, too large', async () => {
  const { f, app } = studio();
  try {
    assert.deepEqual(await answer(await app.request('/spec/other/files')), [404, { error: 'Das Studio hat keinen Ordner «other» für eine Spez.' }]);
    assert.deepEqual(await answer(await app.request('/spec/bank/files?dir=../x')), [400, { error: 'Die Anfrage nennt keinen Ordner (dir).' }]);
    for (const path of ['', '../../etc/passwd', '/etc/passwd', 'a//b', 'a\\b'])
      assert.deepEqual([path, ...(await answer(await app.request(put(path, 'x'))))], [path, 400, { error: 'Die Anfrage nennt keinen Pfad einer Datei (path).' }]);
    assert.equal((await app.request('/spec/bank/file')).status, 400);
    assert.equal((await app.request(del('../x'))).status, 400);
    assert.deepEqual(await answer(await app.request(put('logo.png', new Uint8Array([0xff, 0xd8, 0xff])))), [400, { error: 'Die Datei ist kein Text (UTF-8).' }]);
    assert.deepEqual(await answer(await app.request(put('nul.json', 'a\u0000b'))), [400, { error: 'Die Datei ist kein Text (UTF-8).' }]);
    assert.deepEqual(await answer(await app.request(put('big.json', 'x'.repeat(MAX_SPEC_FILE + 1)))), [413, { error: 'Die Datei ist grösser als 8 MB.' }]);
    // nothing of it was written
    assert.deepEqual(await answer(await app.request('/spec/bank/files')), [200, { files: [], dirs: [] }]);

    // no project keeps its spec in the studio: the routes are off
    const off = studioApp({ site: siteOf([]), skills: [], log: memoryLog(), platform: { projects: [{ ...f.project, specFolder: undefined }], deps: f.deps } });
    assert.deepEqual(await answer(await off.request('/spec/bank/files')), [404, { error: 'Im Studio liegt keine Spez (kein Projekt mit "spec": "studio").' }]);
    assert.equal((await off.request(put('config/model.json', 'x'))).status, 404);
  } finally {
    f.done();
  }
});

test('an open run locks the spec of its project in the studio - the other project of the folder and what is shared stay free', async () => {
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
    assert.equal((await app.request('/spec/bank/file?path=processes/order.json')).status, 200);
    assert.equal(await (await app.request('/spec/bank/file?path=processes/order.bpmn')).text(), '<bpmn/>');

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
    assert.deepEqual(await answer(await app.request('/spec/app/files')), broken);
    assert.deepEqual(await answer(await app.request('/spec/app/file?path=a.json')), broken);
    assert.deepEqual(await answer(await app.request(new Request('http://studio/spec/app/file?path=a.json', { method: 'PUT', body: 'x' }))), broken);
    assert.deepEqual(await answer(await app.request(new Request('http://studio/spec/app/file?path=a.json', { method: 'DELETE' }))), broken);
    assert.deepEqual(log.lines, [
      'ERROR spec - the list of app failed: connect ECONNREFUSED 127.0.0.1:5432',
      'ERROR spec - reading app/a.json failed: connect ECONNREFUSED 127.0.0.1:5432',
      'ERROR spec - writing app/a.json failed: connect ECONNREFUSED 127.0.0.1:5432',
      'ERROR spec - removing app/a.json failed: connect ECONNREFUSED 127.0.0.1:5432',
    ]);
  } finally {
    f.done();
  }
});
