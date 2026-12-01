// A reconciliation without (or with an outdated) reference BPMN: if the diagram contains exactly what
// the specification writes into it, it has changed nothing — the deselected rows
// and the outputs of the service stay, the status too (not «Angepasst»).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn, mergeSpec } from '../src/bpmn';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const bpmn = (master: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="acme-demo-clientV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:serviceTask id="UpdateClientTask" name="Update client" camunda:type="external" camunda:topic="acme-fil-clientV1.PutClientsClientKey">
      <bpmn:extensionElements>
        <camunda:inputOutput>
          <camunda:inputParameter name="clientKey">#{clientKey}</camunda:inputParameter>
          <camunda:inputParameter name="master">${master}</camunda:inputParameter>
          <camunda:inputParameter name="_manualOutMapping">#{true}</camunda:inputParameter>
          <camunda:inputParameter name="_outputVariables">resourceUri</camunda:inputParameter>
          <camunda:outputParameter name="resourceUriUpdate">#{resourceUri}</camunda:outputParameter>
        </camunda:inputOutput>
      </bpmn:extensionElements>
      <bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
    </bpmn:serviceTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="UpdateClientTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="UpdateClientTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const task = (s: ReturnType<typeof importBpmn>['spec']) => allSteps(s.steps).find(x => x.id === 'UpdateClientTask')!;

/** as after opening: deselected rows from the catalog, one output of the service — and accepted */
function accepted() {
  const spec = importBpmn(bpmn('${masterRead.prop("clientSegment", 10)}'), 'p').spec;
  const t = task(spec);
  t.inputs = [...t.inputs!, { name: 'useCase', expression: '= useCase', disabled: true }];
  t.outputs = [...t.outputs!, { name: 'person', expression: '= person', disabled: true, fromService: true }];
  t.status = 'accepted';
  return spec;
}

test('without base: the same diagram keeps the spec rows and the status', () => {
  const { spec, report } = mergeSpec(importBpmn(bpmn('${masterRead.prop("clientSegment", 10)}'), 'p').spec, accepted(), null);
  assert.deepEqual(report.changed, []);
  assert.equal(task(spec).status, 'accepted');
  assert.ok(task(spec).inputs!.some(m => m.name === 'useCase' && m.disabled));
  assert.ok(task(spec).outputs!.some(m => m.name === 'person' && m.fromService));
});

test('without base: a real change in the diagram still counts', () => {
  const { spec, report } = mergeSpec(importBpmn(bpmn('${masterRead.prop("clientSegment", 20)}'), 'p').spec, accepted(), null);
  assert.deepEqual(report.changed, ['Update client']);
  assert.equal(task(spec).status, 'changed');
});

// ── with the previous BPMN as reference ──────────────────────────────────────
/** the same task, its inputs in another order and one more — as an export writes it */
const reordered = (extra = '') => bpmn('${masterRead.prop("clientSegment", 10)}')
  .replace('<camunda:inputParameter name="clientKey">#{clientKey}</camunda:inputParameter>\n', '')
  .replace('<camunda:inputParameter name="_manualOutMapping">', `<camunda:inputParameter name="clientKey">\${clientKey}</camunda:inputParameter>\n${extra}          <camunda:inputParameter name="_manualOutMapping">`);

test('with base: the diagram rewritten (order, notation) is no change - deselected rows and status stay', () => {
  const base = importBpmn(bpmn('${masterRead.prop("clientSegment", 10)}'), 'p').spec;
  const { spec, report } = mergeSpec(importBpmn(reordered(), 'p').spec, accepted(), base);
  assert.deepEqual(report.changed, []);
  assert.equal(task(spec).status, 'accepted');
  assert.ok(task(spec).inputs!.some(m => m.name === 'useCase' && m.disabled));
  assert.ok(task(spec).outputs!.some(m => m.name === 'person' && m.disabled && m.fromService));
});

test('with base: a mapping added in the diagram is a change - the deselected rows of the spec stay all the same', () => {
  const base = importBpmn(bpmn('${masterRead.prop("clientSegment", 10)}'), 'p').spec;
  const extra = '          <camunda:inputParameter name="language">#{language}</camunda:inputParameter>\n';
  const { spec, report } = mergeSpec(importBpmn(reordered(extra), 'p').spec, accepted(), base);
  assert.deepEqual(report.changed, ['Update client']);
  assert.equal(task(spec).status, 'changed');
  assert.ok(task(spec).inputs!.some(m => m.name === 'language' && !m.disabled));
  assert.ok(task(spec).inputs!.some(m => m.name === 'useCase' && m.disabled));
  assert.ok(task(spec).outputs!.some(m => m.name === 'person' && m.disabled && m.fromService));
});

test('with base: the diagram from before the export (without the ticked pass-through input) is no change', () => {
  // the spec ticked `language = language` (a required input of the service), the export wrote it:
  // the stored diagram has it, the project's diagram read again does not
  const original = bpmn('${masterRead.prop("clientSegment", 10)}');
  const extra = '          <camunda:inputParameter name="language">#{language}</camunda:inputParameter>\n';
  const exported = importBpmn(reordered(extra), 'p').spec;
  const current = accepted();
  task(current).inputs = [...task(current).inputs!, { name: 'language', expression: '= language' }];
  const { spec, report } = mergeSpec(importBpmn(original, 'p').spec, current, exported);
  assert.deepEqual(report.changed, []);
  assert.equal(task(spec).status, 'accepted');
  assert.ok(task(spec).inputs!.some(m => m.name === 'language' && !m.disabled));
  // an input with a value of its own that the diagram dropped is a change
  const mapped = accepted();
  task(mapped).inputs = [...task(mapped).inputs!, { name: 'language', expression: '= client.language' }];
  const r = mergeSpec(importBpmn(original, 'p').spec, mapped, importBpmn(reordered(extra.replace('#{language}', '#{client.language}')), 'p').spec);
  assert.deepEqual(r.report.changed, ['Update client']);
});

test('«Mappings aus dem BPMN»: a ticked output of the service and the deselected rows stay - no change', () => {
  const xml = bpmn('${masterRead.prop("clientSegment", 10)}');
  const current = accepted();
  // `resourceUri` is in `_outputVariables` of the diagram: ticked as an output of the service
  task(current).outputs = [...task(current).outputs!, { name: 'resourceUri', expression: '= resourceUri', fromService: true }];
  const st = { added: 'draft', changed: 'changed', mappingsFromBpmn: true } as const;
  const { spec, report } = mergeSpec(importBpmn(xml, 'p').spec, current, importBpmn(xml, 'p').spec, st);
  assert.deepEqual(report.changed, []);
  assert.equal(task(spec).status, 'accepted');
  assert.ok(task(spec).outputs!.some(m => m.name === 'resourceUri' && m.fromService && !m.disabled));
  assert.ok(task(spec).outputs!.some(m => m.name === 'person' && m.fromService && m.disabled));
  assert.ok(task(spec).inputs!.some(m => m.name === 'useCase' && m.disabled));
});

test('«Mappings aus dem BPMN»: a service output the diagram no longer lists is deselected - a change', () => {
  const xml = bpmn('${masterRead.prop("clientSegment", 10)}');
  const current = accepted();
  task(current).outputs = [...task(current).outputs!, { name: 'etag', expression: '= etag', fromService: true }];
  const st = { added: 'draft', changed: 'changed', mappingsFromBpmn: true } as const;
  const { spec, report } = mergeSpec(importBpmn(xml, 'p').spec, current, importBpmn(xml, 'p').spec, st);
  assert.deepEqual(report.changed, ['Update client']);
  assert.ok(task(spec).outputs!.some(m => m.name === 'etag' && m.disabled));
});
