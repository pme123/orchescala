// A shared field of an enum whose `def` has a value (`def firstName: Option[String] = None`) and
// that some cases set (`override val firstName: Option[String]`) stays a field: read by the scan,
// written again by the export - only in the cases that have it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { indexTypes, renderType } from '../src/scala';
import { parseParam } from '../src/scalaTypes';
import type { TypeDef } from '../src/types';

const source = `package acme.demo.domain.openAccount.v1.schema

enum Party:
  def name: String
  @description("the first name of a person")
  def firstName: Option[String] = None
  def label: String = s"party $name"

  case person(
      name: String,
      override val firstName: Option[String]
  )
  case company(name: String)
end Party
`;

test('a parameter with modifiers is a parameter', () => {
  assert.deepEqual(parseParam('override val firstName: Option[String]'), { name: 'firstName', type: 'Option[String]' });
  assert.deepEqual(parseParam('private val key: Long = 1L'), { name: 'key', type: 'Long', default: '1L' });
});

test('the scan: a def with a value is a field where a case sets it - a method otherwise', () => {
  const party = scanScala(source, 'Party.scala').find(t => t.name === 'Party');
  assert.deepEqual(party?.fields?.map(f => [f.name, f.type, f.defValue]), [
    ['name', 'String', undefined],
    ['firstName', 'Option[String]', 'None'],
  ]);
  assert.equal(party?.fields?.[1].description, 'the first name of a person');
  assert.deepEqual(party?.cases?.map(c => c.fields?.map(f => f.name)), [['name', 'firstName'], ['name']]);
});

test('the export: the def keeps its value, only the cases that list the field override it', () => {
  const t: TypeDef = {
    id: 't-party', name: 'Party', kind: 'enum',
    fields: [
      { id: 'f1', name: 'name', type: 'String' },
      { id: 'f2', name: 'firstName', type: 'String', optional: true, defValue: 'None' },
    ],
    values: [
      { name: 'person', order: ['name', 'firstName'] },
      { name: 'company', order: ['name'] },
    ],
  };
  const scala = renderType(t, indexTypes([t], null));
  assert.match(scala, /  def firstName: Option\[String\] = None\n/);
  assert.match(scala, /case person\(\s+name: String,\s+override val firstName: Option\[String\]\s+\)/);
  assert.match(scala, /case company\(\s+name: String\s+\)/);
  // the example of a case sets what the case has
  const companion = (name: string) => scala.slice(scala.indexOf(`  object ${name}:`), scala.indexOf(`  end ${name}`));
  assert.match(companion('person'), /firstName = /);
  assert.doesNotMatch(companion('company'), /firstName/);
});
