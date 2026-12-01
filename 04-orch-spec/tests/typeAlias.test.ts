// A type alias of a simple type (`type InvestmentObjective = Int :| any.In[(1, 3, 5, 9, 10)]`):
// the app works with what it resolves to (Int and the refinement) — the export writes the
// alias again, as the domain has it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { mergeDomain } from '../src/domainMerge';
import { scalaFiles } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-openDepotV1';
const PKG = 'acme.demo.domain.openDepot.v1';

const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f1</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const sources: Record<string, string> = {
  'OpenDepot.scala': `package ${PKG}

import acme.demo.domain.shared.RiskClass

object OpenDepot extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""

  case class In(
      investmentObjective: Option[InvestmentObjective],
      objectives: Seq[InvestmentObjective],
      riskClass: RiskClass,
      label: In.Label,
      stricter: In.Label :| MinLength[3],
      depot: Depot
  )
  object In:
    type Label = String
    lazy val example = In(investmentObjective = Some(3), objectives = Seq(1), riskClass = 2, label = "a", stricter = "abc", depot = Depot.example)
  end In

  lazy val example = process(In.example, NoOutput())
end OpenDepot
`,
  'types.scala': `package ${PKG}

type InvestmentObjective = Int :| any.In[(1, 3, 5, 9, 10)]
`,
  'schema/Depot.scala': `package ${PKG}.schema

import ${PKG}.InvestmentObjective

case class Depot(objective: InvestmentObjective)
object Depot:
  lazy val example = Depot(objective = 5)
`,
  'shared/package.scala': `package acme.demo.domain.shared

type RiskClass = Int :| Positive
`,
};

const imported = (src = sources) => {
  const domain = Object.entries(src).flatMap(([path, text]) => scanScala(text, path));
  const r = enrichSpec({ ...importBpmn(bpmn, 'open-depot').spec, project: 'acme-demo' }, domain, null)!;
  const field = (name: string) => (r.spec.types ?? []).flatMap(t => t.fields ?? []).find(f => f.name === name)!;
  return { domain, spec: r.spec, field };
};

test('import: the field keeps the alias next to what it resolves to', () => {
  const { field } = imported();
  const f = field('investmentObjective');
  assert.deepEqual([f.type, f.constraint, f.optional], ['Int', 'any.In[(1, 3, 5, 9, 10)]', true]);
  assert.equal(f.typeAlias?.name, 'InvestmentObjective');
  assert.equal(f.typeAlias?.importPath, `${PKG}.InvestmentObjective`);
  // as written in the domain — `In.Label` in its own object
  assert.equal(field('label').typeAlias?.name, 'In.Label');
  // a refinement of its own on top is not the alias any more
  assert.deepEqual([field('stricter').type, field('stricter').constraint, field('stricter').typeAlias], ['String', 'MinLength[3]', undefined]);
});

test('export: the alias is written, with Option and Seq around it - not what it resolves to', () => {
  const { spec } = imported();
  const file = scalaFiles(spec, null).find(f => f.path.endsWith('/OpenDepot.scala'))!;
  assert.match(file.content, /investmentObjective: Option\[InvestmentObjective\],/, file.content);
  assert.match(file.content, /objectives: Seq\[InvestmentObjective\],/);
  assert.match(file.content, /label: In\.Label,/);
  assert.match(file.content, /stricter: String :\| MinLength\[3\],/);
  assert.doesNotMatch(file.content, /any\.In/);
  // the example is the literal - Iron checks it against the alias when compiling
  assert.match(file.content, /investmentObjective = Some\(3\)/);
});

test('export: the import of an alias from another package; none inside the package of the process', () => {
  const { spec } = imported();
  const files = scalaFiles(spec, null);
  const process = files.find(f => f.path.endsWith('/OpenDepot.scala'))!;
  assert.match(process.content, /riskClass: RiskClass,/);
  assert.match(process.content, /import acme\.demo\.domain\.shared\.RiskClass/);
  assert.doesNotMatch(process.content, new RegExp(`import ${PKG.replace(/\./g, '\\.')}\\.InvestmentObjective`));
  // a class under schema/ does not see the package above it
  const depot = files.find(f => f.path.endsWith('/schema/Depot.scala'))!;
  assert.match(depot.content, /objective: InvestmentObjective/);
  assert.match(depot.content, new RegExp(`import ${PKG.replace(/\./g, '\\.')}\\.InvestmentObjective`));
});

test('export: type or refinement changed since the import - the field is written as it is now', () => {
  const { spec } = imported();
  const change = (patch: object) => ({
    ...spec,
    types: (spec.types ?? []).map(t => ({ ...t, fields: t.fields?.map(f => (f.name === 'investmentObjective' ? { ...f, ...patch } : f)) })),
  });
  const content = (s: typeof spec) => scalaFiles(s, null).find(f => f.path.endsWith('/OpenDepot.scala'))!.content;
  assert.match(content(change({ constraint: 'Positive' })), /investmentObjective: Option\[Int :\| Positive\],/);
  assert.match(content(change({ type: 'Long' })), /investmentObjective: Option\[Long :\| any\.In\[\(1, 3, 5, 9, 10\)\]\],/);
});

test('sync: a spec from before gets the alias from the domain - reported as changed', () => {
  const { spec } = imported();
  const strip = (s: typeof spec) => ({
    ...s,
    types: (s.types ?? []).map(t => ({ ...t, fields: t.fields?.map(({ typeAlias: _, ...f }) => f) })),
  });
  const { spec: merged, report } = mergeDomain(strip(spec), spec, { status: DEFAULT_MERGE_STATUS });
  const f = (merged.types ?? []).flatMap(t => t.fields ?? []).find(x => x.name === 'investmentObjective')!;
  assert.equal(f.typeAlias?.name, 'InvestmentObjective');
  assert.ok(report.changed.length > 0);
  const file = scalaFiles(merged, null).find(x => x.path.endsWith('/OpenDepot.scala'))!;
  assert.match(file.content, /investmentObjective: Option\[InvestmentObjective\],/);
});

test('import: an alias of the same name in two packages - the one the file imports', () => {
  const other = `package acme.demo.domain.depotOpen.v1.schema

type Objective = Int :| any.In[(1, 2)]
`;
  const mine = `package ${PKG}.schema

type Objective = Int :| any.In[(7, 8, 9)]
`;
  const process = sources['OpenDepot.scala']
    .replace('import acme.demo.domain.shared.RiskClass', `import acme.demo.domain.shared.RiskClass\nimport ${PKG}.schema.*`)
    .replace('      riskClass: RiskClass,', '      riskClass: RiskClass,\n      objective: Objective,')
    .replace('riskClass = 2,', 'riskClass = 2, objective = 7,');
  // the other one first in the scan - the import decides, not the order
  const { field, spec } = imported({ 'depotOpen/Objective.scala': other, ...sources, 'OpenDepot.scala': process, 'schema/Objective.scala': mine });
  assert.equal(field('objective').constraint, 'any.In[(7, 8, 9)]');
  assert.equal(field('objective').typeAlias?.importPath, `${PKG}.schema.Objective`);
  const file = scalaFiles(spec, null).find(f => f.path.endsWith('/OpenDepot.scala'))!;
  assert.match(file.content, /objective: Objective,/);
  assert.doesNotMatch(file.content, /depotOpen/);
});
