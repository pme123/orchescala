// An old process ID («alter Name») keeps no naming convention - not even the three parts -
// and still has its project.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkProcessId, projectOfProcessId } from '../src/poolIds';

test('a two-part ID is an error - unless it is an old name', () => {
  assert.equal(checkProcessId('acme-addresschange')?.level, 'error');
  assert.equal(checkProcessId('acme-addresschange', ['acme-savings'], true), null);
});

test('so the checkbox «alter Name» is offered for a two-part ID', () => {
  // offered where the convention does not fit, but the old name would
  const offer = (id: string) => !!checkProcessId(id, [], false) && !checkProcessId(id, [], true);
  assert.equal(offer('acme-addresschange'), true);
  assert.equal(offer('acme-savings-openSavingsV1'), false);
});

test('an old name still needs an ID', () => {
  assert.equal(checkProcessId('  ', [], true)?.level, 'error');
});

test('the project of an old name is still found', () => {
  // by convention
  assert.equal(projectOfProcessId('acme-savings-openSavingsV1'), 'acme-savings');
  // two parts: the whole ID is the project
  assert.equal(projectOfProcessId('acme-addresschange'), 'acme-addresschange');
  // a known project wins - also one with more parts
  assert.equal(projectOfProcessId('acme-core-banking-open-account', ['acme-core', 'acme-core-banking']), 'acme-core-banking');
  assert.equal(projectOfProcessId('acme-addresschange', ['acme-addresschange']), 'acme-addresschange');
  // otherwise the first two parts, as the BPMN import has it
  assert.equal(projectOfProcessId('acme-savings-open-account'), 'acme-savings');
});
