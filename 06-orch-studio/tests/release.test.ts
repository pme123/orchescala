// «Freigeben» as a library (E28, step 6.4) - with real git against the bare repo of runFixture.ts; the
// command `publish` of the project behaves like `./helper.scala publish x.y.z`: version, tag, master, the
// next version. The Git platform is the fake of the fixture: it knows how the pull request of the work stands.
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../src/run/cli.ts';
import { gitHub, type GitHost } from '../src/run/gitHost.ts';
import { parseProject, releaseTag, type Project } from '../src/run/project.ts';
import { RELEASE_STEPS, startRelease } from '../src/run/releaseRun.ts';
import type { DocsLoad } from '../src/docs.ts';
import { readJson, writeJson, type RunStatus, type Work } from '../src/run/status.ts';
import { continueRun, handOver, previewTest, runStatus, startTest } from '../src/run/testRun.ts';
import { BRANCH, fixture, git, ok, RE, write } from './runFixture.ts';

const round = (f: ReturnType<typeof fixture>, name: string, model: string, work?: string) =>
  startTest(f.deps, f.project, { specDir: f.spec(name, model), work, summary: name, author: RE });
const states = (s: RunStatus) => s.steps.map((step) => step.state);
const has = (repo: string, ref: string) => {
  try {
    git(repo, 'rev-parse', '--verify', '--quiet', ref);
    return true;
  } catch {
    return false;
  }
};

test('«Freigeben» - the merged work becomes the release: tagged, on master, the versions of its rounds removed, the work closed', async () => {
  const f = fixture();
  try {
    assert.equal(await startRelease(f.deps, f.project), 'Das Projekt «app» hat keine offene Arbeit.');
    ok(await round(f, 'one', '{"v":2}\n', 'filiale'));
    f.clock.t += 3600_000;
    ok(await round(f, 'two', '{"v":3}\n'));
    assert.equal(await startRelease(f.deps, f.project), 'Die Arbeit «filiale» ist noch nicht übergeben – zuerst «Übergeben».');
    await handOver(f.deps, f.project);

    // the pull request waits for its review: the run ends - it does not wait, and the spec is free
    const early = ok(await startRelease(f.deps, f.project, { author: RE }));
    assert.deepEqual([early.kind, early.state, early.step, early.waitingFor], ['release', 'error', null, null]);
    assert.deepEqual(early.steps.map((s) => s.name), [...RELEASE_STEPS]);
    assert.deepEqual(states(early), ['failed', 'pending', 'pending', 'pending', 'pending', 'pending']);
    assert.deepEqual(early.error, { step: 'Übergeben und gemergt?', message: 'Der Pull Request wartet auf Review: https://github.com/democompany/company/pull/14', log: '', conflicts: [] });
    assert.deepEqual(f.merged, []);
    assert.equal(typeof (await previewTest(f.deps, f.project, [{ path: 'config/model.json', text: '{"v":3}\n' }])), 'object');

    // development merges it - «Freigeben» again
    f.mergeWork();
    f.clock.t += 3600_000;
    const done = ok(await startRelease(f.deps, f.project, { author: RE }));
    assert.deepEqual([done.state, done.error, done.version, done.tag, done.startedBy], ['ok', null, '0.1.0', 'v0.1.0', 're@democompany.ch']);
    assert.deepEqual(states(done), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    assert.deepEqual([done.removed, done.warnings], [['0.1.0-20261118-0900', '0.1.0-20261118-1000'], []]);
    assert.deepEqual(done.pullRequest, { url: 'https://github.com/democompany/company/pull/14', number: 14, merged: true });
    assert.deepEqual(f.calls().slice(-3), ['publish 0.1.0 v0.1.0 master-pr=', 'cleanup 0.1.0-20261118-0900', 'cleanup 0.1.0-20261118-1000']);
    // on the Git platform: the tag is the release with the spec of the work, master has it, develop the next version
    assert.equal(git(f.origin, 'show', 'v0.1.0:projects/app/project/ProjectDef.scala'), 'object ProjectDef {\n  val version = "0.1.0"\n}');
    assert.equal(git(f.origin, 'show', 'v0.1.0:projects/app/spec/config/model.json'), '{"v":3}');
    assert.equal(git(f.origin, 'rev-parse', 'master'), git(f.origin, 'rev-parse', 'v0.1.0^{commit}'));
    assert.match(git(f.origin, 'show', 'develop:projects/app/project/ProjectDef.scala'), /0\.2\.0-SNAPSHOT/);
    assert.equal(git(f.origin, 'log', '-1', '--format=%cn / %s', 'v0.1.0^{commit}'), 'Orch Studio / Released Version 0.1.0');
    // the work is closed: its branch is gone, the next «Auf Testumgebung» names a new work
    assert.equal(has(f.origin, `refs/heads/${BRANCH}`), false);
    assert.equal(existsSync(f.p.work), false);
    assert.equal(runStatus(f.deps, f.project)?.state, 'ok');
    assert.equal(await round(f, 'three', '{"v":4}\n'), 'Der erste Lauf einer Arbeit braucht ihren Namen.');
    f.clock.t += 3600_000;
    const next = ok(await round(f, 'three', '{"v":4}\n', 'beratung'));
    assert.deepEqual([next.state, next.workBranch], ['ok', 'orch-spec/app/beratung']);
    assert.match(next.version ?? '', /^0\.2\.0-20261118-12\d\d$/);
    assert.ok(done.steps.every((s) => typeof s.durationMs === 'number'));
    assert.ok(f.log.lines.some((l) => l === 'INFO app 20261118-1100 - ok: released 0.1.0 (v0.1.0)'));
  } finally {
    f.done();
  }
});

test('a round after the hand-over is not released - «Übergeben» again; a run that waits and a missing Git platform refuse', async () => {
  const f = fixture();
  try {
    ok(await round(f, 'one', '{"v":2}\n', 'filiale'));
    await handOver(f.deps, f.project);
    f.mergeWork();
    f.clock.t += 3600_000;
    ok(await round(f, 'two', '{"v":3}\n'));
    const late = ok(await startRelease(f.deps, f.project));
    assert.deepEqual([late.state, late.error?.step], ['error', 'Übergeben und gemergt?']);
    assert.equal(late.error?.message, `Der Arbeits-Branch «${BRANCH}» hat Runden nach dem Übergeben – nochmals «Übergeben», dann «Freigeben».`);
    assert.deepEqual(f.calls().filter((c) => c.startsWith('publish')), []);
    // the version of the round is still known for the cleanup - its status was written over
    assert.deepEqual(readJson<Work>(f.p.work)?.versions, ['0.1.0-20261118-0900', '0.1.0-20261118-1000']);

    assert.equal(await startRelease({ ...f.deps, gitHost: () => 'Das Studio hat kein Token für die Git-Plattform (STUDIO_GIT_TOKEN).' }, f.project), 'Das Studio hat kein Token für die Git-Plattform (STUDIO_GIT_TOKEN).');
    // a pull request that was closed without a merge
    const closed: GitHost = { ...f.host, get: async (n) => ({ ...(await f.host.get(n)), open: false, merged: false }) };
    assert.match(ok(await startRelease({ ...f.deps, gitHost: () => closed }, f.project)).error?.message ?? '', /wurde geschlossen, ohne gemergt zu sein/);
    const down: GitHost = { ...f.host, get: async () => { throw new Error('GitHub GET /pulls/14: 503 Service Unavailable'); } };
    assert.equal(ok(await startRelease({ ...f.deps, gitHost: () => down }, f.project)).error?.message, 'Der Pull Request https://github.com/democompany/company/pull/14 lässt sich nicht lesen: GitHub GET /pulls/14: 503 Service Unavailable');

    // a run of «Auf Testumgebung» that waits holds the project
    f.clock.t += 3600_000;
    const waiting = ok(await round(f, 'broken', '{"broken":true}\n'));
    assert.equal(waiting.state, 'waiting');
    assert.equal(await startRelease(f.deps, f.project), `Das Projekt «app» hat den Lauf ${waiting.runId} offen – zuerst fortsetzen oder abbrechen.`);
  } finally {
    f.done();
  }
});

test('autoMerge - step 1 merges the pull request; a release that fails ends with error and starts again; what cleanup cannot remove is a warning', async () => {
  const f = fixture({ autoMerge: true });
  try {
    ok(await round(f, 'one', '{"v":2}\n', 'filiale'));
    // handed over without the merge: the pull request is open
    await handOver({ ...f.deps, gitHost: () => ({ ...f.host, merge: async () => { throw new Error('405'); } }) }, f.project);
    assert.deepEqual(f.merged, []);

    writeFileSync(join(f.root, 'fail-publish'), '');
    const failed = ok(await startRelease(f.deps, f.project));
    assert.deepEqual(f.merged, [14]);
    assert.deepEqual([failed.state, states(failed)], ['error', ['ok', 'ok', 'failed', 'pending', 'pending', 'pending']]);
    assert.deepEqual(failed.error, { step: 'Release', message: 'Das Release 0.1.0 ist gescheitert (Exit 1).', log: 'error: no repository', conflicts: [] });
    assert.deepEqual([failed.version, failed.tag, failed.pullRequest?.merged], [null, null, true]);
    assert.equal(has(f.origin, 'refs/tags/v0.1.0'), false);
    // nothing is closed, the work is still there - and takes no «Fortsetzen»: the run ended
    assert.equal(readJson<Work>(f.p.work)?.released, undefined);
    assert.equal(await continueRun(f.deps, f.project), 'Das Projekt «app» hat keinen Lauf, der wartet.');

    rmSync(join(f.root, 'fail-publish'));
    writeFileSync(join(f.root, 'fail-cleanup'), '');
    f.clock.t += 3600_000;
    const done = ok(await startRelease(f.deps, f.project));
    assert.deepEqual([done.state, done.version, done.removed], ['ok', '0.1.0', []]);
    assert.deepEqual(done.warnings, ['Diese Version liess sich nicht löschen: 0.1.0-20261118-0900.']);
    assert.deepEqual(f.merged, [14]);
    assert.equal(existsSync(f.p.work), false);
    assert.ok(f.log.lines.some((l) => l.endsWith('ok: released 0.1.0 (v0.1.0) with 1 warning(s)')));
  } finally {
    f.done();
  }
});

test('a «publish» that fails after its tag is out is not released again - development finishes it, then «Freigeben» goes on; a tag left in the clone only is no obstacle', async () => {
  const f = fixture();
  try {
    ok(await round(f, 'one', '{"v":2}\n', 'filiale'));
    await handOver(f.deps, f.project);
    f.mergeWork();
    const publishes = () => f.calls().filter((c) => c.startsWith('publish ')).length;

    // the tag is made, its push fails: nothing is out
    writeFileSync(join(f.root, 'fail-publish-push'), '');
    const first = ok(await startRelease(f.deps, f.project));
    assert.deepEqual([first.state, first.error?.message], ['error', 'Das Release 0.1.0 ist gescheitert (Exit 1).']);
    assert.deepEqual([has(f.origin, 'refs/tags/v0.1.0'), has(f.p.repo, 'refs/tags/v0.1.0')], [false, true]);

    // again - the tag in the clone is no obstacle; now the tag gets out and the command fails after it
    rmSync(join(f.root, 'fail-publish-push'));
    writeFileSync(join(f.root, 'fail-publish-tagged'), '');
    f.clock.t += 3600_000;
    const half = (missing: string) => `Das Release 0.1.0 ist getaggt (v0.1.0), sein Kommando «publish» ist danach aber gescheitert${missing}. `
      + 'Die Entwicklung schliesst es ab (das Release und die nächste Version auf «develop», das Release auf «master») – dann nochmals «Freigeben».';
    const tagged = ok(await startRelease(f.deps, f.project));
    assert.deepEqual([tagged.state, tagged.error?.step, tagged.error?.message], ['error', 'Release', half('')]);
    assert.match(tagged.error?.log ?? '', /error: master is protected/);
    assert.equal(has(f.origin, 'refs/tags/v0.1.0'), true);
    assert.deepEqual([readJson<Work>(f.p.work)?.released, publishes()], [undefined, 2]);

    // again, the cause fixed: the version is not published a second time - and the work is not stuck behind its own tag
    rmSync(join(f.root, 'fail-publish-tagged'));
    f.clock.t += 3600_000;
    const again = ok(await startRelease(f.deps, f.project));
    assert.deepEqual([again.state, states(again), again.error?.message],
      ['error', ['ok', 'ok', 'failed', 'pending', 'pending', 'pending'], half(': «develop» und «master» haben das Release nicht')]);
    assert.equal(publishes(), 2);

    // development finishes the release: develop gets it and the next version, then master - «Freigeben» goes on
    git(f.dev, 'fetch', '-q', '--tags', 'origin');
    git(f.dev, 'checkout', '-q', '-B', 'develop', 'origin/develop');
    git(f.dev, 'merge', '-q', '--ff-only', 'v0.1.0');
    write(join(f.dev, 'projects/app/project/ProjectDef.scala'), 'object ProjectDef {\n  val version = "0.2.0-SNAPSHOT"\n}\n');
    git(f.dev, 'commit', '-q', '-am', 'Init new Version 0.2.0-SNAPSHOT');
    git(f.dev, 'push', '-q', 'origin', 'develop');
    // develop alone is not the release: master has to have it too
    f.clock.t += 3600_000;
    const noMaster = ok(await startRelease(f.deps, f.project));
    assert.deepEqual([noMaster.state, noMaster.error?.message], ['error', half(': «master» hat das Release nicht')]);
    assert.deepEqual([readJson<Work>(f.p.work)?.released, publishes()], [undefined, 2]);
    git(f.dev, 'push', '-q', 'origin', 'v0.1.0^{commit}:refs/heads/master');
    f.clock.t += 3600_000;
    const done = ok(await startRelease(f.deps, f.project));
    assert.deepEqual([done.state, done.version, done.tag, done.removed], ['ok', '0.1.0', 'v0.1.0', ['0.1.0-20261118-0900']]);
    assert.deepEqual(states(done), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    assert.equal(publishes(), 2);
    assert.equal(existsSync(f.p.work), false);
    assert.equal(has(f.origin, `refs/heads/${BRANCH}`), false);
  } finally {
    f.done();
  }
});

test('without a command «cleanup» the versions stay and the status says so; a version that has its tag is not released again', async () => {
  const f = fixture();
  try {
    const project: Project = { ...f.project, commands: { ...f.project.commands, cleanup: undefined } };
    ok(await startTest(f.deps, project, { specDir: f.spec('one', '{"v":2}\n'), work: 'filiale' }));
    await handOver(f.deps, project);
    f.mergeWork();
    // someone released 0.1.0 by hand and left the version of develop as it was
    git(f.dev, 'tag', '-a', '--no-sign', '-m', 'Version 0.1.0', 'v0.1.0');
    git(f.dev, 'push', '-q', 'origin', 'v0.1.0');
    const taken = ok(await startRelease(f.deps, project));
    assert.deepEqual([taken.state, taken.error?.step], ['error', 'Release']);
    assert.equal(taken.error?.message, 'Die Version 0.1.0 ist schon freigegeben (Tag v0.1.0). Die Entwicklung setzt auf «develop» die nächste Version.');
    assert.deepEqual(f.calls().filter((c) => c.startsWith('publish')), []);

    // development sets the next version on develop
    git(f.dev, 'checkout', '-q', '-B', 'develop', 'origin/develop');
    write(join(f.dev, 'projects/app/project/ProjectDef.scala'), 'object ProjectDef {\n  val version = "0.2.0-SNAPSHOT"\n}\n');
    git(f.dev, 'commit', '-q', '-am', 'the next version');
    git(f.dev, 'push', '-q', 'origin', 'develop');
    const done = ok(await startRelease(f.deps, project));
    assert.deepEqual([done.state, done.version, done.tag, done.removed], ['ok', '0.2.0', 'v0.2.0', []]);
    assert.deepEqual(done.warnings, ['Für das Projekt ist kein Kommando «cleanup» eingestellt – diese Versionen bleiben: 0.1.0-20261118-0900.']);
  } finally {
    f.done();
  }
});

test('«Doku und Katalog» - the command «docs» of the project, then the studio loads the newest documentation; what fails is a warning', async () => {
  const released = async (o: { docs?: string; load?: () => Promise<DocsLoad> }) => {
    const f = fixture();
    try {
      const calls = join(f.root, 'calls.txt');
      const project: Project = { ...f.project, commands: { ...f.project.commands, ...(o.docs ? { docs: o.docs.replaceAll('CALLS', calls) } : {}) } };
      const looks = { n: 0 };
      const deps = o.load ? { ...f.deps, docs: { load: () => { looks.n += 1; return o.load!(); } } } : f.deps;
      ok(await startTest(deps, project, { specDir: f.spec('one', '{"v":2}\n'), work: 'filiale' }));
      await handOver(deps, project);
      f.mergeWork();
      const done = ok(await startRelease(deps, project));
      return { done, calls: f.calls().filter((c) => !/^(check|merge|release|deploy|checkImport)/.test(c)), looks: looks.n };
    } finally {
      f.done();
    }
  };
  const loaded = async (): Promise<DocsLoad> => ({ status: 'loaded', version: '2026.1118.1000', changed: true });

  // after the release, before the versions of the rounds are removed
  const a = await released({ docs: 'echo "docs $ORCH_VERSION $ORCH_TAG $ORCH_DEVELOP $ORCH_MASTER" >> CALLS', load: loaded });
  assert.deepEqual([a.done.state, states(a.done), a.done.docs, a.done.warnings, a.looks], ['ok', ['ok', 'ok', 'ok', 'ok', 'ok', 'ok'], '2026.1118.1000', [], 1]);
  assert.deepEqual(a.calls, ['publish 0.1.0 v0.1.0 master-pr=', 'docs 0.1.0 v0.1.0 develop master', 'cleanup 0.1.0-20261118-0900']);
  assert.equal(a.done.steps[3].name, 'Doku und Katalog');

  // the command fails: the release stands, the studio does not look, the cleanup still runs
  const b = await released({ docs: 'echo "docs $ORCH_VERSION" >> CALLS; echo "error: no Node.js"; exit 1', load: loaded });
  assert.deepEqual([b.done.state, b.done.version, b.done.docs, b.looks, b.done.removed], ['ok', '0.1.0', null, 0, ['0.1.0-20261118-0900']]);
  assert.deepEqual(b.done.warnings, ['Die Doku und der Katalog mit dem Release 0.1.0 wurden nicht erzeugt (Kommando «docs») – die Entwicklung publiziert sie.']);
  assert.deepEqual(b.calls, ['publish 0.1.0 v0.1.0 master-pr=', 'docs 0.1.0', 'cleanup 0.1.0-20261118-0900']);

  // no command: the company publishes its documentation elsewhere - the studio looks all the same
  const c = await released({ load: loaded });
  assert.deepEqual([c.done.state, c.done.docs, c.done.warnings, c.looks], ['ok', '2026.1118.1000', [], 1]);
  // neither a command nor a jar: nothing to do
  const d = await released({});
  assert.deepEqual([d.done.state, d.done.docs, d.done.warnings], ['ok', null, []]);

  // the new documentation does not load - with the warning of the cleanup next to it
  const e = await released({ docs: 'true', load: async () => ({ status: 'failed', message: 'fetch failed' }) });
  assert.deepEqual([e.done.state, e.done.docs], ['ok', null]);
  assert.deepEqual(e.done.warnings, ['Die neue Doku liess sich nicht laden – das Studio zeigt die bisherige: fetch failed']);
  const g = await released({ docs: 'true', load: async () => ({ status: 'none' }) });
  assert.deepEqual(g.done.warnings, ['Das Studio fand keine publizierte Doku – es zeigt die bisherige.']);

  // the command said it published, but the newest version is the one before: not the documentation of this release
  const same = async (): Promise<DocsLoad> => ({ status: 'loaded', version: '2026.1109.150000', changed: false });
  const h = await released({ docs: 'true', load: same });
  assert.deepEqual([h.done.state, h.done.docs], ['ok', null]);
  assert.deepEqual(h.done.warnings, ['Das Kommando «docs» lief, aber das Studio fand keine neue Doku – es zeigt weiter die Version 2026.1109.150000.']);
  // without a command nothing was promised: no new documentation, no warning
  const i = await released({ load: same });
  assert.deepEqual([i.done.state, i.done.docs, i.done.warnings], ['ok', null, []]);
});

test('a protected master - the studio brings the tag there with a pull request; the release is not done twice when that fails', async () => {
  const f = fixture({ masterPullRequest: true } as Partial<Project>);
  try {
    ok(await round(f, 'one', '{"v":2}\n', 'filiale'));
    await handOver(f.deps, f.project);
    f.mergeWork();
    const noMerge: GitHost = { ...f.host, merge: async () => { throw new Error('GitHub PUT /pulls/15/merge: 405 Required status check is expected'); } };
    const failed = ok(await startRelease({ ...f.deps, gitHost: () => noMerge }, f.project));
    assert.deepEqual([failed.state, failed.error?.step], ['error', 'Release']);
    assert.equal(failed.error?.message, 'Das Release 0.1.0 ist getaggt (v0.1.0), kam aber nicht nach «master»: GitHub PUT /pulls/15/merge: 405 Required status check is expected');
    assert.deepEqual(readJson<Work>(f.p.work)?.released, { version: '0.1.0', tag: 'v0.1.0' });
    // the command left master alone
    assert.notEqual(git(f.origin, 'rev-parse', 'master'), git(f.origin, 'rev-parse', 'v0.1.0^{commit}'));
    // released, but not closed: no further round, no hand-over
    assert.match(String(await round(f, 'two', '{"v":3}\n')), /ist als 0\.1\.0 freigegeben, aber noch nicht abgeschlossen – nochmals «Freigeben»/);
    assert.match(String(await handOver(f.deps, f.project)), /nochmals «Freigeben»/);

    const done = ok(await startRelease(f.deps, f.project));
    assert.deepEqual([done.state, done.version, done.tag, done.removed], ['ok', '0.1.0', 'v0.1.0', ['0.1.0-20261118-0900']]);
    assert.deepEqual(f.calls().filter((c) => c.startsWith('publish')), ['publish 0.1.0 v0.1.0 master-pr=1']);
    const pr = f.prs.at(-1)!;
    assert.deepEqual([pr.head, pr.base, pr.title], ['orch-release/app/0.1.0', 'master', 'Release app 0.1.0']);
    assert.deepEqual(f.merged, [15]);
    assert.equal(git(f.origin, 'rev-parse', 'master'), git(f.origin, 'rev-parse', 'v0.1.0^{commit}'));
    assert.equal(has(f.origin, 'refs/heads/orch-release/app/0.1.0'), false);
    assert.equal(has(f.origin, `refs/heads/${BRANCH}`), false);
  } finally {
    f.done();
  }
});

test('a «Freigeben» the studio was stopped in shows as failed and starts again - it holds no lock', async () => {
  const f = fixture();
  try {
    ok(await round(f, 'one', '{"v":2}\n', 'filiale'));
    await handOver(f.deps, f.project);
    f.mergeWork();
    const done = ok(await startRelease(f.deps, f.project));
    // as the studio left it: `running` in step 3, its process gone
    const work: Work = { work: 'filiale', branch: BRANCH, rounds: [], pullRequest: done.pullRequest, versions: [], released: { version: '0.1.0', tag: 'v0.1.0' } };
    writeJson(f.p.work, work);
    writeJson(f.p.status, { ...done, state: 'running', step: { index: 3, of: 6, name: 'Release', since: '2026-11-18T09:00:00.000Z' }, pid: 2 ** 22 + 1 } satisfies RunStatus);
    const shown = runStatus(f.deps, f.project);
    assert.deepEqual([shown?.state, shown?.step], ['error', null]);
    assert.deepEqual(shown?.error, { step: 'Release', message: 'Das Studio wurde während des Laufs beendet – nochmals «Freigeben».', log: '', conflicts: [] });
    assert.equal(await continueRun(f.deps, f.project), 'Das Projekt «app» hat keinen Lauf, der wartet.');
    f.clock.t += 3600_000;
    const again = ok(await startRelease(f.deps, f.project));
    // the release is done: only what is left
    assert.deepEqual([again.state, again.version, again.tag], ['ok', '0.1.0', 'v0.1.0']);
    assert.deepEqual(f.calls().filter((c) => c.startsWith('publish')).length, 1);
    assert.equal(existsSync(f.p.work), false);
  } finally {
    f.done();
  }
});

test('the release of a project as configured - the tag, the commands, a protected master; GitHub says how a pull request stands', async () => {
  const base = { name: 'app', repo: 'git@github.com:democompany/company.git', commands: { deploy: './deploy.sh' } };
  const project = parseProject(base) as Project;
  assert.deepEqual([project.releaseTag, project.masterPullRequest, project.commands.publish, project.commands.cleanup], ['v{version}', false, './helper.scala publish "$ORCH_VERSION"', undefined]);
  assert.equal(releaseTag(project, '1.2.0'), 'v1.2.0');
  const mono = parseProject({ ...base, releaseTag: 'app-v{version}', commands: { ...base.commands, cleanup: './cleanup.sh' } }) as Project;
  assert.deepEqual([releaseTag(mono, '1.2.0'), mono.commands.cleanup], ['app-v1.2.0', './cleanup.sh']);
  assert.match(String(parseProject({ ...base, releaseTag: 'release' })), /releaseTag of the project «app» is no name of a tag with \{version\}/);
  assert.match(String(parseProject({ ...base, releaseTag: 'v{version} x' })), /releaseTag/);
  assert.match(String(parseProject({ ...base, masterPullRequest: true })), /masterPullRequest but no gitHost/);
  const host = { gitHost: { kind: 'github', repo: 'democompany/company' } };
  assert.match(String(parseProject({ ...base, ...host, masterPullRequest: true })), /needs its own command «publish» that leaves master alone/);
  assert.equal((parseProject({ ...base, ...host, masterPullRequest: true, commands: { ...base.commands, publish: './publish.sh' } }) as Project).masterPullRequest, true);

  const server = createServer((req, res) =>
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ html_url: 'https://github.com/democompany/company/pull/7', number: 7, state: 'closed', merged: true, head: { sha: 'abc123' }, url: req.url })));
  await new Promise<void>((up) => server.listen(0, 'localhost', up));
  try {
    const gh = gitHub({ repo: 'democompany/company', token: 'ghp_secret', api: `http://localhost:${(server.address() as AddressInfo).port}` });
    assert.deepEqual(await gh.get(7), { url: 'https://github.com/democompany/company/pull/7', number: 7, merged: true, open: false, head: 'abc123' });
  } finally {
    await new Promise<void>((down) => server.close(() => down()));
  }
});

test('the command line - release: exit 1 while the pull request waits, 0 when the work is released', async () => {
  const f = fixture();
  try {
    const projects = join(f.root, 'projects.json');
    writeFileSync(projects, JSON.stringify({ projects: [{ name: 'app', repo: f.origin, path: 'projects/app', gitHost: { kind: 'github', repo: 'democompany/company' }, commands: f.project.commands }] }));
    ok(await round(f, 'one', '{"v":2}\n', 'filiale'));
    await handOver(f.deps, f.project);
    const args = ['release', '--project', 'app', '--projects', projects];
    const waits = await main(args, {}, f.deps);
    assert.equal(waits.code, 1);
    assert.match(waits.text, /^«Freigeben» 20261118-\d+ von app, Arbeit «filiale» \(orch-spec\/app\/filiale\): error\n  1\/6 Übergeben und gemergt\?: failed/);
    assert.match(waits.text, /Übergeben und gemergt\?: Der Pull Request wartet auf Review/);
    f.mergeWork();
    f.clock.t += 3600_000;
    const released = await main(args, {}, f.deps);
    assert.equal(released.code, 0);
    assert.match(released.text, /Version: 0\.1\.0 \(Tag v0\.1\.0\)\n  Gelöscht: 0\.1\.0-20261118-0900\n  Pull Request: .*\(gemergt\)/);
  } finally {
    f.done();
  }
});
