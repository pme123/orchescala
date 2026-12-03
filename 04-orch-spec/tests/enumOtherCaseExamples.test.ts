// An enum `In` with cases: a worker fetches the variables its In names - by the fields of its
// example. With the example of the first case alone the fields of the other cases never arrive
// (`fileId: Missing required field` although the variable is set), so the export adds the
// examples of the other cases: `.withEnumInExample(In.Simple.example)`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexTypes, otherCaseExamples, scalaFiles } from '../src/scala';
import type { Interaction, ProcessSpec, TypeDef } from '../src/types';

const inT: TypeDef = {
  id: 't-in', name: 'In', kind: 'enum', interactionId: 'ia',
  values: [
    { name: 'Full', fields: [{ id: 'f1', name: 'action', type: 'String' }] },
    { name: 'Simple', fields: [{ id: 'f2', name: 'fileId', type: 'String' }] },
    { name: 'Nothing' },
  ],
};

test('the other cases of an enum In are added to the example - their fields are variables too', () => {
  const ia = { id: 'ia', stepId: 's', kind: 'customTask', name: 'CheckFile', key: 'check-file', inTypeId: 't-in' } as Interaction;
  const spec = { processId: 'acme-demo-statusV1', name: 'acme-demo-statusV1', project: 'acme-demo',
    steps: [{ id: 's', kind: 'service', name: 'check file', status: 'accepted' }], types: [inT], interactions: [ia] } as unknown as ProcessSpec;
  const scala = scalaFiles(spec).map(f => f.content).find(c => c.includes('object CheckFile'))!;
  // a case without fields is its own value
  assert.match(scala, /lazy val example = customTask\(\n    In\.example,\n    [^\n]+\n  \)\.withEnumInExample\(In\.Simple\.example\)\.withEnumInExample\(In\.Nothing\)\n/);
});

test('a class has no other cases; the minimal example takes the minimal ones; the case used is left out', () => {
  const idx = indexTypes([inT], null);
  assert.deepEqual(otherCaseExamples({ ...inT, kind: 'case', values: undefined, fields: [{ id: 'f', name: 'a', type: 'String' }] }, 'In', idx), []);
  assert.deepEqual(otherCaseExamples(inT, 'Out', idx, { minimal: true }), ['.withEnumOutExample(Out.Simple.exampleMinimal)', '.withEnumOutExample(Out.Nothing)']);
  assert.deepEqual(otherCaseExamples(inT, 'In', idx, { used: 'Simple' }), ['.withEnumInExample(In.Full.example)', '.withEnumInExample(In.Nothing)']);
});
