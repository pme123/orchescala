// A worker of the process whose topic does not start with the process ID
// (`acme-docs-printDocument.CreateContent` in `acme-docs-print-document`): its object extends
// the CustomTask DSL - it writes its Out directly into the process variables like every own worker.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { collectFindings } from '../src/findings';
import { processVariables, stepInteractionKind } from '../src/feel';
import type { Model, ProcessSpec } from '../src/types';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-docs-print-document';
const TOPIC = 'acme-docs-printDocument.CreateContent';

const bpmn = (input: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="${PID}" isExecutable="true">
    <bpmn:startEvent id="S"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:serviceTask id="CreateContentTask" name="Create Content" camunda:type="external" camunda:topic="${TOPIC}">
      <bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
    </bpmn:serviceTask>
    <bpmn:callActivity id="PrintCall" name="Print" calledElement="acme-docs-printing">
      <bpmn:extensionElements><camunda:in source="${input}" target="clientNumber" /></bpmn:extensionElements>
      <bpmn:incoming>f2</bpmn:incoming><bpmn:outgoing>f3</bpmn:outgoing>
    </bpmn:callActivity>
    <bpmn:endEvent id="E"><bpmn:incoming>f3</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="S" targetRef="CreateContentTask" />
    <bpmn:sequenceFlow id="f2" sourceRef="CreateContentTask" targetRef="PrintCall" />
    <bpmn:sequenceFlow id="f3" sourceRef="PrintCall" targetRef="E" />
  </bpmn:process>
</bpmn:definitions>`;

const domain = scanScala(`package acme.docs.domain.printDocument.v1

object CreateContent extends CompanyBpmnCustomTaskDsl:
  val topicName = "${TOPIC}"
  val descr: String = ""

  case class In(docId: String)
  case class Out(
      @description("clientNumber from the client master")
      clientNumber: String
  )
end CreateContent
`, 'CreateContent.scala');
const model = { version: 1, services: [], domainTypes: domain } as Model;

const spec = (input: string): ProcessSpec => importBpmn(bpmn(input), 'print.bpmn').spec;
const step = (s: ProcessSpec, id: string) => allSteps(s.steps).find(x => x.id === id)!;
const messages = (s: ProcessSpec): string[] =>
  [...collectFindings(s, model, allSteps(s.steps)).values()].flatMap(f => [...f.errors, ...f.warnings]);

test('a worker whose object extends the CustomTask DSL is an own custom task - whatever its topic', () => {
  const s = spec('clientNumber');
  assert.equal(stepInteractionKind(step(s, 'CreateContentTask'), s, model), 'customTask');
  assert.equal(stepInteractionKind(step(s, 'CreateContentTask'), s, { ...model, domainTypes: [] }), null);
});

test('its Out is a process variable - a later step reads it without an output mapping', () => {
  const s = spec('clientNumber');
  assert.ok(processVariables(s, model).some(v => v.name === 'clientNumber'));
  assert.deepEqual(messages(s).filter(m => m.includes('clientNumber') && m.includes('nicht bekannt')), []);
});
