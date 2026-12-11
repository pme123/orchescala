// An ADT whose JSON names no case, but a field of a simple enum decides it (TypeDef.caseBy):
// `clientMainTypeCode` - the decoder reads the case by its value; another value or none: the cases
// are tried. The scan reads it back from the code, so the Abgleich keeps it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { caseByField, indexTypes, renderType } from '../src/scala';
import type { Field, TypeDef } from '../src/types';

const f = (name: string, type: string, more: Partial<Field> = {}): Field => ({ id: `f-${name}`, name, type, ...more });
const mainType: TypeDef = { id: 'mt', name: 'ClientMainType1', kind: 'enum', values: [{ name: 'CLIENT_MAIN_TYPE1_UNSPECIFIED' }, { name: 'CLIENT_MAIN_TYPE1_NATURAL_PERSON' }, { name: 'CLIENT_MAIN_TYPE1_ORGANISATION' }] } as TypeDef;
const client = (caseBy?: TypeDef['caseBy']): TypeDef => ({
  id: 'client', name: 'Client', kind: 'enum', fields: [f('clientMainTypeCode', 'mt', { optional: true }), f('name', 'String')],
  values: [{ name: 'Person', fields: [f('firstName', 'String')] }, { name: 'Company', fields: [f('uid', 'String', { optional: true })] }],
  ...(caseBy ? { caseBy } : {}),
} as TypeDef);
const render = (t: TypeDef) => renderType(t, indexTypes([t, mainType]));

test('the case by a field: a match on its value - another value or none: the cases are tried', () => {
  const scala = render(client({ field: 'clientMainTypeCode', values: { Person: 'CLIENT_MAIN_TYPE1_NATURAL_PERSON', Company: 'CLIENT_MAIN_TYPE1_ORGANISATION' } }));
  assert.ok(scala.includes([
    '  private lazy val decoder: InOutDecoder[Client] = (c: HCursor) =>',
    '    // the case by clientMainTypeCode - another value or none: the first case that reads it',
    '    c.downField("clientMainTypeCode").as[Option[ClientMainType1]] match',
    '      case Right(Some(ClientMainType1.CLIENT_MAIN_TYPE1_NATURAL_PERSON)) => customDecodeAccumulating[Client.Person](c)',
    '      case Right(Some(ClientMainType1.CLIENT_MAIN_TYPE1_ORGANISATION)) => customDecodeAccumulating[Client.Company](c)',
    '      case _ =>',
    '        customDecodeAccumulating[Client.Person](c)',
    '          .orElse(customDecodeAccumulating[Client.Company](c))',
  ].join('\n')), scala);
  assert.doesNotMatch(scala, /TODO the JSON names no case/);
});

test('a case without a value: only the others by the field', () => {
  const scala = render(client({ field: 'clientMainTypeCode', values: { Company: 'CLIENT_MAIN_TYPE1_ORGANISATION' } }));
  assert.match(scala, /case Right\(Some\(ClientMainType1\.CLIENT_MAIN_TYPE1_ORGANISATION\)\) => customDecodeAccumulating\[Client\.Company\]\(c\)\n\s+case _ =>/);
  assert.doesNotMatch(scala, /NATURAL_PERSON\)\) =>/);
});

test('not a field that can decide it - not in every case, not of a simple enum, a value the enum has not: as without', () => {
  const idx = indexTypes([client(), mainType]);
  const cases = (t: TypeDef) => (t.values ?? []).map(v => ({ name: v.name, fields: [...(t.fields ?? []), ...(v.fields ?? [])] }));
  assert.equal(caseByField({ caseBy: { field: 'firstName', values: { Person: 'X' } } }, cases(client()), idx), null);
  assert.equal(caseByField({ caseBy: { field: 'name', values: { Person: 'X' } } }, cases(client()), idx), null);
  assert.equal(caseByField({ caseBy: { field: 'clientMainTypeCode', values: { Person: 'NOT_A_VALUE' } } }, cases(client()), idx), null);
  // the decoder as without it (here: the field only one case has)
  const scala = render(client({ field: 'firstName', values: { Person: 'X' } }));
  assert.equal(scala, render(client()));
  assert.doesNotMatch(scala, /\.as\[Option\[/);
});

test('the scan reads the field and the value per case back from the decoder', () => {
  const scala = render(client({ field: 'clientMainTypeCode', values: { Person: 'CLIENT_MAIN_TYPE1_NATURAL_PERSON', Company: 'CLIENT_MAIN_TYPE1_ORGANISATION' } }));
  const scanned = scanScala(`package acme.crm.domain.client.v1.schema\n\n${scala}\n`, 'Client.scala').find(t => t.name === 'Client');
  assert.deepEqual(scanned?.caseBy, { field: 'clientMainTypeCode', values: { Person: 'CLIENT_MAIN_TYPE1_NATURAL_PERSON', Company: 'CLIENT_MAIN_TYPE1_ORGANISATION' } });
  // a decoder that tries the cases names none
  const without = scanScala(`package acme.crm.domain.client.v1.schema\n\n${render(client())}\n`, 'Client.scala').find(t => t.name === 'Client');
  assert.equal(without?.caseBy, undefined);
});
