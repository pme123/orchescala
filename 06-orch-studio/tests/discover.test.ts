// Step 6.8: the studio finds the projects itself - every folder with a `PROJECT.conf` in the repos of
// the company, the rest from its template; a configured project of the same name wins.
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { memoryLog } from '../src/log.ts';
import { discoverProjects } from '../src/run/discover.ts';
import { exec } from '../src/run/exec.ts';
import { mergedProjects, parseConfig, parseProject, projectFromTemplate, projectsInRepo, type Discovery, type Project } from '../src/run/project.ts';
import { platformFromEnv } from '../src/run/setup.ts';
import { git, write } from './runFixture.ts';

const template = {
  gitHost: { kind: 'github', repo: 'democompany/company' },
  testUrl: 'http://localhost:8889/app/{name}/',
  releaseTag: '{name}-v{version}',
  commands: { deploy: '"$ORCH_DEMO_RUN/deploy.sh"', release: '"$ORCH_DEMO_RUN/release.sh"' },
};
const repo = { repo: 'git@github.com:democompany/company.git', path: 'projects' };
const discovery = (more: object = {}) => parseConfig({ discover: { repos: [repo], template, ...more } });

test('the template: {name} in its texts, name, repo and path from the folder - {version} stays for the release', () => {
  const p = projectFromTemplate({ template }, repo, 'democompany-cards', 'projects/democompany-cards') as Project;
  assert.equal(p.name, 'democompany-cards');
  assert.equal(p.repo, repo.repo);
  assert.equal(p.path, 'projects/democompany-cards');
  assert.equal(p.testUrl, 'http://localhost:8889/app/democompany-cards/');
  assert.equal(p.releaseTag, 'democompany-cards-v{version}');
  assert.equal(p.gitHost?.repo, 'democompany/company');
  assert.equal(p.commands.deploy, '"$ORCH_DEMO_RUN/deploy.sh"');
  // a repo with its own Git platform
  const other = projectFromTemplate({ template }, { ...repo, gitHost: { kind: 'github', repo: 'democompany/other' } }, 'x', 'projects/x') as Project;
  assert.equal(other.gitHost?.repo, 'democompany/other');
});

test('the configuration: projects, discover or both - a wrong template shows at the start', () => {
  const d = discovery();
  assert.ok(typeof d !== 'string', String(d));
  assert.deepEqual(d.projects, []);
  assert.equal(d.discovery?.branch, 'develop');
  assert.equal(d.discovery?.everyMinutes, 10);
  assert.match(String(parseConfig({})), /no list «projects» and no «discover»/);
  assert.match(String(parseConfig({ discover: { repos: [], template } })), /no list «repos»/);
  assert.match(String(parseConfig({ discover: { repos: [repo] } })), /no «template»/);
  // without deploy the template is no project
  assert.match(String(parseConfig({ discover: { repos: [repo], template: { commands: {} } } })), /template of «discover» with .*no command «deploy»/);
  assert.match(String(parseConfig({ discover: { repos: [{ ...repo, path: '../x' }], template } })), /leaves the repo/);
  assert.match(String(parseConfig({ discover: { repos: [repo], template, everyMinutes: 0 } })), /everyMinutes/);
  // the branch of the template
  assert.equal((parseConfig({ discover: { repos: [repo], template: { ...template, develop: 'main' } } }) as { discovery: Discovery }).discovery.branch, 'main');
});

test('the projects of a repo: each folder with a PROJECT.conf below the path, named as the folder', () => {
  const d = { template };
  const files = [
    'README.md',
    'projects/democompany-customer/PROJECT.conf',
    'projects/democompany-customer/build.sbt',
    'projects/democompany-cards/PROJECT.conf',
    'projects/Bad_Name/PROJECT.conf',
    'tools/helper/PROJECT.conf',
    'projects/democompany-cards/NOT-PROJECT.conf',
  ];
  const r = projectsInRepo(files, repo, d);
  assert.deepEqual(r.projects.map((p) => [p.name, p.path]), [['democompany-customer', 'projects/democompany-customer'], ['democompany-cards', 'projects/democompany-cards']]);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0], /projects\/Bad_Name: .*not lower case/);
  // left out by name - one without a place on the test environment
  assert.deepEqual(projectsInRepo(files, { ...repo, exclude: ['democompany-cards'] }, d).projects.map((p) => p.name), ['democompany-customer']);
  assert.match(String(parseConfig({ discover: { repos: [{ ...repo, exclude: 'x' }], template } })), /«exclude» .* no list of names/);
  // a repo that is a project itself: named as the repo
  const one = projectsInRepo(['PROJECT.conf'], { repo: 'git@github.com:democompany/democompany-loans.git', path: '' }, d);
  assert.deepEqual(one.projects.map((p) => [p.name, p.path]), [['democompany-loans', '']]);
});

test('a configured project wins over a found one of the same name', () => {
  const configured = parseProject({ name: 'democompany-customer', repo: repo.repo, path: 'projects/democompany-customer', testUrl: 'http://own', commands: { deploy: 'own' } }) as Project;
  const found = projectsInRepo(['projects/democompany-customer/PROJECT.conf', 'projects/democompany-cards/PROJECT.conf'], repo, { template }).projects;
  const all = mergedProjects([configured], found);
  assert.deepEqual(all.map((p) => [p.name, p.testUrl]), [['democompany-customer', 'http://own'], ['democompany-cards', 'http://localhost:8889/app/democompany-cards/']]);
});

/** A company repo (bare) with two projects on develop and one only on another branch. */
function companyRepo() {
  const root = mkdtempSync(join(tmpdir(), 'discover-'));
  const origin = join(root, 'company.git');
  const dev = join(root, 'dev');
  git(root, 'init', '-q', '--bare', '-b', 'develop', origin);
  git(root, 'init', '-q', '-b', 'develop', dev);
  write(join(dev, 'projects/democompany-customer/PROJECT.conf'), 'projectName = democompany-customer\n');
  write(join(dev, 'projects/democompany-cards/PROJECT.conf'), 'projectName = democompany-cards\n');
  git(dev, 'add', '-A');
  git(dev, 'commit', '-q', '-m', 'two projects');
  git(dev, 'remote', 'add', 'origin', origin);
  git(dev, 'push', '-q', 'origin', 'develop');
  git(dev, 'checkout', '-q', '-b', 'feature/loans');
  write(join(dev, 'projects/democompany-loans/PROJECT.conf'), 'projectName = democompany-loans\n');
  git(dev, 'add', '-A');
  git(dev, 'commit', '-q', '-m', 'a third, not on develop');
  git(dev, 'push', '-q', 'origin', 'feature/loans');
  return { root, origin, dev };
}

/** git as with `safe.bareRepository=explicit` in the git config of the host - a bare repository only when named */
const strictExec: typeof exec = (cmd, args, o) =>
  exec(cmd, args, { ...o, env: { ...o.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.bareRepository', GIT_CONFIG_VALUE_0: 'explicit' } });

test('discover: the projects of develop from a clone of its own - read again, a new one is there', async () => {
  const { root, origin, dev } = companyRepo();
  const d = parseConfig({ discover: { repos: [{ repo: origin, path: 'projects' }], template } });
  assert.ok(typeof d !== 'string' && d.discovery, String(d));
  const deps = { exec: strictExec, workspace: join(root, 'workspace'), log: memoryLog() };
  const first = await discoverProjects(deps, d.discovery);
  assert.deepEqual(first.projects.map((p) => p.name).sort(), ['democompany-cards', 'democompany-customer']);
  assert.deepEqual(first.problems, []);
  // the third reaches develop: read again, it is found
  git(dev, 'checkout', '-q', 'develop');
  git(dev, 'merge', '-q', 'feature/loans');
  git(dev, 'push', '-q', 'origin', 'develop');
  const second = await discoverProjects(deps, d.discovery);
  assert.deepEqual(second.projects.map((p) => p.name).sort(), ['democompany-cards', 'democompany-customer', 'democompany-loans']);
});

test('discover: a repo that cannot be read is a problem - the others still give their projects', async () => {
  const { root, origin } = companyRepo();
  const d = parseConfig({ discover: { repos: [{ repo: join(root, 'missing.git'), path: '' }, { repo: origin, path: 'projects' }], template } });
  assert.ok(typeof d !== 'string' && d.discovery, String(d));
  const r = await discoverProjects({ exec, workspace: join(root, 'workspace'), log: memoryLog() }, d.discovery);
  assert.deepEqual(r.projects.map((p) => p.name).sort(), ['democompany-cards', 'democompany-customer']);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /missing\.git: not read/);
  // a branch the repo has not
  const main = parseConfig({ discover: { repos: [{ repo: origin, path: '' }], template: { ...template, develop: 'main' } } });
  assert.ok(typeof main !== 'string' && main.discovery);
  const none = await discoverProjects({ exec, workspace: join(root, 'workspace2'), log: memoryLog() }, main.discovery);
  assert.deepEqual(none.projects, []);
  assert.match(none.problems[0], /no branch «main»/);
  // two repos of the same last name would share a clone: the second is not read
  const twin = parseConfig({ discover: { repos: [{ repo: origin, path: 'projects' }, { repo: join(root, 'other', 'company.git'), path: '' }], template } });
  assert.ok(typeof twin !== 'string' && twin.discovery);
  const clash = await discoverProjects({ exec, workspace: join(root, 'workspace3'), log: memoryLog() }, twin.discovery);
  assert.deepEqual(clash.projects.map((p) => p.name).sort(), ['democompany-cards', 'democompany-customer']);
  assert.match(clash.problems[0], /other\/company\.git: not read - .*company\.git has the same name «company»/);
  assert.deepEqual(clash.unread, [join(root, 'other', 'company.git')]);
});

test('the platform: configured and found projects, the configured one wins; refresh reads the repos again', async () => {
  const { root, origin, dev } = companyRepo();
  const file = join(root, 'projects.json');
  writeFileSync(file, JSON.stringify({
    projects: [{ name: 'democompany-customer', repo: origin, path: 'projects/democompany-customer', testUrl: 'http://own', commands: { deploy: 'own' } }],
    discover: { repos: [{ repo: origin, path: 'projects' }], template },
  }));
  const platform = await platformFromEnv({ STUDIO_PROJECTS: file, STUDIO_WORKSPACE: join(root, 'workspace') }, root, memoryLog());
  assert.ok(platform);
  assert.deepEqual(platform.projects.map((p) => [p.name, p.testUrl]), [['democompany-customer', 'http://own'], ['democompany-cards', 'http://localhost:8889/app/democompany-cards/']]);
  git(dev, 'checkout', '-q', 'develop');
  git(dev, 'merge', '-q', 'feature/loans');
  git(dev, 'push', '-q', 'origin', 'develop');
  assert.deepEqual(await platform.refresh?.(), []);
  assert.deepEqual(platform.projects.map((p) => p.name), ['democompany-customer', 'democompany-cards', 'democompany-loans']);
  // what orch-spec shows: when they were read, and what went wrong - and whether a push reads them (no secret: no)
  assert.deepEqual(platform.discovery?.last()?.problems, []);
  assert.match(platform.discovery?.last()?.at ?? '', /^\d{4}-\d\d-\d\dT/);
  assert.equal(platform.discovery?.pushSecret(), undefined);
  // a push while a reading is under way: that one may have fetched before it - one more follows, for all who
  // ask meanwhile; never two fetches into the clone at once
  const under = platform.refresh?.();
  const asked = [platform.refresh?.(), platform.refresh?.()];
  assert.notEqual(asked[0], under);
  assert.equal(asked[0], asked[1]);
  const order: string[] = [];
  await Promise.all([under?.then(() => {
    order.push('under way');
    // the first reading is done, the second has not begun to fetch: what is pushed now is in it
    git(dev, 'checkout', '-q', '-b', 'late');
    write(join(dev, 'projects/democompany-late/PROJECT.conf'), 'projectName = democompany-late\n');
    git(dev, 'add', '-A');
    git(dev, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'late');
    git(dev, 'push', '-q', 'origin', 'late:develop');
  }), asked[0]?.then(() => order.push('after it'))]);
  assert.deepEqual(order, ['under way', 'after it']);
  assert.ok(platform.projects.some((p) => p.name === 'democompany-late'));
  // the repo cannot be read for a moment: its projects stay as found the last time
  renameSync(origin, `${origin}.away`);
  const problems = await platform.refresh?.();
  assert.match(problems?.[0] ?? '', /company\.git: not read/);
  assert.deepEqual(platform.projects.map((p) => p.name), ['democompany-customer', 'democompany-cards', 'democompany-late', 'democompany-loans']);
  renameSync(`${origin}.away`, origin);
  // without discover: the projects as configured, nothing to refresh
  writeFileSync(file, JSON.stringify({ projects: [{ name: 'app', repo: origin, path: '', commands: { deploy: 'd' } }] }));
  const plain = await platformFromEnv({ STUDIO_PROJECTS: file, STUDIO_WORKSPACE: join(root, 'workspace') }, root, memoryLog());
  assert.deepEqual(plain?.projects.map((p) => p.name), ['app']);
  assert.equal(plain?.refresh, undefined);
  assert.equal(plain?.discovery, undefined);
});
