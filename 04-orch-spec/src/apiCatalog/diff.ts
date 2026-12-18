// What changed in an operation, field by field - and what that means for the version of the service
// project (semantic versioning, seen from the processes that call the service):
//   major  who uses the service may have to change: an operation, field or value is gone, another
//          type, something new is required, a limit of the request is tighter
//   minor  there is more, what was there still works: a new optional field, parameter or value
//   patch  nothing a caller sees: another path, a wider limit
// Texts do not count (see fingerprint.ts) - a collection that only gets new texts is a patch.
import { readApi, type ApiOperation } from '../services/openApiRest';
import { asOpenApi3 } from '../services/swagger2';
import { operationsOf } from './fingerprint';

export type Level = 'none' | 'patch' | 'minor' | 'major';
const RANK: Record<Level, number> = { none: 0, patch: 1, minor: 2, major: 3 };
export const highest = (levels: Level[]): Level => levels.reduce<Level>((a, b) => (RANK[b] > RANK[a] ? b : a), 'none');

export interface Change {
  where: 'operation' | 'request' | 'response';
  kind: 'added' | 'removed' | 'changed';
  /** `naturalPerson[].birthDate` - empty: the operation or the body as a whole */
  path: string;
  text: string;
  level: Level;
  /** a limit, a default …: the types of a collection do not know it - so it cannot tell whether it has it already */
  unseen?: true;
}

type Json = Record<string, unknown>;
const isObj = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const show = (v: unknown): string => (v === undefined ? '–' : typeof v === 'string' ? v : JSON.stringify(v));

function resolve(x: unknown, doc: unknown, depth = 0): Json {
  if (!isObj(x)) return {};
  if (typeof x.$ref !== 'string' || depth > 8) return x;
  const at = x.$ref.replace(/^#\//, '').split('/').reduce<unknown>((o, k) => (isObj(o) ? o[k.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined), doc);
  return resolve(at, doc, depth + 1);
}

/** The fields as the import of the services reads them: `allOf` merged, of `oneOf`/`anyOf` all, optional. */
function fieldsOf(raw: unknown, doc: unknown, optional = false, depth = 0): Map<string, { schema: unknown; required: boolean }> {
  const s = resolve(raw, doc);
  const required = new Set(arr(s.required));
  const own = Object.entries(isObj(s.properties) ? s.properties : {}).map(([k, v]) => [k, { schema: v, required: !optional && required.has(k) }] as const);
  const more = depth > 6 ? [] : [
    ...arr(s.allOf).flatMap(x => [...fieldsOf(x, doc, optional, depth + 1)]),
    ...[...arr(s.oneOf), ...arr(s.anyOf)].flatMap(x => [...fieldsOf(x, doc, true, depth + 1)]),
  ];
  // the first one counts, as in the import
  return new Map([...own, ...more].reverse());
}

const typeOf = (s: Json): string => {
  const t = Array.isArray(s.type) ? s.type.find(x => x !== 'null') : s.type;
  return typeof t === 'string' ? t : '';
};

/** The shape of a schema - two of another shape are another type in the code. */
function shapeOf(raw: unknown, doc: unknown): { kind: 'object' | 'array' | 'map' | 'enum' | 'scalar'; label: string; schema: Json } {
  const schema = resolve(raw, doc);
  const t = typeOf(schema);
  if (t === 'array') return { kind: 'array', label: 'Liste', schema };
  if (arr(schema.enum).length) return { kind: 'enum', label: 'Auswahl', schema };
  if (schema.properties || schema.allOf || schema.oneOf || schema.anyOf) return { kind: 'object', label: 'Objekt', schema };
  if (t === 'object') return schema.additionalProperties ? { kind: 'map', label: 'Map', schema } : { kind: 'object', label: 'Objekt', schema };
  const label = t === 'integer' ? (schema.format === 'int32' ? 'Int' : 'Long')
    : t === 'number' ? (schema.format === 'decimal' ? 'BigDecimal' : 'Double')
      : t === 'boolean' ? 'Boolean'
        : t === 'string' && schema.format === 'date' ? 'LocalDate'
          : t === 'string' && schema.format === 'date-time' ? 'LocalDateTime' : 'String';
  return { kind: 'scalar', label, schema };
}

const UPPER = ['maxLength', 'maximum', 'maxItems', 'maxProperties'];
const LOWER = ['minLength', 'minimum', 'minItems', 'minProperties'];
const RULES = ['pattern', 'multipleOf', 'uniqueItems', 'exclusiveMinimum', 'exclusiveMaximum'];
const NOTES = ['format', 'default', 'readOnly', 'writeOnly'];

interface Docs { before: unknown; after: unknown }

/** Two schemas at the same place. `seen`: pairs of named schemas already compared - types can contain themselves. */
function compare(a: unknown, b: unknown, where: 'request' | 'response', path: string, docs: Docs, seen: Set<string>): Change[] {
  const pair = isObj(a) && isObj(b) && typeof a.$ref === 'string' && typeof b.$ref === 'string' ? `${where} ${a.$ref} ${b.$ref}` : '';
  if (pair && seen.has(pair)) return [];
  if (pair) seen.add(pair);
  const [x, y] = [shapeOf(a, docs.before), shapeOf(b, docs.after)];
  const changed = (text: string, level: Level): Change => ({ where, kind: 'changed', path, text, level });
  if (x.kind !== y.kind || (x.kind === 'scalar' && x.label !== y.label)) return [changed(`Typ ${x.label} → ${y.label}`, 'major')];

  const request = where === 'request';
  const rules = [...UPPER, ...LOWER, ...RULES, ...NOTES].flatMap((k): Change[] => {
    const [was, is] = [x.schema[k], y.schema[k]];
    if (show(was) === show(is)) return [];
    const tighter = is !== undefined && is !== false && (UPPER.includes(k) ? was === undefined || Number(is) < Number(was)
      : LOWER.includes(k) ? was === undefined || Number(is) > Number(was) : RULES.includes(k));
    return [{ ...changed(`${k} ${show(was)} → ${show(is)}`, request && tighter ? 'major' : 'patch'), unseen: true }];
  });
  const [wasNull, isNull] = [x.schema.nullable === true, y.schema.nullable === true];
  if (wasNull !== isNull) rules.push({ ...changed(isNull ? 'darf neu leer sein (null)' : 'darf nicht mehr leer sein (null)', request !== isNull ? 'major' : 'patch'), unseen: true });

  if (x.kind === 'array') return [...rules, ...compare(x.schema.items, y.schema.items, where, `${path}[]`, docs, seen)];
  if (x.kind === 'map') return [...rules, ...compare(x.schema.additionalProperties, y.schema.additionalProperties, where, `${path}{}`, docs, seen)];
  if (x.kind === 'enum') {
    const [was, is] = [arr(x.schema.enum).map(String), arr(y.schema.enum).map(String)];
    const values = (kind: 'added' | 'removed', list: string[]): Change[] => (!list.length ? []
      : [{ where, kind, path, text: list.length === 1 ? `Wert ${list[0]}` : `${list.length} Werte: ${list.join(', ')}`, level: kind === 'added' ? 'minor' : 'major' }]);
    return [...rules, ...values('added', is.filter(v => !was.includes(v))), ...values('removed', was.filter(v => !is.includes(v)))];
  }
  if (x.kind !== 'object') return rules;
  const [was, is] = [fieldsOf(a, docs.before), fieldsOf(b, docs.after)];
  const at = (name: string) => (path ? `${path}.${name}` : name);
  return [
    ...rules,
    ...[...was].filter(([k]) => !is.has(k)).map(([k]): Change => ({ where, kind: 'removed', path: at(k), text: 'Feld', level: 'major' })).reverse(),
    ...[...is].reverse().flatMap(([k, f]): Change[] => {
      const old = was.get(k);
      const label = shapeOf(f.schema, docs.after).label;
      if (!old) return [{ where, kind: 'added', path: at(k), text: f.required && request ? `Pflichtfeld (${label})` : `Feld (${label})`, level: f.required && request ? 'major' : 'minor' }];
      const need: Change[] = old.required === f.required ? []
        : [{ where, kind: 'changed', path: at(k), text: f.required ? 'ist neu Pflicht' : 'ist neu optional', level: f.required === request ? 'major' : 'minor' }];
      return [...need, ...compare(old.schema, f.schema, where, at(k), docs, seen)];
    }),
  ];
}

function changesOf(a: ApiOperation, b: ApiOperation, docs: Docs): Change[] {
  const seen = new Set<string>();
  const id = (p: ApiOperation['params'][number]) => `${p.in} ${p.name}`;
  const was = new Map(a.params.map(p => [id(p), p]));
  const is = new Set(b.params.map(id));
  const body = (text: string, kind: Change['kind'], level: Level, where: Change['where'] = 'request'): Change => ({ where, kind, path: '', text, level });
  const statusChanged = a.response && b.response && a.response.status !== b.response.status;
  const [hadHeaders, hasHeaders] = [a.response?.headers ?? [], b.response?.headers ?? []];
  return [
    ...(a.method !== b.method ? [body(`Methode ${a.method} → ${b.method}`, 'changed', 'patch', 'operation')] : []),
    ...(a.path !== b.path ? [body(`Pfad → ${b.path}`, 'changed', 'patch', 'operation')] : []),
    ...a.params.filter(p => !is.has(id(p))).map((p): Change => ({ where: 'request', kind: 'removed', path: p.name, text: `Parameter (${p.in})`, level: 'major' })),
    ...b.params.flatMap((p): Change[] => {
      const old = was.get(id(p));
      const need = !!p.required || p.in === 'path';
      if (!old) return [{ where: 'request', kind: 'added', path: p.name, text: `${need ? 'Pflicht-Parameter' : 'Parameter'} (${p.in})`, level: need ? 'major' : 'minor' }];
      const had = !!old.required || old.in === 'path';
      return [
        ...(had === need ? [] : [{ where: 'request', kind: 'changed', path: p.name, text: need ? 'ist neu Pflicht' : 'ist neu optional', level: need ? 'major' : 'minor' } as Change]),
        ...compare(old.schema, p.schema, 'request', p.name, docs, seen),
      ];
    }),
    ...(a.body && b.body
      ? [...(!a.bodyRequired && b.bodyRequired ? [body('Body ist neu Pflicht', 'changed', 'major')] : []), ...compare(a.body, b.body, 'request', '', docs, seen)]
      : a.body ? [body('Body', 'removed', 'major')] : b.body ? [body(b.bodyRequired ? 'Pflicht-Body' : 'Body', 'added', b.bodyRequired ? 'major' : 'minor')] : []),
    ...(statusChanged ? [body(`Status ${a.response!.status} → ${b.response!.status}`, 'changed', 'patch', 'response')] : []),
    ...(a.response?.schema && b.response?.schema ? compare(a.response.schema, b.response.schema, 'response', '', docs, seen)
      : a.response?.schema ? [body('Body', 'removed', 'major', 'response')] : b.response?.schema ? [body('Body', 'added', 'minor', 'response')] : []),
    ...hadHeaders.filter(h => !hasHeaders.includes(h)).map(h => body(`Header «${h}»`, 'removed', 'major', 'response')),
    ...hasHeaders.filter(h => !hadHeaders.includes(h)).map(h => body(`Header «${h}»`, 'added', 'minor', 'response')),
  ];
}

export interface OperationDiff {
  before: ApiOperation;
  /** none: the operation is gone */
  after?: ApiOperation;
  changes: Change[];
  level: Level;
  /** gone, but there is the next number of it (`ReadNaturalPerson2` → `ReadNaturalPerson3`) */
  successor?: ApiOperation;
}

const samePath = (p: string) => p.replace(/\{[^}]+\}/g, '{}');
const lastSegment = (o: ApiOperation) => o.path.split('/').filter(s => s && !s.startsWith('{')).pop() ?? '';

function successorOf(gone: ApiOperation, ops: ApiOperation[]): ApiOperation | undefined {
  const [, stem, n] = /^(.*?)(\d+)$/.exec(lastSegment(gone)) ?? [];
  if (!stem) return undefined;
  const numberOf = (o: ApiOperation) => { const m = /^(.*?)(\d+)$/.exec(lastSegment(o)); return m?.[1] === stem ? Number(m[2]) : 0; };
  return ops.filter(o => numberOf(o) > Number(n)).sort((a, b) => numberOf(b) - numberOf(a))[0];
}

/** All operations of two versions of an OpenAPI: those that changed or are gone, and the new ones. */
export function diffOperations(before: unknown, after: unknown): { operations: OperationDiff[]; added: ApiOperation[] } {
  const docs: Docs = { before: asOpenApi3(before), after: asOpenApi3(after) };
  const [was, is] = [readApi(before).operations, readApi(after).operations];
  const [hashes, hashesNow] = [before, after].map(d => new Map(operationsOf(d).map(o => [o.key, o.hash])));
  const byId = (o: ApiOperation) => is.find(x => !!o.operationId && x.operationId === o.operationId);
  const pairs = was.map(o => ({ o, n: is.find(x => x.key === o.key) ?? byId(o) ?? is.find(x => x.method === o.method && samePath(x.path) === samePath(o.path)) }));
  const taken = new Set(pairs.flatMap(p => (p.n ? [p.n.key] : [])));
  return {
    operations: pairs.flatMap(({ o, n }): OperationDiff[] => {
      if (!n) {
        const successor = successorOf(o, is);
        return [{ before: o, changes: [{ where: 'operation', kind: 'removed', path: '', text: 'Operation', level: 'major' }], level: 'major', ...(successor ? { successor } : {}) }];
      }
      if (o.key === n.key && hashes.get(o.key) === hashesNow.get(n.key)) return [];
      const found = changesOf(o, n, docs);
      // the fingerprint sees more than the fields: error responses, media types, names of schemas
      const changes: Change[] = found.length ? found : [{ where: 'operation', kind: 'changed', path: '', text: 'Nur Angaben ohne Einfluss auf Felder und Typen (z. B. Fehlerantworten, Namen von Schemas)', level: 'patch', unseen: true }];
      return [{ before: o, after: n, changes, level: highest(changes.map(x => x.level)) }];
    }),
    added: is.filter(o => !taken.has(o.key)),
  };
}
