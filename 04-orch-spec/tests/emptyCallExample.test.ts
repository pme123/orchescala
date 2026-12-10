// `Some(DocContents())` in the code relies on the defaults of the class's constructor. The
// import takes those defaults as example values, so the class the export writes has none - the
// export writes `DocContents.example` instead (the `.example` pattern).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { scalaFiles } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-printV1';
const PKG = 'acme.demo.domain.print.v1';

const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const source = `package ${PKG}

object Print extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(
      entry: PrintEntry = PrintEntry(),
      contents: Option[DocContents] = Some(DocContents()),
      all: Seq[DocContents] = Seq(DocContents()),
      byKey: Map[String, DocContents] = Map("1" -> DocContents()),
      marker: Marker = Marker(),
      named: Map[String, DocContents] = Map("DocContents()" -> DocContents()),
      tree: Tree = Tree(),
      folder: Folder = Folder()
  )

  case class Tree(
      children: Seq[Tree] = Seq(Tree()),
      size: Int = 1
  )

  case class Folder(
      files: Seq[File] = Seq(File()),
      name: String = "a"
  )

  case class File(
      parent: Option[Folder] = Some(Folder()),
      bytes: Int = 1
  )

  case class PrintEntry(
      clientKey: Long = 12L,
      contents: Option[DocContents] = Some(DocContents())
  )

  case class DocContents(
      korreAlleDok: Option[Boolean] = Some(true),
      landOther: Option[String] = None
  )

  case class Marker()

  lazy val example = process(In(), NoOutput())
end Print
`;

const exported = () => {
  const domain = scanScala(source, 'Print.scala');
  const r = enrichSpec({ ...importBpmn(bpmn, 'print').spec, project: 'acme-demo' }, domain, null)!;
  return scalaFiles(r.spec, { domainTypes: domain, services: [] } as never).map(f => f.content).join('\n');
};

test('an empty call of a class with fields is its example - in Some, Seq and Map too', () => {
  const all = exported();
  const examples = all.split('\n').filter(l => / = /.test(l) && !l.startsWith('//')).join('\n');
  // the filter has to find the example lines - otherwise the checks below pass for nothing
  assert.match(examples, /contents = /);
  assert.doesNotMatch(examples.replace(/"[^"]*"/g, '""'), /DocContents\(\)/);
  assert.doesNotMatch(examples, /PrintEntry\(\)/);
  assert.match(all, /contents = Some\(DocContents\.example\)/);
  assert.match(all, /entry = PrintEntry\.example/);
  assert.match(all, /all = Seq\(DocContents\.example\)/);
  assert.match(all, /byKey = Map\("1" -> DocContents\.example\)/);
});

test('a class without fields stays an empty call', () => {
  assert.match(exported(), /marker = Marker\(\)/);
});

test('a text in the value stays as it is - only the call is the example', () => {
  assert.match(exported(), /named = Map\("DocContents\(\)" -> DocContents\.example\)/);
});

test('a class that reaches itself keeps its empty call - its example would never end', () => {
  const all = exported();
  // directly
  assert.match(all, /tree = Tree\(\)/);
  assert.match(all, /children = Seq\(Tree\(\)\)/);
  // over another class
  assert.match(all, /folder = Folder\(\)/);
  assert.match(all, /files = Seq\(File\(\)\)/);
  assert.match(all, /parent = Some\(Folder\(\)\)/);
});
