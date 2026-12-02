// The log of a failed step in the dialog of the run: the colours of the terminal and the addresses as links.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ansiParts, logParts } from '../src/platform/logText';

const ESC = '\u001b';

test('the colours of the terminal become parts - no escape sequence is left as text', () => {
  const log = `10:04 ERROR: ${ESC}[31m**** Scenario 'A' FAILED ******${ESC}[0m\n${ESC}[35mScenarios with Level WARN:${ESC}[0m\n- A`;
  assert.deepEqual(ansiParts(log), [
    { text: '10:04 ERROR: ' },
    { text: "**** Scenario 'A' FAILED ******", color: 'red' },
    { text: '\n' },
    { text: 'Scenarios with Level WARN:', color: 'magenta' },
    { text: '\n- A' },
  ]);
  assert.equal(ansiParts(log).map(p => p.text).join('').includes('['), false);
});

test('bold, the bright colours, a reset without a number - and what is no style is dropped', () => {
  assert.deepEqual(ansiParts(`${ESC}[1;92mok${ESC}[22m still green${ESC}[m plain`), [
    { text: 'ok', color: 'green', bold: true },
    { text: ' still green', color: 'green' },
    { text: ' plain' },
  ]);
  // black and white are the text colour of the dialog; 39 is the default colour
  assert.deepEqual(ansiParts(`${ESC}[31mred${ESC}[37mwhite${ESC}[33myellow${ESC}[39mdefault`), [
    { text: 'red', color: 'red' }, { text: 'white' }, { text: 'yellow', color: 'yellow' }, { text: 'default' },
  ]);
  // clear the screen (sbt), cursor up: no text, no style
  assert.deepEqual(ansiParts(`a${ESC}[0J${ESC}[2Ab`), [{ text: 'a' }, { text: 'b' }]);
  // 256 colours and RGB: the numbers after 38 are arguments, not the codes 5 and 31
  assert.deepEqual(ansiParts(`${ESC}[31mred${ESC}[38;5;31mstill red`), [{ text: 'red', color: 'red' }, { text: 'still red', color: 'red' }]);
  assert.deepEqual(ansiParts(''), []);
  assert.deepEqual(ansiParts('plain [info] text'), [{ text: 'plain [info] text' }]);
});

test('the addresses in the log are links - without the bracket or the full stop after them', () => {
  const cockpit = 'http://localhost:9999/operaton/app/cockpit/default/#/process-instance/529b5123-ee2f';
  assert.deepEqual(logParts(`started (check ${cockpit})\nForwarding to: http://localhost:8889/worker/a-b.`), [
    { text: 'started (check ' },
    { text: cockpit, href: cockpit },
    { text: ')\nForwarding to: ' },
    { text: 'http://localhost:8889/worker/a-b', href: 'http://localhost:8889/worker/a-b' },
    { text: '.' },
  ]);
  // inside a coloured part the link keeps the style of the part, and the colour ends the address
  assert.deepEqual(logParts(`${ESC}[32msee https://example.org/a?b=1${ESC}[0m now`), [
    { text: 'see ', color: 'green' },
    { text: 'https://example.org/a?b=1', color: 'green', href: 'https://example.org/a?b=1' },
    { text: ' now' },
  ]);
  // only http and https
  assert.deepEqual(logParts('javascript:alert(1) file:///etc/hosts ftp://x'), [{ text: 'javascript:alert(1) file:///etc/hosts ftp://x' }]);
});
