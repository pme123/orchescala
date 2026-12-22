// A case that is no plain Scala name (`Opening-Letter`) has backticks in the domain, a field names
// it with or without them. Both are the same case: the class builder said it did not exist and
// showed «alle Fälle», FEEL did not know the fields of the case and took its value for a wrong one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { expectedFor, fieldVariables } from '../src/feel';
import { casesOf, checkTypes, fieldType, indexTypes } from '../src/scala';
import { enumHasCase } from '../src/scalaTypes';
import { newCollection } from '../src/services/collection';
import { caseType, feelToScala } from '../src/services/feelScala';
import { withOutExamples } from '../src/services/outExamples';
import type { ServiceCollectionSpec } from '../src/services/types';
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

test('a path into the case: its fields are found', () => {
  for (const c of spellings) {
    const vars = new Map([['doc', { scala: 'in.doc', type: caseType('own', c) }]]);
    assert.equal(feelToScala('= doc.salutation', vars, [ownContents]).scala, 'in.doc.salutation', c);
  }
});

test('the example of an Out computed from a fixed case: the value of the JSON', () => {
  const types = [
    { id: 'ch', name: 'Channel', kind: 'enum', values: [{ name: '`e-mail`' }, { name: 'mail' }] },
    { id: 'res', name: 'Result', kind: 'case', fields: [{ id: 'r1', name: 'fixed', type: 'ch', enumCase: '`e-mail`' }, { id: 'r2', name: 'first', type: 'ch' }] },
    { id: 'out', name: 'Out', kind: 'case', interactionId: 's1', fields: [{ id: 'o1', name: 'fixed', type: 'String' }, { id: 'o2', name: 'first', type: 'String' }] },
  ] as TypeDef[];
  const collection = {
    ...newCollection({ title: 'Docs', project: 'acme-docs', api: 'docs', apiVersion: 1 }), types,
    services: [{ id: 's1', api: 'docs', apiVersion: 1, name: 'Get', status: 'draft', method: 'GET', path: '/', params: [], outTypeId: 'out', serviceOut: { type: 'res' },
      outMappings: [{ name: 'fixed', expression: '= upper case(body.fixed)' }, { name: 'first', expression: '= upper case(body.first)' }] }],
  } as ServiceCollectionSpec;
  const out = withOutExamples(collection).types.find(t => t.id === 'out')!;
  assert.deepEqual(out.fields!.map(f => f.example), ['= "E-MAIL"', '= "E-MAIL"']);
});
