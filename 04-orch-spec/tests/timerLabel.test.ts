// A timer without a name (linter rule `label-required`): the export names it by its value.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { importBpmn } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';
import { installXmlNamespaces } from './xmlNamespaces';

const g = globalThis as unknown as Record<string, unknown>;
g.DOMParser ??= DOMParser;
g.XMLSerializer ??= class { serializeToString(doc: { toString(): string }) { return doc.toString(); } };
installXmlNamespaces();

const xml = (boundary: string, wait: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" xmlns:modeler="http://camunda.org/schema/modeler/1.0" modeler:executionPlatform="Camunda Cloud" id="d" targetNamespace="x">
  <bpmn:process id="acme-demo-timerV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:userTask id="WaitTask" name="Wait"><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing></bpmn:userTask>
    <bpmn:boundaryEvent id="WaitTask_Timer" attachedToRef="WaitTask"><bpmn:outgoing>f3</bpmn:outgoing>
      <bpmn:timerEventDefinition id="td1"><bpmn:timeDuration xsi:type="bpmn:tFormalExpression">${boundary}</bpmn:timeDuration></bpmn:timerEventDefinition>
    </bpmn:boundaryEvent>
    <bpmn:intermediateCatchEvent id="PauseEvent"><bpmn:incoming>f2</bpmn:incoming><bpmn:outgoing>f4</bpmn:outgoing>
      <bpmn:timerEventDefinition id="td2"><bpmn:timeCycle xsi:type="bpmn:tFormalExpression">${wait}</bpmn:timeCycle></bpmn:timerEventDefinition>
    </bpmn:intermediateCatchEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f4</bpmn:incoming></bpmn:endEvent>
    <bpmn:endEvent id="TimedOutEvent" name="timed out"><bpmn:incoming>f3</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="WaitTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="WaitTask" targetRef="PauseEvent"/>
    <bpmn:sequenceFlow id="f3" sourceRef="WaitTask_Timer" targetRef="TimedOutEvent"/>
    <bpmn:sequenceFlow id="f4" sourceRef="PauseEvent" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const nameOf = (out: string, id: string) => new RegExp(`<[^>]*\\bid="${id}"[^>]*>`).exec(out)?.[0].match(/\bname="([^"]*)"/)?.[1];

test('a timer without a name gets its ISO value - at the border and in the flow', () => {
  const source = xml('PT5M', 'R3/PT10M');
  const { spec } = importBpmn(source, 'timer');
  const out = writeBpmn(source, spec).xml;
  assert.equal(nameOf(out, 'WaitTask_Timer'), 'PT5M');
  assert.equal(nameOf(out, 'PauseEvent'), 'R3/PT10M');
});

test('a timer read from a variable: the variable', () => {
  const source = xml('=timerWait', '=timerPause');
  const { spec } = importBpmn(source, 'timer');
  const out = writeBpmn(source, spec).xml;
  assert.equal(nameOf(out, 'WaitTask_Timer'), 'timerWait');
  assert.equal(nameOf(out, 'PauseEvent'), 'timerPause');
});
