// The ID of a user task is given once: from the label as long as it has only the one the modeler
// drew. After that it stays when the label changes - the domain (`val name`), forms and running
// instances know the task by it. The other elements still follow their name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conventionalId, derivable } from '../src/stepIds';
import type { StepKind } from '../src/types';

const step = (id: string, name: string, kind: StepKind = 'user') => ({ id, name, kind });

test('a user task without an ID of its own gets one from the label', () => {
  for (const id of ['Activity_193o2a9', 'UserTask_0k3x9qz', 'Task_1abc234']) assert.ok(derivable(step(id, 'Close Account')), id);
  assert.equal(conventionalId(step('Activity_193o2a9', 'Close Account'), () => false), 'CloseAccountTask');
});

test('a user task keeps the ID it has when the label changes', () => {
  // by convention, by another one of the company, a name after an underscore
  for (const id of ['CloseAccountTask', 'ApproveOrderUT', 'Approve', 'Activity_approve']) assert.ok(!derivable(step(id, 'Close the Account')), id);
});

test('without a label there is nothing to derive', () => {
  assert.ok(!derivable(step('Activity_193o2a9', '')));
  assert.ok(!derivable(step('Activity_193o2a9', 'Activity_193o2a9')));
});

test('the ID of the other elements follows the name', () => {
  for (const kind of ['service', 'call', 'gateway', 'event'] as const) assert.ok(derivable(step('GetAccountTask', 'Get Accounts', kind)), kind);
});
