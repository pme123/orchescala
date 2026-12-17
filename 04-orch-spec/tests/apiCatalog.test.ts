// The API catalog: bundles and files come in, an import says what it changes and whom it concerns,
// and a broken or meanwhile changed index is never overwritten.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import type { StorageBackend } from '../src/backend';
import { apiOfFile, readBundle, type ApiBundle, type BundleApi } from '../src/apiCatalog/bundle';
import { affected, apiOf, applyImport, collectionOf, EMPTY_INDEX, INDEX_PATH, linked, planBundle, planImport, readIndex, refOfFile, searchApis, sourceId, type CatalogIndex, type CatalogSource } from '../src/apiCatalog/catalog';
import { operationsOf } from '../src/apiCatalog/fingerprint';
import { asBookmark, finnovaScript } from '../src/apiCatalog/finnovaScript';
import { handOverOpenApi, takeOpenApi } from '../src/services/openApiFile';
import { collectSpec, allFiles } from '../src/platform/collect';
import { addOperations, readApi } from '../src/services/openApiRest';
import { newCollection } from '../src/services/collection';

/** A Swagger 2.0 as a gRPC gateway writes it - like the ones of the catalogue. */
const swagger = (o: { version?: string; field?: string; descr?: string; ops?: string[] } = {}) => ({
  swagger: '2.0',
  info: { title: 'Integration Service AccountMaster - SafeDepositBox', version: o.version ?? '260605' },
  consumes: ['application/json'], produces: ['application/json'],
  paths: Object.fromEntries((o.ops ?? ['GetBox1', 'CloseBox1']).map(n => [`/api/AccountMaster/v1/SafeDepositBox/${n}`, {
    post: {
      operationId: `SafeDepositBox_${n}`, description: o.descr ?? 'reads boxes',
      parameters: [{ name: 'body', in: 'body', required: true, schema: { $ref: `#/definitions/safe_deposit_box${n}Request` } }],
      responses: { 200: { description: 'ok', schema: { $ref: '#/definitions/Box' } } },
    },
  }])),
  definitions: {
    safe_deposit_boxGetBox1Request: { type: 'object', properties: { clientKeys: { type: 'array', items: { type: 'string' } }, filter: { $ref: '#/definitions/Filter' } } },
    safe_deposit_boxCloseBox1Request: { type: 'object', properties: { title: { type: 'string' } } },
    Filter: { type: 'object', properties: { [o.field ?? 'from']: { type: 'string' }, parent: { $ref: '#/definitions/Filter' } } },
    Box: { type: 'object', properties: { number: { type: 'integer', format: 'int32' } } },
  },
});
const api = (doc: unknown, version = '260605', id = 'account_master/safe_deposit_box'): BundleApi => ({ id, service: 'AccountMaster', name: 'SafeDepositBox', version, doc });
const SOURCE: CatalogSource = { id: 'finnova', title: 'Finnova', kind: 'finnova', apis: [] };
const bundle = (apis: BundleApi[], more: Partial<ApiBundle> = {}): ApiBundle => ({
  kind: 'orch-api-bundle', version: 1, url: 'https://x/', loadedAt: '2026-12-16T15:00:00Z', stand: '', services: [{ id: 'account_master', name: 'AccountMaster' }], stands: [], apis, failed: [], notYet: [], ...more,
});

function memory(files: Record<string, string> = {}, withDirs = true) {
  let n = 0;
  const versions: Record<string, string> = Object.fromEntries(Object.keys(files).map(p => [p, `v${n++}`]));
  const inDir = (dir: string) => Object.keys(files).filter(p => !dir || p.startsWith(`${dir}/`)).map(p => (dir ? p.slice(dir.length + 1) : p));
  const be: StorageBackend = {
    kind: 'local', name: 'test',
    read: async p => (p in files ? { text: files[p], version: versions[p] } : null),
    write: async (p, text, o = {}) => {
      if (o.createOnly && p in files) return { ok: false, reason: 'exists', message: 'da' };
      if (o.ifMatch !== undefined && versions[p] !== o.ifMatch) return { ok: false, reason: 'conflict', message: 'Konflikt' };
      files[p] = text; versions[p] = `v${n++}`;
      return { ok: true, version: versions[p] };
    },
    list: async dir => inDir(dir).filter(r => !r.includes('/')).map(name => ({ name, version: '1' })),
    ensureDir: async () => undefined,
    delete: async p => { delete files[p]; return { ok: true }; },
    ...(withDirs ? { dirs: async (dir: string) => [...new Set(inDir(dir).filter(r => r.includes('/')).map(r => r.split('/')[0]))].sort() } : {}),
  };
  return { be, files };
}

test('the fingerprint: a schema deep below counts, a text does not', () => {
  const [get, close] = operationsOf(swagger());
  assert.equal(get.key, 'POST /api/AccountMaster/v1/SafeDepositBox/GetBox1');
  assert.equal(get.operationId, 'SafeDepositBox_GetBox1');
  assert.equal(get.summary, 'reads boxes');
  const [otherText] = operationsOf(swagger({ descr: 'better words', version: '261013' }));
  assert.equal(otherText.hash, get.hash);
  // Filter belongs to GetBox1 only
  const [changed, same] = operationsOf(swagger({ field: 'since' }));
  assert.notEqual(changed.hash, get.hash);
  assert.equal(same.hash, close.hash);
  // a field that is called like a text (`title`) is a field
  const doc = swagger();
  const gone = { ...doc, definitions: { ...doc.definitions, safe_deposit_boxCloseBox1Request: { type: 'object', properties: {} } } };
  assert.notEqual(operationsOf(gone)[1].hash, close.hash);
});

test('an import into an empty source, again the same, then a new release', () => {
  const first = planBundle(SOURCE, bundle([api(swagger()), api({ swagger: '2.0', info: {}, paths: {} }, '1', 'search/feeder')]));
  assert.deepEqual([first.added.length, first.changed.length, first.removed.length, first.unchanged], [1, 0, 0, 0]);
  assert.deepEqual(first.empty, ['search/feeder']);
  assert.equal(first.write[0].path, 'api-catalog/finnova.account-master-safe-deposit-box.json');
  assert.equal(first.next.loadedAt, '2026-12-16T15:00:00Z');

  const again = planBundle(first.next, bundle([api(swagger())]));
  assert.deepEqual([again.unchanged, again.write.length], [1, 0]);

  const next = planBundle(first.next, bundle([api(swagger({ version: '261013', field: 'since', ops: ['GetBox1', 'OpenBox1'] }), '261013')]));
  assert.deepEqual(next.changed.map(x => [x.before, x.after, x.added, x.changed, x.removed]), [['260605', '261013',
    ['POST /api/AccountMaster/v1/SafeDepositBox/OpenBox1'], ['POST /api/AccountMaster/v1/SafeDepositBox/GetBox1'], ['POST /api/AccountMaster/v1/SafeDepositBox/CloseBox1']]]);
});

test('a bundle replaces the source - but what it could not read stays', () => {
  const two = planBundle(SOURCE, bundle([api(swagger()), api(swagger(), '260605', 'limits/block')])).next;
  const gone = planBundle(two, bundle([api(swagger())]));
  assert.deepEqual(gone.removed.map(x => x.id), ['limits/block']);
  assert.deepEqual(gone.remove, ['api-catalog/finnova.limits-block.json']);
  const unread = planBundle(two, bundle([api(swagger())], { failed: [{ id: 'limits/block', problem: 'antwortet mit 500' }] }));
  assert.deepEqual([unread.removed.length, unread.next.apis.length], [0, 2]);
  // single files come on top
  assert.equal(planImport(two, [api(swagger(), '1', 'new')], { replace: false }).next.apis.length, 3);
});

test('two ids with the same slug keep their own files', () => {
  const p = planImport(SOURCE, [api(swagger(), '1', 'a_b'), api(swagger(), '1', 'a-b')], { replace: true });
  assert.equal(new Set(p.write.map(w => w.path)).size, 2);
});

test('whom it concerns: only collections from this API, only services with a changed operation', () => {
  const before = planBundle(SOURCE, bundle([api(swagger())])).next;
  const doc = readApi(swagger());
  const base = newCollection({ title: 'Boxes', project: 'acme-core', api: 'accountMaster.safeDepositBox', apiVersion: 1 });
  const all = addOperations(base, doc, doc.operations.map(o => o.key)).spec;
  const from = { ...all, source: { ...all.source, catalog: { source: 'finnova', api: 'account_master/safe_deposit_box', version: '260605' } } };
  const plan = planBundle(before, bundle([api(swagger({ field: 'since', ops: ['GetBox1'] }), '261013')]));
  const hit = affected(before, plan, [from, all]);
  // the one that is not linked too - its operations tell the API
  assert.equal(hit.length, 2);
  assert.deepEqual(hit[0], hit[1]);
  assert.deepEqual([hit[0].changed.length, hit[0].removed.length], [1, 1]);
  // only texts: nobody
  assert.deepEqual(affected(before, planBundle(before, bundle([api(swagger({ descr: 'x' }), '261013')])), [from]), []);
});

test('one link, whatever way the OpenAPI came: named, or told by the operations', () => {
  const other = swagger({ ops: ['OpenBox1'] });
  const index: CatalogIndex = { version: 1, sources: [planBundle(SOURCE, bundle([api(swagger()), api(other, '260605', 'account_master/other')])).next] };
  const doc = readApi(swagger());
  const old = { ...addOperations(newCollection({ title: 'Boxes', project: 'acme-core', api: 'box', apiVersion: 1 }), doc, doc.operations.map(o => o.key)).spec };
  const before = { ...old, source: { file: 'box.swagger.json', version: '251209' } };
  const of = apiOf(before, index);
  assert.deepEqual([of?.via, of?.api.id, of?.version, of?.found, of?.of], ['match', 'account_master/safe_deposit_box', '251209', 2, 2]);
  // only the link is new; the version is the one of the OpenAPI it keeps
  const next = linked(before, of!, swagger({ version: '260319', field: 'since' }));
  // the same operations as the catalog has: its version, whatever the document says
  assert.equal(linked(before, of!, swagger({ version: 'draft' })).source?.catalog?.version, '260605');
  assert.deepEqual({ ...next, source: undefined }, { ...before, source: undefined });
  assert.deepEqual(next.source, { ...before.source, catalog: { source: 'finnova', api: 'account_master/safe_deposit_box', version: '260319' } });
  assert.deepEqual([apiOf(next, index)?.via, apiOf(next, index)?.version], ['link', '260319']);
  // a link to a source that is not here (pasted from another Orch Spec): its operations tell it
  assert.equal(apiOf({ ...next, source: { catalog: { source: 'x', api: 'y', version: '1' } } }, index)?.via, 'match');
  // a service the API has no more: still the same API
  const partly = { ...before, services: [...before.services, { ...before.services[0], id: 'z', name: 'Gone', path: '/gone', operationId: 'Box_Gone123' }] };
  assert.deepEqual([apiOf(partly, index)?.found, apiOf(partly, index)?.of], [2, 3]);
  // one operation in common with many others: an API of another system
  const others = ['a', 'b'].map(n => ({ ...before.services[0], id: n, name: n, path: `/${n}`, operationId: n }));
  assert.equal(apiOf({ ...before, services: [before.services[0], ...others] }, index), undefined);
  // two as good, nothing in common, no services: none
  const twice: CatalogIndex = { version: 1, sources: [...index.sources, { ...index.sources[0], id: 'copy' }] };
  assert.equal(apiOf(before, twice), undefined);
  assert.equal(apiOf({ ...before, services: [] }, index), undefined);
  // a file chosen by hand links like a choice from the catalog - a foreign one does not
  assert.deepEqual(refOfFile(swagger({ version: '251209', field: 'since' }), index), { source: 'finnova', api: 'account_master/safe_deposit_box', version: '251209' });
  assert.equal(refOfFile({ openapi: '3.0.0', paths: { '/a': { get: { responses: {} } } } }, index), undefined);
});

test('into the folder: files, then the index - never over a newer one', async () => {
  const { be, files } = memory();
  const plan = planBundle(SOURCE, bundle([api(swagger())]));
  assert.deepEqual(await applyImport(be, EMPTY_INDEX, undefined, plan), { ok: true });
  const read = await readIndex(be);
  assert.equal(read.index.sources[0].apis[0].operations.length, 2);
  assert.deepEqual(JSON.parse(files[read.index.sources[0].apis[0].path]), JSON.parse(JSON.stringify(swagger())));
  // somebody else saved meanwhile
  assert.ok(!(await applyImport(be, EMPTY_INDEX, undefined, plan)).ok);
  assert.ok(!(await applyImport(be, read.index, 'old', plan)).ok);
  // gone with the next bundle: the file too
  const next = planBundle(read.index.sources[0], bundle([api(swagger(), '1', 'limits/block')]));
  assert.deepEqual(await applyImport(be, read.index, read.version, next), { ok: true });
  assert.deepEqual(Object.keys(files).sort(), ['api-catalog/finnova.limits-block.json', INDEX_PATH]);
});

test('a file that cannot be written leaves the index as it was; a broken index is no empty one', async () => {
  const { be, files } = memory();
  const broken: StorageBackend = { ...be, write: async (p, t, o) => (p === INDEX_PATH ? be.write(p, t, o) : { ok: false, reason: 'error', message: 'voll' }) };
  const r = await applyImport(broken, EMPTY_INDEX, undefined, planBundle(SOURCE, bundle([api(swagger())])));
  assert.ok(!r.ok && /voll/.test(r.message));
  assert.deepEqual(Object.keys(files), []);
  await assert.rejects(readIndex(memory({ [INDEX_PATH]: '{' }).be));
  await assert.rejects(readIndex(memory({ [INDEX_PATH]: '{"version":2}' }).be));
});

test('the catalog is in no run - but moves with the folder', async () => {
  const files = { 'config/model.json': '{}', 'api-catalog/index.json': '{}', 'api-catalog/finnova.x.json': '{}', 'services/a.json': '{"project":"acme-core"}' };
  for (const withDirs of [true, false]) {
    assert.deepEqual((await collectSpec(memory({ ...files }, withDirs).be, 'acme-core')).files.map(f => f.path), ['config/model.json', 'services/a.json']);
    assert.equal((await allFiles(memory({ ...files }, withDirs).be)).files.length, 4);
  }
});

test('a bundle from outside is checked; a single file is an API too', () => {
  assert.ok(!readBundle({}).ok);
  assert.ok(!readBundle({ ...bundle([api(swagger())]), version: 2 }).ok);
  assert.ok(!readBundle(bundle([])).ok);
  const r = readBundle(JSON.parse(JSON.stringify(bundle([api(swagger())], { notYet: ['a/b'] }))));
  assert.ok(r.ok && r.value.apis.length === 1 && r.value.notYet[0] === 'a/b');
  const f = apiOfFile('openapi: 3.0.0\ninfo: {title: CRM, version: "2"}\npaths: {/a: {get: {responses: {}}}}', 'crm.v2.yml');
  assert.ok(f.ok);
  assert.deepEqual([f.value.id, f.value.name, f.value.version], ['crm.v2', 'CRM', '2']);
  assert.ok(!apiOfFile('{', 'x.json').ok);
});

test('what a collection takes from an API; the search names the operations it found', () => {
  const index: CatalogIndex = { version: 1, sources: [planBundle(SOURCE, bundle([api(swagger())])).next] };
  assert.deepEqual(collectionOf(index.sources[0].apis[0]), { title: 'AccountMaster SafeDepositBox', api: 'accountMaster.safeDepositBox', apiVersion: 1 });
  assert.deepEqual(searchApis(index, 'deposit').map(f => f.operations.length), [0]);
  assert.deepEqual(searchApis(index, 'accountmaster close').map(f => f.operations.map(o => o.operationId)), [['SafeDepositBox_CloseBox1']]);
  assert.equal(searchApis(index, 'nope').length, 0);
  assert.equal(sourceId('Finnova', index), 'finnova-2');
  assert.equal(sourceId('CRM', index), 'crm');
});

test('a source belongs to a project: an import keeps it, the search finds it and puts its APIs first', () => {
  const geo = planImport({ id: 'geo', title: 'geo.admin.ch', kind: 'files', project: 'esprit-services', apis: [] },
    [{ id: 'geoAdmin', service: '', name: 'geoAdmin', version: '1.0.0', doc: swagger({ ops: ['FindAddress1'] }) }], { replace: false }).next;
  const finnova = planBundle({ ...SOURCE, project: 'esprit-finnovaNeoIs' }, bundle([api(swagger())])).next;
  assert.equal(geo.project, 'esprit-services');
  assert.equal(finnova.project, 'esprit-finnovaNeoIs');
  const index: CatalogIndex = { version: 1, sources: [finnova, geo] };
  assert.deepEqual(searchApis(index, '').map(f => f.source.id), ['finnova', 'geo']);
  assert.deepEqual(searchApis(index, '', 'esprit-services').map(f => f.source.id), ['geo', 'finnova']);
  assert.deepEqual(searchApis(index, '', 'acme-other').map(f => f.source.id), ['finnova', 'geo']);
  assert.deepEqual(searchApis(index, 'esprit-services').map(f => f.api.id), ['geoAdmin']);
});

test('the file from the catalog keeps where it is from on its way to the new collection', () => {
  const catalog = { source: 'finnova', api: 'a/b', version: '1' };
  handOverOpenApi('x', { doc: {}, file: 'a.json', text: '{}', catalog });
  assert.deepEqual(takeOpenApi('x'), { doc: {}, file: 'a.json', text: '{}', catalog });
});

// ── The script, run as it is handed out - on a catalogue like the one of Finnova ────────────────

const SIDEBAR = `<ul>${[
  ['account_master.html', 'AccountMaster'], ['account_master/safe_deposit_box.html', 'SafeDepositBox'],
  ...['251209', '260331b', '260605', '261013'].flatMap(v => [[`account_master/safe_deposit_box/${v}.html`, v], [`account_master/safe_deposit_box/${v}/safe_deposit_box.html`, 'SafeDepositBox.proto'], [`account_master/safe_deposit_box/${v}/safe_deposit_box.swagger.html`, 'SafeDepositBox.swagger']]),
  ['search.html', 'Search'], ['search/es_search.html', 'EsSearch'],
  ['search/es_search/261022/city.swagger.html', 'City.swagger'], ['search/es_search/261022/client.swagger.html', 'Client.swagger'],
].map(([p, t]) => `<li><a href="/interface-catalog/docs/api-catalogue/${p}">${t}\n   </a></li>`).join('')}</ul>`;

async function runScript(options: { stand: string; only: string[] }, respond?: (url: string) => Partial<Response> | undefined) {
  const asked: string[] = [];
  const fetchFake = async (url: string) => {
    asked.push(url);
    const own = respond?.(url);
    if (own) return own;
    if (url.endsWith('/docs/sidebar.html')) return { ok: true, status: 200, redirected: false, text: async () => SIDEBAR };
    // «city» lies in a folder only its page knows
    if (url.endsWith('/261022/city.swagger.html')) return { ok: true, status: 200, redirected: false, text: async () => '<a href="/interface-catalog/assets/docs/api-catalogue/search/es_search/261022/cgw/geo/city.swagger.json">x</a>' };
    const known = /safe_deposit_box\/\d+b?\/safe_deposit_box\.swagger\.json$/.test(url) || /261022\/(client\/client|cgw\/geo\/city)\.swagger\.json$/.test(url);
    return known ? { ok: true, status: 200, redirected: false, json: async () => swagger() } : { ok: false, status: 404, redirected: false };
  };
  const el = () => ({ style: {}, textContent: '', remove() {} });
  const source = finnovaScript({ ...options, file: 'x.json', save: false } as Parameters<typeof finnovaScript>[0]);
  const run = new Function('fetch', 'document', 'location', 'DOMParser', `return ${source}`);
  const result = await run(fetchFake, { createElement: el, body: { appendChild() {} } }, { pathname: '/interface-catalog/docs.html', origin: 'https://xp.finnova.com' }, DOMParser);
  return { result: readBundle(JSON.parse(JSON.stringify(result))), asked };
}

test('the script: the latest, or the newest up to a release', async () => {
  const latest = await runScript({ stand: '', only: [] });
  assert.ok(latest.result.ok);
  assert.deepEqual(latest.result.value.apis.map(a => [a.id, a.service, a.name, a.version]), [
    ['account_master/safe_deposit_box', 'AccountMaster', 'SafeDepositBox', '261013'],
    ['search/es_search/city', 'Search', 'City', '261022'],
    ['search/es_search/client', 'Search', 'Client', '261022'],
  ]);
  assert.deepEqual(latest.result.value.services, [{ id: 'account_master', name: 'AccountMaster' }, { id: 'search', name: 'Search' }]);
  const at = async (stand: string) => { const r = (await runScript({ stand, only: [] })).result; assert.ok(r.ok); return [r.value.apis[0].version, r.value.notYet]; };
  assert.deepEqual(await at('260605'), ['260605', ['search/es_search']]);
  // the release with its later letter belongs to it
  assert.deepEqual(await at('260331'), ['260331b', ['search/es_search']]);
  const only = await runScript({ stand: '', only: ['search'] });
  assert.ok(only.result.ok && only.result.value.apis.length === 2 && only.result.value.services.length === 2);
  assert.ok(!only.asked.some(u => u.includes('safe_deposit_box')));
});

test('the script: no login is an error, one API that does not answer is not', async () => {
  await assert.rejects(runScript({ stand: '', only: [] }, () => ({ ok: true, status: 200, redirected: true })), /Anmeldung/);
  const r = await runScript({ stand: '', only: [] }, u => (u.includes('/city') ? { ok: false, status: 500, redirected: false } : undefined));
  assert.ok(r.result.ok);
  assert.deepEqual(r.result.value.failed, [{ id: 'search/es_search/city', problem: 'antwortet mit 500' }]);
  assert.ok(asBookmark('f("a b")').startsWith('javascript:void%20f('));
});
