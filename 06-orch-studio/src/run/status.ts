// The status of a run as orch-spec reads it (`status.json`) and the files of a project in the
// workspace of the studio:
//   <workspace>/<repo>/repo                    the clone of the repo - never the checkout of a developer
//   <workspace>/<repo>/work/<project>          the worktree on the work branch
//   <workspace>/<repo>/runs/<project>/status.json     the last run - it is the lock of the project
//   <workspace>/<repo>/runs/<project>/work.json       the open work: its branch, rounds and pull request
//   <workspace>/<repo>/runs/<project>/durations.json  how long each step took in the last run that was ok
//   <workspace>/<repo>/runs/<project>/release-durations.json  the same for «Freigeben»
//   <workspace>/<repo>/runs/<project>/<runId>/        the spec of the run, its plan and the logs of the steps
//   <workspace>/<repo>/runs/<project>/previews/<id>/  the spec of a preview and its plan - the last one only
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PullRequest } from './gitHost.ts';
import { repoName, type Project } from './project.ts';

export type StepState = 'pending' | 'running' | 'ok' | 'failed';
export type StepStatus = { name: string; state: StepState; durationMs?: number; expectedMs?: number };
export type Counts = { passed: number; failed: number };
export type RunError = {
  step: string;
  message: string;
  /** the last 200 lines of the step */
  log: string;
  /** the files with conflicts of the merge */
  conflicts: string[];
};

export type RunStatus = {
  runId: string;
  /** `test`: «Auf Testumgebung», `release`: «Freigeben» */
  kind: 'test' | 'release';
  project: string;
  /** `running`, `waiting` (a step failed - the run goes on after the fix), `ok`, `error` (cancelled, or a
    * «Freigeben» that failed: it does not wait, the RE starts it again) */
  state: 'running' | 'waiting' | 'ok' | 'error';
  startedBy: string;
  step: { index: number; of: number; name: string; since: string } | null;
  steps: StepStatus[];
  workBranch: string;
  version: string | null;
  testUrl: string | null;
  pullRequest: PullRequest | null;
  tests: Counts | null;
  simulations: Counts | null;
  /** what the merge did: files per action (create, update, merged, delete, conflict …) */
  merge: Record<string, number> | null;
  waitingFor: 'developer' | 'ai' | null;
  error: RunError | null;
  /** «Freigeben»: the tag of the release */
  tag?: string | null;
  /** «Freigeben»: the versions of the rounds (`x.y.z-<runId>`) that are removed */
  removed?: string[];
  /** «Freigeben»: what did not work and does not undo the release */
  warnings?: string[];
  /** «Freigeben»: the version of the company's documentation the studio serves since this release - none
    * if no new one came with it */
  docs?: string | null;
  // what the studio needs to go on
  work: string;
  summary: string;
  author: string | null;
  /** the step (from 0) a waiting run goes on with */
  resumeAt: number | null;
  /** the process that runs it - a run that says `running` without it was interrupted */
  pid: number;
};

/** One round of «Auf Testumgebung» that was ok - for the text of the pull request. */
export type Round = { runId: string; summary: string; version: string | null; tests: Counts | null; simulations: Counts | null };
export type Work = {
  work: string;
  branch: string;
  rounds: Round[];
  pullRequest: PullRequest | null;
  /** the versions `x.y.z-<runId>` built for the test environment - «Freigeben» removes them (P6) */
  versions?: string[];
  /** «Freigeben» has started the command `publish` for this version - it may have failed after its tag was pushed */
  publishing?: { version: string; tag: string };
  /** «Freigeben» has released the work - what is left is to clean up and to close it */
  released?: { version: string; tag: string };
};

/** The versions of the rounds of a work that are still there - before they were kept: those of its rounds. */
export const versionsOf = (work: Work): string[] =>
  [...new Set(work.versions ?? work.rounds.flatMap((r) => (r.version ? [r.version] : [])))];

export type Paths = { repo: string; tree: string; projectDir: string; runs: string; status: string; work: string; durations: string; releaseDurations: string; previews: string };

export function pathsOf(workspace: string, project: Project): Paths {
  const base = join(workspace, repoName(project));
  const tree = join(base, 'work', project.name);
  const runs = join(base, 'runs', project.name);
  return {
    repo: join(base, 'repo'),
    tree,
    projectDir: join(tree, project.path),
    runs,
    status: join(runs, 'status.json'),
    work: join(runs, 'work.json'),
    durations: join(runs, 'durations.json'),
    releaseDurations: join(runs, 'release-durations.json'),
    previews: join(runs, 'previews'),
  };
}

/** The JSON of a file - undefined if it is not there or no JSON. */
export function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

/** Written next to the file, then renamed - a reader never sees half a status. */
export function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Does the process of a run still live? */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A run that holds the lock of its project: the spec is locked, no second run. */
export const open = (s: RunStatus) => s.state === 'running' || s.state === 'waiting';
