// A service task whose diagram names two services: the element template of the Camunda Modeler one, the
// topic another - the export used to leave the template of the service chosen before, and the next «Mit
// BPMN abgleichen» brought that service back. The export lets the template follow the chosen service; the
// sync lets the service follow the topic, which is what runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';
import { catalogEntry, withTopicServices } from '../src/interactions';
import type { Model, ProcessSpec, Step } from '../src/types';
import { installXmlNamespaces } from './xmlNamespaces';

const g = globalThis as unknown as Record<string, unknown>;
g.DOMParser ??= DOMParser;
g.XMLSerializer ??= class { serializeToString(doc: { toString(): string }) { return doc.toString(); } };
installXmlNamespaces();

const FIL = 'z9nai-finnovaNeoIs-clientMasterV1.GetClientClientKey';
const SVC = 'democompany-services-clientsV1-GetClientsClientId';
const model = { services: [
  { id: SVC, name: 'GetClientsClientId', topic: SVC, kind: 'service' },
  { id: FIL, name: 'GetClientClientKey', topic: FIL, kind: 'service' },
] } as unknown as Model;

const xml = (task: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="democompany-cards-orderCreditcardV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    ${task}
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="GetClientTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="GetClientTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;
const task = (attrs: string) => `<bpmn:serviceTask id="GetClientTask" name="Get Client" ${attrs} camunda:type="external"><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing></bpmn:serviceTask>`;
const withTemplate = (template: string, topic: string) => xml(task(`camunda:modelerTemplate="${template}" camunda:modelerTemplateVersion="0" camunda:topic="${topic}"`));
const step = (spec: ProcessSpec) => allSteps(spec.steps).find(s => s.id === 'GetClientTask')!;
const withStep = (spec: ProcessSpec, patch: Partial<Step>): ProcessSpec =>
  ({ ...spec, steps: spec.steps.map(s => (s.id === 'GetClientTask' ? { ...s, ...patch } : s)) });

test('the sync: template and topic name two services - the topic decides, the service follows it', () => {
  // the template of the service chosen before, the topic of the one chosen now
  const { spec } = importBpmn(withTemplate(SVC, FIL), 'cards-orderCreditcardV1.bpmn');
  assert.equal(step(spec).serviceId, SVC); // as the template says
  const fixed = withTopicServices(spec, model);
  assert.equal(step(fixed.spec).serviceId, FIL);
  assert.equal(step(fixed.spec).topic, FIL);
  assert.deepEqual(fixed.fixed, ['Get Client']);
  // template and topic alike: nothing to fix, the same spec
  const same = importBpmn(withTemplate(FIL, FIL), 'x.bpmn').spec;
  assert.equal(withTopicServices(same, model).spec, same);
  // a topic the catalog does not know: as it is
  const own = importBpmn(withTemplate(SVC, 'democompany-cards-own'), 'x.bpmn').spec;
  assert.equal(step(withTopicServices(own, model).spec).serviceId, SVC);
});

test('the export: the template follows the chosen service - no template of the one before is left', () => {
  const before = withTemplate(SVC, SVC);
  const { spec } = importBpmn(before, 'x.bpmn');
  // chosen in orch-spec: the other service
  const written = writeBpmn(before, withStep(spec, { serviceId: FIL, topic: FIL }), model).xml;
  assert.match(written, new RegExp(`camunda:modelerTemplate="${FIL.replace(/\./g, '\\.')}"`));
  assert.match(written, new RegExp(`camunda:topic="${FIL.replace(/\./g, '\\.')}"`));
  assert.doesNotMatch(written, /modelerTemplateVersion/);
  assert.doesNotMatch(written, new RegExp(SVC));
  // read again: the service chosen, not the one before
  assert.equal(step(withTopicServices(importBpmn(written, 'x.bpmn').spec, model).spec).serviceId, FIL);
  // no service any more, an own topic: the template is gone
  const ownTopic = writeBpmn(before, withStep(spec, { serviceId: undefined, topic: 'democompany-cards-own' }), model).xml;
  assert.doesNotMatch(ownTopic, /modelerTemplate/);
  // the same service: the template and its version stay
  assert.match(writeBpmn(before, spec, model).xml, /camunda:modelerTemplate="democompany-services-clientsV1-GetClientsClientId" camunda:modelerTemplateVersion="0"/);
  // a task without a template gets none
  const plain = xml(task(`camunda:topic="${SVC}"`));
  assert.doesNotMatch(writeBpmn(plain, withStep(importBpmn(plain, 'x.bpmn').spec, { serviceId: FIL, topic: FIL }), model).xml, /modelerTemplate/);
});

test('the catalog entry of a step is the service it names - not one that only shares a field', () => {
  assert.equal(catalogEntry({ id: 'GetClientTask', kind: 'service', name: 'Get Client', serviceId: FIL, topic: SVC } as Step, model)?.id, FIL);
  assert.equal(catalogEntry({ id: 'GetClientTask', kind: 'service', name: 'Get Client', topic: SVC } as Step, model)?.id, SVC);
});
