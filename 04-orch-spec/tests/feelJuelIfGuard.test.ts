// `if a.b != null then a.b else "CH"` in JUEL: the condition already checks the path
// (`hasProp`, `isNull`) - the branch reads it without checking it again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feelToJuel } from '../src/feelJuel';
import { importExpression } from '../src/juelFeel';
import type { VarNode } from '../src/feel';

const address: VarNode = {
  name: 'existingAddress', type: 'context', label: 'Address', source: 'In',
  children: [{ name: 'country', type: 'string', label: 'Option[String]', source: 'In', optional: true }],
};
const juel = (feel: string, v: VarNode = address) =>
  (feelToJuel(feel, { vars: [v], ...(v.optional ? { optional: new Set([v.name]) } : {}) }) as { juel: string }).juel;
const CHECK = 'execution.getVariable("existingAddress") != null && execution.getVariable("existingAddress").hasProp("country") && !execution.getVariable("existingAddress").prop("country").isNull()';

test('the then-branch does not check again what the condition checked', () => {
  assert.equal(juel('if existingAddress.country != null then existingAddress.country else "CH"'),
    `(${CHECK} ? existingAddress.prop("country").stringValue() : "CH")`);
  // an optional variable: read from the execution, still checked only once
  assert.equal(juel('if existingAddress.country != null then existingAddress.country else "CH"', { ...address, optional: true }),
    `(${CHECK} ? execution.getVariable("existingAddress").prop("country").stringValue() : "CH")`);
});

test('`= null`: the else-branch is the one that knows the value is set', () => {
  assert.equal(juel('if existingAddress.country = null then "CH" else existingAddress.country'),
    `(!(${CHECK}) ? "CH" : existingAddress.prop("country").stringValue())`);
});

test('a branch reading another path still checks it', () => {
  const other: VarNode = { ...address, children: [...address.children!, { name: 'city', type: 'string', label: 'Option[String]', source: 'In', optional: true }] };
  assert.match(juel('if existingAddress.country != null then existingAddress.city else "CH"', other),
    /\? \(existingAddress\.hasProp\("city"\) && !existingAddress\.prop\("city"\)\.isNull\(\) \? existingAddress\.prop\("city"\)\.stringValue\(\) : null\) :/);
});

test('the short form reads back as the same FEEL', () => {
  const feel = 'if existingAddress.country != null then existingAddress.country else "CH"';
  assert.equal(importExpression(`\${${juel(feel)}}`), `= ${feel}`);
});

test('a name a branch can bind anew counts as unchecked', () => {
  // `item` is bound anew by a filter - the condition on an outer `item` does not check it in the branch
  const item: VarNode = { ...address, name: 'item' };
  assert.match(juel('if item.country != null then item.country else "CH"', item),
    /\? \(item\.hasProp\("country"\) && !item\.prop\("country"\)\.isNull\(\) \? item\.prop\("country"\)\.stringValue\(\) : null\) :/);
  // what binds other names has no JUEL counterpart at all - so nothing can be shadowed there
  for (const feel of [
    'if existingAddress.country != null then for existingAddress in [1] return existingAddress.country else "CH"',
    'if existingAddress.country != null then some existingAddress in [1] satisfies existingAddress.country = "CH" else false',
    'if existingAddress.country != null then every existingAddress in [1] satisfies existingAddress.country = "CH" else false',
    'if existingAddress.country != null then (function(existingAddress) existingAddress.country)(null) else "CH"',
  ]) assert.equal(feelToJuel(feel, { vars: [address] }).ok, false, `${feel} - once it translates, its names must be hidden like a context's`);
});

const ab: VarNode = { name: 'a', type: 'context', label: 'A', source: 'In', children: [
  { name: 'b', type: 'string', label: 'Option[String]', source: 'In', optional: true },
  { name: 'c', type: 'string', label: 'Option[String]', source: 'In', optional: true },
  { name: 'list', type: 'list', label: 'Seq', source: 'In' },
] };
const juelAb = (feel: string) => feelToJuel(feel, { vars: [ab] });

test('a context key with the name of a checked path: in the context the path is checked again', () => {
  const r = juelAb('if a.b != null then {a: {b: null}, x: a.b} else "CH"') as { juel: string };
  assert.match(r.juel, /\.prop\("x", \(a\.hasProp\("b"\) && !a\.prop\("b"\)\.isNull\(\) \? a\.prop\("b"\)\.stringValue\(\) : null\)\)/);
  // a context without that key still reads it directly
  const plain = juelAb('if a.b != null then {x: a.b} else "CH"') as { juel: string };
  assert.match(plain.juel, /\.prop\("x", a\.prop\("b"\)\.stringValue\(\)\)/);
});

test('`or` in the condition of `= null`: the else-branch knows every path set', () => {
  const r = juelAb('if a.b = null or a.c = null then "x" else a.b') as { juel: string };
  assert.match(r.juel, / : a\.prop\("b"\)\.stringValue\(\)\)$/);
});

test('a filter that reads another name than item has no JUEL counterpart - nothing to shadow', () => {
  assert.equal(juelAb('if a.b != null then a.list[a.b = 1] else null').ok, false);
});

test('blanks in a path: the branch is not recognised as checked - only a missed shortcut, still guarded', () => {
  const r = juelAb('if a . b != null then a.b else "CH"') as { juel: string };
  assert.match(r.juel, /\? \(a\.hasProp\("b"\) && !a\.prop\("b"\)\.isNull\(\) \? a\.prop\("b"\)\.stringValue\(\) : null\) :/);
});

test('the negations: `!= null or …` proves nothing for then, `= null and …` nothing for else', () => {
  const guarded = / \? \(a\.hasProp\("b"\) && !a\.prop\("b"\)\.isNull\(\) \? a\.prop\("b"\)\.stringValue\(\) : null\)/;
  // then: a.c may be the one that is set - a.b is checked again
  assert.match((juelAb('if a.b != null or a.c != null then a.b else "x"') as { juel: string }).juel, guarded);
  // else: only one of them need be set - a.b is checked again
  const r = (juelAb('if a.b = null and a.c = null then "x" else a.b') as { juel: string }).juel;
  assert.match(r, / : \(a\.hasProp\("b"\) && !a\.prop\("b"\)\.isNull\(\) \? a\.prop\("b"\)\.stringValue\(\) : null\)\)$/);
  // and the proving ones: `and` for then, `or` for else
  assert.match((juelAb('if a.b != null and a.c != null then a.b else "x"') as { juel: string }).juel, / \? a\.prop\("b"\)\.stringValue\(\) : "x"\)$/);
});

test('a nested if: the inner branch keeps what the outer condition checked - and only in its own branch', () => {
  // inner then: a.b checked by the outer condition, a.c by the inner one
  const r = (juelAb('if a.b != null then (if a.c != null then a.b + a.c else a.b) else "x"') as { juel: string }).juel;
  assert.doesNotMatch(r.split(' ? ').slice(1).join(' ? '), /a\.hasProp\("b"\) && !a\.prop\("b"\)\.isNull\(\) \? a\.prop\("b"\)\.stringValue\(\) : null/);
  // the outer else does not know a.b - it is checked there
  assert.match((juelAb('if a.b != null then "x" else (if a.c != null then a.b else "y")') as { juel: string }).juel,
    /\(a\.hasProp\("b"\) && !a\.prop\("b"\)\.isNull\(\) \? a\.prop\("b"\)\.stringValue\(\) : null\)/);
});

test('the checked paths do not leak between branches - an inner if in the outer else checks again', () => {
  const r = (juelAb('if a.b != null then a.b else (if a.c != null then a.b else "y")') as { juel: string }).juel;
  // then of the outer: direct; the inner then (in the outer else): guarded
  assert.match(r, /\? a\.prop\("b"\)\.stringValue\(\) : \(/);
  assert.match(r, /\? \(a\.hasProp\("b"\) && !a\.prop\("b"\)\.isNull\(\) \? a\.prop\("b"\)\.stringValue\(\) : null\) : "y"\)+$/);
});

test('an inner if that checks the same path again: after it the outer check still holds', () => {
  const r = (juelAb('if a.b != null then (if a.b != null then a.b else "y") + a.b else "x"') as { juel: string }).juel;
  // no guard for a.b anywhere after the outer condition - neither inside the inner if nor after it
  assert.doesNotMatch(r.slice(r.indexOf(' ? ')), /a\.hasProp\("b"\) && !a\.prop\("b"\)\.isNull\(\) \? a\.prop/);
  assert.match(r, /\) \+ a\.prop\("b"\)\.stringValue\(\) : "x"\)$/);
});

test('a context key hides a checked path by the variable it starts from - also a name with a dot', () => {
  const dotted: VarNode = { ...ab, name: 'my.addr' };
  const r = feelToJuel('if `my.addr`.b != null then {"my.addr": 1, x: `my.addr`.b} else "CH"', { vars: [dotted] }) as { ok: boolean; juel?: string };
  assert.equal(r.ok, true);
  // inside the context the path is checked again
  assert.match(r.juel!, /\.prop\("x", \(execution\.getVariable\("my\.addr"\)\.hasProp\("b"\)/);
});

test('a quoted context key and a backticked path: one name - the path is checked again in the context', () => {
  const spaced: VarNode = { ...ab, name: 'a b' };
  const r = feelToJuel('if `a b`.b != null then {"a b": 1, x: `a b`.b} else "CH"', { vars: [spaced] }) as { ok: boolean; juel?: string };
  assert.equal(r.ok, true);
  assert.match(r.juel!, /\.prop\("x", \(execution\.getVariable\("a b"\)\.hasProp\("b"\)/);
});

test('a checked a.b proves a and a.b - not a.b.c', () => {
  const deep: VarNode = { ...ab, children: [{ name: 'b', type: 'context', label: 'Option[B]', source: 'In', optional: true,
    children: [{ name: 'c', type: 'string', label: 'Option[String]', source: 'In', optional: true }] }] };
  const r = (feelToJuel('if a.b != null then a.b.c else "x"', { vars: [deep] }) as { juel: string }).juel;
  // c is checked in the branch, b not again
  assert.match(r, /\? \(a\.prop\("b"\)\.hasProp\("c"\) && !a\.prop\("b"\)\.prop\("c"\)\.isNull\(\) \? a\.prop\("b"\)\.prop\("c"\)\.stringValue\(\) : null\) : "x"\)$/);
});
