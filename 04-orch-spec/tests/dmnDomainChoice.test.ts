// DMN columns: a choice of the catalog (a domain enum without fields) is a simple value too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dmnIssues } from '../src/scala';
import type { Interaction, Model, TypeDef } from '../src/types';

test('DMN: a choice of the catalog is a simple value of a column', () => {
  const types = [{ id: 't-out', name: 'Out', kind: 'case', fields: [
    { id: 'f1', name: 'behavior', type: 'dom:acme.docs.domain.InfoDmn.Behavior' },
    { id: 'f2', name: 'nested', type: 'dom:acme.docs.domain.InfoDmn.Nested' },
  ] }] as TypeDef[];
  const model = { version: 1, services: [], domainTypes: [
    { id: 'acme.docs.domain.InfoDmn.Behavior', name: 'InfoDmn.Behavior', pkg: 'acme.docs.domain', kind: 'enum', values: ['always', 'never'] },
    { id: 'acme.docs.domain.InfoDmn.Nested', name: 'InfoDmn.Nested', pkg: 'acme.docs.domain', kind: 'case', fields: [{ name: 'a', type: 'String' }] },
  ] } as unknown as Model;
  const ia = { id: 'i', stepId: 's', kind: 'decision', name: 'InfoDmn', key: 'k', outTypeId: 't-out', decisionResult: 'singleResult' } as Interaction;
  const issues = dmnIssues(ia, types, model);
  assert.ok(!issues.some(m => m.includes('behavior')), issues.join(' / '));
  assert.ok(issues.some(m => m.includes('nested')), issues.join(' / '));
});
