// The mock of a step names its variable in the diagram - in any notation of the engine. That
// name stays on import and export; only a step without one gets the name from the step.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn, mockFieldOf, mockRef } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;
(globalThis as unknown as { XMLSerializer: unknown }).XMLSerializer = class { serializeToString(n: Node) { return String(n); } };

const bpmn = (mock: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="acme-demo-planV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:serviceTask id="PlanTask" name="PensionPlan filtered by accountKey" camunda:type="external" camunda:topic="acme-fil-planV1.GetPensionPlans">
      <bpmn:extensionElements>
        <camunda:inputOutput>
          <camunda:inputParameter name="accountKey">#{accountKey}</camunda:inputParameter>
          <camunda:inputParameter name="_outputMock">${mock}</camunda:inputParameter>
        </camunda:inputOutput>
      </bpmn:extensionElements>
      <bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
    </bpmn:serviceTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="PlanTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="PlanTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const FORMS = [
  '${execution.getVariable(&quot;pensionPlanMock&quot;)}',
  "${execution.getVariable('pensionPlanMock')}",
  "#{execution.getVariable('pensionPlanMock')}",
  '${pensionPlanMock}',
  '#{pensionPlanMock}',
];

test('mockRef: the variable in every notation of the diagram', () => {
  for (const f of FORMS) assert.equal(mockRef(f.replace(/&quot;/g, '"')), 'pensionPlanMock', f);
  assert.equal(mockRef('{"a": 1}'), null);
});

test('import and export: the name of the diagram stays - the value is not rewritten', () => {
  for (const f of FORMS) {
    const xml = bpmn(f);
    const spec = importBpmn(xml, 'p').spec;
    const step = allSteps(spec.steps).find(s => s.id === 'PlanTask')!;
    assert.equal(step.mockKind, 'output');
    assert.equal(mockFieldOf(step), 'pensionPlanMock', f);
    const out = writeBpmn(xml, spec, null).xml;
    assert.doesNotMatch(out, /pensionPlanfilteredbyaccountKeyMock/, f);
    assert.match(out, /name="_outputMock">[^<]*pensionPlanMock/, f);
  }
});

test('a step whose mock names no variable gets the name from the step', () => {
  assert.equal(mockFieldOf({ name: 'PensionPlan filtered by accountKey' }), 'pensionPlanfilteredbyaccountKeyMock');
});
