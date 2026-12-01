// A multi-instance without a collection: a number of runs (`<bpmn:loopCardinality>`, Camunda 7).
// It is read, shown at the step and written - what the diagram says stays in its notation.
// And a script task shows what the diagram runs (`<bpmn:script>`), without rewriting it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn, mergeSpec } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';
import type { ProcessSpec, Step } from '../src/types';
import { installXmlNamespaces } from './xmlNamespaces';

const g = globalThis as unknown as Record<string, unknown>;
g.DOMParser ??= DOMParser;
g.XMLSerializer ??= class { serializeToString(doc: { toString(): string }) { return doc.toString(); } };
installXmlNamespaces();

const CARD = '<bpmn:loopCardinality xsi:type="bpmn:tFormalExpression">${documents.elements().size()}</bpmn:loopCardinality>';
const bpmn = (mi: string, platform = 'Camunda Platform') => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" xmlns:modeler="http://camunda.org/schema/modeler/1.0" modeler:executionPlatform="${platform}" id="d" targetNamespace="x">
  <bpmn:process id="acme-lettersV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:scriptTask id="MergeIds" name="Merge Ids" scriptFormat="groovy" camunda:resultVariable="ids"><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
      <bpmn:multiInstanceLoopCharacteristics isSequential="true">
        ${mi}
      </bpmn:multiInstanceLoopCharacteristics>
      <bpmn:script>ids = execution.getVariable("ids")
        ids + "," + execution.getVariable("docId" + loopCounter)</bpmn:script>
    </bpmn:scriptTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="MergeIds"/>
    <bpmn:sequenceFlow id="f2" sourceRef="MergeIds" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const stepOf = (s: ProcessSpec) => allSteps(s.steps).find(x => x.id === 'MergeIds')!;
const withMi = (s: ProcessSpec, mi: Step['multiInstance']): ProcessSpec =>
  ({ ...s, steps: s.steps.map(x => (x.id === 'MergeIds' ? { ...x, multiInstance: mi } : x)) });

test('the number of runs is read as FEEL - and stays in the diagram as it is', () => {
  const spec = { ...importBpmn(bpmn(CARD), 'letters').spec, engine: 'c7' as const };
  assert.deepEqual(stepOf(spec).multiInstance, { cardinality: 'count(documents)', sequential: true });
  const out = writeBpmn(bpmn(CARD), spec);
  assert.ok(out.xml.includes(CARD));
  assert.deepEqual(out.issues.filter(i => i.where === 'Mehrfachausführung'), []);
});

test('a changed number is written, an emptied one leaves the diagram', () => {
  const spec = { ...importBpmn(bpmn(CARD), 'letters').spec, engine: 'c7' as const };
  const changed = writeBpmn(bpmn(CARD), withMi(spec, { cardinality: 'count(letters)', sequential: true }));
  assert.match(changed.xml, /<bpmn:loopCardinality xsi:type="bpmn:tFormalExpression">\$\{letters\.[^<]*size\(\)\}<\/bpmn:loopCardinality>/);
  assert.equal(stepOf(importBpmn(changed.xml, 'letters').spec).multiInstance?.cardinality, 'count(letters)');
  const fixed = writeBpmn(bpmn(''), withMi(spec, { cardinality: '3', sequential: true }));
  assert.match(fixed.xml, /<bpmn:loopCardinality xsi:type="bpmn:tFormalExpression">[^<]*3[^<]*<\/bpmn:loopCardinality>/);
  const gone = writeBpmn(bpmn(CARD), withMi(spec, { sequential: true }));
  assert.doesNotMatch(gone.xml, /loopCardinality/);
});

test('a JUEL without FEEL form is kept as it is', () => {
  const raw = '<bpmn:loopCardinality xsi:type="bpmn:tFormalExpression">${helper.countOf(execution)}</bpmn:loopCardinality>';
  const spec = { ...importBpmn(bpmn(raw), 'letters').spec, engine: 'c7' as const };
  assert.equal(stepOf(spec).multiInstance?.cardinality, '${helper.countOf(execution)}');
  assert.ok(writeBpmn(bpmn(raw), spec).xml.includes(raw));
});

test('the number set at the step survives a new diagram that did not change it', () => {
  const spec = { ...importBpmn(bpmn(CARD), 'letters').spec, engine: 'c7' as const };
  const edited = withMi(spec, { cardinality: 'count(letters)', sequential: true });
  const diagram = () => importBpmn(bpmn(CARD), 'letters').spec;
  const merged = mergeSpec(diagram(), edited, diagram()).spec;
  assert.equal(stepOf(merged).multiInstance?.cardinality, 'count(letters)');
  // a specification that has none yet gets the diagram's
  const without = mergeSpec(diagram(), withMi(spec, { sequential: true }), diagram()).spec;
  assert.equal(stepOf(without).multiInstance?.cardinality, 'count(documents)');
});

test('Camunda 8 has no number of runs - reported', () => {
  const spec = { ...importBpmn(bpmn(CARD), 'letters').spec, engine: 'c8' as const };
  const out = writeBpmn(bpmn(CARD, 'Camunda Cloud'), spec);
  assert.ok(out.issues.some(i => i.where === 'Mehrfachausführung' && /loopCardinality/.test(i.text)));
});

test('a script task shows what the diagram runs - the export leaves it', () => {
  const spec = { ...importBpmn(bpmn(CARD), 'letters').spec, engine: 'c7' as const };
  const s = stepOf(spec).diagramScript!;
  assert.equal(s.format, 'groovy');
  assert.equal(s.resultVariable, 'ids');
  assert.match(s.code, /^ids = execution\.getVariable\("ids"\)\n\s+ids \+ ","/);
  assert.ok(writeBpmn(bpmn(CARD), spec).xml.includes('<bpmn:script>ids = execution.getVariable("ids")'));
});
