// The projects of the studio (steps 6.8, 6.9) - without a browser: what the studio says of its reading of the repos,
// «Neu lesen», and the project as a filter of the lists.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePlatformConfig, PLATFORM_REFRESH_PATH } from '../src/platform/config';
import { filterProjects, inProjectFilter, projectFilterNow, setProjectFilter } from '../src/platform/projectFilter';
import { ofProject, specOf } from '../src/platform/collect';
import { projectOf } from '../src/platform/config';
import { lockedBy } from '../src/platform/lock';
import { sameProject, spellingIn } from '../src/platform/projectName';
import { refreshPlatformConfig } from '../src/platform/usePlatform';

test('the config names the last reading of the repos - a studio without discover has none', () => {
  const config = parsePlatformConfig({
    enabled: true, projects: [{ name: 'democompany-cards' }], studioSpec: { projects: ['democompany-cards'] },
    discovery: { readAt: '2026-12-18T15:00:00.000Z', problems: ['other.git: not read', '', 3], push: true },
  });
  assert.deepEqual(config.discovery, { readAt: '2026-12-18T15:00:00.000Z', problems: ['other.git: not read'], push: true });
  assert.deepEqual(parsePlatformConfig({ enabled: true, projects: [], discovery: {} }).discovery, { readAt: null, problems: [], push: false });
  assert.equal(parsePlatformConfig({ enabled: true, projects: [] }).discovery, undefined);
  assert.equal(parsePlatformConfig({ enabled: true, projects: [], discovery: 'x' }).discovery, undefined);
});

test('«Neu lesen» - a POST to the studio, the projects after it; or the text it refuses with', async () => {
  const seen: { url: string; method?: string }[] = [];
  const answer = (status: number, body: unknown) => (async (url: string, init?: RequestInit) => {
    seen.push({ url, method: init?.method });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  const ok = await refreshPlatformConfig(answer(200, { enabled: true, projects: [{ name: 'democompany-loans' }], discovery: { readAt: '2026-12-18T15:05:00.000Z', problems: [], push: false } }));
  assert.ok('ok' in ok);
  assert.deepEqual(ok.ok.projects.map(p => p.name), ['democompany-loans']);
  assert.deepEqual(seen, [{ url: PLATFORM_REFRESH_PATH, method: 'POST' }]);
  const refused = await refreshPlatformConfig(answer(403, { error: 'Dafür braucht es die Rolle «spec.edit».' }));
  assert.deepEqual(refused, { error: 'Dafür braucht es die Rolle «spec.edit».' });
});

test('the filter by project - its entries only; none: all', () => {
  assert.ok(inProjectFilter(undefined, 'democompany-cards'));
  assert.ok(inProjectFilter(undefined, undefined));
  assert.ok(inProjectFilter('democompany-cards', 'democompany-cards'));
  assert.ok(inProjectFilter('democompany-cards', ' democompany-cards '));
  assert.ok(!inProjectFilter('democompany-cards', 'democompany-customer'));
  // an entry without a project shows without the filter only
  assert.ok(!inProjectFilter('democompany-cards', undefined));
  assert.ok(!inProjectFilter('democompany-cards', ' '));
});

test('the projects offered as filter - by name with their entries, those of the studio also without any, one spelling each', () => {
  const names = ['acme-crm', 'acme-accountsNeo', undefined, 'acme-crm', ' '];
  assert.deepEqual(filterProjects(names, []), [{ name: 'acme-accountsNeo', n: 1 }, { name: 'acme-crm', n: 2 }]);
  assert.deepEqual(filterProjects(names, ['acme-accountsneo']), filterProjects(names, []));
  assert.deepEqual(filterProjects(names, ['acme-loans', 'acme-crm']).map(p => [p.name, p.n]), [['acme-accountsNeo', 1], ['acme-crm', 2], ['acme-loans', 0]]);
  assert.deepEqual(filterProjects([], []), []);
});

test('setting and clearing the filter - outside of React, without a session storage', () => {
  setProjectFilter(' democompany-cards ');
  assert.equal(projectFilterNow(), 'democompany-cards');
  setProjectFilter('');
  assert.equal(projectFilterNow(), undefined);
  setProjectFilter('democompany-customer');
  setProjectFilter(undefined);
  assert.equal(projectFilterNow(), undefined);
});

test('the studio writes the project in lower case, the spec as the company does - the same project everywhere', () => {
  assert.ok(sameProject('acme-accountsneo', 'acme-accountsNeo'));
  assert.ok(sameProject(' acme-accountsNeo ', 'acme-accountsneo'));
  assert.ok(!sameProject('acme-accountsneo', 'acme-crm'));
  assert.ok(!sameProject('', ''));
  assert.ok(!sameProject(undefined, 'x'));
  // the filter by the project of the studio shows the entries of the spec
  assert.ok(inProjectFilter('acme-accountsneo', 'acme-accountsNeo'));
  // a new process or orchestration is named as in the spec
  assert.equal(spellingIn('acme-accountsneo', ['acme-crm', 'acme-accountsNeo']), 'acme-accountsNeo');
  assert.equal(spellingIn('acme-loans', ['acme-crm']), 'acme-loans');
  // the buttons of the runs, the lock of a run
  const config = parsePlatformConfig({ enabled: true, projects: [{ name: 'acme-accountsneo' }] });
  assert.equal(projectOf(config, ['acme-accountsNeo'])?.name, 'acme-accountsneo');
  assert.ok(lockedBy('acme-accountsneo', 'acme-accountsNeo'));
  // the files of a run, and what the lock of the studio holds: the entries of the project as the spec writes it
  const files = [
    { path: 'config/model.json', text: '{}' },
    { path: 'services/accounts.json', text: JSON.stringify({ project: 'acme-accountsNeo', title: 'Konten' }) },
    { path: 'services/crm.json', text: JSON.stringify({ project: 'acme-crm', title: 'CRM' }) },
  ];
  assert.deepEqual(specOf(files, 'acme-accountsneo').map(f => f.path).filter(p => p.startsWith('services/')), ['services/accounts.json']);
  assert.ok(ofProject(files, 'acme-accountsneo')('services/accounts.json'));
  assert.ok(!ofProject(files, 'acme-accountsneo')('services/crm.json'));
});
