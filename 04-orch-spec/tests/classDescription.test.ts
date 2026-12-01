// The description of a class as `@description("…")` before it (not a Scaladoc): the import
// keeps it, and the export writes it that way again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { mergeDomain } from '../src/domainMerge';
import { scalaFiles } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-printV1';
const PKG = 'acme.demo.domain.print.v1';

const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f1</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const sources = (contents = '@description("All CustomDocContents for all the documents in that PrintlistEntry.")'): Record<string, string> => ({
  'Print.scala': `package ${PKG}

import ${PKG}.schema.*

object Print extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(contents: AllCustomDocContents, long: Long2, doc: Documented, kind: Kind)
  object In:
    lazy val example = In(contents = AllCustomDocContents.example, long = Long2.example, doc = Documented.example, kind = Kind.a)
  end In

  lazy val example = process(In.example, NoOutput())
end Print
`,
  'schema/AllCustomDocContents.scala': `package ${PKG}.schema

${contents}
case class AllCustomDocContents(
    @description("The name.")
    name: String
)
object AllCustomDocContents:
  lazy val example = AllCustomDocContents(name = "a")
`,
  'schema/Long2.scala': `package ${PKG}.schema

@description(
  """First line (with a bracket).
    |Second line.""".stripMargin
)
case class Long2(name: String)
object Long2:
  lazy val example = Long2(name = "a")
`,
  'schema/Documented.scala': `package ${PKG}.schema

/** A Scaladoc stays a Scaladoc. */
case class Documented(name: String)
object Documented:
  lazy val example = Documented(name = "a")
`,
  'schema/Kind.scala': `package ${PKG}.schema

@description("The kind of it.")
enum Kind:
  case a, b
`,
});

const imported = (src = sources()) => {
  const domain = Object.entries(src).flatMap(([path, text]) => scanScala(text, path));
  const spec = enrichSpec({ ...importBpmn(bpmn, 'print').spec, project: 'acme-demo' }, domain, null)!.spec;
  const type = (s: typeof spec, name: string) => (s.types ?? []).find(t => t.name === name)!;
  const file = (s: typeof spec, name: string) => scalaFiles(s, null).find(f => f.path.endsWith(`/schema/${name}.scala`))!.content;
  return { spec, type, file };
};

test('import: @description before a class or an enum is its description - over several lines too', () => {
  const { spec, type } = imported();
  assert.deepEqual([type(spec, 'AllCustomDocContents').description, type(spec, 'AllCustomDocContents').descriptionAnnotation],
    ['All CustomDocContents for all the documents in that PrintlistEntry.', true]);
  assert.equal(type(spec, 'Long2').description, 'First line (with a bracket).\nSecond line.');
  assert.deepEqual([type(spec, 'Kind').description, type(spec, 'Kind').descriptionAnnotation], ['The kind of it.', true]);
  assert.deepEqual([type(spec, 'Documented').description, type(spec, 'Documented').descriptionAnnotation], ['A Scaladoc stays a Scaladoc.', undefined]);
  // the description of the first field is still the field's
  assert.equal(type(spec, 'AllCustomDocContents').fields?.[0].description, 'The name.');
});

test('export: written as @description again - a Scaladoc as a Scaladoc', () => {
  const { spec, file } = imported();
  assert.match(file(spec, 'AllCustomDocContents'),
    /\n@description\("All CustomDocContents for all the documents in that PrintlistEntry\."\)\ncase class AllCustomDocContents\(/);
  assert.match(file(spec, 'Long2'), /@description\(\n  """First line \(with a bracket\)\.\n  \|Second line\.\n  \|"""\.stripMargin\n\)\ncase class Long2\(/);
  assert.match(file(spec, 'Kind'), /@description\("The kind of it\."\)\nenum Kind:/);
  assert.match(file(spec, 'Documented'), /\/\*\* A Scaladoc stays a Scaladoc\. \*\/\ncase class Documented\(/);
});

test('sync: a spec from before gets the form from the domain - and loses it when the domain has a Scaladoc', () => {
  const { spec, type, file } = imported();
  const before = { ...spec, types: (spec.types ?? []).map(({ descriptionAnnotation: _, ...t }) => t) };
  const merged = mergeDomain(before, spec, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.equal(type(merged, 'AllCustomDocContents').descriptionAnnotation, true);
  assert.match(file(merged, 'AllCustomDocContents'), /@description\("All CustomDocContents/);
  const fresh = imported(sources('/** Now a Scaladoc. */')).spec;
  const back = mergeDomain(spec, fresh, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.equal(type(back, 'AllCustomDocContents').descriptionAnnotation, undefined);
  // the text of the specification stays
  assert.match(file(back, 'AllCustomDocContents'), /\/\*\* All CustomDocContents for all the documents in that PrintlistEntry\. \*\/\ncase class/);
});
