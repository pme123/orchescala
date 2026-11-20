// «Mit Code abgleichen»: the example is the one of the code (`street = defaultStreet`) - otherwise
// the export would write the value of the specification over it. The example of the specification
// stays only where the code sets none.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { mergeDomain } from '../src/domainMerge';
import type { Field, ProcessSpec } from '../src/types';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-openAccountV1';
const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f1</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const source = (example: string) => `package acme.demo.domain.openAccount.v1

object OpenAccount extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(street: String, phone: Option[String], postcode: String, countryKey: String)
  object In:
    lazy val example = In(
      ${example}
    )

  case class Out(ok: Boolean = true)

  lazy val example = process(In.example, Out())
end OpenAccount
`;

const imported = (example: string): ProcessSpec => {
  const r = enrichSpec({ ...importBpmn(bpmn, 'open-account').spec, project: 'acme-demo' }, scanScala(source(example), 'OpenAccount.scala'), null);
  assert.ok(r);
  return r.spec;
};
const inFields = (spec: ProcessSpec): Field[] => spec.types?.find(t => t.root)?.fields ?? [];
const examples = (spec: ProcessSpec) => Object.fromEntries(inFields(spec).map(f => [f.name, f.example]));

const literals = 'street = "Musterstrasse", phone = Some("+41793333333"), postcode = "3000", countryKey = "CH"';
const fromDomain = 'street = defaultStreet, phone = Some(defaultPhone), postcode = "8000", countryKey = "DE"';

test('the code sets a value of the domain: it replaces the example of the specification', () => {
  const merged = mergeDomain(imported(literals), imported(fromDomain), { status: DEFAULT_MERGE_STATUS }).spec;
  const ex = examples(merged);
  assert.equal(ex.street, 'defaultStreet');
  assert.equal(ex.phone, 'defaultPhone');
});

test('a literal of the code too: what the code sets is the example', () => {
  const merged = mergeDomain(imported(literals), imported(fromDomain), { status: DEFAULT_MERGE_STATUS }).spec;
  const ex = examples(merged);
  assert.equal(ex.postcode, '"8000"');
  assert.equal(ex.countryKey, '"DE"');
});

test('the code sets no example for a field: the one of the specification stays', () => {
  const merged = mergeDomain(imported(literals), imported('street = defaultStreet, phone = None, postcode = "8000", countryKey = "DE"'),
    { status: DEFAULT_MERGE_STATUS }).spec;
  // `None` is the code's example of an optional field - it is one
  assert.equal(examples(merged).phone, 'None');
  const spec = imported(literals);
  const noExample = imported(literals);
  for (const f of inFields(noExample)) { delete f.example; delete f.exampleImports; }
  assert.equal(examples(mergeDomain(spec, noExample, { status: DEFAULT_MERGE_STATUS }).spec).street, '"Musterstrasse"');
});

test('the ids of the fields stay', () => {
  const before = imported(literals);
  const merged = mergeDomain(before, imported(fromDomain), { status: DEFAULT_MERGE_STATUS }).spec;
  assert.deepEqual(inFields(merged).map(f => f.id), inFields(before).map(f => f.id));
});
