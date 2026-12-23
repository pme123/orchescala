// The runs of the studio (E25): «Auf Testumgebung», «Übergeben» and «Freigeben». The studio offers them for the
// projects it is configured with - `GET /platform/config`:
//   {"enabled": true, "projects": [{"name": "democompany-customer", "testUrl": "…", "handOver": true}], "studioSpec": {"projects": ["…"]}}
// Without a studio, with runs off, or for a folder of another project orch-spec shows nothing of
// them - like the AI (ai/config.ts). The status of a run is the studio's `status.json`.

import { sameProject } from './projectName';

export type PlatformProject = {
  name: string;
  /** the app on the test environment */
  testUrl?: string;
  /** the studio can open the pull request - and release: both need the Git platform */
  handOver: boolean;
};
/** The one spec the studio keeps (P15) - the storage «Studio» (studioBackend.ts) - and the projects that keep
  * theirs in it. */
export type StudioSpec = { projects: string[] };
/** The studio finds the projects in Git (step 6.8): when it read the repos the last time, what went wrong
  * then, and whether a push reads them again (otherwise every few minutes and with «Neu lesen»). */
export type Discovery = { readAt: string | null; problems: string[]; push: boolean };
export type PlatformConfig = { enabled: boolean; projects: PlatformProject[]; studioSpec?: StudioSpec; discovery?: Discovery };
export const PLATFORM_OFF: PlatformConfig = { enabled: false, projects: [] };

/** On the origin of the page - the studio serves orch-spec and these paths. */
export const PLATFORM_CONFIG_PATH = '/platform/config';
/** «Neu lesen»: the studio reads the repos again and answers with the config after it */
export const PLATFORM_REFRESH_PATH = '/platform/refresh';
export const platformPath = (project: string, what: 'status' | 'preview' | 'test' | 'continue' | 'cancel' | 'hand-over' | 'release') =>
  `/platform/${encodeURIComponent(project)}/${what}`;

export type StepState = 'pending' | 'running' | 'ok' | 'failed';
export type RunStep = { name: string; state: StepState; durationMs?: number; expectedMs?: number };
export type Counts = { passed: number; failed: number };
export type PullRequest = { url: string; number: number; merged: boolean };

/** A run as the studio reports it. */
export type RunStatus = {
  runId: string;
  /** `test`: «Auf Testumgebung», `release`: «Freigeben» */
  kind: 'test' | 'release';
  project: string;
  /** `waiting`: a step failed - the run goes on after the fix; `error`: cancelled, or a «Freigeben» that
    * failed - it does not wait, the RE starts it again */
  state: 'running' | 'waiting' | 'ok' | 'error';
  startedBy: string;
  step: { index: number; of: number; name: string; since: string } | null;
  steps: RunStep[];
  work: string;
  workBranch: string;
  version: string | null;
  testUrl: string | null;
  pullRequest: PullRequest | null;
  tests: Counts | null;
  simulations: Counts | null;
  merge: Record<string, number> | null;
  waitingFor: 'developer' | 'ai' | null;
  error: { step: string; message: string; log: string; conflicts: string[] } | null;
  /** «Freigeben»: the tag of the release, the versions of the rounds it removed, and what did not work
    * without undoing the release */
  tag?: string | null;
  removed?: string[];
  warnings?: string[];
  /** «Freigeben»: the version of the company's documentation and catalog the studio serves since this release */
  docs?: string | null;
};

/** The open work of a project: its branch and the rounds that were ok. `released`: «Freigeben» has released
  * it - what is left is to close it, with «Freigeben» again. */
export type Work = {
  work: string;
  branch: string;
  rounds: { runId: string; version: string | null }[];
  pullRequest: PullRequest | null;
  released?: { version: string; tag: string };
};
export type ProjectStatus = { status: RunStatus | null; work: Work | null };
export const NO_STATUS: ProjectStatus = { status: null, work: null };

/** A file of the spec as it goes to the studio and comes back. */
export type SpecFile = { path: string; text?: string; base64?: string };
/** What the studio answers before a run: the plan of the merge and the spec on the branch. */
/** A file the merge changes. `drift`: its code differed from the spec before this change - `only`: the file
 *  changes because of that alone, `also`: and because of this change. */
export type PlanFile = { path: string; action: string; drift?: 'only' | 'also' };
export type Preview = {
  previewId: string;
  /** the open work - null: the run is the first of a new one and names it */
  work: string | null;
  plan: { summary: Record<string, number>; conflicts: string[]; files: PlanFile[] } | null;
  before: SpecFile[];
};

/** A run that holds its project: the spec of the project is locked, no second run. */
export const runOpen = (s: RunStatus | null | undefined): boolean => !!s && (s.state === 'running' || s.state === 'waiting');

/** The answer of `GET /platform/config` - anything unexpected counts as off. */
export function parsePlatformConfig(json: unknown): PlatformConfig {
  if (!json || typeof json !== 'object') return PLATFORM_OFF;
  const o = json as Record<string, unknown>;
  if (o.enabled !== true || !Array.isArray(o.projects)) return PLATFORM_OFF;
  const projects = (o.projects as unknown[]).flatMap((p): PlatformProject[] => {
    if (!p || typeof p !== 'object') return [];
    const { name, testUrl, handOver } = p as Record<string, unknown>;
    return typeof name === 'string' && name.trim()
      ? [{ name: name.trim(), ...(typeof testUrl === 'string' && testUrl.trim() ? { testUrl: testUrl.trim() } : {}), handOver: handOver === true }]
      : [];
  });
  const spec = o.studioSpec && typeof o.studioSpec === 'object' ? (o.studioSpec as Record<string, unknown>).projects : undefined;
  const inStudio = Array.isArray(spec) ? spec.flatMap(p => (typeof p === 'string' && p.trim() ? [p.trim()] : [])) : [];
  const discovery = parseDiscovery(o.discovery);
  return { enabled: true, projects, ...(inStudio.length ? { studioSpec: { projects: inStudio } } : {}), ...(discovery ? { discovery } : {}) };
}

function parseDiscovery(v: unknown): Discovery | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const { readAt, problems, push } = v as Record<string, unknown>;
  return {
    readAt: typeof readAt === 'string' && readAt ? readAt : null,
    problems: Array.isArray(problems) ? problems.filter((p): p is string => typeof p === 'string' && !!p.trim()) : [],
    push: push === true,
  };
}

/** Asks the studio - every failure (no studio, 404, no JSON) is «off». */
export async function loadPlatformConfig(fetchFn: typeof fetch = fetch): Promise<PlatformConfig> {
  try {
    const r = await fetchFn(PLATFORM_CONFIG_PATH, { headers: { Accept: 'application/json' }, cache: 'no-store' });
    return r.ok ? parsePlatformConfig(await r.json()) : PLATFORM_OFF;
  } catch {
    return PLATFORM_OFF;
  }
}

/** The project of the open folder the studio has runs for: the first name of `named` that is one of the
  * studio's - the project of what is open first, then those of the processes and pages of the folder (a
  * folder with several projects goes with what the RE works on). None: no buttons. */
export const projectOf = (config: PlatformConfig, named: (string | undefined)[]): PlatformProject | undefined =>
  config.enabled ? named.map(n => config.projects.find(p => sameProject(p.name, n))).find(p => !!p) : undefined;

/** A call of the studio: its answer, or the text it refuses with (`{"error": …}`). */
export async function callPlatform<T>(path: string, body?: unknown, fetchFn: typeof fetch = fetch): Promise<{ ok: T } | { error: string }> {
  try {
    const r = await fetchFn(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      cache: 'no-store',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await r.json().catch(() => undefined)) as unknown;
    if (r.ok && json && typeof json === 'object') return { ok: json as T };
    const error = json && typeof json === 'object' ? (json as { error?: unknown }).error : undefined;
    return { error: typeof error === 'string' && error ? error : `Das Studio antwortet mit ${r.status}.` };
  } catch {
    return { error: 'Keine Verbindung zum Studio.' };
  }
}

/** What the header says of a run: the step it is in, or what it ended with. */
export function runLabel(s: RunStatus): string {
  if (s.kind === 'release')
    return s.state === 'running' ? `Freigeben${s.step ? ` ${s.step.index}/${s.step.of} ${s.step.name}` : ' startet'}`
      : s.state === 'ok' ? `Freigegeben: ${s.version ?? s.runId}` : 'Freigeben gescheitert';
  if (s.state === 'running') return s.step ? `${s.step.index}/${s.step.of} ${s.step.name}` : 'Lauf startet';
  if (s.state === 'waiting') return `Lauf wartet: ${s.error?.step ?? ''}`.trim();
  if (s.state === 'ok') return `Auf Test: ${s.version ?? s.runId}`;
  return 'Lauf abgebrochen';
}

/** The name of a work: lower case, digits and «-» - it becomes part of the work branch. */
export const WORK_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** What is typed as the name of a work, as it may be: lower case, umlauts spelled out, a space (or «_», «.»,
  * «/») a «-», anything else left out - `Just checking` → `just-checking`. */
export const workName = (typed: string): string =>
  typed.toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s_./]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-');

export const PLAN_ACTION: Record<string, string> = { create: 'neu', update: 'aktualisiert', merged: 'gemergt', delete: 'gelöscht', conflict: 'Konflikt' };

/** «12 gemergt · 2 neu · 1 gelöscht» - what the merge does, without what stays. */
export const planLine = (summary: Record<string, number>): string =>
  Object.entries(PLAN_ACTION).flatMap(([action, word]) => (summary[action] ? [`${summary[action]} ${word}`] : [])).join(' · ') || 'keine Änderung im Code';

/** The files that change (also) because their code differed from the spec before - not what the RE changed. */
export const driftOf = (files: PlanFile[]): { only: string[]; also: string[] } => ({
  only: files.filter(f => f.drift === 'only').map(f => f.path),
  also: files.filter(f => f.drift === 'also').map(f => f.path),
});

/** What the RE reads about them - '' when code and spec were in sync. */
export function driftNote(files: PlanFile[]): string {
  const { only, also } = driftOf(files);
  return [
    ...(only.length ? [`${only.length === 1 ? 'Eine Datei ändert' : `${only.length} Dateien ändern`} sich nicht wegen dieser Änderung: Der Code wich dort schon vorher von der Spez ab.`] : []),
    ...(also.length ? [`${also.length === 1 ? 'Eine Datei wich' : `${also.length} Dateien wichen`} schon vorher ab und ${also.length === 1 ? 'ändert' : 'ändern'} sich auch wegen dieser Änderung.`] : []),
    ...(only.length || also.length ? ['Der Merge bringt dort den Stand der Spez in den Code – die Entwicklung sollte das prüfen.'] : []),
  ].join(' ');
}

/** The same for the commit of the run - what development reads there; '' when there is nothing. */
export function driftForCommit(files: PlanFile[]): string {
  const { only, also } = driftOf(files);
  return [
    ...(only.length ? ['Nicht von dieser Änderung – der Code wich schon vorher von der Spez ab:', ...only.map(f => `- ${f}`)] : []),
    ...(also.length ? ['Auch von dieser Änderung – der Code wich schon vorher von der Spez ab:', ...also.map(f => `- ${f}`)] : []),
  ].join('\n');
}

export const duration = (ms: number): string => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);
