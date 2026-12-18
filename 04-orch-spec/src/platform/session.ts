// Who is signed in at the studio (P9, step 6.5). A studio with a login signs in itself: orch-spec only loads
// with a session, never sees a token, and asks who it is - `GET /auth/me`:
//   {"enabled": true, "user": {"name": "…", "email": "…", "roles": ["spec.edit"], "edit": true}}
// `spec.view` reads, `spec.edit` does everything. Without a studio, or with one without login
// (`{"enabled": false}`), orch-spec asks for no role of the studio - as before. The sign-in of orch-spec
// itself (Entra, for SharePoint and its own roles, auth.tsx) is another one and stays.
import type { AccessLevel } from '../auth';

export type StudioUser = { name: string; email: string; roles: string[]; edit: boolean };
/** `enabled`: the studio has a login. `user`: who is signed in - none: the session has ended. */
export type StudioSession = { enabled: false } | { enabled: true; user: StudioUser | null };
export const NO_SESSION: StudioSession = { enabled: false };

/** On the origin of the page - the studio serves orch-spec and these paths. */
export const SESSION_PATH = '/auth/me';
export const LOGIN_PATH = '/auth/login';
export const LOGOUT_PATH = '/auth/logout';

/** The answer of `GET /auth/me` - anything unexpected counts as a studio without login. */
export function parseStudioSession(status: number, json: unknown): StudioSession {
  if (!json || typeof json !== 'object' || (json as Record<string, unknown>).enabled !== true) return NO_SESSION;
  const user = (json as Record<string, unknown>).user;
  if (status !== 200 || !user || typeof user !== 'object') return { enabled: true, user: null };
  const { name, email, roles, edit } = user as Record<string, unknown>;
  if (typeof name !== 'string' || typeof email !== 'string') return { enabled: true, user: null };
  return { enabled: true, user: { name, email, roles: Array.isArray(roles) ? roles.filter((r): r is string => typeof r === 'string') : [], edit: edit === true } };
}

/** Asks the studio - every failure (no studio, 404, no JSON) is «no login». */
export async function loadStudioSession(fetchFn: typeof fetch = fetch): Promise<StudioSession> {
  try {
    const r = await fetchFn(SESSION_PATH, { headers: { Accept: 'application/json' }, cache: 'no-store' });
    return parseStudioSession(r.status, await r.json().catch(() => undefined));
  } catch {
    return NO_SESSION;
  }
}

const LEVELS: AccessLevel[] = ['none', 'viewer', 'reviewer', 'admin'];

/** What the person may do in orch-spec, with what the studio allows: `spec.edit` everything orch-spec itself
  * allows, `spec.view` - or a session that has ended - reading. A studio without login changes nothing. */
export function withStudio(level: AccessLevel, studio: StudioSession): AccessLevel {
  if (!studio.enabled || studio.user?.edit) return level;
  return LEVELS.indexOf(level) < LEVELS.indexOf('viewer') ? level : 'viewer';
}

/** The role of the studio, as the header shows it. */
export const studioRole = (user: StudioUser): string => (user.edit ? 'spec.edit' : user.roles[0] ?? 'keine Rolle');

/** To the login of the studio - and back to this page. */
export function studioLogin(): void {
  window.location.assign(`${LOGIN_PATH}?to=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
}

/** The session ends at the studio and at the provider: a form, so that the browser follows there. */
export function studioLogout(): void {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = LOGOUT_PATH;
  document.body.appendChild(form);
  form.submit();
}
