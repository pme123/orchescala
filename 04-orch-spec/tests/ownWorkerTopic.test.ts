// A worker of the process that does not exist yet: its topic from the process and a name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interactionKind, ownWorkerTopic, suggestName } from '../src/interactions';
import type { Step } from '../src/types';

const processId = 'acme-print-createPrintJobV1';

test('the topic is the process and the name as a Scala object', () => {
  assert.equal(ownWorkerTopic(processId, 'Create printing information'), `${processId}-CreatePrintingInformation`);
  assert.equal(ownWorkerTopic(processId, 'Prüfung der Adresse Task'), `${processId}-PruefungDerAdresse`);
});

test('no topic without a process or a usable name', () => {
  assert.equal(ownWorkerTopic('', 'Create'), null);
  assert.equal(ownWorkerTopic(processId, '  '), null);
  assert.equal(ownWorkerTopic(processId, '…'), null);
});

test('a step with that topic is a worker of the process, named after the topic', () => {
  const topic = ownWorkerTopic(processId, 'Create printing information')!;
  const step = { id: 'Task_1', kind: 'service', name: 'Create printing information', topic } as Step;
  assert.equal(interactionKind(step, processId), 'customTask');
  assert.equal(suggestName(step, 'customTask', processId), 'CreatePrintingInformation');
});
