// `exampleMinimal`: a required field of a class takes the minimal example of that class
// (`address = InAddress.exampleMinimal`) - of a type of the specification, whose `exampleMinimal`
// the export writes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexTypes, renderType } from '../src/scala';
import type { TypeDef } from '../src/types';

const address: TypeDef = { id: 't-address', name: 'InAddress', kind: 'case', fields: [
  { id: 'a1', name: 'street', type: 'String' },
  { id: 'a2', name: 'phone', type: 'String', optional: true },
] };
const color: TypeDef = { id: 't-color', name: 'Color', kind: 'enum', values: [{ name: 'red' }, { name: 'blue' }] };
const party: TypeDef = { id: 't-party', name: 'Party', kind: 'enum', values: [
  { name: 'person', fields: [{ id: 'p1', name: 'name', type: 'String' }] },
  { name: 'unknown' },
] };

const minimalOf = (fields: TypeDef['fields']): string => {
  const t: TypeDef = { id: 't-in', name: 'In', kind: 'case', fields };
  const scala = renderType(t, indexTypes([t, address, color, party], null));
  return scala.slice(scala.indexOf('lazy val exampleMinimal'), scala.indexOf('end In'));
};

test('a required class: its minimal example - also when the example names another value', () => {
  assert.match(minimalOf([{ id: 'f1', name: 'address', type: 't-address' }]),
    /exampleMinimal = example\.copy\(\n {4}address = InAddress\.exampleMinimal\n {2}\)/);
  assert.match(minimalOf([{ id: 'f1', name: 'address', type: 't-address', example: 'addressExample' }]),
    /address = InAddress\.exampleMinimal/);
});

test('an optional class is None, a list of it is empty - as before', () => {
  assert.match(minimalOf([{ id: 'f1', name: 'address', type: 't-address', optional: true }]), /address = None/);
  assert.match(minimalOf([{ id: 'f1', name: 'addresses', type: 't-address', collection: true }]), /addresses = Seq\.empty/);
});

test('an ADT: its minimal example, of a fixed case that of the case - a simple enum or a text has none', () => {
  assert.match(minimalOf([{ id: 'f1', name: 'party', type: 't-party' }]), /party = Party\.exampleMinimal/);
  assert.match(minimalOf([{ id: 'f1', name: 'party', type: 't-party', enumCase: 'person' }]), /party = Party\.person\.exampleMinimal/);
  // a case without fields is a value
  assert.match(minimalOf([{ id: 'f1', name: 'party', type: 't-party', enumCase: 'unknown' }]), /exampleMinimal = example\n/);
  assert.match(minimalOf([{ id: 'f1', name: 'color', type: 't-color' }, { id: 'f2', name: 'street', type: 'String' }]),
    /exampleMinimal = example\n/);
});
