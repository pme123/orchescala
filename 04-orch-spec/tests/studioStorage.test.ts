// The storage «Studio» (P15, step 6.6): the folders the studio names, the backend over its REST, whose a
// file is while a run locks a project, and «Ins Studio übernehmen».
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StorageBackend } from '../src/backend';
import { allFiles, isEntry, ofProject } from '../src/platform/collect';
import { parsePlatformConfig, studioFolders } from '../src/platform/config';
import { StudioBackend } from '../src/platform/studioBackend';
import { takeOver } from '../src/platform/takeOver';

type Call = { method: string; url: string; headers: Record<string, string> };

/** A studio in memory: the routes `/spec/<folder>/…` as 06-orch-studio answers them. `locked`: the files
  * of a project with an open run; `status`: every call answers with it. */
function studio(files: Record<string, string> = {}, o: { locked?: (path: string) => boolean; status?: number; body?: unknown } = {}) {
  const store = new Map(Object.entries(files));
  const versions = new Map([...store.keys()].map(p => [p, 'v1']));
  const calls: Call[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchFn = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://studio');
    const method = init.method ?? 'GET';
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ method, url: `${url.pathname}${url.search}`, headers });
    if (o.status) return o.body === undefined ? new Response('<html>', { status: o.status }) : json(o.status, o.body);
    if (!url.pathname.startsWith('/spec/bank/')) return json(404, { error: 'Das Studio hat keinen Ordner für eine Spez.' });
    if (url.pathname.endsWith('/files')) {
      const dir = url.searchParams.get('dir') ?? '';
      const rest = [...store.keys()].filter(p => p.startsWith(dir ? `${dir}/` : '')).map(p => ({ p, rest: p.slice(dir ? dir.length + 1 : 0) }));
      return json(200, {
        files: rest.filter(e => !e.rest.includes('/')).map(e => ({ name: e.rest, version: versions.get(e.p) })),
        dirs: [...new Set(rest.filter(e => e.rest.includes('/')).map(e => e.rest.split('/')[0]))].sort(),
      });
    }
    const path = url.searchParams.get('path') ?? '';
    const current = versions.get(path);
    const match = headers['if-match']?.replace(/"/g, '');
    if (method === 'GET') return store.has(path) ? new Response(store.get(path), { headers: { ETag: `"${current}"` } }) : json(404, { error: 'gibt es nicht' });
    if (o.locked?.(path)) return json(423, { error: 'Für das Projekt «app» ist ein Lauf offen – seine Spez ist solange gesperrt.' });
    if (method === 'PUT') {
      if (headers['if-none-match'] === '*' && store.has(path)) return json(409, { error: 'Die Datei gibt es schon.', reason: 'exists', currentVersion: current });
      if (match !== undefined && match !== current) return json(409, { error: 'Die Datei wurde inzwischen geändert.', reason: 'conflict', ...(current ? { currentVersion: current } : {}) });
      const version = `v${Number((current ?? 'v0').slice(1)) + 1}`;
      store.set(path, String(init.body));
      versions.set(path, version);
      return json(200, { version });
    }
    if (match !== undefined && current !== undefined && match !== current) return json(409, { error: 'Die Datei wurde inzwischen geändert.', reason: 'conflict', currentVersion: current });
    store.delete(path);
    versions.delete(path);
    return json(200, {});
  }) as typeof fetch;
  return { fetchFn, store, calls, be: new StudioBackend('bank', fetchFn) };
}

/** A folder in memory - with or without the list of its folders (SharePoint has none). */
function folder(files: Record<string, string>, withDirs = true): StorageBackend {
  const paths = () => Object.keys(files);
  const under = (dir: string) => paths().filter(p => (dir ? p.startsWith(`${dir}/`) : true)).map(p => (dir ? p.slice(dir.length + 1) : p));
  return {
    kind: 'local',
    name: 'Ordner',
    read: async path => (path in files ? { text: files[path]!, version: '1' } : null),
    write: async () => ({ ok: false, reason: 'error', message: 'nur lesen' }),
    list: async dir => under(dir).filter(r => !r.includes('/')).map(name => ({ name, version: '1' })),
    ...(withDirs ? { dirs: async (dir: string) => [...new Set(under(dir).filter(r => r.includes('/')).map(r => r.split('/')[0]!))].sort() } : {}),
    ensureDir: async () => undefined,
    delete: async () => ({ ok: true }),
  };
}

test('the folders of the studio - from the projects that keep their spec there', () => {
  const config = parsePlatformConfig({ enabled: true, projects: [
    { name: 'customer', handOver: true, specFolder: 'bank' }, { name: 'credit', handOver: false, specFolder: ' bank ' },
    { name: 'own', handOver: false, specFolder: 'own' }, { name: 'local', handOver: false }, { name: 'odd', handOver: false, specFolder: 7 },
  ] });
  assert.deepEqual(config.projects.map(p => p.specFolder), ['bank', 'bank', 'own', undefined, undefined]);
  assert.deepEqual(studioFolders(config), [{ name: 'bank', projects: ['customer', 'credit'] }, { name: 'own', projects: ['own'] }]);
  assert.deepEqual(studioFolders(parsePlatformConfig({ enabled: false })), []);
  assert.deepEqual(studioFolders(parsePlatformConfig({ enabled: true, projects: [{ name: 'local', handOver: true }] })), []);
});

test('the backend of the studio - read, list, write with the version, delete', async () => {
  const s = studio({ 'config/model.json': '{"v":1}', 'processes/order.json': '{}', 'processes/order/rule.dmn': '<dmn/>' });
  assert.deepEqual([s.be.kind, s.be.name], ['studio', 'bank']);
  assert.deepEqual(await s.be.read('config/model.json'), { text: '{"v":1}', version: 'v1' });
  assert.equal(await s.be.read('config/none.json'), null);
  assert.deepEqual(await s.be.list(''), []);
  assert.deepEqual(await s.be.dirs(''), ['config', 'processes']);
  assert.deepEqual(await s.be.list('processes/'), [{ name: 'order.json', version: 'v1' }]);
  assert.deepEqual(await s.be.dirs('processes'), ['order']);
  await s.be.ensureDir();
  // the paths are encoded, nothing is cached by the browser
  assert.deepEqual(s.calls.slice(0, 2).map(c => c.url), ['/spec/bank/file?path=config%2Fmodel.json', '/spec/bank/file?path=config%2Fnone.json']);
  assert.equal(s.calls[4]!.url, '/spec/bank/files?dir=processes');

  // over the version read - or a conflict that names the current one
  assert.deepEqual(await s.be.write('config/model.json', '{"v":2}', { ifMatch: 'v1' }), { ok: true, version: 'v2' });
  assert.equal(s.calls.at(-1)!.headers['if-match'], '"v1"');
  assert.deepEqual(await s.be.write('config/model.json', '{"v":3}', { ifMatch: 'v1' }), { ok: false, reason: 'conflict', message: 'Die Datei wurde inzwischen geändert.', currentVersion: 'v2' });
  assert.equal(s.store.get('config/model.json'), '{"v":2}');
  // only if it is new
  assert.deepEqual(await s.be.write('config/model.json', 'x', { createOnly: true }), { ok: false, reason: 'exists', message: 'Die Datei gibt es schon.' });
  assert.equal(s.calls.at(-1)!.headers['if-none-match'], '*');
  assert.deepEqual(await s.be.write('pages/start.json', '{}', { createOnly: true }), { ok: true, version: 'v1' });
  assert.deepEqual(await s.be.write('pages/start.json', '{"a":1}'), { ok: true, version: 'v2' });

  assert.deepEqual(await s.be.delete('config/model.json', { ifMatch: 'v1' }), { ok: false, reason: 'conflict', message: 'Die Datei wurde inzwischen geändert.' });
  assert.deepEqual(await s.be.delete('config/model.json', { ifMatch: 'v2' }), { ok: true });
  assert.deepEqual(await s.be.delete('config/model.json'), { ok: true });
  assert.equal(await s.be.read('config/model.json'), null);
});

test('the backend of the studio - what the studio refuses: no role, a run that locks, no session, no studio', async () => {
  const lock = 'Für das Projekt «app» ist ein Lauf offen – seine Spez ist solange gesperrt.';
  const locked = studio({ 'processes/order.json': '{}' }, { locked: p => p.startsWith('processes/order') });
  assert.deepEqual(await locked.be.write('processes/order.json', '{}'), { ok: false, reason: 'forbidden', message: lock });
  assert.deepEqual(await locked.be.delete('processes/order.json'), { ok: false, reason: 'forbidden', message: lock });
  assert.equal((await locked.be.read('processes/order.json'))!.text, '{}');

  const view = studio({}, { status: 403, body: { error: 'Mit der Rolle «spec.view» geht nur Lesen.' } });
  assert.deepEqual(await view.be.write('a.json', '{}'), { ok: false, reason: 'forbidden', message: 'Mit der Rolle «spec.view» geht nur Lesen.' });
  await assert.rejects(view.be.read('a.json'), /Mit der Rolle «spec\.view» geht nur Lesen\./);

  const ended = studio({}, { status: 401, body: { enabled: true } });
  assert.deepEqual(await ended.be.write('a.json', '{}'), { ok: false, reason: 'forbidden', message: 'Die Anmeldung am Studio ist abgelaufen – die Seite neu laden.' });
  await assert.rejects(ended.be.list(''), /Die Anmeldung am Studio ist abgelaufen/);

  // a server that is no studio answers with its page - nothing of it is taken for a file
  const html = studio({}, { status: 500 });
  assert.deepEqual(await html.be.write('a.json', '{}'), { ok: false, reason: 'error', message: 'Das Studio antwortet mit 500.' });
  await assert.rejects(html.be.read('a.json'), /Das Studio antwortet mit 500\./);
  assert.deepEqual(await html.be.delete('a.json'), { ok: false, reason: 'error', message: 'Das Studio antwortet mit 500.' });

  const down = new StudioBackend('bank', (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch);
  assert.deepEqual(await down.write('a.json', '{}'), { ok: false, reason: 'error', message: 'Keine Verbindung zum Studio.' });
  assert.deepEqual(await down.delete('a.json'), { ok: false, reason: 'error', message: 'Keine Verbindung zum Studio.' });
  await assert.rejects(down.read('a.json'), /Failed to fetch/);
});

test('whose a file is - the entry of a project and what lies next to it; what no entry owns is no project\'s', () => {
  const files = [
    { path: 'processes/order.json', text: '{"project":"app"}' },
    { path: 'processes/order-v2.json', text: '{"project":"other"}' },
    { path: 'pages/start.json', text: '{"spec":{"project":"app"}}' },
    { path: 'services/crm.json', text: '{"project":"app","source":{"stored":"services/openapi/crm.yaml"}}' },
    { path: 'services/none.json', text: '{}' },
  ];
  const app = ofProject(files, 'app');
  assert.deepEqual(['processes/order.json', 'processes/order.bpmn', 'processes/order/rule.dmn', 'processes/order.audit.jsonl', 'pages/start.json', 'services/crm.json', 'services/openapi/crm.yaml'].map(app),
    Array(7).fill(true));
  assert.deepEqual(['processes/order-v2.json', 'processes/order-v2.bpmn', 'services/none.json', 'config/model.json', 'pages/app.json', 'users.json', 'processes/new.json'].map(app), Array(7).fill(false));
  assert.deepEqual(['processes/order-v2.bpmn', 'processes/order.bpmn'].map(ofProject(files, 'other')), [true, false]);
  assert.deepEqual(['processes/a.json', 'pages/a.json', 'services/a.json', 'pages/app.json', 'processes/a/b.json', 'config/model.json', 'processes/a.bpmn'].map(isEntry), [true, true, true, false, false, false, false]);
});

const FOLDER = {
  'config/model.json': '{"v":1}', 'users.json': '{"users":[]}', 'processes/order.json': '{"project":"app"}', 'processes/order.bpmn': '<bpmn/>',
  'processes/order/rule.dmn': '<dmn/>', 'processes/other.json': '{"project":"other"}', 'themes/logo.png': 'PNG', '.DS_Store': 'x', '.git/config': 'x',
};

test('all files of a folder - the specs of all projects and its people, no hidden file; what is no text is named', async () => {
  const all = await allFiles(folder(FOLDER));
  assert.deepEqual(all.files.map(f => f.path), ['config/model.json', 'processes/order.bpmn', 'processes/order.json', 'processes/order/rule.dmn', 'processes/other.json', 'users.json']);
  assert.deepEqual(all.skipped, ['themes/logo.png']);
});

test('«Ins Studio übernehmen» - into an empty folder; one with files only when replaced', async () => {
  const s = studio();
  const steps: string[] = [];
  const first = await takeOver(folder(FOLDER), s.be, { onProgress: (done, of) => steps.push(`${done}/${of}`) });
  assert.deepEqual(first, { status: 'done', written: 6, removed: 0, skipped: ['themes/logo.png'], failed: [] });
  assert.deepEqual([steps[0], steps.at(-1)], ['1/6', '6/6']);
  assert.deepEqual([...s.store.keys()].sort(), ['config/model.json', 'processes/order.bpmn', 'processes/order.json', 'processes/order/rule.dmn', 'processes/other.json', 'users.json']);
  assert.equal(s.store.get('processes/order.bpmn'), '<bpmn/>');

  // again: the folder of the studio has files - nothing is written without «replace»
  const before = s.calls.length;
  assert.deepEqual(await takeOver(folder({ 'config/model.json': '{"v":2}' }), s.be), { status: 'notEmpty', existing: 6 });
  assert.ok(s.calls.slice(before).every(c => c.method === 'GET'));
  assert.equal(s.store.get('config/model.json'), '{"v":1}');

  // replaced: the state of the folder - what it does not have is removed in the studio
  assert.deepEqual(await takeOver(folder({ 'config/model.json': '{"v":2}', 'pages/start.json': '{}' }), s.be, { replace: true }),
    { status: 'done', written: 2, removed: 5, skipped: [], failed: [] });
  assert.deepEqual([...s.store.entries()].sort(), [['config/model.json', '{"v":2}'], ['pages/start.json', '{}']]);
});

test('«Ins Studio übernehmen» - what the studio refuses is named, the rest goes over', async () => {
  const s = studio({}, { locked: p => p.startsWith('processes/order') });
  const r = await takeOver(folder(FOLDER), s.be);
  assert.equal(r.status, 'done');
  if (r.status !== 'done') return;
  const lock = 'Für das Projekt «app» ist ein Lauf offen – seine Spez ist solange gesperrt.';
  assert.deepEqual([r.written, r.failed], [3, [{ path: 'processes/order.bpmn', message: lock }, { path: 'processes/order.json', message: lock }, { path: 'processes/order/rule.dmn', message: lock }]]);
  assert.deepEqual([...s.store.keys()].sort(), ['config/model.json', 'processes/other.json', 'users.json']);
  // a folder that does not list its folders (SharePoint): the known ones
  const flat = studio();
  assert.deepEqual((await takeOver(folder(FOLDER, false), flat.be) as { written: number }).written, 6);
});
