// Classes in the companion of an own class (`object Docs:` ⏎ `object \`Contract-A\`:` ⏎
// `case class Data(`) are classes of the data model - named with their Scala path, so two
// `Data` stay two - and the export writes them into that companion again, not to `schema/`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { checkTypes, indexTypes, renderType, scalaFiles } from '../src/scala';
import { listedType, nestTree, nesting, pathKeys, withOpen } from '../src/typeTree';
import type { TypeDef } from '../src/types';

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
  assert.match(docs, /\n  object Plain:\n    lazy val example: Docs\.Plain = [\s\S]*?\n\n    case class Data\(\n        REC: Rec\n    \)[\s\S]*?\n    case class Rec\([\s\S]*?\n  end Plain\n/);
  assert.match(docs, /\n  object `Contract-A`:[\s\S]*?\n    case class Data\(\n        kind: Int\n    \)[\s\S]*?\n  end `Contract-A`\n/);
  assert.match(docs, /      lazy val example = Rec\(\n        name = "plain"/);
  // the enum names its cases' classes with their path
  assert.match(docs, /case Plain\(DATA: Docs\.Plain\.Data\)|case Plain\(\n\s+DATA: Docs\.Plain\.Data/);
});

test('the list: the nested classes stand under their class - as a tree by their objects', () => {
  const types = enriched().spec.types ?? [];
  const n = nesting(types);
  const docs = types.find(t => t.name === 'Docs')!;
  assert.ok(listedType(docs, n));
  for (const t of types.filter(t => t.name.startsWith('Docs.'))) assert.equal(listedType(t, n), false, t.name);
  const tree = nestTree(docs, n);
  assert.equal(tree.count, 3);
  assert.deepEqual(tree.objects.map(o => [o.name, o.types.map(t => t.name)]), [
    ['`Contract-A`', ['Docs.`Contract-A`.Data']],
    ['Plain', ['Docs.Plain.Data', 'Docs.Plain.Rec']],
  ]);
  // a selected nested class opens its way there - and only what is new makes a new set
  const rec = types.find(t => t.name === 'Docs.Plain.Rec')!;
  assert.deepEqual(pathKeys(rec.id, n), [docs.id, `${docs.id}/Plain`]);
  assert.deepEqual(pathKeys(docs.id, n), []);
  const open = new Set([docs.id, `${docs.id}/Plain`]);
  assert.equal(withOpen(open, pathKeys(rec.id, n)), open);
  assert.notEqual(withOpen(new Set(), pathKeys(rec.id, n)), open);
});

test('a class in the companion of one from another domain: reported - it would not be exported', () => {
  const docs: TypeDef = { id: 't-docs', name: 'Docs', kind: 'case', fields: [{ id: 'f', name: 'data', type: 't-data' }] };
  const data: TypeDef = { id: 't-data', name: 'Docs.Plain.Data', kind: 'case', fields: [{ id: 'g', name: 'kind', type: 'Int' }] };
  const model = { version: 1, services: [], domainTypes: [
    { id: 'acme.other.domain.x.v1.schema.Docs', name: 'Docs', pkg: 'acme.other.domain.x.v1.schema', kind: 'case', importPath: 'acme.other.domain.x.v1.schema.Docs', fields: [] },
  ] } as never;
  const issues = checkTypes([docs, data], model, 'acme.docs.domain.printDocs.v1');
  assert.ok(issues.some(i => i.typeId === 't-data' && /anderen Domain/.test(i.message)), issues.map(i => i.message).join(' / '));
  // its own name counts for the name check - no «kein gültiger Scala-Typname»
  assert.ok(!issues.some(i => i.typeId === 't-data' && /Typname/.test(i.message)));
});

test('a nested class whose first part is no class of the data model is reported by its name', () => {
  const lone: TypeDef = { id: 't-lone', name: 'Nowhere.Data', kind: 'case', fields: [{ id: 'g', name: 'kind', type: 'Int' }] };
  assert.ok(checkTypes([lone], null).some(i => i.typeId === 't-lone' && /kein gültiger Scala-Typname/.test(i.message)));
});

test('round trip: the exported companion scans back to the same nested classes in the same places', () => {
  const r = enriched();
  const docs = scalaFiles(r.spec, null).find(f => f.path.endsWith('schema/Docs.scala'))!.content;
  const back = scanScala(docs, 'schema/Docs.scala');
  const of = (types: Array<{ name: string; kind: string }>) => types.filter(t => t.name.startsWith('Docs')).map(t => `${t.name}:${t.kind}`).sort();
  assert.deepEqual(of(back), of(scanScala(docsSource, 'schema/Docs.scala')));
  // and each with its fields - the paths of the neighbours included
  const fields = (types: ReturnType<typeof scanScala>, n: string) => types.find(t => t.name === n)?.fields?.map(f => `${f.name}: ${f.type}`);
  // (a name that is there once stays as the code has it - the import finds it by its name)
  assert.deepEqual(fields(back, 'Docs.Plain.Data'), fields(scanScala(docsSource, 'schema/Docs.scala'), 'Docs.Plain.Data'));
  assert.deepEqual(fields(back, 'Docs.`Contract-A`.Data'), ['kind: Int']);
});

// the companion writers get the nested classes - no search in the generated text
const data = (id: string, name: string): TypeDef => ({ id, name, kind: 'case', fields: [{ id: `${id}-f`, name: 'kind', type: 'Int' }] });
const render = (host: TypeDef, ...kids: TypeDef[]) => renderType(host, indexTypes([host, ...kids]));
const objectBody = (code: string, o: string) => {
  const m = new RegExp(`\\n  object ${o.replace(/[`-]/g, c => `\\${c}`)}:\\n([\\s\\S]*?)\\n  end ${o.replace(/[`-]/g, c => `\\${c}`)}\\n`).exec(code);
  return m?.[1] ?? null;
};

test('two ADT cases, a nested object of one of them: only in the object of that case', () => {
  const adt: TypeDef = { id: 'h', name: 'Docs', kind: 'enum', values: [
    { name: 'Plain', fields: [{ id: 'p', name: 'data', type: 'n1' }] },
    { name: 'Contract-A', fields: [{ id: 'c', name: 'kind', type: 'Int' }] },
  ] };
  const code = render(adt, data('n1', 'Docs.Plain.Data'));
  assert.match(objectBody(code, 'Plain') ?? '', /case class Data\(/);
  assert.doesNotMatch(objectBody(code, '`Contract-A`') ?? '', /case class Data/);
  assert.equal(code.match(/case class Data\(/g)?.length, 1);
});

test('a nested object without a case object: an object of its own at the end of the companion', () => {
  const adt: TypeDef = { id: 'h', name: 'Docs', kind: 'enum', values: [
    { name: 'Plain', fields: [{ id: 'p', name: 'kind', type: 'Int' }] },
    // a case without parameters has no object - and `Extra` is no case at all
    { name: 'Empty' },
  ] };
  const code = render(adt, data('n1', 'Docs.Empty.Data'), data('n2', 'Docs.Extra.Rec'));
  assert.match(code, /\n  object Empty:\n    case class Data\([\s\S]*?\n  end Empty\n/);
  assert.match(code, /\n  object Extra:\n    case class Rec\([\s\S]*?\n  end Extra\nend Docs$/);
  assert.equal(code.match(/\n  object Empty:/g)?.length, 1);
});

test('a class and a simple enum hold nested classes too - before their end', () => {
  const cls: TypeDef = { id: 'h', name: 'Holder', kind: 'case', fields: [{ id: 'x', name: 'rec', type: 'n1' }] };
  assert.match(render(cls, data('n1', 'Holder.Rec')), /\n  case class Rec\([\s\S]*?\n  end Rec\nend Holder$/);
  const en: TypeDef = { id: 'h', name: 'Kind', kind: 'enum', values: [{ name: 'a' }, { name: 'b' }] };
  assert.match(render(en, data('n1', 'Kind.Extra.Rec')), /\n  object Extra:\n    case class Rec\([\s\S]*?\n  end Extra\nend Kind$/);
});

test('In, Out, InitIn and InConfig hold no nested classes - export and list agree', () => {
  for (const flag of ['root', 'processOut', 'initIn', 'inConfig'] as const) {
    const special: TypeDef = { id: 'h', name: 'Foo', kind: 'case', [flag]: true, fields: [{ id: 'x', name: 'bar', type: 'n1' }] };
    const bar = data('n1', 'Foo.Bar');
    const types = [special, bar];
    const n = nesting(types);
    assert.equal(n.placed.has('n1'), false, flag);
    assert.equal(listedType(bar, n), true, flag);
    assert.equal(indexTypes(types).nested.size, 0, flag);
    // so its name with a path is reported, not silently dropped
    assert.ok(checkTypes(types, null).some(i => i.typeId === 'n1' && /kein gültiger Scala-Typname/.test(i.message)), flag);
  }
});

test('a host in the process object: its nested classes come along in the process file', () => {
  const host: TypeDef = { id: 'h', name: 'Status', kind: 'case', inProcessObject: true, fields: [{ id: 'x', name: 'rec', type: 'n1' }] };
  const spec = { ...enriched().spec, types: [...(enriched().spec.types ?? []), host, data('n1', 'Status.Rec')] };
  const files = scalaFiles(spec, null);
  assert.ok(!files.some(f => f.path.includes('Status')), files.map(f => f.path).join(', '));
  const proc = files.find(f => f.path.endsWith('PrintDocs.scala'))!.content;
  assert.match(proc, /  case class Status\([\s\S]*?\n    case class Rec\([\s\S]*?\n  end Status/);
});

test('two classes of the host name: reported as a doubled name - the nested one is not silently attached', () => {
  const a: TypeDef = { id: 'a', name: 'Docs', kind: 'case', fields: [] };
  const b: TypeDef = { id: 'b', name: 'Docs', kind: 'case', fields: [] };
  const issues = checkTypes([a, b, data('n1', 'Docs.X.Rec')], null);
  assert.ok(issues.some(i => /«Docs» ist 2× vergeben/.test(i.message)), issues.map(i => i.message).join(' / '));
});

test('a cycle host <-> nested class: each converted once, the fields point to each other', () => {
  const src = `package ${PKG}.schema

case class Tree(node: Tree.Inner.Node)
object Tree:
  object Inner:
    case class Node(parent: Option[Tree])
  end Inner
end Tree
`;
  const proc = processSource.replace('case class In(docs: Docs)', 'case class In(tree: Tree)').replace('In(Docs.example)', 'In(Tree.example)');
  const domain = [...scanScala(proc, 'PrintDocs.scala'), ...scanScala(src, 'schema/Tree.scala')];
  const r = enrichSpec({ ...importBpmn(bpmn, 'print-docs').spec, project: 'acme-docs' }, domain, null)!;
  const types = r.spec.types ?? [];
  const tree = types.filter(t => t.name === 'Tree'), node = types.filter(t => t.name === 'Tree.Inner.Node');
  assert.equal(tree.length, 1);
  assert.equal(node.length, 1);
  assert.equal(tree[0].fields![0].type, node[0].id);
  assert.equal(node[0].fields![0].type, tree[0].id);
});

const nestedTypes = (): TypeDef[] => [
  { id: 'docs', name: 'Docs', kind: 'enum', values: [
    { name: 'Plain', fields: [{ id: 'd1', name: 'data', type: 'plainData' }] },
    { name: '`Contract-A`', fields: [{ id: 'd2', name: 'data', type: 'contractData' }] },
  ] },
  { id: 'plainData', name: 'Docs.Plain.Data', kind: 'case', fields: [
    { id: 'p1', name: 'rec', type: 'rec' }, { id: 'p2', name: 'address', type: 'address', optional: true },
    { id: 'p3', name: 'other', type: 'contractData' }, { id: 'p4', name: 'shared', type: 'sharedRec' },
  ] },
  { id: 'rec', name: 'Docs.Plain.Rec', kind: 'case', fields: [{ id: 'r1', name: 'address', type: 'address' }] },
  { id: 'contractData', name: 'Docs.`Contract-A`.Data', kind: 'case', fields: [
    { id: 'c1', name: 'address', type: 'address', example: 'Docs.Address()' }, { id: 'c2', name: 'shared', type: 'sharedRec' }] },
  // `Rec` of the companion itself - in `object Plain` another one stands nearer
  { id: 'sharedRec', name: 'Docs.Rec', kind: 'case', fields: [{ id: 's1', name: 'nr', type: 'Int' }] },
  { id: 'address', name: 'Docs.Address', kind: 'case', fields: [{ id: 'a1', name: 'street', type: 'String' }] },
] as TypeDef[];

test('in the companion a class has its short name - unless a nearer object has one of the same name', () => {
  const types = nestedTypes();
  const code = renderType(types[0], indexTypes(types, null));
  // the enum itself is outside its companion: with the path
  assert.match(code, /case Plain\(\n\s+data: Docs\.Plain\.Data\n/);
  const [plain, contract] = ['Plain', '`Contract-A`'].map(o => code.slice(code.indexOf(`\n  object ${o}:`), code.indexOf(`\n  end ${o}`)));
  // the example of the case, its minimal one
  assert.match(plain, /= Docs\.Plain\(\n\s+data = Data\.example\n/);
  assert.match(plain, /data = Data\.exampleMinimal/);
  // of the same object, of the companion, of another object, and hidden by the nearer `Rec`
  assert.match(plain, /rec: Rec,\n\s+address: Option\[Address\],\n\s+other: Docs\.`Contract-A`\.Data,\n\s+shared: Docs\.Rec\n/);
  assert.match(plain, /rec = Rec\.example,\n\s+address = Some\(Address\.example\),\n\s+other = Docs\.`Contract-A`\.Data\.example,\n\s+shared = Docs\.Rec\.example\n/);
  // no `Rec` in this object: the one of the companion; a call with the whole path is the example too
  assert.match(contract, /address: Address,\n\s+shared: Rec\n/);
  assert.match(contract, /address = Address\.example,\n\s+shared = Rec\.example\n/);
  // the data model keeps the path
  assert.equal(types.find(t => t.id === 'address')!.name, 'Docs.Address');
});

test('the companion of a class: short names in it, the path in its parameters', () => {
  const types = [
    { id: 'h', name: 'Order', kind: 'case', fields: [{ id: 'f', name: 'item', type: 'i' }] },
    { id: 'i', name: 'Order.Item', kind: 'case', fields: [{ id: 'g', name: 'nr', type: 'Int' }] },
  ] as TypeDef[];
  const code = renderType(types[0], indexTypes(types, null));
  assert.match(code, /case class Order\(\n\s+item: Order\.Item\n\)/);
  assert.match(code, /lazy val example = Order\(\n\s+item = Item\.example\n/);
  assert.match(code, /item = Item\.exampleMinimal/);
});

test('round trip of the short names: each field points to the same class again', () => {
  const types = nestedTypes();
  const code = `package ${PKG}.schema\n\n${renderType(types[0], indexTypes(types, null))}\n`;
  const domain = [...scanScala(processSource, 'PrintDocs.scala'), ...scanScala(code, 'schema/Docs.scala')];
  const back = enrichSpec({ ...importBpmn(bpmn, 'print-docs').spec, project: 'acme-docs' }, domain, null)!.spec.types ?? [];
  const targets = (all: TypeDef[]) => Object.fromEntries(all.filter(t => t.name.startsWith('Docs.')).map(t =>
    [t.name, (t.fields ?? []).map(f => `${f.name}: ${all.find(x => x.id === f.type)?.name ?? f.type}`)] as const).sort());
  assert.deepEqual(targets(back), targets(types));
  assert.equal(renderType(back.find(t => t.name === 'Docs')!, indexTypes(back, null)).match(/\bDocs\.Rec\b/g)?.length, code.match(/\bDocs\.Rec\b/g)?.length);
});
