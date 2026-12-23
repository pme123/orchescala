import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, loadEnv, searchForWorkspaceRoot, type Plugin, type ProxyOptions } from 'vite';

// Dev server only: serve `sample-data/` under /sample-data, so that the
// app starts right away with real data via `?demo` (without choosing a folder).
// Directories respond with the file list as JSON.
function sampleData(): Plugin {
  const root = path.resolve(import.meta.dirname, 'sample-data');
  return {
    name: 'orch-spec:sample-data',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/sample-data', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '/').split('?')[0]);
        const file = path.join(root, rel);
        if (!file.startsWith(root)) return next();
        let st: fs.Stats;
        try { st = fs.statSync(file); } catch { return next(); }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (st.isDirectory()) return res.end(JSON.stringify(fs.readdirSync(file)));
        res.end(fs.readFileSync(file));
      });
    },
  };
}

// Dev server only: the bundled catalog. In the build the helper puts it
// next to the app (`spec/catalog.generated.json` of the docs site); in the dev server
// it is missing — without it all service and company types are missing. It comes from
// `public/` or from `ORCH_SPEC_CATALOG` (file or site folder, e.g. in
// `.env.local`). If it is missing, the server responds 404 instead of with the index.html.
function devCatalog(catalogEnv: string | undefined): Plugin {
  const inPublic = path.resolve(import.meta.dirname, 'public', 'catalog.generated.json');
  const fromEnv = (): string | null => {
    if (!catalogEnv) return null;
    const p = path.resolve(import.meta.dirname, catalogEnv.replace(/^~(?=$|\/)/, process.env.HOME ?? '~'));
    if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) return p;
    return [path.join(p, 'spec', 'catalog.generated.json'), path.join(p, 'catalog.generated.json')]
      .find(f => fs.existsSync(f)) ?? path.join(p, 'spec', 'catalog.generated.json');
  };
  return {
    name: 'orch-spec:dev-catalog',
    apply: 'serve',
    configureServer(server) {
      const log = server.config.logger;
      const file = fs.existsSync(inPublic) ? inPublic : fromEnv();
      if (!file) log.warn('  Kein Katalog: public/catalog.generated.json fehlt und ORCH_SPEC_CATALOG ist nicht gesetzt.');
      else if (!fs.existsSync(file)) log.warn(`  Kein Katalog: ${file} fehlt (ORCH_SPEC_CATALOG).`);
      else log.info(`  Katalog: ${file}`);
      server.middlewares.use(`${server.config.base}catalog.generated.json`, (_req, res, next) => {
        if (file === inPublic) return next();
        if (!file || !fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(fs.readFileSync(file)); // fresh on every request — a new publishDocs applies after a reload
      });
      // with a site folder also the projects of its orch-doc, where the app looks for them (src/docProjects.ts)
      const site = file && path.basename(path.dirname(file)) === 'spec' ? path.dirname(path.dirname(file)) : null;
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        const json = site && /^\/(index\.json|[\w-]+\/docs\.json)$/.test(url) ? path.join(site, url) : null;
        if (!json || !fs.existsSync(json)) return next();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(fs.readFileSync(json));
      });
    },
  };
}

/** Dev server only: /ai/… to the studio - its key never reaches the dev server or the browser; /platform/… (the
  * runs, the projects), /spec/… (the spec of the studio) and /auth/… (who is signed in) too. Which studio is the
  * setting: `ORCH_SPEC_STUDIO=http://localhost:8881 npm run dev` for another company (one studio per company).
  * A studio with a login takes a change only from its own pages (Origin): the dev server says it is one. Its session
  * cookie is for `localhost` - sign in once on the studio itself, then the dev server sends it along. */
function studioProxy(studio: string | undefined) {
  const target = studio?.trim();
  if (!target) return undefined;
  const origin = new URL(target).origin;
  const route: ProxyOptions = {
    target, changeOrigin: true,
    configure: proxy => { proxy.on('proxyReq', req => { if (req.getHeader('origin')) req.setHeader('origin', origin); }); },
  };
  return { '/ai': route, '/platform': route, '/spec/': route, '/auth': route };
}

/** the real folder behind `node_modules` — none before the install */
function realNodeModules(): string[] {
  try { return [fs.realpathSync(path.resolve(import.meta.dirname, 'node_modules'))]; } catch { return []; }
}

export default defineConfig(({ mode }) => ({
  base: '/orch-spec/',
  plugins: [react(), tailwindcss(), sampleData(), devCatalog(loadEnv(mode, import.meta.dirname, '').ORCH_SPEC_CATALOG)],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, '.') },
  },
  server: {
    // In a git worktree `node_modules` is a link to the main checkout. Vite follows it to the
    // real folder and would refuse files there (403) - e.g. the font of the BPMN palette, whose
    // icons then stay empty. The real folder is allowed besides the project.
    fs: { allow: [searchForWorkspaceRoot(import.meta.dirname), ...realNodeModules()] },
    // sample-data can be chosen as a shared folder — the app's write accesses
    // must not trigger a dev server reload
    watch: { ignored: ['**/sample-data/**'] },
    // the AI comes from the studio (E23): with ORCH_SPEC_STUDIO (e.g. http://localhost:8880 in
    // `.env.local`) the dev server sends /ai/… there; without it the AI is off
    proxy: studioProxy(loadEnv(mode, import.meta.dirname, '').ORCH_SPEC_STUDIO),
  },
  build: {
    // The modeler (bpmn-js) is large, but is only loaded when someone expands the
    // diagram. The DMN editor (dmn-js, about 800 kB) is one chunk that is only loaded when a
    // table opens: split further, Rolldown runs its modules in the wrong order (a class extends
    // one that is not defined yet). The limit is above it, so a warning means a new big chunk.
    // The build does not show such an order problem - the e2e test «a DMN table opens in the built
    // app» does (`npm run test:standalone`): run it after any change to the chunk rules.
    chunkSizeWarningLimit: 850,
    // The libraries get their own chunks: they only change with an
    // update and thus stay in the browser cache across releases of the app.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: libraryChunk, debugName: 'libraries' }],
        },
      },
    },
  },
}));

// The chunk of a library module - or null: the bundler places the module itself.
function libraryChunk(id: string): string | null {
  if (!id.includes('node_modules/')) return null;
  const pkg = id.split('node_modules/').pop()!.split('/')[0];
  if (pkg === '@azure') return 'msal';
  if (['react', 'react-dom', 'scheduler'].includes(pkg)) return 'react';
  if (pkg === 'feelin' || pkg.startsWith('@lezer') || pkg === 'lezer-feel') return 'feel';
  if (pkg === 'lucide-react') return 'icons';
  if (['marked', 'js-yaml', 'fflate'].includes(pkg)) return 'text';
  return null;
}
