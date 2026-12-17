// A collection to a newer version of its OpenAPI. The import creates services, it does not touch
// them again - and a collection is worked on: renamed types, types of the project's domain, an `In`
// of its own, mappings. So the update takes only what changed between the two OpenAPIs: both are
// imported as if they were new, and the differences go into the collection (a three-way merge).
// What somebody changed stays; where that meets a change of the API, it is named (`review`).
import { addOperations, isIncomplete, readApi, type ApiOperation } from '../services/openApiRest';
import type { BodyRef, CollectionService, RequestParam, ServiceCollectionSpec } from '../services/types';
import type { DomainType, Field, Mapping, TypeDef } from '../types';
import { uid } from '../util';
import { diffOperations, highest, type Level, type OperationDiff } from './diff';

export interface ServiceUpdate {
  id: string;
  name: string;
  diff: OperationDiff;
  /** for the version - without what the service already has */
  level: Level;
  /** the fields and types are there already (the service is ahead of the OpenAPI the collection keeps) */
  there: boolean;
  /** what the update leaves to the user */
  review: string[];
}

export interface CollectionUpdate {
  /** for the version of the service project - `none`: nothing of the collection changes */
  level: Level;
  /**
   * The services are of the new version already, only the OpenAPI the collection keeps is the old
   * one - the Abgleich with the project brings newer services, but no OpenAPI.
   */
  ahead: boolean;
  services: ServiceUpdate[];
  /** changed or gone operations the collection does not use */
  others: OperationDiff[];
  /** operations there were not before */
  added: ApiOperation[];
  /** the collection afterwards - without `source`, that comes with saving */
  next: ServiceCollectionSpec;
}

/** without `undefined`, the keys sorted - their order is no change */
const canon = (x: unknown): unknown => (Array.isArray(x) ? x.map(canon)
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canon(v)])) : x ?? null);
export const LEVEL_LABEL: Record<Level, string> = { none: 'kein Release', patch: 'Patch', minor: 'Minor', major: 'Major' };

/** The changes as a list in Markdown - for the changelog of the project. */
export function changelogOf(title: string, before: string, after: string, u: CollectionUpdate): string {
  const sign = { added: 'neu', removed: 'entfallen', changed: 'geändert' };
  const where = { operation: '', request: 'Anfrage ', response: 'Antwort ' };
  return [
    `${title}: ${before} → ${after} (${LEVEL_LABEL[u.level]})`, '',
    ...u.services.filter(s => !s.there).flatMap(s => [
      `- ${s.name} (${LEVEL_LABEL[s.level]})`,
      ...s.diff.changes.map(x => `  - ${sign[x.kind]}: ${where[x.where]}${x.path ? `\`${x.path}\` ` : ''}${x.text}`),
      ...s.review.map(r => `  - zu prüfen: ${r}`),
    ]), '',
  ].join('\n');
}

const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
/** without the texts - they are no part of the contract */
const contract = (x: unknown): unknown => (Array.isArray(x) ? x.map(contract)
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k]) => !['description', 'example', 'responseHeaderExamples'].includes(k)).map(([k, v]) => [k, contract(v)])) : x);
const byId = (types: TypeDef[]) => new Map(types.map(t => [t.id, t]));
const find = (c: ServiceCollectionSpec, id: string | undefined) => c.types.find(t => t.id === id);

type Typed = Pick<Field, 'type' | 'collection' | 'map'>;

/** The types of the two imports and those of the collection that stand for them. */
class Types {
  private before: Map<string, TypeDef>;
  private after: Map<string, TypeDef>;
  private mine: Map<string, TypeDef>;
  /** type of the old import → type of the collection */
  private oldToMine = new Map<string, string>();
  /** per type of the collection the types of the two imports at its places */
  private candidates = new Map<string, { before: string; after: string }[]>();
  /** type of the new import → type of the collection */
  private newToMine = new Map<string, string>();
  readonly created: TypeDef[] = [];
  private names: Set<string>;

  constructor(before: TypeDef[], after: TypeDef[], mine: TypeDef[]) {
    this.before = byId(before); this.after = byId(after); this.mine = byId(mine);
    this.names = new Set(mine.map(t => t.name));
  }

  /** Walks the three side by side, from a body or a parameter: which type stands for which. */
  pair(b: Typed | undefined, a: Typed | undefined, m: Typed | undefined): void {
    if (!b || !m || !this.before.has(b.type)) return;
    if (!this.oldToMine.has(b.type)) this.oldToMine.set(b.type, m.type);
    if (!a || !this.after.has(a.type)) return;
    const there = this.candidates.get(m.type) ?? [];
    if (there.some(x => x.before === b.type && x.after === a.type)) return;
    this.candidates.set(m.type, [...there, { before: b.type, after: a.type }]);
    const [x, y, z] = [this.before.get(b.type), this.after.get(a.type), this.mine.get(m.type)];
    for (const f of x?.fields ?? []) this.pair(f, y?.fields?.find(n => n.name === f.name), z?.fields?.find(n => n.name === f.name));
  }

  /** One type can become two (one operation goes on with the old one): the one that keeps its name stays. */
  settle(): { mine: string; before: TypeDef; after: TypeDef }[] {
    const all = [...this.candidates].map(([mine, list]) => {
      const { before, after } = list.find(x => this.before.get(x.before)!.name === this.after.get(x.after)!.name) ?? list[0];
      return { mine, before: this.before.get(before)!, after: this.after.get(after)! };
    });
    for (const t of all) if (!this.newToMine.has(t.after.id)) this.newToMine.set(t.after.id, t.mine);
    return all;
  }

  /** The type of the collection for one of the new import - created if it is new. */
  now(type: string): string {
    const t = this.after.get(type);
    if (!t) return type;
    const known = this.newToMine.get(type);
    if (known) return known;
    const sameName = [...this.mine.values()].find(m => !m.interactionId && m.name === t.name && same(shallow(m), shallow(t)));
    const id = sameName?.id ?? uid(t.kind === 'enum' ? 'e' : 't');
    this.newToMine.set(type, id);
    if (!sameName) {
      const copy: TypeDef = { ...t, id, name: this.freeName(t.name) };
      this.created.push(copy);
      copy.fields = t.fields?.map(f => this.field(f));
      if (!copy.fields) delete copy.fields;
    }
    return id;
  }

  field(f: Field): Field { return { ...f, id: uid('f'), type: this.now(f.type) }; }

  /** Is the type still the one the old import gave? */
  untouched(b: Typed, m: Typed): boolean {
    return m.type === (this.oldToMine.get(b.type) ?? b.type) && !!b.collection === !!m.collection && !!b.map === !!m.map;
  }

  /** Did the API give it another type - not only another name of the same class? */
  moved(b: Typed, a: Typed): boolean {
    return !!b.collection !== !!a.collection || !!b.map !== !!a.map || (b.type !== a.type && !(this.before.has(b.type) && this.after.has(a.type)));
  }

  private freeName(base: string): string {
    const free = (i: number): string => (this.names.has(`${base}${i}`) ? free(i + 1) : `${base}${i}`);
    const name = this.names.has(base) ? free(2) : base;
    this.names.add(name);
    return name;
  }
}

const shallow = (t: TypeDef) => [t.kind, (t.fields ?? []).map(f => f.name), (t.values ?? []).map(v => v.name)];
const hasAll = (d: DomainType | undefined, t: TypeDef): boolean => {
  const namesOf = (l: readonly unknown[]) => l.map(x => (typeof x === 'string' ? x : (x as { name: string }).name));
  const names = namesOf([...(d?.fields ?? []), ...(d?.values ?? [])]);
  const want = namesOf([...(t.fields ?? []), ...(t.values ?? [])]);
  return !!d && want.length > 0 && want.every(n => names.includes(n));
};
const typeChanged = (b: Typed, a: Typed, types: Types, m: Typed) =>
  types.now(a.type) !== m.type || !!a.collection !== !!b.collection || !!a.map !== !!b.map;

/** `key`s of the new one where the mine still is the old one. */
function follow<T extends object>(mine: T, before: T, after: T, keys: (keyof T)[]): T {
  const next = { ...mine };
  for (const k of keys) if (same(mine[k], before[k]) && !same(before[k], after[k])) { if (after[k] === undefined) delete next[k]; else next[k] = after[k]; }
  return next;
}

/** A field or parameter with what changed of it; `own`: its type is not the one of the API any more. */
function mergeTyped<T extends Field | RequestParam>(mine: T, before: T, after: T, types: Types, keys: (keyof T)[]): { next: T; own: boolean } {
  const next = follow(mine, before, after, keys);
  if (!typeChanged(before, after, types, mine)) return { next, own: false };
  if (!types.untouched(before, mine)) return { next, own: types.moved(before, after) };
  const { collection: _c, map: _m, ...rest } = next as Typed & T;
  return { next: { ...rest, type: types.now(after.type), ...(after.collection ? { collection: true } : {}), ...((after as Typed).map ? { map: true } : {}) } as unknown as T, own: false };
}

const FIELD_KEYS: (keyof Field)[] = ['optional', 'description', 'example'];

/** The new ones go in after the one they follow in the API. */
function insert<T extends { name: string }>(list: T[], added: { item: T; after?: string }[]): T[] {
  return added.reduce((l, { item, after }) => {
    const at = after === undefined ? -1 : l.findIndex(x => x.name === after);
    return after !== undefined && at < 0 ? [...l, item] : [...l.slice(0, at + 1), item, ...l.slice(at + 1)];
  }, list);
}

function mergeType(mine: TypeDef, before: TypeDef, after: TypeDef, types: Types, onOwn: (field: string) => void): TypeDef {
  const base = follow(mine, before, after, ['description']);
  if (before.kind !== after.kind) {
    const { fields: _f, values: _v, ...rest } = base;
    return { ...rest, kind: after.kind, ...(after.fields ? { fields: after.fields.map(f => types.field(f)) } : {}), ...(after.values ? { values: after.values } : {}) };
  }
  if (after.kind === 'enum') {
    const [was, is, have] = [before.values ?? [], after.values ?? [], mine.values ?? []].map(l => new Set(l.map(v => v.name)));
    return { ...base, values: [...(mine.values ?? []).filter(v => !was.has(v.name) || is.has(v.name)), ...(after.values ?? []).filter(v => !was.has(v.name) && !have.has(v.name))] };
  }
  const [was, is] = [before, after].map(t => new Map((t.fields ?? []).map(f => [f.name, f])));
  const kept = (mine.fields ?? []).flatMap((f): Field[] => {
    const [b, a] = [was.get(f.name), is.get(f.name)];
    if (b && !a) return [];
    if (!b || !a) return [f];
    const r = mergeTyped(f, b, a, types, FIELD_KEYS);
    if (r.own) onOwn(f.name);
    return [r.next];
  });
  const added = (after.fields ?? []).flatMap((f, i, all) =>
    (was.has(f.name) || kept.some(k => k.name === f.name) ? [] : [{ item: types.field(f), after: all[i - 1]?.name }]));
  return { ...base, fields: insert(kept, added) };
}

const expressionsOf = (s: CollectionService): { name: string; expression: string }[] => [
  ...s.params.map(p => ({ name: p.name, expression: p.expression })),
  ...(s.bodyMappings ?? []), ...(s.outMappings ?? []),
  ...(s.outCases ?? []).flatMap(o => [{ name: o.name, expression: o.condition ?? '' }, ...(o.mappings ?? [])]),
].map(m => ({ name: m.name, expression: m.expression ?? '' }));
const uses = (expression: string, name: string) => new RegExp(`(^|[^\\w$])${name.replace(/[^\w]/g, '\\$&')}($|[^\\w$])`).test(expression.replace(/"[^"]*"/g, '""'));

/**
 * The `In` (or `Out`) of a service follows its import: a field that came one to one from the API
 * changes with it. New fields only come in where the list still is the whole one of the API - who
 * has chosen some does not want the others.
 */
function mergeMembers(
  mine: TypeDef | undefined, before: TypeDef | undefined, after: TypeDef | undefined,
  maps: { mine: Mapping[]; before: Mapping[]; after: Mapping[] }, types: Types, label: 'In' | 'Out', others: (name: string) => boolean,
): { type?: TypeDef; maps: Mapping[]; review: string[] } {
  const review: string[] = [];
  const [was, is] = [before?.fields ?? [], after?.fields ?? []];
  const added = is.filter(f => !was.some(b => b.name === f.name));
  const removed = was.filter(f => !is.some(a => a.name === f.name));
  if (!mine || mine.kind !== 'case') {
    if (added.length) review.push(`Neu in der API, im ${label} nicht ergänzt: ${added.map(f => f.name).join(', ')}`);
    return { ...(mine ? { type: mine } : {}), maps: maps.mine, review };
  }
  const oneToOne = (name: string) => {
    const [m, b] = [maps.mine.find(x => x.name === name), maps.before.find(x => x.name === name)];
    return same(m?.expression, b?.expression);
  };
  const gone = removed.filter(f => oneToOne(f.name) && !others(f.name)).map(f => f.name);
  const fields = (mine.fields ?? []).filter(f => !gone.includes(f.name)).map(f => {
    const [b, a] = [was.find(x => x.name === f.name), is.find(x => x.name === f.name)];
    if (!b || !a || !oneToOne(f.name)) return f;
    const r = mergeTyped(f, b, a, types, FIELD_KEYS);
    if (r.own) review.push(`«${f.name}» hat im ${label} einen eigenen Typ — der Typ der API hat geändert`);
    return r.next;
  });
  const whole = was.every(f => (mine.fields ?? []).some(x => x.name === f.name));
  const take = whole ? added.filter(f => !fields.some(x => x.name === f.name)) : [];
  if (!whole && added.length) {
    const needed = added.filter(f => !f.optional).map(f => f.name);
    const rest = added.filter(f => f.optional).map(f => f.name);
    if (needed.length) review.push(`Neu Pflicht in der API, im ${label} nicht ergänzt: ${needed.join(', ')}`);
    if (rest.length) review.push(`Neu in der API, im ${label} nicht ergänzt: ${rest.join(', ')}`);
  }
  return {
    type: { ...mine, fields: insert(fields, take.map(f => ({ item: types.field(f), after: is[is.indexOf(f) - 1]?.name }))) },
    maps: insert(maps.mine.filter(m => !gone.includes(m.name)), maps.after.flatMap((m, i, all) =>
      (take.some(f => f.name === m.name) && !maps.mine.some(x => x.name === m.name) ? [{ item: m, after: all[i - 1]?.name }] : []))),
    review,
  };
}

const bodyRef = (mine: BodyRef | undefined, before: BodyRef | undefined, after: BodyRef | undefined, types: Types): BodyRef | undefined => {
  if (!after) return before ? undefined : mine;
  if (!mine || !before) return mine ?? { ...after, type: types.now(after.type) };
  const r = typeChanged(before, after, types, mine) && types.untouched(before, mine)
    ? { ...mine, type: types.now(after.type), collection: after.collection } : { ...mine };
  if (!same(before.optional, after.optional) && same(mine.optional, before.optional)) r.optional = after.optional;
  if (!r.collection) delete r.collection;
  if (!r.optional) delete r.optional;
  return r;
};

/** The types reached from the services. */
function reached(c: ServiceCollectionSpec): Set<string> {
  const out = new Set<string>(c.services.flatMap(s => [s.serviceIn?.type, s.serviceOut?.type, s.inTypeId, s.outTypeId, ...s.params.map(p => p.type)]).filter((x): x is string => !!x));
  // a Set takes what is added while it is walked
  for (const id of out) for (const t of c.types) if (t.id === id) for (const ref of refsOf(t, c.types)) out.add(ref);
  return out;
}
/** also the fields of the cases of an enum - whatever names a type of the collection */
const refsOf = (t: TypeDef, types: TypeDef[]): string[] => {
  const text = JSON.stringify(t);
  return types.filter(x => x.id !== t.id && text.includes(`"${x.id}"`)).map(x => x.id);
};

/** `domain`: the classes of the project's domain - one that has the new fields or values needs no care. */
export function updateCollection(c: ServiceCollectionSpec, before: unknown, after: unknown, domain: DomainType[] = []): CollectionUpdate {
  const { operations, added } = diffOperations(before, after);
  const serviceFor = (op: ApiOperation) => c.services.find(s => !isIncomplete(s)
    && ((!!op.operationId && s.operationId === op.operationId) || (s.method === op.method && s.path === op.path)));
  const [was, is] = [readApi(before), readApi(after)];
  // every service the new OpenAPI has - also an unchanged one: it can share a type with a changed one
  const diffOf = new Map(operations.map(d => [d.before.key, d]));
  const rows = was.operations.flatMap(op => {
    const s = serviceFor(op);
    const d = diffOf.get(op.key);
    const to = d ? d.after : is.operations.find(o => o.key === op.key);
    return s ? [{ s, op, d, to }] : [];
  });
  const empty = { ...c, types: [], services: [] };
  const old = addOperations(empty, was, rows.map(r => r.op.key)).spec;
  const now = addOperations(empty, is, rows.flatMap(r => (r.to ? [r.to.key] : []))).spec;
  const at = (x: ServiceCollectionSpec, op: ApiOperation | undefined) => x.services.find(s => s.method === op?.method && s.path === op?.path);

  const types = new Types(old.types, now.types, c.types);
  const params = (s: CollectionService | undefined, p: RequestParam) => s?.params.find(x => x.in === p.in && x.name === p.name);
  for (const { s, op, to } of rows) {
    const [b, a] = [at(old, op), at(now, to)];
    types.pair(b?.serviceIn, a?.serviceIn, s.serviceIn);
    types.pair(b?.serviceOut, a?.serviceOut, s.serviceOut);
    for (const p of b?.params ?? []) types.pair(p, params(a, p), params(s, p));
  }
  const settled = types.settle();
  const merged = new Map<string, TypeDef>();
  /** what the update does not change in the types - said at the services that use them */
  const notes: { before: string; text: string }[] = [];
  for (const t of settled) {
    const mine = find(c, t.mine);
    const note = (text: string) => notes.push({ before: t.before.id, text });
    if (mine) merged.set(mine.id, mergeType(mine, t.before, t.after, types, f => note(`«${mine.name}.${f}» hat einen eigenen Typ — der Typ der API hat geändert`)));
    else if (!hasAll(domain.find(d => `dom:${d.id}` === t.mine || d.id === t.mine), t.after) && !same(shallow(t.before), shallow(t.after))) note(`${t.mine.split('.').pop() ?? t.mine} ist eine Klasse eurer Domain und bleibt — dort nachführen`);
  }

  const services: ServiceUpdate[] = [];
  const updated = new Map<string, CollectionService>();
  for (const { s, op, d, to } of rows) {
    if (d && !to) {
      services.push({ id: s.id, name: s.name, diff: d, level: d.level, there: false, review: [
        d.successor ? `Die Operation gibt es nicht mehr. Nachfolger: ${d.successor.name} — importieren und die Aufrufe umstellen.` : 'Die Operation gibt es nicht mehr — der Service bleibt, bis du ihn entfernst.'] });
      continue;
    }
    const [b, a] = [at(old, op), at(now, to)];
    if (!b || !a) continue;
    const changed = new Set((d?.changes ?? []).filter(x => x.kind !== 'added' || x.level === 'major').map(x => x.path.replace(/\[\]|\{\}/g, '').split('.').pop() ?? '').filter(Boolean));

    // parameters: as the fields of the In, with their own expression
    const [oldIn, newIn, myIn] = [find(old, b.inTypeId), find(now, a.inTypeId), find(c, s.inTypeId)];
    const goneParams = b.params.filter(p => !params(a, p));
    const keptParams = s.params.filter(p => !goneParams.some(g => g.in === p.in && g.name === p.name)).map(p => {
      const [x, y] = [params(b, p), params(a, p)];
      return x && y ? mergeTyped(p, x, y, types, ['required', 'description']).next : p;
    });
    const newParams = a.params.filter(p => !params(b, p) && !params(s, p)).map(p => ({ ...p, type: types.now(p.type) }));

    const elsewhere = (name: string) => expressionsOf({ ...s, params: keptParams }).some(m => m.name !== name && uses(m.expression, name));
    const mIn = mergeMembers(myIn, oldIn, newIn, { mine: s.bodyMappings ?? [], before: b.bodyMappings ?? [], after: a.bodyMappings ?? [] }, types, 'In', elsewhere);
    // the body in the Out has the name of its type - another name there is still the same body
    const bodyName = (x: CollectionService) => x.outMappings?.find(m => m.expression === '= body')?.name;
    const [oldBody, newBody] = [bodyName(b), bodyName(a)];
    const rename = <T extends { name: string }>(l: T[] | undefined) => (l ?? []).map(x => (oldBody && x.name === newBody ? { ...x, name: oldBody } : x));
    const newOut = find(now, a.outTypeId);
    const mOut = mergeMembers(find(c, s.outTypeId), find(old, b.outTypeId), newOut && { ...newOut, fields: rename(newOut.fields) },
      { mine: s.outMappings ?? [], before: b.outMappings ?? [], after: rename(a.outMappings) }, types, 'Out', () => false);
    if (mIn.type) merged.set(mIn.type.id, mIn.type);
    if (mOut.type) merged.set(mOut.type.id, mOut.type);

    const { serviceIn: _i, serviceOut: _o, bodyMappings: _b, outMappings: _m, ...rest } = follow(s, b, a, ['description', 'method', 'path', 'operationId', 'responseStatus', 'responseHeaders', 'responseHeaderExamples']);
    const serviceIn = bodyRef(s.serviceIn, b.serviceIn, a.serviceIn, types);
    const serviceOut = bodyRef(s.serviceOut, b.serviceOut, a.serviceOut, types);
    const next: CollectionService = {
      ...rest, params: [...keptParams, ...newParams],
      ...(serviceIn ? { serviceIn } : {}), ...(serviceOut ? { serviceOut } : {}),
      ...(mIn.maps.length || s.bodyMappings?.length === 0 ? { bodyMappings: mIn.maps } : {}),
      ...(mOut.maps.length || s.outMappings?.length === 0 ? { outMappings: mOut.maps } : {}),
    };
    // nothing to give or to get back any more - or something for the first time
    for (const [flag, was, is] of [['noIn', myIn, mIn.type], ['noOut', find(c, s.outTypeId), mOut.type]] as const) {
      if (is?.kind !== 'case' || !!was?.fields?.length === !!is.fields?.length) continue;
      if (is.fields?.length) delete next[flag]; else next[flag] = true;
    }
    if (!same(next, s)) updated.set(s.id, next);
    if (!d) continue;

    const typesOfService = reached({ ...old, services: [b] });
    const used = expressionsOf(next).filter(m => [...changed].some(f => uses(m.expression, f) && !(m.name === f && m.expression === `= ${f}`)));
    const left = (next.bodyMappings ?? []).filter(m => oldIn?.fields?.some(f => f.name === m.name) && !newIn?.fields?.some(f => f.name === m.name));
    const review = [
      ...mIn.review, ...mOut.review,
      ...new Set([...used, ...left].map(m => `Mapping «${m.name}» prüfen: ${m.expression}`)),
      ...notes.filter(n => typesOfService.has(n.before)).map(n => n.text),
    ];
    const typesNow = reached({ ...c, services: [s] });
    const there = !review.length && same(contract(next), contract(s)) && c.types.every(t => !typesNow.has(t.id) || same(contract(merged.get(t.id) ?? t), contract(t)));
    services.push({ id: s.id, name: s.name, diff: d, there, level: there ? highest(d.changes.filter(x => x.unseen).map(x => x.level)) : d.level, review });
  }

  const all = [...c.types.map(t => merged.get(t.id) ?? t), ...types.created];
  const spec: ServiceCollectionSpec = { ...c, types: all, services: c.services.map(s => updated.get(s.id) ?? s) };
  // types only the removed fields used
  const [had, has] = [reached(c), reached(spec)];
  const next = { ...spec, types: all.filter(t => !had.has(t.id) || has.has(t.id)) };
  const level = highest(services.map(s => s.level));
  return {
    level: level === 'none' && !same([next.types, next.services], [c.types, c.services]) ? 'patch' : level,
    ahead: services.length > 0 && services.every(s => s.there) && services.some(s => s.diff.changes.some(x => !x.unseen)),
    services,
    others: operations.filter(d => !rows.some(r => r.d === d)),
    added,
    next,
  };
}
