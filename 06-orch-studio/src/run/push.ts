// A push to a repo of the company reads its projects again (step 6.8) - instead of waiting for the next
// reading (`everyMinutes`). The Git platform calls the studio (a webhook of GitHub, `POST /platform/push`),
// signed with the secret both know (`STUDIO_GIT_WEBHOOK_SECRET`): HMAC-SHA256 of the body in
// `X-Hub-Signature-256`. That signature is all the route asks for - no session, no role (auth.ts lets the
// one path through): it can only make the studio read the repos it reads anyway.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { DiscoveryRepo } from './project.ts';

/** The path of the webhook - the one route the login lets through without a session. */
export const PUSH_PATH = '/platform/push';

/** Is `signature` (`sha256=<hex>`) the HMAC-SHA256 of `body` with `secret`. */
export function signedWith(secret: string, body: Uint8Array, signature: string | null | undefined): boolean {
  const hex = /^sha256=([0-9a-f]{64})$/i.exec(signature?.trim() ?? '')?.[1];
  if (!hex) return false;
  const expected = createHmac('sha256', secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(hex, 'hex'));
}

/** `org/repo` in the forms a repo is cloned from: `https://github.com/org/repo.git`, `git@github.com:org/repo`,
  * `ssh://git@host/org/repo.git` - lower case, without `.git`. Anything else (a folder): undefined. */
export function fullNameOf(url: string): string | undefined {
  const m = /^(?:[a-z+]+:\/\/[^/]+\/|[^@/\s]+@[^:/\s]+:)(.+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m?.[1]?.toLowerCase();
}

/** The repo of `discover` a push was to: its URL or the repo of its Git platform names the `full_name` of the push. */
export function repoOfPush(repos: DiscoveryRepo[], fullName: string): DiscoveryRepo | undefined {
  const name = fullName.trim().toLowerCase();
  if (!name) return undefined;
  const hostRepo = (r: DiscoveryRepo) => (typeof r.gitHost?.repo === 'string' ? r.gitHost.repo.toLowerCase() : undefined);
  return repos.find((r) => fullNameOf(r.repo) === name || hostRepo(r) === name);
}

/** What a push of GitHub says: the repo and the branch - for a push to a branch; a tag or anything else: undefined. */
export function pushOf(payload: unknown): { fullName: string; branch: string } | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const { ref, repository } = payload as { ref?: unknown; repository?: { full_name?: unknown } };
  const branch = typeof ref === 'string' && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;
  const fullName = typeof repository?.full_name === 'string' ? repository.full_name : undefined;
  return branch && fullName ? { fullName, branch } : undefined;
}
