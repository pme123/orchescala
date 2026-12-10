// A service from the BPMN with `_outputVariables`: an output added in the specification that
// reads a field of the result needs that field from the worker too - it goes into the list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';
import type { Mapping, TypeDef } from '../src/types';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;
(globalThis as unknown as { XMLSerializer: unknown }).XMLSerializer = class { serializeToString(n: Node) { return String(n); } };

const bpmn = (manual: boolean) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="acme-demo-docsV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:serviceTask id="CheckDocsTask" name="Check docs" camunda:type="external" camunda:topic="acme-demo-docsV1.CheckDocs">
      <bpmn:extensionElements>
        <camunda:inputOutput>
          <camunda:inputParameter name="clientKey">#{clientKey}</camunda:inputParameter>
          ${manual ? '<camunda:inputParameter name="_manualOutMapping">#{true}</camunda:inputParameter>' : ''}
          <camunda:inputParameter name="_outputVariables">waitForCancelDocsCounter</camunda:inputParameter>
          <camunda:outputParameter name="waitForCancelDocsCounter">#{waitForCancelDocsCounter}</camunda:outputParameter>
        </camunda:inputOutput>
      </bpmn:extensionElements>
      <bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
    </bpmn:serviceTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="CheckDocsTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="CheckDocsTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const outType: TypeDef = {
  id: 't-out', name: 'Out', kind: 'case', interactionId: 'ia-1',
  fields: [
    { id: 'f1', name: 'waitForCancelDocsCounter', type: 'Int' },
    { id: 'f2', name: 'subProcessesFinished', type: 'Boolean' },
  ],
};

/** the written `_outputVariables` of the task */
function written(opts: { manual: boolean; outputs: Mapping[]; withOut?: boolean }): string | undefined {
  const xml = bpmn(opts.manual);
  const spec = importBpmn(xml, 'p').spec;
  const task = allSteps(spec.steps).find(s => s.id === 'CheckDocsTask')!;
  task.outputs = [...(task.outputs ?? []), ...opts.outputs];
  if (opts.withOut) {
    spec.types = [...(spec.types ?? []), outType];
    spec.interactions = [...(spec.interactions ?? []), { id: 'ia-1', stepId: task.id, kind: 'customTask', name: 'CheckDocs', outTypeId: 't-out' } as never];
  }
  const out = writeBpmn(xml, spec, null);
  return /name="_outputVariables">([^<]*)</.exec(out.xml)?.[1];
}

test('an own output that reads a field of the Out: the field goes into _outputVariables', () => {
  for (const manual of [true, false]) {
    assert.equal(written({ manual, withOut: true, outputs: [{ name: 'subProcessesFinished', expression: '= subProcessesFinished' }] }),
      'waitForCancelDocsCounter, subProcessesFinished');
  }
  // under another name too - what counts is what it reads
  assert.equal(written({ manual: true, withOut: true, outputs: [{ name: 'allDone', expression: '= subProcessesFinished' }] }),
    'waitForCancelDocsCounter, subProcessesFinished');
});

test('an output that reads a process variable or sets a value changes nothing', () => {
  assert.equal(written({ manual: true, withOut: true, outputs: [{ name: 'done', expression: '= true' }, { name: 'key', expression: '= clientKey' }] }),
    'waitForCancelDocsCounter');
  assert.equal(written({ manual: true, withOut: true, outputs: [] }), 'waitForCancelDocsCounter');
  // a deselected one neither
  assert.equal(written({ manual: true, withOut: true, outputs: [{ name: 'subProcessesFinished', expression: '= subProcessesFinished', disabled: true }] }),
    'waitForCancelDocsCounter');
});

test('the Out is not known: with manual mapping what the output reads counts - without it nothing', () => {
  const outputs = [{ name: 'subProcessesFinished', expression: '= subProcessesFinished' }];
  assert.equal(written({ manual: true, outputs }), 'waitForCancelDocsCounter, subProcessesFinished');
  assert.equal(written({ manual: false, outputs }), 'waitForCancelDocsCounter');
});

test('a service from the BPMN without the Out: an own output counting up a process variable adds nothing', () => {
  // intended - as for a new service: the worker does not return what the output counts up
  assert.equal(written({ manual: true, outputs: [{ name: 'docsCounter', expression: '= docsCounter + 1' }] }), 'waitForCancelDocsCounter');
  // what it reads otherwise still counts
  assert.equal(written({ manual: true, outputs: [{ name: 'docsCounter', expression: '= docsCounter.value' }] }), 'waitForCancelDocsCounter, docsCounter');
});

test('an output the diagram already has reads what it read before - the list stays as it is', () => {
  // `waitForCancelDocsCounter` is there; a second one of the diagram that reads a field of the Out
  const xml = bpmn(false).replace('</camunda:inputOutput>', '  <camunda:outputParameter name="allDone">#{subProcessesFinished}</camunda:outputParameter>\n        </camunda:inputOutput>');
  const spec = importBpmn(xml, 'p').spec;
  const task = allSteps(spec.steps).find(s => s.id === 'CheckDocsTask')!;
  spec.types = [...(spec.types ?? []), outType];
  spec.interactions = [...(spec.interactions ?? []), { id: 'ia-1', stepId: task.id, kind: 'customTask', name: 'CheckDocs', outTypeId: 't-out' } as never];
  const out = writeBpmn(xml, spec, null);
  assert.equal(/name="_outputVariables">([^<]*)</.exec(out.xml)?.[1], 'waitForCancelDocsCounter');
});

// A new service (not from the BPMN): an output that counts up a process variable
// (`waitForCancelDocsCounter = waitForCancelDocsCounter + 1`) reads nothing of the worker.
const newService = (expression: string, withOut = false) => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="acme-demo-docsV1" isExecutable="true">
    <bpmn:serviceTask id="CountTask" name="Count" camunda:type="external" camunda:topic="acme-docs-countV1"/>
  </bpmn:process>
</bpmn:definitions>`;
  const spec = importBpmn(xml, 'p').spec;
  const task = allSteps(spec.steps).find(s => s.id === 'CountTask')!;
  task.outputs = [{ name: 'waitForCancelDocsCounter', expression }];
  if (withOut) {
    spec.types = [...(spec.types ?? []), outType];
    spec.interactions = [...(spec.interactions ?? []), { id: 'ia-1', stepId: task.id, kind: 'customTask', name: 'Count', outTypeId: 't-out' } as never];
  }
  const out = writeBpmn(xml, spec, null).xml;
  return { vars: /name="_outputVariables">([^<]*)</.exec(out)?.[1], manual: /name="_manualOutMapping"/.test(out) };
};

test('a new service: an output counting up a process variable puts nothing into _outputVariables', () => {
  assert.deepEqual(newService('= waitForCancelDocsCounter + 1'), { vars: 'NONE', manual: false });
  // a plain pass-through reads the result
  assert.deepEqual(newService('= waitForCancelDocsCounter'), { vars: 'waitForCancelDocsCounter', manual: true });
  // with the Out known: what it reads of the Out
  assert.deepEqual(newService('= waitForCancelDocsCounter + 1', true), { vars: 'waitForCancelDocsCounter', manual: true });
});

test('a new service: its own name read otherwise than in arithmetic reads the result', () => {
  // a member or a conversion of the result - the worker has to return it
  assert.deepEqual(newService('= waitForCancelDocsCounter.value'), { vars: 'waitForCancelDocsCounter', manual: true });
  assert.deepEqual(newService('= number(waitForCancelDocsCounter)'), { vars: 'waitForCancelDocsCounter', manual: true });
  // a member of it in arithmetic is still the result
  assert.deepEqual(newService('= waitForCancelDocsCounter.count + 1'), { vars: 'waitForCancelDocsCounter', manual: true });
  // mixed: one use that reads what it holds is enough
  assert.deepEqual(newService('= waitForCancelDocsCounter + waitForCancelDocsCounter.value'), { vars: 'waitForCancelDocsCounter', manual: true });
  assert.deepEqual(newService('= waitForCancelDocsCounter + 1 + number(waitForCancelDocsCounter)'), { vars: 'waitForCancelDocsCounter', manual: true });
  // a unary minus is no counting up
  assert.deepEqual(newService('= -waitForCancelDocsCounter'), { vars: 'waitForCancelDocsCounter', manual: true });
  assert.deepEqual(newService('= -waitForCancelDocsCounter + 1'), { vars: 'waitForCancelDocsCounter', manual: true });
  assert.deepEqual(newService('= if ok then -waitForCancelDocsCounter else 0'), { vars: 'ok, waitForCancelDocsCounter', manual: true });
  // an operator inside a text is no arithmetic
  assert.deepEqual(newService('= string(waitForCancelDocsCounter) + "-1"'), { vars: 'waitForCancelDocsCounter', manual: true });
  // a longer name that starts with it is another variable
  assert.deepEqual(newService('= waitForCancelDocsCounter2 + 1'), { vars: 'waitForCancelDocsCounter2', manual: true });
  assert.deepEqual(newService('= waitForCancelDocsCounter + waitForCancelDocsCounter2'), { vars: 'waitForCancelDocsCounter2', manual: true });
  // a condition is no counting up - the safe side: it reads the result
  assert.deepEqual(newService('= if waitForCancelDocsCounter > 0 then waitForCancelDocsCounter + 1 else 0'), { vars: 'waitForCancelDocsCounter', manual: true });
  // the name itself in arithmetic, the other way round too
  assert.deepEqual(newService('= 1 + waitForCancelDocsCounter'), { vars: 'NONE', manual: false });
});
