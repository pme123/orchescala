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
import { canHandOver, depsFromEnv, platformFromEnv } from './run/setup.ts';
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

// the documentation of the company from its jar - its newest version, unpacked in the workspace. A repository
// that does not answer does not stop the start: after LOOK_TIMEOUT_MS the studio serves what it has
const docs = config.siteJar
  ? companyDocs({ jar: config.siteJar, cacheDir: join(depsFromEnv(process.env, log).workspace, '_site'), log })
  : undefined;
const docsAtStart = await docs?.load();

const runs = (() => { try { return platformFromEnv(process.env, process.cwd(), log); } catch (e) { return stop('the projects', e); } })();
// «Freigeben» looks for new documentation after its release
const platform = runs && docs ? { ...runs, deps: { ...runs.deps, docs } } : runs;

// the spec of the projects that keep it in the studio - a database that is not there ends the start
const specStore = await specStoreFromEnv(process.env, platform).catch((e: unknown) => stop('the database of the spec (STUDIO_DB_URL)', e));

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
  if (config.siteJar) {
    const from = describeDocsJar(config.siteJar);
    if (docsAtStart?.status === 'loaded') log.info(`Documentation: version ${docsAtStart.version} of ${from} (STUDIO_SITE_JAR)`);
    else if (docs?.version()) log.info(`Documentation: version ${docs.version()} of ${from}, as loaded before (STUDIO_SITE_JAR)`);
    else log.warn(`Documentation: ${docsAtStart?.status === 'none' ? 'none published yet in' : 'not loaded from'} ${from} (STUDIO_SITE_JAR) - ${config.siteDir ? `the folder ${config.siteDir} until then` : 'none until then'}`);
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
  const inStudio = platform?.projects.filter((p) => p.specFolder).map((p) => (p.specFolder === p.name ? p.name : `${p.name} (${p.specFolder})`)) ?? [];
  log.info(specStore
    ? `Spec in the studio: ${inStudio.join(', ')} - ${specStore.where}`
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
