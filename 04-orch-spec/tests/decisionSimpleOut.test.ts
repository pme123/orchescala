// A DMN decision with a simple value (`singleEntry`): its Out is `type Out = Boolean`, no class.
// The import makes it the Out with exactly one field - no «Out fehlt», and the export writes
// `type Out = Boolean` again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { collectFindings } from '../src/findings';
import { enrichSpec } from '../src/projectImport';
import { indexTypes, renderInteraction } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-changeAddress';
const PKG = 'acme.demo.domain.changeAddress.v1';
const DECISION = 'acme-demo-changeAddress-addressType';

const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:businessRuleTask id="PolicyTask" name="policy" camunda:decisionRef="${DECISION}" camunda:resultVariable="initiatorPolicy" camunda:mapDecisionResult="singleEntry">
      <bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
    </bpmn:businessRuleTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="PolicyTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="PolicyTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const processSource = `package ${PKG}

object ChangeAddress extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(addressType: Int)
  object In:
    lazy val example = In(1)
  end In

  lazy val example = process(In.example, NoOutput())
end ChangeAddress
`;

const decisionSource = `package ${PKG}

object AddressTypePolicyDmn extends CompanyBpmnDecisionDsl:
  val decisionId = "${DECISION}"
  val descr: String = "Evaluates if the change is possible."

  case class In(addressType: Int, isCustomerResponsible: Boolean)
  object In:
    lazy val example = In(1, true)
  end In

  type Out = Boolean

  lazy val example = singleEntry(In.example, true)
end AddressTypePolicyDmn
`;

// as the domain usually has it: the example of the value in an `object Out`
const decisionWithObjectOut = decisionSource.replace('  type Out = Boolean\n', `  type Out = Boolean

  object Out:
    lazy val example        = true
    lazy val exampleMinimal = example
`).replace('singleEntry(In.example, true)', 'singleEntry(In.example, Out.example)');

const enriched = (source = decisionSource, resultVariable = 'initiatorPolicy') => {
  const domain = [...scanScala(processSource, 'ChangeAddress.scala'), ...scanScala(source, 'AddressTypePolicyDmn.scala')];
  return enrichSpec({ ...importBpmn(bpmn.replace('camunda:resultVariable="initiatorPolicy"', `camunda:resultVariable="${resultVariable}"`), 'change-address').spec, project: 'acme-demo' }, domain, null)!;
};

test('a decision with `type Out = Boolean` gets an Out with one field of that type', () => {
  const r = enriched();
  assert.deepEqual(r.warnings, []);
  const ia = (r.spec.interactions ?? []).find(i => i.stepId === 'PolicyTask')!;
  assert.equal(ia.decisionResult, 'singleEntry');
  const out = (r.spec.types ?? []).find(t => t.id === ia.outTypeId);
  assert.ok(out, 'Out is there');
  assert.deepEqual(out!.fields?.map(f => [f.name, f.type]), [['initiatorPolicy', 'Boolean']]);
});

test('no «Out fehlt» and no DMN warning for it', () => {
  const r = enriched();
  const f = collectFindings(r.spec, null, allSteps(r.spec.steps)).get('PolicyTask');
  const all = [...(f?.errors ?? []), ...(f?.warnings ?? [])];
  assert.ok(!all.some(m => /Out fehlt|genau ein Feld/.test(m)), all.join('\n'));
});

test('the export writes `type Out = Boolean` again - its example in `object Out`', () => {
  const r = enriched();
  const ia = (r.spec.interactions ?? []).find(i => i.stepId === 'PolicyTask')!;
  const code = renderInteraction(ia, r.spec, indexTypes(r.spec.types));
  assert.match(code, /type Out = Boolean\n\n  object Out:\n    lazy val example        = true\n    lazy val exampleMinimal = example\n/);
  assert.match(code, /singleEntry\(\n    In\.example,\n    Out\.example\n  \)/);
});

test('with an `object Out` in the domain: the same Out with one field', () => {
  const r = enriched(decisionWithObjectOut);
  assert.deepEqual(r.warnings, []);
  const ia = (r.spec.interactions ?? []).find(i => i.stepId === 'PolicyTask')!;
  assert.equal(ia.decisionResult, 'singleEntry');
  const out = (r.spec.types ?? []).find(t => t.id === ia.outTypeId);
  assert.deepEqual(out?.fields?.map(f => [f.name, f.type]), [['initiatorPolicy', 'Boolean']]);
  // and it is written back as it was
  const code = renderInteraction(ia, r.spec, indexTypes(r.spec.types));
  assert.ok(code.includes(decisionWithObjectOut.slice(decisionWithObjectOut.indexOf('  type Out'), decisionWithObjectOut.indexOf('  lazy val example = singleEntry'))), code);
});

test('collectEntries: the same Out - the decision passes a list of its example', () => {
  const r = enriched(decisionWithObjectOut.replace('singleEntry(In.example, Out.example)', 'collectEntries(In.example, Seq(Out.example))'));
  const ia = (r.spec.interactions ?? []).find(i => i.stepId === 'PolicyTask')!;
  ia.decisionResult = 'collectEntries';
  const out = (r.spec.types ?? []).find(t => t.id === ia.outTypeId);
  assert.deepEqual(out?.fields?.map(f => [f.name, f.type]), [['initiatorPolicy', 'Boolean']]);
  const code = renderInteraction(ia, r.spec, indexTypes(r.spec.types));
  assert.match(code, /type Out = Boolean\n\n  object Out:\n    lazy val example        = true\n/);
  assert.match(code, /collectEntries\(\n    In\.example,\n    Seq\(Out\.example\)\n  \)/);
});

test('a result variable that is no Scala name: the field of the value is `value`', () => {
  for (const rv of ['my-result', 'a.b', '', 'type', 'given']) {
    const r = enriched(decisionSource, rv);
    const ia = (r.spec.interactions ?? []).find(i => i.stepId === 'PolicyTask')!;
    const out = (r.spec.types ?? []).find(t => t.id === ia.outTypeId);
    assert.deepEqual(out?.fields?.map(f => f.name), ['value'], rv);
  }
});
