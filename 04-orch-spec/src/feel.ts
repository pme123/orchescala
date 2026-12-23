// FEEL expressions in mappings (Camunda 8).
//
// In Camunda 8 a mapping value that starts with `=` is a FEEL expression.
// The app checks it while typing for three things:
//
//   a) is it valid FEEL (syntax),
//   b) does the type of the result fit the target field,
//   c) do the variables and paths it points to exist (`client.address.zip`).
//
// Evaluation is not symbolic but **with example values**: from the
// data model of the process a context is built in which every known
// variable has a value matching its type. `feelin` evaluates the expression
// in it — whatever is missing it reports as a warning with a position, and the
// type of the result is the type that would arrive at the target field.
//
// Where the variables come from: the `In` of the process, the `InitIn` (the variables
// set by the init worker), the process variables of the specification and
// the outputs of all steps. The latter mostly have no known type —
// for them the check stays silent instead of warning wrongly.

import { evaluate, FeelDate, FeelDateTime, FeelDuration, FeelTime, SyntaxError as FeelSyntaxError } from 'feelin';
import { C7_LABEL } from './engineLabels.ts';
import { mappingOf } from './fieldMapping.ts';
import type { DomainType, EngineId, Field, FieldMapping, InteractionKind, Mapping, Model, MultiInstanceSpec, ProcessSpec, ServiceDef, Step, TypeDef, Variable } from './types';
import { FEEL_DOCS, type FeelDoc } from './feelDocs.ts';
import { FEEL_WORDS } from './feelNames.ts';
import { SCALA_TYPES, isAdt } from './types.ts';
import { indexTypes, type TypeIndex } from './scala.ts';
import { typeShape } from './scalaTypes.ts';
import { waitsForMessage } from './messageCall.ts';
import { catalogEntry, initOutputs, interactionKind, interactionOrigin, loopSettings, originMember, resolveType } from './interactions.ts';
import { packageOf } from './scala.ts';
import { catalogObject, domainRef, parseDomainRef } from './serviceTypes.ts';
import { allSteps, isInitWorker } from './bpmn.ts';
import type { JuelOptions, JuelTarget } from './feelJuel';
import { ALL_VARIANTS, chosenVariant, classFieldsOf, variantsOf } from './variants.ts';

export type FeelType =
  | 'string' | 'number' | 'boolean' | 'date' | 'date time' | 'time' | 'duration'
  | 'list' | 'context' | 'nil' | 'any';

export const FEEL_TYPE_LABEL: Record<FeelType, string> = {
  string: 'Text', number: 'Zahl', boolean: 'Ja/Nein', date: 'Datum', 'date time': 'Datum + Zeit',
  time: 'Zeit', duration: 'Dauer', list: 'Liste', context: 'Objekt', nil: 'null', any: 'unbekannt',
};

/** A node in the variable tree — a process variable or a field in it. */
export interface VarNode {
  name: string;
  type: FeelType;
  /** Scala type for display, e.g. `Option[Seq[InAddress]]` */
  label: string;
  description?: string;
  /** Fields (for an object) or fields of the elements (for a list) */
  children?: VarNode[];
  /** Object with arbitrary keys (Map) — paths into it cannot be checked */
  open?: boolean;
  optional?: boolean;
  /** where the variable comes from: `In`, `InitIn`, `Variable`, `Ausgabe von …` */
  source: string;
  /** a simple enum: its values — a FEEL string each (`clientMainType = "Person"`) */
  values?: string[];
  /** a field of a class: its type as the field names it - to declare another of the same type */
  field?: Pick<Field, 'type' | 'collection' | 'optional'>;
  /** a field of an enum with cases that not all of them have: the cases that do - without it shared */
  cases?: string[];
}

/**
 * The fields of an enum with cases marked with the cases that have them (`cases`) - a field all
 * of them have (or the enum itself) stays unmarked: shared.
 */
function markCases(children: VarNode[], shared: { name: string }[], cases: { name: string; fields?: { name: string }[] }[]): VarNode[] {
  if (cases.length < 2) return children;
  return children.map(n => {
    if (shared.some(f => f.name === n.name)) return n;
    const having = cases.filter(c => (c.fields ?? []).some(f => f.name === n.name)).map(c => c.name);
    return having.length && having.length < cases.length ? { ...n, cases: having } : n;
  });
}

/** What may arrive at the target field. */
export interface ExpectedType {
  accepts: FeelType[];
  label: string;
  /** Kind of type — determines colour and symbol of the chip in the mapping row */
  kind: ExpectedKind;
  /** for a simple enum the allowed values — for a fixed case exactly one */
  values?: string[];
  /** for a list: what its elements must be (`Seq[Client]`: objects) */
  elements?: FeelType[];
}

export type ExpectedKind = 'scalar' | 'enum' | 'class' | 'list' | 'map';

/**
 * What the condition of a branch must yield: a Boolean — `null` works too.
 * In Camunda 7 it becomes `false` in JUEL, in Camunda 8 the export writes
 * the condition null-safe (`(…) = true`, see nullSafeCondition). A
 * missing optional value thus takes the other branch in both engines.
 */
export const conditionExpected = (_engine?: EngineId): ExpectedType =>
  ({ accepts: ['boolean', 'nil'], label: 'Bedingung', kind: 'scalar' });

export interface FeelIssue {
  level: 'error' | 'warn';
  text: string;
  /** `optional`: an optional value on a required field — where a step guards it, only a note */
  code?: 'optional';
  /** the optional path, for `optional` */
  path?: string;
}

const isScalar = (t: string): boolean => (SCALA_TYPES as readonly string[]).includes(t);

// Process variables are JSON: date, time and duration arrive as text.
// The example value is therefore a text; a target field of this type accepts
// both — the text and the real FEEL value (`date(…)`, `today()`).
const SCALAR_FEEL: Record<string, FeelType> = {
  String: 'string', Iban: 'string', Iso8601Duration: 'string',
  Boolean: 'boolean',
  Int: 'number', Long: 'number', Double: 'number', BigDecimal: 'number',
  LocalDate: 'string', LocalDateTime: 'string', Instant: 'string',
};
const SCALAR_ACCEPTS: Record<string, FeelType[]> = {
  LocalDate: ['string', 'date'],
  LocalDateTime: ['string', 'date time'],
  Instant: ['string', 'date time'],
  Iso8601Duration: ['string', 'duration'],
};

// ── Variable tree ────────────────────────────────────────────────────────────

const MAX_DEPTH = 6;

export { enumHasCase, splitEnumCase } from './scalaTypes.ts';
import { caseName, enumHasCase, splitEnumCase } from './scalaTypes.ts';

interface Builder { idx: TypeIndex; model: Model | null }

/** A field of the class builder as a node — with its subfields. */
/** A field with a default value is always present — even if it is `Option[…]` */
const mayBeMissing = (f: { optional?: boolean; default?: string }): boolean => !!f.optional && !f.default?.trim();

function nodeOfField(f: Field, source: string, b: Builder, depth: number, seen: Set<string>): VarNode {
  const n = nodeOf(f.name, f.type, {
    optional: mayBeMissing(f), collection: !!f.collection, map: !!f.map, enumCase: f.enumCase, description: f.description, source,
    label: fieldLabel(f, b.idx),
  }, b, depth, seen);
  // not for a map or a case of an enum - those the type alone does not say
  return f.type && !f.map && !f.enumCase
    ? { ...n, field: { type: f.type, ...(f.collection ? { collection: true } : {}), ...(f.optional ? { optional: true } : {}) } }
    : n;
}

function fieldLabel(f: Field, idx: TypeIndex): string {
  let t = idx.nameOf(f.type);
  if (f.enumCase) t = `${t}.${f.enumCase}`;
  if (f.map) t = `Map[String, ${t}]`;
  if (f.collection) t = `Seq[${t}]`;
  if (f.optional) t = `Option[${t}]`;
  return t;
}

function nodeOf(
  name: string, typeRef: string,
  o: { optional: boolean; collection: boolean; map?: boolean; enumCase?: string; description?: string; source: string; label: string },
  b: Builder, depth: number, seen: Set<string>,
): VarNode {
  const base = baseNode(typeRef, b, depth, seen, o.enumCase);
  // A map is an object with arbitrary keys — the tree knows its values,
  // not the keys; paths into it therefore stay unchecked
  const node: VarNode = {
    name, source: o.source, label: o.label,
    type: o.collection ? 'list' : o.map ? 'context' : base.type,
    ...(o.description ? { description: o.description } : {}),
    ...(o.optional ? { optional: true } : {}),
    ...(o.map && !o.collection ? { open: true } : {}),
  };
  if (base.children?.length && !o.map) node.children = base.children;
  if (base.values?.length && !o.collection && !o.map) node.values = base.values;
  return node;
}

/** Type and subfields of a base type (without Option/Seq); `enumCase` = only this case. */
function baseNode(typeRef: string, b: Builder, depth: number, seen: Set<string>, enumCase?: string): { type: FeelType; children?: VarNode[]; values?: string[] } {
  if (isScalar(typeRef)) return { type: SCALAR_FEEL[typeRef] ?? 'string' };
  if (depth >= MAX_DEPTH || seen.has(typeRef)) return { type: 'context' };
  const inner = new Set(seen).add(typeRef);

  const own = b.idx.byId.get(typeRef);
  if (own) {
    // an ADT is an object in JSON — visible are the fields of all cases,
    // for a single case only the shared ones and those of this case
    if (own.kind === 'enum' && !isAdt(own)) return { type: 'string', values: enumCase ? [caseName(enumCase)] : (own.values ?? []).map(v => caseName(v.name)).filter(Boolean) };
    const cases = (own.values ?? []).filter(v => !enumCase || caseName(v.name) === caseName(enumCase));
    const fields = own.kind === 'enum' ? [...(own.fields ?? []), ...cases.flatMap(v => v.fields ?? [])] : (own.fields ?? []);
    const seenNames = new Set<string>();
    const children = fields.filter(f => f.name && !seenNames.has(f.name) && seenNames.add(f.name)).map(f => nodeOfField(f, `Feld von ${own.name}`, b, depth + 1, inner));
    return { type: 'context', children: own.kind === 'enum' ? markCases(children, own.fields ?? [], cases) : children };
  }

  const dom = b.idx.domainOf(typeRef);
  if (dom) return domainNode(dom, b, depth, inner, enumCase);

  // Service object (`svc:`): the catalog may know it under its name
  const svc = b.idx.serviceOf(typeRef);
  if (svc) {
    const found = resolveType(svc.name, b.model, svc.pkg);
    if (found) return domainNode(found, b, depth, inner);
    return { type: 'context' };
  }
  return { type: 'any' };
}

function domainNode(dom: DomainType, b: Builder, depth: number, seen: Set<string>, enumCase?: string): { type: FeelType; children?: VarNode[]; values?: string[] } {
  if (dom.kind === 'enum' && !dom.cases?.length && !dom.fields?.length) return { type: 'string', values: enumCase ? [caseName(enumCase)] : (dom.values ?? []).map(caseName) };
  if (dom.kind === 'alias') return { type: 'any' };
  const seenNames = new Set<string>();
  const cases = (dom.cases ?? []).filter(c => !enumCase || caseName(c.name) === caseName(enumCase));
  const fields = dom.kind === 'enum'
    ? [...(dom.fields ?? []), ...cases.flatMap(c => c.fields ?? [])].filter(p => !seenNames.has(p.name) && seenNames.add(p.name))
    : (dom.fields ?? []);
  const children = fields.map(p => {
    const shape = typeShape(p.type);
    const scalar = isScalar(shape.base);
    const ref = scalar ? null : resolveType(shape.base, b.model, dom.pkg);
    // `CustomDocContents.\`QI-Deklaration\`` — a case of an ADT enum
    const split = !scalar && !ref ? splitEnumCase(shape.base) : null;
    const enumRef = split ? resolveType(split.base, b.model, dom.pkg) : null;
    const isCase = !!split && enumHasCase(enumRef, split.enumCase);
    const typeRef = scalar ? shape.base : ref ? domainRef(ref.id) : isCase ? domainRef(enumRef!.id) : shape.base;
    const n = nodeOf(p.name, typeRef, {
      optional: shape.optional && !p.default?.trim(), collection: shape.collection, map: shape.map, ...(isCase ? { enumCase: split!.enumCase } : {}), description: p.description,
      source: `Feld von ${dom.name}`, label: p.type,
    }, b, depth + 1, seen);
    // its type as a reference too (see nodeOfField) - a type mapper is matched by it
    return !shape.map && !isCase ? { ...n, field: { type: typeRef, ...(shape.collection ? { collection: true } : {}), ...(shape.optional ? { optional: true } : {}) } } : n;
  });
  return { type: 'context', children: dom.kind === 'enum' ? markCases(children, dom.fields ?? [], cases) : children };
}

/**
 * Variables from the fields of a type — for the services: the `In`, the body of
 * the response and its headers are what a mapping there can read.
 */
export function fieldVariables(fields: Field[], source: string, types: TypeDef[], model: Model | null): VarNode[] {
  const b: Builder = { idx: indexTypes(types, model), model };
  return fields.filter(f => f.name).map(f => nodeOfField(f, source, b, 0, new Set()));
}

/**
 * All process variables with their paths. A variable gets its type only from
 * where it is created; for equal names the first **known** type wins — and first
 * comes what is effective in the process: the `InitIn` (the init worker sets it
 * at the beginning; an optional field of the `In` has its required twin with a
 * default there), then the `InConfig` (always with default), then the `In`, the
 * outputs and results of the steps, the engine.
 *
 * The list `spec.variables` defines nothing: it adds the description (Bedeutung)
 * to a known variable. An entry no source knows (see `variableOverview`) stays
 * a variable with its stored type — a script or listener may set it.
 */
export function processVariables(spec: ProcessSpec, model: Model | null): VarNode[] {
  return withDeclared(effectiveVariables(variableCandidates(spec, model, false)), spec, model).nodes;
}

/** A place where a process variable is created, with the type it gives it. */
export interface VariableSource { source: string; label: string; type: FeelType }

/** A process variable in the overview: its effective node and every place it comes from. */
export interface VariableInfo {
  name: string;
  /** the variable as FEEL sees it — type from the first known source, Bedeutung from `spec.variables` */
  node: VarNode;
  /** the places that create it, in priority order — empty for an entry without source */
  sources: VariableSource[];
  /** its entry in `spec.variables` (Bedeutung) */
  declared?: Variable;
  /** the description the source gives (field description) — without the Bedeutung of `spec.variables` */
  hint?: string;
  /** an entry of `spec.variables` that no source knows */
  orphan?: boolean;
  /** not a process variable: the element or counter of a multi-instance, set only inside that step */
  local?: string;
  /** known only after this step — the collected results of a multi-instance (see variablesByStep) */
  after?: string;
}

/** Two sources give the same variable different types. */
export interface VariableConflict { name: string; sources: VariableSource[] }

/**
 * The process variables for the overview: every variable with its sources, the
 * type conflicts between sources and the entries of `spec.variables` without a source.
 */
export function variableOverview(spec: ProcessSpec, model: Model | null): { variables: VariableInfo[]; conflicts: VariableConflict[]; orphans: string[] } {
  const candidates = variableCandidates(spec, model, true);
  const effective = effectiveVariables(candidates);
  const hints = new Map(effective.filter(n => n.description).map(n => [n.name, n.description!]));
  const { nodes, orphans, local } = withDeclared(effective, spec, model);
  const declared = new Map((spec.variables ?? []).filter(v => v.name?.trim()).map(v => [v.name.trim(), v]));
  const sourcesOf = new Map<string, VariableSource[]>();
  for (const c of candidates) {
    const list = sourcesOf.get(c.name) ?? [];
    // the same source counts once — an ADT may have a field in several cases
    if (!list.some(s => s.source === c.source)) list.push({ source: c.source, label: c.label, type: c.type });
    sourcesOf.set(c.name, list);
  }
  const later = miResultNames(spec.steps);
  const variables: VariableInfo[] = nodes.map(node => ({
    name: node.name, node, sources: sourcesOf.get(node.name) ?? [],
    ...(later.has(node.name) && node.source === `Ergebnisse von ${later.get(node.name)}` ? { after: later.get(node.name) } : {}),
    ...(declared.has(node.name) ? { declared: declared.get(node.name) } : {}),
    ...(hints.has(node.name) ? { hint: hints.get(node.name) } : {}),
    ...(orphans.includes(node.name) ? { orphan: true } : {}),
  }));
  for (const [name, where] of local) {
    variables.push({ name, node: { name, type: 'any', label: '?', source: where }, sources: [], declared: declared.get(name), local: where });
  }
  const conflicts: VariableConflict[] = [];
  for (const [name, sources] of sourcesOf) {
    const typed = sources.filter(s => s.type !== 'any');
    const distinct: VariableSource[] = [];
    for (const s of typed) if (!distinct.some(d => sameType(d, s))) distinct.push(s);
    if (distinct.length > 1) conflicts.push({ name, sources: distinct });
  }
  return { variables, conflicts, orphans };
}

/** The tokens of a Scala type: names with their path and brackets — without `Option`, with one name for all collections. */
function typeTokens(label: string): string[] | null {
  const raw = label.match(/[A-Za-z_][\w.`-]*|[[\],]|\S/g);
  if (!raw || raw.some(t => !/^[A-Za-z_][\w.`-]*$|^[[\],]$/.test(t))) return null;
  const out: string[] = [];
  const closes: boolean[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i];
    if (t === 'Option' && raw[i + 1] === '[') { closes.push(false); i++; continue; }
    if (t === '[') { closes.push(true); out.push(t); continue; }
    if (t === ']') { if (closes.pop() !== false) out.push(t); continue; }
    out.push(/^(Seq|List|Vector|Set|Iterable|Array)$/.test(t) ? 'Seq' : t);
  }
  return out;
}

/**
 * Do two sources give the same type? `Option[…]` does not count (the `InitIn` has the
 * required twin of an optional `In` field), nor does the package or the object of a name
 * (`PrintDocument.In` and `In` written inside that object). Labels that are no Scala type
 * compare by their FEEL type.
 */
function sameType(a: VariableSource, b: VariableSource): boolean {
  if (a.type !== b.type) return false;
  const ta = typeTokens(a.label), tb = typeTokens(b.label);
  if (!ta || !tb) return true;
  if (ta.length !== tb.length) return false;
  return ta.every((x, i) => {
    const y = tb[i];
    if (x === y) return true;
    const xs = x.split('.'), ys = y.split('.');
    const [short, long] = xs.length <= ys.length ? [xs, ys] : [ys, xs];
    return short.every((seg, k) => seg === long[long.length - short.length + k]);
  });
}

/** Per name the effective node: the first with a known type, otherwise the first. */
function effectiveVariables(candidates: VarNode[]): VarNode[] {
  const out: VarNode[] = [];
  const at = new Map<string, number>();
  for (const c of candidates) {
    const i = at.get(c.name);
    if (i === undefined) { at.set(c.name, out.length); out.push(c); }
    else if (out[i].type === 'any' && c.type !== 'any') out[i] = c;
  }
  return out;
}

/**
 * Adds the entries of `spec.variables`: their Bedeutung to the known variables; an entry
 * without a source as a variable of its own (`orphans`) — except the element or counter
 * of a multi-instance, which is set only inside that step (`local`).
 */
function withDeclared(known: VarNode[], spec: ProcessSpec, model: Model | null): { nodes: VarNode[]; orphans: string[]; local: Map<string, string> } {
  const declared = (spec.variables ?? []).filter(v => v.name?.trim());
  if (!declared.length) return { nodes: known, orphans: [], local: new Map() };
  // the collected results of a multi-instance: set after that step — no orphans, no process variables from the start
  const later = miResultNames(spec.steps);
  const at = new Map(known.map((n, i) => [n.name, i]));
  const nodes = [...known];
  const orphans: string[] = [];
  const local = multiInstanceNames(spec.steps);
  const localHit = new Map<string, string>();
  const types = spec.types ?? [];
  const b: Builder = { idx: indexTypes(types, model), model };
  for (const v of declared) {
    const name = v.name.trim();
    const i = at.get(name);
    if (i !== undefined) {
      if (v.description?.trim()) nodes[i] = { ...nodes[i], description: v.description };
      continue;
    }
    if (local.has(name)) { localHit.set(name, local.get(name)!); continue; }
    if (later.has(name)) continue;
    if (orphans.includes(name)) continue;
    orphans.push(name);
    at.set(name, nodes.length);
    nodes.push(declaredNode(v, spec, model, b));
  }
  return { nodes, orphans, local: localHit };
}

/** The lists of collected multi-instance results — `name → step name` */
function miResultNames(steps: Step[] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of allSteps(steps)) {
    const name = s.multiInstance?.result?.collection?.trim();
    if (name && s.multiInstance?.result?.element?.trim() && !out.has(name)) out.set(name, s.name || s.id);
  }
  return out;
}

/** The element and counter names of the multi-instance steps — `name → «Mehrfachausführung von …»`. */
function multiInstanceNames(steps: Step[] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of allSteps(steps)) {
    if (!s.multiInstance) continue;
    const where = `Mehrfachausführung von ${s.name || s.id}`;
    if (!out.has('loopCounter')) out.set('loopCounter', where);
    const el = s.multiInstance.element?.trim();
    if (el && !out.has(el)) out.set(el, where);
  }
  return out;
}

/** An entry of `spec.variables` no source knows — with the type stored there (older states), otherwise unknown. */
function declaredNode(v: Variable, spec: ProcessSpec, model: Model | null, b: Builder): VarNode {
  const types = spec.types ?? [];
  const t = (v.type ?? '').trim();
  // a class (`DebitCardDetail`, `Seq[Card]`): the own one or the domain's — with fields
  const shape = typeShape(t);
  const ref = !t || isScalar(shape.base) ? null
    : types.find(x => x.name === shape.base)?.id ?? (() => { const d = resolveType(shape.base, model, packageOf(spec, model)); return d ? domainRef(d.id) : null; })();
  return isScalar(shape.base) || ref
    ? nodeOf(v.name.trim(), ref ?? shape.base, { optional: shape.optional, collection: shape.collection, map: shape.map, description: v.description, source: 'Variable', label: t }, b, 0, new Set())
    : { name: v.name.trim(), type: 'any', label: t || '?', source: 'Variable', ...(v.description ? { description: v.description } : {}) };
}

/** The sources that give a process variable a fixed type — the `source` of its VarNode. */
const SOURCE_IN = 'In';
const SOURCE_INIT_IN = 'InitIn';
const SOURCE_IN_CONFIG = 'InConfig';
const DECLARED_SOURCES: ReadonlySet<string> = new Set([SOURCE_IN, SOURCE_INIT_IN, SOURCE_IN_CONFIG]);

/**
 * The process variables with a fixed type: from the In, the InitIn or the InConfig. An
 * output writing one of them must deliver that type (see `outputRowType`). The InitIn
 * without a type (only the names of the init worker) is `any` and gives no yardstick.
 */
export const declaredVariables = (vars: readonly VarNode[]): VarNode[] =>
  vars.filter(v => DECLARED_SOURCES.has(v.source) && v.type !== 'any');

/**
 * Every place that creates a process variable, in priority order — a name may come
 * several times. `all`: also the outputs whose name a source before already typed
 * (for the conflicts; they need the result of their step).
 */
function variableCandidates(spec: ProcessSpec, model: Model | null, all: boolean): VarNode[] {
  const types = spec.types ?? [];
  const b: Builder = { idx: indexTypes(types, model), model };
  const out: VarNode[] = [];
  const typed = new Set<string>();
  const add = (n: VarNode) => { if (n.name) { out.push(n); if (n.type !== 'any') typed.add(n.name); } };

  // The InitIn — described as a type; otherwise only the names are known (below, after the In)
  const initIn = types.find(t => t.initIn);
  if (initIn) for (const f of initIn.fields ?? []) add(nodeOfField(f, SOURCE_INIT_IN, b, 0, new Set()));

  // The InConfig — own tuning knobs and those of the loops; all with
  // a default, so always present
  const inConfig = types.find(t => t.inConfig);
  for (const f of inConfig?.fields ?? []) add(nodeOfField(f, SOURCE_IN_CONFIG, b, 0, new Set()));
  for (const l of loopSettings(spec)) {
    const t = l.kind === 'timer' ? 'Iso8601Duration' : 'Int';
    add(nodeOf(l.name, t, { optional: false, collection: false, source: SOURCE_IN_CONFIG, label: t }, b, 0, new Set()));
  }
  // a loop of a service orchestration (a jump back): its round, from 1 - the worker counts it
  if (spec.service && allSteps(spec.steps).some(s => s.kind === 'goto' && s.back)) {
    add({ name: 'loopCounter', type: 'number', label: 'Int', source: 'Schleife', description: 'Nummer der Runde der Schleife, ab 1 - zählt der Worker' });
  }

  // The In — as an ADT the shared fields and those of all cases (in JSON
  // they sit side by side; which case it is is decided at runtime)
  const root = types.find(t => t.root);
  const rootFields = root?.kind === 'enum'
    ? [...(root.fields ?? []), ...(root.values ?? []).flatMap(v => v.fields ?? [])]
    : (root?.fields ?? []);
  for (const f of rootFields) add(nodeOfField(f, SOURCE_IN, b, 0, new Set()));

  // without an InitIn type: the outputs of the init worker, type unknown — after the
  // In, so that its type is not lost
  if (!initIn) for (const o of initOutputs(spec)) add({ name: o.name, type: 'any', label: '?', source: 'InitIn', ...(o.description ? { description: o.description } : {}) });

  // The pattern «Prozess-Bezeichnung» (from Orchescala): the init worker sets
  // it as `callingProcessKeyDE/FR` (ProcessLabels.labelKeyDe/Fr)
  const labels = spec.processLabels;
  if (labels?.de || labels?.fr) {
    for (const [lang, value] of [['DE', labels.de], ['FR', labels.fr]] as const) {
      add({ name: `callingProcessKey${lang}`, type: 'string', label: 'String', source: 'Pattern Prozess-Bezeichnung',
        description: `Bezeichnung des Prozesses (${lang.toLowerCase()})${value ? ` — «${value}»` : ''}; der Init-Worker setzt sie aus processLabels` });
    }
  }

  for (const s of allSteps(spec.steps)) {
    // the result only when an output asks for it — it needs the catalog
    let results: VarNode[] | null = null;
    const ofStep = () => (results ??= ownResults(s, spec, model, catalogEntry(s, model), b));
    for (const o of s.outputs ?? []) {
      if (o.disabled || !o.name || (!all && typed.has(o.name))) continue;
      const source = `Ausgabe von ${s.name || s.id}`;
      const node = outputNode(o, ofStep, b);
      add(node
        ? { ...node, name: o.name, source, ...(o.description ? { description: o.description } : {}) }
        : { name: o.name, type: 'any', label: '?', source, ...(o.description ? { description: o.description } : {}) });
    }
  }

  // Own workers and user tasks write their `Out` directly into the
  // process variables — without mapping. The fields: from the described
  // interaction, otherwise from the domain (the init worker is the InitIn above).
  for (const s of allSteps(spec.steps)) {
    const kind = stepInteractionKind(s, spec, model, false);
    if (kind !== 'customTask' && kind !== 'userTask') continue;
    const source = `Ergebnis von ${s.name || s.id}`;
    const ia = (spec.interactions ?? []).find(i => i.stepId === s.id);
    const own = ia?.outTypeId ? types.find(t => t.id === ia.outTypeId) : undefined;
    if (own) {
      for (const f of own.fields ?? []) add({ ...nodeOfField(f, source, b, 0, new Set()), source });
      continue;
    }
    const dom = stepDomainMember(s, spec, model, 'Out');
    if (dom) for (const n of domainNode(dom, b, 0, new Set([domainRef(dom.id)])).children ?? []) add({ ...n, source });
  }

  // A decision (business rule task) writes its result into **one**
  // variable (`resultVariable`) — without mapping, like the own workers above
  // This applies to every decision, also an external one: the engine sets the
  // variable; without a known Out it is `any`, then nobody checks its fields.
  for (const s of allSteps(spec.steps)) {
    if (s.kind !== 'rule' || !s.resultVariable) continue;
    // Camunda 8 with output mappings: Zeebe only takes over the mapped variables
    // (above with the outputs) — the resultVariable stays local to the task
    if (spec.engine === 'c8' && (s.outputs ?? []).some(o => !o.disabled && o.name)) continue;
    for (const n of ownResults(s, spec, model, catalogEntry(s, model), b)) add(n);
  }

  // A script task with an implementation (FEEL) writes its value into its `resultVariable`
  for (const s of allSteps(spec.steps)) for (const n of scriptResult(s, spec, b)) add(n);

  // A multi-instance with collected results writes the list after it — its entries typed by
  // what the instance knows. Only for the overview: the steps know it only after the
  // multi-instance (variablesByStep), so it is no process variable from the start.
  if (all) for (const s of allSteps(spec.steps)) {
    const result = s.multiInstance?.result;
    if (!result?.collection?.trim() || !result.element?.trim()) continue;
    const inside = withMultiInstance([...writesInside(s, spec, model, b), ...effectiveVariables(out)], [s.multiInstance!]);
    add(resultListNode(result.collection.trim(), result.element, inside, `Ergebnisse von ${s.name || s.id}`));
  }

  // What the engine itself keeps — in Camunda 7 on the execution (`execution.…`,
  // the export translates it), in Camunda 8 under these names.
  // The own instance is always the context `camunda.processInstance` (Camunda 8 from 8.10),
  // also in Camunda 7: the import writes it for `execution.processInstanceId` and
  // `execution.processBusinessKey`, the export turns it back (feelJuel.ts).
  // The key is a number; `string(…)` for a key or a text (it exceeds JavaScript's safe integers).
  const ofEngine = (name: string, type: FeelType, label: string, description: string, children?: VarNode[]): VarNode =>
    ({ name, type, label, source: 'Engine', description, ...(children ? { children } : {}) });
  add(ofEngine('camunda', 'context', 'Camunda', `Was die Engine über die Instanz weiss (C8 ab 8.10; ${C7_LABEL}: execution.…)`, [
    ofEngine('processInstance', 'context', 'Prozess-Instanz', 'die eigene Prozess-Instanz', [
      ofEngine('key', 'number', 'Long', `Kennung der eigenen Prozess-Instanz — als Text string(camunda.processInstance.key); ${C7_LABEL}: execution.processInstanceId`),
      { ...ofEngine('businessId', 'string', 'String', `Business Key der Instanz, falls beim Start gesetzt — eine Call Activity erbt ihn; ${C7_LABEL}: execution.processBusinessKey`), optional: true },
    ]),
  ]));
  add({ name: 'processDefinitionKey', type: 'any', label: 'Prozess', source: 'Engine', description: `der Prozess — ${C7_LABEL}: execution.getProcessDefinition().getKey()` });
  // What the gateway of Orchescala sets: the signed identity of the start - and the identity of
  // whoever completed a user task (or sent a message with processInstanceId), only after that
  const identity = (name: string, optional: boolean, description: string) =>
    add(nodeOf(name, 'IdentityCorrelation', { optional, collection: false, source: 'Gateway', label: 'IdentityCorrelation', description }, b, 0, new Set()));
  identity('_identityCorrelation', false, 'Identität des Starts, signiert — setzt das Gateway');
  identity('_identityCorrelationOfActor', true, 'Identität dessen, der die letzte Benutzeraufgabe erledigt (oder eine Nachricht gesendet) hat — setzt das Gateway, sonst fehlt sie');
  return out;
}

/**
 * The process variables that may be missing — Camunda 7 reads them with
 * `execution.getVariable("x")` (see feelJuel.ts). Not included is what
 * the init worker always sets: a required field of the `InitIn`, one of its
 * outputs and an optional field of the `In` with a default (its required twin
 * in the `InitIn`) — even if the `In` has it as optional.
 */
export function optionalVariables(spec: ProcessSpec, model: Model | null = null): Set<string> {
  const types = spec.types ?? [];
  const set = new Set<string>();
  for (const f of types.find(t => t.initIn)?.fields ?? []) if (f.name && !f.optional) set.add(f.name);
  for (const o of initOutputs(spec)) if (o.name) set.add(o.name);
  const root = types.find(t => t.root);
  const rootFields = [...(root?.fields ?? []), ...(root?.values ?? []).flatMap(v => v.fields ?? [])];
  for (const f of rootFields) if (f.optional && f.default?.trim()) set.add(f.name);
  return new Set(processVariables(spec, model).filter(v => v.optional && !set.has(v.name)).map(v => v.name));
}

/**
 * How FEEL is translated for Camunda 7 (see feelJuel.ts): which variables
 * may be missing, the fields of the variables (the end of a Spin path) and the
 * results of the DMN decisions — a Map or List, not JSON.
 */
export function juelOptions(spec: ProcessSpec, model: Model | null = null): JuelOptions {
  return {
    optional: optionalVariables(spec, model),
    vars: processVariables(spec, model),
    plainRoots: new Set(allSteps(spec.steps).filter(s => s.kind === 'rule' && s.resultVariable?.trim()).map(s => s.resultVariable!.trim())),
  };
}

/**
 * What is visible in the **source expression of an output**: the result of the
 * service. The worker returns its `Out`, and its fields become
 * variables of the job — `= accountId`, not `= out.accountId`. Plus the
 * process variables, which in Camunda 8 are in the same context.
 *
 * Where the `Out` comes from: the Out class of the interaction; otherwise the
 * `<Objekt>.Out` in the domain catalog (via topic or called process);
 * otherwise the output parameters of the catalog entry, without type.
 */
/**
 * The `In` or `Out` of the service object in the domain catalog — found via
 * the topic, the called process or the name of the interaction. There
 * are the **real** Scala types; they are the yardstick where the step
 * has no class of its own.
 */
/**
 * Which own interaction a step is: from its interaction, otherwise from the convention
 * (`interactionKind`, the topic starts with the process ID) - and a worker of the domain whose
 * topic does not follow it (`…-printDocument.CreateContent` in `…-print-document`): its object
 * extends the CustomTask DSL, so it reads its In and writes its Out directly like every own worker.
 */
export function stepInteractionKind(step: Step, spec: ProcessSpec, model: Model | null, withInteraction = true): InteractionKind | null {
  const processId = spec.processId ?? '';
  const ia = withInteraction ? (spec.interactions ?? []).find(i => i.stepId === step.id) : undefined;
  const kind = ia?.kind ?? interactionKind(step, processId);
  if (kind || step.kind !== 'service' || !step.topic || isInitWorker(step, processId)) return kind ?? null;
  const dom = stepDomainMember(step, spec, model, 'Out') ?? stepDomainMember(step, spec, model, 'In');
  return dom?.dsl === 'CustomTask' ? 'customTask' : null;
}

export function stepDomainMember(step: Step, spec: ProcessSpec, model: Model | null, member: 'In' | 'Out'): DomainType | null {
  const all = model?.domainTypes ?? [];
  const ia = (spec.interactions ?? []).find(i => i.stepId === step.id);
  // an interaction: its object via the key, from exactly its package —
  // the name or the topic alone hit the first object of any process
  if (ia) return originMember(interactionOrigin(ia, model, packageOf(spec, model)), member, model);
  // a decision (DMN) is named by its decisionId — the spelling may differ
  const decision = step.kind === 'rule' && step.topic
    ? all.find(t => t.owner && t.keyName === 'decisionId' && t.key?.toLowerCase() === step.topic!.toLowerCase())
    : undefined;
  const owner = decision ? decision
    : step.topic ? all.find(t => t.topicName === step.topic && t.owner)
    : step.calledProcess ? all.find(t => t.processName === step.calledProcess && t.owner)
    : undefined;
  // In/Out from the package of the object — objects of the same name in other projects
  // (`GetAccounts` in vollmacht and fil-is) do not count
  if (owner) return all.find(t => t.pkg === owner.pkg && t.name === `${owner.owner}.${member}`) ?? null;
  // a service without `topicName` in the catalog: the object via its name and
  // the derived package (`acme-fil-is-cardV4.GetX` → `GetX` in
  // `acme.fil.is.domain.card.v4`) — objects of the same name in other versions do not count
  const ref = step.serviceId ?? step.topic;
  const obj = ref && step.kind === 'service' ? catalogObject(ref, model) : null;
  return obj ? all.find(t => t.pkg === obj.pkg && t.name === `${obj.object}.${member}`) ?? null : null;
}

/**
 * A field of the domain type — for an enum also from its cases. Several cases can
 * have the name with different types: that of `enumCase` (the chosen variant) first.
 */
const domainField = (dom: DomainType | null, name: string, enumCase?: string) =>
  dom?.fields?.find(f => f.name === name)
  ?? dom?.cases?.find(c => !!enumCase && caseName(c.name) === caseName(enumCase))?.fields?.find(f => f.name === name)
  ?? dom?.cases?.flatMap(c => c.fields ?? []).find(f => f.name === name);

/**
 * The fields of the object a mapping row writes - what its field-by-field editor lists. The field
 * of the own In class first, otherwise of the domain catalog; null if the target is no single
 * object (a simple value, a list, a map) or its class is not known.
 */
export function objectTargetFields(name: string, refFields: Field[] | null, dom: DomainType | null,
  types: TypeDef[], model: Model | null, enumCase?: string): VarNode[] | null {
  const b: Builder = { idx: indexTypes(types, model), model };
  const fieldsOf = (n: { type: FeelType; children?: VarNode[]; open?: boolean }) =>
    (n.type === 'context' && !n.open && n.children?.length ? n.children : null);
  if (refFields) {
    const f = refFields.find(x => x.name === name);
    return f && !f.collection && !f.map ? fieldsOf(nodeOfField(f, '', b, 0, new Set())) : null;
  }
  const p = domainField(dom, name, enumCase);
  if (!p) return null;
  const shape = typeShape(p.type);
  if (shape.collection || shape.map) return null;
  const ref = resolveType(shape.base, model, dom!.pkg);
  if (!ref || ref.kind === 'alias') return null;
  return fieldsOf(domainNode(ref, b, 0, new Set([domainRef(ref.id)])));
}

/** Expected type of a field according to the domain catalog — `null` if unknown. */
export function expectedFromDomain(dom: DomainType | null, name: string, model: Model | null, enumCase?: string): ExpectedType | null {
  const p = domainField(dom, name, enumCase);
  if (!p) return null;
  const shape = typeShape(p.type);
  let accepts: FeelType[];
  let kind: ExpectedKind;
  let values: string[] | undefined;
  if (shape.collection) { accepts = ['list']; kind = 'list'; }
  else if (shape.map) { accepts = ['context']; kind = 'map'; }
  else if (isScalar(shape.base)) { accepts = SCALAR_ACCEPTS[shape.base] ?? [SCALAR_FEEL[shape.base] ?? 'string']; kind = 'scalar'; }
  else {
    // `ProcessStatus.canceled.type` — a fixed case: exactly this value
    const split = resolveType(shape.base, model, dom!.pkg) ? null : splitEnumCase(shape.base);
    const caseOf = split ? resolveType(split.base, model, dom!.pkg) : null;
    if (split && caseOf && enumHasCase(caseOf, split.enumCase) && !caseOf.cases?.length && !caseOf.fields?.length) {
      return { accepts: shape.optional ? ['string', 'nil'] : ['string'], label: p.type, kind: 'enum', values: [split.enumCase] };
    }
    const ref = resolveType(shape.base, model, dom!.pkg);
    if (!ref) return null;                    // type not in the catalog — no verdict
    if (ref.kind === 'enum' && !ref.cases?.length && !ref.fields?.length) { accepts = ['string']; kind = 'enum'; values = ref.values?.map(caseName); }
    else if (ref.kind === 'alias') return null;
    else { accepts = ['context']; kind = ref.kind === 'enum' ? 'enum' : 'class'; }
  }
  // if the value is missing, the default applies — null is then allowed
  if (shape.optional || p.default?.trim()) accepts = [...accepts, 'nil'];
  return { accepts, label: p.type, kind, ...(values?.length ? { values } : {}) };
}

/** simple types a Spin path can end in (`stringValue()`, `numberValue()`, `boolValue()`) */
const TARGET_TYPES: ReadonlySet<FeelType> = new Set(['string', 'number', 'boolean', 'date', 'date time', 'time', 'duration']);

/**
 * The target of a mapping as the JUEL export needs it (see `JuelOptions.target`):
 * an input goes into the In of the service or the called process (own class or
 * domain catalog), an output into a process variable. A scalar or a simple enum
 * only — null otherwise.
 */
export function mappingTarget(step: Step, spec: ProcessSpec, model: Model | null, list: 'in' | 'out', name: string,
  vars: readonly VarNode[] = processVariables(spec, model)): JuelTarget | null {
  if (list === 'out') {
    const v = vars.find(x => x.name === name);
    return v && TARGET_TYPES.has(v.type) ? { type: v.type, optional: !!v.optional } : null;
  }
  if (isInitWorker(step, spec.processId ?? '')) return null;
  const ia = (spec.interactions ?? []).find(i => i.stepId === step.id);
  const own = ia?.inTypeId ? (spec.types ?? []).find(x => x.id === ia.inTypeId) : undefined;
  const expected = ia?.inTypeId
    ? (own ? expectedFor(classFieldsOf(own).find(f => f.name === name), spec.types ?? [], model) : null)
    : expectedFromDomain(stepDomainMember(step, spec, model, 'In'), name, model);
  if (!expected || (expected.kind !== 'scalar' && expected.kind !== 'enum')) return null;
  // `LocalDate` accepts text and a date — both end in `stringValue()`
  const type = expected.accepts.find(t => TARGET_TYPES.has(t));
  return type ? { type, optional: expected.accepts.includes('nil') } : null;
}

/** Is the field required according to the domain catalog (not `Option[…]`)? null = field unknown. */
export function domainRequired(dom: DomainType | null, name: string, enumCase?: string): boolean | null {
  const p = domainField(dom, name, enumCase);
  if (!p) return null;
  return !typeShape(p.type).optional && !p.default;
}

const inConfigFieldOf = (dom: DomainType | null) => dom?.fields?.find(x => /(?:^|\.)InConfig$/.test(typeShape(x.type).base));

/**
 * The field `inConfig: Option[InConfig]` of a domain `In` — null if absent. A caller
 * does not pass it along: its own `inConfig` is different from that of the callee;
 * only individual fields from it (mocks).
 */
export const inConfigField = (dom: DomainType | null): string | null => inConfigFieldOf(dom)?.name ?? null;

/** Warning on an active row `inConfig` */
export const inConfigWarning = (name: string): string =>
  `«${name}» nicht mitgeben — das InConfig des Aufgerufenen ist ein anderes als das eigene; nur einzelne Felder daraus (z. B. Mocks) mitgeben.`;

/**
 * The fields of the `InConfig` of a domain `In` (`inConfig: Option[InConfig]`) —
 * mocks and tuning knobs (`postAccountMock`). A caller passes them as
 * its own variables; the `InConfig` reads them there. Empty without `InConfig`.
 */
export function inConfigFields(dom: DomainType | null, model: Model | null): string[] {
  const f = inConfigFieldOf(dom);
  if (!dom || !f) return [];
  const base = typeShape(f.type).base;
  const name = base.includes('.') ? base : dom.owner ? `${dom.owner}.${base}` : base;
  const cfg = (model?.domainTypes ?? []).find(t => t.pkg === dom.pkg && t.name === name);
  return (cfg?.fields ?? []).map(x => x.name);
}

/**
 * What the domain knows in the `In`: the fields (for an enum also those of the cases,
 * plus `inConfig` — see `inConfigWarning`) and those of the `InConfig`. The catalog from the OpenAPI does
 * not know all of it — `inConfig` and the mocks are missing there.
 */
export function domainInputNames(dom: DomainType | null, model: Model | null): string[] {
  return [...(dom?.fields ?? []), ...(dom?.cases ?? []).flatMap(c => c.fields ?? [])].map(f => f.name).concat(inConfigFields(dom, model));
}


export function resultVariables(step: Step, spec: ProcessSpec, model: Model | null, service: ServiceDef | null): VarNode[] {
  const out = ownResults(step, spec, model, service);
  const have = new Set(out.map(n => n.name));
  // An output of this step does not read what it writes itself (`type = type` on a decision whose
  // result is in `documentInfo`): a variable only its own outputs create is not known to them.
  const own = `Ausgabe von ${step.name || step.id}`;
  let vars = processVariables(spec, model);
  if (vars.some(v => v.source === own)) {
    const without = processVariables({ ...spec, steps: withoutOutputsOf(spec.steps, step.id) }, model);
    vars = vars.filter(v => v.source !== own || without.some(w => w.name === v.name));
  }
  for (const v of vars) if (!have.has(v.name)) { have.add(v.name); out.push(v); }
  return out;
}

/** The steps, the one with `id` without its outputs - also inside a block, a branch or an error path. */
const withoutOutputsOf = (steps: Step[], id: string): Step[] => steps.map(s => s.id === id ? { ...s, outputs: [] } : {
  ...s,
  ...(s.children ? { children: withoutOutputsOf(s.children, id) } : {}),
  ...(s.branches ? { branches: s.branches.map(b => ({ ...b, steps: withoutOutputsOf(b.steps ?? [], id) })) } : {}),
  ...(s.errors ? { errors: s.errors.map(e => ({ ...e, steps: withoutOutputsOf(e.steps ?? [], id) })) } : {}),
});

/** The names of what the step returns — the fields of its Out (empty if it is not known) */
export function resultNames(step: Step, spec: ProcessSpec, model: Model | null, service: ServiceDef | null): string[] {
  return ownResults(step, spec, model, service).map(n => n.name);
}

/**
 * What a waiting message brings: the fields of its `In` (own class or domain catalog). The step
 * has no inputs - the sender fills the In; the fields arrive as variables of the process.
 */
function messagePayload(step: Step, spec: ProcessSpec, model: Model | null, b: Builder): VarNode[] {
  const ia = (spec.interactions ?? []).find(i => i.stepId === step.id);
  const own = ia?.inTypeId ? (spec.types ?? []).find(t => t.id === ia.inTypeId) : undefined;
  if (own) {
    const source = `Nachricht (${own.name})`;
    return classFieldsOf(own).filter(f => f.name).map(f => ({ ...nodeOfField(f, source, b, 0, new Set()), source }));
  }
  const dom = ia?.inTypeId ? null : stepDomainMember(step, spec, model, 'In');
  if (!dom) return [];
  return (domainNode(dom, b, 0, new Set([domainRef(dom.id)])).children ?? []).map(n => ({ ...n, source: `Nachricht (${dom.name})` }));
}

/** Only the result of the step — without the process variables (see resultVariables) */
function ownResults(step: Step, spec: ProcessSpec, model: Model | null, service: ServiceDef | null, built?: Builder): VarNode[] {
  const types = spec.types ?? [];
  const b: Builder = built ?? { idx: indexTypes(types, model), model };
  const out: VarNode[] = [];
  const have = new Set<string>();
  const add = (n: VarNode) => { if (n.name && !have.has(n.name)) { have.add(n.name); out.push(n); } };

  const ia = (spec.interactions ?? []).find(i => i.stepId === step.id);
  // a waiting message: what it brings is its In - that is what an output reads
  if (waitsForMessage(step)) {
    for (const n of messagePayload(step, spec, model, b)) add(n);
    return out;
  }
  const ownOut = ia?.outTypeId ? types.find(t => t.id === ia.outTypeId) : undefined;
  if (ownOut && !(step.kind === 'rule' && step.resultVariable)) {
    for (const f of ownOut.fields ?? []) add(nodeOfField(f, `Ergebnis (${ownOut.name})`, b, 0, new Set()));
  } else {
    const dom = ownOut ? null : stepDomainMember(step, spec, model, 'Out');
    if (step.kind === 'rule' && step.resultVariable) {
      // Decision: the result is in **one** variable — depending on the form a
      // value, an object with the fields of the Out or a list of them. The
      // fields from the DMN decision of the process, otherwise from the domain
      const fields = ownOut
        ? (ownOut.fields ?? []).map(f => nodeOfField(f, `Ergebnis (${ownOut.name})`, b, 0, new Set()))
        : dom ? domainNode(dom, b, 0, new Set([domainRef(dom.id)])).children ?? [] : [];
      const form = (ownOut ? ia?.decisionResult : undefined) ?? step.decisionResult ?? dom?.decisionResult ?? (spec.engine === 'c8'
        ? (fields.length === 1 ? 'singleEntry' : 'singleResult')
        : 'resultList');
      const what = ownOut ? ia!.name : dom?.name;
      const source = `Ergebnis der Entscheidung${what ? ` (${what})` : ''}`;
      const name = step.resultVariable;
      const label = what ? `${what} · ${form}` : form;
      if (!fields.length) add({ name, type: 'any', label, source });
      else if (form === 'singleEntry') add({ ...fields[0], name, label, source });
      else if (form === 'collectEntries') add({ name, type: 'list', label, source });
      else if (form === 'resultList') add({ name, type: 'list', children: fields, label, source });
      else add({ name, type: 'context', children: fields, label, source });
    } else if (dom?.fields?.length || dom?.cases?.some(c => c.fields?.length)) {
      // enum with cases: the shared fields and those of the selected case
      const v = dom.cases?.length ? variantsOf(step, spec, model, 'outputs', service) : null;
      // no selection, no case — a name that does not exist (empty would mean: all)
      const chosen = v ? chosenVariant(step, 'outputs', v).name : null;
      const enumCase = !v || chosen === ALL_VARIANTS ? undefined : chosen ?? '\u0000';
      for (const n of domainNode(dom, b, 0, new Set([domainRef(dom.id)]), enumCase).children ?? []) add({ ...n, source: `Ergebnis (${dom.name})` });
    } else {
      for (const p of service?.outputs ?? []) add({ name: p.name, type: 'any', label: '?', source: 'Ergebnis (Katalog)', ...(p.description ? { description: p.description } : {}) });
    }
  }
  return out;
}

/** `= result.basicData` → `['result', 'basicData']` — null for anything but a plain path. */
const sourcePath = (expression: string): string[] | null =>
  /^=\s*([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)\s*$/.exec(expression.trim())?.[1].split('.').map(x => x.trim()) ?? null;

/**
 * The variable an output reads, when its source is a plain path (`= composedClient`,
 * `= result.basicData`) — null for any other expression or a path nobody knows.
 */
export function outputSource(expression: string, vars: readonly VarNode[]): VarNode | null {
  const path = sourcePath(expression);
  return path ? nodeOfPath(path, vars) : null;
}

/**
 * The fields of the result the outputs already take over: a row's name and the variables its
 * source reads (`existingContractKey = contractKey` covers `contractKey`) — a field mapped
 * under another name is not missing. The same rule as the sync in findings.ts.
 */
export function coveredOutputs(rows: readonly Pick<Mapping, 'name' | 'expression'>[]): Set<string> {
  return new Set(rows.flatMap(m => [m.name.trim(), ...referencedVariables(m.expression)].filter(Boolean)));
}

/** The node at a path (`['result', 'basicData']`) — null if a segment is unknown. */
function nodeOfPath(path: readonly string[], vars: readonly VarNode[]): VarNode | null {
  let node = vars.find(n => n.name === path[0]) ?? null;
  for (const seg of path.slice(1)) node = node?.children?.find(c => c.name === seg) ?? null;
  return node;
}

/**
 * The type a variable holds, in the form of the chip of a mapping row — null when it
 * is unknown (`any`). An ADT (enum with fields) is an object in FEEL; it is recognised
 * by its Scala name in the data model or the domain catalog.
 */
export function expectedOfNode(n: VarNode, types: TypeDef[] = [], model: Model | null = null): ExpectedType | null {
  if (n.type === 'any') return null;
  const accepts: FeelType[] = n.optional ? [n.type, 'nil'] : [n.type];
  const values = n.values?.length ? { values: n.values } : {};
  if (n.type === 'list') return { accepts, label: n.label, kind: 'list' };
  if (n.type === 'context') {
    if (n.open) return { accepts, label: n.label, kind: 'map' };
    const base = typeShape(n.label).base;
    const enumish = types.some(t => t.name === base && t.kind === 'enum')
      || (model?.domainTypes ?? []).some(t => t.name === base && t.kind === 'enum');
    return { accepts, label: n.label, kind: enumish ? 'enum' : 'class' };
  }
  return { accepts, label: n.label, kind: n.values?.length ? 'enum' : 'scalar', ...values };
}

/**
 * Two Scala types of the same shape (both a list, both a map or neither) with
 * different classes: `ComposedClient` and `Client`, `Seq[A]` and `Seq[B]`. FEEL sees
 * `context` = `context` there. A scalar on either side and a different shape are left
 * to the FEEL check (`checkFeel`), which already says text vs number or list vs object.
 * The same class written with its prefix (`acme.domain.Client`, `GetClient.Client`)
 * is the same; an alias of the domain catalog (`type Clients = Seq[Client]`) is not resolved — no verdict.
 */
function otherClass(declared: string, source: string, model: Model | null): boolean {
  const d = typeShape(declared);
  const s = typeShape(source);
  if (isScalar(d.base) || isScalar(s.base) || s.base === '?' || d.base === '?') return false;
  if (d.collection !== s.collection || d.map !== s.map) return false;
  if (sameClass(d.base, s.base)) return false;
  const alias = (name: string) => (model?.domainTypes ?? []).some(t => t.kind === 'alias' && sameClass(t.name, name));
  return !alias(d.base) && !alias(s.base);
}

/** The members every service object has — `Out` alone does not say which object's. */
const GENERIC_MEMBERS: ReadonlySet<string> = new Set(['In', 'Out', 'InitIn', 'InConfig']);

/**
 * Do two Scala names mean the same class? The package (`acme.domain.`) does not count:
 * `acme.domain.Client` is `Client`. An object prefix counts only for a specific name —
 * `GetClient.Client` is `Client`, but `GetA.Out` is not `Out` (every object has an `Out`)
 * and not `GetB.Out`. So an unqualified `Out` against a qualified one warns, rather than
 * hiding a real mismatch.
 */
const sameClass = (a: string, b: string): boolean => {
  const unpack = (t: string) => t.replace(/`/g, '').replace(/^(?:[a-z_]\w*\.)+/, '');
  const x = unpack(a);
  const y = unpack(b);
  if (x === y) return true;
  const [long, short] = x.length > y.length ? [x, y] : [y, x];
  return !GENERIC_MEMBERS.has(short) && long.endsWith(`.${short}`);
};

/** What a row of the outputs shows and checks about its type (see `outputRowType`). */
export interface OutputRowType {
  /** the yardstick: the process variable with a fixed type the output writes — null for a new variable */
  expected: ExpectedType | null;
  /** the type of the source path — what a new process variable takes over; null with a conversion (`mapTo`) */
  source: ExpectedType | null;
  /** the source path, normalised (`composedClient.client`) — null if the source is no plain path */
  path: string | null;
  /** the source has another class than the declared process variable */
  issue: string | null;
  /** show the FEEL kind of the result: neither the source nor a conversion says more */
  showResult: boolean;
}

/**
 * The type of an output row. Its name is a process variable, not a field of the Out:
 * measured against that variable if it has a fixed type (`declared`: In, InitIn,
 * InConfig); otherwise the type comes from the source path (`= composedClient`), as the
 * process variables take it. `vars` is what the source may read (the result of the
 * step and the process variables). A conversion (`mapTo`) changes the type — no class check then.
 */
export function outputRowType(m: Pick<Mapping, 'name' | 'expression' | 'mapTo'>, vars: readonly VarNode[], declared: readonly VarNode[],
  types: TypeDef[] = [], model: Model | null = null): OutputRowType {
  const declaredVar = declared.find(v => v.name === m.name);
  const expected = declaredVar ? expectedOfNode(declaredVar, types, model) : null;
  const parsed = sourcePath(m.expression);
  // converted (`mapTo`): the variable gets the type of the conversion, which its own chip
  // shows — the type of the source is not what the variable takes over
  const node = parsed && !m.mapTo ? nodeOfPath(parsed, vars) : null;
  const source = node ? expectedOfNode(node, types, model) : null;
  const path = parsed?.join('.') ?? null;
  const issue = declaredVar && expected && source && otherClass(expected.label, source.label, model)
    ? `Die Quelle ist ${source.label}, die Prozessvariable «${m.name}» ist als ${expected.label} definiert (${declaredVar.source}).`
    : null;
  // the chip shows what the mapped value is (the source) — the declared variable stays the
  // yardstick of the check, but its own type is no finding about the value
  return { expected, source, path, issue, showResult: !source && !m.mapTo };
}

/**
 * The type of an output: if it reads a path from the result of the step
 * (`= debitCardDetail`, `= result.basicData`), the process variable has its
 * type with fields — otherwise it stays unknown.
 */
function outputNode(o: Mapping, results: () => VarNode[], b?: Builder): VarNode | null {
  const path = sourcePath(o.expression);
  if (!path) return null;
  const node = nodeOfPath(path, results());
  // converted into another type (`mapTo`): that type - a list stays a list
  if (o.mapTo && b) {
    return nodeOfField({
      id: '', name: o.name, type: o.mapTo, ...(o.mapToCase ? { enumCase: o.mapToCase } : {}),
      ...(node?.type === 'list' ? { collection: true } : {}), ...(node?.optional ? { optional: true } : {}),
    }, node?.source ?? '', b, 0, new Set());
  }
  return node;
}

/** Expected type of a target field — `null` if it is not known. */
export function expectedFor(f: Field | undefined, types: TypeDef[] = [], model: Model | null = null): ExpectedType | null {
  if (!f) return null;
  const idx = indexTypes(types, model);
  let accepts: FeelType[];
  let kind: ExpectedKind;
  let values: string[] | undefined;
  if (f.collection) { accepts = ['list']; kind = 'list'; }
  else if (f.map) { accepts = ['context']; kind = 'map'; }
  else if (isScalar(f.type)) { accepts = SCALAR_ACCEPTS[f.type] ?? [SCALAR_FEEL[f.type] ?? 'string']; kind = 'scalar'; }
  else {
    const own = idx.byId.get(f.type);
    const dom = idx.domainOf(f.type);
    const enumish = own?.kind === 'enum' || dom?.kind === 'enum';
    if ((own?.kind === 'enum' && !isAdt(own)) || (dom?.kind === 'enum' && !dom.cases?.length && !dom.fields?.length)) {
      accepts = ['string']; kind = 'enum';
      // a fixed case only allows its value, otherwise every case of the selection
      values = f.enumCase ? [caseName(f.enumCase)] : own ? (own.values ?? []).map(v => caseName(v.name)).filter(Boolean) : dom?.values?.map(caseName);
    }
    else if (dom?.kind === 'alias') return null;
    else { accepts = ['context']; kind = enumish ? 'enum' : 'class'; }
  }
  // if the value is missing, the default applies — null is then allowed
  if (f.optional || f.default?.trim()) accepts = [...accepts, 'nil'];
  const elements = f.collection ? expectedFor({ ...f, collection: false, optional: false, default: undefined }, types, model)?.accepts : undefined;
  return { accepts, label: fieldLabel(f, idx), kind, ...(values?.length ? { values } : {}), ...(elements?.length ? { elements } : {}) };
}

// ── Example values ───────────────────────────────────────────────────────────

const SAMPLE: Partial<Record<FeelType, unknown>> = {
  string: 'text', number: 1, boolean: true, date: '2024-01-31', 'date time': '2024-01-31T12:00:00', time: '12:00:00', duration: 'PT1M',
};

function sampleOf(n: VarNode): unknown {
  if (n.type === 'list') return [n.children?.length ? sampleContext(n.children) : 'text'];
  if (n.open) return {};
  if (n.type === 'context') return sampleContext(n.children ?? []);
  if (n.type === 'any') return 'text';
  return SAMPLE[n.type] ?? null;
}

/** A conversion (`number`, `date`, `time`, `date and time`, `duration`) that could not read the example of a text variable. */
function sampleNotParsed(message: string, body: string): boolean {
  const sample = JSON.stringify(SAMPLE.string);
  return message.includes(`'${sample}'`) && !body.includes(sample)
    && /expects a numeric string|is not a valid (?:date|date time|time|duration)\b/.test(message);
}

export function sampleContext(vars: VarNode[]): Record<string, unknown> {
  const ctx: Record<string, unknown> = {};
  for (const v of vars) ctx[v.name] = sampleOf(v);
  return ctx;
}

// ── Check ────────────────────────────────────────────────────────────────────

/**
 * Does a worker read the In of the step - and stop with a message if a required field is
 * missing? A service task (its worker, or the service orchestration before the call) and a call
 * activity (the init worker of the subprocess). Not a signal or a message (the payload goes as
 * it is), a user task or a decision.
 */
export const inputsCheckedByWorker = (step: Pick<Step, 'kind' | 'eventKind'>): boolean =>
  (step.kind === 'service' || step.kind === 'call') && !step.eventKind;

/**
 * An optional value on a required field of an **input** of a step a worker reads is no defect:
 * it stops with a message if the value is missing — the service orchestration before the call
 * (`… is missing`), a process worker when it reads its In. A note then, not a warning; a guard
 * (`if … != null then … else …`) only where there is a sensible substitute.
 */
export function optionalInputNote(issue: FeelIssue, field: string, step: Pick<Step, 'kind' | 'eventKind'>): FeelIssue | null {
  if (issue.code !== 'optional' || !inputsCheckedByWorker(step)) return null;
  return {
    ...issue,
    text: `«${issue.path}» kann fehlen — dann bricht der Schritt mit einer Meldung ab («${field}» ist Pflicht). Absichern nur, wenn es einen sinnvollen Ersatzwert gibt (\`if … != null then … else …\`).`,
  };
}

export const isFeel = (expression: string): boolean => expression.trimStart().startsWith('=');

export function feelType(value: unknown): FeelType {
  if (value === null || value === undefined) return 'nil';
  if (Array.isArray(value)) return 'list';
  if (value instanceof FeelDate) return 'date';
  if (value instanceof FeelDateTime) return 'date time';
  if (value instanceof FeelTime) return 'time';
  if (value instanceof FeelDuration) return 'duration';
  if (typeof value === 'object') return 'context';
  if (typeof value === 'function') return 'any';
  return typeof value as FeelType;
}

/** `client.address.` before a position → the path segments `client`, `address` */
function chainBefore(text: string, at: number): string[] | null {
  const m = /([A-Za-z_][\w]*(?:\s*\.\s*[A-Za-z_][\w]*)*)\s*\.\s*$/.exec(text.slice(0, at));
  return m ? m[1].replace(/\s/g, '').split('.') : null;
}

/** Is there a node on the path without known content (type unknown or Map)? */
function openOnPath(vars: VarNode[], chain: string[]): boolean {
  let pool = vars;
  for (const seg of chain) {
    const n = pool.find(v => v.name === seg);
    if (!n) return false;
    if (n.type === 'any' || n.open) return true;
    pool = n.children ?? [];
  }
  return false;
}

/**
 * The fields of the elements of the list that is filtered at this position
 * (`liste[ … hier … ]`) — null if they are not known: the list is
 * unknown, without type, open or without known fields.
 */
function filteredElements(body: string, at: number, vars: VarNode[]): VarNode[] | null {
  const code = body.slice(0, at).replace(/"(?:[^"\\]|\\.)*"/g, m => ' '.repeat(m.length));
  let depth = 0, open = -1;
  for (let i = code.length - 1; i >= 0; i--) {
    if (code[i] === ']') depth++;
    else if (code[i] === '[') { if (depth === 0) { open = i; break; } depth--; }
  }
  if (open < 0) return null;
  const m = /([A-Za-z_][\w]*(?:\s*\.\s*[A-Za-z_][\w]*)*)\s*$/.exec(code.slice(0, open));
  if (!m) return null;
  let pool = vars, node: VarNode | undefined;
  for (const seg of m[1].replace(/\s/g, '').split('.')) {
    node = pool.find(v => v.name === seg);
    if (!node) return null;
    if (node.type === 'any' || node.open) return null;
    pool = node.children ?? [];
  }
  return node?.type === 'list' && node.children?.length ? node.children : null;
}

/** Names in the expression that hit a variable without a known type. */
function touchesUnknown(body: string, vars: VarNode[]): boolean {
  const unknown = new Set(vars.filter(v => v.type === 'any').map(v => v.name));
  if (!unknown.size) return false;
  const code = body.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  for (const m of code.matchAll(/(?<![\w.])([A-Za-z_]\w*)/g)) if (unknown.has(m[1])) return true;
  return false;
}

/** Is the expression a bare path on which something may be missing? Then which segment. */
function optionalOnPath(body: string, vars: VarNode[]): { path: string; label: string } | null {
  if (!/^[A-Za-z_]\w*(\s*\.\s*[A-Za-z_]\w*)*$/.test(body)) return null;
  const chain = body.replace(/\s/g, '').split('.');
  let pool = vars;
  for (let i = 0; i < chain.length; i++) {
    const n = pool.find(v => v.name === chain[i]);
    if (!n) return null;
    if (n.optional) return { path: chain.slice(0, i + 1).join('.'), label: n.label };
    if (n.type === 'any' || n.open) return null;
    pool = n.children ?? [];
  }
  return null;
}

const quoted = (msg: string): string => /'([^']*)'/.exec(msg)?.[1] ?? '';

// Camunda functions that `feelin` does not know (the engine's Scala FEEL has them).
// They are in the evaluation context; the parser recognises the names with spaces
// there itself. `is defined` and `get or else` may point to unknown things —
// that is what they are for (see `guardedSpans`).
const CAMUNDA_FUNCTIONS: Record<string, unknown> = {
  'is defined': (v: unknown) => v !== undefined && v !== null,
  'get or else': (v: unknown, d: unknown) => v ?? d,
  trim: (s: unknown) => typeof s === 'string' ? s.trim() : null,
  'from json': (s: unknown) => { try { return typeof s === 'string' ? JSON.parse(s) : null; } catch { return null; } },
  'to json': (o: unknown) => JSON.stringify(o) ?? null,
};

// Names the engine sets in multi-instance activities: `loopCounter`
// and the element of the collection (name from the BPMN)

/** The multi-instance executions a step lies in — itself and its ancestors (subprocesses) */
export function multiInstanceScopes(steps: Step[] | undefined): Map<string, MultiInstanceSpec[]> {
  const out = new Map<string, MultiInstanceSpec[]>();
  const visit = (list: Step[] | undefined, inherited: MultiInstanceSpec[]) => {
    for (const s of list ?? []) {
      const own = s.multiInstance ? [...inherited, s.multiInstance] : inherited;
      out.set(s.id, own);
      // the children of a subprocess and the paths at gateways/errors lie in the same scope
      visit(s.children, own);
      for (const b of s.branches ?? []) visit(b.steps, inherited);
      for (const e of s.errors ?? []) visit(e.steps, inherited);
    }
  };
  visit(steps, []);
  return out;
}

/**
 * The variables added in a multi-instance execution: `loopCounter`
 * and the element of the collection. If the collection points to a list with known
 * fields, the element has these fields; otherwise its type stays open.
 */
export function withMultiInstance(vars: VarNode[], scopes: MultiInstanceSpec[] | undefined): VarNode[] {
  if (!scopes?.length) return vars;
  let out = [...vars];
  // what the engine sets in the instance hides a variable of the same name from outside —
  // an inner multi-instance the one of an outer
  const add = (n: VarNode) => { out = [n, ...out.filter(v => v.name !== n.name)]; };
  add({ name: 'loopCounter', type: 'number', label: 'Int', source: 'Mehrfachausführung', description: 'Nummer des aktuellen Durchlaufs, ab 1' });
  for (const mi of scopes) {
    const name = mi.element?.trim();
    // the collection of an inner one may read the element of an outer one
    if (name) add(elementNode(name, mi.collection ?? '', out));
  }
  return out;
}

/**
 * What a step writes into the process variables — its outputs with their type, the
 * `Out` of an own worker or user task, the result of a decision. Only what has a known
 * type: an unknown one does not replace a known one (it would only stop the check).
 */
function writesOf(s: Step, spec: ProcessSpec, model: Model | null, b: Builder): VarNode[] {
  const out: VarNode[] = [];
  const add = (n: VarNode) => { if (n.name && n.type !== 'any' && !out.some(v => v.name === n.name)) out.push(n); };
  let results: VarNode[] | null = null;
  const ofStep = () => (results ??= ownResults(s, spec, model, catalogEntry(s, model), b));
  for (const o of s.outputs ?? []) {
    if (o.disabled || !o.name) continue;
    const typed = outputNode(o, ofStep, b);
    if (typed) add({ ...typed, name: o.name, source: `Ausgabe von ${s.name || s.id}`, ...(o.description ? { description: o.description } : {}) });
  }
  const kind = stepInteractionKind(s, spec, model, false);
  if (kind === 'customTask' || kind === 'userTask') {
    const source = `Ergebnis von ${s.name || s.id}`;
    const ia = (spec.interactions ?? []).find(i => i.stepId === s.id);
    const own = ia?.outTypeId ? (spec.types ?? []).find(t => t.id === ia.outTypeId) : undefined;
    if (own) for (const f of own.fields ?? []) add({ ...nodeOfField(f, source, b, 0, new Set()), source });
    else {
      const dom = stepDomainMember(s, spec, model, 'Out');
      if (dom) for (const n of domainNode(dom, b, 0, new Set([domainRef(dom.id)])).children ?? []) add({ ...n, source });
    }
  }
  if (s.kind === 'rule' && s.resultVariable && !(spec.engine === 'c8' && (s.outputs ?? []).some(o => !o.disabled && o.name))) {
    for (const n of ownResults(s, spec, model, catalogEntry(s, model), b)) add(n);
  }
  for (const n of scriptResult(s, spec, b)) add(n);
  // a waiting message: its In arrives as variables - in Camunda 8 only what the outputs name, if it has any
  if (waitsForMessage(s) && !(spec.engine === 'c8' && (s.outputs ?? []).some(o => !o.disabled && o.name))) {
    for (const n of messagePayload(s, spec, model, b)) add(n);
  }
  return out;
}

/**
 * The variables a script task with an implementation sets - as a mapping its Out, in FEEL its
 * `resultVariable`, typed as its field (see scriptResultField).
 */
function scriptResult(s: Step, spec: ProcessSpec, b: Builder): VarNode[] {
  if (s.kind !== 'script') return [];
  const source = `Ergebnis von ${s.name || s.id}`;
  if (s.fieldMapping) return mappingOf(s.fieldMapping).out.filter(f => f.name.trim() && f.type).map(f => ({ ...nodeOfField(f, source, b, 0, new Set()), source }));
  const name = s.script?.trim() ? s.resultVariable?.trim() : undefined;
  if (!name) return [];
  const f = scriptResultField(s, spec);
  return [f ? { ...nodeOfField(f, source, b, 0, new Set()), source } : { name, type: 'any', label: '?', source }];
}

/** A field as a node of the variable tree, with its subfields - the result of a mapping. */
export function fieldVarNode(f: Field, spec: ProcessSpec, model: Model | null, source: string): VarNode {
  const b: Builder = { idx: indexTypes(spec.types ?? [], model), model };
  return nodeOfField(f, source, b, 0, new Set());
}

/** The In and Out of a mapping as nodes of the variable tree - the two sides of its panel. */
export function mappingVarNodes(stored: FieldMapping, spec: ProcessSpec, model: Model | null): { sources: VarNode[]; target: VarNode } {
  const m = mappingOf(stored);
  const b: Builder = { idx: indexTypes(spec.types ?? [], model), model };
  const nodes = (list: Field[], source: string) => list.filter(f => f.name.trim() && f.type).map(f => nodeOfField(f, source, b, 0, new Set()));
  return { sources: nodes(m.in, 'In'), target: { name: 'Out', type: 'context', label: 'Out', source: '', children: nodes(m.out, 'Out') } };
}

/**
 * The field a script task's result is: the field of the Out of its name (`clients: Seq[Client]`),
 * otherwise the type the step names (`resultType`, a list of it with `resultCollection`).
 */
export function scriptResultField(s: Step, spec: ProcessSpec): Field | null {
  const name = s.resultVariable?.trim();
  if (!name) return null;
  const out = (spec.types ?? []).find(t => t.processOut);
  const own = out?.kind === 'enum' ? undefined : (out?.fields ?? []).find(f => f.name === name);
  if (own) return own;
  return s.resultType ? { id: `r-${s.id}`, name, type: s.resultType, ...(s.resultCollection ? { collection: true } : {}) } : null;
}

/** What the step and the steps inside it write — inside a multi-instance they stay in the instance */
function writesInside(step: Step, spec: ProcessSpec, model: Model | null, b: Builder): VarNode[] {
  const out: VarNode[] = [];
  for (const s of [step, ...allSteps(step.children)]) for (const n of writesOf(s, spec, model, b)) if (!out.some(v => v.name === n.name)) out.push(n);
  return out;
}

/** The names set in the step and in the steps inside it — whatever their type */
export function namesWrittenInside(step: Step, spec: ProcessSpec, model: Model | null): Set<string> {
  const b: Builder = { idx: indexTypes(spec.types ?? [], model), model };
  const names = new Set<string>();
  for (const s of [step, ...allSteps(step.children)]) {
    for (const o of s.outputs ?? []) if (!o.disabled && o.name.trim()) names.add(o.name.trim());
    for (const v of s.outputVariables ?? []) names.add(v);
    if (s.kind === 'rule' && s.resultVariable) names.add(s.resultVariable);
    if (s.kind === 'script' && s.fieldMapping) {
      // as the worker sets them: named and typed (see mappingCall)
      for (const f of mappingOf(s.fieldMapping).out) if (f.name.trim() && f.type) names.add(f.name.trim());
    } else if (s.kind === 'script' && s.script?.trim() && s.resultVariable?.trim()) {
      names.add(s.resultVariable.trim());
    }
    const kind = stepInteractionKind(s, spec, model, false);
    if (kind === 'customTask' || kind === 'userTask') for (const n of ownResults(s, spec, model, catalogEntry(s, model), b)) names.add(n.name);
  }
  return names;
}

/**
 * The variables the entry of a result may read: those at the step, the element and
 * `loopCounter`, and what the step and the steps inside it write in the instance.
 */
export function miInsideVariables(step: Step, spec: ProcessSpec, model: Model | null, vars: VarNode[]): VarNode[] {
  const b: Builder = { idx: indexTypes(spec.types ?? [], model), model };
  return step.multiInstance ? withMultiInstance([...writesInside(step, spec, model, b), ...vars], [step.multiInstance]) : vars;
}

/**
 * The list of the results: `{aId: aId, bId: bId}` gives entries with the fields `aId`
 * and `bId` (typed where the value is a known variable or path), a single value the
 * entries of its type.
 */
export function resultListNode(name: string, element: string, inside: VarNode[], source: string): VarNode {
  const body = element.trim();
  const ctx = /^\{([\s\S]*)\}$/.exec(body);
  const typeOf = (expr: string): VarNode | undefined => collectionNode(expr.trim(), inside);
  if (ctx) {
    const entries: string[] = [];
    let depth = 0, from = 0;
    const inner = ctx[1];
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if ('{[('.includes(ch)) depth++;
      else if ('}])'.includes(ch)) depth--;
      else if (ch === ',' && depth === 0) { entries.push(inner.slice(from, i)); from = i + 1; }
    }
    entries.push(inner.slice(from));
    const children: VarNode[] = entries.map(e => /^\s*"?([A-Za-z_][\w ]*?)"?\s*:\s*([\s\S]+)$/.exec(e)).filter(Boolean).map(m => {
      const hit = typeOf(m![2]);
      return hit ? { ...hit, name: m![1].trim(), source } : { name: m![1].trim(), type: 'any' as FeelType, label: '?', source };
    });
    return { name, type: 'list', label: 'Seq[Ergebnis]', source, children };
  }
  const hit = typeOf(body);
  return hit
    ? { name, type: 'list', label: `Seq[${hit.label}]`, source, ...(hit.children?.length ? { children: hit.children } : {}) }
    : { name, type: 'list', label: 'Seq[?]', source };
}

/**
 * The process variables as they are **at** each step: what a step before it wrote
 * replaces what the process knew so far — the InitIn says `Seq[PrintDocument.In]`, a worker
 * before the step writes `Seq[ContentForPrinting]`: at the step it is the worker's. The
 * order is that of the flow (as the steps are listed); the step's own writes do not count
 * for itself.
 */
export function variablesByStep(spec: ProcessSpec, model: Model | null, base: VarNode[] = processVariables(spec, model)): Map<string, VarNode[]> {
  const b: Builder = { idx: indexTypes(spec.types ?? [], model), model };
  const out = new Map<string, VarNode[]>();
  let now = base;
  for (const s of allSteps(spec.steps)) {
    out.set(s.id, now);
    const writes = writesOf(s, spec, model, b);
    // a multi-instance with results: the list after it, its entries as the result reads them
    const result = s.multiInstance?.result;
    if (result?.collection?.trim() && result.element?.trim()) {
      const inside = withMultiInstance([...writesInside(s, spec, model, b), ...now], [s.multiInstance!]);
      writes.unshift(resultListNode(result.collection.trim(), result.element, inside, `Ergebnisse von ${s.name || s.id}`));
    }
    if (!writes.length) continue;
    const names = new Set(writes.map(w => w.name));
    now = [...now.map(v => (names.has(v.name) ? writes.find(w => w.name === v.name)! : v)), ...writes.filter(w => !now.some(v => v.name === w.name))];
  }
  return out;
}

/** The variable a collection path points to (`order.items`) — undefined for any other expression or an unknown path */
export function collectionNode(collection: string, vars: VarNode[]): VarNode | undefined {
  const coll = collection.trim();
  if (!/^[A-Za-z_]\w*(\s*\.\s*[A-Za-z_]\w*)*$/.test(coll)) return undefined;
  let pool = vars;
  let hit: VarNode | undefined;
  for (const seg of coll.replace(/\s/g, '').split('.')) { hit = pool.find(v => v.name === seg); if (!hit) return undefined; pool = hit.children ?? []; }
  return hit;
}

/**
 * The current element of a multi-instance: the element type of the collection
 * (`Seq[PrintContent]` → `PrintContent` with its fields, `Seq[String]` → text);
 * without a known list its type stays open.
 */
export function elementNode(name: string, collection: string, vars: VarNode[]): VarNode {
  const coll = collection.trim();
  const hit = collectionNode(coll, vars);
  const list = hit?.type === 'list' ? hit : null;
  const base = list ? typeShape(list.label).base : '';
  const scalar = list && !list.children?.length && isScalar(base) ? SCALAR_FEEL[base] ?? 'string' : null;
  const fields = list?.children?.length ? list.children : null;
  return {
    name, source: 'Mehrfachausführung',
    description: `Aktuelles Element von «${coll || 'Sammlung'}»${list ? ` (${list.label} · ${list.source})` : ''}`,
    type: fields ? 'context' : scalar ?? 'any',
    label: list && base && (fields || scalar) ? base : fields ? 'Element' : '?',
    ...(fields ? { children: fields } : {}),
  };
}

/**
 * Ranges in the expression where missing values are allowed: the argument of
 * `is defined(…)` and the first one of `get or else(…, …)`. What `feelin` reports there
 * as «nicht gefunden» is exactly the safeguard — no warning.
 */
function guardedSpans(body: string): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = [];
  const code = body.replace(/"(?:[^"\\]|\\.)*"/g, m => '"'.padEnd(m.length - 1, '_') + '"');
  for (const m of code.matchAll(/\b(is\s+defined|get\s+or\s+else)\s*\(/g)) {
    const from = m.index! + m[0].length;
    let depth = 1;
    let to = code.length;
    for (let i = from; i < code.length; i++) {
      const c = code[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') { if (--depth === 0) { to = i; break; } }
      else if (c === ',' && depth === 1 && /^get/.test(m[1])) { to = i; break; }
    }
    spans.push({ from, to });
  }
  return spans;
}

export interface FeelCheck {
  issues: FeelIssue[];
  /** Type of the result — null if it cannot be evaluated */
  result: FeelType | null;
}

/**
 * Check a mapping value. `vars` = the process variables; without them only
 * the syntax is checked (outputs point to the result of the service, not
 * to the process). `expected` = what the target field requires.
 */
/** A fixed text must be a value of the selection — for a fixed case exactly this one. */
function enumValueIssues(body: string, expected: ExpectedType | null): FeelIssue[] {
  const literal = /^"((?:[^"\\]|\\.)*)"$/.exec(body)?.[1];
  if (!expected?.values?.length || literal == null || expected.values.includes(literal)) return [];
  return [{
    level: 'error',
    text: expected.values.length === 1
      ? `«${expected.label}» hat nur den Wert «${expected.values[0]}».`
      : `«${literal}» ist kein Wert von ${expected.label} — erlaubt: ${expected.values.join(', ')}.`,
  }];
}

export function checkFeel(expression: string, vars: VarNode[] | null, expected: ExpectedType | null = null): FeelCheck {
  const source = expression.trimStart().slice(1).trim();
  // `feelin` does not know the notation `` `mein-name` ``: the name is replaced by
  // a placeholder that carries the same value in the context
  const aliases = new Map<string, string>();
  const parts = source.split(/("(?:[^"\\]|\\.)*")/);
  const body = parts.map((part, i) => i % 2 ? part : part.replace(/`([^`]+)`/g, (_, name: string) => {
    const alias = `__q${aliases.size}`;
    aliases.set(alias, name);
    return alias;
  })).join('').trim();
  const shown = (msg: string): string => msg.replace(/__q\d+/g, a => aliases.get(a) ?? a);
  if (aliases.size && vars) {
    vars = [...vars, ...[...aliases].flatMap(([alias, name]) => vars!.filter(v => v.name === name).map(v => ({ ...v, name: alias })))];
  }
  if (!body) return { issues: [{ level: 'error', text: 'Nach «=» fehlt der FEEL-Ausdruck.' }], result: null };
  // `liste[0]` is always null in FEEL — lists count from 1
  if (/\[\s*0\s*\]/.test(body.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) {
    return { issues: [{ level: 'error', text: 'Index [0] gibt es in FEEL nicht — Listen zählen ab 1, das erste Element ist [1].' }], result: null };
  }

  let value: unknown;
  let warnings: { type: string; message: string; position: { from: number; to: number } }[];
  try {
    const r = evaluate(body, { ...CAMUNDA_FUNCTIONS, ...(vars ? sampleContext(vars) : {}) });
    value = r.value;
    warnings = r.warnings;
  } catch (e) {
    if (e instanceof FeelSyntaxError) {
      const at = e.position?.from ?? 0;
      return { issues: [{ level: 'error', text: `Kein gültiges FEEL — Fehler an Position ${at + 1}${at >= body.length ? ' (Ausdruck unvollständig)' : ''}.` }], result: null };
    }
    return { issues: [{ level: 'error', text: `Kein gültiges FEEL: ${e instanceof Error ? e.message : String(e)}` }], result: null };
  }

  const issues: FeelIssue[] = [];
  if (!vars) return { issues: issues.length ? issues : enumValueIssues(body, expected), result: feelType(value) };

  const unknown = touchesUnknown(body, vars) || /\bfrom\s+json\s*\(/.test(body);
  const guarded = guardedSpans(body);
  // `if is defined(x) and x != null …` — the second `x` is guarded, even if it is missing
  const guardedNames = new Set([...body.matchAll(/\b(?:is\s+defined|get\s+or\s+else)\s*\(\s*([A-Za-z_]\w*)/g)].map(m => m[1]));
  let pathFailed = false;
  for (const w of warnings) {
    if (guarded.some(g => w.position.from >= g.from && w.position.to <= g.to)) continue;
    if (w.type === 'NO_VARIABLE_FOUND' && guardedNames.has(quoted(w.message))) { pathFailed = true; continue; }
    switch (w.type) {
      case 'NO_VARIABLE_FOUND': {
        const raw = quoted(w.message);
        const name = shown(raw);
        const re = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // feelin also reports names like «??»
        // feelin reports an unknown function first as a variable
        if (warnings.some(x => x.type === 'NO_FUNCTION_FOUND' && x.position.from === w.position.from)) {
          issues.push({ level: 'error', text: `Funktion «${name}» gibt es nicht.` });
        } else if (new RegExp(`\\b(?:for|some|every)\\s+${re}\\s+in\\b[^\\]]*\\[[^\\]]*(?<![\\w.])${re}\\s*\\.`).test(body)) {
          // `for i in items[i.active = true]` — the loop variable only applies after the `in`
          issues.push({ level: 'error', text: `«${name}» ist im Filter der Sammlung noch nicht gebunden — dort heisst das Element «item» (oder man schreibt das Feld direkt: «items[active = true]»).` });
        } else if (name === 'processInstanceKey' || name === 'processInstanceId') {
          // the own instance is always the context — in Camunda 7 too (the export makes it execution.processInstanceId)
          issues.push({ level: 'error', text: `Variable «${name}» ist nicht bekannt — die eigene Instanz ist «string(camunda.processInstance.key)» (${C7_LABEL}: execution.processInstanceId). Kommt sie von aussen (Start, Call Activity), im In aufnehmen.` });
        } else if (name === 'businessKey') {
          issues.push({ level: 'error', text: `Variable «businessKey» ist nicht bekannt — der Business Key der Instanz ist «camunda.processInstance.businessId» (${C7_LABEL}: execution.processBusinessKey). Kommt er von aussen (Start, Call Activity), im In aufnehmen.` });
        } else {
          // a field of a variable that holds an object (the result of a decision: `documentInfo.type`)
          const holder = vars.find(v => v.type === 'context' && v.children?.some(c => c.name === raw));
          issues.push({ level: 'error', text: holder
            ? `Variable «${name}» ist nicht bekannt — gemeint ist wohl das Feld von «${holder.name}»: «${holder.name}.${name}».`
            : `Variable «${name}» ist nicht bekannt — weder als Prozessvariable noch im Ergebnis.` });
        }
        pathFailed = true;
        break;
      }
      case 'NO_CONTEXT_ENTRY_FOUND':
      case 'NO_PROPERTY_FOUND': {
        const chain = chainBefore(body, w.position.from);
        // type unknown or Map — no verdict, not even about the result
        if (chain && openOnPath(vars, chain)) { pathFailed = true; break; }
        // `liste[item.feld = …]`: `item` is an element of the filtered list — if its
        // elements are not known (JSON, list without known fields), there is no verdict
        if (chain?.[0] === 'item') {
          const elements = filteredElements(body, w.position.from, vars);
          if (elements === null || openOnPath(elements, chain.slice(1))) { pathFailed = true; break; }
        }
        if (pathFailed && w.type === 'NO_PROPERTY_FOUND') break; // follow-up error on null
        const key = shown(quoted(w.message));
        const prefix = /([A-Za-z_][\w]*(?:\s*\.\s*[A-Za-z_][\w]*)*)\s*\.\s*$/.exec(body.slice(0, w.position.from))?.[1]?.replace(/\s/g, '');
        const text = prefix ? `Pfad «${shown(prefix)}.${key}» gibt es nicht — «${shown(prefix)}» hat kein Feld «${key}».` : `Feld «${key}» gibt es nicht.`;
        // the same path several times in the expression — reporting it once is enough
        if (!issues.some(i => i.text === text)) issues.push({ level: 'error', text });
        pathFailed = true;
        break;
      }
      case 'NO_FUNCTION_FOUND':
        break; // already reported via NO_VARIABLE_FOUND
      case 'INVALID_TYPE':
      case 'NOT_COMPARABLE':
      case 'INVALID_ARGUMENTS':
        if (unknown || pathFailed) break;
        // a text read as a number or a date (`number(body.id)`): what the text holds is not known - the
        // example of a variable is «text». No verdict, not even about the result; a text written out
        // (`number("abc")`) is still checked
        if (sampleNotParsed(w.message, body)) { pathFailed = true; break; }
        issues.push({ level: 'error', text: `Typen passen nicht zusammen: ${shown(w.message)}` });
        break;
      default:
        issues.push({ level: 'warn', text: shown(w.message) });
    }
  }

  const result = feelType(value);
  // An optional value (without default) on a required field: the example values
  // are never null, hence here on the path itself — `= client.address.zip`
  if (!issues.length && expected && !expected.accepts.includes('nil') && !unknown && !pathFailed) {
    const opt = optionalOnPath(body, vars);
    if (opt) {
      issues.push({
        level: 'warn', code: 'optional', path: opt.path,
        text: `«${opt.path}» ist optional (${opt.label}) — «${expected.label}» verlangt aber einen Wert. Vorgabe setzen oder absichern (\`if … != null then … else …\`).`,
      });
    }
  }
  // the elements of a list: a list in a list of objects (`[persons, companies]` for `Seq[Client]`) - only
  // what the samples say for sure: a list or an object (a list of unknown elements has texts)
  if (!issues.length && expected?.elements && Array.isArray(value) && !unknown && !pathFailed) {
    const wrong = (value as unknown[]).map(feelType).find(t => (t === 'list' || t === 'context') && !expected.elements!.includes(t));
    if (wrong) {
      issues.push({
        level: 'error',
        text: `Die Elemente sind ${wrong === 'list' ? 'Listen' : 'Objekte'}, ${expected.label} erwartet ${expected.elements.map(t => FEEL_TYPE_LABEL[t]).join(' oder ')}${wrong === 'list' ? ' - Listen aneinanderhängen mit concatenate(a, b) oder flatten([a, b])' : ''}.`,
      });
    }
  }
  if (!issues.length && expected && !unknown && !pathFailed) {
    if (!expected.accepts.includes(result)) {
      const soll = expected.accepts.filter(t => t !== 'nil').map(t => FEEL_TYPE_LABEL[t]).join(' oder ');
      issues.push({
        level: result === 'nil' ? 'warn' : 'error',
        text: result === 'nil'
          ? `Ergebnis ist null — das Feld «${expected.label}» ist aber nicht optional.`
          : `Ergebnis ist ${FEEL_TYPE_LABEL[result]}, das Feld erwartet ${soll} (${expected.label}).`,
      });
    }
  }
  if (!issues.length) issues.push(...enumValueIssues(body, expected));
  return { issues, result: unknown || pathFailed ? null : result };
}

// ── Completion ───────────────────────────────────────────────────────────────

export interface Completion {
  /** what is inserted */
  insert: string;
  /** Variable or field — missing for functions and keywords */
  node?: VarNode;
  /** Function or keyword with explanation */
  doc?: FeelDoc;
  /** full path for display */
  path: string;
  /** Characters the cursor jumps back after inserting (into the parenthesis) */
  back?: number;
  /** a value of a simple enum — the variable it is compared with */
  enumOf?: VarNode;
}

export interface CompletionResult {
  from: number;
  to: number;
  items: Completion[];
  /** the values of an enum after `=`: shown before anything is typed */
  values?: boolean;
}

/** The variable or field of a path — `client.kind` in the tree. */
function nodeAt(path: string, vars: VarNode[]): VarNode | undefined {
  let pool = vars;
  let hit: VarNode | undefined;
  for (const seg of path.split('.')) {
    hit = pool.find(v => v.name === seg);
    if (!hit) return undefined;
    pool = hit.children ?? [];
  }
  return hit;
}

/**
 * After a comparison with a simple enum (`clientMainType = Per|`, `kind != "|`): its values as
 * FEEL strings. Typed is a part of a value — or of the name of the enum (`ClientMainT`): all.
 */
function enumValues(text: string, cursor: number, vars: VarNode[]): CompletionResult | null {
  const before = text.slice(0, cursor);
  const m = /([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*(?:!=|=)\s*("?)([\w-]*)$/.exec(before);
  if (!m || m.index <= text.indexOf('=')) return null;
  const [, path, quote, partial] = m;
  const node = nodeAt(path, vars);
  if (!node?.values?.length) return null;
  const needle = partial.toLowerCase();
  const typeName = node.label.replace(/^Option\[|\]$/g, '').toLowerCase();
  const all = !needle || typeName.startsWith(needle);
  const values = all ? node.values : [
    ...node.values.filter(v => v.toLowerCase().startsWith(needle)),
    ...node.values.filter(v => !v.toLowerCase().startsWith(needle) && v.toLowerCase().includes(needle)),
  ];
  if (!values.length) return null;
  const from = cursor - partial.length - quote.length;
  // a closing quote already there (typed `""`) is replaced too
  const to = quote && text[cursor] === '"' ? cursor + 1 : cursor;
  return { from, to, values: true, items: values.map(v => ({ insert: `"${v}"`, path: `"${v}"`, enumOf: node })) };
}

/**
 * Suggestions for the path under the cursor: `client.addr|` → the fields of
 * `client` that start with `addr`. Outside a FEEL expression (no
 * `=`) or inside a string there are none.
 */
export function completions(text: string, cursor: number, vars: VarNode[]): CompletionResult | null {
  if (!isFeel(text)) return null;
  const eq = text.indexOf('=');
  if (cursor <= eq) return null;
  const values = enumValues(text, cursor, vars);
  if (values) return values;
  const before = text.slice(0, cursor);
  // inside a string? (odd number of quotes before)
  if ((before.slice(eq + 1).match(/"/g)?.length ?? 0) % 2 === 1) return null;
  // a segment may be indexed (`renters[1].address.`): the fields of a list are those of its elements
  const m = /((?:[A-Za-z_]\w*(?:\[[^[\]]*\])*\.)+)?([A-Za-z_][\w]*)?$/.exec(before);
  if (!m) return null;
  const [, chain, partial = ''] = m;
  // after `=` without a token: only if not in the middle of something else (e.g. `1|`)
  if (!chain && !partial && /[\w"\])]$/.test(before)) return null;
  // do not complete keywords and function calls
  if (!chain && partial && /^(if|then|else|for|in|return|and|or|not|null|true|false|some|every|satisfies|between|function|instance|of)$/.test(partial)) return null;

  let pool: VarNode[] = vars;
  if (chain) {
    for (const part of chain.slice(0, -1).split('.')) {
      const seg = part.replace(/\[.*$/, '');
      const hit = pool.find(v => v.name === seg);
      if (!hit) return null;
      if (hit.type === 'any' || hit.open) return null;
      pool = hit.children ?? [];
    }
  }
  const needle = partial.toLowerCase();
  const items: Completion[] = pool
    .filter(v => v.name.toLowerCase().startsWith(needle) && v.name !== partial)
    .concat(needle ? pool.filter(v => !v.name.toLowerCase().startsWith(needle) && v.name.toLowerCase().includes(needle)) : [])
    .map(node => ({ insert: node.name, node, path: `${chain ?? ''}${node.name}` }));

  // Functions and keywords: only outside a path and only from the
  // first letter on. Names of several words (`upper case`) are recognised
  // even when the first word is already typed: what counts is the longest end
  // of the typed text with which a name begins.
  let from = cursor - partial.length;
  if (!chain && partial) {
    const words = /((?:[A-Za-z_]\w*\s+){0,3}[A-Za-z_]\w*)$/.exec(before)?.[1]?.split(/\s+/) ?? [partial];
    let typed = partial;
    for (let n = words.length; n >= 1; n--) {
      const t = words.slice(-n).join(' ').toLowerCase();
      if (FEEL_DOCS.some(d => d.name.startsWith(t))) { typed = words.slice(-n).join(' '); break; }
    }
    const t = typed.toLowerCase();
    // a function already named the same stays — `string` next to `string join`
    const docs = FEEL_DOCS.filter(d => d.name.startsWith(t) && (d.name !== typed || d.kind === 'function'));
    // several words typed: only functions fit, no variables
    if (docs.length && typed !== partial) { from = cursor - typed.length; items.length = 0; }
    items.push(...docs.map(doc => ({ insert: doc.insert, doc, path: doc.name, back: doc.back })));
  }
  if (!items.length) return null;
  return { from, to: cursor, items };
}

// ── Colouring ────────────────────────────────────────────────────────────────

export type FeelTokenKind = 'variable' | 'string' | 'feel' | 'comment' | 'plain';
export interface FeelToken { text: string; kind: FeelTokenKind }

const DOC_NAMES = FEEL_DOCS.map(d => d.name).sort((a, b) => b.length - a.length);
const DOC_KIND = new Map(FEEL_DOCS.map(d => [d.name, d.kind]));

/**
 * Split the expression into pieces that the input field colours: strings
 * (green), variables and their paths (blue), FEEL itself — functions and
 * keywords — (violet). Everything else stays as it is.
 */
export function tokenizeFeel(text: string, vars: VarNode[]): FeelToken[] {
  const names = new Set(vars.map(v => v.name));
  const out: FeelToken[] = [];
  const push = (t: string, kind: FeelTokenKind) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += t; else out.push({ text: t, kind });
  };
  let i = 0;
  let afterDot = false;
  while (i < text.length) {
    const rest = text.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^"(?:[^"\\]|\\.)*"?/.exec(rest))) { push(m[0], 'string'); i += m[0].length; afterDot = false; continue; }
    if ((m = /^(?:\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))/.exec(rest))) { push(m[0], 'comment'); i += m[0].length; continue; }
    if ((m = /^`[^`]*`?/.exec(rest))) { push(m[0], names.has(m[0].replace(/`/g, '')) || afterDot ? 'variable' : 'plain'); i += m[0].length; afterDot = false; continue; }
    if ((m = /^[A-Za-z_]\w*/.exec(rest))) {
      const word = m[0];
      const prev = text[i - 1];
      const inPath = afterDot;
      // function words and keywords, also with spaces in the name (`upper case`)
      const doc = inPath || (prev && /[\w]/.test(prev)) ? undefined
        : DOC_NAMES.find(n => n.startsWith(word) && rest.startsWith(n) && !/\w/.test(rest[n.length] ?? ' '));
      const call = /^\s*\(/.test(rest.slice((doc ?? word).length));
      if (doc && (call || DOC_KIND.get(doc) === 'keyword' || !names.has(doc))) {
        push(doc, 'feel'); i += doc.length; afterDot = false; continue;
      }
      push(word, inPath || names.has(word) ? 'variable' : 'plain');
      i += word.length; afterDot = false; continue;
    }
    if (rest[0] === '.' && text[i + 1] !== '.' && /[\w`]/.test(text[i - 1] ?? '')) { push('.', 'plain'); i++; afterDot = true; continue; }
    push(rest[0], 'plain'); i++;
    if (!/\s/.test(rest[0])) afterDot = false;
  }
  return out;
}

/**
 * The variables a FEEL expression accesses — the first name part
 * of a path (`consultant.name` → `consultant`), in order of
 * appearance. Not included: text in quotes, function names
 * (`upper case(x)`), path parts after the dot, keywords and the
 * loop variables of `for`/`some`/`every`. Also applies to expressions with
 * `if … then … else`, filters (`items[price > 1]`) and contexts.
 */
export function referencedVariables(expression: string): string[] {
  if (!isFeel(expression)) return [];
  const names: string[] = [];
  // replace text with whitespace, keep the `name` notation in backticks as names
  const quoted: string[] = [];
  const code = expression.trimStart().slice(1)
    .replace(/"(?:[^"\\]|\\.)*"/g, ' ')
    .replace(/`([^`]+)`/g, (_, n: string) => ` __bq${quoted.push(n) - 1} `);
  const bound = new Set<string>();
  for (const m of code.matchAll(/\b(?:for|some|every)\s+([A-Za-z_][\w]*)\s+in\b/g)) bound.add(m[1]);
  for (const m of code.matchAll(/,\s*([A-Za-z_][\w]*)\s+in\b/g)) bound.add(m[1]);
  // keys of a context (`{ a: x }`) are not variables — by their place: in `{aId: aId}` the value is one
  const keys = new Set<number>();
  for (const m of code.matchAll(/[{,]\s*([A-Za-z_][\w]*)\s*:/g)) keys.add(m.index! + m[0].indexOf(m[1]));
  for (const m of code.matchAll(/(?<![\w.])([A-Za-z_][\w]*)(?![\w])/g)) {
    const name = m[1].replace(/^__bq(\d+)$/, (_, i: string) => quoted[+i]);
    const rest = code.slice(m.index! + name.length);
    if (FEEL_WORDS.has(name) || bound.has(m[1]) || keys.has(m.index!)) continue;
    if (/^\s*\(/.test(rest)) continue;                     // function call
    if (/^\s+[A-Za-z_]/.test(rest) && !/^\s+(?:in|and|or|then|else|return|satisfies|instance|between|of)\b/.test(rest)) continue; // part of a function name with spaces
    if (!names.includes(name)) names.push(name);
  }
  return names;
}
