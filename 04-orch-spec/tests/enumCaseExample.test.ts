// The example of an enum case named in lower case (`object privateIndividual:` ⏎ `lazy val example =
// privateIndividual(`) is read like that of any case - and a value of an `Option` field that does
// not show its wrapper (`Other.example.selfEmployed`) is exported as written, not in `Some(…)`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { exampleValue, indexTypes } from '../src/scala';
import { exampleOf, isWholeExampleOf } from '../src/scalaTypes';
import type { Field, TypeDef } from '../src/types';

const source = `package acme.demo.domain.openAccount.v1.schema

enum Party:
  def name: String

  case privateIndividual(
      name: String,
      selfEmployed: Option[Boolean],
      phone: Option[String],
      tags: Seq[String]
  )
  case company(name: String)
end Party

object Party:
  object privateIndividual:
    lazy val example = privateIndividual(
      name = personExample.name,
      selfEmployed = InParty.example.selfEmployed,
      phone = Some(defaultPhone),
      tags = InParty.example.tags
    )
  end privateIndividual

  object company:
    lazy val example = company(name = "Acme AG")
  end company

  private lazy val personExample = fromInPerson(InPerson.example)
end Party
`;

const caseFields = (name: string) =>
  scanScala(source, 'Party.scala').find(t => t.name === 'Party')?.cases?.find(c => c.name === name)?.fields ?? [];

test('the example of a case named in lower case is read from its companion', () => {
  assert.deepEqual(caseFields('privateIndividual').map(f => [f.name, f.example]), [
    ['name', 'personExample.name'],
    ['selfEmployed', 'InParty.example.selfEmployed'],
    ['phone', 'Some(defaultPhone)'],
    ['tags', 'InParty.example.tags'],
  ]);
  assert.deepEqual(caseFields('company').map(f => [f.name, f.example]), [['name', '"Acme AG"']]);
});

test('a function called in lower case is no example of a class', () => {
  const types = scanScala(`package acme.demo.domain

case class Account(owner: String)
object Account:
  lazy val example = account(owner = "x")
`, 'Account.scala');
  assert.equal(types.find(t => t.name === 'Account')?.fields?.[0].example, undefined);
});

test('a value that does not show its wrapper is the whole example', () => {
  const [, selfEmployed, phone, tags] = caseFields('privateIndividual');
  assert.equal(isWholeExampleOf(selfEmployed), true);
  assert.equal(isWholeExampleOf(tags), true);
  // `Some(defaultPhone)` is reduced to `defaultPhone` - the export adds `Some(…)` again
  assert.equal(exampleOf(phone), 'defaultPhone');
  assert.equal(isWholeExampleOf(phone), false);
});

test('the export writes a whole example as it is - not in Some(…) or Seq(…)', () => {
  const idx = indexTypes([], null);
  const field = (f: Partial<Field>): Field => ({ id: 'f', name: 'x', type: 'Boolean', ...f });
  const whole = 'InParty.example.selfEmployed';
  assert.equal(exampleValue(field({ optional: true, example: whole, exampleWhole: true }), idx), whole);
  assert.equal(exampleValue(field({ type: 'String', collection: true, example: 'InParty.example.tags', exampleWhole: true }), idx),
    'InParty.example.tags');
  // without the mark it is an inner value
  assert.equal(exampleValue(field({ optional: true, example: 'defaultFlag' }), idx), 'Some(defaultFlag)');
});

test('a field of a simple enum names its example - a value like `2056` is no identifier', () => {
  const sr: TypeDef = { id: 'sr', name: 'GetSearchAddressSr', kind: 'enum', values: [{ name: '2056' }, { name: '21781' }] };
  const field = (f: Partial<Field>): Field => ({ id: 'f', name: 'sr', type: 'sr', ...f });
  assert.equal(exampleValue(field({ optional: true }), indexTypes([sr])), 'Some(GetSearchAddressSr.example)');
  // read from code without an example of its own: its first case, in backticks
  assert.equal(exampleValue(field({}), indexTypes([{ ...sr, noExample: true }])), 'GetSearchAddressSr.`2056`');
  // one that exists in another domain is not written - whether its code has an example is not known
  const model = { domainTypes: [{ id: 'acme.geo.domain.Sr', name: 'GetSearchAddressSr', pkg: 'acme.geo.domain', kind: 'enum', values: ['2056', '21781'], importPath: 'x' }] };
  const idx = indexTypes([sr], model as never, 'acme.other', 'acme.other.domain');
  assert.ok(idx.referenced.has('sr'));
  assert.equal(exampleValue(field({}), idx), 'GetSearchAddressSr.`2056`');
});
