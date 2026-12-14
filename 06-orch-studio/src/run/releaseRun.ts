// «Freigeben» (E25, P6): the run of the studio that releases a work - once, at its end. Six steps:
//
//   1 Übergeben und gemergt?   the pull request of the work is merged - a project with `autoMerge` merges it here
//   2 Auschecken               the worktree on `develop`
//   3 Release                  the version `x.y.z`: the command `publish` of the project (build, upload, tag, master,
//                              the next version) - for a protected master the studio brings the tag there by pull request
//   4 Doku und Katalog         the documentation of the company with the release in it: the command `docs` - then
//                              the studio loads its newest version (docs.ts), and orch-spec knows what is released
//   5 Aufräumen                the versions `x.y.z-<runId>` of the rounds: the command `cleanup`, once per version
//   6 Abschliessen             the work branch is deleted, the work is closed
//
// Unlike «Auf Testumgebung» a step that fails does not wait: the run ends with `error`, and the RE starts
// «Freigeben» again when the cause is fixed. Every step can run again - a release that is done (`released`
// of the work) is not done twice - nor one whose `publish` failed after its tag was pushed: development
// finishes it, then «Freigeben» goes on. What fails with the documentation or while cleaning up is a warning: it
// does not undo the release.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tail } from './exec.ts';
import type { GitHost } from './gitHost.ts';
import { releaseTag, type Project } from './project.ts';
import { pathsOf, readJson, versionsOf, writeJson, type RunStatus, type Work } from './status.ts';
import {
  baseVersion, checkoutStep, command, ended, git, GIT_TIMEOUT_MS, gitEnv, locks, LOG_LINES, mark, note, runIdOf, StepFailed,
  type Ctx, type Deps, type Person,
} from './testRun.ts';

export const RELEASE_STEPS = ['Übergeben und gemergt?', 'Auschecken', 'Release', 'Doku und Katalog', 'Aufräumen', 'Abschliessen'] as const;

type ReleaseCtx = Ctx & { host: GitHost };
type Step = (c: ReleaseCtx) => Promise<Partial<RunStatus>>;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The work as it is in its file now - a step before may have written it. */
const workOf = (c: Ctx): Work => {
  const work = readJson<Work>(c.p.work);
  if (!work) throw new StepFailed(`Das Projekt «${c.project.name}» hat keine offene Arbeit mehr.`);
  return work;
};

/** The commit a ref of the Git platform points to - `` if it is not there. */
async function remoteRef(c: Ctx, ref: string): Promise<string> {
  note(c, `git ls-remote origin ${ref}`);
  const r = await c.d.exec('git', ['ls-remote', c.project.repo, ref], { cwd: c.runDir, env: gitEnv(c.d), timeoutMs: GIT_TIMEOUT_MS });
  if (r.code !== 0) throw new StepFailed('Die Git-Plattform lässt sich nicht lesen («git ls-remote»).', { log: r.output });
  return r.output.trim().split(/\s+/)[0] ?? '';
}

const handedOverStep: Step = async (c) => {
  const work = workOf(c);
  const pr = work.pullRequest;
  if (!pr) throw new StepFailed(`Die Arbeit «${work.work}» ist noch nicht übergeben – zuerst «Übergeben».`);
  const state = await c.host.get(pr.number).catch((e: unknown) => {
    throw new StepFailed(`Der Pull Request ${pr.url} lässt sich nicht lesen: ${message(e)}`);
  });
  if (!state.merged) {
    if (!state.open) throw new StepFailed(`Der Pull Request ${pr.url} wurde geschlossen, ohne gemergt zu sein – nochmals «Übergeben».`);
    if (!c.project.autoMerge) throw new StepFailed(`Der Pull Request wartet auf Review: ${pr.url}`);
    await c.host.merge(pr.number).catch((e: unknown) => {
      throw new StepFailed(`Der Pull Request ${pr.url} liess sich nicht mergen: ${message(e)}`);
    });
  } else if (state.head) {
    // a round after the hand-over is on the work branch, but not in develop
    const head = await remoteRef(c, `refs/heads/${work.branch}`);
    if (head && head !== state.head)
      throw new StepFailed(`Der Arbeits-Branch «${work.branch}» hat Runden nach dem Übergeben – nochmals «Übergeben», dann «Freigeben».`);
  }
  const pullRequest = { url: pr.url, number: pr.number, merged: true };
  writeJson(c.p.work, { ...workOf(c), pullRequest } satisfies Work);
  return { pullRequest };
};

const developStep: Step = async (c) => {
  const { develop, master } = c.project;
  await checkoutStep(c);
  // the release works with the branches themselves: the clone holds none of them (it has nothing checked out)
  await git(c, c.p.repo, ['update-ref', '--no-deref', 'HEAD', `refs/remotes/origin/${develop}`]);
  await git(c, c.p.tree, ['checkout', '-B', develop, `origin/${develop}`]);
  note(c, `git rev-parse origin/${master}`);
  if ((await c.d.exec('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${master}`], { cwd: c.p.repo, timeoutMs: GIT_TIMEOUT_MS })).code !== 0)
    throw new StepFailed(`Das Repo hat keinen Branch «${master}».`);
  await git(c, c.p.tree, ['branch', '-f', master, `origin/${master}`]);
  return {};
};

/** The tag of the release on master, for a master that takes pull requests only: a branch at the tag, its
  * pull request, merged. Nothing to do if master has the tag already. */
async function masterByPullRequest(c: ReleaseCtx, version: string, tag: string) {
  const { master, name } = c.project;
  await git(c, c.p.repo, ['fetch', '--prune', '--tags', 'origin']);
  note(c, `git merge-base --is-ancestor ${tag} origin/${master}`);
  if ((await c.d.exec('git', ['merge-base', '--is-ancestor', `refs/tags/${tag}^{commit}`, `refs/remotes/origin/${master}`], { cwd: c.p.repo, timeoutMs: GIT_TIMEOUT_MS })).code === 0) return;
  const branch = `orch-release/${name}/${version}`;
  await git(c, c.p.repo, ['push', 'origin', `refs/tags/${tag}^{commit}:refs/heads/${branch}`]);
  await c.host
    .pullRequest({ head: branch, base: master, title: `Release ${name} ${version}`, body: `Aus Orch Spec: das Release ${version} von ${name} (Tag ${tag}).` })
    .then((pr) => (pr.merged ? undefined : c.host.merge(pr.number)))
    .catch((e: unknown) => {
      throw new StepFailed(`Das Release ${version} ist getaggt (${tag}), kam aber nicht nach «${master}»: ${message(e)}`);
    });
  // the Git platform may have deleted the branch with the merge
  if (await remoteRef(c, `refs/heads/${branch}`)) await git(c, c.p.repo, ['push', 'origin', '--delete', branch]);
}

type Released = { version: string; tag: string };

/** The tag is out, but its `publish` failed after that - the studio does not know what is left of it. `missing`:
  * the branches that do not have the release. */
const HALF = (c: Ctx, { version, tag }: Released, missing: string[] = []) =>
  `Das Release ${version} ist getaggt (${tag}), sein Kommando «publish» ist danach aber gescheitert`
  + `${missing.length ? `: ${missing.map((b) => `«${b}»`).join(' und ')} ${missing.length === 1 ? 'hat' : 'haben'} das Release nicht` : ''}. `
  + `Die Entwicklung schliesst es ab (das Release und die nächste Version auf «${c.project.develop}», das Release auf «${c.project.master}») – dann nochmals «Freigeben».`;

/** A `publish` of a run before that did not say it was done: nothing (it failed before its tag - again), the
  * release (its tag is out, and `develop` and `master` have it - development finished it), or what development
  * has to do. A master that takes pull requests only is the studio's: not asked for here. */
async function published(c: Ctx, begun: Released): Promise<Released | undefined> {
  const { develop, master, masterPullRequest } = c.project;
  if (!(await remoteRef(c, `refs/tags/${begun.tag}`))) return undefined;
  await git(c, c.p.repo, ['fetch', '--force', 'origin', `refs/tags/${begun.tag}:refs/tags/${begun.tag}`]);
  const has = async (branch: string) => {
    note(c, `git merge-base --is-ancestor ${begun.tag} origin/${branch}`);
    return (await c.d.exec('git', ['merge-base', '--is-ancestor', `refs/tags/${begun.tag}^{commit}`, `refs/remotes/origin/${branch}`], { cwd: c.p.repo, timeoutMs: GIT_TIMEOUT_MS })).code === 0;
  };
  const missing = [...((await has(develop)) ? [] : [develop]), ...(masterPullRequest || (await has(master)) ? [] : [master])];
  if (missing.length) throw new StepFailed(HALF(c, begun, missing));
  return begun;
}

async function publish(c: Ctx): Promise<Released> {
  const { project } = c;
  const version = baseVersion(c.p.projectDir);
  if (!version) throw new StepFailed('Die Version des Projekts steht nicht in project/ProjectDef.scala (val version = "x.y.z…").');
  const tag = releaseTag(project, version);
  if (await remoteRef(c, `refs/tags/${tag}`))
    throw new StepFailed(`Die Version ${version} ist schon freigegeben (Tag ${tag}). Die Entwicklung setzt auf «${project.develop}» die nächste Version.`);
  // a `publish` before may have left the tag in the clone, without pushing it
  note(c, `git tag -d ${tag}`);
  await c.d.exec('git', ['tag', '-d', tag], { cwd: c.p.repo, timeoutMs: GIT_TIMEOUT_MS });
  // from here on the tag may get out, also when the command fails
  writeJson(c.p.work, { ...workOf(c), publishing: { version, tag } } satisfies Work);
  const r = await command(c, project.commands.publish, {
    ORCH_VERSION: version, ORCH_TAG: tag, ORCH_DEVELOP: project.develop, ORCH_MASTER: project.master, ORCH_MASTER_PR: project.masterPullRequest ? '1' : '',
  });
  if (r.code !== 0) {
    const tagged = await remoteRef(c, `refs/tags/${tag}`).catch(() => '');
    throw new StepFailed(tagged ? HALF(c, { version, tag }) : ended(`Das Release ${version}`, r, c), { log: r.output });
  }
  if (!(await remoteRef(c, `refs/tags/${tag}`)))
    throw new StepFailed(`Das Release ${version} hat den Tag ${tag} nicht auf die Git-Plattform gebracht.`, { log: r.output });
  return { version, tag };
}

const publishStep: Step = async (c) => {
  const work = workOf(c);
  // released by a run before, which failed later - not again
  const released = work.released ?? (work.publishing ? await published(c, work.publishing) : undefined) ?? (await publish(c));
  if (!work.released) writeJson(c.p.work, { ...workOf(c), released } satisfies Work);
  if (c.project.masterPullRequest) await masterByPullRequest(c, released.version, released.tag);
  return released;
};

/** The documentation and the catalog with the release in it. Nothing of it undoes the release: what fails is
  * a warning, and development publishes the documentation itself. */
const docsStep: Step = async (c) => {
  const { project } = c;
  const script = project.commands.docs;
  const { version, tag } = c.status;
  if (script) {
    // a defect here is a warning too: the release is done
    const r = await command(c, script, { ORCH_VERSION: version ?? '', ORCH_TAG: tag ?? '', ORCH_DEVELOP: project.develop, ORCH_MASTER: project.master })
      .catch((e: unknown) => ({ code: 1, output: message(e), timedOut: false }));
    if (r.code !== 0)
      return { docs: null, warnings: [`Die Doku und der Katalog mit dem Release ${version} wurden nicht erzeugt (Kommando «docs»${r.timedOut ? ', Zeitlimit' : ''}) – die Entwicklung publiziert sie.`] };
  }
  // also without a command: the company may publish its documentation elsewhere (its pipeline)
  const loaded = await c.d.docs?.load();
  if (!loaded) return { docs: null };
  if (loaded.status === 'loaded') {
    if (loaded.changed) return { docs: loaded.version };
    // nothing new came with this release - after a command that said it published, that is worth a word
    return {
      docs: null,
      ...(script ? { warnings: [`Das Kommando «docs» lief, aber das Studio fand keine neue Doku – es zeigt weiter die Version ${loaded.version}.`] } : {}),
    };
  }
  return {
    docs: null,
    warnings: [loaded.status === 'none'
      ? 'Das Studio fand keine publizierte Doku – es zeigt die bisherige.'
      : `Die neue Doku liess sich nicht laden – das Studio zeigt die bisherige: ${loaded.message}`],
  };
};

const cleanupStep: Step = async (c) => {
  const work = workOf(c);
  // only what was built for the test environment - never a release
  const versions = versionsOf(work).filter((v) => v.includes('-'));
  const script = c.project.commands.cleanup;
  if (!versions.length) return { removed: [] };
  if (!script)
    return { removed: [], warnings: [`Für das Projekt ist kein Kommando «cleanup» eingestellt – diese Versionen bleiben: ${versions.join(', ')}.`] };
  const done = await versions.reduce<Promise<{ removed: string[]; left: string[] }>>(async (before, version) => {
    const sofar = await before;
    // a defect here is a warning too: the release is done
    const ok = await command(c, script, { ORCH_VERSION: version }).then((r) => r.code === 0, () => false);
    return ok ? { ...sofar, removed: [...sofar.removed, version] } : { ...sofar, left: [...sofar.left, version] };
  }, Promise.resolve({ removed: [], left: [] }));
  writeJson(c.p.work, { ...workOf(c), versions: done.left } satisfies Work);
  return {
    removed: done.removed,
    ...(done.left.length ? { warnings: [`${done.left.length === 1 ? 'Diese Version liess' : 'Diese Versionen liessen'} sich nicht löschen: ${done.left.join(', ')}.`] } : {}),
  };
};

const closeStep: Step = async (c) => {
  const work = workOf(c);
  if (await remoteRef(c, `refs/heads/${work.branch}`)) await git(c, c.p.repo, ['push', 'origin', '--delete', work.branch]);
  // the tree holds no branch between the runs - another project of the repo may need develop
  await git(c, c.p.tree, ['checkout', '--detach']);
  note(c, `git branch -D ${work.branch}`);
  await c.d.exec('git', ['branch', '-D', work.branch], { cwd: c.p.repo, timeoutMs: GIT_TIMEOUT_MS });
  // the next «Auf Testumgebung» begins a new work
  rmSync(c.p.work, { force: true });
  rmSync(c.p.previews, { recursive: true, force: true });
  return {};
};

const RUN: Step[] = [handedOverStep, developStep, publishStep, docsStep, cleanupStep, closeStep];

/** The steps from `from` on - until the end, or the first that fails: the run ends with it. */
async function runSteps(d: Deps, project: Project, host: GitHost, before: RunStatus, from: number): Promise<RunStatus> {
  const p = pathsOf(d.workspace, project);
  const save = (s: RunStatus) => {
    writeJson(p.status, s);
    return s;
  };
  const label = `${project.name} ${before.runId}`;
  if (from >= RUN.length) {
    writeJson(p.releaseDurations, Object.fromEntries(before.steps.map((s) => [s.name, s.durationMs ?? 0])));
    d.log.info(`${label} - ok: released ${before.version} (${before.tag})${before.warnings?.length ? ` with ${before.warnings.length} warning(s)` : ''}`);
    return save({ ...before, state: 'ok', step: null });
  }
  const name = RELEASE_STEPS[from];
  const started = d.now();
  const status = save({
    ...before, state: 'running', error: null, pid: process.pid,
    step: { index: from + 1, of: RUN.length, name, since: started.toISOString() },
    steps: mark(before.steps, from, { state: 'running' }),
  });
  const runDir = join(p.runs, before.runId);
  const c: ReleaseCtx = { d, project, p, status, runDir, logFile: join(runDir, `${from + 1}.log`), host };
  const took = () => d.now().getTime() - started.getTime();
  try {
    const patch = await RUN[from](c);
    d.log.info(`${label} - ${from + 1}/${RUN.length} ${name}: ok in ${took()} ms`);
    // the warnings of the steps add up
    const warnings = [...(status.warnings ?? []), ...(patch.warnings ?? [])];
    return runSteps(d, project, host, { ...status, ...patch, warnings, steps: mark(status.steps, from, { state: 'ok', durationMs: took() }) }, from + 1);
  } catch (e) {
    const failed = e instanceof StepFailed ? e : new StepFailed(`Unerwarteter Fehler: ${message(e)}`);
    d.log.warn(`${label} - ${from + 1}/${RUN.length} ${name}: failed - ${failed.message}`);
    return save({
      ...status, state: 'error', step: null,
      steps: mark(status.steps, from, { state: 'failed', durationMs: took() }),
      error: { step: name, message: failed.message, log: tail(failed.log, LOG_LINES), conflicts: [] },
    });
  }
}

/** «Freigeben»: releases the work of the project - the status at its end (ok, or error), or why it does not
  * start. What it refuses is known before anything runs. */
export async function startRelease(d: Deps, project: Project, o: { author?: Person } = {}): Promise<RunStatus | string> {
  const p = pathsOf(d.workspace, project);
  const last = readJson<RunStatus>(p.status);
  if (last && locks(d, last)) return `Das Projekt «${project.name}» hat den Lauf ${last.runId} offen – zuerst fortsetzen oder abbrechen.`;
  const work = readJson<Work>(p.work);
  if (!work) return `Das Projekt «${project.name}» hat keine offene Arbeit.`;
  if (!work.pullRequest) return `Die Arbeit «${work.work}» ist noch nicht übergeben – zuerst «Übergeben».`;
  const host = d.gitHost?.(project) ?? 'Für das Projekt ist keine Git-Plattform eingestellt.';
  if (typeof host === 'string') return host;
  const runId = runIdOf(d.now(), (id) => existsSync(join(p.runs, id)));
  mkdirSync(join(p.runs, runId), { recursive: true });
  // the version of a last round that was not ok is one to remove too - its status is written over now
  const versions = [...new Set([...versionsOf(work), ...(last?.kind === 'test' && last.work === work.work && last.version ? [last.version] : [])])];
  writeJson(p.work, { ...work, versions } satisfies Work);
  const expected = readJson<Record<string, number>>(p.releaseDurations) ?? {};
  d.log.info(`${project.name} ${runId} - «Freigeben» of the work ${work.work}`);
  return runSteps(d, project, host, {
    runId, kind: 'release', project: project.name, state: 'running', startedBy: o.author?.email ?? d.committer.email,
    step: null,
    steps: RELEASE_STEPS.map((name) => ({ name, state: 'pending' as const, ...(expected[name] ? { expectedMs: expected[name] } : {}) })),
    workBranch: work.branch, version: work.released?.version ?? null, testUrl: null, pullRequest: work.pullRequest,
    tests: null, simulations: null, merge: null, waitingFor: null, error: null,
    tag: work.released?.tag ?? null, removed: [], warnings: [], docs: null,
    work: work.work, summary: '', author: o.author ? `${o.author.name} <${o.author.email}>` : null,
    resumeAt: null, pid: process.pid,
  }, 0);
}
