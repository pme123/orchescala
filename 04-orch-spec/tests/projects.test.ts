// The projects as the way in (step 6.9) - without a browser: what the studio says of its reading of the repos,
// «Neu lesen», and which entries of a list show while a project is open.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePlatformConfig, PLATFORM_REFRESH_PATH } from '../src/platform/config';
import { ofOpenProject, openProjectNow, setOpenProject } from '../src/platform/openProject';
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

test('an open project - the lists show its entries only; none open: all', () => {
  assert.ok(ofOpenProject(undefined, 'democompany-cards'));
  assert.ok(ofOpenProject(undefined, undefined));
  assert.ok(ofOpenProject('democompany-cards', 'democompany-cards'));
  assert.ok(ofOpenProject('democompany-cards', ' democompany-cards '));
  assert.ok(!ofOpenProject('democompany-cards', 'democompany-customer'));
  // a spec without a project belongs to none - not to the open one
  assert.ok(!ofOpenProject('democompany-cards', undefined));
  assert.ok(!ofOpenProject('democompany-cards', ''));
});

test('opening and closing a project - outside of React, without a session storage', () => {
  setOpenProject(' democompany-cards ');
  assert.equal(openProjectNow(), 'democompany-cards');
  setOpenProject('');
  assert.equal(openProjectNow(), undefined);
  setOpenProject('democompany-customer');
  setOpenProject(undefined);
  assert.equal(openProjectNow(), undefined);
});
