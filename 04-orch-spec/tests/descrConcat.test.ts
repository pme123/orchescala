// `val descr` as texts joined with `+` over several lines: the whole text is the description, a
// line per line of the code - not the first line with a dangling `+`. The export writes it as a
// multi-line string.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';

const source = (descr: string) => `package acme.demo.domain.print.v1

object CreatePrintlist extends CompanyBpmnCustomTaskDsl:
  val topicName = "acme-demo-createPrintlist"
${descr}

  case class In(clientKey: Long)
  object In:
    lazy val example = In(clientKey = 1L)
  lazy val example = customTask(In.example, NoOutput())
end CreatePrintlist
`;

const scan = (descr: string) => scanScala(source(descr), 'CreatePrintlist.scala').find(t => t.name === 'CreatePrintlist.In')!;

test('scan: a descr continued with + at the end of the line is one text - no expression', () => {
  const t = scan(`  val descr: String = "Creates the printlist for the client, " +
    "it creates a list of _ContractTypes_ (printing is done by CAM)." // done`);
  assert.equal(t.ownerDescr, 'Creates the printlist for the client,\nit creates a list of _ContractTypes_ (printing is done by CAM).');
  assert.equal(t.ownerDescrExpr, undefined);
  // the class after it is still read
  assert.deepEqual(t.fields?.map(f => f.name), ['clientKey']);
});

test('scan: the + at the start of the next line, three parts', () => {
  const t = scan(`  val descr: String = "One, "
    + "two, "
    + "three."`);
  assert.equal(t.ownerDescr, 'One,\ntwo,\nthree.');
  assert.equal(t.ownerDescrExpr, undefined);
});

test('scan: a text on one line ends there - a + inside it does not continue it', () => {
  const t = scan(`  val descr: String = "a + b"
  val other = 1`);
  assert.equal(t.ownerDescr, 'a + b');
});

// ── through import, sync and export ──────────────────────────────────────────
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn } from '../src/bpmn';
import { enrichSpec } from '../src/projectImport';
import { mergeDomain } from '../src/domainMerge';
import { scalaFiles } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-printV1';
const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:serviceTask id="CreatePrintlistTask" name="Create printlist" camunda:type="external" camunda:topic="acme-demo-createPrintlist"><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing></bpmn:serviceTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="CreatePrintlistTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="CreatePrintlistTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;
const processSource = `package acme.demo.domain.print.v1

object Print extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""
  case class In(clientKey: Long)
  object In:
    lazy val example = In(clientKey = 1L)
  lazy val example = process(In.example, NoOutput())
end Print
`;
const CONCAT = `  val descr: String = "Creates the printlist for the client, " +
    "it creates a list of _ContractTypes_."`;

const imported = () => {
  const domain = [...scanScala(processSource, 'Print.scala'), ...scanScala(source(CONCAT), 'CreatePrintlist.scala')];
  return enrichSpec({ ...importBpmn(bpmn, 'print').spec, project: 'acme-demo' }, domain, null)!.spec;
};
const worker = (s: ReturnType<typeof imported>) => scalaFiles(s, null).find(f => f.path.endsWith('/CreatePrintlist.scala'))!.content;

test('export: the joined text as a multi-line string', () => {
  const content = worker(imported());
  assert.match(content, /val descr: String =\n\s+"""Creates the printlist for the client,\n\s+\|it creates a list of _ContractTypes_\.\n\s+\|"""\.stripMargin/, content);
  assert.doesNotMatch(content, /" \+/);
});

test('sync: a spec an earlier sync cut off at the + gets the whole text of the domain', () => {
  const spec = imported();
  const cut = {
    ...spec,
    interactions: (spec.interactions ?? []).map(i => (i.name === 'CreatePrintlist'
      ? { ...i, descr: 'Creates the printlist for the client, " +', descrExpr: '"Creates the printlist for the client, " +' } : i)),
  };
  // even unsynced it is not written as it is - that would not compile
  assert.doesNotMatch(worker(cut), /" \+\n/);
  // … with spaces or a line break after the `+` too
  for (const tail of [' +  ', ' +\n', ' +\n    ']) {
    const spaced = { ...cut, interactions: cut.interactions.map(i => (i.descrExpr ? { ...i, descrExpr: `"Creates the printlist for the client, "${tail}` } : i)) };
    assert.doesNotMatch(worker(spaced), /" \+\s*\n\s*\n/, tail);
    assert.equal(mergeDomain(spaced, spec, { status: DEFAULT_MERGE_STATUS }).spec.interactions!.find(i => i.name === 'CreatePrintlist')!.descrExpr, undefined);
  }
  const merged = mergeDomain(cut, spec, { status: DEFAULT_MERGE_STATUS }).spec;
  const ia = (merged.interactions ?? []).find(i => i.name === 'CreatePrintlist')!;
  assert.equal(ia.descr, 'Creates the printlist for the client,\nit creates a list of _ContractTypes_.');
  assert.equal(ia.descrExpr, undefined);
});
