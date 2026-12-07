// A context with values that are read: in JUEL Spin sets it field by field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feelToJuel } from '../src/feelJuel.ts';
import { importExpression } from '../src/juelFeel.ts';

test('a context with a variable becomes a Spin node, field by field', () => {
  const r = feelToJuel('{street: street, city: "Bern"}');
  assert.ok(r.ok);
  assert.equal(r.juel, `JSON('{}').prop("street", street).prop("city", "Bern")`);
  assert.equal(r.built, true);
});

test('a context of fixed values stays the JSON text', () => {
  const r = feelToJuel('{city: "Bern"}');
  assert.ok(r.ok);
  assert.equal(r.juel, `JSON('{"city": "Bern"}')`);
  assert.equal(r.built, undefined);
});

test('a context inside a context', () => {
  const r = feelToJuel('{address: {street: street}, n: 1}');
  assert.ok(r.ok);
  assert.equal(r.juel, `JSON('{}').prop("address", JSON('{}').prop("street", street)).prop("n", 1)`);
});

test('a list with a variable still has no JUEL', () => {
  assert.equal(feelToJuel('[street]').ok, false);
});

test('the import reads the fields back as the context', () => {
  const r = feelToJuel('{street: street, "zip-code": zip}');
  assert.ok(r.ok);
  assert.equal(importExpression(`\${${r.juel}}`), '= {street: street, "zip-code": zip}');
});
