// The login of the studio (P9, step 6.5): OpenID Connect against the identity provider of the company - the
// identity broker, Entra directly, locally a Keycloak. The studio does the login itself (Authorization Code
// with PKCE, as a client with its secret) and keeps what the provider answers: the browser only gets a
// session cookie it cannot read (HttpOnly). No token reaches orch-spec.
//
//   GET  /auth/login?to=<path>   to the provider - and back to `to` afterwards
//   GET  /auth/callback          the provider's answer: the code becomes a session
//   POST /auth/logout            the session ends, on to the provider that ends its own (a form posts it)
//   GET  /auth/me                who is signed in: `{"enabled": true, "user": {"name", "email", "roles", "edit"}}`,
//                                401 without a session - `{"enabled": false}` for a studio without login
//
// With a login every other route asks for a session and a role: `spec.view` reads (GET, HEAD), `spec.edit`
// does everything else - the runs and the AI. Who has `spec.edit` may read too. A page without a session goes to
// the login, a call answers 401; without the role 403. A call that changes something must come from the
// studio's own pages (Origin). The one exception: a push of the Git platform (`POST /platform/push`), signed
// with a secret of its own (run/push.ts).
//
// The sessions live in the memory of the studio: after a restart everybody signs in again - with the session
// of the provider still there, that is one redirect. The roles are those of the sign-in. A login that has begun
// is kept by the browser, in a cookie the studio signs: the studio holds nothing for somebody who is not signed in.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import type { AuthConfig } from './config.ts';
import type { Log } from './log.ts';
import { PUSH_PATH } from './run/push.ts';

export const ROLE_VIEW = 'spec.view';
export const ROLE_EDIT = 'spec.edit';
export const SESSION_COOKIE = 'orch_studio_session';
export const LOGIN_COOKIE = 'orch_studio_login';
/** The cookies of the studio at this address. A cookie belongs to a host name, not to a port: two studios
  * on one host - 8880 and 8881 on localhost - would take each other's session, so the port is in the name. */
export function cookieNames(publicUrl: string): { session: string; login: string } {
  const port = new URL(publicUrl).port;
  const suffix = port ? `_${port}` : '';
  return { session: `${SESSION_COOKIE}${suffix}`, login: `${LOGIN_COOKIE}${suffix}` };
}
/** How long a login may take, from the redirect to the provider to its answer. */
export const LOGIN_MINUTES = 10;
/** The most a call of the provider may take. */
export const IDP_TIMEOUT_MS = 15_000;
/** How long the studio trusts what it read of the provider (its endpoints, its keys). */
const PROVIDER_MINUTES = 10;
/** The longest path a login comes back to - it travels in the cookie of the login. */
const MAX_TO = 1024;
const MAX_SESSIONS = 10_000;
/** How far the clocks of the studio and the provider may be apart: a token of Entra counts from its second on (`nbf`). */
const CLOCK_SKEW_SECONDS = 30;

/** Who is signed in - `roles`: the roles of the studio the account has. */
export type User = { sub: string; name: string; email: string; roles: string[] };
type Session = { user: User; idToken: string; expiresAt: number };
/** A login that has begun: what the provider's answer is checked against, and where to afterwards. */
type Begun = { nonce: string; verifier: string; to: string; expiresAt: number };
type Provider = { authorization: string; token: string; jwks: string; endSession?: string; basic: boolean };
type Json = Record<string, unknown>;

export type Auth = {
  /** before every other route: a session, and the role for what is asked */
  guard: MiddlewareHandler;
  routes(app: Hono): void;
  /** who sent this request - for the author of a commit */
  userOf(req: Request): User | undefined;
};

export type AuthDeps = { log: Log; fetchFn?: typeof fetch; now?: () => number };

export const MESSAGES = {
  signedOut: 'Die Anmeldung ist abgelaufen – die Seite neu laden und nochmals anmelden.',
  noRole: `Dein Konto hat keine Rolle für das Studio («${ROLE_VIEW}» oder «${ROLE_EDIT}»).`,
  viewOnly: `Dafür braucht es die Rolle «${ROLE_EDIT}» – dein Konto darf nur lesen («${ROLE_VIEW}»).`,
  foreign: 'Die Anfrage kommt nicht von den Seiten des Studios.',
} as const;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const random = () => randomBytes(32).toString('base64url');
/** What `random` gives - a state of a login. */
const STATE = /^[A-Za-z0-9_-]{43}$/;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** A cookie of the request - `` if it has none of that name. */
export function cookieOf(req: Request, name: string): string {
  const found = (req.headers.get('cookie') ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return found ? found.slice(name.length + 1) : '';
}

/** An endpoint of the provider with these parameters - what it has in its own query stays (RFC 6749, 3.1). */
function withQuery(endpoint: string, params: Record<string, string>): string {
  const url = new URL(endpoint);
  Object.entries(params).forEach(([name, value]) => url.searchParams.set(name, value));
  return url.toString();
}

/** The roles of the studio in the claims, at the path `claim` (`roles`, `resource_access.orch-studio.roles`, ...). */
export function rolesOf(claims: JWTPayload, claim: string): string[] {
  // a claim of that very name first: a name may have dots of its own (`https://bank.example/roles`)
  const at = Object.hasOwn(claims, claim) ? claims[claim] : claim.split('.').reduce<unknown>((v, key) => (isObject(v) ? v[key] : undefined), claims);
  const all = Array.isArray(at) ? at.filter((r): r is string => typeof r === 'string') : [];
  return [ROLE_VIEW, ROLE_EDIT].filter((r) => all.includes(r));
}

export const canEdit = (user: User) => user.roles.includes(ROLE_EDIT);
export const canView = (user: User) => canEdit(user) || user.roles.includes(ROLE_VIEW);

/** A small page of the studio itself - when there is no orch-spec to say it. */
const page = (status: number, title: string, body: string) =>
  new Response(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(title)} – Orch Studio</title>`
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<style>body{font:15px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.5rem;color:#1f2933}'
    + 'h1{font-size:1.25rem}a,button{color:#0b5fff;font:inherit;background:none;border:0;padding:0;cursor:pointer;text-decoration:underline}</style>'
    + `</head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );
const CALLBACK_PATH = '/auth/callback';
const LOGIN_AGAIN = '<p><a href="/auth/login">Nochmals anmelden</a></p>';
const LOGOUT_FORM = '<form method="post" action="/auth/logout"><button>Abmelden und mit einem anderen Konto anmelden</button></form>';

export function studioAuth(config: AuthConfig, deps: AuthDeps): Auth {
  const { log } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? Date.now;
  const origin = new URL(config.publicUrl).origin;
  const secure = origin.startsWith('https:');
  const redirectUri = `${origin}${CALLBACK_PATH}`;
  const sessions = new Map<string, Session>();
  // The logins that have begun are kept by the browsers that began them - in a cookie signed with this key -,
  // not by the studio: whoever asks for a thousand logins takes nobody else's away. After a restart the key
  // is another one, and a login in progress begins again.
  const loginKey = randomBytes(32);
  const provided = new Map<'provider', { value: Provider; until: number }>();
  const keySets = new Map<'keys', { value: JSONWebKeySet; until: number }>();

  /** No more than `max` entries, none that has expired - the oldest go first. */
  const prune = <T extends { expiresAt: number }>(map: Map<string, T>, max: number) => {
    [...map].filter(([, v]) => v.expiresAt <= now()).forEach(([k]) => map.delete(k));
    [...map.keys()].slice(0, Math.max(0, map.size - max)).forEach((k) => map.delete(k));
  };

  const getJson = async (url: string): Promise<Json> => {
    const r = await fetchFn(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(IDP_TIMEOUT_MS) });
    const json = (await r.json().catch(() => undefined)) as unknown;
    if (!r.ok || !isObject(json)) throw new Error(`${url}: ${r.status}`);
    return json;
  };

  /** The endpoints of the provider, from its discovery document. */
  const provider = async (): Promise<Provider> => {
    const hit = provided.get('provider');
    if (hit && hit.until > now()) return hit.value;
    const doc = await getJson(`${config.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
    const authorization = text(doc.authorization_endpoint), token = text(doc.token_endpoint), jwks = text(doc.jwks_uri);
    if (doc.issuer !== config.issuer) throw new Error(`the provider calls itself «${String(doc.issuer)}», not «${config.issuer}» (STUDIO_AUTH_ISSUER)`);
    if (!authorization || !token || !jwks) throw new Error('the discovery document of the provider lacks an endpoint');
    const endSession = text(doc.end_session_endpoint);
    const odd = [authorization, token, jwks, ...(endSession ? [endSession] : [])].find((u) => !URL.canParse(u));
    if (odd) throw new Error(`the discovery document of the provider has an endpoint that is no URL: «${odd.slice(0, 80)}»`);
    const methods = Array.isArray(doc.token_endpoint_auth_methods_supported) ? doc.token_endpoint_auth_methods_supported : ['client_secret_basic'];
    const value: Provider = { authorization, token, jwks, ...(endSession ? { endSession } : {}), basic: !methods.includes('client_secret_post') };
    provided.set('provider', { value, until: now() + PROVIDER_MINUTES * 60_000 });
    return value;
  };

  const keys = async (p: Provider, fresh: boolean): Promise<JSONWebKeySet> => {
    const hit = keySets.get('keys');
    if (!fresh && hit && hit.until > now()) return hit.value;
    const value = (await getJson(p.jwks)) as unknown as JSONWebKeySet;
    keySets.set('keys', { value, until: now() + PROVIDER_MINUTES * 60_000 });
    return value;
  };

  /** The claims of an ID token of the provider for this studio - its keys read again once, if they changed. */
  const verified = async (p: Provider, idToken: string, fresh = false): Promise<JWTPayload> => {
    try {
      const { payload } = await jwtVerify(idToken, createLocalJWKSet(await keys(p, fresh)), {
        issuer: config.issuer, audience: config.clientId, currentDate: new Date(now()), clockTolerance: CLOCK_SKEW_SECONDS,
      });
      return payload;
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (!fresh && (code === 'ERR_JWKS_NO_MATCHING_KEY' || code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED')) return verified(p, idToken, true);
      throw e;
    }
  };

  /** The code of the provider for its tokens - the ID token of it. */
  const idTokenOf = async (p: Provider, code: string, verifier: string): Promise<string> => {
    const secret = config.clientSecret;
    const form = new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier,
      ...(secret && p.basic ? {} : { client_id: config.clientId }),
      ...(secret && !p.basic ? { client_secret: secret } : {}),
    });
    const basic: Record<string, string> = secret && p.basic
      ? { authorization: `Basic ${Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(secret)}`).toString('base64')}` }
      : {};
    const r = await fetchFn(p.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...basic },
      body: form.toString(),
      signal: AbortSignal.timeout(IDP_TIMEOUT_MS),
    });
    const json = (await r.json().catch(() => undefined)) as unknown;
    const idToken = isObject(json) ? text(json.id_token) : undefined;
    // what the provider says of an error names no secret: `error` is a code of the standard
    if (!r.ok || !idToken) throw new Error(`the provider gave no ID token: ${r.status}${isObject(json) && text(json.error) ? ` ${text(json.error)}` : ''}`);
    return idToken;
  };

  const names = cookieNames(config.publicUrl);
  /** The cookie of the login with this state. */
  const loginCookie = (state: string) => `${names.login}_${state}`;
  const signature = (state: string, payload: string) => createHmac('sha256', loginKey).update(`${state}.${payload}`).digest('base64url');
  /** What the cookie of a login holds: what it began with, signed for its state. */
  const sealed = (state: string, begun: Begun): string => {
    const payload = Buffer.from(JSON.stringify(begun)).toString('base64url');
    return `${payload}.${signature(state, payload)}`;
  };
  /** The login of this cookie - none if this studio did not write it for this state, or its time is over. */
  const opened = (state: string, value: string): Begun | undefined => {
    const [payload, given, ...more] = value.split('.');
    if (!payload || !given || more.length) return undefined;
    const expected = Buffer.from(signature(state, payload)), got = Buffer.from(given);
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) return undefined;
    try {
      const b = JSON.parse(Buffer.from(payload, 'base64url').toString()) as unknown;
      if (!isObject(b) || typeof b.expiresAt !== 'number' || b.expiresAt <= now()) return undefined;
      const nonce = text(b.nonce), verifier = text(b.verifier), to = text(b.to);
      return nonce && verifier && to ? { nonce, verifier, to, expiresAt: b.expiresAt } : undefined;
    } catch {
      return undefined;
    }
  };

  const sessionOf = (req: Request): Session | undefined => {
    const id = cookieOf(req, names.session);
    const session = id ? sessions.get(id) : undefined;
    if (session && session.expiresAt <= now()) {
      sessions.delete(id);
      return undefined;
    }
    return session;
  };

  /** A page the browser opens - not a call of a page (those get an answer they can read, no redirect). */
  const isNavigation = (req: Request) => {
    if (req.method !== 'GET') return false;
    const mode = req.headers.get('sec-fetch-mode');
    return mode ? mode === 'navigate' : (req.headers.get('accept') ?? '').includes('text/html');
  };
  /** A call that changes something comes from the studio's own pages: a browser says where a call comes from. */
  const ownPage = (req: Request) => {
    const from = req.headers.get('origin');
    if (from) return from === origin;
    const site = req.headers.get('sec-fetch-site');
    return !site || site === 'same-origin' || site === 'none';
  };
  /** Where to after the login: a path of the studio, nothing else. */
  const pathOf = (to: string | undefined): string => {
    if (!to || !to.startsWith('/') || to.startsWith('//') || to.startsWith('/\\')) return '/';
    try {
      const url = new URL(to, origin);
      return url.origin !== origin || url.pathname.startsWith('/auth/') ? '/' : `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return '/';
    }
  };
  /** As the route answers that is refused: the AI in the form of the Claude API, the rest as `{"error"}`. */
  const refused = (path: string, status: 401 | 403, message: string) =>
    new Response(
      JSON.stringify(path.startsWith('/ai/') ? { type: 'error', error: { type: status === 401 ? 'authentication_error' : 'permission_error', message } } : { error: message }),
      { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
    );
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } });
  const noRolePage = (user: User) =>
    page(403, 'Kein Zugriff', `<p>${escapeHtml(MESSAGES.noRole)}</p><p>Angemeldet als ${escapeHtml(user.name)} (${escapeHtml(user.email)}).</p>${LOGOUT_FORM}`);

  const guard: MiddlewareHandler = async (c, next) => {
    const req = c.req.raw;
    const url = new URL(req.url);
    if (url.pathname === '/auth' || url.pathname.startsWith('/auth/')) return next();
    // the webhook of the Git platform has no session - the route checks its signature (run/push.ts)
    if (url.pathname === PUSH_PATH && req.method === 'POST') return next();
    const navigation = isNavigation(req);
    const session = sessionOf(req);
    if (!session) {
      // to the login at the one address the cookies belong to and the provider answers at - whatever name the
      // page was opened under. The host of the request is not compared: behind a proxy it may be an inner name
      return navigation
        ? redirect(`${origin}/auth/login?to=${encodeURIComponent(`${url.pathname}${url.search}`)}`)
        : refused(url.pathname, 401, MESSAGES.signedOut);
    }
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (!read && !ownPage(req)) return refused(url.pathname, 403, MESSAGES.foreign);
    if (!canView(session.user)) return navigation ? noRolePage(session.user) : refused(url.pathname, 403, MESSAGES.noRole);
    if (!read && !canEdit(session.user)) return refused(url.pathname, 403, MESSAGES.viewOnly);
    return next();
  };

  const unreachable = (e: unknown) => {
    log.error(`login - the provider ${config.issuer}: ${e instanceof Error ? e.message : String(e)}`);
    return page(502, 'Die Anmeldung ist nicht erreichbar', `<p>Das Studio erreicht den Dienst für die Anmeldung nicht. Später nochmals versuchen.</p>${LOGIN_AGAIN}`);
  };
  const cookie = (c: Context, name: string, value: string, path: string, minutes: number) =>
    setCookie(c, name, value, { httpOnly: true, sameSite: 'Lax', secure, path, maxAge: minutes * 60 });

  const routes = (app: Hono) => {
    app.get('/auth/login', async (c) => {
      const p = await provider().catch((e: unknown) => unreachable(e));
      if (p instanceof Response) return p;
      const state = random(), nonce = random(), verifier = random();
      const to = pathOf(c.req.query('to'));
      // one cookie per login: two tabs that go to the login at once - after a restart of the studio - each keep
      // theirs. Only the answer of the provider needs it
      const begun: Begun = { nonce, verifier, to: to.length > MAX_TO ? '/' : to, expiresAt: now() + LOGIN_MINUTES * 60_000 };
      cookie(c, loginCookie(state), sealed(state, begun), CALLBACK_PATH, LOGIN_MINUTES);
      return c.redirect(withQuery(p.authorization, {
        response_type: 'code', client_id: config.clientId, redirect_uri: redirectUri, scope: config.scopes, state, nonce,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      }), 302);
    });

    app.get(CALLBACK_PATH, async (c) => {
      const state = c.req.query('state') ?? '';
      // the login this browser began - not one somebody else sends it to
      // a state of the studio is random base64url - anything else never becomes the name of a cookie
      const known = STATE.test(state);
      const begun = known ? opened(state, cookieOf(c.req.raw, loginCookie(state))) : undefined;
      if (known) deleteCookie(c, loginCookie(state), { path: CALLBACK_PATH });
      if (!begun) {
        return page(400, 'Die Anmeldung ist abgelaufen', `<p>Sie hat zu lange gedauert oder wurde in einem anderen Fenster begonnen.</p>${LOGIN_AGAIN}`);
      }
      const code = c.req.query('code');
      if (!code) {
        const error = text(c.req.query('error')) ?? 'keine Antwort';
        log.warn(`login - the provider refused: ${error.slice(0, 80)}`);
        return page(403, 'Die Anmeldung wurde abgelehnt', `<p>Der Dienst für die Anmeldung meldet: ${escapeHtml(error.slice(0, 80))}</p>${LOGIN_AGAIN}`);
      }
      try {
        const p = await provider();
        const idToken = await idTokenOf(p, code, begun.verifier);
        const claims = await verified(p, idToken);
        if (claims.nonce !== begun.nonce) throw new Error('the ID token belongs to another login (nonce)');
        const sub = text(claims.sub);
        if (!sub) throw new Error('the ID token names nobody (sub)');
        const email = text(claims.email) ?? text(claims.preferred_username) ?? text(claims.upn) ?? `${sub}@${new URL(config.issuer).hostname}`;
        const user: User = { sub, name: text(claims.name) ?? text(claims.preferred_username) ?? email, email, roles: rolesOf(claims, config.rolesClaim) };
        const id = random();
        prune(sessions, MAX_SESSIONS - 1);
        sessions.set(id, { user, idToken, expiresAt: now() + config.sessionMinutes * 60_000 });
        cookie(c, names.session, id, '/', config.sessionMinutes);
        log.info(`login - ${user.email}: ${user.roles.join(', ') || 'no role of the studio'}`);
        return c.redirect(begun.to, 302);
      } catch (e) {
        log.error(`login - ${e instanceof Error ? e.message : String(e)}`);
        return page(502, 'Die Anmeldung ist gescheitert', `<p>Das Studio konnte die Antwort des Dienstes für die Anmeldung nicht prüfen.</p>${LOGIN_AGAIN}`);
      }
    });

    app.post('/auth/logout', async (c) => {
      if (!ownPage(c.req.raw)) return refused('/auth/logout', 403, MESSAGES.foreign);
      const id = cookieOf(c.req.raw, names.session);
      const session = sessions.get(id);
      sessions.delete(id);
      deleteCookie(c, names.session, { path: '/' });
      if (!session) return c.redirect('/', 303);
      log.info(`logout - ${session.user.email}`);
      // the provider ends its own session too - otherwise the next page signs in again without a question
      const end = (await provider().catch((e: unknown) => {
        log.warn(`logout - the provider ${config.issuer} is not reachable, its own session stays: ${e instanceof Error ? e.message : String(e)}`);
        return undefined;
      }))?.endSession;
      return c.redirect(end
        ? withQuery(end, { id_token_hint: session.idToken, client_id: config.clientId, post_logout_redirect_uri: `${origin}/` })
        : '/', 303);
    });

    app.get('/auth/me', (c) => {
      const session = sessionOf(c.req.raw);
      const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
      if (!session) return new Response(JSON.stringify({ enabled: true, error: MESSAGES.signedOut }), { status: 401, headers });
      const { name, email, roles } = session.user;
      return new Response(JSON.stringify({ enabled: true, user: { name, email, roles, edit: canEdit(session.user) } }), { headers });
    });
  };

  return { guard, routes, userOf: (req) => sessionOf(req)?.user };
}

/** A studio without login says so - orch-spec then asks for no role. */
export function noAuthRoutes(app: Hono) {
  app.get('/auth/me', () => new Response('{"enabled":false}', { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }));
}
