// Transaction boundaries (Camunda 7: `camunda:asyncBefore` / `asyncAfter`): read from the diagram
// at the step and at its multi-instance, set at the step and written on export. A parallel
// multi-instance of a worker without one after each instance is a finding - the instances that
// end together collide when the engine counts them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn, mergeSpec } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';
import { collectFindings } from '../src/findings';
import type { ProcessSpec, Step } from '../src/types';
import { installXmlNamespaces } from './xmlNamespaces';

const g = globalThis as unknown as Record<string, unknown>;
g.DOMParser ??= DOMParser;
g.XMLSerializer ??= class { serializeToString(doc: { toString(): string }) { return doc.toString(); } };
installXmlNamespaces();

const bpmn = (task = '', loop = '', sequential = false) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" xmlns:modeler="http://camunda.org/schema/modeler/1.0" modeler:executionPlatform="Camunda Platform" id="d" targetNamespace="x">
  <bpmn:process id="acme-lettersV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:serviceTask id="SendLettersTask" name="Send Letters" camunda:type="external" camunda:topic="acme-send-letter"${task}><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
      <bpmn:multiInstanceLoopCharacteristics${sequential ? ' isSequential="true"' : ''} camunda:collection="letters" camunda:elementVariable="letter"${loop} />
    </bpmn:serviceTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="SendLettersTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="SendLettersTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const read = (xml: string): ProcessSpec => ({ ...importBpmn(xml, 'letters').spec, engine: 'c7' as const });
const stepOf = (s: ProcessSpec) => allSteps(s.steps).find(x => x.id === 'SendLettersTask')!;
const patch = (s: ProcessSpec, p: Partial<Step>): ProcessSpec =>
  ({ ...s, steps: s.steps.map(x => (x.id === 'SendLettersTask' ? { ...x, ...p } : x)) });
const loopTag = (xml: string) => /<bpmn:multiInstanceLoopCharacteristics[^>]*>/.exec(xml)![0];
const taskTag = (xml: string) => /<bpmn:serviceTask[^>]*>/.exec(xml)![0];

test('read: at the step and at each instance - only what is set; the old camunda:async is asyncBefore', () => {
  const none = stepOf(read(bpmn()));
  assert.equal(none.asyncBefore, undefined);
  assert.equal(none.multiInstance?.asyncAfter, undefined);
  const s = stepOf(read(bpmn(' camunda:asyncBefore="true"', ' camunda:asyncAfter="true"')));
  assert.equal(s.asyncBefore, true);
  assert.equal(s.asyncAfter, undefined);
  assert.equal(s.multiInstance?.asyncAfter, true);
  assert.equal(s.multiInstance?.asyncBefore, undefined);
  assert.equal(stepOf(read(bpmn(' camunda:async="true"'))).asyncBefore, true);
});

test('write: set at the step it goes into the diagram, false takes it out, no value leaves the diagram', () => {
  const xml = bpmn(' camunda:asyncBefore="true"');
  const spec = read(xml);
  const set = writeBpmn(xml, patch(spec, { asyncAfter: true, multiInstance: { ...stepOf(spec).multiInstance, asyncAfter: true } })).xml;
  assert.match(taskTag(set), /camunda:asyncBefore="true"/);
  assert.match(taskTag(set), /camunda:asyncAfter="true"/);
  assert.match(loopTag(set), /camunda:asyncAfter="true"/);
  const off = writeBpmn(xml, patch(spec, { asyncBefore: false })).xml;
  assert.doesNotMatch(taskTag(off), /async/);
  // a specification that says nothing: the diagram keeps what it has
  const { asyncBefore: _, ...silent } = stepOf(spec);
  assert.match(taskTag(writeBpmn(xml, { ...spec, steps: spec.steps.map(x => (x.id === 'SendLettersTask' ? silent as Step : x)) }).xml), /camunda:asyncBefore="true"/);
  // the old spelling goes with it
  assert.doesNotMatch(taskTag(writeBpmn(bpmn(' camunda:async="true"'), patch(read(bpmn(' camunda:async="true"')), { asyncBefore: false })).xml), /async/);
});

test('sync: what is set at the step stays, a specification without a value takes that of the diagram', () => {
  const xml = bpmn('', ' camunda:asyncAfter="true"');
  // set at the step, the diagram (without it) did not change: it stays
  const spec = read(bpmn());
  const edited = patch(spec, { asyncBefore: true, multiInstance: { ...stepOf(spec).multiInstance, asyncAfter: true } });
  const kept = stepOf(mergeSpec(read(bpmn()), edited, read(bpmn())).spec);
  assert.equal(kept.asyncBefore, true);
  assert.equal(kept.multiInstance?.asyncAfter, true);
  // taken out at the step, the diagram still has it: it stays taken out - the export removes it
  const out = patch(read(xml), { multiInstance: { ...stepOf(read(xml)).multiInstance, asyncAfter: false } });
  assert.equal(stepOf(mergeSpec(read(xml), out, read(xml)).spec).multiInstance?.asyncAfter, false);
  // set in the diagram since: the diagram's
  const off = patch(read(bpmn()), { asyncBefore: false });
  assert.equal(stepOf(mergeSpec(read(bpmn(' camunda:asyncBefore="true"')), off, read(bpmn())).spec).asyncBefore, true);
  // an older specification that never read them: the diagram's
  const old = patch(read(xml), { multiInstance: { collection: 'letters', element: 'letter' } });
  assert.equal(stepOf(mergeSpec(read(xml), old, read(xml)).spec).multiInstance?.asyncAfter, true);
});

const warnings = (xml: string, engine: 'c7' | 'c8' = 'c7') => {
  const spec = { ...read(xml), engine };
  return (collectFindings(spec, null, spec.steps).get('SendLettersTask')?.warnings ?? []).filter(w => /Transaktionsgrenze/.test(w));
};

test('finding: a parallel multi-instance of a worker without a boundary after each instance', () => {
  assert.equal(warnings(bpmn()).length, 1);
  // with it, in sequence, or in Camunda 8: none
  assert.deepEqual(warnings(bpmn('', ' camunda:asyncAfter="true"')), []);
  assert.deepEqual(warnings(bpmn('', '', true)), []);
  assert.deepEqual(warnings(bpmn(), 'c8'), []);
  // a boundary of the whole multi-instance does not help the instances
  assert.equal(warnings(bpmn(' camunda:asyncAfter="true"')).length, 1);
});
