// A newer version of an OpenAPI: what changed and what that means for the version, and the update
// of a collection that was worked on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffOperations, type Change } from '../src/apiCatalog/diff';
import { updateCollection } from '../src/apiCatalog/update';
import { newCollection } from '../src/services/collection';
import { addOperations, readApi } from '../src/services/openApiRest';
import type { ServiceCollectionSpec } from '../src/services/types';

type Schemas = Record<string, unknown>;
const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const str = { type: 'string' };
const obj = (properties: Schemas, required: string[] = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });
const BASE: Schemas = {
  ReadRequest: obj({ clientKeys: { type: 'array', items: str }, filter: ref('Filter') }),
  Filter: obj({ from: str, parent: ref('Filter') }),
  Person: obj({ key: str, birth: str, gender: ref('Gender'), address: ref('Address') }),
  Gender: { type: 'string', enum: ['M', 'F'] },
  Address: obj({ street: str, zip: { type: 'integer', format: 'int32' } }),
};
const doc = (schemas: Schemas = {}, ops: string[] = ['ReadPerson2', 'WritePerson1'], op: Schemas = {}) => ({
  openapi: '3.0.0', info: { title: 'Persons', version: '1' },
  paths: Object.fromEntries(ops.map(n => [`/api/v1/Person/${n}`, {
    post: {
      operationId: `Person_${n}`,
      requestBody: { content: { 'application/json': { schema: ref(n.startsWith('Read') ? 'ReadRequest' : 'Person') } } },
      responses: { 200: { description: 'ok', content: { 'application/json': { schema: ref('Person') } } } },
      ...op,
    },
  }])),
  components: { schemas: { ...BASE, ...schemas } },
});
const collection = (d: unknown, ops?: string[]): ServiceCollectionSpec => {
  const api = readApi(d);
  return addOperations(newCollection({ title: 'Persons', project: 'acme-crm', api: 'person', apiVersion: 1 }), api, api.operations.map(o => o.key).filter(k => !ops || ops.some(o => k.endsWith(o)))).spec;
};
/** without the generated ids: a reference by the name of its type */
const plain = (c: ServiceCollectionSpec) => {
  const names = new Map(c.types.map(t => [t.id, t.interactionId ? `${c.services.find(s => s.id === t.interactionId)?.name}.${t.name}` : t.name]));
  const clean = (x: unknown): unknown => Array.isArray(x) ? x.map(clean)
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k, v]) => k !== 'id' && v !== undefined).map(([k, v]) => [k, clean(v)]).sort(([a], [b]) => String(a).localeCompare(String(b))))
      : typeof x === 'string' ? names.get(x) ?? (c.services.find(s => s.id === x)?.name ?? x) : x;
  return { types: Object.fromEntries(c.types.map(t => [names.get(t.id), clean(t)])), services: clean(c.services) };
};
const says = (d: unknown, name = 'ReadPerson2') => {
  const hit = diffOperations(doc(), d).operations.find(o => o.before.path.endsWith(name));
  return (hit?.changes ?? []).map((x: Change) => `${x.level} ${x.where} ${x.kind} ${x.path} ${x.text}`);
};

test('what changed, and what it means for the version', () => {
  assert.deepEqual(says(doc()), []);
  // texts are no change of the contract
  assert.deepEqual(says(doc({ Address: { ...obj({ street: { ...str, description: 'x' }, zip: { type: 'integer', format: 'int32' } }), description: 'y' } })), []);
  // more in the answer is minor, also deep down; a type that contains itself ends
  assert.deepEqual(says(doc({ Address: obj({ street: str, zip: { type: 'integer', format: 'int32' }, city: str }) })), ['minor response added address.city Feld (String)']);
  assert.deepEqual(says(doc({ Filter: obj({ from: str, to: str, parent: ref('Filter') }) })), ['minor request added filter.to Feld (String)']);
  // required matters by its direction
  assert.deepEqual(says(doc({ Filter: obj({ from: str, to: str, parent: ref('Filter') }, ['to']) })), ['major request added filter.to Pflichtfeld (String)']);
  assert.deepEqual(says(doc({ Person: obj({ key: str, birth: str, gender: ref('Gender'), address: ref('Address') }, ['key']) })), ['minor response changed key ist neu Pflicht']);
  assert.deepEqual(says(doc({ Person: obj({ key: str, birth: str, gender: ref('Gender'), address: ref('Address') }, ['key']) }), 'WritePerson1'),
    ['major request changed key ist neu Pflicht', 'minor response changed key ist neu Pflicht']);
  // gone, or another type
  assert.deepEqual(says(doc({ Address: obj({ zip: str }) })), ['major response removed address.street Feld', 'major response changed address.zip Typ Int → String']);
  assert.deepEqual(says(doc({ Gender: { type: 'string', enum: ['M', 'X'] } })), ['minor response added gender Wert X', 'major response removed gender Wert F']);
  assert.deepEqual(says(doc({ ReadRequest: obj({ clientKeys: str, filter: ref('Filter') }) })), ['major request changed clientKeys Typ Liste → String']);
  // a limit: tighter in the request breaks, wider does not, in the answer neither
  assert.deepEqual(says(doc({ Filter: obj({ from: { ...str, maxLength: 5 }, parent: ref('Filter') }) })), ['major request changed filter.from maxLength – → 5']);
  assert.deepEqual(says(doc({ Address: obj({ street: { ...str, maxLength: 5 }, zip: { type: 'integer', format: 'int32' } }) })), ['patch response changed address.street maxLength – → 5']);
  // parameters, and what only the fingerprint sees
  assert.deepEqual(says(doc({}, undefined, { parameters: [{ name: 'lang', in: 'query', schema: str }] })), ['minor request added lang Parameter (query)']);
  assert.deepEqual(says(doc({}, undefined, { security: [{ a: [] }] })).map(s => s.slice(0, 15)), ['patch operation']);
});

test('an operation is gone - its next number is named; a moved one is the same', () => {
  const d = diffOperations(doc(), doc({}, ['ReadPerson3', 'ReadPerson4', 'WritePerson1']));
  assert.deepEqual(d.operations.map(o => [o.before.name, o.level, o.after, o.successor?.path]), [['PostPersonReadPerson2', 'major', undefined, '/api/v1/Person/ReadPerson4']].map(x => [d.operations[0].before.name, ...x.slice(1)]));
  assert.equal(d.added.length, 2);
  const moved = doc(); moved.paths = { '/api/v2/Person/ReadPerson2': moved.paths['/api/v1/Person/ReadPerson2'], '/api/v1/Person/WritePerson1': moved.paths['/api/v1/Person/WritePerson1'] };
  const u = updateCollection(collection(doc()), doc(), moved);
  assert.deepEqual([u.level, u.services.length, u.next.services[0].path], ['patch', 1, '/api/v2/Person/ReadPerson2']);
});

const CHANGES: Record<string, unknown> = {
  nothing: doc(),
  more: doc({ Address: obj({ country: ref('Country'), street: str, zip: str, city: str }), Country: obj({ code: ref('Code') }), Code: { type: 'string', enum: ['CH'] }, Gender: { type: 'string', enum: ['M', 'F', 'X'] } }),
  less: doc({ Person: obj({ key: str, gender: ref('Gender') }) }),
  request: doc({ ReadRequest: obj({ clientKeys: { type: 'array', items: { type: 'integer' } }, limit: { type: 'integer' } }, ['limit']) }),
  kinds: doc({ Person: obj({ key: str, birth: ref('Birth'), gender: str, address: { type: 'array', items: ref('Address') } }), Birth: obj({ date: { type: 'string', format: 'date' } }) }),
  params: doc({}, undefined, { parameters: [{ name: 'X-Lang', in: 'header', required: true, schema: ref('Gender') }] }),
  noBody: doc({}, undefined, { requestBody: undefined }),
};

test('a collection nobody touched is after the update as one imported anew', () => {
  for (const [name, after] of Object.entries(CHANGES)) {
    const u = updateCollection(collection(doc()), doc(), after);
    assert.deepEqual(plain(u.next), plain(collection(after)), name);
    // … and back again
    assert.deepEqual(plain(updateCollection(collection(after), after, doc()).next), plain(collection(doc())), `${name} back`);
  }
  assert.equal(updateCollection(collection(doc()), doc(), doc()).level, 'none');
  // only texts: the code changes, the contract does not
  const texts = doc({ Address: { ...(BASE.Address as object), description: 'where' } });
  assert.equal(updateCollection(collection(doc()), doc(), texts).level, 'patch');
});

test('what somebody changed stays, and is named where the API changes it', () => {
  const c = collection(doc());
  const read = c.services.find(s => s.path.endsWith('ReadPerson2'))!;
  const person = c.types.find(t => t.name === 'Person')!;
  const worked: ServiceCollectionSpec = {
    ...c,
    types: c.types.filter(t => t.name !== 'Gender').map(t => {
      if (t.id === person.id) return { ...t, name: 'Human', description: 'mine', fields: t.fields!.map(f => (f.name === 'gender' ? { ...f, type: 'dom:acme.crm.domain.schema.Gender' } : f)) };
      // an In of its own: one field, renamed
      return t.id === read.inTypeId ? { ...t, fields: [{ id: 'f1', name: 'client', type: 'String' }] } : t;
    }),
    services: c.services.map(s => (s.id === read.id ? { ...s, bodyMappings: [{ name: 'clientKeys', expression: '= [client]' }], outMappings: [{ name: 'born', expression: '= body.birth' }] } : s)),
  };
  const after = doc({
    Person: obj({ key: str, gender: ref('Gender'), partner: ref('Gender'), address: ref('Address') }),
    Gender: { type: 'string', enum: ['M', 'F', 'X'] },
    ReadRequest: obj({ clientKeys: { type: 'array', items: str }, filter: ref('Filter'), limit: str }),
  });
  const u = updateCollection(worked, doc(), after);
  assert.equal(u.level, 'major');
  const human = u.next.types.find(t => t.id === person.id)!;
  assert.deepEqual([human.name, human.description, human.fields!.map(f => f.name)], ['Human', 'mine', ['key', 'gender', 'partner', 'address']]);
  // the class of the domain also for the new field - not a second one
  assert.deepEqual(human.fields!.filter(f => f.type.startsWith('dom:')).map(f => f.name), ['gender', 'partner']);
  assert.ok(!u.next.types.some(t => t.name === 'Gender'));
  const now = u.next.services.find(s => s.id === read.id)!;
  assert.deepEqual([now.bodyMappings, now.outMappings], [worked.services[0].bodyMappings, worked.services[0].outMappings]);
  assert.deepEqual(u.next.types.find(t => t.id === read.inTypeId)!.fields!.map(f => f.name), ['client']);
  const review = u.services.find(s => s.id === read.id)!.review.join('\n');
  assert.match(review, /im In nicht ergänzt: limit/);
  assert.match(review, /Mapping «born» prüfen: = body\.birth/);
  assert.match(review, /Gender ist eine Klasse eurer Domain/);
  // the collection given is not changed
  assert.equal(worked.types.find(t => t.id === person.id)!.fields!.length, 4);
});

test('only what the collection uses counts', () => {
  const c = collection(doc(), ['WritePerson1']);
  const u = updateCollection(c, doc(), doc({ ReadRequest: obj({ clientKeys: str }) }, ['ReadPerson2', 'WritePerson1', 'WritePerson2']));
  assert.deepEqual([u.level, u.services.length, u.others.length, u.added.length], ['none', 0, 1, 1]);
  assert.deepEqual(plain(u.next), plain(c));
  // one operation goes on with another version of the type: the other keeps its own
  const both = doc({ Person5: obj({ key: str, nick: str }) });
  (both.paths['/api/v1/Person/ReadPerson2'].post as { responses: unknown }).responses = { 200: { description: 'ok', content: { 'application/json': { schema: ref('Person5') } } } };
  const split = updateCollection(collection(doc()), doc(), both).next;
  assert.deepEqual(split.types.filter(t => /^Person/.test(t.name)).map(t => [t.name, t.fields!.length]), [['Person', 4], ['Person5', 2]]);
  // a service that is ahead of the OpenAPI the collection keeps: nothing to do, no new version
  const ahead = updateCollection(collection(CHANGES.more), doc(), CHANGES.more);
  assert.deepEqual([ahead.level, ahead.ahead, ahead.services.map(s => s.there)], ['none', true, [true, true]]);
  // … also where its texts still are the old ones: then it is a patch
  const texts = structuredClone(CHANGES.more) as ReturnType<typeof doc>;
  (texts.components.schemas.Person as { description?: string }).description = 'somebody';
  const old = updateCollection(collection(CHANGES.more), doc(), texts);
  assert.deepEqual([old.level, old.ahead, old.next.types.find(t => t.name === 'Person')!.description], ['patch', true, 'somebody']);
  // one that is not there yet, or only has other limits, is not ahead
  assert.equal(updateCollection(collection(doc()), doc(), CHANGES.more).ahead, false);
  assert.equal(updateCollection(collection(doc()), doc(), doc({ Address: obj({ street: { ...str, maxLength: 5 }, zip: { type: 'integer', format: 'int32' } }) })).ahead, false);
  // a service whose operation is gone stays
  const gone = updateCollection(collection(doc()), doc(), doc({}, ['WritePerson1', 'ReadPerson3']));
  assert.equal(gone.next.services.length, 2);
  assert.match(gone.services[0].review[0], /Nachfolger: .*ReadPerson3/);
});
