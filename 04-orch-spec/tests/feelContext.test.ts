// A FEEL context as its entries - what the field-by-field editor of an object mapping reads and writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextEntries, contextExpression, contextValue, inFieldOrder, withEntry } from '../src/feelContext.ts';

test('the entries of a context: values as they are - calls, strings, nested contexts and lists kept together', () => {
  assert.deepEqual(contextEntries('= { validAfter: today() - duration("P1D"), street: address.street }'), [
    { key: 'validAfter', value: 'today() - duration("P1D")' },
    { key: 'street', value: 'address.street' },
  ]);
  assert.deepEqual(contextEntries('= {\n  a: f(1, 2),\n  b: "x, y: z",\n  c: {d: 1, e: [1, 2]},\n}'), [
    { key: 'a', value: 'f(1, 2)' },
    { key: 'b', value: '"x, y: z"' },
    { key: 'c', value: '{d: 1, e: [1, 2]}' },
  ]);
  assert.deepEqual(contextEntries('= {"zip code": 3000}'), [{ key: 'zip code', value: '3000' }]);
  // a time with colons is a value
  assert.deepEqual(contextEntries('= {at: @"10:30:00"}'), [{ key: 'at', value: '@"10:30:00"' }]);
});

test('no context: a path, a call, two contexts, broken brackets, JUEL - empty is no entries', () => {
  assert.equal(contextEntries('= address'), null);
  assert.equal(contextEntries('= context merge([a, {b: 1}])'), null);
  assert.equal(contextEntries('= {a: 1}.a + {b: 2}.b'), null);
  assert.equal(contextEntries('= {a: (1}'), null);
  assert.equal(contextEntries('${address}'), null);
  assert.deepEqual(contextEntries(''), []);
  assert.deepEqual(contextEntries('= {}'), []);
});

test('written back: one entry per line, empty values left out, keys quoted where needed', () => {
  assert.equal(contextExpression([{ key: 'validAfter', value: 'today()' }, { key: 'street', value: ' ' }, { key: 'zip code', value: '3000' }]),
    '= {\n  validAfter: today(),\n  "zip code": 3000\n}');
  assert.equal(contextExpression([{ key: 'a', value: '' }]), '');
  // a nested one, indented
  assert.equal(contextValue([{ key: 'city', value: '"Bern"' }], '  '), '{\n    city: "Bern"\n  }');
  // round trip
  const text = '= {\n  a: 1,\n  b: {\n    c: 2\n  }\n}';
  assert.equal(contextExpression(contextEntries(text)!), text);
});

test('an entry set, replaced, taken out - and the order of the fields of the class', () => {
  const e = [{ key: 'b', value: '2' }];
  assert.deepEqual(withEntry(e, 'a', '1'), [{ key: 'b', value: '2' }, { key: 'a', value: '1' }]);
  assert.deepEqual(withEntry(e, 'b', '3'), [{ key: 'b', value: '3' }]);
  assert.deepEqual(withEntry(e, 'b', ' '), []);
  assert.deepEqual(inFieldOrder([{ key: 'x', value: '0' }, { key: 'b', value: '2' }, { key: 'a', value: '1' }], ['a', 'b']).map(x => x.key), ['a', 'b', 'x']);
});

test('the fields of the object a row writes: of the class of the In field - none for a value, a list or an unknown name', async () => {
  const { objectTargetFields } = await import('../src/feel.ts');
  const types = [
    { id: 't-addr', name: 'NewAddress', kind: 'class', fields: [
      { id: 'a1', name: 'validAfter', type: 'LocalDate' },
      { id: 'a2', name: 'street', type: 'String', optional: true },
      { id: 'a3', name: 'country', type: 't-country' },
    ] },
    { id: 't-country', name: 'Country', kind: 'class', fields: [{ id: 'c1', name: 'code', type: 'String' }] },
  ] as never;
  const inFields = [
    { id: 'f1', name: 'newAddress', type: 't-addr' },
    { id: 'f2', name: 'clientKey', type: 'Long' },
    { id: 'f3', name: 'addresses', type: 't-addr', collection: true },
  ] as never;
  const fields = objectTargetFields('newAddress', inFields, null, types, null)!;
  assert.deepEqual(fields.map(f => [f.name, !!f.optional]), [['validAfter', false], ['street', true], ['country', false]]);
  // a field that is an object itself brings its fields
  assert.deepEqual(fields[2].children?.map(f => f.name), ['code']);
  assert.equal(objectTargetFields('clientKey', inFields, null, types, null), null);
  assert.equal(objectTargetFields('addresses', inFields, null, types, null), null);
  assert.equal(objectTargetFields('other', inFields, null, types, null), null);
});
