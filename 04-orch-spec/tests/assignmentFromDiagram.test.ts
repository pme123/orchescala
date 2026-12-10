// Who works on a user task: a variable the code puts into `candidateGroups` (`${unlockQmsRole}`)
// comes over in the reconciliation - the fixed text of the specification no longer wins over it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn, mergeSpec } from '../src/bpmn';
import type { ProcessSpec, Step } from '../src/types';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const bpmn = (groups: string | null, more = '') => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" id="d" targetNamespace="x">
  <bpmn:process id="acme-demo-unlockV1" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:userTask id="UnlockTask" name="Unlock"${groups == null ? '' : ` camunda:candidateGroups="${groups}"`}${more}><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing></bpmn:userTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="UnlockTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="UnlockTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const spec = (groups: string | null, more = ''): ProcessSpec => importBpmn(bpmn(groups, more), 'unlock').spec;
const task = (s: ProcessSpec): Step => s.steps.find(x => x.id === 'UnlockTask')!;
const withGroups = (s: ProcessSpec, groups: string): ProcessSpec =>
  ({ ...s, steps: s.steps.map(x => (x.id === 'UnlockTask' ? { ...x, candidateGroups: groups } : x)) });

test('the diagram sets a variable: it replaces the fixed groups of the specification', () => {
  const merged = mergeSpec(spec('${unlockQmsRole}'), withGroups(spec(null), '1234--QMS'), null, DEFAULT_MERGE_STATUS).spec;
  assert.equal(task(merged).candidateGroups, '= unlockQmsRole');
});

test('the diagram changed the groups since the last reconciliation: its value wins', () => {
  const base = spec('1234--QMS');
  const merged = mergeSpec(spec('${unlockQmsRole}'), base, base, DEFAULT_MERGE_STATUS).spec;
  assert.equal(task(merged).candidateGroups, '= unlockQmsRole');
});

test('the specification changed the groups, the diagram did not: the specification wins', () => {
  const base = spec('1234--QMS');
  const merged = mergeSpec(spec('1234--QMS'), withGroups(base, '= qmsRole'), base, DEFAULT_MERGE_STATUS).spec;
  assert.equal(task(merged).candidateGroups, '= qmsRole');
});

test('the diagram has no groups: those of the specification stay', () => {
  const merged = mergeSpec(spec(null), withGroups(spec(null), '= qmsRole'), null, DEFAULT_MERGE_STATUS).spec;
  assert.equal(task(merged).candidateGroups, '= qmsRole');
});

test('with «Mappings aus dem BPMN» the diagram wins - also where it did not change since the last time', () => {
  const base = spec('1234--QMS');
  const merged = mergeSpec(spec('1234--QMS'), withGroups(base, '= qmsRole'), base, { ...DEFAULT_MERGE_STATUS, mappingsFromBpmn: true }).spec;
  assert.equal(task(merged).candidateGroups, '1234--QMS');
});

test('the diagram took the groups out since the last time: those of the specification stay', () => {
  const base = spec('1234--QMS');
  const merged = mergeSpec(spec(null), withGroups(base, '= qmsRole'), base, DEFAULT_MERGE_STATUS).spec;
  assert.equal(task(merged).candidateGroups, '= qmsRole');
});

test('candidate users and the assignee follow the same rule', () => {
  const previous = spec(null);
  const step = task(previous);
  step.candidateUsers = 'demo';
  step.assignee = 'demo';
  const merged = mergeSpec(spec(null, ' camunda:candidateUsers="${reviewers}" camunda:assignee="${owner}"'), previous, null, DEFAULT_MERGE_STATUS).spec;
  assert.equal(task(merged).candidateUsers, '= reviewers');
  assert.equal(task(merged).assignee, '= owner');
});

test('both changed the groups since the last time: the diagram wins - the code is what runs', () => {
  const base = spec('1234--QMS');
  const merged = mergeSpec(spec('${unlockQmsRole}'), withGroups(base, '= qmsRole'), base, DEFAULT_MERGE_STATUS).spec;
  assert.equal(task(merged).candidateGroups, '= unlockQmsRole');
});
