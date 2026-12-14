// The projects the studio finds itself (step 6.8): in each repo of the company the folders with a
// `PROJECT.conf` on its branch `develop`. A clone of its own per repo in the workspace, without files
// (`--bare`) and without their content (`--filter=blob:none`) - only the names are read; never the
// clone of a run, which a run may be using.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Log } from '../log.ts';
import type { Exec } from './exec.ts';
import { projectsInRepo, repoName, type Discovery, type Project } from './project.ts';

/** How long reading one repo may take. */
const TIMEOUT_MS = 5 * 60 * 1000;

export type DiscoverDeps = { exec: Exec; workspace: string; log: Log };

/** The projects of the repos - and what went wrong: a repo that cannot be read gives no projects, the others still do;
  * `unread` names those repos, so that the studio can keep what it found there the last time. */
export async function discoverProjects(d: DiscoverDeps, discovery: Discovery): Promise<{ projects: Project[]; problems: string[]; unread: string[] }> {
  const base = join(d.workspace, '_projects');
  mkdirSync(base, { recursive: true });
  const results = [];
  // one after the other - a company has a few repos, and git asks for credentials one at a time
  for (const [i, repo] of discovery.repos.entries()) {
    const dir = join(base, repoName(repo));
    // the clone is named after the last part of the URL: two repos of that name would read each other's
    const clash = discovery.repos.slice(0, i).find((r) => r.repo !== repo.repo && repoName(r) === repoName(repo));
    if (clash) {
      results.push({ repo: repo.repo, read: false, projects: [], skipped: [], problem: `${repo.repo}: not read - ${clash.repo} has the same name «${repoName(repo)}»` });
      continue;
    }
    const git = (args: string[]) => d.exec('git', args, { cwd: base, timeoutMs: TIMEOUT_MS });
    // the clone named with --git-dir: with `safe.bareRepository=explicit` git does not take a bare
    // repository from the folder it stands in
    const got = existsSync(join(dir, 'HEAD'))
      ? await git(['--git-dir', dir, 'fetch', '--prune', '--quiet', 'origin', '+refs/heads/*:refs/heads/*'])
      : await git(['clone', '--bare', '--quiet', '--filter=blob:none', repo.repo, dir]);
    if (got.code !== 0) {
      results.push({ repo: repo.repo, read: false, projects: [], skipped: [], problem: `${repo.repo}: not read - ${lastLine(got.output)}` });
      continue;
    }
    const tree = await git(['--git-dir', dir, 'ls-tree', '-r', '--name-only', `refs/heads/${discovery.branch}`]);
    if (tree.code !== 0) {
      results.push({ repo: repo.repo, read: false, projects: [], skipped: [], problem: `${repo.repo}: no branch «${discovery.branch}» - ${lastLine(tree.output)}` });
      continue;
    }
    results.push({ repo: repo.repo, read: true, ...projectsInRepo(tree.output.split('\n'), repo, discovery), problem: undefined });
  }
  const projects = results.flatMap((r) => r.projects);
  // the same name in two repos: the first one counts
  const twice = projects.filter((p, i) => projects.findIndex((q) => q.name === p.name) !== i).map((p) => `${p.name} in ${p.repo} - there is one of that name already`);
  return {
    projects: projects.filter((p, i) => projects.findIndex((q) => q.name === p.name) === i),
    problems: [...results.flatMap((r) => [...(r.problem ? [r.problem] : []), ...r.skipped]), ...twice],
    unread: results.filter((r) => !r.read).map((r) => r.repo),
  };
}

const lastLine = (output: string) => output.trim().split('\n').pop()?.trim() || 'no output';
