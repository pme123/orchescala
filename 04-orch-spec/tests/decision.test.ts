// A DMN decision in the flow: it reads its `In` directly from the process variables
// and writes its result into **one** variable (`resultVariable`) — without mapping.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn } from '../src/bpmn';
import { collectFindings, missingRequiredInputs } from '../src/findings';
import { processVariables } from '../src/feel';
import { writeBpmn } from '../src/bpmnWrite';
import type { DecisionResult, ProcessSpec, Step } from '../src/types';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;
(globalThis as unknown as { XMLSerializer?: unknown }).XMLSerializer ??= class { serializeToString(doc: { toString(): string }) { return doc.toString(); } };

const PID = 'acme-demo-checkV1';

/** Start → decision (resultVariable `rules`) → «ok?» → end */
const bpmn = (condition: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:businessRuleTask id="RulesTask" name="Regeln" camunda:decisionRef="${PID}-Rules" camunda:resultVariable="rules" camunda:mapDecisionResult="singleResult">
      <bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
    </bpmn:businessRuleTask>
    <bpmn:exclusiveGateway id="OkGateway" name="ok?" default="NoFlow">
      <bpmn:incoming>f2</bpmn:incoming><bpmn:outgoing>YesFlow</bpmn:outgoing><bpmn:outgoing>NoFlow</bpmn:outgoing>
    </bpmn:exclusiveGateway>
    <bpmn:endEvent id="YesEnd"><bpmn:incoming>YesFlow</bpmn:incoming></bpmn:endEvent>
    <bpmn:endEvent id="NoEnd"><bpmn:incoming>NoFlow</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="RulesTask" />
    <bpmn:sequenceFlow id="f2" sourceRef="RulesTask" targetRef="OkGateway" />
    <bpmn:sequenceFlow id="YesFlow" name="ja" sourceRef="OkGateway" targetRef="YesEnd">
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">${condition}</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="NoFlow" name="nein" sourceRef="OkGateway" targetRef="NoEnd" />
  </bpmn:process>
</bpmn:definitions>`;

/** The specification with the decision as an interaction: In `topic`, Out `ok` (and `limit`). */
function spec(condition = '${rules.ok}', form: DecisionResult = 'singleResult', outFields = ['ok', 'limit']): ProcessSpec {
  const s = importBpmn(bpmn(condition), 'check.bpmn').spec;
  const types = [
    { id: 't-in', name: 'In', kind: 'case' as const, interactionId: 'ia-rules', fields: [{ id: 'f-topic', name: 'topic', type: 'String' }] },
    {
      id: 't-out', name: 'Out', kind: 'case' as const, interactionId: 'ia-rules',
      fields: outFields.map(n => ({ id: `f-${n}`, name: n, type: n === 'ok' ? 'Boolean' : 'Int' })),
    },
  ];
  const interactions = [{
    id: 'ia-rules', stepId: 'RulesTask', kind: 'decision' as const, name: 'RulesDmn', key: `${PID}-Rules`,
    inTypeId: 't-in', outTypeId: 't-out', decisionResult: form,
  }];
  return { ...s, types: [...(s.types ?? []), ...types], interactions };
}

const step = (s: ProcessSpec, id: string): Step => allSteps(s.steps).find(x => x.id === id)!;

const messages = (s: ProcessSpec): string[] =>
  [...collectFindings(s, null, allSteps(s.steps)).values()].flatMap(f => [...f.errors, ...f.warnings]);

test('a decision reads its In directly - no «Pflichtfeld fehlt» without input mapping', () => {
  const s = spec();
  assert.deepEqual(missingRequiredInputs(step(s, 'RulesTask'), s, null), []);
  assert.deepEqual(messages(s).filter(m => m.includes('Pflichtfeld')), []);
});

test('a gateway after the decision knows its resultVariable', () => {
  assert.deepEqual(messages(spec('${rules.ok}')), []);
});

test('a wrong field of the resultVariable is reported', () => {
  const found = messages(spec('${rules.okk}'));
  assert.ok(found.some(m => m.includes('okk')), found.join(' / '));
});

test('the resultVariable has the shape of the result form', () => {
  const rules = (form: DecisionResult, outFields?: string[]) =>
    processVariables(spec('${rules.ok}', form, outFields), null).find(v => v.name === 'rules');
  // an object with the fields of the Out
  assert.deepEqual(rules('singleResult')?.children?.map(c => c.name), ['ok', 'limit']);
  // a list of them
  const list = rules('resultList');
  assert.equal(list?.type, 'list');
  assert.deepEqual(list?.children?.map(c => c.name), ['ok', 'limit']);
  // a simple value: the one field of the Out
  const entry = rules('singleEntry', ['ok']);
  assert.ok(entry && !['any', 'list', 'context'].includes(entry.type), `singleEntry: ${entry?.type}`);
  assert.equal(entry?.children, undefined);
  // a list of simple values
  assert.equal(rules('collectEntries', ['ok'])?.type, 'list');
});

test('Camunda 8 with output mappings: the resultVariable stays local to the task', () => {
  const s = spec();
  const c8 = (outputs: Step['outputs']): ProcessSpec => ({
    ...s,
    engine: 'c8',
    steps: s.steps.map(x => (x.id === 'RulesTask' ? { ...x, outputs } : x)),
  });
  const names = (p: ProcessSpec) => processVariables(p, null).map(v => v.name);
  assert.ok(names(c8([])).includes('rules'), 'without output mappings Zeebe keeps the resultVariable');
  const mapped = names(c8([{ name: 'ok', expression: '= rules.ok' }]));
  assert.ok(!mapped.includes('rules'), 'with output mappings only the mapped variables are propagated');
  assert.ok(mapped.includes('ok'));
});

test('a field of the result is no variable of its own: `${ok}` is reported, `${rules.ok}` is not', () => {
  const found = messages(spec('${ok}'));
  assert.ok(found.some(m => m.includes('ok')), found.join(' / '));
  assert.deepEqual(messages(spec('${rules.ok}')), []);
});

test('an output of the decision makes a field a variable: `ok = rules.ok`, then `${ok}` is known', () => {
  const s = spec('${ok}');
  const mapped: ProcessSpec = { ...s, steps: s.steps.map(x => (x.id === 'RulesTask' ? { ...x, outputs: [{ name: 'ok', expression: '= rules.ok' }] } : x)) };
  assert.deepEqual(messages(mapped), []);
});

test('the result variable goes back into the diagram - Camunda 7 and 8', () => {
  const s = spec();
  const renamed: ProcessSpec = { ...s, steps: s.steps.map(x => (x.id === 'RulesTask' ? { ...x, resultVariable: 'checkResult' } : x)) };
  const c7 = writeBpmn(bpmn('${rules.ok}'), renamed).xml;
  assert.match(c7, /camunda:resultVariable="checkResult"/);
  const c8xml = bpmn('${rules.ok}')
    .replace('xmlns:camunda="http://camunda.org/schema/1.0/bpmn"', 'xmlns:zeebe="http://camunda.org/schema/zeebe/1.0"')
    .replace(/ camunda:decisionRef="[^"]*" camunda:resultVariable="rules" camunda:mapDecisionResult="singleResult">/,
      `><bpmn:extensionElements><zeebe:calledDecision decisionId="${PID}-Rules" resultVariable="rules" /></bpmn:extensionElements>`);
  const c8 = writeBpmn(c8xml, { ...renamed, engine: 'c8' }).xml;
  assert.match(c8, /<zeebe:calledDecision decisionId="acme-demo-checkV1-Rules" resultVariable="checkResult"\s*\/>/);
});

test('an output of the decision does not read what it writes itself: `ok = ok` is reported, `ok = rules.ok` is not', () => {
  const s = spec();
  const withOut = (expression: string): ProcessSpec =>
    ({ ...s, steps: s.steps.map(x => (x.id === 'RulesTask' ? { ...x, outputs: [{ name: 'ok', expression }] } : x)) });
  const found = messages(withOut('= ok'));
  assert.ok(found.some(m => m.includes('«rules.ok»')), found.join(' / '));
  assert.deepEqual(messages(withOut('= rules.ok')), []);
});

test('Camunda 7: the whole result handed on is JSON (Spin) - the engine keeps it as a Java map', () => {
  const s = spec();
  const withOut = (outputs: Step['outputs']): ProcessSpec =>
    ({ ...s, steps: s.steps.map(x => (x.id === 'RulesTask' ? { ...x, outputs } : x)) });
  const xml = writeBpmn(bpmn('${rules.ok}'), withOut([
    { name: 'rulesJson', expression: '= rules' },
    { name: 'ok', expression: '= rules.ok' },
  ])).xml;
  assert.match(xml, /<camunda:outputParameter name="rulesJson">\$\{JSON\(rules\)\}<\/camunda:outputParameter>/);
  // a field of it is a plain value
  assert.match(xml, /<camunda:outputParameter name="ok">\$\{rules\.ok\}<\/camunda:outputParameter>/);
  // the result handed on as it is in the diagram (`${rules}`): written anew
  const old = bpmn('${rules.ok}').replace('camunda:mapDecisionResult="singleResult">',
    'camunda:mapDecisionResult="singleResult"><bpmn:extensionElements><camunda:inputOutput><camunda:outputParameter name="rulesJson">${rules}</camunda:outputParameter></camunda:inputOutput></bpmn:extensionElements>');
  const again = writeBpmn(old, withOut([{ name: 'rulesJson', expression: '= rules' }])).xml;
  assert.match(again, /\$\{JSON\(rules\)\}/);
  assert.doesNotMatch(again, />\$\{rules\}</);
  // Camunda 8 is JSON anyway
  assert.doesNotMatch(writeBpmn(bpmn('${rules.ok}'), { ...withOut([{ name: 'rulesJson', expression: '= rules' }]), engine: 'c8' }).xml, /JSON\(/);
});
