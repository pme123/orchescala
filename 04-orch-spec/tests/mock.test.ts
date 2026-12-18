// The mock of a step points to a field in the InConfig (`getPoasMock`). If the
// BPMN reads a general variable (`_outputMock`), that field does not exist — the
// InConfig gets the field from the step name, the BPMN then reads that one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockField, mockFieldOf, mockRef } from '../src/bpmn';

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
