// The documentation of the company from its jar (step 6.7): the company publishes its site - the data of
// orch-doc, the APIs of its projects, the catalog of orch-spec - as a jar of its own
// (`./helper.scala publishDocsJar`), into its repository like every other artifact. The studio loads the
// newest version from there (`STUDIO_SITE_JAR`): at its start and after a «Freigeben». Nobody pushes
// anything to the studio, and new documentation needs no new image.
//
//   STUDIO_SITE_JAR   where the versions of the jar are - the folder of the artifact:
//                     - a URL in a Maven repository: `<url>/maven-metadata.xml` names the versions,
//                       the jar is `<url>/<version>/<artifact>-<version>.jar`
//                     - a folder on disk, e.g. `~/.ivy2/local/<org>/<artifact>` after `publishLocal`:
//                       a folder per version with the jar in it (or in its `jars/`)
//
// A version is unpacked once, into the workspace of the studio (`<workspace>/_site/<version>`), and served
// from there. What fails leaves the studio with what it has: the version before, or `STUDIO_SITE_DIR`.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { unzipSync } from 'fflate';
import type { Log } from './log.ts';
import { folderSource, type SiteSource } from './site.ts';

/** Where the jar of the documentation is published - and who reads it there, for a repository that asks. */
export type DocsJar = { location: string; user?: string; password?: string };

/** A documentation site is some MB - a jar far beyond that is not one. */
export const MAX_JAR_BYTES = 300 * 1024 * 1024;
export const MAX_SITE_BYTES = 1024 * 1024 * 1024;
/** How long the repository has to say which versions it has - a «Freigeben» waits for it, so a repository
  * that hangs must not hold it up for long - and how long the jar of a version may take. */
export const LOOK_TIMEOUT_MS = 15_000;
export const JAR_TIMEOUT_MS = 120_000;
export type DocsTimeouts = { lookMs: number; jarMs: number };

const isUrl = (location: string) => /^https?:\/\//i.test(location);

/** The location for the log - a URL without what may be a secret in it. */
export function describeDocsJar(jar: DocsJar): string {
  if (!isUrl(jar.location)) return jar.location;
  try {
    const u = new URL(jar.location);
    return `${u.origin}${u.pathname}`;
  } catch {
    return 'a URL that is none';
  }
}

/** The versions a `maven-metadata.xml` names. */
export const versionsOfMetadata = (xml: string): string[] =>
  [...xml.matchAll(/<version>\s*([^<\s]+)\s*<\/version>/g)].map((m) => m[1]!);

/** Is `a` before `b` (< 0), after it (> 0) or the same: part by part, numbers as numbers -
  * `2026.1214.073455` is after `2026.1109.150000`, `0.10.0` after `0.9.0`, `1.0.1` after `1.0`. A part
  * that is no number is before a number and before no part at all: `1.0-SNAPSHOT` and `1.0-RC1` are
  * before `1.0`. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(/[.\-+_]/);
  const [x, y] = [parts(a), parts(b)];
  const at = Array.from({ length: Math.max(x.length, y.length) }, (_, i) => i).find((i) => (x[i] ?? '') !== (y[i] ?? ''));
  if (at === undefined) return 0;
  const [p, q] = [x[at] ?? '', y[at] ?? ''];
  const isNumber = (part: string) => /^\d+$/.test(part);
  if (isNumber(p) && isNumber(q)) return BigInt(p) < BigInt(q) ? -1 : 1;
  // a number is after a word (`1.0.1` after `1.0.RC1`) and after no part (`1.0.1` after `1.0`)
  if (isNumber(p) !== isNumber(q)) return isNumber(p) ? 1 : -1;
  // a word is before no part: `1.0-SNAPSHOT` before `1.0`
  if (p === '' || q === '') return p === '' ? 1 : -1;
  return p < q ? -1 : 1;
}

export const newestVersion = (versions: string[]): string | undefined =>
  versions.reduce<string | undefined>((best, v) => (best === undefined || compareVersions(v, best) > 0 ? v : best), undefined);

/** A version as the name of a folder - nothing that could leave the folder. */
const VERSION = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,99}$/;

/** The path of a file in the jar as it lies in the site - undefined for what is no file of it (a folder,
  * `META-INF`) or could leave it. */
export function entryPath(name: string): string | undefined {
  if (name.endsWith('/') || name.includes('\\') || name.includes('\u0000')) return undefined;
  const parts = name.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return undefined;
  if (parts[0]!.toUpperCase() === 'META-INF') return undefined;
  return parts.join('/');
}

/** Unpacks the jar into `target` (a new folder). The site is the jar itself, or its folder `site/` (as
  * on a classpath). Returns the folder of the site - or says why the jar is no documentation. */
export function unpackSite(jar: Uint8Array, target: string): string {
  const sizes = { total: 0 };
  const files = unzipSync(jar, {
    filter: (f) => {
      if (entryPath(f.name) === undefined) return false;
      sizes.total += f.originalSize;
      if (sizes.total > MAX_SITE_BYTES) throw new Error(`unpacked it is larger than ${MAX_SITE_BYTES / 1024 / 1024} MB`);
      return true;
    },
  });
  Object.entries(files).forEach(([name, bytes]) => {
    const file = join(target, ...entryPath(name)!.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  });
  const site = [target, join(target, 'site')].find((dir) => existsSync(join(dir, 'index.json')));
  if (!site) throw new Error('it is no documentation site - no index.json in it');
  return site;
}

type Found = { version: string; jar: () => Promise<Uint8Array> };

/** The newest version at the location and how to get its jar - undefined: none is published yet. */
async function newestAt(jar: DocsJar, fetchFn: typeof fetch, timeouts: DocsTimeouts): Promise<Found | undefined> {
  if (!isUrl(jar.location)) {
    const dir = jar.location;
    const jarIn = (version: string) =>
      [join(dir, version), join(dir, version, 'jars')]
        .flatMap((d) => { try { return readdirSync(d).map((f) => join(d, f)); } catch { return []; } })
        .find((f) => f.endsWith('.jar') && !/-(sources|javadoc)\.jar$/.test(f) && statSync(f).isFile());
    const versions = (() => { try { return readdirSync(dir); } catch { return []; } })().filter((v) => VERSION.test(v) && jarIn(v));
    const version = newestVersion(versions);
    return version === undefined ? undefined : { version, jar: async () => new Uint8Array(readFileSync(jarIn(version)!)) };
  }
  const base = jar.location.replace(/\/+$/, '');
  const headers = jar.user ? { authorization: `Basic ${Buffer.from(`${jar.user}:${jar.password ?? ''}`).toString('base64')}` } : undefined;
  const get = async (url: string, timeoutMs: number) => {
    const r = await fetchFn(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) }).catch((e: unknown) => {
      if (e instanceof Error && e.name === 'TimeoutError') throw new Error(`${new URL(url).pathname} did not answer within ${Math.round(timeoutMs / 1000)} s`);
      throw e;
    });
    if (r.status === 404) return undefined;
    if (!r.ok) throw new Error(`${new URL(url).pathname} answers ${r.status}`);
    return r;
  };
  const metadata = await get(`${base}/maven-metadata.xml`, timeouts.lookMs);
  const version = metadata ? newestVersion(versionsOfMetadata(await metadata.text()).filter((v) => VERSION.test(v))) : undefined;
  if (version === undefined) return undefined;
  const artifact = decodeURIComponent(base.split('/').pop() ?? '');
  return {
    version,
    jar: async () => {
      const r = await get(`${base}/${encodeURIComponent(version)}/${encodeURIComponent(`${artifact}-${version}.jar`)}`, timeouts.jarMs);
      if (!r) throw new Error(`the repository names the version ${version}, but has no jar of it`);
      if (Number(r.headers.get('content-length') ?? 0) > MAX_JAR_BYTES) throw new Error(`the jar is larger than ${MAX_JAR_BYTES / 1024 / 1024} MB`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.byteLength > MAX_JAR_BYTES) throw new Error(`the jar is larger than ${MAX_JAR_BYTES / 1024 / 1024} MB`);
      return bytes;
    },
  };
}

/** What a look for new documentation found: the version that is served now and whether it is a new one;
  * `none` - nothing is published yet; or why it did not work (then the studio serves what it had). */
export type DocsLoad = { status: 'loaded'; version: string; changed: boolean } | { status: 'none' } | { status: 'failed'; message: string };

export type CompanyDocs = {
  /** the site of the version that is loaded - nothing before the first */
  source: SiteSource;
  /** the version that is served */
  version: () => string | undefined;
  /** without the repository: serves the newest version that is unpacked already (a studio that starts
    * again) - its version, undefined if there is none */
  start: () => string | undefined;
  /** looks for the newest version and serves it from now on - one look at a time */
  load: () => Promise<DocsLoad>;
};

/** The documentation of the company from its jar. `cacheDir`: where the versions are unpacked
  * (`<workspace>/_site`) - a version that is there is not fetched again. */
export function companyDocs(o: { jar: DocsJar; cacheDir: string; log: Log; fetchFn?: typeof fetch; timeouts?: Partial<DocsTimeouts> }): CompanyDocs {
  const fetchFn = o.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeouts: DocsTimeouts = { lookMs: LOOK_TIMEOUT_MS, jarMs: JAR_TIMEOUT_MS, ...o.timeouts };
  const state: { now?: { version: string; source: SiteSource }; queue: Promise<unknown> } = { queue: Promise.resolve() };
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const dirOf = (version: string) => join(o.cacheDir, version);
  /** The folder of the site in an unpacked version - undefined if it is not (completely) there. */
  const siteIn = (version: string) => [dirOf(version), join(dirOf(version), 'site')].find((dir) => existsSync(join(dir, 'index.json')));
  const serve = (version: string, site: string): DocsLoad => {
    const changed = state.now?.version !== version;
    if (changed) {
      state.now = { version, source: folderSource(site) };
      // what is not served any more - and what a start that was interrupted left
      (() => { try { return readdirSync(o.cacheDir); } catch { return []; } })()
        .filter((name) => name !== version)
        .forEach((name) => rmSync(join(o.cacheDir, name), { recursive: true, force: true }));
    }
    return { status: 'loaded', version, changed };
  };
  /** Without the repository: the newest version that is unpacked already - a studio that starts again. */
  const unpacked = () => newestVersion((() => { try { return readdirSync(o.cacheDir); } catch { return []; } })().filter((v) => VERSION.test(v) && siteIn(v)));

  const look = async (): Promise<DocsLoad> => {
    try {
      const found = await newestAt(o.jar, fetchFn, timeouts);
      if (!found) return state.now ? { status: 'loaded', version: state.now.version, changed: false } : { status: 'none' };
      const there = siteIn(found.version);
      if (there) return serve(found.version, there);
      const bytes = await found.jar();
      // unpacked beside the versions, then renamed - a version that is there is complete
      const tmp = join(o.cacheDir, `.tmp-${randomUUID()}`);
      try {
        mkdirSync(tmp, { recursive: true });
        unpackSite(bytes, tmp);
        rmSync(dirOf(found.version), { recursive: true, force: true });
        renameSync(tmp, dirOf(found.version));
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
      return serve(found.version, siteIn(found.version)!);
    } catch (e) {
      const text = `the documentation of ${describeDocsJar(o.jar)} could not be loaded: ${message(e)}`;
      const before = state.now?.version ?? unpacked();
      if (!state.now && before) serve(before, siteIn(before)!);
      o.log.warn(`${text}${before ? ` - the studio serves the version ${before}` : ''}`);
      return { status: 'failed', message: message(e) };
    }
  };

  return {
    source: { read: (rel) => state.now?.source.read(rel) },
    version: () => state.now?.version,
    start: () => {
      const before = state.now?.version ?? unpacked();
      if (!state.now && before) serve(before, siteIn(before)!);
      return state.now?.version;
    },
    load: () => {
      const next = state.queue.then(look, look);
      state.queue = next;
      return next;
    },
  };
}
