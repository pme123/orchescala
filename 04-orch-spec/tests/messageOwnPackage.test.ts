// A message of the package of the process whose name does not start with the process ID
// (`acme-demo-printDocumentV1.PrintDoneMsg` in `acme-demo-print-document`): it still belongs to
// the process - the sync matches it to the waiting step, its In comes into the data model.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-print-document';
const PKG = 'acme.demo.domain.printDocument.v1';
const MSG = 'acme-demo-printDocumentV1.PrintDoneMsg';

const bpmn = (name: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:intermediateCatchEvent id="PrintDoneMsgEvent" name="PrintDoneMsg">
      <bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
      <bpmn:messageEventDefinition messageRef="M1" />
    </bpmn:intermediateCatchEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="PrintDoneMsgEvent"/>
    <bpmn:sequenceFlow id="f2" sourceRef="PrintDoneMsgEvent" targetRef="EndEvent"/>
  </bpmn:process>
  <bpmn:message id="M1" name="${name}" />
</bpmn:definitions>`;

const processSource = `package ${PKG}

object PrintDocument extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(docId: String)
  lazy val example = process(In("x"), NoOutput())
end PrintDocument
`;

const messageSource = (pkg: string) => `package ${pkg}

object PrintDoneMsg extends CompanyBpmnMessageEventDsl:
  val messageName = "${MSG}"
  val descr: String = ""

  case class In(gravitonDocId: String)

  lazy val example = messageEvent(In("1"))
end PrintDoneMsg
`;

const enriched = (name = MSG, pkg = PKG) => {
  const domain = [...scanScala(processSource, 'PrintDocument.scala'), ...scanScala(messageSource(pkg), 'PrintDoneMsg.scala')];
  return enrichSpec({ ...importBpmn(bpmn(name), 'print').spec, project: 'acme-demo' }, domain, null)!;
};

test('a message of the own package is matched although its name lacks the process id', () => {
  const r = enriched();
  assert.deepEqual(r.unmatched, []);
  const ia = (r.spec.interactions ?? []).find(i => i.stepId === 'PrintDoneMsgEvent');
  assert.equal(ia?.kind, 'message');
  assert.equal(ia?.name, 'PrintDoneMsg');
  assert.equal(ia?.key, MSG);
  const inT = (r.spec.types ?? []).find(t => t.id === ia?.inTypeId);
  assert.deepEqual(inT?.fields?.map(f => f.name), ['gravitonDocId']);
});

test('another message name stays unmatched - and so does the message of another package', () => {
  assert.deepEqual(enriched('acme-demo-other').unmatched, ['PrintDoneMsg']);
  const foreign = enriched(MSG, 'acme.other.domain.print.v1');
  assert.equal((foreign.spec.interactions ?? []).some(i => i.stepId === 'PrintDoneMsgEvent'), false);
});
