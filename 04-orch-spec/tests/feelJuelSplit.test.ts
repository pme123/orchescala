// `split(x, "/")` and an index from the end in Camunda 7 (JUEL): Java's split, and
// `split(x, "/")[-1]` as what follows the last separator - a Java array has no size().
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feelToJuel } from '../src/feelJuel';
import { juelToFeel } from '../src/juelFeel';

const juel = (body: string) => feelToJuel(body, { target: { type: 'string', optional: false } } as never) as { ok: boolean; juel?: string; reason?: string };

test('split(x, "/")[-1] is what follows the last separator', () => {
  assert.equal(juel('split(docLink, "/")[-1]').juel, 'docLink.substring(docLink.lastIndexOf("/") + 1)');
  assert.equal(juel('split(docLink, "::")[-1]').juel, 'docLink.substring(docLink.lastIndexOf("::") + 2)');
});

test('split with an index from the start is Java\'s split - FEEL counts from 1', () => {
  assert.equal(juel('split(docLink, "/")[1]').juel, 'docLink.split("/", -1)[0]');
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


const back = (juel: string) => (juelToFeel(juel) as { ok: boolean; feel?: string; reason?: string });

test('back from JUEL: what the export writes comes back as the FEEL it was', () => {
  assert.equal(back('docLink.substring(docLink.lastIndexOf("/") + 1)').feel, 'split(docLink, "/")[-1]');
  assert.equal(back('execution.getVariable("docLink").substring(execution.getVariable("docLink").lastIndexOf("/") + 1)').feel, 'split(docLink, "/")[-1]');
  assert.equal(back('docLink.substring(docLink.lastIndexOf("::") + 2)').feel, 'split(docLink, "::")[-1]');
  assert.equal(back('docLink.split("/", -1)[0]').feel, 'split(docLink, "/")[1]');
  // without the limit Java drops the empty parts at the end - FEEL keeps them
  assert.equal(back('docLink.split("/")[0]').ok, false);
  assert.equal(back('items[items.size() - 1]').feel, 'items[-1]');
  assert.equal(back('items[items.size() - 2]').feel, 'items[-2]');
});

test('back from JUEL: a lastIndexOf of something else has no counterpart', () => {
  assert.equal(back('docLink.lastIndexOf("/")').ok, false);
  assert.equal(back('other.substring(docLink.lastIndexOf("/") + 1)').ok, false);
  assert.equal(back('docLink.substring(docLink.lastIndexOf("/") + 2)').ok, false);
});

test('round trip: FEEL → JUEL → FEEL', () => {
  for (const feel of ['split(docLink, "/")[-1]', 'split(docLink, "/")[1]', 'items[-1]']) {
    const j = juel(feel);
    assert.ok(j.ok, feel);
    assert.equal(back(j.juel!).feel, feel, j.juel);
  }
});
