// The runs of the studio from its settings: the projects of the company (`STUDIO_PROJECTS`), the
// workspace, who commits, and the token of the Git platform - for the studio and for the command line.
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { consoleLog, type Log } from '../log.ts';
import { exec } from './exec.ts';
import { gitHub } from './gitHost.ts';
import { discoverProjects } from './discover.ts';
import { loadConfig, mergedProjects, type Project } from './project.ts';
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

/** The runs of the studio: the projects and what they run with. With `discover` the projects change while
  * the studio runs (`refresh`, and every few minutes) - read `projects` when needed, do not keep it. */
export type Platform = { readonly projects: Project[]; deps: Deps; refresh?: () => Promise<string[]> };

/** The projects of now - replaced as a whole when the repos were read again, never changed in place. */
class ProjectList {
  #current: readonly Project[];
  constructor(projects: readonly Project[]) { this.#current = projects; }
  get(): Project[] { return [...this.#current]; }
  set(projects: readonly Project[]) { this.#current = projects; }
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
  const refresh = async (): Promise<string[]> => {
    const found = await discoverProjects(deps, discovery);
    list.set(mergedProjects(config.projects, found.projects));
    for (const p of found.problems) log.warn(`Projects from Git: ${p}`);
    return found.problems;
  };
  await refresh();
  // not keeping the studio alive for it - nor a test that made a platform
  setInterval(() => void refresh().catch((e: unknown) => log.warn(`Projects from Git: ${e instanceof Error ? e.message : String(e)}`)), discovery.everyMinutes * 60_000).unref();
  return { get projects() { return list.get(); }, deps, refresh };
}
