// The routes of the studio:
//   - `/site/…`  orch-doc with the company's documentation, orch-spec under `/site/spec/`, orch-ops under
//                `/site/ops/` - as the gateway of Orchescala; HEAD as GET without the body (orch-spec and
//                orch-ops ask so whether the documentation app is there, for their link back)
//   - `/`, `/spec`, `/ops`  short ways there
//   - `/ai/…`    the AI of orch-spec (ai.ts)
//   - `/platform/…`  the runs behind the buttons of orch-spec (run/routes.ts)
//   - `/spec/…`  the one spec of the studio, of the projects that keep theirs in it (spec/routes.ts)
//   - `/auth/…`  the login (auth.ts) - with one, every other route asks for a session and a role; without
//                one (PoC, the studio listens on localhost) whoever reaches the studio may do everything
import { Hono } from 'hono';
import { aiRoutes } from './ai.ts';
import { noAuthRoutes, type Auth } from './auth.ts';
import type { AiConfig } from './config.ts';
import type { Log } from './log.ts';
import { inStudio } from './run/project.ts';
import { platformRoutes } from './run/routes.ts';
import type { Platform } from './run/setup.ts';
import { cacheControl, contentType, type Site } from './site.ts';
import type { Skill } from './skills.ts';
import { specRoutes } from './spec/routes.ts';
import type { SpecStore } from './spec/store.ts';

export type StudioParts = { site: Site; ai?: AiConfig; skills: Skill[]; log: Log; aiTimeoutMs?: number; platform?: Platform; auth?: Auth; specStore?: SpecStore };

export function studioApp({ site, ai, skills, log, aiTimeoutMs, platform, auth, specStore }: StudioParts): Hono {
  const app = new Hono();
  // first of all: nothing below answers without a session and its role
  if (auth) {
    app.use('*', auth.guard);
    auth.routes(app);
  } else {
    noAuthRoutes(app);
  }
  const found = (location: string) => new Response(null, { status: 302, headers: { location } });

  app.get('/', () => found('/site/'));
  app.get('/spec', () => found('/site/spec/'));
  app.get('/ops', () => found('/site/ops/'));

  const serve = (url: string) => {
    const rest = new URL(url).pathname.slice('/site'.length);
    try {
      const r = site.resolve(rest);
      if (r.kind === 'redirect') return found(r.location);
      if (r.kind === 'notFound') return new Response(null, { status: 404 });
      return new Response(new Uint8Array(r.bytes), { headers: { 'content-type': contentType(r.rel), 'cache-control': cacheControl(r.rel) } });
    } catch (e) {
      log.warn(`/site${rest} failed: ${e instanceof Error ? e.message : String(e)}`);
      return new Response(null, { status: 500 });
    }
  };
  // Hono answers HEAD with the GET route, without the body
  app.get('/site', (c) => serve(c.req.url));
  app.get('/site/*', (c) => serve(c.req.url));

  aiRoutes(app, ai, skills, log, aiTimeoutMs);
  const runs = platformRoutes(app, platform, log, auth?.userOf);
  // the projects as they are now - found ones may come and go (step 6.8)
  specRoutes(app, platform && specStore ? { store: specStore, get projects() { return inStudio(platform.projects); }, openRun: runs.openRun } : undefined, log, auth?.userOf);
  return app;
}
