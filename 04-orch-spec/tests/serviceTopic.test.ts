// The service a step names decides its topic: a template swapped in the Camunda Modeler keeps the old
// camunda:topic - the sync takes the topic of the template's service, the export writes it, and the
// catalog entry of the step is the named service, not one with the old topic.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';
import { catalogEntry, serviceTopicOf, withServiceTopics } from '../src/interactions';
import type { Model, ProcessSpec } from '../src/types';
import { installXmlNamespaces } from './xmlNamespaces';

const g = globalThis as unknown as Record<string, unknown>;
g.DOMParser ??= DOMParser;
g.XMLSerializer ??= class { serializeToString(doc: { toString(): string }) { return doc.toString(); } };
installXmlNamespaces();

const OLD = 'z9nai-finnovaNeoIs-clientMasterV1.GetClientClientKey';
const NEW = 'democompany-services-clientsV1-GetClientsClientId';
// the old service first: a lookup by «id or topic» would find it
const model = { services: [
  { id: OLD, name: 'GetClientClientKey', topic: OLD, kind: 'service' },
  { id: NEW, name: 'GetClientsClientId', topic: NEW, kind: 'service' },
] } as unknown as Model;

const xml = (template: string, topic: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="democompany-cards-orderCreditcardV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:serviceTask id="GetClientTask" name="Get Client" camunda:modelerTemplate="${template}" camunda:type="external" camunda:topic="${topic}"><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing></bpmn:serviceTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="GetClientTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="GetClientTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;
const step = (spec: ProcessSpec) => allSteps(spec.steps).find(s => s.id === 'GetClientTask')!;

test('the template swapped, the topic left: the service of the template decides the topic', () => {
  const { spec } = importBpmn(xml(NEW, OLD), 'cards-orderCreditcardV1.bpmn');
  assert.equal(step(spec).serviceId, NEW);
  assert.equal(step(spec).topic, OLD); // as the diagram has it
  const fixed = withServiceTopics(spec, model);
  assert.equal(step(fixed.spec).topic, NEW);
  assert.deepEqual(fixed.fixed, ['Get Client']);
  // nothing to fix: the same spec
  assert.equal(withServiceTopics(fixed.spec, model).spec, fixed.spec);
  // a service the catalog does not know: its own topic stays
  assert.equal(serviceTopicOf({ serviceId: 'unknown', topic: OLD }, model), OLD);
  assert.equal(serviceTopicOf({ topic: OLD }, model), OLD);
});

test('the export writes the topic of the named service, the catalog entry is the named one', () => {
  const { spec } = importBpmn(xml(NEW, OLD), 'cards-orderCreditcardV1.bpmn');
  assert.equal(catalogEntry(step(spec), model)?.id, NEW);
  const written = writeBpmn(xml(NEW, OLD), spec, model).xml;
  assert.match(written, new RegExp(`camunda:topic="${NEW}"`));
  assert.doesNotMatch(written, new RegExp(`camunda:topic="${OLD.replace(/\./g, '\\.')}"`));
});
