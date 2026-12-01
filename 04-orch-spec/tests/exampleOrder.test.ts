// The example of a class in the domain: its arguments in another order than the fields, and a
// value of the code in a text field (`importantText`) - the export writes both as they were.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { mergeDomain } from '../src/domainMerge';
import { scalaFiles } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-mailV1';
const PKG = 'acme.demo.domain.mail.v1';

const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f1</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const sources = (example: string): Record<string, string> => ({
  'Mail.scala': `package ${PKG}

import ${PKG}.schema.*

object Mail extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(data: EmailData)
  object In:
    lazy val example = In(data = EmailData.example)
  end In

  lazy val example = process(In.example, NoOutput())
end Mail
`,
  'schema/EmailData.scala': `package ${PKG}.schema

case class EmailData(
    title: String,
    \`fields.0.key\`: String,
    \`fields.0.value\`: String,
    \`fields.1.key\`: String,
    \`fields.1.value\`: String
)
object EmailData:
  lazy val example = EmailData(
${example}
  )
`,
});

const reordered = `    title = "Hello",
    \`fields.0.key\` = "Wichtig",
    \`fields.1.key\` = "Betrag",
    \`fields.0.value\` = importantText,
    \`fields.1.value\` = "200.5"`;
const inClassOrder = `    title = "Hello",
    \`fields.0.key\` = "Wichtig",
    \`fields.0.value\` = importantText,
    \`fields.1.key\` = "Betrag",
    \`fields.1.value\` = "200.5"`;

const imported = (example: string) => {
  const domain = Object.entries(sources(example)).flatMap(([path, text]) => scanScala(text, path));
  return enrichSpec({ ...importBpmn(bpmn, 'mail').spec, project: 'acme-demo' }, domain, null)!.spec;
};
const exampleOf = (spec: ReturnType<typeof imported>) => {
  const content = scalaFiles(spec, null).find(f => f.path.endsWith('/schema/EmailData.scala'))!.content;
  return /lazy val example = EmailData\(\n([\s\S]*?)\n\s*\)\n/.exec(content)![1].split('\n').map(l => l.trim().replace(/,$/, ''));
};
const emailData = (spec: ReturnType<typeof imported>) => (spec.types ?? []).find(t => t.name === 'EmailData')!;

test('export: the example in the order of the domain - the class keeps its own', () => {
  const spec = imported(reordered);
  assert.deepEqual(emailData(spec).exampleOrder, ['title', 'fields.0.key', 'fields.1.key', 'fields.0.value', 'fields.1.value']);
  assert.deepEqual(emailData(spec).fields?.map(f => f.name), ['title', 'fields.0.key', 'fields.0.value', 'fields.1.key', 'fields.1.value']);
  assert.deepEqual(exampleOf(spec), reordered.split('\n').map(l => l.trim().replace(/,$/, '')));
});

test('export: an example in class order needs no order - and a new field goes to the end of a reordered one', () => {
  const plain = imported(inClassOrder);
  assert.equal(emailData(plain).exampleOrder, undefined);
  assert.deepEqual(exampleOf(plain), inClassOrder.split('\n').map(l => l.trim().replace(/,$/, '')));
  const spec = imported(reordered);
  emailData(spec).fields!.splice(1, 0, { id: 'f-new', name: 'subject', type: 'String' });
  assert.equal(exampleOf(spec).at(-1), 'subject = "Beispiel"');
});

test('export: a value of the code in a text field stays one - typed by hand it is a text', () => {
  const spec = imported(reordered);
  const value = emailData(spec).fields!.find(f => f.name === 'fields.0.value')!;
  assert.deepEqual([value.example, value.exampleScala], ['importantText', 'importantText']);
  assert.ok(exampleOf(spec).includes('`fields.0.value` = importantText'));
  // a literal needs no marker
  assert.equal(emailData(spec).fields!.find(f => f.name === 'title')!.exampleScala, undefined);
  // changed in the app: a text again
  value.example = 'otherText';
  assert.ok(exampleOf(spec).includes('`fields.0.value` = "otherText"'));
});

test('sync: a spec from before gets order and value from the domain; the order goes when the domain has none', () => {
  const spec = imported(reordered);
  const before = {
    ...spec,
    types: (spec.types ?? []).map(({ exampleOrder: _, ...t }) => ({ ...t, fields: t.fields?.map(({ exampleScala: _s, ...f }) => f) })),
  };
  const merged = mergeDomain(before, spec, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.deepEqual(exampleOf(merged), reordered.split('\n').map(l => l.trim().replace(/,$/, '')));
  const back = mergeDomain(spec, imported(inClassOrder), { status: DEFAULT_MERGE_STATUS }).spec;
  assert.equal(emailData(back).exampleOrder, undefined);
});

test('sync: the example of the domain wins over the one of the specification - which stays where the domain has none', () => {
  const spec = imported(reordered);
  const stale = {
    ...spec,
    types: (spec.types ?? []).map(t => ({ ...t, fields: t.fields?.map(f => (f.name === 'fields.1.key' ? { ...f, example: '"Kuendigungsfrist von"' } : f)) })),
  };
  const merged = mergeDomain(stale, spec, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.equal(emailData(merged).fields!.find(f => f.name === 'fields.1.key')!.example, '"Betrag"');
  // the domain without an example for a field: the one of the specification stays
  const fresh = { ...spec, types: (spec.types ?? []).map(t => ({ ...t, fields: t.fields?.map(({ example, ...f }) => (f.name === 'title' ? f : { ...f, example })) })) };
  const kept = mergeDomain(spec, fresh, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.equal(emailData(kept).fields!.find(f => f.name === 'title')!.example, '"Hello"');
});
