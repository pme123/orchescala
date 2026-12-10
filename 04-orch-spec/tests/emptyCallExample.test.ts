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
      inner: PrintEntry = PrintEntry(contents = Some(DocContents())),
      contents: Option[DocContents] = Some(DocContents()),
      all: Seq[DocContents] = Seq(DocContents()),
      byKey: Map[String, DocContents] = Map("1" -> DocContents()),
      marker: Marker = Marker(),
      named: Map[String, DocContents] = Map("DocContents()" -> DocContents()),
      quoted: Map[String, DocContents] = Map("""say "DocContents()" """ -> DocContents()),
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

/** `lazy val example` of a class as the export writes it */
const exampleOf = (all: string, name: string): string => {
  const block = new RegExp(`object ${name}:[\\s\\S]*?lazy val example = ${name}\\(([\\s\\S]*?)\\n    \\)`).exec(all)?.[1] ?? '';
  assert.ok(block.trim(), `no example of ${name}`);
  return block;
};

test('an empty call of a class with fields is its example - in Some, Seq and Map too', () => {
  const all = exported();
  const ofIn = exampleOf(all, 'In');
  assert.match(ofIn, /entry = PrintEntry\.example/);
  assert.match(ofIn, /contents = Some\(DocContents\.example\)/);
  assert.match(ofIn, /all = Seq\(DocContents\.example\)/);
  assert.match(ofIn, /byKey = Map\("1" -> DocContents\.example\)/);
  // (`inner` names another class in its value - see below)
  const own = ofIn.split('\n').filter(l => !/^\s*inner = /.test(l)).join('\n');
  assert.doesNotMatch(own.replace(/"""[\s\S]*?"""|"[^"]*"/g, '""'), /(DocContents|PrintEntry)\(\)/);
  assert.match(exampleOf(all, 'PrintEntry'), /contents = Some\(DocContents\.example\)/);
});

test('a class without fields stays an empty call', () => {
  assert.match(exported(), /marker = Marker\(\)/);
});

test('another class in the value stays as the code wrote it - only the class of the field is rewritten', () => {
  assert.match(exampleOf(exported(), 'In'), /inner = PrintEntry\(contents = Some\(DocContents\(\)\)\)/);
});

test('a text in the value stays as it is - only the call is the example', () => {
  const all = exported();
  assert.match(all, /named = Map\("DocContents\(\)" -> DocContents\.example\)/);
  // a text in triple quotes too, with a quote inside
  assert.match(all, /quoted = Map\("""say "DocContents\(\)" """ -> DocContents\.example\)/);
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

// The cases of an enum: their examples write the shared field like the class does
const enumSource = `package ${PKG}

object Print extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(party: Party)

  enum Party:
    def contents: DocContents
    case Person(contents: DocContents = DocContents(), name: String = "x")
    case Company(contents: DocContents = DocContents(), id: Long = 1L)

  case class DocContents(
      korreAlleDok: Option[Boolean] = Some(true)
  )

  lazy val example = process(In(Party.Person()), NoOutput())
end Print
`;

test('the example of an enum case: an empty call of a class with fields is its example', () => {
  const domain = scanScala(enumSource, 'Print.scala');
  const r = enrichSpec({ ...importBpmn(bpmn, 'print').spec, project: 'acme-demo' }, domain, null)!;
  const all = scalaFiles(r.spec, { domainTypes: domain, services: [] } as never).map(f => f.content).join('\n');
  for (const c of ['Person', 'Company']) {
    const block = new RegExp(`object ${c}:\\s*lazy val example: Party\\.${c} = Party\\.${c}\\(([\\s\\S]*?)\\n\\s*\\)`).exec(all)?.[1] ?? '';
    assert.ok(block.trim(), `no example of ${c}`);
    assert.match(block, /contents = DocContents\.example/);
    assert.doesNotMatch(block, /DocContents\(\)/);
  }
});
