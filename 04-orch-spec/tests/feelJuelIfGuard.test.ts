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
