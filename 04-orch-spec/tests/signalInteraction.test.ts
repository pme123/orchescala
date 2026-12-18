// A signal of the process - thrown or caught - is an interaction with an In like a message
// (`SignalEvent[In]`), no Out; the instance in its name written `{processInstanceId}`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { importBpmn } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';
import { scanScala } from '../src/domainScan';
import { interactionOrigin, missingInteractions } from '../src/interactions';
import type { Model } from '../src/types';
import { enrichSpec, prepareInteractions } from '../src/projectImport';
import { renderInteraction } from '../src/scala';
import { signalApiName, signalEngineName } from '../src/signalName';
import { allSteps } from '../src/bpmn';

const g = globalThis as unknown as Record<string, unknown>;
g.DOMParser = DOMParser;
g.XMLSerializer ??= class { serializeToString(doc: { toString(): string }) { return doc.toString(); } };

const PID = 'acme-demo-docV1';
const PKG = 'acme.demo.domain.doc.v1';

const NS = {
  c7: 'xmlns:camunda="http://camunda.org/schema/1.0/bpmn"',
  c8: 'xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" xmlns:modeler="http://camunda.org/schema/modeler/1.0" modeler:executionPlatform="Camunda Cloud"',
};
const SIGNAL = {
  c7: 'acme-demo-doc-entry-${execution.processInstanceId}',
  c8: '=&#34;acme-demo-doc-entry-&#34; + string(camunda.processInstance.key)',
};

const bpmn = (engine: 'c7' | 'c8', name: string = SIGNAL[engine]) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" ${NS[engine]} id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:intermediateCatchEvent id="DocumentEntryEvent" name="Document entry"><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing><bpmn:signalEventDefinition signalRef="DocSignal" /></bpmn:intermediateCatchEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="DocumentEntryEvent"/>
    <bpmn:sequenceFlow id="f2" sourceRef="DocumentEntryEvent" targetRef="EndEvent"/>
  </bpmn:process>
  <bpmn:signal id="DocSignal" name="${name}" />
</bpmn:definitions>`;

test('signalApiName: the instance as {processInstanceId} - from JUEL, FEEL and the domain', () => {
  assert.equal(signalApiName('cancel-${execution.processInstanceId}'), 'cancel-{processInstanceId}');
  assert.equal(signalApiName('cancel-${execution.getProcessInstanceId()}'), 'cancel-{processInstanceId}');
  assert.equal(signalApiName('cancel-#{execution.processInstanceId}-now'), 'cancel-{processInstanceId}-now');
  assert.equal(signalApiName('="cancel-" + string(camunda.processInstance.key)'), 'cancel-{processInstanceId}');
  assert.equal(signalApiName('= "a + b" + string(camunda.processInstance.key) + "-c"'), 'a + b{processInstanceId}-c');
  assert.equal(signalApiName('cancel-${SignalEvent.Dynamic_ProcessInstance}'), 'cancel-{processInstanceId}');
  // already as the API names it, or fixed
  assert.equal(signalApiName('cancel-{processInstanceId}'), 'cancel-{processInstanceId}');
  assert.equal(signalApiName('orderCreated'), 'orderCreated');
  assert.equal(signalApiName('="orderCreated"'), 'orderCreated');
});

test('signalApiName: another dynamic part stays as it is - the API knows only the instance', () => {
  assert.equal(signalApiName('doc-${fileId}'), 'doc-${fileId}');
  assert.equal(signalApiName('="doc-" + fileId'), '="doc-" + fileId');
  assert.equal(signalApiName('="doc-" + upper case(fileId)'), '="doc-" + upper case(fileId)');
  assert.equal(signalApiName('doc-${fileId}-${execution.processInstanceId}'), 'doc-${fileId}-${execution.processInstanceId}');
  // brackets that do not match: not an expression to read
  assert.equal(signalApiName('=")" + x + "("'), '=")" + x + "("');
  assert.equal(signalApiName('=a) + (b'), '=a) + (b');
});

test('signalEngineName: {processInstanceId} in the form of the engine', () => {
  assert.equal(signalEngineName('cancel-{processInstanceId}', 'c7'), 'cancel-${execution.processInstanceId}');
  assert.equal(signalEngineName('cancel-{processInstanceId}', 'c8'), '="cancel-" + string(camunda.processInstance.key)');
  assert.equal(signalEngineName('a"b-{processInstanceId}-c', 'c8'), '="a\\"b-" + string(camunda.processInstance.key) + "-c"');
  // nothing to do: fixed, another placeholder, JUEL, FEEL
  assert.equal(signalEngineName('orderCreated', 'c8'), 'orderCreated');
  assert.equal(signalEngineName('doc-{fileId}', 'c8'), 'doc-{fileId}');
  assert.equal(signalEngineName('doc-${fileId}', 'c7'), 'doc-${fileId}');
  // JUEL beside it stays JUEL
  assert.equal(signalEngineName('a-${x}-{processInstanceId}', 'c7'), 'a-${x}-${execution.processInstanceId}');
  assert.equal(signalEngineName('="doc-" + fileId', 'c8'), '="doc-" + fileId');
  // and back
  for (const engine of ['c7', 'c8'] as const) {
    assert.equal(signalApiName(signalEngineName('doc-{processInstanceId}-x', engine)), 'doc-{processInstanceId}-x');
  }
});

for (const engine of ['c7', 'c8'] as const) {
  test(`${engine}: a caught signal is an interaction - its key is the name with {processInstanceId}, without fields NoInput`, () => {
    const spec = { ...importBpmn(bpmn(engine), 'doc').spec, project: 'acme-demo' };
    const open = missingInteractions(spec);
    assert.deepEqual(open.map(s => [s.step.id, s.kind, s.key]), [['DocumentEntryEvent', 'signal', 'acme-demo-doc-entry-{processInstanceId}']]);

    const prepared = prepareInteractions(spec, null).spec;
    const ia = prepared.interactions!.find(i => i.stepId === 'DocumentEntryEvent')!;
    // nothing to bring (no catalog, no mapping): no class with an empty field - NoInput
    assert.equal(ia.inTypeId, undefined);
    assert.equal(ia.outTypeId, undefined);
    assert.deepEqual((prepared.types ?? []).filter(t => t.interactionId === ia.id), []);

    const scala = renderInteraction(ia, prepared, new Map() as never);
    assert.match(scala, /object DocumentEntrySE extends CompanyBpmnSignalEventDsl:/);
    assert.match(scala, /val messageName = "acme-demo-doc-entry-\{processInstanceId\}"/);
    assert.match(scala, /type In = NoInput/);
    assert.match(scala, /lazy val example = signalEvent\(\s*NoInput\(\)/);
    assert.doesNotMatch(scala, /case class In\b|type Out|NoOutput/);
  });

  test(`${engine}: a signal name written with {processInstanceId} goes into the BPMN in the form of the engine`, () => {
    const xml = bpmn(engine);
    const spec = importBpmn(xml, 'doc').spec;
    const step = allSteps(spec.steps).find(s => s.id === 'DocumentEntryEvent')!;
    step.messageName = 'acme-demo-doc-entry-{processInstanceId}';
    const back = importBpmn(writeBpmn(xml, spec).xml, 'doc').spec;
    assert.equal(
      allSteps(back.steps).find(s => s.id === 'DocumentEntryEvent')!.messageName,
      engine === 'c7' ? 'acme-demo-doc-entry-${execution.processInstanceId}' : '="acme-demo-doc-entry-" + string(camunda.processInstance.key)',
    );
  });

  test(`${engine}: the signal of the domain is found by its name with {processInstanceId} - its In is taken over`, () => {
    const process = `package ${PKG}

object Doc extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""
  lazy val example = process(NoInput(), NoOutput())
end Doc
`;
    const signal = `package ${PKG}

object DocumentEntrySE extends CompanyBpmnSignalEventDsl:
  val messageName   = "acme-demo-doc-entry-{processInstanceId}"
  val descr: String = "Das Dokument ist da."

  case class In(fileId: String = "f-1")
  object In:
    given ApiSchema[In] = deriveApiSchema
    given InOutCodec[In] = deriveInOutCodec
  lazy val example = signalEvent(In())
end DocumentEntrySE
`;
    const domain = [...scanScala(process, 'Doc.scala'), ...scanScala(signal, 'DocumentEntrySE.scala')];
    const r = enrichSpec({ ...importBpmn(bpmn(engine), 'doc').spec, project: 'acme-demo' }, domain, null)!;
    assert.deepEqual(r.matched, ['DocumentEntrySE']);
    const ia = r.spec.interactions!.find(i => i.name === 'DocumentEntrySE')!;
    assert.equal(ia.key, 'acme-demo-doc-entry-{processInstanceId}');
    assert.deepEqual(r.spec.types!.find(t => t.id === ia.inTypeId)?.fields?.map(f => f.name), ['fileId']);
  });
}

const eventSub = (engine: 'c7' | 'c8') => bpmn(engine).replace('</bpmn:process>', `  <bpmn:subProcess id="StopSubProcess" triggeredByEvent="true">
      <bpmn:startEvent id="StopStartEvent" name="Stop"><bpmn:outgoing>s1</bpmn:outgoing><bpmn:signalEventDefinition signalRef="StopSignal" /></bpmn:startEvent>
      <bpmn:endEvent id="StoppedEndEvent"><bpmn:incoming>s1</bpmn:incoming></bpmn:endEvent>
      <bpmn:sequenceFlow id="s1" sourceRef="StopStartEvent" targetRef="StoppedEndEvent"/>
    </bpmn:subProcess>
  </bpmn:process>
  <bpmn:signal id="StopSignal" name="acme-demo-doc-stop" />`);

for (const engine of ['c7', 'c8'] as const) {
  test(`${engine}: the signal start of an event sub process is an interaction too`, () => {
    const open = missingInteractions({ ...importBpmn(eventSub(engine), 'doc').spec, project: 'acme-demo' });
    assert.deepEqual(open.map(s => [s.step.id, s.kind, s.key]), [
      ['DocumentEntryEvent', 'signal', 'acme-demo-doc-entry-{processInstanceId}'],
      ['StopStartEvent', 'signal', 'acme-demo-doc-stop'],
    ]);
  });
}

test('the origin: the signal of the domain is the same in every spelling of the instance', () => {
  const model = { domainTypes: [{ owner: 'CancelSE', dsl: 'SignalEvent', pkg: PKG, key: 'cancel-${SignalEvent.Dynamic_ProcessInstance}' }] } as unknown as Model;
  for (const key of [
    'cancel-{processInstanceId}',
    'cancel-${execution.processInstanceId}',
    '="cancel-" + string(camunda.processInstance.key)',
  ]) {
    assert.deepEqual(interactionOrigin({ kind: 'signal', key }, model, PKG), { owner: 'CancelSE', pkg: PKG, foreign: false }, key);
  }
  // per instance: in another package it is not the same signal - a new one
  assert.deepEqual(interactionOrigin({ kind: 'signal', key: 'cancel-{processInstanceId}' }, model, 'acme.other'), { foreign: false });
});

test('the origin: another text in braces is no placeholder - two such names are two signals', () => {
  const model = { domainTypes: [{ owner: 'DocSE', dsl: 'SignalEvent', pkg: 'acme.other', key: 'doc-{a}' }] } as unknown as Model;
  assert.deepEqual(interactionOrigin({ kind: 'signal', key: 'doc-{b}' }, model, PKG), { foreign: false });
  assert.deepEqual(interactionOrigin({ kind: 'signal', key: 'doc-{a}' }, model, PKG), { owner: 'DocSE', pkg: 'acme.other', foreign: true });
});

for (const engine of ['c7', 'c8'] as const) {
  test(`${engine}: a caught signal of another process is wiring - no interaction`, () => {
    for (const name of ['orderCreated', engine === 'c7' ? 'acme-other-cancel-${execution.processInstanceId}' : '=&#34;acme-other-cancel-&#34; + string(camunda.processInstance.key)']) {
      assert.deepEqual(missingInteractions({ ...importBpmn(bpmn(engine, name), 'doc').spec, project: 'acme-demo' }), [], name);
    }
  });
}

test('a thrown signal - intermediate event and end - is an interaction as well', () => {
  const xml = bpmn('c7')
    .replace(/<bpmn:intermediateCatchEvent id="DocumentEntryEvent"(.*?)<\/bpmn:intermediateCatchEvent>/, '<bpmn:intermediateThrowEvent id="DocumentEntryEvent"$1</bpmn:intermediateThrowEvent>')
    .replace('<bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming>', '<bpmn:endEvent id="EndEvent" name="Done"><bpmn:incoming>f2</bpmn:incoming><bpmn:signalEventDefinition signalRef="DoneSignal" />')
    .replace('</bpmn:definitions>', '  <bpmn:signal id="DoneSignal" name="acme-demo-doc-done" />\n</bpmn:definitions>');
  const prepared = prepareInteractions({ ...importBpmn(xml, 'doc').spec, project: 'acme-demo' }, null).spec;
  assert.deepEqual(prepared.interactions!.map(i => [i.stepId, i.kind, i.key, !!i.inTypeId, i.outTypeId]), [
    ['DocumentEntryEvent', 'signal', 'acme-demo-doc-entry-{processInstanceId}', false, undefined],
    ['EndEvent', 'signal', 'acme-demo-doc-done', false, undefined],
  ]);
});

test('a prepared interaction with fields from the mappings gets its class - without, NoInput / NoOutput', () => {
  const xml = bpmn('c7')
    .replace(/<bpmn:intermediateCatchEvent id="DocumentEntryEvent"(.*?)<\/bpmn:intermediateCatchEvent>/, '<bpmn:intermediateThrowEvent id="DocumentEntryEvent"$1</bpmn:intermediateThrowEvent>');
  const spec = { ...importBpmn(xml, 'doc').spec, project: 'acme-demo' };
  spec.steps = spec.steps.map(s => (s.id === 'DocumentEntryEvent' ? { ...s, inputs: [{ name: 'fileId', expression: '= fileId' }] } : s));
  const prepared = prepareInteractions(spec, null).spec;
  const ia = prepared.interactions!.find(i => i.stepId === 'DocumentEntryEvent')!;
  assert.deepEqual(prepared.types!.find(t => t.id === ia.inTypeId)?.fields?.map(f => f.name), ['fileId']);
});

test('the export: a class without a field is NoInput / NoOutput', () => {
  const ia = { id: 'ia', stepId: 's', kind: 'userTask' as const, name: 'CheckUT', key: 'check', inTypeId: 't-in', outTypeId: 't-out' };
  const spec = { processId: 'p', name: 'p', steps: [], interactions: [ia],
    types: [{ id: 't-in', name: 'CheckUT.In', kind: 'case', fields: [{ id: 'f', name: '', type: 'String' }] }, { id: 't-out', name: 'CheckUT.Out', kind: 'case', fields: [] }] } as never;
  const scala = renderInteraction(ia, spec, new Map() as never);
  assert.match(scala, /type In = NoInput/);
  assert.match(scala, /type Out = NoOutput/);
  assert.match(scala, /userTask\(\s*NoInput\(\),\s*NoOutput\(\)/);
});
