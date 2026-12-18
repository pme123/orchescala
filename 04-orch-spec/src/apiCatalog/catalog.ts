// The API catalog of the folder: the OpenAPIs of the systems a company calls (a core banking
// system, a CRM …), to create services from - and to load again when the provider has a new release.
//
//   api-catalog/index.json                  the sources, per source its APIs with their operations
//   api-catalog/<source>.<api>.json         the OpenAPI of one API, as the provider publishes it
//
// All files in one folder: SharePoint cannot list the folders. A collection keeps its own copy of
// the OpenAPI it was created from (services/openapi/) - so loading again changes no service, it
// only says which collections have operations that changed (see `affected`). And the catalog stays
// out of the runs of the studio (platform/collect.ts): the code never needs it.
import type { StorageBackend } from '../backend';
import { serviceOf } from '../services/openApiRest';
import type { ServiceCollectionSpec } from '../services/types';
import { slugify } from '../util';
import type { ApiBundle, BundleApi } from './bundle';
import { API_CATALOG_DIR } from './dir';
import { hashOf, operationsOf, type CatalogOperation } from './fingerprint';

export const INDEX_PATH = `${API_CATALOG_DIR}/index.json`;

export interface CatalogApi {
  id: string;
  service: string;
  name: string;
  version: string;
  /** its file in the folder */
  path: string;
  /** of the whole file - equal: nothing to write */
  hash: string;
  operations: CatalogOperation[];
}

export interface CatalogSource {
  id: string;
  title: string;
  /** `finnova`: a bundle of the script replaces it; `files`: single files, each one replaces itself */
  kind: 'finnova' | 'files';
  /**
   * The service project its APIs belong to (`esprit-services`): a collection from one of them goes
   * there, and its OpenAPI files are looked for in that project's folder. Empty: chosen per collection.
   */
  project?: string;
  /** what the script loads: the release (empty: the latest) and the services (empty: all) */
  stand?: string;
  only?: string[];
  url?: string;
  /** when the provider's catalogue was read */
  loadedAt?: string;
  /** what the catalogue offers - to choose from */
  services?: { id: string; name: string }[];
  stands?: { version: string; apis: number }[];
  apis: CatalogApi[];
}

export interface CatalogIndex { version: 1; sources: CatalogSource[] }

export const EMPTY_INDEX: CatalogIndex = { version: 1, sources: [] };

/** Where a collection has its OpenAPI from. */
export interface CatalogRef { source: string; api: string; version: string }

/** A problem is thrown: a broken index must not be taken for an empty one - the next import would replace it. */
export async function readIndex(be: StorageBackend): Promise<{ index: CatalogIndex; version?: string }> {
  const read = await be.read(INDEX_PATH);
  if (!read) return { index: EMPTY_INDEX };
  const data = JSON.parse(read.text) as Partial<CatalogIndex> | null;
  if (data?.version !== 1 || !Array.isArray(data.sources)) throw new Error(`${INDEX_PATH} ist kein API-Katalog der Version 1.`);
  return { index: { version: 1, sources: data.sources }, version: read.version };
}

// ── What an import would change ─────────────────────────────────────────────

export interface ApiChange {
  id: string;
  service: string;
  name: string;
  before?: string;
  after?: string;
  /** keys of the operations */
  added: string[];
  changed: string[];
  removed: string[];
}

export interface ImportPlan {
  added: ApiChange[];
  changed: ApiChange[];
  removed: ApiChange[];
  unchanged: number;
  /** APIs without operations - there is nothing to create a service from */
  empty: string[];
  /** not readable - what the catalog has of them stays */
  failed: { id: string; problem: string }[];
  /** the source as it is after the import */
  next: CatalogSource;
  write: { path: string; text: string }[];
  remove: string[];
}

const fileOf = (source: string, id: string, taken: ReadonlySet<string>): string => {
  const base = `${API_CATALOG_DIR}/${source}.${slugify(id) || 'api'}`;
  // two ids with the same slug (`a_b` and `a-b`): the second one gets its hash
  return taken.has(`${base}.json`) ? `${base}-${hashOf(id)}.json` : `${base}.json`;
};

const byName = (a: CatalogApi, b: CatalogApi) => a.service.localeCompare(b.service) || a.name.localeCompare(b.name);

/**
 * What the APIs change in a source. `replace`: they are all it has - what is missing goes (a bundle);
 * otherwise they come on top (single files).
 */
export function planImport(source: CatalogSource, apis: BundleApi[], o: { replace: boolean; failed?: ImportPlan['failed'] }): ImportPlan {
  const before = new Map(source.apis.map(a => [a.id, a]));
  const failed = [...(o.failed ?? [])];
  const plan: Omit<ImportPlan, 'next'> = { added: [], changed: [], removed: [], unchanged: 0, empty: [], failed, write: [], remove: [] };
  const taken = new Set(source.apis.map(a => a.path));
  const now = new Map<string, CatalogApi>();
  for (const api of apis) {
    const old = before.get(api.id);
    let operations: CatalogOperation[];
    try { operations = operationsOf(api.doc); } catch (e) {
      failed.push({ id: api.id, problem: e instanceof Error ? e.message : String(e) });
      continue;
    }
    if (!operations.length) { plan.empty.push(api.id); continue; }
    const text = `${JSON.stringify(api.doc, null, 1)}\n`;
    const hash = hashOf(text);
    const path = old?.path ?? fileOf(source.id, api.id, taken);
    taken.add(path);
    now.set(api.id, { id: api.id, service: api.service, name: api.name, version: api.version, path, hash, operations });
    const was = new Map((old?.operations ?? []).map(x => [x.key, x.hash]));
    const is = new Set(operations.map(x => x.key));
    const change: ApiChange = {
      id: api.id, service: api.service, name: api.name, after: api.version,
      ...(old ? { before: old.version } : {}),
      added: operations.filter(x => !was.has(x.key)).map(x => x.key),
      changed: operations.filter(x => was.has(x.key) && was.get(x.key) !== x.hash).map(x => x.key),
      removed: [...was.keys()].filter(k => !is.has(k)),
    };
    if (!old) plan.added.push(change);
    else if (old.hash !== hash || old.version !== api.version) plan.changed.push(change);
    else plan.unchanged++;
    if (old?.hash !== hash) plan.write.push({ path, text });
  }
  const unread = new Set(failed.map(f => f.id));
  const kept: CatalogApi[] = [];
  for (const a of source.apis) {
    if (now.has(a.id)) continue;
    if (!o.replace || unread.has(a.id)) { kept.push(a); continue; }
    plan.removed.push({ id: a.id, service: a.service, name: a.name, before: a.version, added: [], changed: [], removed: a.operations.map(x => x.key) });
    plan.remove.push(a.path);
  }
  return { ...plan, next: { ...source, apis: [...kept, ...now.values()].sort(byName) } };
}

/** The plan of a bundle: it is the whole source, and brings what the catalogue offers. */
export function planBundle(source: CatalogSource, bundle: ApiBundle): ImportPlan {
  const plan = planImport(source, bundle.apis, { replace: true, failed: bundle.failed });
  return {
    ...plan,
    next: { ...plan.next, url: bundle.url, loadedAt: bundle.loadedAt, stand: bundle.stand, services: bundle.services, stands: bundle.stands },
  };
}

// ── The API a collection belongs to ─────────────────────────────────────────

/** `via`: `link` - the collection names it; `match` - its operations are those of the API, not linked yet. */
export interface LinkedApi { source: CatalogSource; api: CatalogApi; version: string; via: 'link' | 'match'; found: number; of: number }

type Operation = { method: string; path: string; operationId?: string };
/** `/file/:id` and `/file/{fileId}` are the same path */
const keyOf = (o: Operation) => `${o.method} ${o.path.replace(/:[^/]+|\{[^}]+\}/g, '{}')}`;

/**
 * The one API that has the most of these operations - none if there is no such one, or two as good.
 * Most of them must be there: one operation in common (`GET /health`) makes no API of another system.
 */
function matchOperations(index: CatalogIndex, ops: Operation[]): { source: CatalogSource; api: CatalogApi; found: number } | undefined {
  if (!ops.length) return undefined;
  const hits = index.sources.flatMap(source => source.apis.map(api => ({ source, api, found: foundIn(api, ops) })))
    .filter(h => h.found * 2 > ops.length).sort((a, b) => b.found - a.found);
  return hits.length && hits[0].found !== hits[1]?.found ? hits[0] : undefined;
}

/** How many of the operations the API has. */
function foundIn(api: CatalogApi, ops: Operation[]): number {
  const ids = new Set(api.operations.flatMap(o => (o.operationId ? [o.operationId] : [])));
  const keys = new Set(api.operations.map(o => { const at = o.key.indexOf(' '); return keyOf({ method: o.key.slice(0, at), path: o.key.slice(at + 1) }); }));
  // by method and path, or by the operationId where the path moved - not by a short one: ids like `get` are everywhere
  return ops.filter(o => keys.has(keyOf(o)) || (!!o.operationId && o.operationId.length > 8 && ids.has(o.operationId))).length;
}

/**
 * Where a collection has its OpenAPI from - the same answer for one that was created from the catalog
 * and for one from before it, whose OpenAPI was a file: then its operations tell the API.
 */
export function apiOf(c: ServiceCollectionSpec, index: CatalogIndex): LinkedApi | undefined {
  const ops = c.services.filter(s => s.path).map((s): Operation => ({ method: s.method, path: s.path, operationId: s.operationId }));
  const ref = c.source?.catalog;
  const source = ref && index.sources.find(s => s.id === ref.source);
  const api = source?.apis.find(a => a.id === ref?.api);
  if (ref && source && api) return { source, api, version: ref.version, via: 'link', found: foundIn(api, ops), of: ops.length };
  const hit = matchOperations(index, ops);
  return hit ? { ...hit, version: c.source?.version ?? '', via: 'match', of: ops.length } : undefined;
}

const versionOf = (doc: unknown): string | undefined => {
  const v = (doc as { info?: { version?: unknown } } | null)?.info?.version;
  return v === undefined || v === null ? undefined : String(v);
};

/**
 * The version of an OpenAPI in terms of the catalog. A document can name another one than the release
 * it lies in - with the same operations as the catalog has now it is that one.
 */
function standOf(doc: unknown, api: CatalogApi): string | undefined {
  const now = new Map(api.operations.map(o => [o.key, o.hash]));
  const ops = operationsOf(doc);
  return ops.length === now.size && ops.every(o => now.get(o.key) === o.hash) ? api.version : versionOf(doc);
}

/** The link for an OpenAPI chosen as a file: the API of the catalog it is - so a file links like a choice from the catalog. */
export function refOfFile(doc: unknown, index: CatalogIndex): CatalogRef | undefined {
  const ops = operationsOf(doc).map((o): Operation => { const at = o.key.indexOf(' '); return { method: o.key.slice(0, at), path: o.key.slice(at + 1), operationId: o.operationId }; });
  const hit = matchOperations(index, ops);
  return hit ? { source: hit.source.id, api: hit.api.id, version: standOf(doc, hit.api) ?? '' } : undefined;
}

/**
 * The collection with its link - nothing else of it changes. `kept`: the OpenAPI it keeps; its version
 * is the one the services are from (`source.version` can be of an earlier file).
 */
export function linked(c: ServiceCollectionSpec, to: LinkedApi, kept?: unknown): ServiceCollectionSpec {
  const version = (kept === undefined ? undefined : standOf(kept, to.api)) ?? to.version;
  return { ...c, source: { ...(c.source ?? {}), catalog: { source: to.source.id, api: to.api.id, version } } };
}

// ── Whom it concerns ────────────────────────────────────────────────────────

export interface AffectedCollection {
  slug: string;
  title: string;
  project: string;
  /** names of its services whose operation changed, and of those whose operation is gone */
  changed: string[];
  removed: string[];
}

const servicesAt = (c: ServiceCollectionSpec, keys: string[], ops: CatalogOperation[]): string[] => {
  const idOf = new Map(ops.map(o => [o.key, o.operationId]));
  return keys.flatMap(key => {
    const at = key.indexOf(' ');
    const op = { method: key.slice(0, at) as 'GET', path: key.slice(at + 1), operationId: idOf.get(key), name: '' };
    const s = serviceOf(c, op);
    return s?.path ? [s.name] : [];
  });
};

/** The collections created from APIs the plan changes, with the services it concerns. */
export function affected(source: CatalogSource, plan: ImportPlan, collections: ServiceCollectionSpec[]): AffectedCollection[] {
  const changes = new Map([...plan.changed, ...plan.removed].map(x => [x.id, x]));
  const ops = new Map(source.apis.map(a => [a.id, a.operations]));
  return collections.flatMap((c): AffectedCollection[] => {
    // also one that is not linked yet - its operations tell the API
    const of = apiOf(c, { version: 1, sources: [source] });
    const change = of && changes.get(of.api.id);
    if (!change) return [];
    const known = ops.get(change.id) ?? [];
    const changed = servicesAt(c, change.changed, known);
    const removed = servicesAt(c, change.removed, known);
    return changed.length || removed.length ? [{ slug: c.slug, title: c.title, project: c.project, changed, removed }] : [];
  });
}

// ── Into the folder ─────────────────────────────────────────────────────────

type Saved = { ok: true } | { ok: false; message: string };

/** Writes the index over the version it was read in - never over what somebody else saved meanwhile. */
export async function writeIndex(be: StorageBackend, index: CatalogIndex, version: string | undefined): Promise<Saved> {
  try { await be.ensureDir(API_CATALOG_DIR); } catch { /* write reports it */ }
  const w = await be.write(INDEX_PATH, `${JSON.stringify(index, null, 1)}\n`, version === undefined ? { createOnly: true } : { ifMatch: version });
  if (w.ok) return { ok: true };
  return { ok: false, message: w.reason === 'conflict' || w.reason === 'exists' ? 'Der API-Katalog wurde inzwischen anderswo geändert - Seite neu laden und nochmals importieren.' : w.message };
}

/**
 * First the files, then the index, at last what is gone. A file that cannot be written stops it: the
 * index stays as it was, and the next import writes the files again - their hash is not in the index.
 */
export async function applyImport(
  be: StorageBackend, index: CatalogIndex, version: string | undefined, plan: ImportPlan,
  onProgress?: (done: number, of: number) => void,
): Promise<Saved> {
  try { await be.ensureDir(API_CATALOG_DIR); } catch { /* write reports it */ }
  for (const [i, f] of plan.write.entries()) {
    const w = await be.write(f.path, f.text);
    if (!w.ok) return { ok: false, message: `${f.path}: ${w.message}` };
    onProgress?.(i + 1, plan.write.length);
  }
  const sources = [...index.sources.filter(s => s.id !== plan.next.id), plan.next].sort((a, b) => a.title.localeCompare(b.title));
  const saved = await writeIndex(be, { version: 1, sources }, version);
  if (!saved.ok) return saved;
  // a file that stays behind does no harm - the index does not name it
  for (const path of plan.remove) await be.delete(path).catch(() => undefined);
  return { ok: true };
}

/** The id of a new source - its title, unique in the index. */
export function sourceId(title: string, index: CatalogIndex): string {
  const base = slugify(title) || 'quelle';
  const taken = new Set(index.sources.map(s => s.id));
  const next = (i: number): string => (taken.has(`${base}-${i}`) ? next(i + 1) : `${base}-${i}`);
  return taken.has(base) ? next(2) : base;
}

// ── A collection from an API ────────────────────────────────────────────────

const lowerFirst = (s: string) => s.replace(/^(.)/, c => c.toLowerCase());
const identifier = (s: string) => lowerFirst(s.replace(/[^A-Za-z0-9]/g, '').replace(/^[0-9]+/, ''));

/**
 * Title, API and version of a collection from this API: `AccountMaster` / `SafeDepositBox` →
 * `accountMaster.safeDepositBox`, the version from its paths (`/api/AccountMaster/v1/…`).
 * Without a service (a single file) the paths suggest the API, as for a file chosen by hand.
 */
export function collectionOf(api: CatalogApi): { title: string; api?: string; apiVersion?: number } {
  const version = api.operations.map(o => /\/v(\d+)(\/|$)/.exec(o.key)?.[1]).find(Boolean);
  const levels = api.service ? [...new Set([identifier(api.service), identifier(api.name)].filter(Boolean))] : [];
  return {
    title: api.service && api.service !== api.name ? `${api.service} ${api.name}` : api.name,
    ...(levels.length ? { api: levels.join('.') } : {}),
    ...(version ? { apiVersion: Math.max(1, Number(version)) } : {}),
  };
}

export interface Found { source: CatalogSource; api: CatalogApi; operations: CatalogOperation[] }

/**
 * The APIs that fit the words - by service, name, operation or project; `operations`: those the words
 * name. `project`: the one a new collection is for - the APIs of its sources come first.
 */
export function searchApis(index: CatalogIndex, query: string, project?: string): Found[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const mine = (s: CatalogSource) => !!project && s.project === project;
  const sources = [...index.sources.filter(mine), ...index.sources.filter(s => !mine(s))];
  return sources.flatMap(source => source.apis.flatMap((api): Found[] => {
    const head = `${source.title} ${source.project ?? ''} ${api.service} ${api.name} ${api.id}`.toLowerCase();
    const rest = words.filter(w => !head.includes(w));
    if (!rest.length) return [{ source, api, operations: [] }];
    const operations = api.operations.filter(o => { const t = `${o.key} ${o.summary ?? ''}`.toLowerCase(); return rest.every(w => t.includes(w)); });
    return operations.length ? [{ source, api, operations }] : [];
  }));
}
