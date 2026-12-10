import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureRead, sameFolder, within } from '../src/handles';

const folder = (name: string, queryPermission: () => Promise<PermissionState>) =>
  ({ kind: 'directory', name, queryPermission, isSameEntry: async () => true }) as unknown as FileSystemDirectoryHandle;

test('within: the answer in time - or the late value after the limit', async t => {
  t.mock.method(console, 'warn', () => {});
  assert.equal(await within('fast', 50, Promise.resolve('yes'), 'late'), 'yes');
  assert.equal(await within('never', 10, new Promise<string>(() => {}), 'late'), 'late');
});

test('ensureRead: an unanswered permission question is not asked again - until the answer comes after all', async t => {
  t.mock.method(console, 'warn', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer: (s: PermissionState) => void = () => {};
  const slow = folder('slow', () => new Promise<PermissionState>(resolve => { answer = resolve; }));
  let asked = 0;
  const next = folder('next', async () => { asked++; return 'granted'; });

  const first = ensureRead(slow, false);
  t.mock.timers.tick(5000);
  assert.equal(await first, false);
  // the next folder is not asked, and nothing is compared
  assert.equal(await ensureRead(next, false), false);
  assert.equal(await sameFolder(next, slow), false);
  assert.equal(asked, 0);

  // the browser was merely slow: with its answer the questions go on
  answer('granted');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await ensureRead(next, false), true);
  assert.equal(asked, 1);
  assert.equal(await sameFolder(next, slow), true);
});

test('ensureRead: access granted after the time limit of the prompt counts from then on', async t => {
  t.mock.method(console, 'warn', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer: (s: PermissionState) => void = () => {};
  let queries = 0;
  const late = {
    kind: 'directory', name: 'late',
    queryPermission: async () => { queries++; return 'prompt'; },
    requestPermission: () => new Promise<PermissionState>(resolve => { answer = resolve; }),
  } as unknown as FileSystemDirectoryHandle;

  const first = ensureRead(late);
  // the query answers at once, then the prompt is open
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(30000);
  assert.equal(await first, false);
  // no second prompt while the first is open
  assert.equal(await ensureRead(late), false);

  answer('granted');
  await new Promise(resolve => setImmediate(resolve));
  const before = queries;
  assert.equal(await ensureRead(late), true);
  // granted in this session: the browser is not asked again
  assert.equal(queries, before);
});
