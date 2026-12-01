// A text with a line break joined with a value (`Deposit⏎CHF ${amount}` in the BPMN): JUEL has no
// `\n` in a text, so Camunda 7 gets it as a template again. A line break typed into the text of the
// FEEL expression is healed - it made the expression invalid and the export dropped the quotes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { engineExpression, escapeBreaks, feelToJuel } from '../src/feelJuel';
import { importExpression } from '../src/juelFeel';

const template = 'Deposit\nCHF ${rentalObject.prop("amount").value()}';

test('the import reads the template as a text with \\n joined with the value', () => {
  assert.equal(importExpression("Deposit\nCHF ${rentalObject.prop('amount').numberValue()}"),
    '= "Deposit\\nCHF " + string(rentalObject.amount)');
});

test('Camunda 7: a text with a line break is written as a template, not as a text in JUEL', () => {
  assert.deepEqual(engineExpression('= "Deposit\\nCHF " + string(rentalObject.amount)', 'c7'), { text: template });
  // and read again it is the same expression
  assert.equal(importExpression(template), '= "Deposit\\nCHF " + string(rentalObject.amount)');
  assert.deepEqual(engineExpression('= "line 1\\nline 2"', 'c7'), { text: 'line 1\nline 2' });
});

test('a line break typed into the text is healed - the quotes are not lost', () => {
  const typed = '= "Deposit\nCHF " + string(rentalObject.amount)';
  assert.equal(escapeBreaks(typed), '= "Deposit\\nCHF " + string(rentalObject.amount)');
  assert.deepEqual(engineExpression(typed, 'c7'), { text: template });
  assert.deepEqual(engineExpression(typed, 'c8'), { text: '="Deposit\\nCHF " + string(rentalObject.amount)' });
  // outside a text a line break is layout
  assert.equal(escapeBreaks('if a\nthen "x"\nelse "y \\" z"'), 'if a\nthen "x"\nelse "y \\" z"');
});

test('without a line break nothing changes - and a text that reads as an expression stays in JUEL', () => {
  assert.deepEqual(engineExpression('= "Deposit CHF " + string(rentalObject.amount)', 'c7'),
    { text: '${"Deposit CHF ".concat(rentalObject.prop("amount").value())}' });
  const r = feelToJuel('"a\\n${b} " + string(x)');
  assert.ok(r.ok && r.template === undefined);
});
