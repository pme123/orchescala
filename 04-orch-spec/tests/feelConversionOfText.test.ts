// `number(body[1].id)`: a text of the answer read as a number (or a date). What the text holds is
// not known - the check has only an example for it («text»), so it gives no verdict there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkFeel, type VarNode } from '../src/feel';

const text = (name: string): VarNode => ({ name, type: 'string', label: 'String', source: 'Antwort' });
const body: VarNode = {
  name: 'body', type: 'list', label: 'Seq[Payment]', source: 'Antwort',
  children: [text('id'), { name: 'customer', type: 'context', label: 'Customer', source: 'Antwort', children: [text('id')] }],
};
const vars = [body, text('t')];
const long = { accepts: ['number' as const], label: 'Long', kind: 'scalar' as const };
const issues = (expr: string) => checkFeel(expr, vars, long).issues.map(i => i.text);

test('a text variable read as a number: no error - not about the result either', () => {
  assert.deepEqual(issues('= number(body[1].id)'), []);
  assert.deepEqual(issues('= number(body[1].customer.id)'), []);
  assert.deepEqual(issues('= number(t)'), []);
});

test('so with date, time, date and time, duration', () => {
  for (const fn of ['date', 'time', 'date and time', 'duration']) assert.deepEqual(checkFeel(`= ${fn}(t)`, vars).issues, [], fn);
});

test('still an error: a text written out, a field that is not there, a text in a sum', () => {
  assert.match(issues('= number("abc")')[0], /Typen passen nicht zusammen/);
  assert.match(issues('= number(body[1].nope)')[0], /gibt es nicht/);
  assert.match(issues('= t + 1')[0], /Typen passen nicht zusammen/);
});
