// «Mit Code abgleichen»: a description belongs to the specification - where the code has another
// one (corrected there), the sync reports it and takes it from the code when asked, per field.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { differingPart, mergeDomain } from '../src/domainMerge';
import type { ProcessSpec } from '../src/types';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-signDocV1';
const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f1</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const source = (signal: string, key: string) => `package acme.demo.domain.signDoc.v1

object SignDoc extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(
      @description("""Sends the signal _wait-${signal}_.
        |Default is \`NOT-SET\`
        |""".stripMargin)
      callingProcessInstanceId: Option[String],
      @description(${key})
      clientKey: Long
  )
  object In:
    lazy val example = In(None, 1L)

  case class Out(ok: Boolean = true)

  lazy val example = process(In.example, Out())
end SignDoc
`;

const keyDescr = '"The key of the client."';
const imported = (signal: string, key = keyDescr): ProcessSpec => {
  const r = enrichSpec({ ...importBpmn(bpmn, 'sign-doc').spec, project: 'acme-demo' }, scanScala(source(signal, key), 'SignDoc.scala'), null);
  assert.ok(r);
  return r.spec;
};
const field = (spec: ProcessSpec, name: string) => spec.types?.find(t => t.root)?.fields?.find(f => f.name === name);

test('a description the code has differently: reported, the one of the specification stays', () => {
  const r = mergeDomain(imported('${callingProcessInstanceId}'), imported('{callingProcessInstanceId}'), { status: DEFAULT_MERGE_STATUS });
  assert.deepEqual(r.report.descriptions.map(d => [d.where, d.spec.includes('${'), d.code.includes('-{calling')]), [['In.callingProcessInstanceId', true, true]]);
  assert.match(field(r.spec, 'callingProcessInstanceId')?.description ?? '', /wait-\$\{callingProcessInstanceId\}/);
});

test('asked for it: the description comes from the code - the id of the field stays, only that field', () => {
  const spec = imported('${callingProcessInstanceId}', '"Old text."');
  const first = mergeDomain(spec, imported('{callingProcessInstanceId}'), { status: DEFAULT_MERGE_STATUS });
  assert.equal(first.report.descriptions.length, 2);
  const key = first.report.descriptions.find(d => d.where === 'In.callingProcessInstanceId')!.key;
  const r = mergeDomain(spec, imported('{callingProcessInstanceId}'), { status: DEFAULT_MERGE_STATUS, takeDescriptions: new Set([key]) });
  assert.match(field(r.spec, 'callingProcessInstanceId')?.description ?? '', /wait-\{callingProcessInstanceId\}/);
  assert.equal(field(r.spec, 'callingProcessInstanceId')?.id, field(spec, 'callingProcessInstanceId')?.id);
  assert.equal(field(r.spec, 'clientKey')?.description, 'Old text.');
});

test('the same description - nothing reported; one in FEEL is no other description', () => {
  assert.deepEqual(mergeDomain(imported('{x}'), imported('{x}'), { status: DEFAULT_MERGE_STATUS }).report.descriptions, []);
  const spec = imported('{x}');
  field(spec, 'clientKey')!.description = '= "The key of the client."';
  assert.deepEqual(mergeDomain(spec, imported('{x}'), { status: DEFAULT_MERGE_STATUS }).report.descriptions, []);
});

test('only line breaks and spaces differ: no other description', () => {
  const spec = imported('{x}');
  const f = spec.types!.find(t => t.root)!.fields!.find(x => x.name === 'callingProcessInstanceId')!;
  // as the code writes it with `"… \n" +`: a space before the line break, the lines joined otherwise
  f.description = f.description!.replace('\n', ' \n   ');
  assert.deepEqual(mergeDomain(spec, imported('{x}'), { status: DEFAULT_MERGE_STATUS }).report.descriptions, []);
});

test('differingPart: both from a little before the first difference', () => {
  const head = 'To create a unique signal you can add an additional identifier. ';
  const d = differingPart(`${head}For example`, `${head}For instance`, 5);
  assert.ok(d.a.startsWith('…') && d.a.endsWith('example') && d.b.endsWith('instance'), JSON.stringify(d));
  assert.equal(d.a.length - 'example'.length, d.b.length - 'instance'.length);
  assert.deepEqual(differingPart('abc', 'abd'), { a: 'abc', b: 'abd' });
});

test('a row nobody filled (prepared class) goes once the code brings fields - a started one stays', () => {
  const spec = imported('{x}');
  const root = spec.types!.find(t => t.root)!;
  root.fields = [...root.fields!, { id: 'blank', name: '', type: 'String' }, { id: 'started', name: '', type: 'Long' }];
  const r = mergeDomain(spec, imported('{x}'), { status: DEFAULT_MERGE_STATUS });
  const ids = r.spec.types!.find(t => t.root)!.fields!.map(f => f.id);
  assert.ok(!ids.includes('blank'), ids.join(', '));
  assert.ok(ids.includes('started'), ids.join(', '));
});
