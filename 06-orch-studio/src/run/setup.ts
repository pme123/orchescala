// The runs of the studio from its settings: the projects of the company (`STUDIO_PROJECTS`), the
// workspace, who commits, and the token of the Git platform - for the studio and for the command line.
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { consoleLog, type Log } from '../log.ts';
import { exec } from './exec.ts';
import { gitHub } from './gitHost.ts';
import { discoverProjects } from './discover.ts';
import { loadConfig, mergedProjects, type DiscoveryRepo, type Project } from './project.ts';
import type { Deps } from './testRun.ts';

type Env = Record<string, string | undefined>;

/** `STUDIO_WORKSPACE` (default `~/.orch-platform/workspaces`), `STUDIO_GIT_NAME`, `STUDIO_GIT_EMAIL` (who
  * commits for the studio) and `STUDIO_GIT_TOKEN` (the Git platform, for «Übergeben» and «Freigeben» - read when needed,
  * never logged). */
export function depsFromEnv(env: Env = process.env, log: Log = consoleLog, cwd = process.cwd()): Deps {
  const get = (name: string) => env[name]?.trim() || undefined;
  return {
    exec,
    workspace: resolve(cwd, get('STUDIO_WORKSPACE') ?? join(homedir(), '.orch-platform', 'workspaces')),
    now: () => new Date(),
    log,
    committer: { name: get('STUDIO_GIT_NAME') ?? 'Orch Studio', email: get('STUDIO_GIT_EMAIL') ?? 'orch-studio@localhost' },
    gitHost: (project: Project) => {
      if (!project.gitHost) return `Für das Projekt «${project.name}» ist keine Git-Plattform eingestellt (gitHost).`;
      const token = get('STUDIO_GIT_TOKEN');
      return token ? gitHub({ ...project.gitHost, token }) : 'Das Studio hat kein Token für die Git-Plattform (STUDIO_GIT_TOKEN).';
    },
  };
}

/** When the repos were read the last time, and what went wrong then. */
export type Reading = { at: string; problems: string[] };

/** With `discover`: which repos the studio reads and from which branch - a push there reads them again
  * (`POST /platform/push`) -, the last reading, and the secret a push must be signed with
  * (`STUDIO_GIT_WEBHOOK_SECRET` - read when needed, never logged; none: no push is taken). */
export type PlatformDiscovery = { repos: DiscoveryRepo[]; branch: string; last: () => Reading | undefined; pushSecret: () => string | undefined };

/** The runs of the studio: the projects and what they run with. With `discover` the projects change while
  * the studio runs (`refresh`, on a push, and every few minutes) - read `projects` when needed, do not keep it. */
export type Platform = { readonly projects: Project[]; deps: Deps; refresh?: () => Promise<string[]>; discovery?: PlatformDiscovery };

/** The projects of now - replaced as a whole when the repos were read again, never changed in place. Also what
  * was found in the repos the last time (kept for a repo that cannot be read now), and the reading under way:
  * two reads never fetch into the same clone at once. */
class ProjectList {
  #current: readonly Project[];
  #found: readonly Project[] = [];
  #reading: Promise<string[]> | undefined;
  #next: Promise<string[]> | undefined;
  #last: Reading | undefined;
  constructor(projects: readonly Project[]) { this.#current = projects; }
  get(): Project[] { return [...this.#current]; }
  found(): readonly Project[] { return this.#found; }
  last(): Reading | undefined { return this.#last; }
  set(projects: readonly Project[], found: readonly Project[], last: Reading) { this.#current = projects; this.#found = found; this.#last = last; }
  /** Reads - or joins the reading under way (the timer). */
  once(read: () => Promise<string[]>): Promise<string[]> {
    this.#reading ??= read().finally(() => { this.#reading = undefined; });
    return this.#reading;
  }
  /** Reads what is there now: a reading under way may have fetched before the push - then one more follows it,
    * for all who ask meanwhile. */
  fresh(read: () => Promise<string[]>): Promise<string[]> {
    if (!this.#reading) return this.once(read);
    this.#next ??= this.#reading.catch(() => []).then(() => {
      this.#next = undefined;
      return this.once(read);
    });
    return this.#next;
  }
}

/** Can the studio hand a work of this project over: the project names its Git platform and the studio has
  * the token for it. Without one orch-spec offers neither «Übergeben» nor «Freigeben» - the RE could only fail with them. */
export const canHandOver = (deps: Deps, project: Project): boolean => {
  const host = project.gitHost ? deps.gitHost?.(project) : undefined;
  return !!host && typeof host !== 'string';
};

/** The runs from the environment - none without `STUDIO_PROJECTS`: then orch-spec shows no buttons.
  * A file of projects that is wrong ends the start. With `discover` the repos are read before the studio
  * starts, then every `everyMinutes` - a repo that cannot be read is a warning, its projects are missing. */
export async function platformFromEnv(env: Env = process.env, cwd = process.cwd(), log: Log = consoleLog): Promise<Platform | undefined> {
  const file = env.STUDIO_PROJECTS?.trim();
  if (!file) return undefined;
  const config = loadConfig(isAbsolute(file) ? file : resolve(cwd, file));
  if (typeof config === 'string') throw new Error(`STUDIO_PROJECTS - ${config}`);
  const deps = depsFromEnv(env, log, cwd);
  const discovery = config.discovery;
  if (!discovery) return { projects: config.projects, deps };
  const list = new ProjectList(config.projects);
  const read = async (): Promise<string[]> => {
    const found = await discoverProjects(deps, discovery);
    // a repo that cannot be read now (the network, a token) keeps its projects of the last time - a run on one
    // of them does not lose its project for a moment
    const kept = list.found().filter((p) => found.unread.includes(p.repo) && !found.projects.some((q) => q.name === p.name));
    const all = [...found.projects, ...kept];
    list.set(mergedProjects(config.projects, all), all, { at: deps.now().toISOString(), problems: found.problems });
    for (const p of found.problems) log.warn(`Projects from Git: ${p}`);
    return found.problems;
  };
  const refresh = (): Promise<string[]> => list.fresh(read);
  await refresh();
  // not keeping the studio alive for it - nor a test that made a platform
  setInterval(() => void list.once(read).catch((e: unknown) => log.warn(`Projects from Git: ${e instanceof Error ? e.message : String(e)}`)), discovery.everyMinutes * 60_000).unref();
  const pushSecret = () => env.STUDIO_GIT_WEBHOOK_SECRET?.trim() || undefined;
  return { get projects() { return list.get(); }, deps, refresh, discovery: { repos: discovery.repos, branch: discovery.branch, last: () => list.last(), pushSecret } };
}
