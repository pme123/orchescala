// The description of an interaction is the `descr` of its object - the export does not write it
// a second time as a doc comment above the object.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scalaFiles } from '../src/scala';
import type { Interaction, ProcessSpec, TypeDef } from '../src/types';

const inT: TypeDef = { id: 't-in', name: 'In', kind: 'case', interactionId: 'ia', fields: [{ id: 'f1', name: 'clientKey', type: 'Long' }] };

test('the description of an interaction is written once: as descr', () => {
  const ia = { id: 'ia', stepId: 's', kind: 'customTask', name: 'ExtractKey', key: 'extract-key', inTypeId: 't-in',
    descr: 'Extracts the key of the client:\n\nonly of an active client' } as Interaction;
  const spec = { processId: 'acme-demo-statusV1', name: 'acme-demo-statusV1', project: 'acme-demo',
    steps: [{ id: 's', kind: 'service', name: 'extract key', status: 'accepted' }], types: [inT], interactions: [ia] } as unknown as ProcessSpec;
  const scala = scalaFiles(spec).map(f => f.content).find(c => c.includes('object ExtractKey'))!;
  assert.equal(scala.split('Extracts the key of the client').length - 1, 1);
  assert.match(scala, /val descr: String =\s+"""Extracts the key of the client:/);
  assert.doesNotMatch(scala, /\*\/\s*object ExtractKey/);
});
