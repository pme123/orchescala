// Did an operation change? Its fingerprint covers what a service depends on - method, path,
// parameters, bodies and every schema they reach. Texts (descriptions, titles, examples) do not
// count: a better description changes no service.
import { readApi } from '../services/openApiRest';
import { asOpenApi3 } from '../services/swagger2';

/** One operation in the index of the catalog. */
export interface CatalogOperation {
  /** `POST /api/AccountMaster/v1/SafeDepositBox/GetSafeDepositBox1` */
  key: string;
  operationId?: string;
  summary?: string;
  hash: string;
}

/** 53 bit hash (cyrb53) - to see a change, not for security. */
export function hashOf(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

type Json = Record<string, unknown>;
const isObj = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);
const TEXTS = new Set(['description', 'summary', 'title', 'example', 'examples', 'externalDocs', 'tags']);
/** Below these keys the names are the API's own - a field called `title` is no text. */
const NAMED = new Set(['properties', 'schemas', 'responses', 'headers', 'content', 'patternProperties']);

/** Without its texts and with sorted keys; the targets of its `$ref`s go to `refs`. */
function contract(x: unknown, refs: Set<string>, named = false): unknown {
  if (Array.isArray(x)) return x.map(v => contract(v, refs));
  if (!isObj(x)) return x;
  if (!named && typeof x.$ref === 'string') { refs.add(x.$ref); return { $ref: x.$ref }; }
  return Object.fromEntries(Object.keys(x).filter(k => named || !TEXTS.has(k)).sort()
    .map(k => [k, contract(x[k], refs, !named && NAMED.has(k))]));
}

const target = (doc: unknown, ref: string): unknown =>
  ref.replace(/^#\//, '').split('/').reduce<unknown>((at, k) => (isObj(at) ? at[k.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined), doc);

/** The operations of an OpenAPI 3 or Swagger 2.0, each with its fingerprint. */
export function operationsOf(raw: unknown): CatalogOperation[] {
  const doc = asOpenApi3(raw);
  const paths = isObj(doc) && isObj(doc.paths) ? doc.paths : {};
  const schemas = new Map<string, { value: unknown; refs: Set<string> }>();
  const schemaAt = (ref: string) => {
    const known = schemas.get(ref);
    if (known) return known;
    const refs = new Set<string>();
    const one = { value: contract(target(doc, ref), refs), refs };
    schemas.set(ref, one);
    return one;
  };
  return readApi(raw).operations.map((op): CatalogOperation => {
    const item = isObj(paths[op.path]) ? (paths[op.path] as Json) : {};
    const refs = new Set<string>();
    const own = contract([item.parameters ?? [], item[op.method.toLowerCase()]], refs);
    // a Set takes what is added while it is walked - so the references of the references come too
    for (const r of refs) for (const next of schemaAt(r).refs) refs.add(next);
    const reached = [...refs].sort().map(r => [r, schemaAt(r).value]);
    const summary = (op.summary || op.description || '').replace(/\s+/g, ' ').slice(0, 160);
    return {
      key: op.key,
      ...(op.operationId ? { operationId: op.operationId } : {}),
      ...(summary ? { summary } : {}),
      hash: hashOf(JSON.stringify([op.key, own, reached])),
    };
  });
}
