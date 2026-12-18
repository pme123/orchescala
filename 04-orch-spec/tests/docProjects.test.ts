// The projects to choose from: as orch-doc has them, then what only this app knows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectGroups, projectsOfDocs } from '../src/docProjects';

test('the projects of orch-doc in the order of its groups', () => {
  const docs = {
    groups: [{ name: 'customer', color: 'gray' }, { name: 'general', color: 'green' }],
    projects: [
      { name: 'acme-services', group: 'general', color: '#ffffcc', version: '', workerVersion: '0.2.0' },
      { name: 'acme-cards', group: 'customer', color: 'white', version: '0.1.0' }, { name: 'acme-x', group: 'gone' }, { group: 'general' },
    ],
  };
  const projects = projectsOfDocs(docs);
  assert.deepEqual(projects, [
    { name: 'acme-cards', group: 'customer', version: '0.1.0' },
    { name: 'acme-services', group: 'general', color: '#ffffcc', version: '0.2.0' },
    { name: 'acme-x', group: 'gone' },
  ]);
  assert.deepEqual(projectGroups(['acme-services', 'initech-crm'], [...projects, { name: 'acme-orchescala', group: 'general' }]).map(g => [g.label, g.projects.map(p => p.name)]),
    [['customer', ['acme-cards']], ['general', ['acme-services']], ['gone', ['acme-x']], ['Nicht in Orch Doc', ['initech-crm']]]);
});

test('without orch-doc: what the app knows, in its order; something else is no docs.json', () => {
  assert.deepEqual(projectGroups(['b-b', 'a-a'], []).map(g => [g.label, g.projects.map(p => p.name)]), [['Projekte', ['b-b', 'a-a']]]);
  assert.deepEqual(projectGroups([], []), []);
  for (const x of [null, {}, [], 'x', { projects: 'x' }]) assert.deepEqual(projectsOfDocs(x), []);
});
