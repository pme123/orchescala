// `not(x)` is exported to Camunda 7 as `!(x)` - read back it is `not(x)` again, without a pair more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importExpression } from '../src/juelFeel.ts';

test('JUEL `!(x)` becomes `not(x)` - no brackets more with every round trip', () => {
  assert.equal(importExpression('${!(validationOk)}'), '= not(validationOk)');
  assert.equal(importExpression('${!((validationOk))}'), '= not(validationOk)');
  assert.equal(importExpression('${!validationOk}'), '= not(validationOk)');
  // only a pair around the whole operand goes
  assert.equal(importExpression('${!(a == 1 || b == 2)}'), '= not(a = 1 or b = 2)');
});

test('FEEL → JUEL → FEEL: `not(x)` stays as it is, also several times', async () => {
  const { feelToJuel } = await import('../src/feelJuel.ts');
  let feel = '= not(validationOk)';
  for (let i = 0; i < 3; i++) {
    const j = feelToJuel(feel.replace(/^=\s*/, ''));
    assert.equal(j.ok, true);
    feel = importExpression(j.ok ? `\${${j.juel}}` : '');
    assert.equal(feel, '= not(validationOk)');
  }
});
