// A case that is no plain Scala name (`Opening-Letter`) has backticks in the domain, a field names
// it with or without them. Both are the same case: the class builder said it did not exist and
// showed «alle Fälle», FEEL did not know the fields of the case and took its value for a wrong one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { expectedFor, fieldVariables } from '../src/feel';
import { casesOf, checkTypes, fieldType, indexTypes } from '../src/scala';
import { enumHasCase } from '../src/scalaTypes';
import { domainRef } from '../src/serviceTypes';
import type { Field, Model, TypeDef } from '../src/types';

const domainTypes = scanScala(`package acme.documents.domain.schema

enum DocContents:
  case Contract(signedBy: String)
  case \`Opening-Letter\`(salutation: String, amount: BigDecimal)
  case \`QR-Bill\`(reference: String)
end DocContents

enum Channel:
  case mail, \`e-mail\`
`, 'DocContents.scala');
const model = { domainTypes, services: [] } as unknown as Model;
const contents = domainRef('acme.documents.domain.schema.DocContents');
const channel = domainRef('acme.documents.domain.schema.Channel');
const field = (type: string, enumCase?: string): Field => ({ id: 'f', name: 'doc', type, ...(enumCase ? { enumCase } : {}) }) as Field;
const typesWith = (f: Field, ...own: TypeDef[]) => [{ id: 't', name: 'In', kind: 'case', fields: [f] }, ...own] as TypeDef[];
const ownContents = { id: 'own', name: 'OwnContents', kind: 'enum', values: [
  { name: 'Contract', fields: [{ id: 'a', name: 'signedBy', type: 'String' }] },
  { name: '`Opening-Letter`', fields: [{ id: 'b', name: 'salutation', type: 'String' }] },
] } as TypeDef;

const spellings = ['Opening-Letter', '`Opening-Letter`'];

test('the cases to choose from have no backticks', () => {
  assert.ok(domainTypes.find(t => t.name === 'DocContents')!.values!.includes('`Opening-Letter`'), 'the domain keeps them');
  assert.deepEqual(casesOf(contents, indexTypes([], model)), ['Contract', 'Opening-Letter', 'QR-Bill']);
  assert.deepEqual(casesOf('own', indexTypes([ownContents], model)), ['Contract', 'Opening-Letter']);
});

test('the case of a field exists, with and without backticks - an unknown one does not', () => {
  const issues = (f: Field) => checkTypes(typesWith(f, ownContents), model).filter(i => /Ausprägung/.test(i.message));
  for (const c of spellings) for (const type of [contents, 'own']) assert.deepEqual(issues(field(type, c)), [], `${type} ${c}`);
  assert.deepEqual(issues(field(channel, 'e-mail')), []);
  assert.equal(issues(field(contents, 'Closing-Letter')).length, 1);
});

test('the Scala type is the same', () => {
  for (const c of spellings) assert.equal(fieldType(field(contents, c), indexTypes([], model)), 'DocContents.`Opening-Letter`');
});

test('FEEL knows the fields of the case', () => {
  const fieldsOf = (f: Field) => fieldVariables([f], '', [ownContents], model)[0].children?.map(n => n.name);
  for (const c of spellings) {
    assert.deepEqual(fieldsOf(field(contents, c)), ['salutation', 'amount'], c);
    assert.deepEqual(fieldsOf(field('own', c)), ['salutation'], c);
  }
});

test('the values of a simple enum are those of the JSON', () => {
  assert.deepEqual(expectedFor(field(channel), [], model)?.values, ['mail', 'e-mail']);
  assert.deepEqual(fieldVariables([field(channel)], '', [], model)[0].values, ['mail', 'e-mail']);
  // `Channel.\`e-mail\`.type` in the domain - a fixed case
  assert.ok(enumHasCase(domainTypes.find(t => t.name === 'Channel'), 'e-mail'));
});
