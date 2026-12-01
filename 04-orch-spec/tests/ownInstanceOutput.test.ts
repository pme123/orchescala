// An output `processInstanceId = processInstanceId` reads itself: the engine does not know the
// variable there (`Unknown property used in expression: ${processInstanceId}`). The export writes
// the own instance instead - and says so.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { importBpmn } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';

const g = globalThis as unknown as { DOMParser: unknown; XMLSerializer: unknown };
g.DOMParser ??= DOMParser;
g.XMLSerializer ??= class { serializeToString(doc: { toString(): string }) { return doc.toString(); } };

const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="acme-demo-openAccountV1" name="acme-demo-openAccountV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:serviceTask id="InitTask" name="init" camunda:type="external" camunda:topic="acme-demo-openAccountV1">
      <bpmn:extensionElements>
        <camunda:inputOutput>
          <camunda:outputParameter name="processInstanceId">\${execution.processInstanceId}</camunda:outputParameter>
          <camunda:outputParameter name="clientKey">\${clientKey}</camunda:outputParameter>
        </camunda:inputOutput>
      </bpmn:extensionElements>
      <bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
    </bpmn:serviceTask>
    <bpmn:callActivity id="CallSub" name="call sub" calledElement="acme-demo-subV1">
      <bpmn:extensionElements>
        <camunda:in sourceExpression="\${execution.getProcessInstanceId()}" target="processInstanceId" />
        <camunda:in source="clientKey" target="clientKey" />
        <camunda:in sourceExpression="\${execution.getBusinessKey()}" target="businessKey" />
      </bpmn:extensionElements>
      <bpmn:incoming>f2</bpmn:incoming><bpmn:outgoing>f3</bpmn:outgoing>
    </bpmn:callActivity>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f3</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="InitTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="InitTask" targetRef="CallSub"/>
    <bpmn:sequenceFlow id="f3" sourceRef="CallSub" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

test('an output processInstanceId that reads itself is written as the own instance', () => {
  const spec = importBpmn(bpmn, 'open-account').spec;
  const json = JSON.stringify(spec);
  assert.ok(json.includes('"= string(camunda.processInstance.key)"'));
  const selfReading = JSON.parse(json.replaceAll('"= string(camunda.processInstance.key)"', '"= processInstanceId"'));
  const r = writeBpmn(bpmn, selfReading);
  assert.match(r.xml, /name="processInstanceId">\$\{execution\.processInstanceId\}</);
  assert.ok(r.issues.some(i => i.where === 'Ausgabe «processInstanceId»' && /liest sich selbst/.test(i.text)));
  // another variable under its own name stays a variable
  assert.match(r.xml, /name="clientKey">\$\{clientKey\}</);
});

test('the old names of the own instance: where the diagram reads the instance itself, the row stays as it is', () => {
  const json = JSON.stringify(importBpmn(bpmn, 'open-account').spec);
  assert.ok(json.includes('"= camunda.processInstance.businessId"'));
  const oldNames = JSON.parse(json.replaceAll('"= string(camunda.processInstance.key)"', '"= processInstanceId"')
    .replaceAll('"= camunda.processInstance.businessId"', '"= businessKey"'));
  const xml = writeBpmn(bpmn, oldNames).xml;
  const rows = (x: string) => x.split('\n').filter(l => l.includes('<camunda:in ')).map(l => l.trim());
  // the same rows, in the same order - the export only adds its technical ones after them
  assert.deepEqual(rows(xml).slice(0, 3), rows(bpmn));
  assert.doesNotMatch(xml, /source="(processInstanceId|businessKey)"/);
});
