// Step 6.8: «Neu lesen» and a push of the Git platform read the repos again - instead of waiting for the
// next reading. The routes with a platform of their own (no git): what counts is whether `refresh` is called.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { studioApp } from '../src/app.ts';
import { studioAuth } from '../src/auth.ts';
import type { AuthConfig } from '../src/config.ts';
import { memoryLog } from '../src/log.ts';
import { fullNameOf, pushOf, repoOfPush, signedWith } from '../src/run/push.ts';
import type { Platform, Reading } from '../src/run/setup.ts';
import { siteOf } from '../src/site.ts';
import { fixture } from './runFixture.ts';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const SECRET = 'the-webhook-secret';
const REPOS = [
  { repo: 'git@github.com:democompany/company.git', path: 'projects' },
  { repo: '/srv/git/local.git', path: '', gitHost: { kind: 'github', repo: 'democompany/Local' } },
];
const sign = (body: string, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
const pushBody = (fullName = 'democompany/company', ref = 'refs/heads/develop') => JSON.stringify({ ref, repository: { full_name: fullName } });
const push = (body: string, headers: Record<string, string> = {}) =>
  new Request('http://studio/platform/push', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-github-event': 'push', 'x-hub-signature-256': sign(body), ...headers } });

/** A studio whose projects come from Git - `refresh` counts its calls; `secret`: the one of the webhook. */
function studio(o: { secret?: string; fails?: boolean; auth?: ReturnType<typeof studioAuth> } = {}) {
  const f = fixture();
  const log = memoryLog();
  const reads: string[] = [];
  const last: { reading?: Reading } = {};
  const platform: Platform = {
    projects: [f.project],
    deps: f.deps,
    refresh: async () => {
      reads.push('read');
      if (o.fails) throw new Error('the workspace is gone');
      last.reading = { at: '2026-12-18T15:00:00.000Z', problems: ['other.git: not read - no access'] };
      return last.reading.problems;
    },
    discovery: { repos: REPOS, branch: 'develop', last: () => last.reading, pushSecret: () => o.secret },
  };
  const app = studioApp({ site: siteOf([]), skills: [], log, platform, ...(o.auth ? { auth: o.auth } : {}) });
  return { app, reads, log, done: f.done };
}

test('push: the signature, the repo and the branch of a push', () => {
  const body = new TextEncoder().encode('{"a":1}');
  assert.ok(signedWith(SECRET, body, sign('{"a":1}')));
  assert.ok(!signedWith(SECRET, body, sign('{"a":1}', 'another')));
  assert.ok(!signedWith(SECRET, body, sign('{"a":2}')));
  assert.ok(!signedWith(SECRET, body, 'sha1=abc'));
  assert.ok(!signedWith(SECRET, body, undefined));

  assert.equal(fullNameOf('git@github.com:Democompany/company.git'), 'democompany/company');
  assert.equal(fullNameOf('https://github.com/democompany/company.git'), 'democompany/company');
  assert.equal(fullNameOf('https://github.com/democompany/company/'), 'democompany/company');
  assert.equal(fullNameOf('ssh://git@git.bank.example:2222/group/sub/repo.git'), 'group/sub/repo');
  assert.equal(fullNameOf('/srv/git/local.git'), undefined);

  assert.equal(repoOfPush(REPOS, 'DemoCompany/company'), REPOS[0]);
  // a repo from a folder: its Git platform names it
  assert.equal(repoOfPush(REPOS, 'democompany/local'), REPOS[1]);
  assert.equal(repoOfPush(REPOS, 'democompany/other'), undefined);
  assert.equal(repoOfPush(REPOS, ''), undefined);

  assert.deepEqual(pushOf(JSON.parse(pushBody())), { fullName: 'democompany/company', branch: 'develop' });
  assert.deepEqual(pushOf(JSON.parse(pushBody('x/y', 'refs/heads/feature/a'))), { fullName: 'x/y', branch: 'feature/a' });
  assert.equal(pushOf(JSON.parse(pushBody('x/y', 'refs/tags/v1'))), undefined);
  assert.equal(pushOf({ ref: 'refs/heads/develop' }), undefined);
  assert.equal(pushOf('no'), undefined);
});

test('«Neu lesen»: POST /platform/refresh reads the repos and answers with the config after it; config names the last reading', async () => {
  const s = studio({ secret: SECRET });
  try {
    const before = (await (await s.app.request('/platform/config')).json()) as Json;
    assert.deepEqual(before.discovery, { readAt: null, problems: [], push: true });
    const r = await s.app.request(new Request('http://studio/platform/refresh', { method: 'POST' }));
    assert.equal(r.status, 200);
    const after = (await r.json()) as Json;
    assert.deepEqual(after.discovery, { readAt: '2026-12-18T15:00:00.000Z', problems: ['other.git: not read - no access'], push: true });
    assert.deepEqual(after.projects.map((p: Json) => p.name), ['app']);
    assert.deepEqual(s.reads, ['read']);
    // without the secret: no push - orch-spec says the projects are read every few minutes
    const noPush = studio();
    assert.equal(((await (await noPush.app.request('/platform/config')).json()) as Json).discovery.push, false);
    noPush.done();
  } finally {
    s.done();
  }
});

test('«Neu lesen»: a reading that fails is 502; a studio without discover or without runs is 404', async () => {
  const failing = studio({ fails: true });
  try {
    const r = await failing.app.request(new Request('http://studio/platform/refresh', { method: 'POST' }));
    assert.deepEqual([r.status, await r.json()], [502, { error: 'Die Repos liessen sich nicht lesen – das Log des Studios sagt warum.' }]);
    assert.match(failing.log.lines.join('\n'), /the workspace is gone/);
  } finally {
    failing.done();
  }
  const f = fixture();
  try {
    const fixed = studioApp({ site: siteOf([]), skills: [], log: memoryLog(), platform: { projects: [f.project], deps: f.deps } });
    const r = await fixed.request(new Request('http://studio/platform/refresh', { method: 'POST' }));
    assert.equal(r.status, 404);
    assert.match(((await r.json()) as Json).error, /fest eingestellt/);
    assert.equal(((await (await fixed.request('/platform/config')).json()) as Json).discovery, undefined);
    const off = studioApp({ site: siteOf([]), skills: [], log: memoryLog() });
    assert.equal((await off.request(new Request('http://studio/platform/refresh', { method: 'POST' }))).status, 404);
  } finally {
    f.done();
  }
});

test('push: signed, to a repo and the branch the studio reads - read again; anything else changes nothing', async () => {
  const s = studio({ secret: SECRET });
  try {
    const ok = await s.app.request(push(pushBody()));
    assert.deepEqual([ok.status, await ok.json()], [202, { read: true }]);
    assert.deepEqual(s.reads, ['read']);

    const ping = await s.app.request(push('{"zen":"x"}', { 'x-github-event': 'ping' }));
    assert.deepEqual([ping.status, await ping.json()], [200, { read: false, reason: 'ping' }]);
    const issue = await s.app.request(push('{}', { 'x-github-event': 'issues' }));
    assert.equal(issue.status, 202);
    const other = await s.app.request(push(pushBody('democompany/other')));
    assert.deepEqual(await other.json(), { read: false, reason: 'the studio does not read democompany/other' });
    const branch = await s.app.request(push(pushBody('democompany/company', 'refs/heads/feature/x')));
    assert.deepEqual(await branch.json(), { read: false, reason: 'the studio reads develop, not feature/x' });
    const tag = await s.app.request(push(pushBody('democompany/company', 'refs/tags/v1')));
    assert.deepEqual(await tag.json(), { read: false, reason: 'no push to a branch' });
    assert.equal((await s.app.request(push('not json'))).status, 400);
    // not signed, or signed with another secret: 401
    assert.equal((await s.app.request(push(pushBody(), { 'x-hub-signature-256': sign(pushBody(), 'another') }))).status, 401);
    const unsigned = new Request('http://studio/platform/push', { method: 'POST', body: pushBody(), headers: { 'x-github-event': 'push' } });
    assert.equal((await s.app.request(unsigned)).status, 401);
    assert.deepEqual(s.reads, ['read']);
  } finally {
    s.done();
  }
  // without the secret the studio takes no push
  const noSecret = studio();
  try {
    assert.equal((await noSecret.app.request(push(pushBody()))).status, 404);
    assert.deepEqual(noSecret.reads, []);
  } finally {
    noSecret.done();
  }
});

test('push with a login: no session needed for the webhook - every other route still asks for one', async () => {
  const config: AuthConfig = {
    issuer: 'https://idp.example/realms/bank', clientId: 'orch-studio', clientSecret: 'the-secret', scopes: 'openid', rolesClaim: 'roles',
    publicUrl: 'http://localhost:8880', sessionMinutes: 60,
  };
  // the provider is never asked: nobody signs in here
  const auth = studioAuth(config, { log: memoryLog(), fetchFn: (async () => { throw new Error('not asked'); }) as typeof fetch });
  const s = studio({ secret: SECRET, auth });
  try {
    const ok = await s.app.request(push(pushBody()));
    assert.deepEqual([ok.status, await ok.json()], [202, { read: true }]);
    assert.equal((await s.app.request(push(pushBody(), { 'x-hub-signature-256': sign(pushBody(), 'another') }))).status, 401);
    // «Neu lesen» is no webhook: without a session 401
    assert.equal((await s.app.request(new Request('http://studio/platform/refresh', { method: 'POST' }))).status, 401);
    assert.equal((await s.app.request(new Request('http://studio/platform/push', { method: 'GET' }))).status, 401);
    assert.deepEqual(s.reads, ['read']);
  } finally {
    s.done();
  }
});
