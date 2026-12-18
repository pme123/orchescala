// The settings of a company's studio - all from the environment. The company configures the image
// (E28), it does not build one: its documentation, the folders of orch-spec and orch-ops, its skills
// and the key of the AI. A wrong setting ends the start with one line that names it.
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { DocsJar } from './docs.ts';

/** The AI of the studio (E23) - the key stays on the server. orch-spec only learns that the AI is on
  * and which model answers (`GET /ai/config`); its agent runs on the studio (see ai.ts). */
export type AiConfig = {
  /** the key of the Claude API - the company's, not a person's */
  apiKey: string;
  /** only for a key that is not scoped to a workspace - the API then wants it */
  workspaceId?: string;
  /** the model of a skill that names none - whatever orch-spec sends */
  model: string;
  /** the Claude API - another one for a gateway of the company (or a test) */
  baseUrl: string;
};

/** The login of the studio (P9) - OpenID Connect against the identity provider of the company: the identity
  * broker, Entra directly, locally a Keycloak. The studio signs in itself, see auth.ts. */
export type AuthConfig = {
  /** the issuer as the provider names itself - its discovery document is below it */
  issuer: string;
  clientId: string;
  /** the secret of the client - never logged; none for a public client (PKCE alone) */
  clientSecret?: string;
  scopes: string;
  /** where the ID token has the roles of the person: a path of claims (`roles`, `resource_access.<client>.roles`) */
  rolesClaim: string;
  /** the address people reach the studio at - the provider answers there, the cookie of the session belongs to it */
  publicUrl: string;
  /** how long a session lasts */
  sessionMinutes: number;
};

export type StudioConfig = {
  port: number;
  /** the address it listens on - `localhost` by default; `0.0.0.0` in a container */
  host: string;
  /** orch-doc, orch-spec and orch-ops as Orchescala builds them (04-orch-doc/bundle/orch-doc-site) */
  appsDir: string;
  /** the company's documentation (e.g. `00-docs/site` after prepareDocs) - none: the apps without it */
  siteDir?: string;
  /** the company's documentation as the jar it publishes (docs.ts) - its newest version wins over `siteDir` */
  siteJar?: DocsJar;
  /** the company folders of orch-spec and orch-ops - shown on their start screen */
  specDir?: string;
  opsDir?: string;
  /** the skills of the company - one there wins over the studio's with the same path */
  skillsDir?: string;
  /** the AI - none: off, orch-spec shows nothing of AI */
  ai?: AiConfig;
  /** the login - none: whoever reaches the studio may do everything (PoC, `localhost`) */
  auth?: AuthConfig;
};

/** Next to the gateways of the demo (8889) and the preview (8890); the stack studio/ maps it to 8881. */
export const DEFAULT_PORT = 8880;
export const DEFAULT_MODEL = 'claude-opus-5-5';
export const ANTHROPIC_URL = 'https://api.anthropic.com';
/** In the image: the apps next to the studio (see Dockerfile). */
export const DEFAULT_APPS_DIR = resolve(import.meta.dirname, '..', 'apps');

type Env = Record<string, string | undefined>;

/** The base URL of the Claude API as `new URL` reads it - or why it is none. */
export function apiUrl(baseUrl: string): URL | string {
  try {
    const url = new URL(`${baseUrl}/v1/messages`);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? url : `STUDIO_AI_ANTHROPIC_URL is no http(s) URL: «${baseUrl}»`;
  } catch {
    return `STUDIO_AI_ANTHROPIC_URL is no http(s) URL: «${baseUrl}»`;
  }
}

/** The AI from the environment - none without `STUDIO_AI_ANTHROPIC_API_KEY`: then it is off.
  *   - `STUDIO_AI_ANTHROPIC_API_KEY` the key (the switch)
  *   - `STUDIO_AI_ANTHROPIC_WORKSPACE_ID` only if the API asks for it
  *   - `STUDIO_AI_MODEL` default DEFAULT_MODEL
  *   - `STUDIO_AI_ANTHROPIC_URL` default ANTHROPIC_URL - one that is no http(s) URL ends the start */
export function aiFromEnv(env: Env): AiConfig | undefined {
  const get = (name: string) => env[name]?.trim() || undefined;
  const apiKey = get('STUDIO_AI_ANTHROPIC_API_KEY');
  if (!apiKey) return undefined;
  const baseUrl = get('STUDIO_AI_ANTHROPIC_URL')?.replace(/\/+$/, '') ?? ANTHROPIC_URL;
  const url = apiUrl(baseUrl);
  if (typeof url === 'string') throw new Error(url);
  const workspaceId = get('STUDIO_AI_ANTHROPIC_WORKSPACE_ID');
  return { apiKey, ...(workspaceId ? { workspaceId } : {}), model: get('STUDIO_AI_MODEL') ?? DEFAULT_MODEL, baseUrl };
}

export const DEFAULT_SCOPES = 'openid profile email';
export const DEFAULT_ROLES_CLAIM = 'roles';
/** A working day. */
export const DEFAULT_SESSION_MINUTES = 480;
const AUTH_SETTINGS = ['STUDIO_AUTH_CLIENT_ID', 'STUDIO_AUTH_CLIENT_SECRET', 'STUDIO_AUTH_ROLES_CLAIM', 'STUDIO_AUTH_SCOPES', 'STUDIO_AUTH_SESSION_MINUTES'];

/** The login from the environment - none without `STUDIO_AUTH_ISSUER`: then there is none.
  *   - `STUDIO_AUTH_ISSUER` the issuer of the provider (the switch), e.g. `https://<keycloak>/realms/<realm>`
  *   - `STUDIO_AUTH_CLIENT_ID`, `STUDIO_AUTH_CLIENT_SECRET` the client of the studio there
  *   - `STUDIO_AUTH_ROLES_CLAIM` default `roles`; `STUDIO_AUTH_SCOPES` default DEFAULT_SCOPES
  *   - `STUDIO_AUTH_SESSION_MINUTES` default DEFAULT_SESSION_MINUTES
  *   - `STUDIO_PUBLIC_URL` default `http://localhost:<port>`
  * A setting of the login without the issuer ends the start: the studio would run open without a word. */
export function authFromEnv(env: Env, port: number): AuthConfig | undefined {
  const get = (name: string) => env[name]?.trim() || undefined;
  const url = (name: string, value: string) => {
    try {
      const u = new URL(value);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) return u;
    } catch { /* no URL */ }
    throw new Error(`${name} is no http(s) URL: «${value}»`);
  };
  const issuer = get('STUDIO_AUTH_ISSUER');
  if (!issuer) {
    const stray = AUTH_SETTINGS.find(get);
    if (stray) throw new Error(`${stray} is set without STUDIO_AUTH_ISSUER - the studio would run without login`);
    return undefined;
  }
  url('STUDIO_AUTH_ISSUER', issuer);
  const clientId = get('STUDIO_AUTH_CLIENT_ID');
  if (!clientId) throw new Error('STUDIO_AUTH_CLIENT_ID is missing - the login (STUDIO_AUTH_ISSUER) needs the client of the studio');
  const minutesText = get('STUDIO_AUTH_SESSION_MINUTES');
  const sessionMinutes = minutesText === undefined ? DEFAULT_SESSION_MINUTES : Number(minutesText);
  if (!Number.isInteger(sessionMinutes) || sessionMinutes <= 0) throw new Error(`STUDIO_AUTH_SESSION_MINUTES is no number of minutes: «${minutesText}»`);
  const clientSecret = get('STUDIO_AUTH_CLIENT_SECRET');
  const publicUrl = get('STUDIO_PUBLIC_URL');
  return {
    issuer, clientId, ...(clientSecret ? { clientSecret } : {}),
    scopes: get('STUDIO_AUTH_SCOPES') ?? DEFAULT_SCOPES,
    rolesClaim: get('STUDIO_AUTH_ROLES_CLAIM') ?? DEFAULT_ROLES_CLAIM,
    publicUrl: publicUrl ? url('STUDIO_PUBLIC_URL', publicUrl).origin : `http://localhost:${port}`,
    sessionMinutes,
  };
}

/** The login for the log - never the secret. */
export const describeAuth = (auth: AuthConfig) => `${auth.issuer}, client ${auth.clientId}, roles in «${auth.rolesClaim}», back to ${auth.publicUrl}`;

/** The jar of the company's documentation (docs.ts): `STUDIO_SITE_JAR` - the URL of the artifact in the
  * repository of the company, or its folder on disk (`~/…` is the home folder) - and, for a repository that
  * asks, `STUDIO_SITE_JAR_USER` and `STUDIO_SITE_JAR_PASSWORD`. None without `STUDIO_SITE_JAR`. */
export function siteJarFromEnv(env: Env, cwd = process.cwd()): DocsJar | undefined {
  const get = (name: string) => env[name]?.trim() || undefined;
  const [location, user, password] = [get('STUDIO_SITE_JAR'), get('STUDIO_SITE_JAR_USER'), get('STUDIO_SITE_JAR_PASSWORD')];
  if (location === undefined) {
    if (user || password) throw new Error('STUDIO_SITE_JAR_USER and STUDIO_SITE_JAR_PASSWORD are set, but not STUDIO_SITE_JAR');
    return undefined;
  }
  if (!user !== !password) throw new Error('STUDIO_SITE_JAR_USER and STUDIO_SITE_JAR_PASSWORD belong together - one of them is missing');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(location)) {
    const url = (() => { try { return new URL(location); } catch { return undefined; } })();
    if (!url || !/^https?:$/.test(url.protocol)) throw new Error(`STUDIO_SITE_JAR is no URL with http or https: «${location}»`);
    if (url.username || url.password) throw new Error('STUDIO_SITE_JAR has a user in the URL - set STUDIO_SITE_JAR_USER and STUDIO_SITE_JAR_PASSWORD');
    // the versions and the jars are below it
    if (url.search || url.hash) throw new Error('STUDIO_SITE_JAR is the folder of the artifact - a URL without «?» and «#»');
    if (user && url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      throw new Error('STUDIO_SITE_JAR with a user needs https - the password would go over the network as it is');
    return { location, ...(user && password ? { user, password } : {}) };
  }
  if (user) throw new Error('STUDIO_SITE_JAR is a folder - STUDIO_SITE_JAR_USER and STUDIO_SITE_JAR_PASSWORD are for a repository');
  const path = location === '~' || location.startsWith('~/') ? join(homedir(), location.slice(2)) : location;
  return { location: isAbsolute(path) ? path : resolve(cwd, path) };
}

/** The settings from the environment: `STUDIO_PORT`, `STUDIO_HOST`, `STUDIO_APPS_DIR`, `STUDIO_SITE_DIR`,
  * `STUDIO_SPEC_DIR`, `STUDIO_OPS_DIR`, `STUDIO_SKILLS_DIR` (paths absolute or relative to `cwd`; a folder
  * of the company that is set must exist), the jar of the documentation (`STUDIO_SITE_JAR*`, see
  * siteJarFromEnv), the AI (`STUDIO_AI_*`, see aiFromEnv) and the login (`STUDIO_AUTH_*`,
  * `STUDIO_PUBLIC_URL`, see authFromEnv). */
export function configFromEnv(env: Env = process.env, cwd = process.cwd()): StudioConfig {
  const get = (name: string) => env[name]?.trim() || undefined;
  const path = (name: string) => {
    const p = get(name);
    return p === undefined ? undefined : isAbsolute(p) ? p : resolve(cwd, p);
  };
  const portText = get('STUDIO_PORT');
  const port = portText === undefined ? DEFAULT_PORT : Number(portText);
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) throw new Error(`STUDIO_PORT is no port: «${portText}»`);
  // a folder of the company that is set must be there - a typo would drop its documentation or replace
  // its reviewed skills by the studio's without a word
  const optional = (key: keyof StudioConfig, name: string) => {
    const p = path(name);
    if (p === undefined) return {};
    const isDir = (() => { try { return statSync(p).isDirectory(); } catch { return false; } })();
    if (!isDir) throw new Error(`${name} is no folder: «${p}»`);
    return { [key]: p };
  };
  const ai = aiFromEnv(env);
  const auth = authFromEnv(env, port);
  const siteJar = siteJarFromEnv(env, cwd);
  return {
    port,
    host: get('STUDIO_HOST') ?? 'localhost',
    appsDir: path('STUDIO_APPS_DIR') ?? DEFAULT_APPS_DIR,
    ...optional('siteDir', 'STUDIO_SITE_DIR'),
    ...(siteJar ? { siteJar } : {}),
    ...optional('specDir', 'STUDIO_SPEC_DIR'),
    ...optional('opsDir', 'STUDIO_OPS_DIR'),
    ...optional('skillsDir', 'STUDIO_SKILLS_DIR'),
    ...(ai ? { ai } : {}),
    ...(auth ? { auth } : {}),
  };
}

/** The AI for the log - never the key. */
export const describeAi = (ai: AiConfig) =>
  `anthropic, ${ai.model}${ai.workspaceId ? `, workspace ${ai.workspaceId}` : ''}, ${ai.baseUrl}`;
