// The first case of an ADT has empty parameters (`case None()`): it is a class, not a value.
// `In.None` alone is no `In` - the enum's example names the case's own example (`In.None.example`),
// and the case gets its object with that example.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scalaFiles } from '../src/scala';
import type { Interaction, ProcessSpec, TypeDef } from '../src/types';

const exported = (values: unknown[]): string => {
  const inT = { id: 't-in', name: 'In', kind: 'enum', interactionId: 'ia', fields: [], values } as unknown as TypeDef;
  const outT = { id: 't-out', name: 'Out', kind: 'case', interactionId: 'ia', fields: [{ name: 'ok', type: 'Boolean' }] } as unknown as TypeDef;
  const ia = { id: 'ia', stepId: 's', kind: 'customTask', name: 'EvalResponse', key: 'eval-response', inTypeId: 't-in', outTypeId: 't-out' } as Interaction;
  const spec = { processId: 'acme-demo-evalV1', name: 'acme-demo-evalV1', project: 'acme-demo', steps: [{ id: 's', kind: 'service', name: 'eval', status: 'accepted' }], types: [inT, outT], interactions: [ia] } as unknown as ProcessSpec;
  return scalaFiles(spec).map(f => f.content).find(c => c.includes('object EvalResponse'))!;
};

test('ADT example: a first case with empty parameters is named with its example', () => {
  const content = exported([
    { name: 'None', emptyParams: true },
    { name: 'Email', fields: [{ name: 'emailBody', type: 'String' }] },
  ]);
  assert.match(content, /case None\(\)/);
  assert.match(content, /lazy val example: In = In\.None\.example\b/);
  assert.match(content, /lazy val exampleMinimal: In = In\.None\.exampleMinimal\b/);
  assert.match(content, /object None:\n\s+lazy val example: In\.None = In\.None\(\)/);
  assert.doesNotMatch(content, /: In = In\.None\s*$/m);
});

test('ADT example: a first case without parameters is a value itself', () => {
  const content = exported([
    { name: 'Unknown' },
    { name: 'Email', fields: [{ name: 'emailBody', type: 'String' }] },
  ]);
  assert.match(content, /lazy val example: In = In\.Unknown\s*$/m);
  assert.doesNotMatch(content, /object Unknown:/);
});
