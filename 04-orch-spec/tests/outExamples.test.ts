// The examples of an Out whose fields are computed from the response: what the mapping gives for
// `ServiceOut.example` and `ServiceOut.exampleMinimal` - the test of the outputMapper compares them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newCollection } from '../src/services/collection';
import { withOutExamples } from '../src/services/outExamples';
import { collectionFiles } from '../src/services/scalaCollection';
import type { ServiceCollectionSpec } from '../src/services/types';
import type { TypeDef } from '../src/types';

const types: TypeDef[] = [
  { id: 'hit', name: 'AddressHit', kind: 'case', status: 'draft', fields: [{ id: 'f1', name: 'label', type: 'String' }] },
  { id: 'res', name: 'AddressSearchResult', kind: 'case', status: 'draft', fields: [{ id: 'f2', name: 'results', type: 'hit', collection: true }] },
  { id: 'in', name: 'In', kind: 'case', status: 'draft', interactionId: 's1', fields: [{ id: 'f3', name: 'searchText', type: 'String' }, { id: 'f4', name: 'limit', type: 'Int', optional: true }] },
  { id: 'out', name: 'Out', kind: 'case', status: 'draft', interactionId: 's1', fields: [
    { id: 'o1', name: 'results', type: 'hit', collection: true },
    { id: 'o2', name: 'hasAddresses', type: 'Boolean' },
    { id: 'o3', name: 'hasOneAddress', type: 'Boolean' },
    { id: 'o4', name: 'count', type: 'Int' },
    { id: 'o5', name: 'limited', type: 'Boolean' },
    { id: 'o6', name: 'fixed', type: 'Boolean', example: '= true' },
  ] },
];
const spec = (): ServiceCollectionSpec => ({
  ...newCollection({ title: 'Geo', project: 'esprit-services', api: 'geo', apiVersion: 1 }),
  types,
  services: [{
    id: 's1', api: 'geo', apiVersion: 1, name: 'GetSearchAddress', status: 'draft', method: 'GET', path: '/search', params: [],
    inTypeId: 'in', outTypeId: 'out', serviceOut: { type: 'res' },
    outMappings: [
      { name: 'results', expression: '= body.results' },
      { name: 'hasAddresses', expression: '= count(body.results) >= 1' },
      { name: 'hasOneAddress', expression: '= count(body.results) = 1' },
      { name: 'count', expression: '= count(body.results)' },
      // the In counts too: its minimal example has no limit
      { name: 'limited', expression: '= limit != null' },
      { name: 'fixed', expression: '= count(body.results) > 5' },
    ],
  }],
});

test('a computed field of the Out: its examples are what the mapping gives for the response', () => {
  const out = withOutExamples(spec()).types.find(t => t.id === 'out')!;
  const of = (n: string) => out.fields!.find(f => f.name === n)!.example;
  assert.deepEqual(['hasAddresses', 'hasOneAddress', 'count', 'limited'].map(of), ['= true', '= true', '= 1', '= true']);
  assert.deepEqual(out.minimals, { hasAddresses: 'false', hasOneAddress: 'false', count: '0', limited: 'false' });
  // taken over, and one with an example of its own, stay as they are
  assert.equal(of('results'), undefined);
  assert.equal(of('fixed'), '= true');

  const domain = collectionFiles(spec()).find(f => f.path.endsWith('/GetSearchAddress.scala'))!.content;
  assert.match(domain, /lazy val exampleMinimal = example\.copy\(\n\s+results = Seq\.empty,\n\s+hasAddresses = false,\n\s+hasOneAddress = false,\n\s+count = 0,\n\s+limited = false\n/);
});

test('without computed fields the collection stays the same', () => {
  const c = spec();
  const plain = { ...c, services: c.services.map(s => ({ ...s, outMappings: [{ name: 'results', expression: '= body.results' }] })) };
  assert.equal(withOutExamples(plain), plain);
});
