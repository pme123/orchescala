// `lazy val exampleMinimal = example.copy(occupationalPension = false, …)`: a value of its own
// in the minimal example is kept - the export derives only the `None` and the empty lists.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { mergeDomain } from '../src/domainMerge';
import { scalaFiles } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-depotV1';
const PKG = 'acme.demo.domain.depot.v1';

const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f1</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const sources = (minimal: string): Record<string, string> => ({
  'Depot.scala': `package ${PKG}

import ${PKG}.schema.*

object Depot extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(
      occupationalPension: Boolean,
      investmentObjective: Option[Int],
      tags: Seq[String],
      settings: Settings
  )
  object In:
    lazy val example = In(
      occupationalPension = true,
      investmentObjective = Some(3),
      tags = Seq("a"),
      settings = Settings.example
    )
${minimal}
  end In

  lazy val example = process(In.example, NoOutput())
end Depot
`,
  'schema/Settings.scala': `package ${PKG}.schema

case class Settings(strict: Boolean, note: Option[String])
object Settings:
  lazy val example = Settings(strict = true, note = Some("a"))
  lazy val exampleMinimal = example.copy(strict = false, note = None)
end Settings
`,
});

const OWN = `    lazy val exampleMinimal = example.copy(
      occupationalPension = false,
      investmentObjective = None,
      tags = Seq.empty
    )`;

const imported = (minimal = OWN) => {
  const domain = Object.entries(sources(minimal)).flatMap(([path, text]) => scanScala(text, path));
  return enrichSpec({ ...importBpmn(bpmn, 'depot').spec, project: 'acme-demo' }, domain, null)!.spec;
};
const content = (s: ReturnType<typeof imported>, end: string) => scalaFiles(s, null).find(f => f.path.endsWith(end))!.content;

test('import: only the values of its own - not the None and the empty list the export derives', () => {
  const spec = imported();
  assert.deepEqual((spec.types ?? []).find(t => t.root)!.minimalValues, { occupationalPension: 'false' });
  assert.deepEqual((spec.types ?? []).find(t => t.name === 'Settings')!.minimalValues, { strict: 'false' });
});

test('export: the value of its own is in exampleMinimal again, next to the derived ones', () => {
  const spec = imported();
  assert.ok(content(spec, '/Depot.scala').includes(`${OWN}\n`), content(spec, '/Depot.scala'));
  assert.match(content(spec, '/schema/Settings.scala'), /lazy val exampleMinimal = example\.copy\(\n    strict = false,\n    note = None\n  \)/);
});

test('sync: a spec from before gets the value; it goes when the domain no longer sets it', () => {
  const spec = imported();
  const before = { ...spec, types: (spec.types ?? []).map(({ minimalValues: _, ...t }) => t) };
  const merged = mergeDomain(before, spec, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.ok(content(merged, '/Depot.scala').includes('occupationalPension = false'));
  const plain = imported('    lazy val exampleMinimal = example.copy(investmentObjective = None, tags = Seq.empty)');
  const back = mergeDomain(spec, plain, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.equal((back.types ?? []).find(t => t.root)!.minimalValues, undefined);
  assert.doesNotMatch(content(back, '/Depot.scala'), /occupationalPension = false/);
});
