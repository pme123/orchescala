// What the code sets in `lazy val exampleMinimal = example.copy(…)` stays: the export writes that
// value for the field, not the one it derives (`Seq.empty`, `None`) - of a class and of an enum case.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { indexTypes, renderType } from '../src/scala';
import type { TypeDef } from '../src/types';

const source = `package acme.demo.domain.openAccount.v1.schema

case class Letter(names: Seq[String], note: Option[String], count: Int)
object Letter:
  lazy val example = Letter(names = Seq("Muster", "Meier"), note = Some("x"), count = 2)
  lazy val exampleMinimal = example.copy(
    names = Seq(defaultLastName),
    note = None
  )

enum Party:
  case person(name: String, titles: Seq[String])
  case company(name: String)
end Party

object Party:
  object person:
    lazy val example = person(name = "Muster", titles = Seq("Dr.", "Prof."))
    lazy val exampleMinimal = example.copy(titles = Seq("Dr."))
  end person
end Party
`;
const types = scanScala(source, 'Letter.scala');

test('the scan reads what exampleMinimal sets - of a class and of an enum case', () => {
  assert.deepEqual(types.find(t => t.name === 'Letter')?.minimals, { names: 'Seq(defaultLastName)', note: 'None' });
  assert.deepEqual(types.find(t => t.name === 'Party')?.cases?.map(c => c.minimals), [{ titles: 'Seq("Dr.")' }, undefined]);
});

test('the export writes the value of the code - what the code does not set is derived as before', () => {
  const letter: TypeDef = { id: 't-letter', name: 'Letter', kind: 'case', minimals: { names: 'Seq(defaultLastName)' }, fields: [
    { id: 'f1', name: 'names', type: 'String', collection: true },
    { id: 'f2', name: 'note', type: 'String', optional: true },
    { id: 'f3', name: 'tags', type: 'String', collection: true },
  ] };
  const scala = renderType(letter, indexTypes([letter], null));
  assert.match(scala, /exampleMinimal = example\.copy\(\n {4}names = Seq\(defaultLastName\),\n {4}note = None,\n {4}tags = Seq\.empty\n {2}\)/);
  const party: TypeDef = { id: 't-party', name: 'Party', kind: 'enum', values: [
    { name: 'person', minimals: { titles: 'Seq("Dr.")' }, fields: [{ id: 'p1', name: 'name', type: 'String' }, { id: 'p2', name: 'titles', type: 'String', collection: true }] },
    { name: 'company', fields: [{ id: 'c1', name: 'name', type: 'String' }] },
  ] };
  assert.match(renderType(party, indexTypes([party], null)), /exampleMinimal = example\.copy\(\n {6}titles = Seq\("Dr\."\)\n {4}\)\n {2}end person/);
});

test('what the minimal example of the code leaves as the example has it gets no line - a field added since is derived', () => {
  assert.deepEqual(types.find(t => t.name === 'Letter')?.minimalKeeps, ['count']);
  const letter: TypeDef = { id: 't-letter', name: 'Letter', kind: 'case', minimals: { names: 'Seq(defaultLastName)' }, minimalKeeps: ['note'], fields: [
    { id: 'f1', name: 'names', type: 'String', collection: true },
    { id: 'f2', name: 'note', type: 'String', optional: true },
    { id: 'f3', name: 'tags', type: 'String', collection: true },
  ] };
  const scala = renderType(letter, indexTypes([letter], null));
  assert.match(scala, /exampleMinimal = example\.copy\(\n {4}names = Seq\(defaultLastName\),\n {4}tags = Seq\.empty\n {2}\)/);
});
