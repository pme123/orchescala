// `split(x, "/")` and an index from the end in Camunda 7 (JUEL): Java's split, and
// `split(x, "/")[-1]` as what follows the last separator - a Java array has no size().
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feelToJuel } from '../src/feelJuel';


const juel = (body: string) => feelToJuel(body, { target: { type: 'string', optional: false } } as never) as { ok: boolean; juel?: string; reason?: string };

test('split(x, "/")[-1] is what follows the last separator', () => {
  assert.equal(juel('split(docLink, "/")[-1]').juel, 'docLink.substring(docLink.lastIndexOf("/") + 1)');
  assert.equal(juel('split(docLink, "::")[-1]').juel, 'docLink.substring(docLink.lastIndexOf("::") + 2)');
});

test('split with an index from the start is Java\'s split - FEEL counts from 1', () => {
  assert.equal(juel('split(docLink, "/")[1]').juel, 'docLink.split("/")[0]');
});

test('a list from the end: its size', () => {
  assert.equal(juel('items[-1]').juel, 'items[items.size() - 1]');
  assert.equal(juel('items[-2]').juel, 'items[items.size() - 2]');
});

test('what has no counterpart is reported - a regex separator, another index from the end of a split, 0', () => {
  assert.equal(juel('split(docLink, ".")[-1]').ok, false);
  assert.equal(juel('split(docLink, "/")[-2]').ok, false);
  assert.match(juel('items[0]').reason ?? '', /nicht 0/);
});
