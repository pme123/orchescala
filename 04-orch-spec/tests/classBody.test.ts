// A case class of the domain with a body of its own (`):` … `end X`) or an `extends` clause:
// the app does not model either - the export writes both back as they were.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { mergeDomain } from '../src/domainMerge';
import { scalaFiles } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-planV1';
const PKG = 'acme.demo.domain.plan.v1';

const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f1</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const BODY = `  lazy val executionTypeDE: String = executionType match
    case ExecutionType.standingOrderAmount => "Dauerauftrag Betrag"
    case ExecutionType.oneTimeInvestment => "Einmalige Investition"

  def total: Double = amount.getOrElse(0.0) // with a comment`;

const sources = (execution: string): Record<string, string> => ({
  'Plan.scala': `package ${PKG}

import ${PKG}.schema.*

object Plan extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(execution: Execution, plain: Plain, marked: Marked)
  object In:
    lazy val example = In(execution = Execution.example, plain = Plain.example, marked = Marked.example)
  end In

  lazy val example = process(In.example, NoOutput())
end Plan
`,
  'schema/Execution.scala': `package ${PKG}.schema

${execution}

object Execution:
  lazy val example = Execution(executionType = ExecutionType.standingOrderAmount, amount = Some(1.0))
end Execution
`,
  'schema/ExecutionType.scala': `package ${PKG}.schema

enum ExecutionType:
  case standingOrderAmount, oneTimeInvestment
`,
  'schema/Plain.scala': `package ${PKG}.schema

case class Plain(name: String)
object Plain:
  lazy val example = Plain(name = "a")
`,
  'schema/Marked.scala': `package ${PKG}.schema

case class Marked(name: String) extends Marker derives CanEqual
object Marked:
  lazy val example = Marked(name = "a")
`,
});

const withBody = `case class Execution(
                      executionType: ExecutionType,
                      amount: Option[Double]
                    ):
${BODY}
end Execution`;

const imported = (execution = withBody) => {
  const domain = Object.entries(sources(execution)).flatMap(([path, text]) => scanScala(text, path));
  const spec = enrichSpec({ ...importBpmn(bpmn, 'plan').spec, project: 'acme-demo' }, domain, null)!.spec;
  return spec;
};
const type = (s: ReturnType<typeof imported>, name: string) => (s.types ?? []).find(t => t.name === name)!;
const file = (s: ReturnType<typeof imported>, name: string) => scalaFiles(s, null).find(f => f.path.endsWith(`/schema/${name}.scala`))!.content;

test('import: the body of a class after `):` - without its indent, up to the end of the class', () => {
  const spec = imported();
  assert.equal(type(spec, 'Execution').classBody, BODY.split('\n').map(l => l.slice(2)).join('\n'));
  assert.deepEqual(type(spec, 'Execution').fields?.map(f => f.name), ['executionType', 'amount']);
  assert.equal(type(spec, 'Plain').classBody, undefined);
  assert.equal(type(spec, 'Marked').classClause, 'extends Marker derives CanEqual');
});

test('export: the body is written back, with `end X` - the companion follows; a class without one as before', () => {
  const spec = imported();
  const content = file(spec, 'Execution');
  assert.ok(content.includes(`\n):\n${BODY}\nend Execution\n\nobject Execution:`), content);
  assert.match(file(spec, 'Plain'), /case class Plain\(\n    name: String\n\)\n\nobject Plain:/);
  assert.match(file(spec, 'Marked'), /\n\) extends Marker derives CanEqual\n\nobject Marked:/);
});

test('sync: a spec from before gets the body - and loses it when the domain has none any more', () => {
  const spec = imported();
  const before = { ...spec, types: (spec.types ?? []).map(({ classBody: _, ...t }) => t) };
  const merged = mergeDomain(before, spec, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.ok(file(merged, 'Execution').includes('lazy val executionTypeDE'));
  const plain = imported('case class Execution(executionType: ExecutionType, amount: Option[Double])');
  const back = mergeDomain(spec, plain, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.equal(type(back, 'Execution').classBody, undefined);
});

test('the In of the process: no clause and no body from Orch Spec - the helper adds inConfig and WithConfig to the plain class', () => {
  const src = sources(withBody);
  src['Plan.scala'] = src['Plan.scala'].replace(
    '  case class In(execution: Execution, plain: Plain, marked: Marked)',
    `  case class In(
      execution: Execution,
      plain: Plain,
      marked: Marked,
      inConfig: Option[InConfig] = None
  ) extends WithConfig[InConfig]:
    lazy val defaultConfig = InConfig()
  end In

  case class InConfig(dryRun: Boolean = false)`);
  const domain = Object.entries(src).flatMap(([path, text]) => scanScala(text, path));
  const spec = enrichSpec({ ...importBpmn(bpmn, 'plan').spec, project: 'acme-demo' }, domain, null)!.spec;
  const process = scalaFiles(spec, null).find(f => f.path.endsWith('/Plan.scala'))!.content;
  // as the helper expects it: the parameters end with a line of their own, nothing after it
  assert.match(process, /  case class In\(\n      execution: Execution,\n      plain: Plain,\n      marked: Marked\n  \)\n/, process);
  assert.doesNotMatch(process, /WithConfig|defaultConfig/);
});

test('a text over several lines in the body that starts at the left margin: the body goes on after it', () => {
  const body = `  lazy val help: String =
    \"\"\"First line.
at the left margin
\"\"\"

  def total: Double = amount.getOrElse(0.0)`;
  const spec = imported(`case class Execution(
    executionType: ExecutionType,
    amount: Option[Double]
):
${body}
end Execution`);
  assert.ok(type(spec, 'Execution').classBody?.endsWith('def total: Double = amount.getOrElse(0.0)'), type(spec, 'Execution').classBody);
  assert.ok(type(spec, 'Execution').classBody?.includes('\nat the left margin\n'));
});
