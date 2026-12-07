// A step that waits for a message (catch event, receive task) has no inputs: the sender fills
// its In. What the message brings is what its outputs read, and it arrives as process variables.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProcessSpec, Step } from '../src/types.ts';
import { resultNames, variablesByStep } from '../src/feel.ts';
import { missingRequiredInputs } from '../src/findings.ts';
import { withoutRetiredFields } from '../src/specLoad.ts';

const wait = (extra: Partial<Step> = {}): Step => ({
  id: 'wait', kind: 'event', eventKind: 'message', eventDirection: 'catch', name: 'document signed',
  messageName: 'acme-demo-documentSigned', status: 'accepted', ...extra,
} as Step);

const spec = (step: Step, engine: 'c7' | 'c8' = 'c8'): ProcessSpec => ({
  processId: 'acme-demo-orderV1', name: 'acme-demo-orderV1', project: 'acme-demo', engine,
  steps: [step, { id: 'after', kind: 'service', name: 'after', status: 'accepted' }],
  types: [{ id: 't-in', name: 'DocumentSigned.In', kind: 'class', fields: [{ id: 'f1', name: 'fileIdSigned', type: 'String' }] }],
  interactions: [{ id: 'ia', stepId: 'wait', kind: 'message', name: 'DocumentSigned', key: 'acme-demo-documentSigned', inTypeId: 't-in' }],
} as unknown as ProcessSpec);

test('a waiting message: no required input is missing', () => {
  assert.deepEqual(missingRequiredInputs(wait(), spec(wait()), null), []);
});

test('a waiting message: input rows of before are dropped on load - outputs stay', () => {
  const step = wait({ inputs: [{ name: 'fileIdSigned', expression: '= fileIdSigned' }], outputs: [{ name: 'signedFile', expression: '= fileIdSigned' }] });
  const loaded = withoutRetiredFields(spec(step)).steps[0];
  assert.equal(loaded.inputs, undefined);
  assert.deepEqual(loaded.outputs, [{ name: 'signedFile', expression: '= fileIdSigned' }]);
  // a throwing message keeps its inputs
  const thrown = wait({ eventDirection: 'throw', inputs: [{ name: 'fileIdSigned', expression: '= fileIdSigned' }] });
  assert.equal(withoutRetiredFields(spec(thrown)).steps[0].inputs?.length, 1);
});

test('a waiting message: its In is what an output reads', () => {
  assert.deepEqual(resultNames(wait(), spec(wait()), null, null), ['fileIdSigned']);
});

test('a waiting message: its In arrives as process variables after the step', () => {
  const s = spec(wait());
  const names = (id: string) => (variablesByStep(s, null).get(id) ?? []).map(v => v.name);
  assert.equal(names('wait').includes('fileIdSigned'), false);
  assert.equal(names('after').includes('fileIdSigned'), true);
});

test('a waiting message with outputs: Camunda 8 keeps only what they name, Camunda 7 all of it', () => {
  const step = wait({ outputs: [{ name: 'signedFile', expression: '= fileIdSigned' }] });
  const names = (engine: 'c7' | 'c8') => (variablesByStep(spec(step, engine), null).get('after') ?? []).map(v => v.name);
  assert.deepEqual(names('c8').filter(n => /signed/i.test(n)), ['signedFile']);
  assert.deepEqual(names('c7').filter(n => /signed/i.test(n)).sort(), ['fileIdSigned', 'signedFile']);
});
