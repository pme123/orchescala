import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickerTypes } from '../src/filePick';

test('pickerTypes: extensions get a neutral MIME type', () => {
  assert.deepEqual(pickerTypes('.bpmn,.xml'), [{ description: 'BPMN, XML', accept: { 'application/octet-stream': ['.bpmn', '.xml'] } }]);
});

test('pickerTypes: extensions go with the MIME type next to them, wildcards stay on their own', () => {
  assert.deepEqual(pickerTypes('application/json,.json'), [{ description: 'JSON', accept: { 'application/json': ['.json'] } }]);
  assert.deepEqual(pickerTypes('image/*'), [{ description: 'Dateien', accept: { 'image/*': [] } }]);
  assert.deepEqual(pickerTypes('image/png, image/svg+xml')[0].accept, { 'image/png': [], 'image/svg+xml': [] });
});

test('pickerTypes: nothing to accept - no types', () => {
  assert.deepEqual(pickerTypes(''), []);
});

test('pickerTypes: extensions next to a wildcard only - the wildcard stays, the extensions get the neutral type', () => {
  assert.deepEqual(pickerTypes('.json,image/*')[0].accept, { 'image/*': [], 'application/octet-stream': ['.json'] });
});

// ── chooseFile: the picker and its failures, with stand-ins for the browser ──
import { chooseFile } from '../src/filePick';

function browser(pick: (o: { types?: unknown }) => Promise<unknown[]>) {
  const g = globalThis as unknown as { window?: unknown; DataTransfer?: unknown };
  const before = { window: g.window, DataTransfer: g.DataTransfer };
  g.window = { showOpenFilePicker: pick };
  g.DataTransfer = class { files: unknown[] = []; items = { add: (f: unknown) => { this.files.push(f); } }; };
  const input = { accept: '.json', multiple: false, files: null as unknown, clicks: 0, changes: 0,
    click() { this.clicks++; }, dispatchEvent() { this.changes++; return true; } };
  return { input, el: input as unknown as HTMLInputElement, restore: () => { g.window = before.window; g.DataTransfer = before.DataTransfer; } };
}
const abort = () => Object.assign(new Error('closed'), { name: 'AbortError' });

test('chooseFile: the chosen file arrives at the input with a change', async () => {
  const b = browser(async () => [{ getFile: async () => 'the file' }]);
  try {
    await chooseFile(b.el);
    assert.deepEqual(b.input.files, ['the file']);
    assert.deepEqual([b.input.changes, b.input.clicks], [1, 0]);
  } finally { b.restore(); }
});

test('chooseFile: a closed dialog does nothing', async () => {
  const b = browser(async () => { throw abort(); });
  try {
    await chooseFile(b.el);
    assert.deepEqual([b.input.changes, b.input.clicks], [0, 0]);
  } finally { b.restore(); }
});

test('chooseFile: types the browser refuses - asked again without them', async t => {
  t.mock.method(console, 'warn', () => {});
  const calls: boolean[] = [];
  const b = browser(async o => { calls.push('types' in o); if ('types' in o) throw new TypeError('types'); return [{ getFile: async () => 'f' }]; });
  try {
    await chooseFile(b.el);
    assert.deepEqual(calls, [true, false]);
    assert.deepEqual([b.input.changes, b.input.clicks], [1, 0]);
  } finally { b.restore(); }
});

test('chooseFile: a picker that fails or a file that cannot be read - the dialog of the input', async t => {
  t.mock.method(console, 'warn', () => {});
  const failing = browser(async () => { throw new Error('no picker today'); });
  try {
    await chooseFile(failing.el);
    assert.deepEqual([failing.input.changes, failing.input.clicks], [0, 1]);
  } finally { failing.restore(); }
  const gone = browser(async () => [{ getFile: async () => { throw new DOMException('gone', 'NotFoundError'); } }]);
  try {
    await chooseFile(gone.el);
    assert.deepEqual([gone.input.changes, gone.input.clicks], [0, 1]);
  } finally { gone.restore(); }
});
