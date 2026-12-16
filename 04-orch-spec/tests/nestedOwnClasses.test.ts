// Classes in the companion of an own class (`object Docs:` ⏎ `object \`Contract-A\`:` ⏎
// `case class Data(`) are classes of the data model - named with their Scala path, so two
// `Data` stay two - and the export writes them into that companion again, not to `schema/`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { checkTypes, scalaFiles } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-docs-printDocsV1';
const PKG = 'acme.docs.domain.printDocs.v1';

const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f1</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const processSource = `package ${PKG}

import ${PKG}.schema.*

object PrintDocs extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(docs: Docs)
  object In:
    lazy val example = In(Docs.example)
  end In

  lazy val example = process(In.example, NoOutput())
end PrintDocs
`;

const docsSource = `package ${PKG}.schema

enum Docs:
  case Plain(DATA: Docs.Plain.Data)
  case \`Contract-A\`(DATA: Docs.\`Contract-A\`.Data)
end Docs

object Docs:
  given ApiSchema[Docs]  = deriveApiSchema

  object Plain:
    case class Data(
        REC: Rec
    )
    object Data:
      lazy val example = Data(
        REC = Rec.example
      )
    end Data
    case class Rec(name: String)
    object Rec:
      lazy val example = Rec(
        name = "plain"
      )
    end Rec
  end Plain

  object \`Contract-A\`:
    case class Data(kind: Int)
    object Data:
      lazy val example = Data(
        kind = 2
      )
    end Data
  end \`Contract-A\`
end Docs
`;

const enriched = () => {
  const domain = [...scanScala(processSource, 'PrintDocs.scala'), ...scanScala(docsSource, 'schema/Docs.scala')];
  return enrichSpec({ ...importBpmn(bpmn, 'print-docs').spec, project: 'acme-docs' }, domain, null)!;
};

test('the classes in the companion of an own enum are classes of the data model - with their path', () => {
  const r = enriched();
  const names = (r.spec.types ?? []).map(t => t.name).sort();
  for (const n of ['Docs', 'Docs.Plain.Data', 'Docs.Plain.Rec', 'Docs.`Contract-A`.Data']) assert.ok(names.includes(n), `${n} in ${names.join(', ')}`);
  // the fields point to them, not to the catalog
  const docs = (r.spec.types ?? []).find(t => t.name === 'Docs')!;
  const byId = new Map((r.spec.types ?? []).map(t => [t.id, t.name]));
  assert.deepEqual(docs.values?.map(v => byId.get(v.fields?.[0]?.type ?? '')), ['Docs.Plain.Data', 'Docs.`Contract-A`.Data']);
  const data = (r.spec.types ?? []).find(t => t.name === 'Docs.Plain.Data')!;
  assert.equal(byId.get(data.fields![0].type), 'Docs.Plain.Rec');
});

test('two classes of the same name in two objects - no finding on the name', () => {
  const r = enriched();
  const issues = checkTypes(r.spec.types, null).filter(i => /Typname|doppelt/.test(i.message));
  assert.deepEqual(issues.map(i => i.message), []);
});

test('the export writes them into the companion of the enum - no file of their own', () => {
  const files = scalaFiles(enriched().spec, null);
  assert.ok(!files.some(f => /schema\/(Docs\.)?(Plain|Data|Rec)/.test(f.path) || f.path.includes('Contract-A')), files.map(f => f.path).join(', '));
  const docs = files.find(f => f.path.endsWith('schema/Docs.scala'))!.content;
  // one object per case: the classes go into the one of the case, after its example
  assert.equal(docs.match(/\n  object Plain:\n/g)?.length, 1, docs);
  assert.equal(docs.match(/\n  object `Contract-A`:\n/g)?.length, 1, docs);
  assert.match(docs, /\n  object Plain:\n    lazy val example: Docs\.Plain = [\s\S]*?\n\n    case class Data\(\n        REC: Docs\.Plain\.Rec\n    \)[\s\S]*?\n    case class Rec\([\s\S]*?\n  end Plain\n/);
  assert.match(docs, /\n  object `Contract-A`:[\s\S]*?\n    case class Data\(\n        kind: Int\n    \)[\s\S]*?\n  end `Contract-A`\n/);
  assert.match(docs, /      lazy val example = Rec\(\n        name = "plain"/);
  // the enum names its cases' classes with their path
  assert.match(docs, /case Plain\(DATA: Docs\.Plain\.Data\)|case Plain\(\n\s+DATA: Docs\.Plain\.Data/);
});
