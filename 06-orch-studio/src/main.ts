// Orch Studio - `npm start` (in the image `node src/main.ts`): the settings from the environment
// (config.ts), the skills of the studio and of the company (skills.ts), then http://<host>:<port>/site/.
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { PROVIDER } from './ai.ts';
import { studioApp } from './app.ts';
import { studioAuth } from './auth.ts';
import { configFromEnv, describeAi, describeAuth, type StudioConfig } from './config.ts';
import { companyDocs, describeDocsJar } from './docs.ts';
import { consoleLog as log } from './log.ts';
import { inStudio } from './run/project.ts';
import { canHandOver, depsFromEnv, platformFromEnv, type Platform } from './run/setup.ts';
import { appsSource, folderHints, folderSource, siteOf } from './site.ts';
import { BUILT_IN_SKILLS, loadSkills, skillLabel } from './skills.ts';
import { specStoreFromEnv } from './spec/setup.ts';

/** A setting or a skill that is wrong ends the start with one line that names it - no stack trace. */
function stop(what: string, error: unknown): never {
  log.error(`Orch Studio does not start - ${what}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const config: StudioConfig = (() => { try { return configFromEnv(); } catch (e) { return stop('the settings', e); } })();
const apps = appsSource(config.appsDir);
const skills = config.ai ? loadSkills(PROVIDER, [...(config.skillsDir ? [config.skillsDir] : []), BUILT_IN_SKILLS]) : [];
if (typeof skills === 'string') stop('a skill of the AI', skills);

// the documentation of the company from its jar - its newest version, unpacked in the workspace. The start
// does not wait for the repository: the studio serves the version it unpacked before, and looks for a newer
// one once it listens
const docs = config.siteJar
  ? companyDocs({ jar: config.siteJar, cacheDir: join(depsFromEnv(process.env, log).workspace, '_site'), log })
  : undefined;
const docsBefore = docs?.start();

const runs = await platformFromEnv(process.env, process.cwd(), log).catch((e: unknown) => stop('the projects', e));
// «Freigeben» looks for new documentation after its release - the projects read through, not copied: found
// ones change while the studio runs (step 6.8)
const platform: Platform | undefined = runs && docs
  ? { get projects() { return runs.projects; }, deps: { ...runs.deps, docs }, ...(runs.refresh ? { refresh: runs.refresh } : {}), ...(runs.discovery ? { discovery: runs.discovery } : {}) }
  : runs;

// the one spec of the studio - a folder or a database that is not there ends the start
const specStore = await specStoreFromEnv(process.env, platform).catch((e: unknown) => stop('the spec of the studio (STUDIO_SPEC_STORE_DIR, STUDIO_DB_URL)', e));

const site = siteOf([
  folderHints([{ app: 'spec', dir: config.specDir }, { app: 'ops', dir: config.opsDir }]),
  apps,
  // the jar first: once a version is loaded it is the documentation; before that the folder
  docs?.source,
  config.siteDir ? folderSource(config.siteDir) : undefined,
]);
const url = `http://${config.host}:${config.port}`;

const auth = config.auth ? studioAuth(config.auth, { log }) : undefined;

const server = serve({ fetch: studioApp({ site, ai: config.ai, skills, log, platform, auth, specStore }).fetch, port: config.port, hostname: config.host }, () => {
  log.info(`Orch Studio on ${url}`);
  if (!apps) log.warn(`no orch-doc, orch-spec, orch-ops in ${config.appsDir} (STUDIO_APPS_DIR)`);
  if (docs && config.siteJar) {
    const from = describeDocsJar(config.siteJar);
    const until = config.siteDir ? `the folder ${config.siteDir}` : 'none';
    log.info(`Documentation: ${docsBefore ? `version ${docsBefore}, as loaded before` : until} - looking for the newest in ${from} (STUDIO_SITE_JAR)`);
    // what fails is in the log already (docs.ts) - the studio goes on with what it has
    void docs.load().then((r) => {
      if (r.status === 'loaded') log.info(`Documentation: version ${r.version} of ${from}${r.changed ? '' : ' - it is the newest'}`);
      else if (r.status === 'none') log.warn(`Documentation: none published yet in ${from} - ${until} until then`);
    });
  } else log.info(`Documentation: ${config.siteDir ?? 'none (STUDIO_SITE_DIR, STUDIO_SITE_JAR)'}`);
  log.info(`  orch-doc  ${url}/site/`);
  log.info(`  orch-spec ${url}/site/spec/`);
  log.info(`  orch-ops  ${url}/site/ops/`);
  log.info(config.ai
    ? `AI: on - ${describeAi(config.ai)}, skills: ${skills.length ? skills.map(skillLabel).join(', ') : 'none - orch-spec shows no AI'}`
    : 'AI: off - without STUDIO_AI_ANTHROPIC_API_KEY orch-spec shows no AI');
  log.info(platform
    ? `Runs: on - ${platform.projects.map((p) => p.name).join(', ') || 'no project'}; workspace ${platform.deps.workspace}`
    : 'Runs: off - without STUDIO_PROJECTS orch-spec shows no buttons');
  log.info(specStore
    ? `Spec in the studio: ${inStudio(platform?.projects ?? []).map((p) => p.name).join(', ') || 'no project yet (open for projects from Git)'} - ${specStore.where}`
    : 'Spec in the studio: none - no project with "spec": "studio"; orch-spec keeps it in a folder or in SharePoint');
  if (config.auth) log.info(`Login: on - ${describeAuth(config.auth)}`);
  else log.warn('Login: off - without STUDIO_AUTH_ISSUER whoever reaches the studio may do everything');
  const noHandOver = platform?.projects.filter((p) => p.gitHost && !canHandOver(platform.deps, p)).map((p) => p.name) ?? [];
  if (noHandOver.length) log.warn(`«Übergeben» and «Freigeben»: off for ${noHandOver.join(', ')} - without STUDIO_GIT_TOKEN orch-spec does not offer them`);
});
// a port that is taken (or not allowed) - one line, as a wrong setting
server.on('error', (e) => stop(`the port ${config.port}`, e));
// `docker stop` sends SIGTERM to the studio (PID 1 in the image) - it ends at once, as the JVM did,
// instead of being killed after the grace period; a request still running ends with it
const shutdown = (signal: string) => {
  log.info(`Orch Studio stops (${signal})`);
  server.close();
  // the connections to the database end with the process
  process.exit(0);
};
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
