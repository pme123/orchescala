// The documentation of the company from its jar (step 6.7): the newest version of a folder (as `publishLocal`
// leaves it) and of a Maven repository (a fake `fetch`), unpacked once and served; what fails leaves the
// studio with what it had.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { siteJarFromEnv } from '../src/config.ts';
import { companyDocs, compareVersions, describeDocsJar, entryPath, newestVersion, unpackSite, versionsOfMetadata } from '../src/docs.ts';
import { memoryLog } from '../src/log.ts';
import { folderSource, siteOf } from '../src/site.ts';

/** A jar of the documentation as sbt packages it: the site at its root, next to the manifest. */
const jarOf = (files: Record<string, string>) =>
  zipSync({ 'META-INF/MANIFEST.MF': strToU8('Manifest-Version: 1.0\n'), ...Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])) });
const site = (label: string) => ({
  'index.json': `{"companies":["democompany"],"label":"${label}"}`,
  'democompany/docs.json': '{}',
  'spec/catalog.generated.json': `{"catalog":"${label}"}`,
});
const tmp = () => mkdtempSync(join(tmpdir(), 'docs-'));
const text = (b: Buffer | undefined) => b?.toString('utf8');

test('the newest version - numbers as numbers, part by part', () => {
  assert.ok(compareVersions('2026.1214.073455', '2026.1109.150000') > 0);
  // a word is a version before: never the newest next to its release
  assert.ok(compareVersions('1.0-SNAPSHOT', '1.0') < 0);
  assert.ok(compareVersions('1.0', '1.0-RC1') > 0);
  assert.ok(compareVersions('1.0.1', '1.0.RC1') > 0);
  assert.ok(compareVersions('1.0-RC2', '1.0-RC1') > 0);
  assert.equal(newestVersion(['1.0-SNAPSHOT', '1.0', '0.9.0']), '1.0');
  assert.ok(compareVersions('0.10.0', '0.9.0') > 0);
  assert.ok(compareVersions('1.0', '1.0.1') < 0);
  assert.ok(compareVersions('1.0.0-20261214-0734', '1.0.0-20261214-0733') > 0);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(newestVersion(['2026.1109.1500', '2026.1214.0734', '2026.1214.0100']), '2026.1214.0734');
  assert.equal(newestVersion([]), undefined);
  assert.deepEqual(
    versionsOfMetadata('<metadata><versioning><latest>9</latest><versions>\n<version>2026.1109.1500</version><version> 2026.1214.0734 </version></versions></versioning></metadata>'),
    ['2026.1109.1500', '2026.1214.0734'],
  );
});

test('the files of a jar - never the manifest, never out of the site', () => {
  assert.equal(entryPath('index.json'), 'index.json');
  assert.equal(entryPath('democompany/docs.json'), 'democompany/docs.json');
  ['META-INF/MANIFEST.MF', 'meta-inf/x', 'democompany/', '../evil', 'a/../../evil', '/etc/passwd', 'a//b', 'a\\b', './a'].forEach((name) =>
    assert.equal(entryPath(name), undefined, name));
});

test('a jar is unpacked as the site - at its root, or in its folder site/; another jar is refused', () => {
  const root = tmp();
  try {
    const a = join(root, 'a');
    assert.equal(unpackSite(jarOf({ ...site('root'), '../evil.txt': 'x' }), a), a);
    assert.deepEqual(readdirSync(a).sort(), ['democompany', 'index.json', 'spec']);
    assert.equal(existsSync(join(root, 'evil.txt')), false);
    const b = join(root, 'b');
    assert.equal(unpackSite(jarOf(Object.fromEntries(Object.entries(site('nested')).map(([k, v]) => [`site/${k}`, v]))), b), join(b, 'site'));
    assert.throws(() => unpackSite(jarOf({ 'orchescala/Some.class': 'x' }), join(root, 'c')), /no documentation site/);
    assert.throws(() => unpackSite(strToU8('no zip'), join(root, 'd')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a folder as publishLocal leaves it - the newest version is served, a newer one after the next look, the old one removed', async () => {
  const root = tmp();
  try {
    const repo = join(root, 'ivy/democompany/democompany-orchescala-docs_3');
    const cacheDir = join(root, 'workspace/_site');
    const publish = (version: string, label: string, dir = 'jars') => {
      mkdirSync(join(repo, version, dir), { recursive: true });
      writeFileSync(join(repo, version, dir, 'democompany-orchescala-docs_3.jar'), jarOf(site(label)));
      // what sbt puts next to it
      writeFileSync(join(repo, version, dir, 'democompany-orchescala-docs_3-sources.jar'), jarOf({ 'x.scala': '' }));
    };
    const log = memoryLog();
    const docs = companyDocs({ jar: { location: repo }, cacheDir, log });
    const served = siteOf([docs.source, undefined]);
    const catalog = () => { const r = served.resolve('/spec/catalog.generated.json'); return r.kind === 'file' ? r.bytes.toString('utf8') : r.kind; };

    // nothing published yet
    assert.deepEqual(await docs.load(), { status: 'none' });
    assert.equal(docs.version(), undefined);
    assert.equal(catalog(), 'notFound');

    publish('2026.1109.1500', 'november');
    assert.deepEqual(await docs.load(), { status: 'loaded', version: '2026.1109.1500', changed: true });
    assert.equal(catalog(), '{"catalog":"november"}');
    assert.deepEqual(await docs.load(), { status: 'loaded', version: '2026.1109.1500', changed: false });

    // a release: a new version - a Maven layout this time (the jar in the folder of the version)
    publish('2026.1214.0734', 'december', '.');
    mkdirSync(join(repo, 'not a version'), { recursive: true });
    assert.deepEqual(await docs.load(), { status: 'loaded', version: '2026.1214.0734', changed: true });
    assert.equal(docs.version(), '2026.1214.0734');
    assert.equal(catalog(), '{"catalog":"december"}');
    assert.deepEqual(readdirSync(cacheDir), ['2026.1214.0734']);

    // looks at the same time come one after the other
    publish('2026.1214.0900', 'later');
    assert.deepEqual((await Promise.all([docs.load(), docs.load()])).map((r) => r.status === 'loaded' && [r.version, r.changed]), [['2026.1214.0900', true], ['2026.1214.0900', false]]);
    assert.deepEqual(log.lines.filter((l) => l.startsWith('WARN')), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a Maven repository - maven-metadata.xml names the versions; what fails leaves the version before; a new start serves what is unpacked', async () => {
  const root = tmp();
  try {
    const cacheDir = join(root, '_site');
    const base = 'https://repo.democompany.ch/artifactory/libs-release/democompany/democompany-orchescala-docs_3';
    const repo: { versions: string[]; jars: Record<string, Uint8Array>; down: boolean; seen: { url: string; auth: string | null }[] } = { versions: [], jars: {}, down: false, seen: [] };
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      repo.seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
      if (repo.down) throw new Error('fetch failed');
      if (url === `${base}/maven-metadata.xml`)
        return repo.versions.length
          ? new Response(`<metadata><versioning><versions>${repo.versions.map((v) => `<version>${v}</version>`).join('')}</versions></versioning></metadata>`)
          : new Response(null, { status: 404 });
      const jar = repo.jars[url];
      return jar ? new Response(new Uint8Array(jar)) : new Response(null, { status: 404 });
    }) as typeof fetch;
    const jar = { location: `${base}/`, user: 'studio', password: 'geheim' };
    const log = memoryLog();
    const docs = companyDocs({ jar, cacheDir, log, fetchFn });
    const label = () => text(docs.source.read('index.json'));

    assert.deepEqual(await docs.load(), { status: 'none' });
    repo.versions = ['2026.1109.1500'];
    repo.jars[`${base}/2026.1109.1500/democompany-orchescala-docs_3-2026.1109.1500.jar`] = jarOf(site('november'));
    assert.deepEqual(await docs.load(), { status: 'loaded', version: '2026.1109.1500', changed: true });
    assert.match(label() ?? '', /november/);
    assert.ok(repo.seen.every((s) => s.auth === `Basic ${Buffer.from('studio:geheim').toString('base64')}`));

    // the repository names a version it has no jar of - the studio keeps what it serves
    repo.versions = ['2026.1109.1500', '2026.1214.0734'];
    const missing = await docs.load();
    assert.deepEqual([missing.status, docs.version()], ['failed', '2026.1109.1500']);
    // a jar that is no documentation
    repo.jars[`${base}/2026.1214.0734/democompany-orchescala-docs_3-2026.1214.0734.jar`] = jarOf({ 'Some.class': 'x' });
    const wrong = await docs.load();
    assert.deepEqual([wrong.status, wrong.status === 'failed' && wrong.message, docs.version()], ['failed', 'it is no documentation site - no index.json in it', '2026.1109.1500']);
    assert.match(label() ?? '', /november/);
    assert.deepEqual(readdirSync(cacheDir), ['2026.1109.1500']);
    // the repository answers 503
    const broken = companyDocs({ jar, cacheDir: join(root, 'other'), log, fetchFn: (async () => new Response(null, { status: 503 })) as typeof fetch });
    assert.deepEqual(await broken.load(), { status: 'failed', message: '/artifactory/libs-release/democompany/democompany-orchescala-docs_3/maven-metadata.xml answers 503' });

    repo.jars[`${base}/2026.1214.0734/democompany-orchescala-docs_3-2026.1214.0734.jar`] = jarOf(site('december'));
    assert.deepEqual(await docs.load(), { status: 'loaded', version: '2026.1214.0734', changed: true });
    assert.match(label() ?? '', /december/);

    // the studio starts again while the repository is down: what is unpacked is served
    repo.down = true;
    const seenBefore = repo.seen.length;
    const again = companyDocs({ jar, cacheDir, log, fetchFn });
    // nothing unpacked: nothing to serve at once
    assert.equal(companyDocs({ jar, cacheDir: join(root, 'empty'), log, fetchFn }).start(), undefined);
    // at once, without the repository
    assert.equal(again.start(), '2026.1214.0734');
    assert.match(text(again.source.read('index.json')) ?? '', /december/);
    assert.deepEqual(repo.seen.length, seenBefore);
    assert.deepEqual(await again.load(), { status: 'failed', message: 'fetch failed' });
    assert.equal(again.version(), '2026.1214.0734');
    assert.match(text(again.source.read('index.json')) ?? '', /december/);
    // never the password in the log
    assert.ok(log.lines.length > 0 && log.lines.every((l) => !l.includes('geheim')));
    assert.ok(log.lines.some((l) => l.includes('could not be loaded: fetch failed - the studio serves the version 2026.1214.0734')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a repository that hangs does not hold the start up - after the timeout the studio serves what it has', async () => {
  const root = tmp();
  try {
    // answers never - until the request is given up. A real request holds its socket open; here a timer
    // stands in for it: the timer of AbortSignal.timeout alone does not keep Node running
    const hangs = ((_: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const socket = setTimeout(() => reject(new Error('the request was not given up')), 10_000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(socket);
          reject(init.signal!.reason);
        });
      })) as typeof fetch;
    const log = memoryLog();
    const docs = companyDocs({ jar: { location: 'https://repo.democompany.ch/libs/docs' }, cacheDir: join(root, '_site'), log, fetchFn: hangs, timeouts: { lookMs: 40 } });
    const started = Date.now();
    assert.deepEqual(await docs.load(), { status: 'failed', message: '/libs/docs/maven-metadata.xml did not answer within 0 s' });
    assert.ok(Date.now() - started < 2000);
    assert.equal(docs.version(), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the jar wins over the folder of the documentation - the folder until a version is loaded', async () => {
  const root = tmp();
  try {
    const repo = join(root, 'repo');
    const folder = join(root, 'site');
    mkdirSync(join(folder, 'spec'), { recursive: true });
    writeFileSync(join(folder, 'spec/catalog.generated.json'), '{"catalog":"folder"}');
    const docs = companyDocs({ jar: { location: repo }, cacheDir: join(root, '_site'), log: memoryLog() });
    const served = siteOf([docs.source, folderSource(folder)]);
    const catalog = () => { const r = served.resolve('/spec/catalog.generated.json'); return r.kind === 'file' ? r.bytes.toString('utf8') : r.kind; };
    await docs.load();
    assert.equal(catalog(), '{"catalog":"folder"}');
    mkdirSync(join(repo, '1.0.0'), { recursive: true });
    writeFileSync(join(repo, '1.0.0', 'docs.jar'), jarOf(site('jar')));
    await docs.load();
    assert.equal(catalog(), '{"catalog":"jar"}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('STUDIO_SITE_JAR - a URL or a folder; a user needs a password and https', () => {
  assert.equal(siteJarFromEnv({}), undefined);
  assert.deepEqual(siteJarFromEnv({ STUDIO_SITE_JAR: ' https://repo.democompany.ch/libs/democompany/docs_3 ' }), { location: 'https://repo.democompany.ch/libs/democompany/docs_3' });
  assert.deepEqual(
    siteJarFromEnv({ STUDIO_SITE_JAR: 'https://repo.democompany.ch/libs/docs_3', STUDIO_SITE_JAR_USER: 'studio', STUDIO_SITE_JAR_PASSWORD: 'geheim' }),
    { location: 'https://repo.democompany.ch/libs/docs_3', user: 'studio', password: 'geheim' },
  );
  assert.deepEqual(siteJarFromEnv({ STUDIO_SITE_JAR: '~/.ivy2/local/democompany/docs_3' }), { location: join(homedir(), '.ivy2/local/democompany/docs_3') });
  assert.deepEqual(siteJarFromEnv({ STUDIO_SITE_JAR: 'repo/docs' }, '/srv/studio'), { location: '/srv/studio/repo/docs' });
  assert.deepEqual(siteJarFromEnv({ STUDIO_SITE_JAR: 'http://localhost:8081/docs', STUDIO_SITE_JAR_USER: 'u', STUDIO_SITE_JAR_PASSWORD: 'p' })?.user, 'u');
  assert.throws(() => siteJarFromEnv({ STUDIO_SITE_JAR_USER: 'studio' }), /but not STUDIO_SITE_JAR/);
  assert.throws(() => siteJarFromEnv({ STUDIO_SITE_JAR: 'https://repo/docs', STUDIO_SITE_JAR_USER: 'studio' }), /belong together/);
  assert.throws(() => siteJarFromEnv({ STUDIO_SITE_JAR: 'http://repo.democompany.ch/docs', STUDIO_SITE_JAR_USER: 'u', STUDIO_SITE_JAR_PASSWORD: 'p' }), /needs https/);
  assert.throws(() => siteJarFromEnv({ STUDIO_SITE_JAR: 'https://u:p@repo.democompany.ch/docs' }), /has a user in the URL/);
  assert.throws(() => siteJarFromEnv({ STUDIO_SITE_JAR: 'ftp://repo/docs' }), /no URL with http or https/);
  assert.throws(() => siteJarFromEnv({ STUDIO_SITE_JAR: 'https://repo.democompany.ch/docs?token=abc' }), /without «\?» and «#»/);
  assert.throws(() => siteJarFromEnv({ STUDIO_SITE_JAR: '/srv/docs', STUDIO_SITE_JAR_USER: 'u', STUDIO_SITE_JAR_PASSWORD: 'p' }), /is a folder/);
  // the log names where - never more of a URL than its path
  assert.equal(describeDocsJar({ location: 'https://repo.democompany.ch/libs/docs_3?token=abc' }), 'https://repo.democompany.ch/libs/docs_3');
  assert.equal(describeDocsJar({ location: '/srv/docs' }), '/srv/docs');
});
