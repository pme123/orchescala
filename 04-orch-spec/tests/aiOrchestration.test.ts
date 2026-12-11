// The AI mode for a service orchestration (a process in service mode): its own task and skill
// (serviceOrchestrator), only service steps, the services of the collections and the catalog.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
// through the entry of the core (src/core), as the studio uses it - XML from linkedom
import {
  aiFor, callableTopics, checkTypes, installNodeDom, newCollection, newProcessErrors, newServiceProcess, orchestrationSystem,
  orchestrationTargets, parseConfig, processDiff, processModelText, processPrompt, processSystem, processToolKit, runProcessTool,
  processFindings, startProcessDraft, withCollections,
  type CollectionService, type Model, type ProcessContext, type ProcessDraft, type ServiceCollectionSpec, type TypeDef,
} from '../src/core';

installNodeDom(DOMParser);

const t = (id: string, name: string, fields: Array<[string, string, boolean?]>, interactionId?: string): TypeDef =>
  ({ id, name, kind: 'case', ...(interactionId ? { interactionId } : {}), fields: fields.map(([n, type, optional]) => ({ id: `${id}-${n}`, name: n, type, ...(optional ? { optional: true } : {}) })) });
const svc = (id: string, name: string, method: 'GET' | 'PUT', extra: Partial<CollectionService> = {}): CollectionService =>
  ({ id, name, api: 'client', apiVersion: 1, status: 'implemented', method, path: '/clients/{clientKey}', params: [], inTypeId: `${id}-in`, outTypeId: `${id}-out`, ...extra });
const collection: ServiceCollectionSpec = {
  ...newCollection({ title: 'Client', project: 'acme-crm', api: 'client', apiVersion: 1 }),
  types: [
    t('get-in', 'In', [['clientKey', 'Long']], 'get'), t('get-out', 'Out', [['name', 'String'], ['active', 'Boolean']], 'get'),
    t('put-in', 'In', [['clientKey', 'Long'], ['name', 'String']], 'put'), t('put-out', 'Out', [], 'put'),
  ],
  services: [svc('get', 'GetClient', 'GET'), svc('put', 'PutClient', 'PUT', { noOut: true })],
};

/** the model of the process view in service mode: the catalog (one worker) and the collection */
const catalog = { services: [{ id: 'acme-crm-notifyPost', name: 'Post melden', topic: 'acme-crm-notifyPost', kind: 'service' }], domainTypes: [] } as unknown as Model;
const model = withCollections(catalog, [collection]);
const services = orchestrationTargets([collection], model);
const ctx: ProcessContext = { model, serviceMode: true, services };
const GET = 'acme-crm-clientV1.GetClient';
const PUT = 'acme-crm-clientV1.PutClient';

const draft = () => {
  const { spec, xml } = newServiceProcess({ title: 'Kunde ändern', project: 'acme-crm', api: 'client', apiVersion: 1, name: 'UpdateClient' });
  return startProcessDraft(spec, xml);
};

test('the services an orchestration can call - the same as a step (callableServices), with typed In/Out', () => {
  // a catalog entry without the topic of an API (project-apiV1.Name) is no service a step can call - so neither for the AI
  assert.deepEqual(services.map((s) => s.topic), [GET, PUT]);
  assert.deepEqual(services[0].out.map((f) => `${f.name}: ${f.type}`), ['name: String', 'active: Boolean']);
  assert.deepEqual(services[1].in.map((f) => `${f.name}: ${f.type}`), ['clientKey: Long', 'name: String']);
  assert.deepEqual(services[1].out, []); // noOut
  assert.deepEqual([...callableTopics(ctx)], services.map((s) => s.topic));
  // with the model of the folder (folderCatalog) a process calls the services of the folder's collections too
  assert.equal(callableTopics({ model, serviceMode: false }).has(PUT), true);
});

test('service mode - only service steps with a service of the orchestration; the tool says why', () => {
  const d = draft();
  const after = d.spec.steps.find((s) => s.kind === 'service')!.id;
  const user = runProcessTool('add_step', { after, kind: 'user', name: 'Freigeben' }, d, ctx);
  assert.equal(user.isError, true);
  assert.match(user.content, /Orchestrierung ist ein Worker/);
  assert.equal(runProcessTool('add_step', { after, kind: 'timer', name: 'Warten', timer: 'P1D' }, d, ctx).isError, true);
  assert.equal(runProcessTool('add_step', { after, kind: 'service', name: 'Ohne' }, d, ctx).isError, true); // no topic
  const unknown = runProcessTool('add_step', { after, kind: 'service', name: 'X', topic: 'acme-crm-invented' }, d, ctx);
  assert.equal(unknown.isError, true);
  assert.match(unknown.content, /kann die Orchestrierung nicht aufrufen/);

  const put = runProcessTool('add_step', { after, kind: 'service', name: 'Kunde schreiben', topic: PUT }, d, ctx);
  assert.equal(put.isError, undefined, put.content);
  const step = put.draft.spec.steps.find((s) => s.name === 'Kunde schreiben');
  assert.equal(step?.kind, 'service');
  assert.equal(step?.topic, PUT);
});

test('service mode - add_step offers only service, script and end, no timer', () => {
  const add = processToolKit(ctx).tools.find((x) => x.name === 'add_step')!;
  const props = add.input_schema.properties as Record<string, { enum?: string[] }>;
  assert.deepEqual(props.kind.enum, ['service', 'script', 'end']);
  assert.equal(props.timer, undefined);
  // a process keeps all kinds
  const inProcess = processToolKit({ model }).tools.find((x) => x.name === 'add_step')!.input_schema.properties as Record<string, { enum?: string[] }>;
  assert.deepEqual(inProcess.kind.enum, ['user', 'service', 'manual', 'end', 'timer']);
});

test('the system - only the context: the services of the orchestration, the workers of a process; the instructions are the skills\'', () => {
  const orch = orchestrationSystem(services);
  assert.equal(orch.length, 1);
  assert.equal(orch[0].cache_control?.type, 'ephemeral');
  assert.match(orch[0].text, /acme-crm-clientV1\.PutClient \(PutClient\)\n  In: \{clientKey: Long, name: String\}/);
  const proc = processSystem({ services: [], processes: [{ key: 'acme-x', title: 'X', in: [] }], messages: [], userTasks: [] });
  assert.equal(proc.length, 1);
  assert.doesNotMatch([...orch, ...proc].map((b) => b.text).join('\n'), /You help a requirements engineer/);
  assert.match(processPrompt('Kunde ändern', 'acme-x', 'Bitte', true), /^Die Orchestrierung im Entwurf/);
  assert.match(processPrompt('Adresse', 'acme-y', 'Bitte'), /^Der Prozess im Entwurf/);
});

test('the AI of an orchestration only with its own skill - not with the one for processes', () => {
  const onlyProcesses = parseConfig({ enabled: true, tasks: ['processCreator'] });
  assert.equal(aiFor(onlyProcesses, 'processCreator'), true);
  assert.equal(aiFor(onlyProcesses, 'serviceOrchestrator'), false);
  assert.equal(aiFor(parseConfig({ enabled: true, tasks: ['serviceOrchestrator'] }), 'serviceOrchestrator'), true);
});

test('service mode - the inputs of a new step are the RE\'s to map: in the findings, not to correct', () => {
  const d = draft();
  const after = d.spec.steps.find((s) => s.kind === 'service')!.id;
  const put = runProcessTool('add_step', { after, kind: 'service', name: 'Kunde schreiben', topic: PUT }, d, ctx);
  assert.match(put.content, /KundeSchreibenTask «Kunde schreiben»: Pflichtfeld «clientKey» fehlt in den Eingaben/); // Claude sees them
  assert.deepEqual(newProcessErrors(put.draft, ctx), []);
  // in a process the same error is Claude's to correct
  assert.deepEqual(newProcessErrors(put.draft, { model, serviceMode: false }).filter((l) => l.includes('Pflichtfeld')).length, 2);
});

// ---------------------------------------------------------------- the data model

const ok = (r: { isError?: boolean; content: string }) => { assert.equal(r.isError, undefined, r.content); return r; };
/** the errors and warnings of one step */
const processFindingsOf = (d: ProcessDraft, id: string) => processFindings(d.spec, ctx).filter((f) => f.line.startsWith(`${id} `)).map((f) => `${f.level}: ${f.line}`);
const typeNamed = (d: ProcessDraft, name: string) => d.spec.types?.find((t) => !t.interactionId && t.name === name);

test('data model - a choice with cases, the Out of the orchestration set to it; read back with ids and names', () => {
  const d0 = draft();
  const choice = ok(runProcessTool('add_type', {
    name: 'ClientResult', kind: 'enum', description: 'Was gefunden wurde',
    fields: [{ name: 'clientKey', type: 'Long' }],
    cases: [{ name: 'Person', fields: [{ name: 'client', type: 'GetClient.Out' }] }, { name: 'Company', fields: [{ name: 'name', type: 'String' }, { name: 'tags', type: 'String', list: true, optional: true }] }],
  }, d0, ctx));
  const result = typeNamed(choice.draft, 'ClientResult')!;
  assert.equal(result.kind, 'enum');
  assert.equal(result.status, 'draft');
  assert.deepEqual(result.values?.map((v) => v.name), ['Person', 'Company']);
  // a class of the domain (the Out of a service) as dom:<id>, a list as collection
  assert.equal(result.values![0].fields![0].type, "dom:acme.crm.domain.client.v1.GetClient.Out");
  assert.deepEqual(result.values![1].fields![1], { ...result.values![1].fields![1], collection: true, optional: true });

  const out = ok(runProcessTool('update_type', { type: 'Out', fields: [{ name: 'result', type: 'ClientResult' }] }, choice.draft, ctx));
  const outType = out.draft.spec.types!.find((t) => t.processOut)!;
  assert.equal(outType.fields![0].type, result.id); // an own type by its id
  const text = processModelText(out.draft.spec, model);
  assert.match(text, new RegExp(`- ${result.id} – ClientResult: Auswahl Person\\{client: GetClient.Out\\} \\| Company\\{name: String, tags\\?: \\[String\\]\\}; gemeinsam: clientKey: Long`));
  assert.match(text, /– Out \(Out des Prozesses\): \{result: ClientResult\}/);
  // the RE sees the classes among the changes
  assert.deepEqual(processDiff(d0.spec, out.draft.spec).map((c) => `${c.kind} ${c.label}`), ['changed Out des Prozesses «Out»', 'added Auswahl «ClientResult»']);
});

test('data model - the Out itself a choice; fields of the same name keep their identity', () => {
  const d0 = draft();
  const withField = ok(runProcessTool('update_type', { type: 'Out', fields: [{ name: 'clientKey', type: 'Long', description: 'der Schlüssel' }] }, d0, ctx));
  const id = withField.draft.spec.types!.find((t) => t.processOut)!.fields![0].id;
  const asChoice = ok(runProcessTool('update_type', { type: 'Out', kind: 'enum', cases: [{ name: 'Found' }, { name: 'NotFound' }] }, withField.draft, ctx));
  const out = asChoice.draft.spec.types!.find((t) => t.processOut)!;
  assert.equal(out.kind, 'enum');
  assert.equal(out.fields![0].id, id); // the field became a shared one, same id
  assert.equal(out.fields![0].description, 'der Schlüssel');
  assert.equal(runProcessTool('update_type', { type: 'Out', kind: 'enum' }, withField.draft, ctx).isError, true); // a choice needs cases
  const back = ok(runProcessTool('update_type', { type: 'Out', kind: 'case' }, asChoice.draft, ctx));
  assert.equal(back.draft.spec.types!.find((t) => t.processOut)!.values, undefined);
});

test('data model - refused with a reason: names, unknown types, In/Out, a type in use', () => {
  const d0 = draft();
  const err = (name: string, input: unknown, d = d0) => {
    const r = runProcessTool(name, input, d, ctx);
    assert.equal(r.isError, true, `${name} ${JSON.stringify(input)}`);
    return r.content;
  };
  assert.match(err('add_type', { name: 'clientResult', kind: 'case' }), /PascalCase/);
  assert.match(err('add_type', { name: 'Out', kind: 'case' }), /Rollen des Prozesses/);
  assert.match(err('add_type', { name: 'X', kind: 'case', fields: [{ name: 'a', type: 'Whatever' }] }), /Einen Typ «Whatever» gibt es nicht/);
  assert.match(err('add_type', { name: 'X', kind: 'case', fields: [{ name: 'A', type: 'String' }] }), /camelCase/);
  assert.match(err('add_type', { name: 'X', kind: 'enum' }), /Fälle/);
  assert.match(err('update_type', { type: 'Nope' }), /gibt es im Datenmodell nicht/);
  assert.match(err('update_type', { type: 'In', name: 'Input' }), /behalten ihren Namen/);
  assert.match(err('remove_type', { type: 'In' }), /bleiben/);
  const two = ok(runProcessTool('add_type', { name: 'Part', kind: 'case', fields: [{ name: 'text', type: 'String' }] }, d0, ctx));
  assert.match(err('add_type', { name: 'Part', kind: 'case' }, two.draft), /gibt es schon/);
  const used = ok(runProcessTool('update_type', { type: 'Out', fields: [{ name: 'part', type: 'Part' }] }, two.draft, ctx));
  assert.match(err('remove_type', { type: 'Part' }, used.draft), /noch verwendet – in «Out»/);
  const free = ok(runProcessTool('update_type', { type: 'Out', fields: [] }, used.draft, ctx));
  assert.equal(typeNamed(ok(runProcessTool('remove_type', { type: 'Part' }, free.draft, ctx)).draft, 'Part'), undefined);
});

test('data model - the types stay when the flow changes afterwards (the spec follows the diagram)', () => {
  const d0 = draft();
  const typed = ok(runProcessTool('add_type', { name: 'Part', kind: 'case', fields: [{ name: 'text', type: 'String' }] }, d0, ctx));
  const after = typed.draft.spec.steps.find((s) => s.kind === 'service')!.id;
  const stepped = ok(runProcessTool('add_step', { after, kind: 'service', name: 'Kunde lesen', topic: GET }, typed.draft, ctx));
  assert.ok(typeNamed(stepped.draft, 'Part'));
});

test('data model - the tools are there for processes and orchestrations', () => {
  for (const c of [ctx, { model }]) {
    const names = processToolKit(c).tools.map((t) => t.name);
    assert.ok(['add_type', 'update_type', 'remove_type'].every((n) => names.includes(n)), names.join());
  }
});

test('data model - review: no class named like a simple type; flags kept when re-sent; a rename brings no new errors', () => {
  const d0 = draft();
  const r = runProcessTool('add_type', { name: 'String', kind: 'case' }, d0, ctx);
  assert.equal(r.isError, true);
  assert.match(r.content, /einfacher Typ/);

  const out = ok(runProcessTool('update_type', { type: 'Out', fields: [{ name: 'tags', type: 'String', optional: true, list: true }] }, d0, ctx));
  // Claude re-sends the list to add a field - without repeating the flags of the old one
  const more = ok(runProcessTool('update_type', { type: 'Out', fields: [{ name: 'tags', type: 'String' }, { name: 'clientKey', type: 'Long' }] }, out.draft, ctx));
  const tags = more.draft.spec.types!.find((t) => t.processOut)!.fields![0];
  assert.equal(tags.optional, true);
  assert.equal(tags.collection, true);
  const off = ok(runProcessTool('update_type', { type: 'Out', fields: [{ name: 'tags', type: 'String', optional: false, list: false }] }, more.draft, ctx));
  assert.deepEqual([off.draft.spec.types!.find((t) => t.processOut)!.fields![0].optional, off.draft.spec.types!.find((t) => t.processOut)!.fields![0].collection], [undefined, undefined]);

  // a class with an error in the process before the draft: renamed by Claude, its error is not new
  const broken = { ...d0, spec: { ...d0.spec, types: [...(d0.spec.types ?? []), { id: 't-x', name: 'Part', kind: 'case' as const, fields: [{ id: 'f1', name: 'a', type: 'String' }, { id: 'f2', name: 'a', type: 'Long' }] }] } };
  const base = startProcessDraft(broken.spec, broken.xml);
  assert.ok(checkTypes(base.spec.types, model).some((i) => i.typeId === 't-x' && !i.warn), 'the class has an error'); // else the test proves nothing
  assert.ok(newProcessErrors({ ...base, spec: { ...base.spec, title: 'x' } }, ctx).every((l) => !l.includes('Part'))); // as before: not new
  const renamed = ok(runProcessTool('update_type', { type: 'Part', name: 'Piece' }, base, ctx));
  assert.deepEqual(newProcessErrors(renamed.draft, ctx).filter((l) => l.startsWith('Typ')), []);
});

test('data model - a choice back to a class: shared and case fields together, once per name', () => {
  const d0 = draft();
  const choice = ok(runProcessTool('update_type', { type: 'Out', kind: 'enum', fields: [{ name: 'clientKey', type: 'Long' }],
    cases: [{ name: 'Person', fields: [{ name: 'name', type: 'String' }] }, { name: 'Company', fields: [{ name: 'name', type: 'String' }, { name: 'uid', type: 'String' }] }] }, d0, ctx));
  const back = ok(runProcessTool('update_type', { type: 'Out', kind: 'case' }, choice.draft, ctx));
  assert.deepEqual(back.draft.spec.types!.find((t) => t.processOut)!.fields!.map((f) => f.name), ['clientKey', 'name', 'uid']);
});

// ---------------------------------------------------------------- an Out with cases (the reading services of a client master)

const people: ServiceCollectionSpec = {
  ...newCollection({ title: 'People', project: 'acme-crm', api: 'people', apiVersion: 1 }),
  types: [
    t('np', 'NaturalPerson3', [['name', 'String'], ['birth', 'LocalDate', true]]),
    t('rp-in', 'In', [['clientKey', 'Long', true]], 'rp'),
    {
      id: 'rp-out', name: 'Out', kind: 'enum', interactionId: 'rp',
      values: [
        { name: 'Standard', fields: [{ id: 'f-s', name: 'naturalPersons', type: 'np', collection: true }] },
        { name: 'ClientKey', fields: [{ id: 'f-c', name: 'naturalPerson', type: 'np' }] },
      ],
    },
  ],
  services: [{ ...svc('rp', 'PostReadNaturalPerson2', 'GET'), api: 'people', inTypeId: 'rp-in', outTypeId: 'rp-out' }],
};
// another API with a class of the same name (as clientMasterOrganisation has its own NaturalPerson3)
const companies: ServiceCollectionSpec = {
  ...newCollection({ title: 'Companies', project: 'acme-crm', api: 'companies', apiVersion: 1 }),
  types: [
    t('np-c', 'NaturalPerson3', [['name', 'String']]),
    t('co-in', 'In', [['clientKey', 'Long']], 'co'), t('co-out', 'Out', [['contact', 'np-c']], 'co'),
  ],
  services: [{ ...svc('co', 'PostReadOrganisation2', 'GET'), api: 'companies', inTypeId: 'co-in', outTypeId: 'co-out' }],
};
const withPeople = withCollections(catalog, [collection, people, companies]);
const peopleServices = orchestrationTargets([collection, people, companies], withPeople);
const READ = 'acme-crm-peopleV1.PostReadNaturalPerson2';

test('an Out that is a choice - the AI sees its cases with their fields, the classes of the collection two levels deep', () => {
  const read = peopleServices.find((s) => s.topic === READ)!;
  assert.deepEqual(read.out, []); // no shared fields
  assert.deepEqual(read.outCases?.map((c) => c.name), ['Standard', 'ClientKey']);
  assert.deepEqual(read.outCases?.[0].fields[0], {
    name: 'naturalPersons', type: 'NaturalPerson3', optional: false, collection: true,
    fields: [{ name: 'name', type: 'String', optional: false, collection: false }, { name: 'birth', type: 'LocalDate', optional: true, collection: false }],
  });
  const text = orchestrationSystem(peopleServices)[0].text;
  assert.match(text, /PostReadNaturalPerson2\)\n  In: \{clientKey\?: Long\}\n  Out: Standard\{naturalPersons: \[NaturalPerson3\{name: String, birth\?: LocalDate\}\]\} \| ClientKey\{naturalPerson: NaturalPerson3\{name: String, birth\?: LocalDate\}\}/);
  // a class without cases as before
  assert.equal(peopleServices.find((s) => s.topic === GET)!.outCases, undefined);
});

test('a class of a collection by its name - a case of the Out of the orchestration carries it', () => {
  const c: ProcessContext = { model: withPeople, serviceMode: true, services: peopleServices };
  const outWith = (type: string) => runProcessTool('update_type', {
    type: 'Out', kind: 'enum',
    cases: [{ name: 'NaturalPerson', fields: [{ name: 'naturalPerson', type }] }, { name: 'Company', fields: [{ name: 'name', type: 'String' }] }],
  }, draft(), c);
  // two APIs with a NaturalPerson3: the tool names both, qualified - Claude takes the one it means
  const twice = outWith('NaturalPerson3');
  assert.equal(twice.isError, true);
  assert.match(twice.content, /mehrmals – qualifiziert angeben: «.*people\.v1.*NaturalPerson3», «.*companies\.v1.*NaturalPerson3»|mehrmals – qualifiziert angeben: «.*companies\.v1.*NaturalPerson3», «.*people\.v1.*NaturalPerson3»/);
  // as Claude does: one of the names the message offers
  const qualified = [...twice.content.matchAll(/«([^»]+)»/g)].map((m) => m[1]).find((q) => q.includes('people'))!;
  const d = ok(outWith(qualified));
  const out = d.draft.spec.types!.find((x) => x.processOut)!;
  assert.match(out.values![0].fields![0].type, /^dom:.*people\.v1.*NaturalPerson3$/);
  assert.match(processModelText(d.draft.spec, withPeople), /Auswahl NaturalPerson\{naturalPerson: NaturalPerson3\} \| Company\{name: String\}/);
});

test('an In/Out that is a simple enum (no fields) - its values, not empty cases', () => {
  const simple: ServiceCollectionSpec = {
    ...newCollection({ title: 'Status', project: 'acme-crm', api: 'status', apiVersion: 1 }),
    types: [
      t('st-in', 'In', [['clientKey', 'Long']], 'st'),
      { id: 'st-out', name: 'Out', kind: 'enum', interactionId: 'st', values: [{ name: 'Active' }, { name: 'Closed' }] },
    ],
    services: [{ ...svc('st', 'GetStatus', 'GET'), api: 'status', inTypeId: 'st-in', outTypeId: 'st-out' }],
  };
  const s = orchestrationTargets([simple], withCollections(catalog, [simple])).find((x) => x.name === 'GetStatus')!;
  assert.match(orchestrationSystem([s])[0].text, /\n  Out: Active \| Closed$/);
});

// ---------------------------------------------------------------- the mappings: inputs and outputs of a step, a script task

/** read a client, take one of its fields over into the new one, write it - as UpdateClient with its resourceVersionId */
const mapped = () => {
  const d0 = draft();
  const typed = ok(runProcessTool('update_type', { type: 'In', fields: [{ name: 'clientKey', type: 'Long' }, { name: 'client', type: 'GetClient.Out' }] }, d0, ctx));
  const first = typed.draft.spec.steps.find((s) => s.kind === 'service')!.id;
  const get = ok(runProcessTool('add_step', { after: first, kind: 'service', name: 'Kunde lesen', topic: GET }, typed.draft, ctx));
  const getId = get.draft.spec.steps.find((s) => s.name === 'Kunde lesen')!.id;
  const script = ok(runProcessTool('add_step', { after: getId, kind: 'script', name: 'Namen übernehmen' }, get.draft, ctx));
  const scriptId = script.draft.spec.steps.find((s) => s.name === 'Namen übernehmen')!.id;
  const put = ok(runProcessTool('add_step', { after: scriptId, kind: 'service', name: 'Kunde schreiben', topic: PUT }, script.draft, ctx));
  const putId = put.draft.spec.steps.find((s) => s.name === 'Kunde schreiben')!.id;
  return { d0, draft: put.draft, getId, scriptId, putId };
};

test('mappings - a script task in an orchestration; set_script and map_step only there', () => {
  const add = processToolKit(ctx).tools.find((x) => x.name === 'add_step')!;
  assert.deepEqual((add.input_schema.properties as Record<string, { enum?: string[] }>).kind.enum, ['service', 'script', 'end']);
  const names = (c: ProcessContext) => processToolKit(c).tools.map((x) => x.name);
  assert.ok(names(ctx).includes('map_step') && names(ctx).includes('set_script'));
  assert.ok(!names({ model }).includes('map_step') && !names({ model }).includes('set_script'));
  const { scriptId, draft: d } = mapped();
  assert.equal(d.spec.steps.find((s) => s.id === scriptId)?.kind, 'script');
  assert.equal(runProcessTool('set_script', { id: scriptId, in: [], out: [], links: [] }, d, { model }).isError, true);
});

test('mappings - the service steps mapped, the script as a mapping: no new errors, the RE sees each row in the differences', () => {
  const { d0, draft: d, getId, scriptId, putId } = mapped();
  const a = ok(runProcessTool('map_step', { id: getId, inputs: [{ name: 'clientKey', expression: 'clientKey' }], outputs: [{ name: 'existingName', expression: '= name' }] }, d, ctx));
  const getStep = a.draft.spec.steps.find((s) => s.id === getId)!;
  assert.equal(getStep.inputs?.find((m) => m.name === 'clientKey')?.expression, '= clientKey'); // FEEL with =
  assert.equal(getStep.outputs?.find((m) => m.name === 'existingName')?.expression, '= name');
  assert.match(a.content, /Eingabe clientKey = clientKey/);
  // an empty expression stays empty - not `= `, which is no FEEL
  const cleared = ok(runProcessTool('map_step', { id: getId, inputs: [{ name: 'clientKey', expression: '  ' }] }, a.draft, ctx));
  assert.equal(cleared.draft.spec.steps.find((s) => s.id === getId)?.inputs?.find((m) => m.name === 'clientKey')?.expression, '');

  const b = ok(runProcessTool('set_script', {
    id: scriptId, in: [{ name: 'client' }, { name: 'existingName' }], out: [{ name: 'newClient', type: 'GetClient.Out' }],
    links: [{ field: 'newClient', from: ['client'] }, { field: 'newClient.name', from: ['existingName'] }],
  }, a.draft, ctx));
  const script = b.draft.spec.steps.find((s) => s.id === scriptId)!;
  assert.equal(script.fieldMapping?.in[0].type, 'dom:acme.crm.domain.client.v1.GetClient.Out'); // the type of the variable before
  assert.equal(script.script, '= {newClient: context merge([client, {name: existingName}])}');

  const c = ok(runProcessTool('map_step', { id: putId, inputs: [{ name: 'clientKey', expression: '= clientKey' }, { name: 'name', expression: '= newClient.name' }] }, b.draft, ctx));
  assert.deepEqual(newProcessErrors(c.draft, ctx), []);
  const own = (id: string) => processFindingsOf(c.draft, id);
  assert.deepEqual([own(getId), own(scriptId), own(putId)], [[], [], []]);

  // read back: what each step maps
  const read = runProcessTool('read_process', {}, c.draft, ctx).content;
  assert.match(read, /· Eingabe name = newClient\.name/);
  assert.match(read, /· In: client: GetClient\.Out, existingName: String; Out: newClient: GetClient\.Out/);
  assert.match(read, /· Linie newClient\.name ← existingName/);

  // the differences: the new steps with what they map
  const diff = processDiff(d0.spec, c.draft.spec);
  const of = (id: string) => diff.find((x) => x.id === id)?.detail ?? '';
  assert.match(of(putId), /Eingabe name = newClient\.name neu/);
  assert.match(of(scriptId), /Linie newClient\.name ← existingName/);
  // a change of one row on a step that was there
  const e = ok(runProcessTool('map_step', { id: putId, inputs: [{ name: 'name', expression: '= client.name' }] }, c.draft, ctx));
  assert.deepEqual(processDiff(c.draft.spec, e.draft.spec).map((x) => `${x.kind} ${x.detail}`), ['changed Eingabe name: = newClient.name → = client.name']);

  // the mappings stay when the flow changes afterwards (the spec follows the diagram)
  const more = ok(runProcessTool('add_step', { after: putId, kind: 'service', name: 'Nochmals lesen', topic: GET }, c.draft, ctx));
  assert.equal(more.draft.spec.steps.find((s) => s.id === putId)!.inputs?.find((m) => m.name === 'name')?.expression, '= newClient.name');
  assert.deepEqual(more.draft.spec.steps.find((s) => s.id === scriptId)!.fieldMapping, script.fieldMapping);
});

test('mappings - refused with a reason', () => {
  const { draft: d, getId, scriptId } = mapped();
  const err = (name: string, input: unknown) => { const r = runProcessTool(name, input, d, ctx); assert.equal(r.isError, true, JSON.stringify(input)); return r.content; };
  assert.match(err('map_step', { id: getId, inputs: [{ name: 'nope', expression: '= 1' }] }), /gibt es beim Service nicht – seine Felder: clientKey/);
  assert.match(err('map_step', { id: scriptId, inputs: [] }), /set_script/);
  assert.match(err('set_script', { id: getId, in: [], out: [], links: [] }), /map_step/);
  assert.match(err('set_script', { id: scriptId, in: [{ name: 'unknown' }], out: [{ name: 'x', type: 'String' }], links: [] }), /gibt es vor dem Schritt nicht – bekannt: .*clientKey/);
  assert.match(err('set_script', { id: scriptId, in: [{ name: 'client' }], out: [{ name: 'x' }], links: [] }), /braucht einen Typ/);
  assert.match(err('set_script', { id: scriptId, in: [{ name: 'client' }], out: [{ name: 'x', type: 'String' }], links: [{ field: 'y', from: ['client'] }] }), /beginnt mit einer Variable von out/);
  assert.match(err('set_script', { id: scriptId, in: [{ name: 'client' }], out: [{ name: 'x', type: 'String' }], links: [{ field: 'x', from: ['other'] }] }), /keiner Variable von in/);
});

test('mappings - a choice with cases in the script: its case by the variable it is linked from, by name; else Claude names it', () => {
  const d0 = draft();
  const party = ok(runProcessTool('add_type', { name: 'Party', kind: 'enum', fields: [{ name: 'version', type: 'Long', optional: true }], cases: [{ name: 'Person', fields: [{ name: 'name', type: 'String' }] }, { name: 'Company' }] }, d0, ctx));
  const typed = ok(runProcessTool('update_type', { type: 'In', fields: [{ name: 'party', type: 'Party' }, { name: 'stored', type: 'Party' }] }, party.draft, ctx));
  const first = typed.draft.spec.steps.find((s) => s.kind === 'service')!.id;
  const added = ok(runProcessTool('add_step', { after: first, kind: 'script', name: 'Version übernehmen' }, typed.draft, ctx));
  const id = added.draft.spec.steps.find((s) => s.kind === 'script')!.id;
  const base = { id, in: [{ name: 'party' }, { name: 'stored' }], out: [{ name: 'newParty', type: 'Party' }] };
  const r = ok(runProcessTool('set_script', { ...base, links: [{ field: 'newParty', from: ['party'] }, { field: 'newParty.version', from: ['stored.version'] }] }, added.draft, ctx));
  const step = r.draft.spec.steps.find((s) => s.id === id)!;
  assert.deepEqual(step.fieldMapping?.caseLinks, [{ field: 'newParty', from: 'party', cases: [{ from: 'Person', to: 'Person' }, { from: 'Company', to: 'Company' }] }]);
  assert.deepEqual(processFindingsOf(r.draft, id), []);
  assert.match(processDiff(d0.spec, r.draft.spec).find((c) => c.id === id)!.detail!, /Fälle newParty nach party: Person→Person, Company→Company/);
  // no whole link: Claude says which variable decides - or gets told
  const none = runProcessTool('set_script', { ...base, links: [{ field: 'newParty.version', from: ['stored.version'] }] }, added.draft, ctx);
  assert.equal(none.isError, true);
  assert.match(none.content, /Auswahl mit Fällen \(Person, Company\) – in «cases» angeben/);
  const named = ok(runProcessTool('set_script', { ...base, links: [{ field: 'newParty.version', from: ['stored.version'] }], cases: [{ field: 'newParty', from: 'stored', cases: [{ from: 'Person', to: 'Company' }, { from: 'Company', to: 'Company' }] }] }, added.draft, ctx));
  assert.deepEqual(named.draft.spec.steps.find((s) => s.id === id)!.fieldMapping?.caseLinks?.[0].cases[0], { from: 'Person', to: 'Company' });
  assert.match(runProcessTool('set_script', { ...base, links: [], cases: [{ field: 'newParty', from: 'stored', cases: [{ from: 'Nope', to: 'Company' }] }] }, added.draft, ctx).content, /die Fälle von «stored» sind Person, Company/);
});
