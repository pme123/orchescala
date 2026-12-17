// The script that reads the API catalogue of Finnova (https://xp.finnova.com/interface-catalog/).
//
// The catalogue needs a login and lets no other page read it - so orch-spec cannot load it. The
// script runs where the login is: in the browser, on a page of the catalogue (as a bookmark or in
// the console). It reads the index and the OpenAPIs and saves them as ONE file (bundle.ts), which
// the admin area imports. It sends nothing anywhere and reads no cookies.
//
// How the catalogue is built (2026-12):
//   docs/sidebar.html                                        the whole tree: service / object / version / file
//   docs/api-catalogue/<service>/<object>/<version>/<file>.swagger.html
//   assets/docs/api-catalogue/<service>/<object>/<version>/<file>.swagger.json
//                       … /<version>/<any folder>/<file>.swagger.json   if a version has several files -
//                       then only the page of the file knows its address
// A version is the date of its release (`260605`), sometimes with a letter (`260331b`).

export const FINNOVA_URL = 'https://xp.finnova.com/interface-catalog/docs/api-catalogue.html';

export interface FinnovaOptions {
  /** the release: per API its newest version up to this one; empty: the latest */
  stand: string;
  /** ids of the services (`account_master`); empty: all */
  only: string[];
  /** name of the file */
  file: string;
}

/**
 * Runs on the page of the catalogue - its SOURCE is the script (`toString`), so it uses nothing from
 * outside of itself. `save: false` answers with the bundle instead of saving it (tests).
 */
export async function loadFinnovaCatalogue(options: FinnovaOptions & { save?: boolean }): Promise<unknown> {
  const root = '/interface-catalog/';
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:99999;max-width:360px;padding:12px 16px;border-radius:8px;background:#111;color:#fff;font:13px/1.4 sans-serif;box-shadow:0 4px 20px rgba(0,0,0,.4)';
  const say = (text: string) => { box.textContent = `Orch Spec: ${text}`; };
  document.body.appendChild(box);
  try {
    if (!location.pathname.startsWith(root)) throw new Error('Bitte auf einer Seite des API-Katalogs von Finnova starten.');
    say('Inhaltsverzeichnis wird gelesen …');
    // without a login the answer is the page of the login (another host - the browser refuses it)
    const load = async (path: string) => {
      const r = await fetch(path, { credentials: 'same-origin' }).catch(() => null);
      if (!r || r.redirected) throw new Error('Die Anmeldung bei Finnova ist abgelaufen - neu anmelden und nochmals starten.');
      return r;
    };
    const side = await load(`${root}docs/sidebar.html`);
    if (!side.ok) throw new Error(`Das Inhaltsverzeichnis antwortet mit ${side.status}.`);
    const tree = new DOMParser().parseFromString(await side.text(), 'text/html');
    const names = new Map<string, string>();
    const objects = new Map<string, Map<string, string[]>>();
    for (const a of Array.from(tree.querySelectorAll('a[href*="/api-catalogue/"]'))) {
      const parts = (a.getAttribute('href') || '').split(/[?#]/)[0].split('/api-catalogue/')[1].split('/');
      const label = (a.textContent || '').trim().split('\n')[0].trim();
      const last = parts[parts.length - 1];
      if (parts.length <= 2 && label) names.set(parts.join('/').replace(/\.html$/, ''), label);
      if (parts.length !== 4 || !last.endsWith('.swagger.html')) continue;
      const id = `${parts[0]}/${parts[1]}`;
      const versions = objects.get(id) || new Map<string, string[]>();
      const files = versions.get(parts[2]) || [];
      const file = last.slice(0, -'.swagger.html'.length);
      if (!files.includes(file)) files.push(file);
      versions.set(parts[2], files);
      objects.set(id, versions);
      names.set(`${id}/${file}`, label.replace(/\.swagger$/, ''));
    }
    if (!objects.size) throw new Error('Im Inhaltsverzeichnis steht keine API - ist der Katalog anders aufgebaut als bisher?');

    const services = Array.from(new Set(Array.from(objects.keys()).map(id => id.split('/')[0]))).sort().map(id => ({ id, name: names.get(id) || id }));
    const count = new Map<string, number>();
    objects.forEach(versions => versions.forEach((_, v) => count.set(v, (count.get(v) || 0) + 1)));
    const stands = Array.from(count.entries()).map(([version, apis]) => ({ version, apis })).sort((a, b) => b.apis - a.apis || (a.version < b.version ? 1 : -1));

    const notYet: string[] = [];
    const jobs: { id: string; service: string; name: string; version: string; page: string; urls: string[] }[] = [];
    objects.forEach((versions, object) => {
      const service = object.split('/')[0];
      if (options.only.length && !options.only.includes(service)) return;
      const fitting = Array.from(versions.keys()).filter(v => !options.stand || v <= options.stand || v.startsWith(options.stand)).sort();
      const version = fitting[fitting.length - 1];
      if (!version) { notYet.push(object); return; }
      const files = versions.get(version) || [];
      for (const file of files) {
        const at = `${root}assets/docs/api-catalogue/${object}/${version}/`;
        const flat = `${at}${file}.swagger.json`;
        const nested = `${at}${file}/${file}.swagger.json`;
        // the object itself when it has one file of its name - otherwise one API per file
        const single = files.length === 1;
        jobs.push({
          id: single ? object : `${object}/${file}`,
          service: names.get(service) || service,
          name: (single && names.get(object)) || names.get(`${object}/${file}`) || file,
          version,
          page: `${root}docs/api-catalogue/${object}/${version}/${file}.swagger.html`,
          urls: single ? [flat, nested] : [nested, flat],
        });
      }
    });

    const apis: { id: string; service: string; name: string; version: string; doc: unknown }[] = [];
    const failed: { id: string; problem: string }[] = [];
    const total = jobs.length;
    const worker = async (): Promise<void> => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        let doc: unknown = null;
        let problem = '';
        const read = async (url: string) => {
          const r = await load(url);
          if (!r.ok) { problem = `antwortet mit ${r.status}`; return; }
          try { doc = await r.json(); } catch { problem = 'kein JSON'; }
        };
        for (const url of job.urls) if (!doc) await read(url);
        if (!doc) {
          // somewhere else: the page of the file links it
          const r = await load(job.page);
          const page = r.ok ? new DOMParser().parseFromString(await r.text(), 'text/html') : null;
          const url = page?.querySelector('a[href$=".swagger.json"]')?.getAttribute('href');
          if (url?.startsWith(root)) await read(url);
        }
        if (doc) apis.push({ id: job.id, service: job.service, name: job.name, version: job.version, doc });
        else failed.push({ id: job.id, problem });
        say(`${apis.length + failed.length} von ${total} APIs gelesen …`);
      }
    };
    // a few at a time - it is somebody else's server
    await Promise.all([worker(), worker(), worker(), worker()]);
    apis.sort((a, b) => (a.id < b.id ? -1 : 1));

    const bundle = {
      kind: 'orch-api-bundle', version: 1, url: location.origin + root, loadedAt: new Date().toISOString(),
      stand: options.stand, services, stands, apis, failed, notYet,
    };
    if (options.save === false) { box.remove(); return bundle; }
    const href = URL.createObjectURL(new Blob([JSON.stringify(bundle)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = options.file;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
    say(`${apis.length} APIs gespeichert als «${options.file}»${failed.length ? `, ${failed.length} nicht lesbar` : ''} - jetzt im Admin-Bereich importieren.`);
    setTimeout(() => box.remove(), 15000);
    return undefined;
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
    setTimeout(() => box.remove(), 15000);
    if (options.save === false) throw e;
    return undefined;
  }
}

/** The script with its options - to paste into the console or as a bookmark (`javascript:`). */
export function finnovaScript(options: FinnovaOptions): string {
  return `(${loadFinnovaCatalogue.toString()})(${JSON.stringify(options)});`;
}

export const asBookmark = (script: string): string => `javascript:${encodeURIComponent(`void ${script}`)}`;
