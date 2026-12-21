// The mock of a step points to a field in the InConfig (`getPoasMock`). If the
// BPMN reads a general variable (`_outputMock`), that field does not exist — the
// InConfig gets the field from the step name, the BPMN then reads that one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockField, mockFieldOf, mockRef } from '../src/bpmn';
import { sharedMockFields } from '../src/findings';
import type { ProcessSpec, Step } from '../src/types';

test('the InConfig field of a mock: what the BPMN reads', () => {
  assert.equal(mockFieldOf({ name: 'Get Poas', mock: "#{execution.getVariable('getPoasMock')}" }), 'getPoasMock');
  assert.equal(mockFieldOf({ name: 'Get Poas', mock: '= getPoasMock' }), 'getPoasMock');
  assert.equal(mockFieldOf({ name: 'Get Poas' }), 'getPoasMock');
});

test('a general variable is no InConfig field - the field comes from the step name', () => {
  const step = { name: 'Update client', mock: "#{execution.getVariable('_outputMock')}" };
  assert.equal(mockRef(step.mock), '_outputMock');
  assert.equal(mockFieldOf(step), 'updateClientMock');
  assert.equal(mockFieldOf({ name: 'Update client', mock: '${_outputServiceMock}' }), 'updateClientMock');
});

test('the mock name from the step name is camelCase - a blank starts a new word', () => {
  assert.equal(mockField('Adresse laden'), 'adresseLadenMock');
  assert.equal(mockField('Adresse prüfen (Backoffice)'), 'adressePruefenBackofficeMock');
  assert.equal(mockField('Create Contract'), 'createContractMock');
  assert.equal(mockField('getPoas'), 'getPoasMock');
});

test('a step name without letters or starting with a digit still gives a Scala name', () => {
  assert.equal(mockField('日本語'), 'stepMock');
  assert.equal(mockField(''), 'stepMock');
  assert.equal(mockField('123'), 'step123Mock');
  assert.equal(mockField('2. Adresse laden'), 'step2AdresseLadenMock');
});

const specOf = (...steps: Partial<Step>[]) => ({ version: 1, slug: 's', name: 's', processId: 'acme-demo-xV1', project: 'acme-demo',
  steps: steps.map((st, i) => ({ id: `S${i}`, kind: 'service', name: '', ...st })) } as unknown as ProcessSpec);

test('two mocked steps on one InConfig field that call different things: reported at both', () => {
  const r = sharedMockFields(specOf(
    { name: 'Adresse laden', serviceId: 'acme-crm-getAddress', mockKind: 'output' },
    { name: 'Adresse-laden', serviceId: 'acme-crm-getOldAddress', mockKind: 'output' },
    { name: 'Konto laden', serviceId: 'acme-crm-getAccount', mockKind: 'output' },
  ));
  assert.deepEqual([...r.keys()], ['S0', 'S1']);
  assert.match(r.get('S0')!, /adresseLadenMock/);
});

test('one InConfig field for the same call is one mock on purpose - and an own variable separates them', () => {
  assert.equal(sharedMockFields(specOf(
    { name: 'Adresse laden', serviceId: 'acme-crm-getAddress', mockKind: 'output' },
    { name: 'Adresse-laden', serviceId: 'acme-crm-getAddress', mockKind: 'output' },
  )).size, 0);
  assert.equal(sharedMockFields(specOf(
    { name: 'Adresse laden', serviceId: 'acme-crm-getAddress', mockKind: 'output' },
    { name: 'Adresse-laden', serviceId: 'acme-crm-getOldAddress', mockKind: 'output', mock: '${oldAddressMock}' },
  )).size, 0);
  // without a chosen mock no field at all
  assert.equal(sharedMockFields(specOf(
    { name: 'Adresse laden', serviceId: 'acme-crm-getAddress', mockKind: 'output' },
    { name: 'Adresse-laden', serviceId: 'acme-crm-getOldAddress' },
  )).size, 0);
});
