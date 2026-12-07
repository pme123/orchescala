// A field of the InitIn with a mapping from the In (FEEL): the export writes it into `customInit`
// as Scala - a path, an element of a list, an object built field by field, a class of the catalog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Model, ProcessSpec } from '../src/types.ts';
import { indexTypes, initInExpression, initInParts, sharedPaths } from '../src/scala.ts';

const spec = (initFields: unknown[], extraTypes: unknown[] = []): ProcessSpec => ({
  processId: 'acme-demo-orderV1', name: 'acme-demo-orderV1', project: 'acme-demo', steps: [],
  types: [
    { id: 't-in', name: 'In', kind: 'case', root: true, fields: [
      { id: 'i1', name: 'clientKey', type: 'Long' },
      { id: 'i2', name: 'note', type: 'String', optional: true },
      { id: 'i3', name: 'renters', type: 't-renter', collection: true },
    ] },
    { id: 't-renter', name: 'Renter', kind: 'case', fields: [
      { id: 'r1', name: 'name', type: 'String' },
      { id: 'r2', name: 'newAddress', type: 't-addr' },
    ] },
    { id: 't-addr', name: 'NewAddress', kind: 'case', fields: [
      { id: 'a1', name: 'street', type: 'String' },
      { id: 'a2', name: 'city', type: 'String', optional: true },
    ] },
    { id: 't-init', name: 'InitIn', kind: 'case', initIn: true, fields: initFields },
    ...extraTypes,
  ],
} as unknown as ProcessSpec);

const init = (s: ProcessSpec, model: Model | null = null) => initInExpression(s, indexTypes(s.types ?? [], model), model);

test('no mapping and no default: nothing for customInit - a field without a mapping stays a TODO next to one', () => {
  assert.equal(init(spec([{ id: 'x', name: 'key', type: 'Long' }])), null);
  assert.equal(init(spec([
    { id: 'x', name: 'key', type: 'Long', initFrom: '= clientKey' },
    { id: 'y', name: 'other', type: 'String' },
  ])), 'InitIn(\n  key = in.clientKey,\n  other = ??? /* TODO set it in the InitWorker */\n)');
});

test('a path, an optional value for an optional field, an element of a list', () => {
  assert.equal(init(spec([
    { id: 'x', name: 'remark', type: 'String', optional: true, initFrom: '= note' },
    { id: 'y', name: 'firstAddress', type: 't-addr', optional: true, initFrom: '= renters[1].newAddress' },
    { id: 'z', name: 'address', type: 't-addr', initFrom: '= renters[1].newAddress' },
  ])), [
    'InitIn(',
    '  remark = in.note,',
    '  firstAddress = in.renters.headOption.map(_.newAddress),',
    '  address = in.renters.headOption.map(_.newAddress).getOrElse(??? /* TODO address may be missing in the In */)',
    ')',
  ].join('\n'));
});

test('an object field by field: the constructor of its class - a field without a value None or a TODO', () => {
  assert.equal(init(spec([
    { id: 'x', name: 'address', type: 't-addr', initFrom: '= {\n  street: "Main " + string(clientKey),\n  city: note\n}' },
  ])), 'InitIn(\n  address = NewAddress(street = "Main " + in.clientKey.toString, city = in.note)\n)');
  assert.equal(init(spec([{ id: 'x', name: 'address', type: 't-addr', initFrom: '= {city: "Bern"}' }])),
    'InitIn(\n  address = NewAddress(street = ??? /* TODO street is missing */, city = Some("Bern"))\n)');
  assert.match(init(spec([{ id: 'x', name: 'address', type: 't-addr', initFrom: '= {zip: 1}' }]))!, /TODO NewAddress has no «zip»/);
});

test('a class of the catalog: its fields are followed and it is built like one of the model', () => {
  const model = { services: [], domainTypes: [
    { id: 'acme.demo.domain.schema.Place', name: 'Place', pkg: 'acme.demo.domain.schema', kind: 'case', fields: [
      { name: 'street', type: 'String' }, { name: 'zip', type: 'Option[String]' },
    ] },
  ] } as unknown as Model;
  const s = spec([{ id: 'x', name: 'place', type: 'dom:acme.demo.domain.schema.Place', initFrom: '= {street: renters[1].newAddress.street}' }]);
  assert.equal(init(s, model),
    'InitIn(\n  place = Place(street = in.renters.headOption.map(_.newAddress).map(_.street).getOrElse(??? /* TODO street may be missing */), zip = None)\n)');
});

test('a list of one case of an ADT: the path reads the fields of that case; today() and a duration; != null', () => {
  const party = { id: 't-party', name: 'Party', kind: 'enum', fields: [{ id: 'p0', name: 'name', type: 'String' }], values: [
    { name: 'Landlord', fields: [] },
    { name: 'Renter', fields: [{ id: 'p1', name: 'newAddress', type: 't-addr' }, { id: 'p2', name: 'addition', type: 'String', optional: true }] },
  ] };
  const s = spec([
    { id: 'x', name: 'street', type: 'String', initFrom: '= parties[1].newAddress.street' },
    { id: 'y', name: 'validAfter', type: 'String', initFrom: '= today() - duration("P1D")' },
    { id: 'z', name: 'from', type: 'LocalDate', initFrom: '= today() + duration("P1Y2M")' },
    { id: 'w', name: 'co', type: 'Boolean', initFrom: '= parties[1].addition != null' },
    { id: 'v', name: 'who', type: 'String', initFrom: '= parties[1].name' },
  ], [party]);
  (s.types!.find(t => t.root)!.fields ??= []).push({ id: 'i9', name: 'parties', type: 't-party', enumCase: 'Renter', collection: true } as never);
  assert.equal(init(s), [
    // what is read three times is a local value, on the line before the expression
    'val partiesFirst = in.parties.headOption',
    'InitIn(',
    '  street = partiesFirst.map(_.newAddress).map(_.street).getOrElse(??? /* TODO street may be missing in the In */),',
    '  validAfter = LocalDate.now().minusDays(1).toString,',
    '  from = LocalDate.now().plusYears(1).plusMonths(2),',
    '  co = partiesFirst.flatMap(_.addition).isDefined,',
    '  who = partiesFirst.map(_.name).getOrElse(??? /* TODO who may be missing in the In */)',
    ')',
  ].join('\n'));
});

test('a refined list (MinLength): the elements it has for sure are there - no getOrElse', () => {
  const s = spec([
    { id: 'x', name: 'street', type: 'String', initFrom: '= renters[1].newAddress.street' },
    { id: 'y', name: 'second', type: 'String', optional: true, initFrom: '= renters[2].name' },
    { id: 'z', name: 'last', type: 'String', initFrom: '= renters[-1].name' },
  ]);
  const renters = s.types!.find(t => t.root)!.fields!.find(f => f.name === 'renters')!;
  renters.listConstraint = 'MinLength[1]';
  assert.equal(init(s), [
    'InitIn(',
    '  street = in.renters.head.newAddress.street,',
    '  second = in.renters.lift(1).map(_.name),',
    '  last = in.renters.last.name',
    ')',
  ].join('\n'));
  renters.listConstraint = 'FixedLength[2]';
  assert.match(init(s)!, /second = Some\(in\.renters\(1\)\.name\)/);
});

test('a text for a date field is parsed - also inside an object; date("…") is the date', () => {
  const period = { id: 't-period', name: 'Period', kind: 'case', fields: [
    { id: 'd1', name: 'validAfter', type: 'LocalDate' },
    { id: 'd2', name: 'validUntil', type: 'LocalDate', optional: true },
    { id: 'd3', name: 'label', type: 'String' },
  ] };
  assert.equal(init(spec([
    { id: 'x', name: 'period', type: 't-period', initFrom: '= {validAfter: today() - duration("P1D"), validUntil: "2299-12-31", label: date("2026-01-01")}' },
    { id: 'y', name: 'until', type: 'LocalDate', initFrom: '= date("2299-12-31")' },
  ], [period])), [
    'InitIn(',
    '  period = Period(validAfter = LocalDate.now().minusDays(1), validUntil = Some(LocalDate.parse("2299-12-31")), label = "2026-01-01"),',
    '  until = LocalDate.parse("2299-12-31")',
    ')',
  ].join('\n'));
});

test('a path read again and again becomes a local value - the longest shared one, a second for what is left', () => {
  assert.equal(sharedPaths([
    'InitIn(',
    '  a = X(street = in.renters.head.newAddress.street, place = in.renters.head.newAddress.place, zip = in.renters.head.newAddress.zip),',
    '  b = in.renters.head.name,',
    '  c = in.renters.head.amount,',
    '  d = in.clientKey',
    ')',
  ].join('\n')), [
    'val rentersFirst = in.renters.head',
    'val newAddress = rentersFirst.newAddress',
    'InitIn(',
    '  a = X(street = newAddress.street, place = newAddress.place, zip = newAddress.zip),',
    '  b = rentersFirst.name,',
    '  c = rentersFirst.amount,',
    '  d = in.clientKey',
    ')',
  ].join('\n'));
  // read twice only: as it is
  assert.equal(sharedPaths('InitIn(a = in.x.y.a, b = in.x.y.b)'), 'InitIn(a = in.x.y.a, b = in.x.y.b)');
});

test('an enum of the catalog by its full name; a type only an import of the class names: a text is a case of it', () => {
  const model = { version: 1, services: [], domainTypes: [
    { id: 'acme.crm.domain.Address', name: 'Address', pkg: 'acme.crm.domain', kind: 'case', importPath: 'acme.crm.domain.Address',
      imports: ['acme.shared.domain.DispatchType'],
      fields: [{ name: 'kind', type: 'AddressKind' }, { name: 'dispatchType', type: 'Option[DispatchType]' }, { name: 'note', type: 'String' }] },
    { id: 'acme.crm.domain.AddressKind', name: 'AddressKind', pkg: 'acme.crm.domain', kind: 'enum', importPath: 'acme.crm.domain.AddressKind', values: ['Home', 'Work'] },
  ] } as unknown as Model;
  assert.equal(init(spec([
    { id: 'x', name: 'address', type: 'dom:acme.crm.domain.Address', initFrom: '= {kind: "Home", dispatchType: "BPO", note: "BPO"}' },
  ]), model), 'InitIn(\n  address = Address(kind = AddressKind.Home, dispatchType = Some(DispatchType.BPO), note = "BPO")\n)');
  // by their name - what the worker imports for it goes along
  const s = spec([{ id: 'x', name: 'address', type: 'dom:acme.crm.domain.Address', initFrom: '= {kind: "Home", dispatchType: "BPO", note: "BPO"}' }]);
  assert.deepEqual(initInParts(s, indexTypes(s.types ?? [], model), model)!.imports,
    ['acme.crm.domain.Address', 'acme.crm.domain.AddressKind', 'acme.shared.domain.DispatchType']);
});

test('a class of the catalog named like a type of the process keeps its package - no import', () => {
  const model = { version: 1, services: [], domainTypes: [
    { id: 'acme.crm.domain.Renter', name: 'Renter', pkg: 'acme.crm.domain', kind: 'case', importPath: 'acme.crm.domain.Renter', fields: [{ name: 'name', type: 'String' }] },
  ] } as unknown as Model;
  const s = spec([{ id: 'x', name: 'other', type: 'dom:acme.crm.domain.Renter', initFrom: '= {name: "a"}' }]);
  assert.deepEqual(initInParts(s, indexTypes(s.types ?? [], model), model),
    { expression: 'InitIn(\n  other = acme.crm.domain.Renter(name = "a")\n)', imports: [] });
});
