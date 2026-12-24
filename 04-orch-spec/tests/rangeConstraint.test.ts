// A range of a number: `Int :| (GreaterEqual[1] & LessEqual[12])`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { constraintArgs, constraintOf, constraintStart, emptyRange } from '../src/constraints';
import { checkTypes, fieldType, indexTypes, renderType } from '../src/scala';
import { typeShape } from '../src/scalaTypes';
import { CONSTRAINTS, type Field, type TypeDef } from '../src/types';

const between = CONSTRAINTS.find(c => c.id === 'between')!;
const RANGE = '(GreaterEqual[1] & LessEqual[12])';
const holder = (patch: Partial<Field>): TypeDef => ({ id: 't-in', name: 'In', kind: 'case',
  fields: [{ id: 'f', name: 'rateCount', type: 'Int', optional: true, ...patch }] } as TypeDef);

test('every template: what it writes is read again, and only by itself', () => {
  for (const t of CONSTRAINTS) {
    const expr = constraintOf(t, constraintStart(t));
    assert.deepEqual(constraintArgs(t, expr), constraintStart(t), t.id);
    assert.deepEqual(CONSTRAINTS.filter(x => x.for === t.for && constraintArgs(x, expr)).map(x => x.id), [t.id]);
  }
});

test('the range: both values, an empty one is the start value', () => {
  assert.equal(constraintOf(between, ['1', '12']), RANGE);
  assert.equal(constraintOf(between, ['', '']), '(GreaterEqual[1] & LessEqual[10])');
  assert.deepEqual(constraintArgs(between, RANGE), ['1', '12']);
  assert.deepEqual(constraintArgs(between, '(GreaterEqual[1]&LessEqual[12])'), ['1', '12']);
});

test('a regex with the letters of the placeholders stays as entered', () => {
  const match = CONSTRAINTS.find(c => c.id === 'match')!;
  assert.equal(constraintOf(match, ['N M $& X']), 'Match["N M $& X"]');
});

test('in the type and the class, and read from the code again', () => {
  const t = holder({ constraint: RANGE });
  const type = fieldType(t.fields![0], indexTypes([t]));
  assert.equal(type, `Option[Int :| ${RANGE}]`);
  assert.ok(renderType(t, indexTypes([t])).includes(`rateCount: ${type}`));
  assert.deepEqual(typeShape(type), { base: 'Int', optional: true, collection: false, map: false, constraint: RANGE });
});

test('a range nothing fits into is reported', () => {
  assert.deepEqual(emptyRange('(GreaterEqual[12] & LessEqual[1])'), ['12', '1']);
  assert.equal(emptyRange('(GreaterEqual[1] & LessEqual[1])'), null);
  assert.equal(emptyRange('GreaterEqual[1]'), null);
  const messages = (constraint: string) => checkTypes([holder({ constraint })]).filter(i => /kein Wert liegt/.test(i.message));
  assert.equal(messages('(GreaterEqual[12] & LessEqual[1])').length, 1);
  assert.equal(messages(RANGE).length, 0);
});
