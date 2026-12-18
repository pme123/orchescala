// What comes into the API catalog: a bundle of a whole catalogue (written by the script that runs
// on the provider's page, see finnovaScript.ts) or single OpenAPI files.
import { parseOpenApi } from '../services/openApiFile';

export const BUNDLE_KIND = 'orch-api-bundle';

/** One API of a bundle - its OpenAPI or Swagger 2.0 as the provider publishes it. */
export interface BundleApi {
  /** stable over the versions: `account_master/safe_deposit_box` */
  id: string;
  /** `AccountMaster` - the group in the list; empty for a single file */
  service: string;
  /** `SafeDepositBox` */
  name: string;
  /** `260716` */
  version: string;
  doc: unknown;
}

export interface ApiBundle {
  kind: typeof BUNDLE_KIND;
  version: 1;
  /** where it was read: the address of the catalogue */
  url: string;
  loadedAt: string;
  /** the release asked for - empty: the latest version of each API */
  stand: string;
  /** every service the catalogue has, also those not loaded - to choose from next time */
  services: { id: string; name: string }[];
  /** the versions of the catalogue with the number of APIs that have them, the most frequent first */
  stands: { version: string; apis: number }[];
  apis: BundleApi[];
  /** what could not be read - the catalog keeps what it has of it */
  failed: { id: string; problem: string }[];
  /** APIs that had no version yet at the release asked for */
  notYet: string[];
}

type Read<T> = { ok: true; value: T } | { ok: false; message: string };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
const list = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.filter(isObj) : []);

export const isBundle = (x: unknown): boolean => isObj(x) && x.kind === BUNDLE_KIND;

/** A bundle as it was read from its file - checked, since it comes from outside. */
export function readBundle(raw: unknown): Read<ApiBundle> {
  if (!isObj(raw) || raw.kind !== BUNDLE_KIND) return { ok: false, message: 'Das ist kein Paket des API-Katalogs.' };
  if (raw.version !== 1) return { ok: false, message: `Das Paket hat die Version ${String(raw.version)} - diese Orch Spec liest Version 1.` };
  const apis = list(raw.apis).flatMap((a): BundleApi[] =>
    (str(a.id) && str(a.name) && isObj(a.doc) ? [{ id: str(a.id), service: str(a.service), name: str(a.name), version: str(a.version), doc: a.doc }] : []));
  if (!apis.length) return { ok: false, message: 'Das Paket enthält keine API.' };
  return {
    ok: true,
    value: {
      kind: BUNDLE_KIND, version: 1,
      url: str(raw.url), loadedAt: str(raw.loadedAt), stand: str(raw.stand),
      services: list(raw.services).flatMap(s => (str(s.id) ? [{ id: str(s.id), name: str(s.name) || str(s.id) }] : [])),
      stands: list(raw.stands).flatMap(s => (str(s.version) ? [{ version: str(s.version), apis: Number(s.apis) || 0 }] : [])),
      apis,
      failed: list(raw.failed).flatMap(f => (str(f.id) ? [{ id: str(f.id), problem: str(f.problem) }] : [])),
      notYet: Array.isArray(raw.notYet) ? raw.notYet.filter((x): x is string => typeof x === 'string') : [],
    },
  };
}

/** A single OpenAPI file as an API of the catalog - the file name is its identity. */
export function apiOfFile(text: string, file: string): Read<BundleApi> {
  const r = parseOpenApi(text, file);
  if (!r.ok) return r;
  const info = isObj(r.value.doc) && isObj(r.value.doc.info) ? r.value.doc.info : {};
  const base = file.replace(/\.(json|ya?ml)$/i, '');
  return { ok: true, value: { id: base, service: '', name: str(info.title).trim() || base, version: String(info.version ?? ''), doc: r.value.doc } };
}
