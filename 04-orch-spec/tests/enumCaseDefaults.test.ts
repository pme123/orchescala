// The values an enum case fixes for its parameters (`clientSegment: Int = 10`, `useCase: UseCase =
// CreatePerson`) are part of the JSON - they stay: read by the import per case, also of a shared
// field, and written in the signature again. The example does not set them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { indexTypes, renderType } from '../src/scala';
import { DEFAULT_MERGE_STATUS } from '../src/bpmn';
import { mergeDomain } from '../src/domainMerge';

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

const source = `package acme.demo.domain.openAccount.v1

object OpenAccount extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  enum In:
    def useCase: String

    case person(
        name: String,
        // static
        segment: Int = 10,
        useCase: String = "CreatePerson"
    )
    case company(
        name: String,
        segment: Int = 20,
        useCase: String = "CreateCompany"
    )
    case other(name: String, segment: Int, useCase: String = "CreateOther")
  end In
  object In:
    object person:
      lazy val example = person(name = "Muster")
    object company:
      lazy val example = company(name = "Acme AG")
    object other:
      lazy val example = other(name = "Muster", segment = 15)
    lazy val example: In = person.example
  end In

  case class Out(ok: Boolean = true)

  lazy val example = process(In.example, Out())
end OpenAccount
`;

test('the values a case fixes stay: per case in the signature, not in the example', () => {
  const r = enrichSpec({ ...importBpmn(bpmn, 'open-account').spec, project: 'acme-demo' }, scanScala(source, 'OpenAccount.scala'), null);
  assert.ok(r);
  const input = r.spec.types!.find(t => t.root)!;
  assert.deepEqual(input.values?.map(v => v.defaults), [
    { segment: '10', useCase: '"CreatePerson"' },
    { segment: '20', useCase: '"CreateCompany"' },
    { useCase: '"CreateOther"' },
  ]);
  // a shared field has the example of the first case - another value stays with its case
  assert.deepEqual(input.values?.map(v => v.examples), [undefined, { name: '"Acme AG"' }, { segment: '15' }]);
  const scala = renderType(input, indexTypes(r.spec.types, null));
  assert.match(scala, /case person\([\s\S]*?segment: Int = 10,\s+useCase: String = "CreatePerson"\s+\)/);
  assert.match(scala, /case company\([\s\S]*?segment: Int = 20,\s+useCase: String = "CreateCompany"\s+\)/);
  // the shared field is declared once, without a value
  assert.match(scala, /\n  def useCase: String\n/);
  const companion = (name: string) => scala.slice(scala.indexOf(`  object ${name}:`), scala.indexOf(`  end ${name}`));
  assert.match(companion('company'), /name = "Acme AG"/);
  assert.match(companion('other'), /name = "Muster",\n\s+segment = 15\n/);
  assert.doesNotMatch(companion('company'), /segment|useCase/);
});

const noExamples = `package acme.demo.domain.openAccount.v1

object OpenAccount extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(clientKey: Long = 1L)

  enum Out:
    case Printlist(
        printList: Seq[String] = Seq("a")
    )
    case ContractsForCAM(
        contractTypes: Seq[String] = Seq(Agreement.contractType),
        count: Int = 2
    )
  end Out
  object Out:
    given ApiSchema[Out] = deriveApiSchema
    given InOutCodec[Out] = deriveInOutCodec
  end Out

  lazy val example = process(In(), Out.Printlist())
end OpenAccount
`;

test('a case without an example of its own: its defaults become the example - not kept in the signature', () => {
  const r = enrichSpec({ ...importBpmn(bpmn, 'open-account').spec, project: 'acme-demo' }, scanScala(noExamples, 'OpenAccount.scala'), null);
  assert.ok(r);
  const out = r.spec.types!.find(t => t.processOut)!;
  assert.deepEqual(out.values?.map(v => v.defaults), [undefined, undefined]);
  const scala = renderType(out, indexTypes(r.spec.types, null));
  assert.match(scala, /case Printlist\(\n\s+printList: Seq\[String\]\n\s+\)/, scala);
  assert.match(scala, /case ContractsForCAM\(\n\s+contractTypes: Seq\[String\],\n\s+count: Int\n\s+\)/);
  assert.match(scala, /object Printlist:\n\s+lazy val example: Out\.Printlist = Out\.Printlist\(\n\s+printList = Seq\("a"\)\n/);
  assert.match(scala, /object ContractsForCAM:[\s\S]*?contractTypes = Seq\(Agreement\.contractType\),\n\s+count = 2\n/);
});

test('sync: the values a case fixes in another order of the keys are no change', () => {
  const r = enrichSpec({ ...importBpmn(bpmn, 'open-account').spec, project: 'acme-demo' }, scanScala(source, 'OpenAccount.scala'), null)!;
  const reversed = (o: Record<string, string> | undefined) => (o ? Object.fromEntries(Object.entries(o).reverse()) : o);
  const stored = {
    ...r.spec,
    types: r.spec.types!.map(t => ({ ...t, status: 'accepted' as const, ...(t.values ? { values: t.values.map(v => ({ ...v, ...(v.defaults ? { defaults: reversed(v.defaults) } : {}) })) } : {}) })),
  };
  const { report } = mergeDomain(stored, r.spec, { status: DEFAULT_MERGE_STATUS });
  assert.deepEqual(report.changed, []);
});
