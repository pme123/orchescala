// The projects of the company - configuration, not code (P2): where the repo is, where the project
// lies in it, and the commands of the steps the studio does not know itself. A JSON file
// (`STUDIO_PROJECTS`): `{"projects": [{"name", "repo", "path", "commands": {"deploy": …}}]}`.
// Or the studio finds them itself (step 6.8): `{"discover": {"repos": [{"repo", "path"}], "template": {…}}}` -
// every folder of those repos with a `PROJECT.conf` is a project, the rest comes from the template
// (`{name}` in it is the name of the project); a project of `projects` with the same name wins.
import { readFileSync } from 'node:fs';

/** The commands of the steps - run with `sh -c` in the folder of the project, with `ORCH_*` in the
  * environment (see commandEnv in testRun.ts). */
export type StepCommands = {
  /** the plan of the merge of the spec `$ORCH_SPEC_DIR`, written to `$ORCH_PLAN_FILE` - it changes nothing (the preview) */
  check: string;
  /** merges the spec `$ORCH_SPEC_DIR` into the code and writes its plan to `$ORCH_PLAN_FILE` */
  merge: string;
  test: string;
  /** builds the release `$ORCH_VERSION` */
  release: string;
  /** brings `$ORCH_VERSION` to the test environment - the company's */
  deploy: string;
  simulate: string;
  /** checks that the engine has the BPMN/DMN of the project - none: not checked */
  checkImport?: string;
  /** «Freigeben»: the release `$ORCH_VERSION` (`x.y.z`) from `develop` (`$ORCH_DEVELOP`, checked out) - it
    * builds and uploads, tags `$ORCH_TAG` and pushes the tag, brings the release to `$ORCH_MASTER` and the
    * next version to develop. With `$ORCH_MASTER_PR` (`1`) it leaves master alone: the studio brings the
    * tag there with a pull request. */
  publish: string;
  /** «Freigeben»: removes the version `$ORCH_VERSION` (`x.y.z-<runId>`) of a round - its artifacts and
    * images. None: the versions stay, and the status says so. */
  cleanup?: string;
  /** «Freigeben»: the documentation and the catalog of the company with the release `$ORCH_VERSION` (`$ORCH_TAG`)
    * in it, published where the studio loads them from (`STUDIO_SITE_JAR`) - the company's, e.g.
    * `./helper.scala publishDocsJar` in its company project. None: they stay as they are. */
  docs?: string;
};

export type Project = {
  name: string;
  /** the URL git clones from */
  repo: string;
  /** the folder of the project in the repo - `` for a repo that is the project */
  path: string;
  develop: string;
  master: string;
  /** where pull requests are opened - none: «Übergeben» is not possible */
  gitHost?: { kind: 'github'; repo: string; api?: string };
  /** «Übergeben» merges itself (P7) */
  autoMerge: boolean;
  /** the tag of a release, with `{version}` - `v{version}`; a repo of several projects names the project */
  releaseTag: string;
  /** master is protected: «Freigeben» brings the release there with a pull request it merges */
  masterPullRequest: boolean;
  /** the app on the test environment, for the status */
  testUrl?: string;
  /** the project keeps its spec in the studio - the one spec of the studio (P15, spec/setup.ts); otherwise in
    * a local folder or in SharePoint, from the browser */
  specInStudio?: boolean;
  /** the most a step may take */
  timeoutMinutes: number;
  commands: StepCommands;
};

/** The steps of a project of Orchescala - only `deploy` is the company's. `sbt test` would run the
  * simulations too, against a worker on the host. The simulations with `testFull` (sbt 2): `test` takes
  * what did not change from its cache - but the test environment did change. */
export const DEFAULT_COMMANDS: Omit<StepCommands, 'deploy' | 'checkImport' | 'cleanup'> = {
  check: './helper.scala processFromSpec --check --from "$ORCH_SPEC_DIR" --json "$ORCH_PLAN_FILE"',
  merge: './helper.scala processFromSpec --merge --from "$ORCH_SPEC_DIR" --markers --yes --json "$ORCH_PLAN_FILE"',
  test: 'sbt --server -batch "compile; worker/test"',
  release: './helper.scala publish "$ORCH_VERSION"',
  simulate: 'sbt --server -batch simulation/testFull',
  // without «-»: the release itself - version and changelog on develop, the tag, develop into master, the next SNAPSHOT
  publish: './helper.scala publish "$ORCH_VERSION"',
};
export const DEFAULT_RELEASE_TAG = 'v{version}';
export const DEFAULT_TIMEOUT_MINUTES = 30;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** A project as configured - or what is wrong with it. */
export function parseProject(v: unknown): Project | string {
  if (!isObject(v)) return 'a project is no object';
  const name = text(v.name);
  if (!name) return 'a project has no name';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return `the name of the project «${name}» is not lower case with digits and «-»`;
  const repo = text(v.repo);
  if (!repo) return `the project «${name}» has no repo`;
  // the URL is in the logs of the runs and in their status - a token in it would be too
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/@]*:[^/@]*@/i.test(repo)) return `the repo of the project «${name}» has a password or token in its URL - use SSH or a credential helper of git`;
  // over http(s) what stands alone before «@» may be a token too (https://<token>@host/…) - `ssh://git@host/…` names the user
  if (/^https?:\/\/[^/@]*@/i.test(repo)) return `the repo of the project «${name}» has a user or token in its URL - over http(s) leave it away and use a credential helper of git, or use SSH`;
  const path = (text(v.path) ?? '').replace(/^\/+|\/+$/g, '');
  if (path.split('/').includes('..')) return `the path of the project «${name}» leaves the repo: «${path}»`;
  const commands = isObject(v.commands) ? v.commands : {};
  const deploy = text(commands.deploy);
  if (!deploy) return `the project «${name}» has no command «deploy» - how its version gets to the test environment`;
  const host = v.gitHost;
  if (host !== undefined && !(isObject(host) && host.kind === 'github' && text(host.repo)))
    return `the gitHost of the project «${name}» is not {"kind": "github", "repo": "<owner>/<name>"}`;
  const timeout = v.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES;
  if (typeof timeout !== 'number' || !(timeout > 0)) return `timeoutMinutes of the project «${name}» is no number above 0`;
  const testUrl = text(v.testUrl);
  // the studio keeps one spec for all its projects - where is a setting of the studio, not of a project
  if (v.spec !== undefined && v.spec !== 'studio')
    return `the spec of the project «${name}» is not "studio" - the studio keeps one spec for all its projects (STUDIO_SPEC_STORE_DIR or STUDIO_DB_URL)`;
  const checkImport = text(commands.checkImport);
  const cleanup = text(commands.cleanup);
  const docs = text(commands.docs);
  const releaseTag = text(v.releaseTag) ?? DEFAULT_RELEASE_TAG;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(releaseTag.replace('{version}', '0.0.0')) || !releaseTag.includes('{version}') || releaseTag.includes('..'))
    return `releaseTag of the project «${name}» is no name of a tag with {version}: «${releaseTag}»`;
  const masterPullRequest = v.masterPullRequest === true;
  if (masterPullRequest && !isObject(host)) return `the project «${name}» has masterPullRequest but no gitHost to open the pull request on`;
  // the publish of the helper merges develop into master itself
  if (masterPullRequest && !text(commands.publish))
    return `the project «${name}» has masterPullRequest - it needs its own command «publish» that leaves master alone ($ORCH_MASTER_PR)`;
  return {
    name,
    repo,
    path,
    develop: text(v.develop) ?? 'develop',
    master: text(v.master) ?? 'master',
    ...(isObject(host) ? { gitHost: { kind: 'github' as const, repo: text(host.repo)!, ...(text(host.api) ? { api: text(host.api)! } : {}) } } : {}),
    autoMerge: v.autoMerge === true,
    releaseTag,
    masterPullRequest,
    ...(testUrl ? { testUrl } : {}),
    ...(v.spec === 'studio' ? { specInStudio: true } : {}),
    timeoutMinutes: timeout,
    commands: {
      check: text(commands.check) ?? DEFAULT_COMMANDS.check,
      merge: text(commands.merge) ?? DEFAULT_COMMANDS.merge,
      test: text(commands.test) ?? DEFAULT_COMMANDS.test,
      release: text(commands.release) ?? DEFAULT_COMMANDS.release,
      deploy,
      simulate: text(commands.simulate) ?? DEFAULT_COMMANDS.simulate,
      ...(checkImport ? { checkImport } : {}),
      publish: text(commands.publish) ?? DEFAULT_COMMANDS.publish,
      ...(docs ? { docs } : {}),
      ...(cleanup ? { cleanup } : {}),
    },
  };
}

/** The projects of a configuration - or the first thing that is wrong. */
export function parseProjects(v: unknown): Project[] | string {
  if (!isObject(v) || !Array.isArray(v.projects)) return 'no list «projects»';
  return projectList(v.projects);
}

function projectList(list: unknown[]): Project[] | string {
  const parsed = list.map(parseProject);
  const wrong = parsed.find((p) => typeof p === 'string');
  if (typeof wrong === 'string') return wrong;
  const projects = parsed as Project[];
  const twice = projects.find((p, i) => projects.findIndex((q) => q.name === p.name) !== i);
  return twice ? `the project «${twice.name}» is there twice` : projects;
}

/** A repo of the company the studio looks for projects in - `path` limits it to a folder (`projects`),
  * `exclude` leaves projects out by name (one without a place on the test environment). */
export type DiscoveryRepo = { repo: string; path: string; gitHost?: Json; exclude?: string[] };

/** Where the studio finds the projects itself (step 6.8): the repos and the template of their projects. */
export type Discovery = {
  repos: DiscoveryRepo[];
  /** a project as configured, without name, repo and path - `{name}` in its texts is the project's name */
  template: Json;
  /** the branch the projects are read from - the template's `develop` */
  branch: string;
  /** how often the repos are read again */
  everyMinutes: number;
};

/** The projects of the configuration and, if it has one, where the studio finds more. */
export type ProjectsConfig = { projects: Project[]; discovery?: Discovery };

export const DEFAULT_DISCOVERY_MINUTES = 10;

/** `{name}` in every text of `v` - not `{version}`, the release fills that in. */
const filled = (v: unknown, name: string): unknown =>
  typeof v === 'string' ? v.replaceAll('{name}', name)
    : Array.isArray(v) ? v.map((x) => filled(x, name))
    : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, filled(x, name)]))
    : v;

/** The project `name` at `path` of a repo, from the template - or what is wrong with it. */
export function projectFromTemplate(d: Pick<Discovery, 'template'>, repo: DiscoveryRepo, name: string, path: string): Project | string {
  const t = filled(d.template, name) as Json;
  const gitHost = repo.gitHost ?? t.gitHost;
  return parseProject({ ...t, name, repo: repo.repo, path, ...(gitHost !== undefined ? { gitHost } : {}) });
}

function parseDiscovery(v: unknown): Discovery | string {
  if (!isObject(v)) return '«discover» is no object';
  if (!Array.isArray(v.repos) || !v.repos.length) return '«discover» has no list «repos»';
  if (!isObject(v.template)) return '«discover» has no «template» - a project without name, repo and path';
  const repos: DiscoveryRepo[] = [];
  for (const r of v.repos) {
    if (!isObject(r) || !text(r.repo)) return 'a repo of «discover» has no «repo»';
    const path = (text(r.path) ?? '').replace(/^\/+|\/+$/g, '');
    if (path.split('/').includes('..')) return `the path of the repo ${text(r.repo)} leaves the repo: «${path}»`;
    if (r.exclude !== undefined && !(Array.isArray(r.exclude) && r.exclude.every((x) => typeof x === 'string')))
      return `«exclude» of the repo ${text(r.repo)} is no list of names`;
    const exclude = (r.exclude as string[] | undefined)?.map((x) => x.trim()).filter(Boolean);
    repos.push({ repo: text(r.repo)!, path, ...(r.gitHost !== undefined ? { gitHost: r.gitHost as Json } : {}), ...(exclude?.length ? { exclude } : {}) });
  }
  const template = v.template;
  // the template and each repo as a project would be: what is wrong shows at the start, not in a run
  for (const r of repos) {
    const sample = projectFromTemplate({ template }, r, 'example', 'example');
    if (typeof sample === 'string') return `the template of «discover» with ${r.repo}: ${sample}`;
  }
  const every = v.everyMinutes ?? DEFAULT_DISCOVERY_MINUTES;
  if (typeof every !== 'number' || !(every > 0)) return '«everyMinutes» of «discover» is no number above 0';
  return { repos, template, branch: text(template.develop) ?? 'develop', everyMinutes: every };
}

/** A configuration: its projects (`projects`) and where the studio finds more (`discover`) - at least one. */
export function parseConfig(v: unknown): ProjectsConfig | string {
  if (!isObject(v)) return 'no object';
  if (v.projects === undefined && v.discover === undefined) return 'no list «projects» and no «discover»';
  if (v.projects !== undefined && !Array.isArray(v.projects)) return '«projects» is no list';
  const projects = projectList((v.projects as unknown[] | undefined) ?? []);
  if (typeof projects === 'string') return projects;
  if (v.discover === undefined) return { projects };
  const discovery = parseDiscovery(v.discover);
  return typeof discovery === 'string' ? discovery : { projects, discovery };
}

export function loadConfig(file: string): ProjectsConfig | string {
  try {
    const parsed = parseConfig(JSON.parse(readFileSync(file, 'utf8')) as unknown);
    return typeof parsed === 'string' ? `${file}: ${parsed}` : parsed;
  } catch (e) {
    return `${file}: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** The folder of the repo in the workspace - the last part of its URL. */
export const repoName = (project: Pick<Project, 'repo'>) => project.repo.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop() || 'repo';

/**
 * The projects of a repo from the files of its branch: each folder with a `PROJECT.conf` (below `path`),
 * named as the folder - the repo itself if the file is at its top. What cannot be a project is skipped,
 * with the reason.
 */
export function projectsInRepo(files: string[], repo: DiscoveryRepo, d: Pick<Discovery, 'template'>): { projects: Project[]; skipped: string[] } {
  const below = repo.path ? `${repo.path}/` : '';
  const dirs = files.map((f) => f.trim()).filter((f) => f === 'PROJECT.conf' || f.endsWith('/PROJECT.conf'))
    .map((f) => f.slice(0, -'PROJECT.conf'.length).replace(/\/$/, ''))
    .filter((dir) => !below || dir.startsWith(below));
  return dirs.reduce<{ projects: Project[]; skipped: string[] }>((acc, dir) => {
    const name = dir ? dir.split('/').pop()! : repoName(repo);
    if (repo.exclude?.includes(name)) return acc;
    const p = projectFromTemplate(d, repo, name, dir);
    return typeof p === 'string' ? { ...acc, skipped: [...acc.skipped, `${repo.repo} ${dir || '.'}: ${p}`] } : { ...acc, projects: [...acc.projects, p] };
  }, { projects: [], skipped: [] });
}

/** The projects of the configuration and those found - one of the configuration wins over a found one of
  * the same name, a found one over a later found one. */
export const mergedProjects = (configured: Project[], found: Project[]): Project[] =>
  [...configured, ...found].filter((p, i, all) => all.findIndex((q) => q.name === p.name) === i);

/** The tag of the release `version` of a project. */
export const releaseTag = (project: Project, version: string) => project.releaseTag.replace('{version}', version);

/** The projects that keep their spec in the studio - in its one spec. */
export const inStudio = (projects: Project[]): Project[] => projects.filter((p) => p.specInStudio);

/** `orch-spec/<project>/<work>` (P5). */
export const workBranch = (project: Project, work: string) => `orch-spec/${project.name}/${work}`;
