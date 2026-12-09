// The suggestions follow a path through a list: `renters[1].newAddress.` → the fields of the address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completions, type VarNode } from '../src/feel.ts';

const leaf = (name: string): VarNode => ({ name, type: 'string', label: 'String', source: 'In' });
const vars: VarNode[] = [{
  name: 'beneficiaryRenters', type: 'list', label: 'Seq[Renter]', source: 'In',
  children: [leaf('name'), { name: 'newAddress', type: 'context', label: 'NewAddress', source: 'In', children: [leaf('street'), leaf('city')] }],
}];
const names = (text: string) => completions(text, text.length, vars)?.items.map(i => i.insert) ?? null;

test('after an index: the fields of the element, and on through an object of it', () => {
  assert.deepEqual(names('= beneficiaryRenters[1].'), ['name', 'newAddress']);
  assert.deepEqual(names('= beneficiaryRenters[1].newAddress.'), ['street', 'city']);
  assert.deepEqual(names('= beneficiaryRenters[1].newAddress.st'), ['street']);
  // an index that is an expression, and a filter
  assert.deepEqual(names('= beneficiaryRenters[count(x) - 1].newAddress.'), ['street', 'city']);
  assert.deepEqual(names('= beneficiaryRenters[name = "a"].new'), ['newAddress']);
});

test('without an index as before - and an unknown segment gives nothing', () => {
  assert.deepEqual(names('= beneficiaryRenters.newAddress.'), ['street', 'city']);
  assert.equal(names('= other[1].'), null);
});
