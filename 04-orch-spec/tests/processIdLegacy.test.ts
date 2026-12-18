// An old process ID («alter Name») keeps no naming convention - not even the three parts -
// and still has its project.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkProcessId, projectOfProcessId } from '../src/poolIds';
import { DOMParser } from 'linkedom';
import { importBpmn } from '../src/bpmn';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

test('a two-part ID is an error - unless it is an old name', () => {
  assert.equal(checkProcessId('acme-addresschange')?.level, 'error');
  assert.equal(checkProcessId('acme-addresschange', ['acme-savings'], true), null);
});

test('so the checkbox «alter Name» is offered for a two-part ID', () => {
  // offered where the convention does not fit, but the old name would
  const offer = (id: string) => !!checkProcessId(id, [], false) && !checkProcessId(id, [], true);
  assert.equal(offer('acme-addresschange'), true);
  assert.equal(offer('acme-savings-openSavingsV1'), false);
});

test('an old name still needs an ID', () => {
  assert.equal(checkProcessId('  ', [], true)?.level, 'error');
});

test('the project of an old name is still found', () => {
  // by convention
  assert.equal(projectOfProcessId('acme-savings-openSavingsV1'), 'acme-savings');
  // two parts: the whole ID is the project
  assert.equal(projectOfProcessId('acme-addresschange'), 'acme-addresschange');
  // a known project wins - also one with more parts
  assert.equal(projectOfProcessId('acme-core-banking-open-account', ['acme-core', 'acme-core-banking']), 'acme-core-banking');
  assert.equal(projectOfProcessId('acme-addresschange', ['acme-addresschange']), 'acme-addresschange');
  // otherwise the first two parts, as the BPMN import has it
  assert.equal(projectOfProcessId('acme-savings-open-account'), 'acme-savings');
});

test('renaming: neither convention nor a known project - the project the specification has stays', () => {
  assert.equal(projectOfProcessId('acme-foo-bar-baz', ['acme-savings'], 'acme-crm'), 'acme-crm');
  // a known project still wins over it, the convention too
  assert.equal(projectOfProcessId('acme-savings-bar-baz', ['acme-savings'], 'acme-crm'), 'acme-savings');
  assert.equal(projectOfProcessId('acme-cards-orderCardV1', [], 'acme-crm'), 'acme-cards');
  // an empty one does not count
  assert.equal(projectOfProcessId('acme-foo-bar', [], ' '), 'acme-foo');
});

test('an old name still has two parts - none empty, no blank', () => {
  for (const id of ['-', 'a', 'acme-', '-acme', 'acme--x', 'acme x-y', 'a/b-c', 'a.b-c', '"x-y', 'a-<b', 'acme-ä', '1acme-x', 'acme-_x', 'acme-2x']) assert.equal(checkProcessId(id, [], true)?.level, 'error', id);
  for (const id of ['acme-x', 'acme-x-old_Process1', 'Acme-X2']) assert.equal(checkProcessId(id, [], true), null, id);
  // no checkbox for what an old name would not fix either
  const offer = (id: string) => !!checkProcessId(id, [], false) && !checkProcessId(id, [], true);
  assert.equal(offer('a'), false);
});

test('renaming to a two-part old name without a known project: the specification keeps its project', () => {
  assert.equal(checkProcessId('acme-x', [], true), null);
  assert.equal(projectOfProcessId('acme-x', ['acme-savings'], 'acme-crm'), 'acme-crm');
  // a known one of that name is taken
  assert.equal(projectOfProcessId('acme-x', ['acme-x'], 'acme-crm'), 'acme-x');
});

test('renaming to another company: the project of the specification does not stay', () => {
  assert.equal(projectOfProcessId('globex-bar', [], 'acme-foo'), 'globex-bar');
  assert.equal(projectOfProcessId('globex-bar-baz-old', [], 'acme-foo'), 'globex-bar');
  // within the company it stays
  assert.equal(projectOfProcessId('acme-bar-old', [], 'acme-foo'), 'acme-foo');
});

test('an old two-part name ending like a version: the project is never one part', () => {
  assert.equal(projectOfProcessId('acme-fooV2'), 'acme-fooV2');
  assert.equal(projectOfProcessId('acme-fooV2', [], 'acme-crm'), 'acme-crm');
  assert.equal(projectOfProcessId('acme-savings-openSavingsV1'), 'acme-savings');
});

test('BPMN import of an old two-part ID ending like a version: project the whole ID, name from the diagram', () => {
  const xml = (id: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="x">
  <bpmn:process id="${id}" name="Foo prüfen" isExecutable="true">
    <bpmn:startEvent id="StartEvent"/>
  </bpmn:process>
</bpmn:definitions>`;
  const old = importBpmn(xml('acme-fooV2'), 'foo.bpmn').spec;
  assert.equal(old.project, 'acme-fooV2');
  assert.equal(old.name, 'Foo prüfen');
  // by convention as before
  const conv = importBpmn(xml('acme-savings-openSavingsV1'), 'open.bpmn').spec;
  assert.equal(conv.project, 'acme-savings');
  assert.equal(conv.name, 'openSavingsV1');
});

test('the company of a mixed-case old name is the same company', () => {
  assert.equal(checkProcessId('Acme-Projekt', [], true), null);
  assert.equal(projectOfProcessId('Acme-Projekt', [], 'acme-crm'), 'acme-crm');
  assert.equal(projectOfProcessId('Globex-Projekt', [], 'acme-crm'), 'Globex-Projekt');
});
