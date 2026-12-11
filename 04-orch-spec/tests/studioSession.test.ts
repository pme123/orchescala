// Who is signed in at the studio (step 6.5): what `GET /auth/me` answers, and what the role of the studio
// leaves of what orch-spec itself allows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStudioSession, NO_SESSION, parseStudioSession, studioRole, withStudio, type StudioSession } from '../src/platform/session';

const ERIKA = { name: 'Erika Muster', email: 'erika.muster@bank.example', roles: ['spec.edit'], edit: true };
const HANS = { name: 'Hans Beispiel', email: 'hans.beispiel@bank.example', roles: ['spec.view'], edit: false };
const answer = (status: number, body: unknown) => (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as typeof fetch;

test('the session of the studio - signed in, ended, or a studio without login; anything else is no login', async () => {
  assert.deepEqual(parseStudioSession(200, { enabled: true, user: ERIKA }), { enabled: true, user: ERIKA });
  assert.deepEqual(parseStudioSession(200, { enabled: true, user: { ...HANS, roles: ['spec.view', 7], edit: 'yes', more: 1 } }), { enabled: true, user: HANS });
  // the session has ended: the studio has a login, nobody is signed in
  assert.deepEqual(parseStudioSession(401, { enabled: true, error: 'Die Anmeldung ist abgelaufen' }), { enabled: true, user: null });
  assert.deepEqual(parseStudioSession(200, { enabled: true }), { enabled: true, user: null });
  assert.deepEqual(parseStudioSession(200, { enabled: true, user: { name: 'No Mail' } }), { enabled: true, user: null });
  // no login - and whatever is no answer of a studio
  assert.deepEqual([parseStudioSession(200, { enabled: false }), parseStudioSession(200, undefined), parseStudioSession(401, undefined), parseStudioSession(404, { error: 'x' }), parseStudioSession(200, 'enabled')],
    [NO_SESSION, NO_SESSION, NO_SESSION, NO_SESSION, NO_SESSION]);

  assert.deepEqual(await loadStudioSession(answer(200, { enabled: true, user: ERIKA })), { enabled: true, user: ERIKA });
  assert.deepEqual(await loadStudioSession(answer(401, { enabled: true })), { enabled: true, user: null });
  assert.deepEqual(await loadStudioSession(answer(200, { enabled: false })), NO_SESSION);
  // a static server answers every path with its page, or with 404; no server at all
  assert.deepEqual(await loadStudioSession(answer(200, '<!doctype html>')), NO_SESSION);
  assert.deepEqual(await loadStudioSession(answer(404, 'Not Found')), NO_SESSION);
  assert.deepEqual(await loadStudioSession((async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch), NO_SESSION);
});

test('with the login of the studio spec.view only reads - spec.edit keeps what orch-spec itself allows', () => {
  const edit: StudioSession = { enabled: true, user: ERIKA };
  const view: StudioSession = { enabled: true, user: HANS };
  const ended: StudioSession = { enabled: true, user: null };
  const levels = ['admin', 'reviewer', 'viewer', 'none'] as const;
  assert.deepEqual(levels.map(l => withStudio(l, NO_SESSION)), ['admin', 'reviewer', 'viewer', 'none']);
  assert.deepEqual(levels.map(l => withStudio(l, edit)), ['admin', 'reviewer', 'viewer', 'none']);
  assert.deepEqual(levels.map(l => withStudio(l, view)), ['viewer', 'viewer', 'viewer', 'none']);
  assert.deepEqual(levels.map(l => withStudio(l, ended)), ['viewer', 'viewer', 'viewer', 'none']);
  assert.deepEqual([studioRole(ERIKA), studioRole(HANS), studioRole({ ...HANS, roles: [] })], ['spec.edit', 'spec.view', 'keine Rolle']);
});
