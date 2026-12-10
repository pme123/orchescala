// The lock of a run: only the spec of the project the run is for - a folder can hold several projects.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lockedBy } from '../src/platform/lock';

test('a run locks the spec of its project - the other projects of the folder stay free', () => {
  assert.equal(lockedBy('acme-demo', 'acme-demo'), true);
  assert.equal(lockedBy('acme-demo', ' acme-demo '), true);
  assert.equal(lockedBy('acme-demo', 'other-demo'), false);
  // a longer name is another project
  assert.equal(lockedBy('acme-demo', 'acme-demo-worker'), false);
});

test('a spec without a project belongs to no run - and without a run nothing is locked', () => {
  assert.equal(lockedBy('acme-demo', undefined), false);
  assert.equal(lockedBy('acme-demo', null), false);
  assert.equal(lockedBy('acme-demo', ''), false);
  assert.equal(lockedBy(undefined, 'acme-demo'), false);
  assert.equal(lockedBy(undefined, undefined), false);
});
