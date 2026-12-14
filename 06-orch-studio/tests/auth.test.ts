// The login of the studio (step 6.5) - against a provider that only exists here: its discovery document, its
// keys and its token endpoint answer over `fetchFn`, its ID tokens are signed with a key made for the test.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { studioApp } from '../src/app.ts';
import { cookieNames, MESSAGES, rolesOf, studioAuth } from '../src/auth.ts';
import { authFromEnv, configFromEnv, describeAuth, type AuthConfig } from '../src/config.ts';
import { memoryLog } from '../src/log.ts';
import { siteOf } from '../src/site.ts';
import { fileStore } from '../src/spec/store.ts';
import { BRANCH, fixture, git, RE } from './runFixture.ts';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ISSUER = 'https://idp.example/realms/bank';
const STUDIO = 'http://localhost:8880';
// the cookies of the studio at this address
const { session: SESSION_COOKIE, login: LOGIN_COOKIE } = cookieNames(STUDIO);
const CONFIG: AuthConfig = {
  issuer: ISSUER, clientId: 'orch-studio', clientSecret: 'the-secret', scopes: 'openid profile email', rolesClaim: 'roles',
  publicUrl: STUDIO, sessionMinutes: 60,
};
const ERIKA = { sub: 'u-1', name: 'Erika Muster', email: 'erika.muster@bank.example', roles: ['spec.edit', 'other'] };
const HANS = { sub: 'u-2', name: 'Hans Beispiel', email: 'hans.beispiel@bank.example', roles: ['spec.view'] };

/** The provider: what it was asked, and the codes it gave out with their ID tokens. */
async function provider(discovery: Json = {}) {
  const key = async (kid: string) => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    return { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' } };
  };
  const signing = { key: await key('k1') };
  const codes = new Map<string, () => Promise<string>>();
  const asked: { url: string; form?: URLSearchParams; authorization?: string | null }[] = [];
  const down = { is: false };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchFn = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    const form = init?.body ? new URLSearchParams(String(init.body)) : undefined;
    asked.push({ url, ...(form ? { form } : {}), authorization: new Headers(init?.headers).get('authorization') });
    if (down.is) throw new TypeError('fetch failed');
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return json({
        issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/certs`,
        end_session_endpoint: `${ISSUER}/logout`, token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'], ...discovery,
      });
    }
    if (url === `${ISSUER}/certs`) return json({ keys: [signing.key.jwk] });
    if (url === `${ISSUER}/token`) {
      const idToken = codes.get(form?.get('code') ?? '');
      codes.delete(form?.get('code') ?? '');
      return idToken ? json({ access_token: 'an-access-token', id_token: await idToken() }) : json({ error: 'invalid_grant' }, 400);
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  /** an ID token of this provider - `over`: what is not as it should be */
  const idToken = (claims: Json, over: { iss?: string; aud?: string; exp?: number } = {}) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: signing.key.kid }).setIssuer(over.iss ?? ISSUER).setAudience(over.aud ?? 'orch-studio')
      .setIssuedAt().setExpirationTime(over.exp ?? Math.floor(Date.now() / 1000) + 300).sign(signing.key.privateKey);
  return { fetchFn, codes, asked, down, idToken, rotate: async () => { signing.key = await key('k2'); } };
}

type Provider = Awaited<ReturnType<typeof provider>>;

function studio(p: Provider, o: { config?: Partial<AuthConfig>; now?: () => number; f?: ReturnType<typeof fixture> } = {}) {
  const log = memoryLog();
  const auth = studioAuth({ ...CONFIG, ...o.config }, { log, fetchFn: p.fetchFn, ...(o.now ? { now: o.now } : {}) });
  const app = studioApp({ site: siteOf([]), skills: [], log, auth, ...(o.f ? { platform: { projects: [o.f.project], deps: o.f.deps }, specStore: fileStore(join(o.f.deps.workspace, '_spec')) } : {}) });
  return { app, log };
}
type App = ReturnType<typeof studio>['app'];

const cookieOf = (r: Response, name: string) => r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? '';
const page = (path: string, headers: Record<string, string> = {}) => new Request(`${STUDIO}${path}`, { headers: { accept: 'text/html', ...headers } });
const call = (path: string, cookie = '', init: RequestInit = {}) => new Request(`${STUDIO}${path}`, { ...init, headers: { ...(cookie ? { cookie } : {}), ...init.headers } });
const post = (path: string, cookie: string, body?: unknown, headers: Record<string, string> = {}) =>
  call(path, cookie, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: { origin: STUDIO, 'content-type': 'application/json', ...headers } });

/** The login up to the provider: where the studio sends the browser, and the cookie of this login. */
async function begin(app: App, to = '/site/spec/') {
  const r = await app.request(page(`/auth/login?to=${encodeURIComponent(to)}`));
  assert.equal(r.status, 302);
  const at = new URL(r.headers.get('location')!);
  const state = at.searchParams.get('state')!;
  return { at, state, nonce: at.searchParams.get('nonce')!, cookie: cookieOf(r, `${LOGIN_COOKIE}_${state}`) };
}

/** A whole login of `claims`: the cookie of the session. */
async function signIn(app: App, p: Provider, claims: Json, to = '/site/spec/'): Promise<string> {
  const login = await begin(app, to);
  p.codes.set('code-1', () => p.idToken({ ...claims, nonce: login.nonce }));
  const back = await app.request(page(`/auth/callback?code=code-1&state=${login.state}`, { cookie: login.cookie }));
  assert.deepEqual([back.status, back.headers.get('location')], [302, to]);
  return cookieOf(back, SESSION_COOKIE);
}

test('without a login the studio says so and asks nobody; with one every route asks for a session', async () => {
  const open = studioApp({ site: siteOf([]), skills: [], log: memoryLog() });
  assert.deepEqual([(await open.request('/auth/me')).status, await (await open.request('/auth/me')).text()], [200, '{"enabled":false}']);
  assert.equal((await open.request('/platform/config')).status, 200);
  assert.equal((await open.request('/auth/login')).status, 404);

  const p = await provider();
  const { app } = studio(p);
  // a call of a page: an answer it can read
  const config = await app.request(call('/platform/config'));
  assert.deepEqual([config.status, await config.json()], [401, { error: MESSAGES.signedOut }]);
  const ai = await app.request(call('/ai/config'));
  assert.deepEqual([ai.status, await ai.json()], [401, { type: 'error', error: { type: 'authentication_error', message: MESSAGES.signedOut } }]);
  const me = await app.request(call('/auth/me'));
  assert.deepEqual([me.status, await me.json()], [401, { enabled: true, error: MESSAGES.signedOut }]);
  assert.equal((await app.request(call('/site/spec/catalog.generated.json'))).status, 401);
  // a page the browser opens: to the login, and back to it afterwards
  const spec = await app.request(page('/site/spec/?x=1'));
  assert.deepEqual([spec.status, spec.headers.get('location')], [302, `${STUDIO}/auth/login?to=%2Fsite%2Fspec%2F%3Fx%3D1`]);
  const navigated = await app.request(new Request(`${STUDIO}/`, { headers: { 'sec-fetch-mode': 'navigate' } }));
  assert.equal(navigated.headers.get('location'), `${STUDIO}/auth/login?to=%2F`);
  // another name of the same studio: the login is at the one address the cookies and the provider know
  const other = await app.request(new Request('http://127.0.0.1:8880/site/spec/', { headers: { accept: 'text/html' } }));
  assert.deepEqual([other.status, other.headers.get('location')], [302, `${STUDIO}/auth/login?to=%2Fsite%2Fspec%2F`]);
  assert.deepEqual(p.asked, []);
  // behind a proxy that passes its own host name on: no redirect to the same page again and again - the login
  // answers under that name, and a session is one under any name
  const inner = (path: string, cookie = '') => new Request(`http://studio.inner:8880${path}`, { headers: { accept: 'text/html', ...(cookie ? { cookie } : {}) } });
  const atLogin = await app.request(inner('/auth/login?to=%2Fsite%2Fspec%2F'));
  assert.equal(new URL(atLogin.headers.get('location')!).origin, new URL(ISSUER).origin);
  const session = await signIn(app, p, ERIKA);
  assert.equal((await app.request(inner('/auth/me', session))).status, 200);
  assert.notEqual((await app.request(inner('/platform/config', session))).status, 302);
});

test('the login: to the provider with PKCE, its code becomes a session - the secret goes to the provider only', async () => {
  const p = await provider();
  const { app, log } = studio(p);
  const login = await begin(app);
  const q = login.at.searchParams;
  assert.equal(`${login.at.origin}${login.at.pathname}`, `${ISSUER}/auth`);
  assert.deepEqual(
    [q.get('response_type'), q.get('client_id'), q.get('redirect_uri'), q.get('scope'), q.get('code_challenge_method')],
    ['code', 'orch-studio', `${STUDIO}/auth/callback`, 'openid profile email', 'S256'],
  );
  // the login is kept by the browser, in a cookie only the answer of the provider gets - and no script
  const kept = (await app.request(page('/auth/login'))).headers.getSetCookie();
  assert.equal(kept.length, 1);
  assert.match(kept[0]!, new RegExp(`^${LOGIN_COOKIE}_[A-Za-z0-9_-]{43}=[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]{43}; Max-Age=600; Path=/auth/callback; HttpOnly; SameSite=Lax$`));
  assert.ok(login.cookie.startsWith(`${LOGIN_COOKIE}_${login.state}=`));

  p.codes.set('code-1', () => p.idToken({ ...ERIKA, nonce: login.nonce }));
  const back = await app.request(page(`/auth/callback?code=code-1&state=${login.state}`, { cookie: login.cookie }));
  assert.deepEqual([back.status, back.headers.get('location')], [302, '/site/spec/']);
  const set = back.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`))!;
  assert.match(set, /; Max-Age=3600; Path=\/; HttpOnly; SameSite=Lax$/);
  const session = cookieOf(back, SESSION_COOKIE);

  // what the provider got: the code with the verifier of the challenge, the secret as the provider wants it
  const token = p.asked.find((a) => a.url === `${ISSUER}/token`)!;
  assert.deepEqual([token.form!.get('grant_type'), token.form!.get('code'), token.form!.get('redirect_uri'), token.form!.get('client_id'), token.form!.get('client_secret')],
    ['authorization_code', 'code-1', `${STUDIO}/auth/callback`, 'orch-studio', 'the-secret']);
  assert.equal(createHash('sha256').update(token.form!.get('code_verifier')!).digest('base64url'), q.get('code_challenge'));

  const me = await app.request(call('/auth/me', session));
  assert.deepEqual([me.status, await me.json()], [200, { enabled: true, user: { name: 'Erika Muster', email: 'erika.muster@bank.example', roles: ['spec.edit'], edit: true } }]);
  assert.equal(me.headers.get('cache-control'), 'no-store');
  // nothing of the secret, the code or a token in the log
  assert.deepEqual(log.lines, ['INFO login - erika.muster@bank.example: spec.edit']);
  assert.doesNotMatch(JSON.stringify(await (await app.request(call('/auth/me', session))).json()), /the-secret|access-token|eyJ/);

  // a provider that only takes the secret in the header gets it there
  const basicOnly = await provider({ token_endpoint_auth_methods_supported: ['client_secret_basic'] });
  await signIn(studio(basicOnly).app, basicOnly, ERIKA);
  const basic = basicOnly.asked.find((a) => a.url === `${ISSUER}/token`)!;
  assert.deepEqual([basic.authorization, basic.form!.get('client_secret'), basic.form!.get('client_id')], [`Basic ${Buffer.from('orch-studio:the-secret').toString('base64')}`, null, null]);
  // a client without a secret: PKCE alone
  const open = await provider();
  await signIn(studio(open, { config: { clientSecret: undefined } }).app, open, ERIKA);
  const noSecret = open.asked.find((a) => a.url === `${ISSUER}/token`)!;
  assert.deepEqual([noSecret.authorization, noSecret.form!.get('client_secret'), noSecret.form!.get('client_id')], [null, null, 'orch-studio']);
});

test('after the login back to a path of the studio - never anywhere else', async () => {
  const p = await provider();
  const { app } = studio(p);
  await signIn(app, p, ERIKA, '/site/ops/?a=1#b');
  const elsewhere = async (to: string) => {
    const login = await begin(app, to);
    p.codes.set('code-1', () => p.idToken({ ...ERIKA, nonce: login.nonce }));
    return (await app.request(page(`/auth/callback?code=code-1&state=${login.state}`, { cookie: login.cookie }))).headers.get('location');
  };
  assert.deepEqual(
    [await elsewhere('https://evil.example/'), await elsewhere('//evil.example/'), await elsewhere('/\\evil.example'), await elsewhere('site'), await elsewhere('/auth/login?to=/')],
    ['/', '/', '/', '/', '/'],
  );
});

test('two tabs go to the login at once - both come back signed in, in any order', async () => {
  const p = await provider();
  const { app } = studio(p);
  // the browser keeps the cookies of both logins and sends them with every answer of the provider
  const first = await begin(app, '/site/spec/');
  const second = await begin(app, '/site/ops/');
  const cookies = `${first.cookie}; ${second.cookie}`;
  p.codes.set('code-1', () => p.idToken({ ...ERIKA, nonce: first.nonce }));
  p.codes.set('code-2', () => p.idToken({ ...ERIKA, nonce: second.nonce }));
  const backOf = async (code: string, state: string) => {
    const r = await app.request(page(`/auth/callback?code=${code}&state=${state}`, { cookie: cookies }));
    return [r.status, r.headers.get('location'), r.headers.getSetCookie().some((c) => c.startsWith(`${SESSION_COOKIE}=`))];
  };
  assert.deepEqual(await backOf('code-2', second.state), [302, '/site/ops/', true]);
  assert.deepEqual(await backOf('code-1', first.state), [302, '/site/spec/', true]);
});

test('a provider with a query in its endpoints - the query stays, for the login and for the logout', async () => {
  const p = await provider({ authorization_endpoint: `${ISSUER}/auth?p=policy-1`, end_session_endpoint: `${ISSUER}/logout?p=policy-1` });
  const { app } = studio(p);
  const login = await begin(app);
  assert.deepEqual([`${login.at.origin}${login.at.pathname}`, login.at.searchParams.get('p'), login.at.searchParams.get('client_id'), login.at.search.split('?').length],
    [`${ISSUER}/auth`, 'policy-1', 'orch-studio', 2]);
  p.codes.set('code-1', () => p.idToken({ ...ERIKA, nonce: login.nonce }));
  const back = await app.request(page(`/auth/callback?code=code-1&state=${login.state}`, { cookie: login.cookie }));
  const out = await app.request(call('/auth/logout', cookieOf(back, SESSION_COOKIE), { method: 'POST', headers: { origin: STUDIO } }));
  const end = new URL(out.headers.get('location')!);
  assert.deepEqual([`${end.origin}${end.pathname}`, end.searchParams.get('p'), end.searchParams.get('client_id'), end.search.split('?').length], [`${ISSUER}/logout`, 'policy-1', 'orch-studio', 2]);
  // an endpoint that is no address: the login says that the provider cannot be used
  const odd = studio(await provider({ authorization_endpoint: '/auth' }));
  assert.equal((await odd.app.request(page('/auth/login'))).status, 502);
  assert.match(odd.log.lines[0]!, /an endpoint that is no URL: «\/auth»$/);
});

test('a thousand logins nobody finishes take nobody else\'s away - the studio keeps none of them', async () => {
  const p = await provider();
  const { app } = studio(p);
  const real = await begin(app, '/site/ops/');
  for (const _ of Array.from({ length: 2000 })) assert.equal((await app.request(page('/auth/login'))).status, 302);
  p.codes.set('code-1', () => p.idToken({ ...ERIKA, nonce: real.nonce }));
  const back = await app.request(page(`/auth/callback?code=code-1&state=${real.state}`, { cookie: real.cookie }));
  assert.deepEqual([back.status, back.headers.get('location')], [302, '/site/ops/']);
  // a path too long for the cookie: back to the start of the studio
  const long = await begin(app, `/site/spec/?q=${'x'.repeat(2000)}`);
  assert.ok(long.cookie.length < 600);
  p.codes.set('code-2', () => p.idToken({ ...ERIKA, nonce: long.nonce }));
  assert.equal((await app.request(page(`/auth/callback?code=code-2&state=${long.state}`, { cookie: long.cookie }))).headers.get('location'), '/');
});

test('an answer of the provider that does not belong to this login is refused', async () => {
  const p = await provider();
  const { app, log } = studio(p);
  const refusedWith = async (query: string, cookie: string) => {
    const r = await app.request(page(`/auth/callback?${query}`, cookie ? { cookie } : {}));
    return [r.status, (await r.text()).match(/<h1>(.*?)<\/h1>/)?.[1]];
  };
  // a state the studio never gave out; the login of another browser (no cookie); a code used twice
  const login = await begin(app);
  const madeUp = 'x'.repeat(login.state.length);
  assert.deepEqual(await refusedWith(`code=code-1&state=${madeUp}`, `${LOGIN_COOKIE}_${madeUp}=1`), [400, 'Die Anmeldung ist abgelaufen']);
  // a state that is none of the studio's never becomes the name of a cookie
  const odd = await app.request(page(`/auth/callback?code=code-1&state=${encodeURIComponent('a=b; Path=/')}`));
  assert.deepEqual([odd.status, odd.headers.getSetCookie()], [400, []]);
  const foreign = await begin(app);
  assert.deepEqual(await refusedWith(`code=code-1&state=${foreign.state}`, ''), [400, 'Die Anmeldung ist abgelaufen']);
  p.codes.set('code-1', () => p.idToken({ ...ERIKA, nonce: login.nonce }));
  assert.equal((await app.request(page(`/auth/callback?code=code-1&state=${login.state}`, { cookie: login.cookie }))).status, 302);
  assert.deepEqual(await refusedWith(`code=code-1&state=${login.state}`, login.cookie), [502, 'Die Anmeldung ist gescheitert']);
  // a cookie the studio did not write for this state: of another login, changed, or of the studio before a restart
  const mine = await begin(app, '/site/spec/');
  const valueOf = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1);
  const as = (value: string) => `${LOGIN_COOKIE}_${mine.state}=${value}`;
  const [payload, sig] = valueOf(mine.cookie).split('.') as [string, string];
  const elsewhere = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), to: '/site/ops/', expiresAt: Date.now() + 86_400_000 })).toString('base64url');
  const restarted = await begin(studio(p).app);
  p.codes.set('code-2', () => p.idToken({ ...ERIKA, nonce: mine.nonce }));
  for (const value of [valueOf(foreign.cookie), `${elsewhere}.${sig}`, payload, `${payload}.`, `${payload}.${sig}.x`, valueOf(restarted.cookie), '1']) {
    assert.deepEqual(await refusedWith(`code=code-2&state=${mine.state}`, as(value)), [400, 'Die Anmeldung ist abgelaufen']);
  }
  // none of them reached the provider - and the cookie as the studio wrote it signs in
  assert.equal(p.asked.filter((a) => a.url === `${ISSUER}/token`).length, 2);
  assert.equal((await app.request(page(`/auth/callback?code=code-2&state=${mine.state}`, { cookie: mine.cookie }))).status, 302);
  // the provider says no - its words are shown as text
  const denied = await begin(app);
  const no = await app.request(page(`/auth/callback?error=${encodeURIComponent('<b>access_denied</b>')}&state=${denied.state}`, { cookie: denied.cookie }));
  assert.equal(no.status, 403);
  assert.match(await no.text(), /meldet: &#60;b&#62;access_denied&#60;\/b&#62;/);

  // an ID token that is not for this login: another nonce, another client, another issuer, expired, a code unknown
  const failsWith = async (idToken: (nonce: string) => Promise<string>) => {
    const l = await begin(app);
    p.codes.set('code-1', () => idToken(l.nonce));
    return refusedWith(`code=code-1&state=${l.state}`, l.cookie);
  };
  const failed = [502, 'Die Anmeldung ist gescheitert'];
  assert.deepEqual(await failsWith(() => p.idToken({ ...ERIKA, nonce: 'another' })), failed);
  assert.deepEqual(await failsWith((nonce) => p.idToken({ ...ERIKA, nonce }, { aud: 'another-client' })), failed);
  assert.deepEqual(await failsWith((nonce) => p.idToken({ ...ERIKA, nonce }, { iss: 'https://idp.example/realms/other' })), failed);
  assert.deepEqual(await failsWith((nonce) => p.idToken({ ...ERIKA, nonce }, { exp: Math.floor(Date.now() / 1000) - 600 })), failed);
  assert.deepEqual(await failsWith((nonce) => p.idToken({ name: 'Nobody', nonce })), failed);
  const unknown = await begin(app);
  assert.deepEqual(await refusedWith(`code=unknown&state=${unknown.state}`, unknown.cookie), failed);
  // the clock of the provider is a little ahead of the studio's: its token counts - one from the future does not
  const seconds = () => Math.floor(Date.now() / 1000);
  assert.deepEqual(await failsWith((nonce) => p.idToken({ ...ERIKA, nonce, nbf: seconds() + 120 })), failed);
  assert.deepEqual(await failsWith((nonce) => p.idToken({ ...ERIKA, nonce, nbf: seconds() + 20 })), [302, undefined]);
  // signed by somebody else
  const stranger = await provider();
  assert.deepEqual(await failsWith((nonce) => stranger.idToken({ ...ERIKA, nonce })), failed);
  assert.match(log.lines.at(-1)!, /^ERROR login - /);
  assert.equal(log.lines.filter((l) => l.startsWith('INFO login')).length, 3);
});

test('the keys of the provider change - the studio reads them again; a provider that is down says so', async () => {
  const p = await provider();
  const { app, log } = studio(p);
  await signIn(app, p, ERIKA);
  await p.rotate();
  await signIn(app, p, HANS);
  assert.equal(p.asked.filter((a) => a.url === `${ISSUER}/certs`).length, 2);
  assert.equal(p.asked.filter((a) => a.url.endsWith('/openid-configuration')).length, 1);

  const down = await provider();
  down.down.is = true;
  const off = studio(down);
  const r = await off.app.request(page('/auth/login'));
  assert.deepEqual([r.status, (await r.text()).match(/<h1>(.*?)<\/h1>/)?.[1]], [502, 'Die Anmeldung ist nicht erreichbar']);
  assert.match(off.log.lines[0]!, /^ERROR login - the provider https:\/\/idp\.example\/realms\/bank: fetch failed$/);
  // it is asked again the next time - and a provider that calls itself otherwise is not the one
  down.down.is = false;
  assert.equal((await off.app.request(page('/auth/login'))).status, 302);
  const other = await provider({ issuer: 'https://idp.example/realms/other' });
  const wrong = studio(other);
  assert.equal((await wrong.app.request(page('/auth/login'))).status, 502);
  assert.match(wrong.log.lines[0]!, /calls itself «https:\/\/idp\.example\/realms\/other», not «https:\/\/idp\.example\/realms\/bank»/);
  assert.equal(log.lines.length, 2);
});

test('spec.view reads, spec.edit does the rest - an account without a role of the studio gets nothing', async () => {
  const p = await provider();
  const f = fixture({ spec: 'studio' });
  try {
    const { app } = studio(p, { f });
    const hans = await signIn(app, p, HANS);
    const erika = await signIn(app, p, ERIKA);
    const nobody = await signIn(app, p, { sub: 'u-3', name: 'Nina <Neu>', email: 'nina@bank.example', roles: ['other'] });

    // spec.view: the pages and the status - no run, no AI
    assert.equal((await app.request(call('/platform/config', hans))).status, 200);
    assert.equal((await app.request(call('/platform/app/status', hans))).status, 200);
    assert.equal((await app.request(call('/ai/config', hans))).status, 200);
    assert.equal((await app.request(page('/', { cookie: hans }))).headers.get('location'), '/site/');
    assert.deepEqual((await (await app.request(call('/auth/me', hans))).json() as Json).user, { name: 'Hans Beispiel', email: 'hans.beispiel@bank.example', roles: ['spec.view'], edit: false });
    for (const what of ['preview', 'test', 'continue', 'cancel', 'hand-over', 'release']) {
      const r = await app.request(post(`/platform/app/${what}`, hans, {}));
      assert.deepEqual([what, r.status, await r.json()], [what, 403, { error: MESSAGES.viewOnly }]);
    }
    const turn = await app.request(post('/ai/uiCreator/turn', hans, {}));
    assert.deepEqual([turn.status, await turn.json()], [403, { type: 'error', error: { type: 'permission_error', message: MESSAGES.viewOnly } }]);
    assert.deepEqual(f.calls(), []);
    // the spec in the studio: read, not saved
    const save = (cookie: string) => call('/spec/app/file?path=config/model.json', cookie, { method: 'PUT', body: '{}', headers: { origin: STUDIO } });
    assert.equal((await app.request(call('/spec/app/files', hans))).status, 200);
    const saved = await app.request(save(hans));
    assert.deepEqual([saved.status, await saved.json()], [403, { error: MESSAGES.viewOnly }]);
    const removed = await app.request(call('/spec/app/file?path=config/model.json', hans, { method: 'DELETE', headers: { origin: STUDIO } }));
    assert.equal(removed.status, 403);

    // spec.edit: the same calls reach their routes
    assert.equal((await app.request(save(erika))).status, 200);
    assert.equal(await (await app.request(call('/spec/app/file?path=config/model.json', hans))).text(), '{}');
    assert.equal((await app.request(call('/platform/app/status', erika))).status, 200);
    const cancel = await app.request(post('/platform/app/cancel', erika));
    assert.deepEqual([cancel.status, await cancel.json()], [409, { error: 'Das Projekt «app» hat keinen Lauf, der wartet.' }]);
    assert.equal((await app.request(post('/ai/uiCreator/turn', erika, {}))).status, 404);

    // no role: not even reading - the page says who is signed in and offers to sign out
    assert.equal((await app.request(call('/spec/app/files', nobody))).status, 403);
    const refused = await app.request(call('/platform/config', nobody));
    assert.deepEqual([refused.status, await refused.json()], [403, { error: MESSAGES.noRole }]);
    const shown = await app.request(page('/site/spec/', { cookie: nobody }));
    const html = await shown.text();
    assert.equal(shown.status, 403);
    assert.match(html, /Angemeldet als Nina &#60;Neu&#62; \(nina@bank\.example\)/);
    assert.match(html, /<form method="post" action="\/auth\/logout">/);
    assert.deepEqual((await (await app.request(call('/auth/me', nobody))).json() as Json).user.roles, []);
  } finally {
    f.done();
  }
});

test('a call that changes something comes from the pages of the studio - not from another site with the cookie', async () => {
  const p = await provider();
  const f = fixture();
  try {
    const { app } = studio(p, { f });
    const erika = await signIn(app, p, ERIKA);
    const from = async (headers: Record<string, string>) => {
      const r = await app.request(call('/platform/app/cancel', erika, { method: 'POST', headers }));
      return [r.status, ((await r.json()) as Json).error];
    };
    assert.deepEqual(await from({ origin: 'https://evil.example' }), [403, MESSAGES.foreign]);
    assert.deepEqual(await from({ origin: 'http://localhost:8881' }), [403, MESSAGES.foreign]);
    assert.deepEqual(await from({ 'sec-fetch-site': 'cross-site' }), [403, MESSAGES.foreign]);
    assert.deepEqual(await from({ 'sec-fetch-site': 'same-site' }), [403, MESSAGES.foreign]);
    assert.deepEqual(await from({ origin: STUDIO }), [409, 'Das Projekt «app» hat keinen Lauf, der wartet.']);
    assert.deepEqual(await from({ 'sec-fetch-site': 'same-origin' }), [409, 'Das Projekt «app» hat keinen Lauf, der wartet.']);
    // no browser: nothing says where it comes from
    assert.deepEqual(await from({}), [409, 'Das Projekt «app» hat keinen Lauf, der wartet.']);
    // reading is not held back by where it comes from
    assert.equal((await app.request(call('/platform/app/status', erika, { headers: { origin: 'https://evil.example' } }))).status, 200);
    const out = await app.request(call('/auth/logout', erika, { method: 'POST', headers: { origin: 'https://evil.example' } }));
    assert.equal(out.status, 403);
    assert.equal((await app.request(call('/auth/me', erika))).status, 200);
  } finally {
    f.done();
  }
});

test('a session ends: after its time, with the logout at the provider too, and with a restart', async () => {
  const p = await provider();
  const clock = { t: Date.now() };
  const { app, log } = studio(p, { now: () => clock.t });
  const erika = await signIn(app, p, ERIKA);
  const hans = await signIn(app, p, HANS);
  // another studio (a restart) does not know the session
  assert.equal((await studio(p).app.request(call('/auth/me', erika))).status, 401);
  clock.t += 59 * 60_000;
  assert.equal((await app.request(call('/auth/me', erika))).status, 200);
  // the logout: the session is gone, the browser goes on to the provider and comes back to the studio
  const out = await app.request(call('/auth/logout', hans, { method: 'POST', headers: { origin: STUDIO } }));
  const end = new URL(out.headers.get('location')!);
  assert.deepEqual([out.status, `${end.origin}${end.pathname}`, end.searchParams.get('client_id'), end.searchParams.get('post_logout_redirect_uri')], [303, `${ISSUER}/logout`, 'orch-studio', `${STUDIO}/`]);
  assert.match(end.searchParams.get('id_token_hint')!, /^eyJ/);
  assert.match(cookieOf(out, SESSION_COOKIE), new RegExp(`^${SESSION_COOKIE}=$`));
  assert.equal((await app.request(call('/auth/me', hans))).status, 401);
  assert.equal(log.lines.at(-1), 'INFO logout - hans.beispiel@bank.example');
  // without a session there is nothing to end at the provider
  const again = await app.request(call('/auth/logout', hans, { method: 'POST', headers: { origin: STUDIO } }));
  assert.deepEqual([again.status, again.headers.get('location')], [303, '/']);

  clock.t += 2 * 60_000;
  assert.equal((await app.request(call('/auth/me', erika))).status, 401);
  assert.equal((await app.request(page('/site/spec/', { cookie: erika }))).headers.get('location'), `${STUDIO}/auth/login?to=%2Fsite%2Fspec%2F`);
  // the provider is down at the logout: the session of the studio ends, and the log says that the provider's stays
  const gone = await provider();
  const later = { t: Date.now() };
  const other = studio(gone, { now: () => later.t });
  const session = await signIn(other.app, gone, ERIKA);
  later.t += 11 * 60_000;
  gone.down.is = true;
  const alone = await other.app.request(call('/auth/logout', session, { method: 'POST', headers: { origin: STUDIO } }));
  assert.deepEqual([alone.status, alone.headers.get('location')], [303, '/']);
  assert.equal((await other.app.request(call('/auth/me', session))).status, 401);
  assert.deepEqual(other.log.lines.slice(-2), [
    'INFO logout - erika.muster@bank.example',
    'WARN logout - the provider https://idp.example/realms/bank is not reachable, its own session stays: fetch failed',
  ]);

  // a login that takes longer than ten minutes
  const slow = await begin(app);
  clock.t += 11 * 60_000;
  assert.equal((await app.request(page(`/auth/callback?code=code-1&state=${slow.state}`, { cookie: slow.cookie }))).status, 400);
});

test('the author of the commit is who is signed in - not whom the request names', async () => {
  const p = await provider();
  const f = fixture();
  try {
    const { app } = studio(p, { f });
    const erika = await signIn(app, p, ERIKA);
    const preview = (await (await app.request(post('/platform/app/preview', erika, { files: [{ path: 'config/model.json', text: '{"v":2}\n' }] }))).json()) as Json;
    const started = await app.request(post('/platform/app/test', erika, { previewId: preview.previewId, work: 'filiale', summary: 'Feld Filiale', author: RE }));
    assert.equal(started.status, 202);
    const settled = async (): Promise<Json> => {
      const { status } = (await (await app.request(call('/platform/app/status', erika))).json()) as Json;
      if (status?.state !== 'running') return status as Json;
      await new Promise((later) => setTimeout(later, 20));
      return settled();
    };
    const done = await settled();
    assert.deepEqual([done.state, done.startedBy], ['ok', 'erika.muster@bank.example']);
    assert.equal(git(f.origin, 'log', '-1', '--format=%an <%ae> / %cn', BRANCH), 'Erika Muster <erika.muster@bank.example> / Orch Studio');
  } finally {
    f.done();
  }
});

test('two studios on one host - each has its own cookies, the session of one is none of the other', async () => {
  assert.deepEqual(cookieNames('http://localhost:8880'), { session: 'orch_studio_session_8880', login: 'orch_studio_login_8880' });
  assert.deepEqual(cookieNames('http://localhost:8881/'), { session: 'orch_studio_session_8881', login: 'orch_studio_login_8881' });
  assert.deepEqual(cookieNames('https://studio.bank.example'), { session: 'orch_studio_session', login: 'orch_studio_login' });
  const p = await provider();
  const { app } = studio(p);
  const session = await signIn(app, p, ERIKA);
  assert.equal((await app.request('/auth/me', { headers: { cookie: session } })).status, 200);
  // the browser sends the cookie of the studio on 8880 to the one on 8881 too - under its own name
  const other = session.replace(SESSION_COOKIE, cookieNames('http://localhost:8881').session);
  assert.equal((await app.request('/auth/me', { headers: { cookie: other } })).status, 401);
});

test('the roles of the studio from the claims - at the path the provider has them', () => {
  assert.deepEqual(rolesOf({ roles: ['spec.view', 'x', 'spec.edit', 7] as unknown[] }, 'roles'), ['spec.view', 'spec.edit']);
  assert.deepEqual(rolesOf({ resource_access: { 'orch-studio': { roles: ['spec.edit'] } } }, 'resource_access.orch-studio.roles'), ['spec.edit']);
  assert.deepEqual(rolesOf({ realm_access: { roles: ['spec.view'] } }, 'roles'), []);
  assert.deepEqual(rolesOf({ roles: 'spec.edit' }, 'roles'), []);
  // a claim whose name has dots of its own
  assert.deepEqual(rolesOf({ 'https://bank.example/roles': ['spec.edit'] }, 'https://bank.example/roles'), ['spec.edit']);
  assert.deepEqual(rolesOf({ roles: { roles: ['spec.edit'] } }, 'roles.roles.more'), []);
});

test('the login from the environment - STUDIO_AUTH_ISSUER is the switch, a half setting ends the start', () => {
  assert.equal(authFromEnv({}, 8880), undefined);
  assert.equal(configFromEnv({ STUDIO_PUBLIC_URL: 'http://studio.bank.example' }).auth, undefined);
  const env = { STUDIO_AUTH_ISSUER: ' https://idp.example/realms/bank ', STUDIO_AUTH_CLIENT_ID: 'orch-studio', STUDIO_AUTH_CLIENT_SECRET: 'the-secret' };
  assert.deepEqual(configFromEnv({ ...env, STUDIO_PORT: '9000' }).auth, {
    issuer: 'https://idp.example/realms/bank', clientId: 'orch-studio', clientSecret: 'the-secret', scopes: 'openid profile email', rolesClaim: 'roles',
    publicUrl: 'http://localhost:9000', sessionMinutes: 480,
  });
  const all = authFromEnv({
    ...env, STUDIO_AUTH_CLIENT_SECRET: '', STUDIO_AUTH_ROLES_CLAIM: 'resource_access.orch-studio.roles', STUDIO_AUTH_SCOPES: 'openid',
    STUDIO_AUTH_SESSION_MINUTES: '30', STUDIO_PUBLIC_URL: 'https://studio.bank.example/site/',
  }, 8880)!;
  assert.deepEqual(all, {
    issuer: 'https://idp.example/realms/bank', clientId: 'orch-studio', scopes: 'openid', rolesClaim: 'resource_access.orch-studio.roles',
    publicUrl: 'https://studio.bank.example', sessionMinutes: 30,
  });
  assert.equal(describeAuth({ ...all, clientSecret: 'the-secret' }), 'https://idp.example/realms/bank, client orch-studio, roles in «resource_access.orch-studio.roles», back to https://studio.bank.example');
  assert.throws(() => authFromEnv({ STUDIO_AUTH_CLIENT_ID: 'orch-studio' }, 8880), /STUDIO_AUTH_CLIENT_ID is set without STUDIO_AUTH_ISSUER - the studio would run without login/);
  assert.throws(() => authFromEnv({ STUDIO_AUTH_CLIENT_SECRET: 'x' }, 8880), /STUDIO_AUTH_CLIENT_SECRET is set without STUDIO_AUTH_ISSUER/);
  assert.throws(() => authFromEnv({ STUDIO_AUTH_ISSUER: 'idp.example' }, 8880), /STUDIO_AUTH_ISSUER is no http\(s\) URL: «idp\.example»/);
  assert.throws(() => authFromEnv({ STUDIO_AUTH_ISSUER: env.STUDIO_AUTH_ISSUER }, 8880), /STUDIO_AUTH_CLIENT_ID is missing/);
  assert.throws(() => authFromEnv({ ...env, STUDIO_AUTH_SESSION_MINUTES: '0' }, 8880), /STUDIO_AUTH_SESSION_MINUTES is no number of minutes: «0»/);
  assert.throws(() => authFromEnv({ ...env, STUDIO_PUBLIC_URL: 'studio' }, 8880), /STUDIO_PUBLIC_URL is no http\(s\) URL: «studio»/);
});
