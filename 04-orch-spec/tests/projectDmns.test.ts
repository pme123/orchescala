// On create and on sync the app fetches the tables of the matched decisions
// from the own project folder — they can then be edited at the step right away.
// The folder access (IndexedDB, directory handles) is faked here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { diffDmn, dmnEngine } from '../src/dmn';
import { checkProjectDmns, findDmnInProject, replaceProjectDmns, findProjectDmns, notFoundMessage, saveProjectDmns, withDmnFiles, withProjectTables, type SaveDmn } from '../src/dmnProject';
import type { Model, ProcessSpec } from '../src/types';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

type Tree = { [name: string]: Tree | string };

/** a ready-made handle in a tree (e.g. one whose listing fails) */
const isHandle = (v: unknown): boolean => typeof v === 'object' && v !== null && (v as { kind?: unknown }).kind === 'directory';

/** a folder in memory — subfolders as objects, files as text */
function dir(name: string, tree: Tree): unknown {
  return {
    kind: 'directory', name,
    queryPermission: async () => 'granted',
    getDirectoryHandle: async (n: string) => {
      const sub = tree[n];
      if (!sub || typeof sub === 'string') throw new Error(`NotFound: ${n}`);
      return isHandle(sub) ? sub : dir(n, sub);
    },
    entries: async function* () {
      for (const [n, v] of Object.entries(tree)) {
        yield [n, typeof v === 'string' ? { kind: 'file', name: n, getFile: async () => ({ text: async () => v }) } : dir(n, v)];
      }
    },
  };
}

/** IndexedDB with the remembered handles — only what getHandle needs */
function fakeIndexedDb(handles: Record<string, unknown>) {
  const request = <T>(result: T) => {
    const req: { result: T; onsuccess?: () => void } = { result };
    setTimeout(() => req.onsuccess?.());
    return req;
  };
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
    open: () => request({
      transaction: () => ({ objectStore: () => ({ get: (key: string) => request(handles[key] ?? null) }) }),
    }),
  };
}

const dmn = (id: string) => `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="Definitions_1" name="DRD" namespace="http://camunda.org/schema/1.0/dmn">
  <decision id="${id}" name="${id}">
    <decisionTable id="DecisionTable_1">
      <input id="Input_1" label="subStatusKey"><inputExpression id="Expr_1" typeRef="string"><text>subStatusKey</text></inputExpression></input>
      <output id="Output_1" label="subStatusNr" name="subStatusNr" typeRef="number" />
    </decisionTable>
  </decision>
</definitions>`;

const spec = (interactions: ProcessSpec['interactions']): ProcessSpec => ({
  slug: 'acme-bpmn-sendevent', processId: 'acme-bpmn-sendEvent', engine: 'c8', steps: [], interactions,
} as unknown as ProcessSpec);

const decision = (id: string, key: string, dmnFile?: string) =>
  ({ id, stepId: `${id}-step`, kind: 'decision' as const, name: `${id}Dmn`, key, ...(dmnFile ? { dmnFile } : {}) });

const model = {
  projects: [
    { id: 'p-own', name: 'acme-bpmn', path: '', types: 0, root: 'projects' },
    { id: 'p-other', name: 'acme-other', path: '', types: 0, root: 'projects' },
  ],
} as unknown as Model;

/** a folder whose listing fails — like a file that cannot be read */
const broken = {
  kind: 'directory', name: 'camunda8', queryPermission: async () => 'granted',
  getDirectoryHandle: async () => { throw new Error('NotFound'); },
  entries: async function* () { yield* []; throw new Error('NotReadableError'); },
};

fakeIndexedDb({
  'project:p-broken': dir('acme-broken', { src: { main: { resources: { camunda8: broken as unknown as Tree } } } }),
  'root:projects': dir('projects', {
    'acme-bpmn': { src: { main: { resources: {
      camunda8: { 'bpmn-map-actions.dmn': dmn('acme-bpmn-map-actions'), 'notes.txt': 'x' },
      camunda: { 'bpmn-map-actions.dmn': dmn('acme-bpmn-map-actions') },
    } } } },
    'acme-other': { src: { main: { resources: { camunda8: { 'other.dmn': dmn('acme-other-rules') } } } } },
  }),
});

test('a matched decision without table finds the table of the own project - without saving anything', async () => {
  const { found, failed } = await findProjectDmns(spec([decision('ia1', 'acme-bpmn-map-actions')]), model);
  assert.deepEqual(failed, []);
  assert.deepEqual(found.map(f => [f.iaId, f.name, f.decisionId, f.file]), [['ia1', 'ia1Dmn', 'acme-bpmn-map-actions', 'bpmn-map-actions.dmn']]);
  assert.match(found[0].xml, /decision id="acme-bpmn-map-actions"/);
  const s = withDmnFiles(spec([decision('ia1', 'acme-bpmn-map-actions')]), found);
  assert.equal(s.interactions?.[0].dmnFile, 'bpmn-map-actions.dmn');
});

test('a decision that already has a table, or one only another project has, is not looked up', async () => {
  const s = spec([decision('ia1', 'acme-bpmn-map-actions', 'kept.dmn'), decision('ia2', 'acme-other-rules')]);
  assert.deepEqual(await findProjectDmns(s, model), { found: [], failed: [] });
  assert.equal(withDmnFiles(s, []), s);
});

/** the tables found for one decision of the own project */
const foundOne = async () => (await findProjectDmns(spec([decision('ia1', 'acme-bpmn-map-actions')]), model)).found;

test('saving: created, kept when already stored (createOnly), failed with the reason', async () => {
  const calls: Array<[string, string, boolean]> = [];
  const ok: SaveDmn = async (slug, id, _xml, opts) => { calls.push([slug, id, !!opts?.createOnly]); return { ok: true }; };
  const saved = await saveProjectDmns('acme-bpmn-sendevent', await foundOne(), ok, { createOnly: true });
  assert.deepEqual([saved.saved.map(f => f.name), saved.kept, saved.failed], [['ia1Dmn'], [], []]);
  assert.deepEqual(calls, [['acme-bpmn-sendevent', 'acme-bpmn-map-actions', true]]);

  // a table already stored beside the spec is not overwritten — it is linked
  const exists: SaveDmn = async () => ({ ok: false, message: 'Datei existiert bereits.', exists: true });
  const kept = await saveProjectDmns('acme-bpmn-sendevent', await foundOne(), exists, { createOnly: true });
  assert.deepEqual([kept.saved, kept.kept.map(f => f.name), kept.failed], [[], ['ia1Dmn'], []]);

  const readOnly: SaveDmn = async () => ({ ok: false, message: 'read only' });
  const failed = await saveProjectDmns('acme-bpmn-sendevent', await foundOne(), readOnly);
  assert.deepEqual([failed.saved, failed.kept, failed.failed], [[], [], ['ia1Dmn: read only']]);
});

test('saving: a throwing write is reported, not swallowed', async () => {
  const throws: SaveDmn = async () => { throw new Error('network down'); };
  const r = await saveProjectDmns('acme-bpmn-sendevent', await foundOne(), throws);
  assert.deepEqual(r.failed, ['ia1Dmn: network down']);
});

test('a folder without access is reported as such - not as a missing table', async () => {
  // the own project under a folder above that this browser has no access to
  const blocked = { projects: [{ id: 'p-own', name: 'acme-bpmn', path: '', types: 0, root: 'elsewhere' }] } as unknown as Model;
  const noAccess: string[] = [];
  const hit = await findDmnInProject('acme-bpmn-map-actions', 'acme-bpmn-sendEvent', blocked, 'c8', undefined, { noAccess });
  assert.equal(hit, null);
  assert.deepEqual(noAccess, ['acme-bpmn']);
  assert.match(notFoundMessage('acme-bpmn-map-actions', 'acme-bpmn-sendEvent', blocked, 'c8', noAccess), /Kein Zugriff auf den Projekt-Ordner «acme-bpmn»/);
});

test('the message names the real cause - no folders, or the table is not there', async () => {
  assert.match(notFoundMessage('x', 'acme-bpmn-sendEvent', { projects: [] } as unknown as Model, 'c8', []), /Keine Projekt-Ordner gemerkt/);
  const noAccess: string[] = [];
  assert.equal(await findDmnInProject('acme-bpmn-unknown', 'acme-bpmn-sendEvent', model, 'c8', undefined, { noAccess }), null);
  assert.deepEqual(noAccess, []);
  assert.match(notFoundMessage('acme-bpmn-unknown', 'acme-bpmn-sendEvent', model, 'c8', noAccess), /camunda8 keine Tabelle «acme-bpmn-unknown»/);
});

test('a table that cannot be read is reported - not taken for "not found"', async () => {
  // src/main/resources/camunda8 resolves to a folder whose listing fails
  const brokenModel = { projects: [{ id: 'p-broken', name: 'acme-broken', path: '', types: 0 }] } as unknown as Model;
  const s = { ...spec([decision('ia1', 'acme-broken-rules')]), processId: 'acme-broken-sendEvent' } as ProcessSpec;
  const r = await findProjectDmns(s, brokenModel);
  assert.deepEqual(r.found, []);
  assert.deepEqual(r.failed, ['ia1Dmn: NotReadableError']);
});

test('linking keeps a table the spec references meanwhile - and skips a vanished interaction', async () => {
  const found = await foundOne();
  const s = spec([decision('ia1', 'acme-bpmn-map-actions', 'own.dmn')]);
  assert.equal(withDmnFiles(s, found), s);
  const gone = spec([decision('other', 'acme-bpmn-map-actions')]);
  assert.equal(withDmnFiles(gone, found), gone);
});

test('no own project folder: still «keine Tabelle» (all folders were searched) - with the hint and the folders without access', () => {
  // the remembered folders exist, but none is the start of the process ID
  const msg = notFoundMessage('acme-bpmn-map-actions', 'other-sendEvent', model, 'c8', ['acme-other']);
  assert.match(msg, /keine Tabelle «acme-bpmn-map-actions»/);
  assert.match(msg, /Keiner der Ordner ist der Anfang der Prozess-ID «other-sendEvent»/);
  assert.match(msg, /Ohne Zugriff, nicht durchsucht: acme-other/);
});

/** a table with rows, made for an engine */
const table = (rows: Array<[string, string]>, engine: 'c7' | 'c8', ids = 'r') => `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" xmlns:modeler="http://camunda.org/schema/modeler/1.0" xmlns:camunda="http://camunda.org/schema/1.0/dmn" id="D" name="D" namespace="n"${engine === 'c8' ? ' modeler:executionPlatform="Camunda Cloud"' : ''}>
  <decision id="acme-sync-map" name="map"${engine === 'c7' ? ' camunda:historyTimeToLive="0"' : ''}>
    <decisionTable id="T">
      <input id="I" label="key"><inputExpression id="E" typeRef="string"><text>key</text></inputExpression></input>
      <output id="O" label="nr" name="nr" typeRef="${engine === 'c7' ? 'integer' : 'number'}" />
      ${rows.map(([i, o], n) => `<rule id="${ids}${n}"><inputEntry id="${ids}i${n}"><text>${i}</text></inputEntry><outputEntry id="${ids}o${n}"><text>${o}</text></outputEntry></rule>`).join('')}
    </decisionTable>
  </decision>
</definitions>`;

const C8 = table([['"a"', '1']], 'c8');
const C7 = table([['"a"', '1'], ['"b"', '2']], 'c7');

/** the own project with a table per engine — C8 is one row behind */
const syncModel = { projects: [{ id: 'p-sync', name: 'acme-sync', path: '', types: 0, root: 'sync' }] } as unknown as Model;
const withSyncProject = () => fakeIndexedDb({
  'root:sync': dir('sync', { 'acme-sync': { src: { main: { resources: { camunda: { 'map.dmn': C7 }, camunda8: { 'map.dmn': C8 } } } } } }),
});
const syncSpec = (engine: 'c7' | 'c8') => ({ ...spec([decision('ia1', 'acme-sync-map', 'map.dmn')]), processId: 'acme-sync-send', engine } as ProcessSpec);

test('tables are compared by content - IDs do not count, rows, order and columns do', () => {
  assert.equal(diffDmn(C8, table([['"a"', '1']], 'c8', 'x'), 'acme-sync-map'), null);
  assert.deepEqual(diffDmn(C8, C7, 'acme-sync-map'), { added: ['"b" → 2'], removed: [], columns: true, order: false });
  const ab = table([['"a"', '1'], ['"b"', '2']], 'c7'), ba = table([['"b"', '2'], ['"a"', '1']], 'c7');
  assert.deepEqual(diffDmn(ab, ba, 'acme-sync-map'), { added: [], removed: [], columns: false, order: true });
  const twice = table([['"a"', '1'], ['"a"', '1']], 'c8');
  assert.deepEqual(diffDmn(twice, C8, 'acme-sync-map')?.removed, ['"a" → 1']);
  assert.deepEqual([dmnEngine(C8), dmnEngine(C7), dmnEngine(dmn('x'))], ['c8', 'c7', undefined]);
  assert.equal(dmnEngine(C8.replace('"Camunda Cloud"', "'Camunda Cloud'")), 'c8');
  // a platform not known here is no guess for Camunda 7
  assert.equal(dmnEngine(C8.replace('Camunda Cloud', 'Camunda Platform 9')), undefined);
  assert.equal(dmnEngine(C8.replace('Camunda Cloud', 'Camunda Platform')), 'c7');
});

test('sync from Camunda 8 to 7: the table of the other engine is to be replaced by the one under camunda', async () => {
  withSyncProject();
  const r = await checkProjectDmns(syncSpec('c7'), 'c8', syncModel, async () => C8);
  assert.equal(r.checks.length, 1);
  assert.deepEqual([r.checks[0].take, r.checks[0].otherEngine, r.checks[0].diff?.added], [true, 'c8', ['"b" → 2']]);
  assert.equal(r.checks[0].project?.xml, C7);
  // also when the process went to Camunda 7 earlier — the file says what it was made for
  assert.equal((await checkProjectDmns(syncSpec('c7'), 'c7', syncModel, async () => C8)).checks[0].take, true);
});

test('a table whose file names no engine: it was made for the engine the process had until now', async () => {
  withSyncProject();
  const bare = C8.replace(' modeler:executionPlatform="Camunda Cloud"', '');
  assert.equal(dmnEngine(bare), undefined);
  // the process goes from Camunda 8 to 7: the table is likely the one of Camunda 8 - said, but
  // not ticked: it is a guess, and replacing overwrites
  const r = await checkProjectDmns(syncSpec('c7'), 'c8', syncModel, async () => bare);
  assert.deepEqual([r.checks[0].otherEngine, r.checks[0].take], ['c8', false]);
  // a spec without an engine is Camunda 7 - one going to Camunda 8 likewise
  const toC8 = await checkProjectDmns(syncSpec('c8'), undefined, syncModel, async () => bare.replace(/typeRef="number"/, 'typeRef="integer"'));
  assert.deepEqual([toC8.checks[0].otherEngine, toC8.checks[0].take], ['c7', false]);
  // it stays on Camunda 8: only the differing rows, not taken
  const same = await checkProjectDmns(syncSpec('c8'), 'c8', syncModel, async () => table([['"a"', '1'], ['"x"', '2']], 'c8').replace(' modeler:executionPlatform="Camunda Cloud"', ''));
  assert.deepEqual([same.checks[0].otherEngine, same.checks[0].take, same.checks[0].diff?.removed], [undefined, false, ['"x" → 2']]);
});

test('a stored table that cannot be read: said, and ticked to be replaced - not shown as all rows removed', async () => {
  withSyncProject();
  for (const broken of ['<definitions', '<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/"><decision id="other"/></definitions>']) {
    const r = await checkProjectDmns(syncSpec('c7'), 'c7', syncModel, async () => broken);
    assert.deepEqual([r.checks[0]?.unreadable, r.checks[0]?.take, r.checks[0]?.diff, r.failed], [true, true, null, []], broken);
  }
});

test('same engine: a table that differs is shown, but not taken by default - it may be edited here', async () => {
  withSyncProject();
  const edited = table([['"a"', '9']], 'c7');
  const r = await checkProjectDmns(syncSpec('c7'), 'c7', syncModel, async () => edited);
  assert.deepEqual([r.checks[0].take, r.checks[0].otherEngine, r.checks[0].diff?.removed], [false, undefined, ['"a" → 9']]);
});

test('a table like the one in the project is only counted, a missing one is taken', async () => {
  withSyncProject();
  assert.deepEqual(await checkProjectDmns(syncSpec('c7'), 'c7', syncModel, async () => C7), { checks: [], same: 1, failed: [], noAccess: [] });
  const r = await checkProjectDmns(syncSpec('c7'), 'c7', syncModel, async () => null);
  assert.deepEqual([r.checks[0].missing, r.checks[0].take], [true, true]);
});

test('a table of the other engine without one in the project is reported, nothing to take', async () => {
  fakeIndexedDb({ 'root:sync': dir('sync', { 'acme-sync': { src: { main: { resources: { camunda8: { 'map.dmn': C8 } } } } } }) });
  const r = await checkProjectDmns(syncSpec('c7'), 'c8', syncModel, async () => C8);
  assert.deepEqual([r.checks[0].project, r.checks[0].take, r.checks[0].otherEngine], [null, false, 'c8']);
});

test('a folder without access is named - the tables were not compared', async () => {
  fakeIndexedDb({});
  const r = await checkProjectDmns(syncSpec('c7'), 'c7', syncModel, async () => C7);
  assert.deepEqual([r.noAccess, r.checks, r.same], [['acme-sync'], [], 0]);
});

test('taking the table: file name, In and Out follow it', async () => {
  withSyncProject();
  const { checks } = await checkProjectDmns(syncSpec('c7'), 'c8', syncModel, async () => C8);
  const s = withProjectTables(syncSpec('c7'), [checks[0].project!]);
  const ia = s.interactions![0];
  assert.deepEqual([ia.dmnFile, ia.decisionResult], ['map.dmn', 'singleEntry']);
  assert.deepEqual(s.types!.find(t => t.id === ia.outTypeId)?.fields?.map(f => [f.name, f.type]), [['nr', 'Int']]);
});

test('replacing: only a table still as compared - one saved meanwhile is stale, one that was missing is only created', async () => {
  withSyncProject();
  const { checks } = await checkProjectDmns(syncSpec('c7'), 'c8', syncModel, async () => C8);
  const t = checks[0].project!;
  assert.equal(t.before, C8);
  const writes: Array<[string, boolean]> = [];
  const save: SaveDmn = async (_s, _id, xml, opts) => { writes.push([xml, !!opts?.createOnly]); return { ok: true }; };
  // unchanged since: replaced, overwriting
  const ok = await replaceProjectDmns('s', [t], async () => C8, save);
  assert.deepEqual([ok.saved.map(d => d.name), ok.stale, writes], [['ia1Dmn'], [], [[C7, false]]]);
  // edited at the step meanwhile: not written
  writes.length = 0;
  const edited = await replaceProjectDmns('s', [t], async () => table([['"a"', '7']], 'c8'), save);
  assert.deepEqual([edited.saved, edited.stale.map(d => d.name), writes], [[], ['ia1Dmn'], []]);
  // not there when compared (or not readable): only created - one that is there after all stays
  const exists: SaveDmn = async (_s, _id, _x, opts) => (opts?.createOnly ? { ok: false, message: 'exists', exists: true } : { ok: true });
  const gone = await replaceProjectDmns('s', [{ ...t, before: null }], async () => null, exists);
  assert.deepEqual([gone.saved, gone.stale.map(d => d.name), gone.failed], [[], ['ia1Dmn'], []]);
  // a read that throws is reported, nothing written
  writes.length = 0;
  const throws = await replaceProjectDmns('s', [t], async () => { throw new Error('offline'); }, save);
  assert.deepEqual([throws.failed, writes], [['ia1Dmn: offline'], []]);
});

test('a load that fails while comparing: said as not read, nothing to tick', async () => {
  withSyncProject();
  const r = await checkProjectDmns(syncSpec('c7'), 'c7', syncModel, async () => { throw new Error('offline'); });
  assert.deepEqual([r.checks, r.failed], [[], ['ia1Dmn: offline']]);
});
