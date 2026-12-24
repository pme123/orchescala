// Data model → Orchescala domain (Scala 3).
//
// Generates exactly the idioms found in the globex projects:
//
//   case class In(@description("…") feld: Option[String] = None)
//   object In:
//     given ApiSchema[In]  = deriveApiSchema
//     given InOutCodec[In] = deriveInOutCodec
//     lazy val example        = In(…)
//     lazy val exampleMinimal = example.copy(optionalesFeld = None, …)
//   end In
//
// The `In` belongs in the process object, the other types each in their own
// file under `schema/`. The generator deliberately does **not** create
// `InConfig` and `InitIn` — those are implementation details.

import { evaluate, FeelDate, FeelDateTime, FeelDuration } from 'feelin';
import type { DomainDefault, EnumValue, Field, Interaction, Model, ProcessSpec, TypeDef } from './types.ts';
import { INTERACTION_META, SCALA_TYPES, isAdt } from './types.ts';
import { interactionOrigin, loopSettings, mockableSteps } from './interactions.ts';
import { DOMAIN_PREFIX, deriveObject, objectOf } from './serviceTypes.ts';
import { allSteps, blockIndex, blockStart, mockFieldOf } from './bpmn.ts';
import { caseName, importedPath, importName, isFixedCaseDefault, startsWithWrapper, typeAliasKey, typeShape } from './scalaTypes.ts';
import { seesPackage, visibleRoots } from './projectConf.ts';
import {
  domainNameOf, domainTypeOf, parseDomainRef, parseServiceRef, serviceTypeOf,
  type ServiceType,
} from './serviceTypes.ts';
import type { DomainType } from './types.ts';
import { catalogClasses } from './catalogClasses.ts';
import { constraintFor, emptyRange, holds, INT, LONG, numberWithin, plainNumber, swissIbanBank, wrongBound } from './constraints.ts';
import { caseType, feelToScala as mappingToScala, forTarget, leastOfList, type ScalaVar } from './services/feelScala.ts';

const isScalar = (t: string): boolean => (SCALA_TYPES as readonly string[]).includes(t);

/** Number-like? Determines which constraints and examples fit. */
export const isNumeric = (t: string): boolean =>
  ['Int', 'Long', 'Double', 'BigDecimal'].includes(t);

/**
 * Which kind of constraint fits this type — `null` means: none at all.
 * `Boolean` and the date types carry no refinement; `Iban` and
 * `Iso8601Duration` are strings and behave like `String`.
 */
export function constraintKind(t: string): 'text' | 'zahl' | null {
  if (isNumeric(t)) return 'zahl';
  if (['String', 'Iban', 'Iso8601Duration'].includes(t)) return 'text';
  return null;
}

export interface TypeIndex {
  byId: Map<string, TypeDef>;
  /** Name of the type — scalar, custom or service object */
  nameOf: (typeRef: string) => string;
  /** Service object behind an `svc:` reference */
  serviceOf: (typeRef: string) => ServiceType | null;
  /** Catalog type behind a `dom:` reference */
  domainOf: (typeRef: string) => DomainType | null;
  /** Example value from the domain for the field (`clientKey` → `defaultClientKey`) — only with a matching type */
  /** `asText`: the default has another type, the field is a `String` — `defaultClientKey.toString` */
  defaultOf: (f: Field) => (DomainDefault & { asText?: boolean }) | null;
  /** Classes of the data model that already exist in another domain — per TypeDef id (see `referencedClass`) */
  referenced: Map<string, DomainType>;
  /** The classes in the companion of a class — per id of that class (see `nestedIn`), built once */
  nested: Map<string, NestedAt[]>;
  /** Inside a companion (see `scopedTo`): the whole path of a class that has a shorter name there */
  pathOf?: Map<string, string>;
  /** Package of the own project (`acme.product`) */
  home: string;
  /** Package of the process (`acme.product.domain.lilaSet.v2`) — empty if unknown */
  ownPkg: string;
  /** An example value of the domain by name (`defaultValidUntil`) — with the same precedence as `defaultOf` */
  defaultNamed: (name: string) => DomainDefault | null;
  /** Object and package of a service or process — from the catalog, otherwise derived (`objectOf`) */
  objectOf: (ref: string) => { object: string; pkg: string; uncertain: boolean };
  /**
   * The field may be missing: `Option[…]`, or a union alias that can be `None` (`noneAlias`,
   * `type ReceivingSystems = Option[String] | Seq[X]`) — the alias stays the type, but
   * `exampleMinimal` sets it to `None` too.
   */
  mayBeMissing: (f: Field) => boolean;
}

/** A custom class of the data model (`schema/`) — not the In / Out of the process or of an interaction. */
const isSchemaClass = (t: TypeDef) => !t.root && !t.processOut && !t.initIn && !t.inConfig && !t.interactionId && !t.inProcessObject;

/**
 * A class of the data model that **already exists** in the domain — by its
 * name in the catalog (classes, enums, aliases; not the In / Out of an object).
 * Only new classes and the free-standing ones of the own process belong in
 * the data model; everything else is referenced — imported, not exported:
 * - defined in an object of the own process (`ResolveTimerDueDateWithOverwrite.DueDateSpec`,
 *   `OrderCard.CustomProcessStatus`) — the export would write it a second time as `schema/`
 * - in exactly one other package; with several, one in the same project wins
 *   (`PoaResult` → `acme.product.domain.loadPoas.v1.schema`). If several remain: new, to be checked.
 */
export function referencedClass(t: TypeDef, model: Model | null, ownPkg: string): { type?: DomainType; ambiguous?: string[] } {
  if (!isSchemaClass(t) || !t.name?.trim()) return {};
  // imported from the domain of this process (free in the package or in schema/) —
  // an older catalog that still lists it in an object changes nothing about that
  if (t.domainId && (t.domainId === `${ownPkg}.${t.name}` || t.domainId === `${ownPkg}.schema.${t.name}`)) return {};
  const inOwn = (d: DomainType) => d.pkg === ownPkg || d.pkg.startsWith(`${ownPkg}.`);
  const hits = (model?.domainTypes ?? []).filter(d => !d.collection &&
    (d.kind === 'case' || d.kind === 'enum' || d.kind === 'alias') &&
    (d.owner ? d.name === `${d.owner}.${t.name}` : d.name === t.name));
  if (hits.some(d => inOwn(d) && !d.owner)) return {};
  // in the own process object (`OrderCard.CustomProcessStatus`): belongs to the specification
  if (hits.some(d => inOwn(d) && d.owner && d.processName)) return {};
  const nestedOwn = hits.find(d => inOwn(d) && d.owner);
  if (nestedOwn) return { type: nestedOwn };
  const foreign = [...new Map(hits.filter(d => !inOwn(d)).map(d => [d.pkg, d] as [string, DomainType])).values()];
  const stem = ownPkg.replace(/\.domain\..*$/, '.domain');
  const sameProject = foreign.filter(d => d.pkg.startsWith(`${stem}.`));
  const pick = sameProject.length === 1 ? sameProject[0] : foreign.length === 1 ? foreign[0] : undefined;
  if (pick) return { type: pick };
  return foreign.length ? { ambiguous: foreign.map(d => d.pkg).sort() } : {};
}

/**
 * Where the originals of copied classes live in the domain — per class the domain IDs it
 * may have: the one the import took it from, the class of another domain it refers to
 * (see `referencedClass`), and its name in each package of the source (`pkgs`, also in
 * their `schema`). A paste refers to the first one the target has instead of copying it.
 */
export function classOrigins(types: TypeDef[], model: Model | null, pkgs: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of types) {
    if (t.interactionId || !t.name?.trim()) continue;
    const ids = [
      t.domainId,
      ...pkgs.map(p => referencedClass(t, model, p).type?.id),
      ...pkgs.flatMap(p => [`${p}.schema.${t.name}`, `${p}.${t.name}`]),
    ].filter((x): x is string => !!x);
    if (ids.length) out[t.id] = [...new Set(ids)];
  }
  return out;
}

/**
 * Is the class in the own process object (`OrderCard.CustomProcessStatus`)?
 * According to the import (`inProcessObject`) or according to the domain — then the
 * export writes it there and not to `schema/`.
 */
export function inProcessObject(t: TypeDef, model: Model | null, ownPkg: string): boolean {
  if (t.inProcessObject) return true;
  if (!isSchemaClass({ ...t, inProcessObject: false }) || !t.name?.trim()) return false;
  return (model?.domainTypes ?? []).some(d => !!d.owner && !!d.processName && d.pkg === ownPkg
    && (d.kind === 'case' || d.kind === 'enum') && d.name === `${d.owner}.${t.name}`);
}

/**
 * Packages every project sees without an import — the same as in the `-Yimports`
 * of the helper: `orchescala.domain` and the company library `<firma>.orchescala.domain`.
 */
export const isAutoImported = (pkg: string): boolean => pkg === 'orchescala.domain' || /^\w+\.orchescala\.domain$/.test(pkg);

const typeKey = (t: string): string => {
  const clean = t.replace(/\s+/g, ' ').trim();
  // `acme.orchescala.domain.Iban` → `Iban`; composite types stay as they are
  return /^[\w.]+$/.test(clean) ? clean.split('.').pop()! : clean;
};

/**
 * @param home package of the own project (`acme.product`) — for example values
 *             with the same name, the own project comes first, then the company library.
 */
export function indexTypes(types: TypeDef[] = [], model: Model | null = null, home = '', ownPkg?: string): TypeIndex {
  const byId = new Map(types.map(t => [t.id, t]));
  // with the own package: the classes of other domains — imported, not created
  const referenced = new Map<string, DomainType>();
  if (ownPkg) for (const t of types) {
    const ref = referencedClass(t, model, ownPkg).type;
    if (ref) referenced.set(t.id, ref);
  }
  const serviceOf = (ref: string) => serviceTypeOf(ref, model);
  const domainOf = (ref: string) => domainTypeOf(ref, model);
  const nameOf = (ref: string): string => {
    if (isScalar(ref)) return ref;
    // A catalog type stays readable even without a loaded catalog
    if (parseDomainRef(ref)) return domainOf(ref)?.name ?? domainNameOf(ref);
    const svc = serviceOf(ref);
    if (svc) return svc.name;
    // a referenced class is named as in the catalog — `ResolveTimerDueDateWithOverwrite.DueDateSpec`
    return referenced.get(ref)?.name ?? byId.get(ref)?.name ?? ref;
  };
  // Precedence: own project, company library, orchescala, then the order of the catalog - the more
  // specific one overrides (in Scala too: the project's value or its import shadows the `-Yimports`).
  // With a project, only what its code sees: the own project and its dependencies
  // (`PROJECT.conf`, transitively) — a default from elsewhere would be an import that does not compile.
  const rank = (d: DomainDefault) => (home && (d.pkg === home || d.pkg.startsWith(`${home}.`)) ? 0
    : /^\w+\.orchescala\.domain$/.test(d.pkg) ? 1 : isAutoImported(d.pkg) ? 2 : 3);
  const roots = home ? visibleRoots(model, home) : null;
  const ranked = (model?.domainDefaults ?? [])
    .filter(d => !roots || isAutoImported(d.pkg) || seesPackage(model, roots, d.pkg))
    .map((d, i) => ({ d, i })).sort((a, b) => rank(a.d) - rank(b.d) || a.i - b.i).map(x => x.d);
  const defaults = ranked.filter(d => d.type);
  const defaultOf = (f: Field): (DomainDefault & { asText?: boolean }) | null => {
    if (!f.name?.trim() || f.enumCase) return null;
    const name = `default${f.name.charAt(0).toUpperCase()}${f.name.slice(1)}`;
    const wanted = typeKey(f.constraint?.trim() ? `${nameOf(f.type)} :| ${f.constraint.trim()}` : nameOf(f.type));
    // a default typed with the alias of the field (`defaultObjective: InvestmentObjective`) fits too
    const alias = typeAliasOf(f)?.name;
    const exact = defaults.find(d => d.name === name && (typeKey(d.type!) === wanted || (!!alias && typeKey(d.type!) === typeKey(alias))));
    if (exact) return exact;
    // a text field and a default of another simple type (`defaultClientKey: Long`): as its text
    const asText = wanted === 'String' ? defaults.find(d => d.name === name && isScalar(d.type!)) : undefined;
    return asText ? { ...asText, asText: true } : null;
  };
  return {
    byId,
    serviceOf,
    domainOf,
    defaultOf,
    nameOf,
    referenced,
    nested: nestedIndex(types),
    objectOf: (ref: string) => objectOf(ref, model),
    defaultNamed: (name: string) => ranked.find(d => d.name === name) ?? null,
    home,
    ownPkg: ownPkg ?? '',
    // `noneAlias` only while the field still has that alias as its type — by its name or as the
    // catalog reference the app makes of it once the catalog knows it (`healLooseTypes`:
    // `dom:<pkg>.SendEvent.In.Rs`)
    mayBeMissing: (f: Field) => !!f.optional || (!!f.noneAlias && !f.collection && !f.map &&
      f.noneAlias === (parseDomainRef(f.type) ? domainNameOf(f.type) : f.type)),
  };
}

// ── Default ──────────────────────────────────────────────────────────────────
//
// The default of a field is FEEL if it starts with «=» — as everywhere in
// Orch Spec. On export it is evaluated and written to Scala according to the
// type of the field:
//
//   Seq[Int]            = [90, 110, 140]          → Seq(90, 110, 140)
//   Option[String]      = "CH"                    → Some("CH")
//   Long / BigDecimal   = 3                       → 3L / BigDecimal("3")
//   LocalDate           = date("2026-01-01")      → LocalDate.parse("2026-01-01")
//   Sprache (enum)      = "de"                    → Sprache.de
//   Adresse (class)     = {ort: "Bern"}           → Adresse(ort = "Bern", …)
//   Map[String, Int]    = {a: 1}                  → Map("a" -> 1)
//
// Without «=» the default stays what it was: a Scala expression, verbatim.

type FieldShape = Pick<Field, 'type' | 'optional' | 'collection' | 'map' | 'enumCase' | 'constraint' | 'listConstraint'>;

class DefaultError extends Error {}

const isContext = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
  && !(v instanceof FeelDate) && !(v instanceof FeelDateTime) && !(v instanceof FeelDuration);
/** An identifier as written in Scala — in backticks if it is reserved or no plain name (see scalaName) */
const scalaIdent = (name: string) => scalaName(name);
const scalaString = (v: string) => JSON.stringify(v);

/**
 * A pure path in FEEL (`clientKeyDescr`, `processLabels.de`): FEEL does not know
 * the value, Scala does — it stays a reference. So the same rule applies
 * to default, example and description, without a list of exceptions.
 */
const FEEL_PATH = /^(?!(?:true|false|null)$)[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;

/** The default as a Scala expression — or why that is not possible. Without a default: `{ scala: null }`. */
export function scalaDefault(f: Field, idx: TypeIndex): { scala: string | null; issue?: string } {
  const d = f.default?.trim();
  if (!d) return { scala: null };
  if (!d.startsWith('=')) return { scala: d };
  const body = d.slice(1).trim();
  if (!body) return { scala: null, issue: 'Nach «=» fehlt der FEEL-Ausdruck.' };
  if (FEEL_PATH.test(body)) return { scala: wrapExample(f, refinedReference(f, body, idx)) };
  let value: unknown;
  try {
    value = evaluate(body, {}).value;
  } catch {
    return { scala: null, issue: `Vorgabe «${d}» ist kein gültiges FEEL.` };
  }
  try {
    return { scala: feelToScala(value, f, idx) };
  } catch (e) {
    return { scala: null, issue: `Vorgabe «${d}»: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * ` = …` for the parameter list. A default that cannot be translated is not
 * taken over: `???` with a TODO containing the FEEL expression — the
 * project compiles, and the spot can be found. As a block comment because
 * the comma for the next field follows after it.
 */
function defaultClause(f: Field, idx: TypeIndex): string {
  const r = scalaDefault(f, idx);
  if (r.scala != null) return ` = ${r.scala}`;
  return r.issue ? ` = ??? /* TODO ${r.issue.replace(/\*\//g, '* /')} */` : '';
}

function feelToScala(v: unknown, f: FieldShape, idx: TypeIndex): string {
  if (v === null || v === undefined) {
    if (f.optional) return 'None';
    throw new DefaultError('null geht nur bei einem optionalen Feld.');
  }
  if (f.optional) return `Some(${feelToScala(v, { ...f, optional: false }, idx)})`;
  if (f.collection) {
    if (!Array.isArray(v)) throw new DefaultError('erwartet eine Liste, z. B. [1, 2].');
    const seq = v.length ? `Seq(${v.map(x => feelToScala(x, { ...f, collection: false }, idx)).join(', ')})` : 'Seq.empty';
    return refinedList(f, seq);
  }
  if (f.map) {
    if (!isContext(v)) throw new DefaultError('erwartet einen Kontext, z. B. {schluessel: 1}.');
    const entries = Object.entries(v).map(([k, x]) => `${scalaString(k)} -> ${feelToScala(x, { ...f, map: false }, idx)}`);
    return entries.length ? `Map(${entries.join(', ')})` : 'Map.empty';
  }
  return singleToScala(v, f, idx);
}

function singleToScala(v: unknown, f: FieldShape, idx: TypeIndex): string {
  const type = f.type;
  const number = (what: string): number => {
    if (typeof v !== 'number') throw new DefaultError(`erwartet ${what}.`);
    return v;
  };
  if (isScalar(type)) {
    switch (type) {
      case 'String':
      case 'Iban':
        if (typeof v !== 'string') throw new DefaultError('erwartet einen Text in Anführungszeichen.');
        return scalaString(v);
      case 'Iso8601Duration':
        if (v instanceof FeelDuration || typeof v === 'string') return scalaString(String(v));
        throw new DefaultError('erwartet eine Dauer, z. B. duration("PT1M") oder "PT1M".');
      case 'Boolean':
        if (typeof v !== 'boolean') throw new DefaultError('erwartet true oder false.');
        return String(v);
      case 'Int': {
        const n = number('eine ganze Zahl');
        if (!Number.isInteger(n)) throw new DefaultError('erwartet eine ganze Zahl.');
        return String(n);
      }
      case 'Long': {
        const n = number('eine ganze Zahl');
        if (!Number.isInteger(n)) throw new DefaultError('erwartet eine ganze Zahl.');
        return `${n}L`;
      }
      case 'Double': {
        const n = number('eine Zahl');
        return Number.isInteger(n) ? `${n}.0` : String(n);
      }
      case 'BigDecimal':
        return f.constraint?.trim() ? refinedBigDecimal(String(number('eine Zahl'))) : `BigDecimal(${scalaString(String(number('eine Zahl')))})`;
      case 'LocalDate':
        if (v instanceof FeelDate || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))) return `LocalDate.parse(${scalaString(String(v))})`;
        throw new DefaultError('erwartet ein Datum, z. B. date("2026-01-01").');
      case 'LocalDateTime': {
        const text = v instanceof FeelDateTime || typeof v === 'string' ? String(v) : '';
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) return `LocalDateTime.parse(${scalaString(text)})`;
        throw new DefaultError('erwartet Datum und Zeit ohne Zeitzone, z. B. date and time("2026-01-01T08:00:00").');
      }
      // a point in time — with time zone or `Z` (UTC)
      case 'Instant': {
        const text = v instanceof FeelDateTime || typeof v === 'string' ? String(v) : '';
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(text)) return `Instant.parse(${scalaString(text)})`;
        throw new DefaultError('erwartet einen Zeitpunkt mit Zeitzone, z. B. date and time("2026-01-01T08:00:00Z").');
      }
    }
    throw new DefaultError(`für ${type} gibt es keine Übersetzung — ohne «=» als Scala-Ausdruck angeben.`);
  }
  const own = idx.byId.get(type);
  if (!own || f.enumCase) throw new DefaultError('für diesen Typ ohne «=» als Scala-Ausdruck angeben.');
  if (own.kind === 'enum') {
    if (isAdt(own)) throw new DefaultError('für eine Auswahl mit Fällen ohne «=» als Scala-Ausdruck angeben.');
    // an imported value may carry its backticks (`` `Ohne Angabe` ``) — FEEL names it without
    const values = (own.values ?? []).map(x => caseName(x.name)).filter(Boolean);
    if (typeof v !== 'string' || !values.includes(caseName(v))) throw new DefaultError(`erwartet einen Wert von ${own.name}: ${values.map(x => `"${x}"`).join(', ')}.`);
    return `${own.name}.${caseIdent(v)}`;
  }
  // a class from a context: missing optional fields are None
  if (!isContext(v)) throw new DefaultError(`erwartet einen Kontext für ${own.name}, z. B. {feld: 1}.`);
  const fields = finished(own.fields, idx);
  const unknown = Object.keys(v).filter(k => !fields.some(x => x.name === k));
  if (unknown.length) throw new DefaultError(`${own.name} hat kein Feld ${unknown.map(k => `«${k}»`).join(', ')}.`);
  const args = fields.flatMap(x => {
    if (x.name in v) return [`${x.name} = ${feelToScala(v[x.name], x, idx)}`];
    if (x.default?.trim()) return [];
    if (x.optional) return [`${x.name} = None`];
    throw new DefaultError(`für ${own.name} fehlt «${x.name}».`);
  });
  return `${own.name}(${args.join(', ')})`;
}

// ── Unfinished ───────────────────────────────────────────────────────────────
/**
 * A field only gets into the code once it is finished: with a name, with a type and —
 * for a custom type — one that still exists and has a name.
 * Otherwise `: String` or an internal id would be in the code, and the project
 * would not compile. The checks in the class builder keep reporting it.
 * A type the app does not know is not unfinished: it is written as it stands.
 */
export function isFinished(f: Field, idx: TypeIndex): boolean {
  const type = f.type?.trim();
  if (!f.name?.trim() || !type) return false;
  return isScalar(type) || !!parseDomainRef(type) || !!parseServiceRef(type) || !!idx.byId.get(type)?.name?.trim()
    || isScalaTypeExpression(type)
    // a simple name with a type behind it — from the catalog or built in (`IdentityCorrelation`)
    || !!idx.domainOf(type)
    // or without one: taken as named (`ProcessCallOrigin`), the import is up to the project
    || isScalaTypeName(type)
    // what the app does not read as a type (`String | Int`) stays in the code as written - the
    // check reports it; without it the export would remove the field from the class
    || !isLostId(type);
}

/**
 * The ID of an own type that no longer exists (`t-3f9a…`) or a lower-case word: no type of the
 * code to write - such a field stays out of the export.
 */
const isLostId = (type: string): boolean => /^[a-z][\w-]*$/.test(type);

/**
 * A Scala type from the domain that the app does not resolve — qualified
 * (`GetClient.Out`) or generic (`MockedServiceResponse[GetClient.Out]`):
 * it is taken over verbatim instead of missing from the export.
 */
export const isScalaTypeExpression = (type: string): boolean =>
  /^[A-Z]\w*(?:\.(?:\w+|`[^`\s]+`))+$/.test(type) || /^[A-Z]\w*(?:\.(?:\w+|`[^`\s]+`))*\[.+\]$/.test(type) || isTuple(type);

/** A tuple - `(String, String, String)`: the bracket spans the whole type and has a comma on its level. */
const isTuple = (type: string): boolean => {
  if (!/^\(.+\)$/s.test(type)) return false;
  let depth = 0, comma = false;
  for (let i = 0; i < type.length; i++) {
    const c = type[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') { depth--; if (depth === 0 && i < type.length - 1) return false; }
    else if (c === ',' && depth === 1) comma = true;
  }
  return comma;
};

/**
 * A simple Scala type name (`ProcessCallOrigin`) — also without a type behind it in
 * the model or the catalog it goes into the export as named. Not the ID of an own type
 * that no longer exists (`t-3f9a…`): that has no name to export.
 */
export const isScalaTypeName = (type: string): boolean => /^[A-Z]\w*$/.test(type);

const finished = (fields: Field[] | undefined, idx: TypeIndex): Field[] => (fields ?? []).filter(f => isFinished(f, idx));

// ── Type expression ──────────────────────────────────────────────────────────
/**
 * The alias of the domain a field is typed with (`InvestmentObjective`) — only while type and
 * refinement still are what the alias resolved to on import; changed since, the field is
 * written as it is now.
 */
export const typeAliasOf = (f: Field): NonNullable<Field['typeAlias']> | null =>
  f.typeAlias?.name && !f.enumCase && f.typeAlias.of === typeAliasKey(f) ? f.typeAlias : null;

/** `Option[Seq[String :| ValidEmail]]` — nested in this order. */
export function fieldType(f: Field, idx: TypeIndex): string {
  let t = idx.nameOf(f.type);
  // a simple enum case is a singleton type (`ProcessStatus.canceled.type`), an ADT case a class
  // - named without its enum where the code does (`import MasterData.*`)
  if (f.enumCase) t = isSimpleEnum(f.type, idx) ? `${t}.${caseIdent(f.enumCase)}.type` : f.enumCaseBare ? caseIdent(f.enumCase) : `${t}.${caseIdent(f.enumCase)}`;
  const alias = typeAliasOf(f);
  // the alias of the domain stands for type and refinement
  if (alias) t = alias.name;
  else if (f.constraint?.trim()) t = `${t} :| ${constraintFor(f.type, f.constraint.trim())}`;
  if (f.map) t = `Map[String, ${t}]`;
  if (f.collection) t = `Seq[${t}]`;
  if (f.collection && f.listConstraint?.trim()) t = `${t} :| ${f.listConstraint.trim()}`;
  if (f.optional) t = `Option[${t}]`;
  return t;
}

// ── Example values ───────────────────────────────────────────────────────────
const SCALAR_EXAMPLE: Record<string, string> = {
  String: '"Beispiel"',
  Boolean: 'true',
  Int: '1',
  Long: '1L',
  Double: '1.0',
  BigDecimal: 'BigDecimal("100.00")',
  LocalDate: 'LocalDate.now()',
  LocalDateTime: 'LocalDateTime.now()',
  Instant: 'Instant.now()',
  Iso8601Duration: '"PT1M"',
  Iban: 'defaultIban',
};

/** Example value of a field — an explicit value beats the derivation. */

/**
 * An explicit example with the wrapper of the field (`None`, `Some(…)`,
 * `Seq(a, b)`, `Seq.empty`, `Map(…)`) is already the whole value — that is how it comes
 * from the domain when it cannot be reduced to an inner value.
 */
function isWholeExample(f: Field, example: string): boolean {
  // from the domain, a value that does not show its wrapper (`InRentalParty.example.selfEmployed`)
  if (f.exampleWhole && (f.optional || f.collection || f.map)) return true;
  return startsWithWrapper(f, example);
}

/** The wrapper of the field around an inner value: `Map("key" -> …)`, `Seq(…)`, `Some(…)` */
function wrapExample(f: FieldShape, inner: string): string {
  const mapped = f.map ? `Map("key" -> ${inner})` : inner;
  // a refined list: as many elements as it asks for
  const seq = f.collection ? refinedList(f, `Seq(${Array(leastElements(f)).fill(mapped).join(', ')})`) : mapped;
  return f.optional ? `Some(${seq})` : seq;
}

/** How many elements the derived example of a list needs for its refinement (`MinLength[2]` → 2) - 1 without one. */
export function leastElements(f: Pick<Field, 'collection' | 'listConstraint'>): number {
  const c = f.collection ? f.listConstraint?.trim() : undefined;
  const n = (name: string) => { const m = new RegExp(`\\b${name}\\[(\\d+)\\]`).exec(c ?? ''); return m ? Number(m[1]) : null; };
  const least = n('MinLength') ?? n('FixedLength') ?? 1;
  const most = n('MaxLength');
  return Math.min(Math.max(least, c ? 0 : 1), most ?? Infinity, 20);
}

/** `Seq(…)` of a refined list is `Seq(…).refineUnsafe` - Iron checks a list only at runtime */
const refinedList = (f: Pick<Field, 'collection' | 'listConstraint'>, seq: string): string =>
  f.collection && f.listConstraint?.trim() ? `${seq}.refineUnsafe` : seq;

/**
 * An example in FEEL (`= …`) as Scala — like the default (see
 * scalaDefault). A single value for a field with a wrapper (`= "CH"` for
 * `Seq[String]`) gets the wrapper like a Scala example; a list, a
 * context or `null` is already the whole value. No FEEL: `{ scala: null }`.
 */
export function scalaExample(f: Field, idx: TypeIndex): { scala: string | null; issue?: string } {
  const e = f.example?.trim();
  if (!e?.startsWith('=')) return { scala: null };
  const body = e.slice(1).trim();
  if (!body) return { scala: null, issue: 'Beispiel: nach «=» fehlt der FEEL-Ausdruck.' };
  if (FEEL_PATH.test(body)) return { scala: wrapExample(f, refinedReference(f, body, idx)) };
  let value: unknown;
  try {
    value = evaluate(body, {}).value;
  } catch {
    return { scala: null, issue: `Beispiel «${e}» ist kein gültiges FEEL.` };
  }
  try {
    return { scala: feelToScala(value, f, idx) };
  } catch (whole) {
    if (f.optional || f.collection || f.map) {
      try {
        return { scala: wrapExample(f, feelToScala(value, { ...f, optional: false, collection: false, map: false }, idx)) };
      } catch { /* not even as a single value — the whole one is reported */ }
    }
    return { scala: null, issue: `Beispiel «${e}»: ${whole instanceof Error ? whole.message : String(whole)}` };
  }
}

/**
 * A value of the domain as the example of a refined field: Iron checks a literal when compiling, but
 * not what a name stands for - `defaultEditNumber.refineUnsafe`. Without it where the value has the
 * refined type itself: the catalog says so, or it is `defaultSwissIban`.
 */
function refinedReference(f: Field, value: string, idx: TypeIndex): string {
  const alias = !!typeAliasOf(f) || !!simpleAlias(f, idx)?.constraint;
  if (!alias && !f.constraint?.trim()) return value;
  // certainly a plain String
  const text = /\.toString(\(\))?$/.test(value) || /^[sf]"/.test(value);
  if (!(text || FEEL_PATH.test(value)) || value === 'defaultSwissIban' || /\.(refine|assume)\w*$/.test(value)) return value;
  const type = idx.defaultNamed(value)?.type;
  // a value the catalog does not know: of an alias it may well have that type, as the code had it
  const plain = text || (type ? isScalar(type) : !alias);
  return plain ? `${value}.refineUnsafe` : value;
}

/**
 * `BigDecimal(3)` - a whole number an Int does not hold as a Long. One that is too big for both is
 * no literal Iron could check when compiling.
 */
function refinedBigDecimal(n: string): string {
  // `0.5`, `1e+21` - a Double
  if (!/^-?\d+$/.test(n) || holds(INT, n)) return `BigDecimal(${n})`;
  return holds(LONG, n) ? `BigDecimal(${n}L)` : `BigDecimal("${n}").refineUnsafe`;
}

/**
 * An example without «=» for a text field: a text needs no
 * quotes (`rot` → `"rot"`). What looks like Scala stays Scala —
 * that is how it comes from the domain (see looksLikeScala).
 */
function textExample(f: Field, own: string, isTextAlias = false): string {
  // Iron checks a literal when compiling - of a BigDecimal it reads `BigDecimal(3)`, not `3` or `BigDecimal("3")`
  if (f.type === 'BigDecimal' && f.constraint?.trim()) {
    const n = plainNumber(/^BigDecimal\(\s*"?([^"]*?)"?\s*\)$/.exec(own)?.[1] ?? own);
    return /^-?\d+(\.\d+)?$/.test(n) ? refinedBigDecimal(n) : own;
  }
  if ((!['String', 'Iban'].includes(f.type) && !isTextAlias) || f.enumCase) return own;
  // from the domain: a value of the code, whatever it looks like (see Field.exampleScala)
  if (f.exampleScala?.trim() === own) return own;
  return looksLikeScala(own, 'example') ? own : scalaString(own);
}

/**
 * Does a text look like Scala rather than prose? Following the conventions of the
 * domain: a literal (`"CH"`, `s"…${x}"`), a reference (`Defaults.street`,
 * `processLabels.de`, `UUID.randomUUID().toString`), a call
 * (`serviceOrProcessMockDescr(…)`) — and a single name only if it is named like
 * a value of the domain: `defaultClientKey` in the example, `clientKeyDescr`
 * in the description. `eBanking` or `www.example.ch` are text.
 */
export function looksLikeScala(text: string, kind: 'example' | 'description'): boolean {
  const t = text.trim();
  if (kind === 'example' ? /^(s|f|raw)?"/.test(t) : /^s".*\$/.test(t)) return true;
  if (kind === 'example' ? /^default[A-Z]\w*$/.test(t) : /^[a-z]\w*Descr$/.test(t)) return true;
  // also with backticks: `SubStatusKeyDocuments.\`documents-prepared\`.toString`
  return /^([A-Z]\w*|[a-z]+[A-Z]\w*)(\.(\w+|`[^`]+`)(\(\))?)+$/.test(t)
    || /^[A-Za-z_][\w.]*\(.*\)$/.test(t);
}

/**
 * `X()` of a class of the specification with fields is `X.example`: the import takes the defaults of
 * the constructor as the example values (see defaultsToExample.test), so the class the export writes
 * has none - `Some(DocContents())` would not compile any more. The example of the class has
 * those values.
 * Only the class of the field itself (`f.type`): another one in the value (`Seq(Other())`) stays as
 * it is - its name alone does not say which class it is. Not a class that reaches itself through
 * its fields (`Tree(children: Seq[Tree])`, also over another class): its `example` would contain
 * itself and never end. Not inside a text (`"DocContents()"`).
 */
function emptyCallAsExample(example: string, f: Field, idx: TypeIndex): string {
  if (!/\(\s*\)/.test(example)) return example;
  const t = idx.byId.get(f.type);
  if (!t || t.kind !== 'case' || !exampleFields(finished(t.fields, idx), idx).length) return example;
  if (reachesItself(t.id, idx)) return example;
  // in a companion the class may be written with its short name or its whole path
  const names = [idx.pathOf?.get(t.id), t.name].filter((n): n is string => !!n).map(n => n.replace(/[.$]/g, '\\$&'));
  const call = new RegExp(`(?<![\\w.])(?:${names.join('|')})\\(\\s*\\)`, 'g');
  // the texts of the value stay as they are - only the code between them
  // (`"""…"""` first - otherwise its quotes would split it into texts and code)
  return example.split(/("""[\s\S]*?"""|"(?:[^"\\]|\\.)*")/).map((part, i) => (i % 2 ? part : part.replace(call, () => `${t.name}.example`))).join('');
}

/** Does a class of the specification contain itself - directly or through the classes of its fields? */
function reachesItself(id: string, idx: TypeIndex): boolean {
  const seen = new Set<string>();
  const fieldsOfType = (t: TypeDef | undefined) => [...(t?.fields ?? []), ...(t?.values ?? []).flatMap(v => v.fields ?? [])];
  const walk = (at: string): boolean => fieldsOfType(idx.byId.get(at)).some(x => {
    if (x.type === id) return true;
    if (seen.has(x.type) || !idx.byId.has(x.type)) return false;
    seen.add(x.type);
    return walk(x.type);
  });
  return walk(id);
}

export function exampleValue(f: Field, idx: TypeIndex): string {
  const written = f.example?.trim();
  const own = written && !written.startsWith('=') ? emptyCallAsExample(written, f, idx) : written;
  // FEEL: translated — otherwise the derived example with a TODO, so that it compiles
  if (own?.startsWith('=')) {
    const r = scalaExample(f, idx);
    if (r.scala != null) return r.scala;
    return `${exampleValue({ ...f, example: undefined }, idx)} /* TODO ${(r.issue ?? '').replace(/\*\//g, '* /')} */`;
  }
  if (own && isWholeExample(f, own)) return own;
  const inner = own ? refinedReference(f, textExample(f, own, simpleAlias(f, idx)?.type === 'String'), idx) : baseExample(f, idx);
  // a literal that has to satisfy a refinement stays as it is - Iron checks it when compiling,
  // also inside `Some(…)` / `Seq(…)` / `Map(…)`
  const mapped = f.map ? `Map("key" -> ${inner})` : inner;
  // a refined list: as many elements as it asks for
  const seq = f.collection ? refinedList(f, `Seq(${Array(leastElements(f)).fill(mapped).join(', ')})`) : mapped;
  return f.optional ? `Some(${seq})` : seq;
}

/**
 * What a catalog alias of a simple type stands for (`type Rating = Int :| …`): type and
 * refinement - `null` for any other type. An alias has no companion, so no `.example` either.
 */
function simpleAlias(f: Field, idx: TypeIndex): { type: string; constraint?: string } | null {
  const d = parseDomainRef(f.type) ? idx.domainOf(f.type) : null;
  if (d?.kind !== 'alias' || !d.target) return null;
  const s = typeShape(d.target);
  if (!isScalar(s.base) || s.optional || s.collection || s.map) return null;
  return { type: s.base, constraint: s.constraint };
}

function baseExample(f: Field, idx: TypeIndex): string {
  // a variant: its companion has its own example
  if (f.enumCase) {
    // named without its enum in the code (`import MasterData.*`) - the example too
    if (f.enumCaseBare && !isSimpleEnum(f.type, idx)) return `${caseIdent(f.enumCase)}.example`;
    return isSimpleEnum(f.type, idx)
      ? `${idx.nameOf(f.type)}.${caseIdent(f.enumCase)}`
      : `${idx.nameOf(f.type)}.${caseIdent(f.enumCase)}.example`;
  }
  // `clientKey = defaultClientKey` — as the projects do by hand
  const fromDomain = idx.defaultOf(f);
  if (fromDomain) return fromDomain.asText ? `${fromDomain.name}.toString` : fromDomain.name;
  // a simple enum from the catalog does not always have an example — its first case
  const domEnum = idx.domainOf(f.type);
  if (domEnum && isSimpleEnum(f.type, idx) && domEnum.values?.length) return `${domEnum.name}.${caseIdent(domEnum.values[0])}`;
  // an enum with cases of the catalog whose companion has no example of its own: its first case
  if (domEnum?.noExample && domEnum.values?.length) return `${idx.nameOf(f.type)}.${caseIdent(domEnum.values[0])}.example`;
  const alias = simpleAlias(f, idx);
  if (alias) return baseExample({ ...f, type: alias.type, constraint: alias.constraint }, idx);
  if (parseDomainRef(f.type)) return `${idx.nameOf(f.type)}.example`;
  const svc = idx.serviceOf(f.type);
  if (svc) return `${svc.name}.example`;
  if (isScalar(f.type)) {
    // takes the bank from the type of the field (SwissIban.scala)
    if (swissIbanBank(f.constraint) !== null) return 'defaultSwissIban';
    // a number the restriction allows
    if (f.constraint?.trim() && isNumeric(f.type)) {
      const n = String(numberWithin(f.constraint, f.type === 'BigDecimal' ? 100 : 1));
      return f.type === 'BigDecimal' ? refinedBigDecimal(n) : f.type === 'Long' ? `${n}L` : f.type === 'Double' && !n.includes('.') ? `${n}.0` : n;
    }
    const v = SCALAR_EXAMPLE[f.type] ?? '???';
    // the derived text may not satisfy the refinement - `refineUnsafe` so that it compiles anyway
    return f.constraint?.trim() && f.type === 'String' ? `${v}.refineUnsafe` : v;
  }
  const t = idx.byId.get(f.type);
  if (!t) return '???';
  // a simple enum: its own example (`enumDef`) - a case named as it is would not compile where it is
  // no identifier (`Sr.2056`). One that exists in another domain is not written: whether its code
  // has an example is not known - its first case, in backticks where needed (also without one)
  if (t.kind === 'enum' && !isAdt(t)) {
    const first = (t.values ?? []).find(v => v.name)?.name;
    return (t.noExample || idx.referenced.has(t.id)) && first ? `${idx.nameOf(f.type)}.${caseIdent(first)}` : `${t.name}.example`;
  }
  return enumExample(t, t.name);
}

/**
 * The example of a type under the name it has here (`In`): `In.example` - of an enum with cases
 * whose companion has none in the code (`TypeDef.noExample`) that of its first case.
 */
export function enumExample(t: TypeDef, name: string, minimal = false): string {
  const which = minimal ? 'exampleMinimal' : 'example';
  const first = t.kind === 'enum' && t.noExample ? (t.values ?? []).find(v => v.name) : undefined;
  return first ? `${name}.${caseIdent(first.name)}.${which}` : `${name}.${which}`;
}

// ── Case Class ───────────────────────────────────────────────────────────────
const indent = (text: string, by = '  ') =>
  text.split('\n').map(l => (l ? by + l : l)).join('\n');

/**
 * One line of prose as a Scala literal: with a quote in it as `"""…"""` - readable, nothing
 * escaped (`"previewConfirm-" + clientKey`) - otherwise `"…"`.
 */
const proseLiteral = (text: string): string =>
  text.includes('"') && !text.includes('"""') && !text.endsWith('"')
    ? `${tripleOpen(text, PROSE)}${tripleText(text, text, PROSE)}"""`
    : scalaKey(text, PROSE);

function descriptionLine(text: string): string {
  const clean = text.trim();
  if (!clean) return '';
  if (!clean.includes('\n')) return `@description(${proseLiteral(clean)})`;
  // the first line stands after `"""`, the others with `|` below it — in
  // `"""…"""` nothing is escaped
  const [first, ...rest] = clean.split('\n').map(l => l.trimEnd());
  const lines = rest.map(l => `  |${tripleText(l, clean, PROSE)}`).join('\n');
  return `@description(\n  ${tripleOpen(clean, PROSE)}${tripleText(first, clean, PROSE)}\n${lines ? `${lines}\n` : ''}  |""".stripMargin\n)`;
}

const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
/**
 * A value from Scala in the text (`acme-cancel-${SignalEvent.Dynamic_ProcessInstance}`,
 * `… ${OrderCard.processName} …`): then the literal is interpolated (`s"…"`) —
 * otherwise the placeholder would be in it verbatim, and e.g. no signal would arrive.
 * Only if every `${…}` is a path: `${execution.processInstanceId}` (JUEL
 * in the text) stays text. This does not apply in comments — there it stays as it is.
 */
export function interpolated(text: string, prose = false): boolean {
  const refs = [...text.matchAll(/\$\{([^}]*)\}/g)].map(m => m[1].trim());
  return refs.length > 0 && refs.every(r => /^[A-Za-z_][\w.]*$/.test(r) && !/^execution\b/.test(r) && (!prose || r.includes('.')));
}
/**
 * A description (`@description`, `descr`) is prose: only a value of an object
 * (`${OpenPensionAccount3a.processName}`) makes it interpolated — a bare `${callingProcessInstanceId}`
 * is a placeholder in the text, as a plain string of the domain has it; with `s` it would read a
 * value that is not there.
 */
const PROSE = true;
/** A single `$` in an `s"…"` is written `$$` */
const dollars = (text: string) => text.replace(/\$(?!\{)/g, '$$$$');
/** A text as a Scala literal — interpolated where it names values from Scala (see interpolated) */
export const scalaKey = (text: string, prose = false): string => (interpolated(text, prose) ? `s"${dollars(escape(text))}"` : `"${escape(text)}"`);
/** Multi-line: `"""…"""` or `s"""…"""` — nothing is escaped in it */
const tripleOpen = (text: string, prose = false) => (interpolated(text, prose) ? 's"""' : '"""');
const tripleText = (text: string, all: string, prose = false) => (interpolated(all, prose) ? dollars(text) : text);

/**
 * The description of a field in FEEL (`= …`) as text — like the example,
 * except that a text must come out at the end; a pure path (`= clientKeyDescr`)
 * stays a reference (`expr`). No FEEL: `{ text: null }`.
 */
export function feelDescription(f: Field): { text: string | null; expr?: string; issue?: string } {
  const d = f.description?.trim();
  if (!d?.startsWith('=')) return { text: null };
  const body = d.slice(1).trim();
  if (!body) return { text: null, issue: 'Beschreibung: nach «=» fehlt der FEEL-Ausdruck.' };
  if (FEEL_PATH.test(body)) return { text: null, expr: body };
  let value: unknown;
  try {
    value = evaluate(body, {}).value;
  } catch {
    return { text: null, issue: `Beschreibung «${d}» ist kein gültiges FEEL.` };
  }
  if (typeof value === 'string') return { text: value };
  return { text: null, issue: `Beschreibung «${d}» ergibt keinen Text.` };
}

/**
 * `@description` of a field — an expression from the domain (`clientKeyDescr`)
 * stays one, FEEL becomes text; what cannot be translated is there
 * with a TODO.
 */
function fieldDescription(f: Field): string {
  const expr = f.descriptionExpr?.trim();
  if (expr) return `@description(${expr})`;
  if (!f.description) return '';
  const feel = feelDescription(f);
  if (feel.expr) return `@description(${feel.expr})`;
  if (feel.text != null) return descriptionLine(feel.text);
  if (feel.issue) return `@description("TODO ${escape(feel.issue)}")`;
  return descriptionLine(f.description);
}

/** Description of a type as Scaladoc — `@description` only if the domain has it that way (see `renderType`). */
function scaladoc(text: string): string {
  const lines = text.trim().split('\n');
  return lines.length === 1 ? `/** ${lines[0]} */` : `/**\n${lines.map(l => ` * ${l}`).join('\n')}\n */`;
}

/**
 * `inConfig: Option[InConfig] = None` — as in Orchescala (`bpmnDsl.md`): the
 * default `None` is in the class, in `example` and `exampleMinimal` the field is missing.
 */
const isInConfigField = (f: Field, idx: TypeIndex) =>
  f.name === 'inConfig' && /^Option\[(?:[\w.]+\.)?InConfig\]$/.test(fieldType(f, idx));

/** The fields of the example — without `inConfig` (see above), unless it has its own (`Some(InConfig.example)`) */
const exampleFields = (fields: Field[], idx: TypeIndex) =>
  fields.filter(f => !isInConfigField(f, idx) || !!f.example?.trim() && f.example.trim() !== 'None');

function caseClass(t: TypeDef, idx: TypeIndex): string {
  const fields = finished(t.fields, idx);
  const params = fields.map(f => {
    const d = fieldDescription(f) ? `${fieldDescription(f)}\n` : '';
    // a fixed enum case has exactly one value; InitIn initializes process variables — defaults as in the InConfig
    const fixed = fixedCaseValue(f, idx);
    const def = fixed ? ` = ${fixed}` : isInConfigField(f, idx) ? ' = None' : t.initIn ? defaultClause(f, idx) || (f.optional ? ' = None' : '') : '';
    return `${d}${scalaName(f.name)}: ${fieldType(f, idx)}${def}`;
  });
  const body = params.length ? `\n${indent(params.join(',\n'), '    ')}\n` : '';
  // Not for the `In` of the process: the helper gives it `inConfig`, `extends WithConfig[InConfig]`
  // and `defaultConfig` - and only if it finds the class as Orch Spec writes it without them; what
  // else the class has in its body stays in the code anyway (the helper keeps it).
  if (t.root) return `case class ${t.name}(${body})`;
  const head = `case class ${t.name}(${body})${t.classClause?.trim() ? ` ${t.classClause.trim()}` : ''}`;
  // the body of the class from the domain (`lazy val label = kind match …`) — as it was
  return t.classBody?.trim() ? `${head}:\n${indent(t.classBody)}\nend ${t.name}` : head;
}

/**
 * `lazy val exampleMinimal` — the example without everything that may be missing (`mayBeMissing`),
 * with a required list or map empty (`Seq.empty` — as a mapper makes it of a missing one) and with
 * the minimal example of a required class (`address = InAddress.exampleMinimal`);
 * `at` is the indent of the `lazy val` (the closing `)` goes there).
 */
function exampleMinimal(fields: Field[], idx: TypeIndex, at: string, own: Record<string, string> = {}, keeps: string[] = [], call?: string): string {
  // a call of its own in the code (`exampleMinimal = Out(…)`): again - what it leaves out has a
  // default in the class, a field added since gets its example
  if (call) {
    const args = fields.flatMap(f => {
      const set = own[f.name]?.trim();
      if (set) return [`${scalaName(f.name)} = ${set}`];
      if (keeps.includes(f.name)) return [];
      return [`${scalaName(f.name)} = ${idx.mayBeMissing(f) ? 'None' : exampleValue(f, idx)}`];
    });
    return `lazy val exampleMinimal: ${call} = ${call}(\n${indent(args.join(',\n'), `${at}  `)}\n${at})`;
  }
  const minimal = fields.flatMap(f => {
    // what the code sets in its minimal example - as it is there
    const set = own[f.name]?.trim();
    if (set) return [`${scalaName(f.name)} = ${set}`];
    // what the code leaves as the example has it (`uidNo`) - its choice; a field it does not know
    // yet is derived
    if (keeps.includes(f.name)) return [];
    // what the example leaves out already (`comment = None`) needs no line here
    if (idx.mayBeMissing(f)) return f.example?.trim() === 'None' && !f.noneAlias ? [] : [`${scalaName(f.name)} = None`];
    // a refined list (`Seq[T] :| MinLength[1]`) stays as the example has it - empty it may not fit
    if (f.collection && f.listConstraint?.trim()) return [];
    if (f.collection) return [`${scalaName(f.name)} = Seq.empty`];
    if (f.map) return [`${scalaName(f.name)} = Map.empty`];
    const nested = minimalOf(f, idx);
    return nested ? [`${scalaName(f.name)} = ${nested}`] : [];
  });
  return minimal.length
    ? `lazy val exampleMinimal = example.copy(\n${indent(minimal.join(',\n'), `${at}  `)}\n${at})`
    : 'lazy val exampleMinimal = example';
}

/**
 * The minimal example of the class of a required field: `InAddress.exampleMinimal`, of a fixed
 * case `Party.person.exampleMinimal`. Of a type of the specification — the export writes its
 * `exampleMinimal` — and of a class of the catalog whose companion has one (`DomainType.hasMinimal`).
 */
function minimalOf(f: Field, idx: TypeIndex): string | null {
  const t = idx.byId.get(f.type);
  if (!t) {
    // a class of the catalog: where its companion has one
    const dom = idx.domainOf(f.type);
    return dom?.hasMinimal && !f.enumCase ? `${dom.name}.exampleMinimal` : null;
  }
  if (t.kind !== 'enum') return `${t.name}.exampleMinimal`;
  if (!isAdt(t)) return null;
  if (!f.enumCase) return `${t.name}.exampleMinimal`;
  // a case without fields is a value - it has no companion
  const v = (t.values ?? []).find(x => caseName(x.name) === caseName(f.enumCase!));
  // a case without a minimal example in the code: its example
  return v && ((t.fields ?? []).length || (v.fields ?? []).length) ? `${t.name}.${caseIdent(f.enumCase)}.${v.noMinimal ? 'example' : 'exampleMinimal'}` : null;
}

/**
 * A refined list of a case of an ADT (`Seq[Beneficiary.Landlord] :| MinLength[1]`): Iron's schema and
 * codec ask for those of the case by name - the derivation of the class does not reach through the
 * refinement, as it does for a plain `Seq[Beneficiary.Landlord]`. So the class brings them along.
 */
function refinedCaseGivens(fields: Field[], idx: TypeIndex): string[] {
  const cases = [...new Set(fields
    .filter(f => f.collection && f.listConstraint?.trim() && f.enumCase && !isSimpleEnum(f.type, idx))
    .map(f => `${idx.nameOf(f.type)}.${caseIdent(f.enumCase!)}`))];
  return cases.flatMap(c => [`  given ApiSchema[${c}]  = deriveApiSchema`, `  given InOutCodec[${c}] = deriveInOutCodec`]);
}

function companion(t: TypeDef, idx: TypeIndex, nest?: NestedParts): string {
  const fields = exampleFields(finished(t.fields, idx), idx);
  // the arguments in the order of the domain's example, if that is not the order of the class
  const at = (f: Field) => { const i = (t.exampleOrder ?? []).indexOf(f.name); return i < 0 ? Infinity : i; };
  // - the first ones without their name where the code writes them so (`Out(locationExample, key = 1L)`)
  const positional = t.examplePositional ?? 0;
  const args = [...fields].sort((a, b) => at(a) - at(b))
    .map((f, i, all) => (i < positional && all.slice(0, i + 1).every((x, k) => x === fields[k]) ? exampleValue(f, idx) : `${scalaName(f.name)} = ${exampleValue(f, idx)}`));
  // exampleMinimal leaves out everything that may be missing
  // - of a class without fields in the code (`case class Out()`) it is that class again
  const minimal = t.emptyClass && !fields.length ? `lazy val exampleMinimal = ${t.name}()`
    : exampleMinimal(fields, idx, '  ', t.minimals, t.minimalKeeps, t.minimalFull ? t.name : undefined);

  return [
    `object ${t.name}:`,
    `  given ApiSchema[${t.name}]  = deriveApiSchema`,
    `  given InOutCodec[${t.name}] = deriveInOutCodec${t.codecArg?.trim() ? `(discriminator = ${scalaKey(t.codecArg.trim())})` : ''}`,
    ...refinedCaseGivens(t.fields ?? [], idx),
    '',
    // own code of the class (a block with local values) - as it is in the code
    t.exampleCode?.trim() ? indent(t.exampleCode.trim())
      : args.length
        ? `  lazy val example = ${t.name}(\n${indent(args.join(',\n'), '    ')}\n  )`
        : `  lazy val example = ${t.name}()`,
    t.exampleMinimalCode?.trim() ? indent(t.exampleMinimalCode.trim()) : `  ${minimal}`,
    ...nestedTail(nest),
    `end ${t.name}`,
  ].join('\n');
}

/** Parameter list of a class or of an ADT case. */
function paramList(fields: Field[], idx: TypeIndex, by: string, defaults: Record<string, string> = {}): string {
  const params = fields.map(f => {
    const d = fieldDescription(f) ? `${fieldDescription(f)}\n` : '';
    // the `def` of the enum has a value - the case overrides it
    const over = f.defValue?.trim() ? 'override val ' : '';
    // the value the case fixes (`clientSegment: Int = 10`) — a fixed enum case has exactly one
    // value, as in a class (`processStatus: ProcessStatus.canceled.type = ProcessStatus.canceled`)
    const fixed = defaults[f.name]?.trim() || fixedCaseValue(f, idx);
    return `${d}${over}${scalaName(f.name)}: ${fieldType(f, idx)}${fixed ? ` = ${fixed}` : isInConfigField(f, idx) ? ' = None' : ''}`;
  });
  return params.length ? `\n${indent(params.join(',\n'), by)}\n` : '';
}

/**
 * The fields of a case: its own in the order of Orch Spec (they can be reordered
 * there), the shared ones in between at their place in the code (`order`) — those without `order`
 * first. An own field that is not listed there takes the place of a name that no
 * longer exists (renamed); otherwise it counts as new, after the others.
 */
export function inCodeOrder(common: Field[], own: Field[], order: string[] | undefined): Field[] {
  if (!order?.length) return [...common, ...own];
  const pos = new Map(order.map((n, i) => [n, i] as const));
  const names = new Set([...common, ...own].map(f => f.name));
  const free = order.filter(n => !names.has(n)).map(n => pos.get(n)!);
  let k = 0;
  const ownAt = new Map(own.map(f => [f.name, pos.get(f.name) ?? (k < free.length ? free[k++] : Infinity)] as const));
  const commonAt = (f: Field) => pos.get(f.name) ?? -1;
  const out: Field[] = [...own];
  for (const c of [...common].sort((a, b) => commonAt(a) - commonAt(b))) {
    const at = out.findIndex(e => (ownAt.has(e.name) ? ownAt.get(e.name)! : commonAt(e)) > commonAt(c));
    out.splice(at < 0 ? out.length : at, 0, c);
  }
  return out;
}

/**
 * The field that names the case: every case has it, fixed to its own case of the same
 * simple enum (`useCase: PutUseCaseType.UpdatePrivateIndividual.type`). Null: there is none.
 */
function caseSwitch(cases: { name: string; fields: Field[] }[], idx: TypeIndex): { name: string; type: string; byCase: Map<string, string> } | null {
  if (cases.length < 2 || cases.some(c => !c.fields.length)) return null;
  for (const f of cases[0].fields) {
    if (!f.enumCase || f.optional || f.collection || f.map || !isSimpleEnum(f.type, idx)) continue;
    const byCase = new Map<string, string>();
    for (const c of cases) {
      const g = c.fields.find(x => x.name === f.name);
      if (!g?.enumCase || g.type !== f.type || g.optional || g.collection || g.map) break;
      byCase.set(c.name, caseName(g.enumCase));
    }
    if (byCase.size === cases.length && new Set(byCase.values()).size === cases.length) return { name: f.name, type: f.type, byCase };
  }
  return null;
}

/**
 * The field the enum names to decide its case (TypeDef.caseBy): in every case, of a simple enum,
 * not a list or map - with the cases that have a value of it. Null: none, or not such a field.
 */
export function caseByField(t: Pick<TypeDef, 'caseBy'>, cases: { name: string; fields: Field[] }[], idx: TypeIndex): { name: string; type: string; byCase: Map<string, string> } | null {
  const by = t.caseBy;
  if (!by?.field?.trim() || cases.length < 2) return null;
  const fs = cases.map(c => c.fields.find(f => f.name === by.field));
  const f = fs[0];
  if (!f || fs.some(g => !g || g.type !== f.type || g.collection || g.map || g.enumCase) || !isSimpleEnum(f.type, idx)) return null;
  const known = enumValues(f.type, idx);
  const byCase = new Map<string, string>();
  for (const c of cases) {
    const v = (by.values?.[caseName(c.name)] ?? by.values?.[c.name])?.trim();
    if (v && (!known || known.includes(caseName(v)))) byCase.set(c.name, caseName(v));
  }
  return byCase.size ? { name: f.name, type: f.type, byCase } : null;
}

/** The values of a simple enum — own or from the catalog; null: not known. */
function enumValues(typeRef: string, idx: TypeIndex): string[] | null {
  const own = idx.byId.get(typeRef);
  if (own) return (own.values ?? []).map(v => caseName(v.name)).filter(Boolean);
  const dom = idx.domainOf(typeRef) as { values?: unknown } | undefined;
  return Array.isArray(dom?.values) ? dom.values.map(v => caseName(String(typeof v === 'string' ? v : (v as { name?: string }).name ?? ''))) : null;
}

/**
 * The decoder of an ADT: the JSON names no case. If a field names it (see caseSwitch) the decoder
 * reads it; otherwise it tries the cases — those that need more first, a case without fields last.
 */
function adtDecoder(t: TypeDef, cases: { name: string; fields: Field[] }[], idx: TypeIndex): string {
  const read = (c: { name: string; fields: Field[] }) =>
    c.fields.length ? `customDecodeAccumulating[${t.name}.${caseIdent(c.name)}](c)` : `Right(${t.name}.${caseIdent(c.name)})`;
  const head = `  private lazy val decoder: InOutDecoder[${t.name}] = (c: HCursor) =>`;
  if (!cases.length) return `${head}\n    ??? /* TODO ${t.name} has no cases yet */`;
  const required = (c: { fields: Field[] }) => c.fields.filter(f => !f.optional && !f.default?.trim()).length;
  const tryAll = (indentBy: string) => {
    const order = [...cases].sort((a, b) => Number(!a.fields.length) - Number(!b.fields.length) || required(b) - required(a));
    return [read(order[0]), ...order.slice(1).map(c => `  .orElse(${read(c)})`)].map(l => indentBy + l).join('\n');
  };
  // a field chosen that decides the case (`clientMainTypeCode`) - another value or none: the cases are tried
  const by = caseByField(t, cases, idx);
  if (by) {
    const byType = idx.nameOf(by.type);
    return [
      head,
      `    // the case by ${by.name} - another value or none: the first case that reads it`,
      `    c.downField(${scalaKey(by.name)}).as[Option[${byType}]] match`,
      ...cases.filter(c => by.byCase.has(c.name)).map(c => `      case Right(Some(${byType}.${caseIdent(by.byCase.get(c.name)!)})) => ${read(c)}`),
      '      case _ =>',
      tryAll('        '),
    ].join('\n');
  }
  const sw = caseSwitch(cases, idx);
  // no field names the case, but all cases except one have a required field no other case has:
  // its presence decides - and a JSON that fits none gets the error of the case it was meant for
  // (trying them all reports the last one: «fileId missing» for a JSON of another case)
  const own = (c: { name: string; fields: Field[] }) => c.fields.find(f => !f.optional && !f.default?.trim() && f.name?.trim()
    && !cases.some(o => o !== c && o.fields.some(g => g.name === f.name)));
  const marked = cases.filter(c => own(c));
  if (!sw && cases.length > 1 && marked.length >= cases.length - 1) {
    const last = cases.find(c => !own(c)) ?? marked[marked.length - 1];
    const chain = marked.filter(c => c !== last).map((c, i) =>
      `    ${i ? 'else ' : ''}if has(${scalaKey(own(c)!.name)}) then ${read(c)}`);
    return [
      head,
      '    // the case by the field only it has (a null counts as missing)',
      '    def has(field: String) = c.downField(field).focus.exists(!_.isNull)',
      ...chain,
      `    else ${read(last)}`,
    ].join('\n');
  }
  if (!sw) {
    return [
      head,
      '    // TODO the JSON names no case: the first case that reads it wins — choose it by a field if one decides',
      tryAll('    '),
    ].join('\n');
  }
  const swType = idx.nameOf(sw.type);
  const values = enumValues(sw.type, idx);
  const complete = !!values && values.every(v => [...sw.byCase.values()].includes(v));
  return [
    head,
    `    c.downField(${scalaKey(sw.name)}).as[${swType}].flatMap:`,
    ...cases.map(c => `      case ${swType}.${caseIdent(sw.byCase.get(c.name)!)} => ${read(c)}`),
    // a value of the switch no case has — or values not known: the cases are tried
    ...(complete ? [] : ['      case _ =>', tryAll('        ')]),
  ].join('\n');
}

/**
 * Choice with fields per case — like `enum In` of the depot domain: each case
 * a class, the companion with an `example` per case and one for the type.
 */
function adtDef(t: TypeDef, idx: TypeIndex, nest?: NestedParts): string {
  const cases = (t.values ?? []).filter(v => v.name);
  const first = cases[0] ? caseIdent(cases[0].name) : 'unknown';
  // Shared fields: required as `def` in the body, first in every case
  const common = finished(t.fields, idx);
  // The meaning of a shared field is stated **once** — on the `def`, not
  // again in every case
  // - unless the code describes it in the cases (`describedInCases`): then there, as each case says it
  const commonDefs = common.filter(f => !f.noDef).map(f => {
    const d = !f.describedInCases && fieldDescription(f) ? `${indent(fieldDescription(f), '  ')}\n` : '';
    return `${d}  def ${scalaName(f.name)}: ${fieldType(f, idx)}${f.defValue?.trim() ? ` = ${f.defValue.trim()}` : ''}`;
  });
  const commonBare = common.map(f => (f.describedInCases ? f : { ...f, description: undefined, descriptionExpr: undefined }));
  const describedBy = (v: EnumValue) => (f: Field): Field => {
    const d = f.describedInCases ? v.descriptions?.[f.name] : undefined;
    return d ? { ...f, description: d.description, descriptionExpr: d.descriptionExpr } : f;
  };
  // a shared field whose `def` has a value: only in the cases that set it
  // - typed with one case of its ADT where the case narrows it (`master: MasterData.Create`)
  const narrowedBy = (v: EnumValue) => (f: Field): Field => {
    const n = v.narrowed?.[f.name];
    return n && !f.enumCase ? { ...f, enumCase: n.enumCase, ...(n.bare ? { enumCaseBare: true } : {}) } : f;
  };
  const fieldsOf = (v: EnumValue): Field[] =>
    inCodeOrder(commonBare.filter(f => !f.defValue?.trim() || !!v.order?.includes(f.name)).map(narrowedBy(v)).map(describedBy(v)),
      finished(v.fields, idx).filter(f => !common.some(c => c.name === f.name)), v.order);
  const caseLines = cases.map(v => {
    const d = v.description ? `${indent(descriptionLine(v.description), '  ')}\n` : '';
    const fields = fieldsOf(v);
    return fields.length ? `${d}  case ${caseIdent(v.name)}(${paramList(fields, idx, '      ', v.defaults)}  )` : `${d}  case ${caseIdent(v.name)}${v.emptyParams ? '()' : ''}`;
  });
  // a case with fields - or with empty parameters (`case None()`): a class, not a value - has its
  // own example in its object; the enum names it there (`In.None` alone would not be an `In`)
  const hasExample = (v: EnumValue) => fieldsOf(v).length > 0 || !!v.emptyParams;
  const companions = cases.filter(hasExample).map(v => {
    // in the object of the case: the classes in this companion by their short names
    const here = nest ? scopedTo(idx, t, [v.name]) : idx;
    // a parameter the case fixes is not set by the example - its value applies
    const fields = exampleFields(fieldsOf(v), idx).filter(f => !v.defaults?.[f.name]?.trim() || !!v.examples?.[f.name]?.trim());
    // a shared field with a value of this case: as the code has it
    // - in the order of the code's example, if that is not the order of the parameters
    const at = (f: Field) => { const i = (v.exampleOrder ?? []).indexOf(f.name); return i < 0 ? Infinity : i; };
    // - the first ones without their name where the code writes them so
    const positional = v.examplePositional ?? 0;
    const args = [...fields].sort((a, b) => at(a) - at(b)).map((f, i, all) => {
      const set = v.examples?.[f.name]?.trim();
      // Scala as the code has it - a FEEL value (`= …`) is not Scala and stays as it is
      const value = set ? (set.startsWith('=') ? set : emptyCallAsExample(set, f, here)) : exampleValue(f, here);
      return i < positional && all.slice(0, i + 1).every((x, k) => x === fields[k]) ? value : `${scalaName(f.name)} = ${value}`;
    });
    // as the code names the case: with its enum, or without (`lazy val example: Create = Create(…)`)
    const named = v.exampleBare ? caseIdent(v.name) : `${t.name}.${caseIdent(v.name)}`;
    const minimal = exampleMinimal(v.minimalFull ? fieldsOf(v) : fields, here, '    ', v.minimals, v.minimalKeeps, v.minimalFull ? named : undefined);
    return [
      `  object ${caseIdent(v.name)}:`,
      args.length
        ? `    lazy val example: ${named} = ${named}(\n${indent(args.join(',\n'), '      ')}\n    )`
        : `    lazy val example: ${named} = ${named}()`,
      ...(v.noMinimal ? [] : [`    ${minimal}`]),
      // the classes of the companion in the object of this case (`object Docs:` ⏎ `object Plain:` ⏎ `case class Data`)
      ...(nest?.objects.has(caseIdent(v.name)) ? ['', indent(nest.objects.get(caseIdent(v.name))!, '    ')] : []),
      `  end ${caseIdent(v.name)}`,
    ].join('\n');
  });
  // the objects of cases that have one are taken; the rest go at the end of the companion
  const taken = new Set(cases.filter(hasExample).map(v => caseIdent(v.name)));
  // the example of the enum: the one of its first case
  // - a case with empty parameters with its enum (`In.None.example`: `None` alone is Scala's)
  // - a case without parameters is a value itself (`In.Unknown`)
  const enumExample = (which: string): string =>
    !cases[0] ? `${t.name}.${first}`
      : fieldsOf(cases[0]).length ? `${first}.${which}`
      : cases[0].emptyParams ? `${t.name}.${first}.${which}`
      : `${t.name}.${first}`;
  const discriminator = t.discriminator?.trim();
  return [
    `enum ${t.name}:`,
    ...(commonDefs.length ? [...commonDefs, ''] : []),
    ...caseLines,
    `end ${t.name}`,
    '',
    `object ${t.name}:`,
    `  given ApiSchema[${t.name}]  = deriveApiSchema`,
    ...(t.codecCode?.trim()
      // the code's own codec of the enum, as it is - with the codecs of the cases as the code names them
      ? [`  given InOutCodec[${t.name}] = ${t.codecCode.trim()}`,
        ...cases.filter(v => fieldsOf(v).length || typeof v.codec === 'string').map(v =>
          `  given InOutCodec[${typeof v.codec === 'string' ? v.codec : `${t.name}.${caseIdent(v.name)}`}] = deriveInOutCodec`)]
      : discriminator
      // the JSON names the case: the derived codec reads and writes it
      ? [`  given InOutCodec[${t.name}] = deriveInOutCodec${discriminator === 'type' ? '' : `(discriminator = ${scalaKey(discriminator)})`}`]
      : t.ownCodec
      // the code has its own encoder and decoder of the enum: only the codecs of the cases, as it names them
      ? cases.filter(v => fieldsOf(v).length || typeof v.codec === 'string').map(v =>
        `  given InOutCodec[${typeof v.codec === 'string' ? v.codec : `${t.name}.${caseIdent(v.name)}`}] = deriveInOutCodec`)
      : [
        // the JSON names no case (no discriminator): an own decoder chooses it, with the decoders of the cases
        `  given InOutCodec[${t.name}] = CirceCodec.from(decoder, deriveInOutEncoder${t.codecArg?.trim() ? `(${scalaKey(t.codecArg.trim())})` : ''})`,
        // a codec per case, not only a decoder: the decoder above reads a case with it, and a refined
        // list of the case (`Seq[Party.Renter] :| MinLength[1]`) writes it with it. The type as the
        // code names it (`v.codec`), so the helper recognises the given that is there
        ...cases.filter(v => fieldsOf(v).length).map(v =>
          `  given InOutCodec[${typeof v.codec === 'string' ? v.codec : `${t.name}.${caseIdent(v.name)}`}] = deriveInOutCodec`),
        '',
        adtDecoder(t, cases.map(v => ({ name: v.name, fields: fieldsOf(v) })), idx),
      ]),
    ...(companions.length ? ['', companions.join('\n\n')] : []),
    '',
    // typed with the enum: the example of a case is typed with the case (for `.copy`) — as the
    // example of the type it is passed to `process(…)`, which needs the codec of the enum.
    // `exampleMinimal` too, like a class has it (a service task takes both).
    // - not where the code has none: there the example of the first case is named (see `enumExample`)
    ...(t.noExample ? [] : [
      `  lazy val example: ${t.name} = ${enumExample('example')}`,
      `  lazy val exampleMinimal: ${t.name} = ${enumExample(cases[0]?.noMinimal ? 'example' : 'exampleMinimal')}`,
    ]),
    ...nestedTail(nest, taken),
    `end ${t.name}`,
  ].join('\n');
}

function enumDef(t: TypeDef, idx: TypeIndex, nest?: NestedParts): string {
  const cases = (t.values ?? []).map(v => v.name).filter(Boolean);
  const first = cases[0] ?? 'unknown';
  // Cases that appear somewhere as a fixed type (`X.fall.type`) need their own givens
  // compared without backticks — an imported value keeps them (`` `Ohne Angabe` ``)
  const fixed = fixedCasesOf(t.id, idx).filter(c => cases.some(v => caseName(v) === c));
  return [
    `enum ${t.name}:`,
    `  case ${cases.length ? cases.map(caseIdent).join(', ') : 'unknown'}`,
    '',
    `object ${t.name}:`,
    `  given ApiSchema[${t.name}]  = deriveEnumApiSchema`,
    ...fixed.map(c => `  given ApiSchema[${t.name}.${caseIdent(c)}.type] = deriveEnumApiSchema`),
    `  given InOutCodec[${t.name}] = deriveEnumInOutCodec`,
    ...fixed.map(c => `  given InOutCodec[${t.name}.${caseIdent(c)}.type] = deriveEnumValueInOutCodec`),
    '',
    `  lazy val example = ${t.name}.${caseIdent(first)}`,
    ...nestedTail(nest),
    `end ${t.name}`,
  ].join('\n');
}

/** `Docs.\`Contract-A\`.Data` → ['Docs', '\`Contract-A\`', 'Data'] — a dot in backticks stays */
export function scalaPath(name: string): string[] {
  return name.match(/(?:`[^`]*`|[^.`])+/g) ?? [];
}

/** Where a class in the companion of another lives: that class, the objects in between, its own name */
export interface NestedAt { type: TypeDef; host: TypeDef; objects: string[]; own: string }

/**
 * The classes of the lists «Klassen» / «Auswahlen» — not the In/Out of an interaction, not In,
 * Out, InitIn or InConfig of the process. Only they hold others in their companion, and only they
 * are held: one rule for the export and the list (see typeTree.ts).
 */
export const ownClass = (t: TypeDef) => !t.root && !t.processOut && !t.initIn && !t.inConfig && !t.interactionId;
/** a class that can hold others in its companion — an own class with a plain name */
const canHost = (h: TypeDef) => ownClass(h) && !!h.name && scalaPath(h.name).length === 1;
/** the class a name with a path is in (its first part) — among `hosts` by name */
const placeOf = (t: TypeDef, hosts: Map<string, TypeDef>): NestedAt | null => {
  if (!ownClass(t)) return null;
  const path = scalaPath(t.name ?? '');
  const host = path.length < 2 ? undefined : hosts.get(path[0]);
  return host && host.id !== t.id ? { type: t, host, objects: path.slice(1, -1), own: path[path.length - 1] } : null;
};
const hostsByName = (types: Iterable<TypeDef>) => {
  const out = new Map<string, TypeDef>();
  for (const h of types) if (canHost(h) && !out.has(h.name)) out.set(h.name, h);
  return out;
};

/**
 * A class in the companion of another class of the data model, named with its Scala path
 * (`Docs.\`Contract-A\`.Data` lives in `object Docs:` ⏎ `object \`Contract-A\`:`):
 * the class it is in, the objects in between and its own name — null for every other class.
 */
export function nestedIn(t: TypeDef, types: Iterable<TypeDef>): NestedAt | null {
  return placeOf(t, hostsByName(types));
}

/** All classes in a companion, per id of the class they are in — in one pass */
export function nestedIndex(types: Iterable<TypeDef>): Map<string, NestedAt[]> {
  const all = [...types];
  const hosts = hostsByName(all);
  const out = new Map<string, NestedAt[]>();
  for (const t of all) {
    const at = placeOf(t, hosts);
    if (at) out.set(at.host.id, [...(out.get(at.host.id) ?? []), at]);
  }
  return out;
}

/** the classes in the companion of `t` — with their place in it */
const nestedOf = (t: TypeDef, idx: TypeIndex) => idx.nested.get(t.id) ?? [];

/**
 * The classes in the companion of `t`, rendered: per object right under the companion
 * (`` `Contract-A` ``) its content, and the classes directly in it. The writers of the companion
 * (`companion`, `enumDef`, `adtDef`) put them in - an ADT into the object of its case where it has one.
 */
interface NestedParts { objects: Map<string, string>; direct: string[] }
function nestedParts(t: TypeDef, idx: TypeIndex): NestedParts {
  const kids = nestedOf(t, idx);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const here = (prefix: string[]) => kids.filter(x => same(x.objects, prefix)).map(x => renderType({ ...x.type, name: x.own }, scopedTo(idx, t, x.objects, x)));
  const below = (prefix: string[]) => [...new Set(kids.filter(x => x.objects.length > prefix.length && same(x.objects.slice(0, prefix.length), prefix))
    .map(x => x.objects[prefix.length]))];
  const block = (prefix: string[]): string => [
    ...here(prefix),
    ...below(prefix).map(o => `object ${o}:\n${indent(block([...prefix, o]))}\nend ${o}`),
  ].join('\n\n');
  return { objects: new Map(below([]).map(o => [o, block([o])])), direct: here([]) };
}

/**
 * The index as seen from inside the companion of `host`, in the objects `objects`: a class of this
 * companion that lies in an object around has its bare name - in `object Docs:` ⏎ `object Plain:`
 * `Docs.Plain.Rec` is `Rec` and `Docs.Address` is `Address`, as one writes it by hand. Where an
 * object nearer by has a class of that name, and for one of another object, it keeps its path.
 * `self`: the class being written - its own companion is the innermost scope.
 */
function scopedTo(idx: TypeIndex, host: TypeDef, objects: string[], self?: NestedAt): TypeIndex {
  const kids = nestedOf(host, idx);
  if (!kids.length) return idx;
  const bare = (s: string) => s.replace(/`/g, '');
  const key = (path: string[]) => path.map(bare).join('/');
  // what each object of the companion declares
  const members = new Map<string, Set<string>>();
  const declare = (path: string[], name: string) => {
    const at = members.get(key(path)) ?? new Set<string>();
    members.set(key(path), at.add(bare(name)));
  };
  for (const v of host.kind === 'enum' ? host.values ?? [] : []) if (v.name) declare([], v.name);
  for (const k of kids) {
    k.objects.forEach((o, i) => declare(k.objects.slice(0, i), o));
    declare(k.objects, k.own);
    for (const v of k.type.kind === 'enum' ? k.type.values ?? [] : []) if (v.name) declare([...k.objects, k.own], v.name);
  }
  const scope = self ? [...objects, self.own] : objects;
  // its bare name where the class is of an object around - and none nearer by has that name
  const nameHere = (k: NestedAt): string => {
    const n = k.objects.length;
    const around = n <= objects.length && k.objects.every((o, x) => bare(o) === bare(objects[x]));
    const hidden = scope.slice(n).some((_, x) => members.get(key(scope.slice(0, n + x + 1)))?.has(bare(k.own)));
    return around && !hidden ? k.own : k.type.name;
  };
  const byId = new Map(idx.byId), pathOf = new Map<string, string>();
  for (const k of kids) {
    // a class of another domain keeps the name of the catalog
    if (idx.referenced.has(k.type.id)) continue;
    byId.set(k.type.id, { ...k.type, name: nameHere(k) });
    pathOf.set(k.type.id, k.type.name);
  }
  return { ...idx, byId, pathOf, nameOf: ref => (pathOf.has(ref) ? byId.get(ref)!.name : idx.nameOf(ref)) };
}

/** what goes at the end of the companion: the classes in it, then the objects nobody else took */
function nestedTail(parts: NestedParts | undefined, taken: Set<string> = new Set()): string[] {
  if (!parts) return [];
  const blocks = [...parts.direct, ...[...parts.objects].filter(([o]) => !taken.has(o)).map(([o, b]) => `object ${o}:\n${indent(b)}\nend ${o}`)];
  return blocks.length ? ['', indent(blocks.join('\n\n'))] : [];
}

/** A type as Scala source code (without package/imports). */
export function renderType(t: TypeDef, idx: TypeIndex): string {
  // as the domain has it: `@description("…")` before the class, otherwise a Scaladoc
  const head = t.description ? `${t.descriptionAnnotation ? descriptionLine(t.description) : scaladoc(t.description)}\n` : '';
  // the classes in its companion go in with it (see nestedParts)
  const nest = nestedOf(t, idx).length ? nestedParts(t, idx) : undefined;
  return t.kind === 'enum'
    ? `${head}${isAdt(t) ? adtDef(t, idx, nest) : enumDef(t, idx, nest)}`
    // the parameters of the class are outside its companion - only in it the short names apply
    : `${head}${caseClass(t, idx)}\n\n${companion(t, nest ? scopedTo(idx, t, []) : idx, nest)}`;
}

// ── Interactions ─────────────────────────────────────────────────────────────
//
// Each interaction becomes its own object with the matching DSL trait; `In`
// and `Out` live in it, not in `schema/`. If a type is missing (or has no field), it says
// `NoInput` / `NoOutput` — just as the domain writes it too.
/**
 * The Scala name behind an alias of In or Out (see Interaction.inAlias):
 * `OrderCardUT.In` — the member of another interaction or a type of the domain.
 */
export function aliasName(ref: string | undefined, spec: ProcessSpec, idx: TypeIndex): string | null {
  if (!ref?.trim()) return null;
  if (ref.startsWith(DOMAIN_PREFIX)) return idx.domainOf(ref)?.name ?? null;
  const dot = ref.lastIndexOf('.');
  const other = (spec.interactions ?? []).find(i => i.id === ref.slice(0, dot));
  return other?.name ? `${other.name}.${ref.slice(dot + 1)}` : null;
}

/**
 * The examples of the other cases of an enum `In` / `Out` (`.withEnumInExample(In.Simple.example)`):
 * a worker fetches the variables its In names - by the fields of its example, so without them
 * only those of the first case arrive and no other case can be read. `used`: the case whose
 * example is passed already (default the first).
 */
export function otherCaseExamples(t: TypeDef | null | undefined, name: string, idx: TypeIndex, opts: { minimal?: boolean; used?: string } = {}): string[] {
  if (!t || !isAdt(t)) return [];
  const cases = (t.values ?? []).filter(v => v.name);
  const common = finished(t.fields, idx);
  // a case with fields has an example of its own, one without is its own value
  const own = (v: EnumValue) => common.some(f => !f.defValue?.trim() || !!v.order?.includes(f.name)) || finished(v.fields, idx).length > 0;
  const used = opts.used ?? (cases[0] ? caseIdent(cases[0].name) : '');
  return cases.filter(v => caseIdent(v.name) !== used)
    .map(v => `.withEnum${name}Example(${name}.${caseIdent(v.name)}${own(v) ? `.example${opts.minimal ? 'Minimal' : ''}` : ''})`);
}

/** `X.example` with differing values: `X.example.copy(a = false)` */
const withCopy = (expr: string, values: Record<string, string> | undefined): string => {
  const entries = Object.entries(values ?? {}).filter(([k, v]) => k.trim() && v.trim());
  return entries.length ? `${expr}.copy(${entries.map(([k, v]) => `${k} = ${v.trim()}`).join(', ')})` : expr;
};

/**
 * Whose `example` takes the differing values. An ADT's `example` is typed with the enum, which
 * has no `.copy` — so the values go to a case example (typed with the case): the first case that
 * has all of them, else the first case with fields.
 */
const copyTarget = (t: TypeDef, name: string, values: Record<string, string> | undefined): string => {
  const keys = Object.entries(values ?? {}).filter(([k, v]) => k.trim() && v.trim()).map(([k]) => k);
  if (!keys.length || !isAdt(t)) return name;
  const common = (t.fields ?? []).map(f => f.name).filter(Boolean);
  const cases = (t.values ?? []).filter(v => v.name && (common.length || v.fields?.some(f => f.name)));
  const fits = cases.find(v => keys.every(k => common.includes(k) || (v.fields ?? []).some(f => f.name === k)));
  const c = fits ?? cases[0];
  return c ? `${name}.${caseIdent(c.name)}` : name;
};

export function renderInteraction(ia: Interaction, spec: ProcessSpec, idx: TypeIndex): string {
  const meta = INTERACTION_META[ia.kind];
  const types = spec.types ?? [];
  const typeOf = (id: string | undefined) => types.find(t => t.id === id) ?? null;
  const inType = meta.hasIn ? typeOf(ia.inTypeId) : null;
  const outType = meta.hasOut ? typeOf(ia.outTypeId) : null;

  const lines: string[] = [];
  // the description is the `descr` of the object - the export does not add it a second time as
  // a doc comment; the comment the code has above the object is written back as it is
  if (ia.doc?.trim()) lines.push(scaladoc(ia.doc));
  lines.push(`object ${ia.name} extends ${meta.dsl}:`);
  lines.push('');
  lines.push(`  val ${meta.keyName} = ${scalaKey(ia.key ?? ia.name ?? '')}`);
  // the DSL requires `descr` (BpmnDsl) — empty if there is none
  lines.push(descrLine(ia));
  lines.push('');

  const others: string[] = [];
  const member = (t: TypeDef | null, name: 'In' | 'Out') => {
    const values = name === 'In' ? ia.inExample : ia.outExample;
    // another type: `type In = OrderCardUT.In` — its example, with the differing values
    const ref = name === 'In' ? ia.inAlias : ia.outAlias;
    // the other member of the same object (`type Out = In`) is visible without its object
    const other = name === 'In' ? 'Out' : 'In';
    const alias = ref === `${ia.id}.${other}` ? other : aliasName(ref, spec, idx);
    if (alias) {
      lines.push(`  type ${name} = ${alias}`);
      lines.push('');
      return withCopy(`${alias}.example`, values);
    }
    // no class, or one without a field or case (prepared, never filled): `NoInput` / `NoOutput`
    const none = name === 'In' ? 'NoInput' : 'NoOutput';
    if (!t || (!(t.fields ?? []).some(f => f.name.trim()) && !(t.values ?? []).some(v => v.name.trim()))) {
      lines.push(`  type ${name} = ${none}`);
      lines.push('');
      return `${none}()`;
    }
    // the class under the name the code gives it (`case class Input` of a message) - else `In` / `Out`
    const cls = (name === 'In' ? ia.inName?.trim() : undefined) || name;
    lines.push(indent(renderType({ ...t, name: cls }, idx), '  '));
    lines.push('');
    const target = copyTarget(t, cls, values);
    // the other cases of an enum: their fields are variables too (a decision has no such examples)
    if (ia.kind !== 'decision') others.push(...otherCaseExamples(t, cls, idx, target === cls ? {} : { used: target.slice(cls.length + 1) }));
    return withCopy(`${target}.example`, values);
  };

  const inExpr = meta.hasIn ? member(inType, 'In') : null;
  let factory = meta.factory;
  let outExpr: string | null;
  if (ia.kind === 'decision') {
    // DMN Decision (Orchescala, BpmnDecisionDsl): the factory by the
    // result shape — a simple value is the one field of the Out
    const form = ia.decisionResult ?? 'singleResult';
    factory = form;
    const value = dmnValueField(outType);
    if ((form === 'singleEntry' || form === 'collectEntries') && value) {
      const bare = { ...value, optional: false, collection: false, map: false };
      // the value's example in an `object Out`, as for a class - the decision names `Out.example`
      lines.push(`  type Out = ${fieldType(bare, idx)}`);
      lines.push('');
      lines.push('  object Out:');
      lines.push(`    lazy val example        = ${exampleValue(bare, idx)}`);
      lines.push('    lazy val exampleMinimal = example');
      lines.push('');
      outExpr = form === 'collectEntries' ? 'Seq(Out.example)' : 'Out.example';
    } else {
      const ex = member(outType, 'Out');
      outExpr = form === 'resultList' ? `Seq(${ex})` : ex;
    }
  } else {
    outExpr = meta.hasOut ? member(outType, 'Out') : null;
  }

  const args = [inExpr, outExpr].filter(Boolean);
  if (args.length) {
    lines.push(`  lazy val example = ${factory}(`);
    lines.push(`    ${args.join(',\n    ')}`);
    lines.push(`  )${others.join('')}`);
  } else lines.push(`  lazy val example = ${factory}()`);
  lines.push(`end ${ia.name}`);
  return lines.join('\n');
}

/** The one field of the Out of a DMN Decision that returns a simple value — otherwise null. */
function dmnValueField(out: TypeDef | null): Field | null {
  const fields = (out?.fields ?? []).filter(f => f.name?.trim());
  return out?.kind === 'case' && fields.length === 1 ? fields[0] : null;
}

/** Simple values of a DMN column (DmnValueType in Orchescala) — plus a choice (enum) */
const DMN_VALUE_TYPES = new Set(['String', 'Boolean', 'Int', 'Long', 'Double', 'LocalDate', 'LocalDateTime']);

/**
 * What a DMN Decision requires (Orchescala, BpmnDecisionDsl): every field of the
 * `In` is a simple value (a column of the table) — likewise those of the
 * `Out`; with `singleEntry` / `collectEntries` the `Out` has exactly one field.
 */
export function dmnIssues(ia: Interaction, types: TypeDef[], model: Model | null = null): string[] {
  if (ia.kind !== 'decision') return [];
  const byId = new Map(types.map(t => [t.id, t]));
  // a choice of the catalog (`DocumentInfoDmn.ContractCreateBehavior`): plain values, no case with fields
  const domainChoice = (type: string): boolean => {
    const id = parseDomainRef(type);
    const d = (model?.domainTypes ?? []).find(t => (id ? t.id === id : t.name === type));
    return d?.kind === 'enum' && !d.cases?.some(c => c.fields?.length);
  };
  const simple = (f: Field) => !f.collection && !f.map
    && (DMN_VALUE_TYPES.has(f.type) || (byId.get(f.type)?.kind === 'enum' && !isAdt(byId.get(f.type)!)) || domainChoice(f.type));
  const out: string[] = [];
  const check = (t: TypeDef | undefined, member: 'In' | 'Out') => {
    for (const f of (t?.fields ?? []).filter(x => x.name?.trim())) {
      if (!simple(f)) out.push(`${member}.${f.name}: in einer DMN geht nur ein einfacher Wert (String, Boolean, Int, Long, Double, LocalDate, LocalDateTime oder eine Auswahl).`);
    }
  };
  const inT = ia.inTypeId ? byId.get(ia.inTypeId) : undefined;
  const outT = ia.outTypeId ? byId.get(ia.outTypeId) : undefined;
  check(inT, 'In');
  check(outT, 'Out');
  const form = ia.decisionResult ?? 'singleResult';
  if ((form === 'singleEntry' || form === 'collectEntries') && outT && !dmnValueField(outT)) {
    out.push(`${form}: das Out ist ein einfacher Wert — es braucht genau ein Feld (sein Typ ist der Wert).`);
  }
  return out;
}

// ── InConfig and InitIn ──────────────────────────────────────────────────────
//
// Neither belongs in the specification — they follow from it:
//
//  · `InConfig` from the loops (timer, counter, maximum) and from every
//    step whose result can be overridden for tests (`…Mock`) —
//    plus the own adjustment knobs that the class builder maintains as the type
//    `inConfig`; they come first and win on equal names.
//  · `InitIn` from the outputs of the init worker — the step whose topic
//    is the process itself.
//
// That is why the generator creates them instead of having them entered.
const DEFAULT_BY_KIND: Record<'timer' | 'max' | 'counter', { type: string; value: string; descr: string }> = {
  timer:   { type: 'Iso8601Duration', value: '"PT1M"', descr: 'Wartezeit vor dem nächsten Versuch (ISO 8601).' },
  counter: { type: 'Int', value: '1', descr: 'Zähler der Versuche — mit `1` initialisieren.' },
  max:     { type: 'Int', value: '10', descr: 'Höchstzahl der Versuche.' },
};

export function renderInConfig(spec: ProcessSpec, imports: Set<string>, idx?: TypeIndex): string {
  const own = (spec.types ?? []).find(t => t.inConfig);
  const ownFields = own && idx ? finished(own.fields, idx) : [];
  const seen = new Set<string>(ownFields.map(f => f.name));
  if (own && idx) for (const l of importsOf(own, idx)) imports.add(l);
  const params: string[] = ownFields.map(f => {
    const d = fieldDescription(f) ? `${fieldDescription(f)}\n` : '';
    const fixed = fixedCaseValue(f, idx!);
    const def = fixed ? ` = ${fixed}` : defaultClause(f, idx!) || (f.optional ? ' = None' : '');
    return `${d}${scalaName(f.name)}: ${fieldType(f, idx!)}${def}`;
  });
  for (const { name, kind, default: given, timerKind } of loopSettings(spec)) {
    if (seen.has(name)) continue;
    seen.add(name);
    const d = DEFAULT_BY_KIND[kind];
    // a timer of an event: its default from the specification (`P7D`) — a
    // point in time or cycle is not a duration, so text
    const type = timerKind && timerKind !== 'duration' ? 'String' : d.type;
    const value = given ? JSON.stringify(given) : d.value;
    const descr = timerKind
      ? `${{ duration: 'Wartezeit', date: 'Zeitpunkt', cycle: 'Zyklus' }[timerKind]} des Timers (ISO 8601)${given ? '' : ' — Vorgabe prüfen'}.`
      : d.descr;
    params.push(`${descriptionLine(descr)}\n${name}: ${type} = ${value}`);
  }
  for (const step of mockableSteps(spec)) {
    // Only steps with a chosen mock. The type is the `Out` of the called
    // object or the service response — derived from the identifier, including the import.
    if (!step.mockKind) continue;
    const ref = step.serviceId ?? step.calledProcess ?? step.topic;
    if (!ref) continue;
    const { object, pkg, uncertain } = idx ? idx.objectOf(ref) : deriveObject(ref);
    const field = mockFieldOf(step);
    const importLine = `import ${pkg}.${object}${uncertain ? '  // Pfad prüfen' : ''}`;
    // an own field (from the domain) comes first — it needs the import if it names the object
    const ownField = ownFields.find(f => f.name === field);
    if (ownField && idx && fieldType(ownField, idx).includes(`${object}.`)) imports.add(importLine);
    if (seen.has(field)) continue;
    seen.add(field);
    imports.add(importLine);
    const type = step.mockKind === 'service' ? `MockedServiceResponse[${object}.ServiceOut]` : `${object}.Out`;
    // as in the projects: the description shows an example of the mock as JSON — for a
    // service the response from its `example` (every ServiceTask has it, `ServiceOut.mock` not always)
    const example = step.mockKind === 'service' ? `${object}.example.defaultServiceOutMock` : `${object}.Out.example`;
    params.push(`@description(serviceOrProcessMockDescr(${example}))\n`
      + `${field}: Option[${type}] = None`);
  }
  if (!params.length) return '';
  return [
    'case class InConfig(',
    indent(params.join(',\n'), '    '),
    ')',
    '',
    'object InConfig:',
    '  given ApiSchema[InConfig]  = deriveApiSchema',
    '  given InOutCodec[InConfig] = deriveInOutCodec',
    'end InConfig',
  ].join('\n');
}

/**
 * Default values are never in a class — only in the `InConfig`, where they are
 * configurations. For the `In` of the process a default only makes sense for an
 * **optional** field: the field stays `Option[…]`, and the init worker
 * sets the same field in the `InitIn` — mandatory there — to the value from the `In`
 * or the default:
 *
 *   In      debitAccountForFee: Option[Int]
 *   InitIn  debitAccountForFee: Int
 *   Worker  InitIn(debitAccountForFee = in.debitAccountForFee.getOrElse(90))
 */
export function defaultsForInit(spec: ProcessSpec, idx: TypeIndex): Field[] {
  const root = (spec.types ?? []).find(t => t.root && t.kind === 'case');
  return finished(root?.fields, idx)
    .filter(f => f.optional && f.default?.trim())
    .map(f => ({ ...f, optional: false }));
}

/** Where a default is used: in the InConfig, and for optional fields of the process input. */
export function defaultIsUsed(t: TypeDef, f: Field): boolean {
  return !!t.inConfig || !!t.initIn || (!!t.root && t.kind === 'case' && !!f.optional);
}

/**
 * `InitIn` — the fields follow from the outputs of the init worker, but the
 * **types** are not there. That is why the class builder creates a
 * type for it (`initIn`) that is edited like any other. Plus the
 * fields with a default from the `In` (see `defaultsForInit`).
 */
export function renderInitIn(spec: ProcessSpec, idx: TypeIndex): string {
  const t = (spec.types ?? []).find(t => t.initIn);
  const own = finished(t?.fields, idx);
  const fromIn = defaultsForInit(spec, idx).filter(f => !own.some(o => o.name === f.name));
  if (!own.length && !fromIn.length) return '';
  return renderType({ ...(t ?? { id: 'initIn', kind: 'case' as const }), name: 'InitIn', fields: [...own, ...fromIn] }, idx);
}

/**
 * What the init worker returns in `customInit` when the `In` has defaults —
 * the other fields of the InitIn are `???` until the worker sets them. `null`: no defaults.
 */
export function initInExpression(spec: ProcessSpec, idx: TypeIndex, model: Model | null = null): string | null {
  return initInParts(spec, idx, model)?.expression ?? null;
}

/**
 * `initInExpression` with what the worker has to import for it: a class or an enum of the catalog
 * is written by its name (`NewAddress(…)`), its import goes along - unless two of them, or one and
 * a type of the process, share the name: those stay with their package.
 */
export function initInParts(spec: ProcessSpec, idx: TypeIndex, model: Model | null = null): { expression: string; imports: string[] } | null {
  const fromIn = defaultsForInit(spec, idx);
  const own = finished((spec.types ?? []).find(t => t.initIn)?.fields, idx);
  if (!fromIn.length && !own.some(o => o.initFrom?.trim())) return null;
  const args = fromIn.map(f => {
    const r = scalaDefault(f, idx);
    const value = r.scala ?? `??? /* TODO ${(r.issue ?? '').replace(/\*\//g, '* /')} */`;
    return `  ${scalaName(f.name)} = in.${scalaName(f.name)}.getOrElse(${value})`;
  });
  // the worker computes the other fields of the InitIn: what has a mapping from the In as Scala,
  // the rest `???` instead of the example values - so it fails until it is implemented
  const types = spec.types ?? [];
  let known: TypeDef[] | null = null;
  const vars = new Map<string, ScalaVar>(fieldAccess(types.find(t => t.root)).map(({ field: f, scala, optional, byCase }) => [f.name, {
    scala, type: caseType(f.type, f.enumCase), optional, collection: !!f.collection, ...(byCase ? { byCase } : {}),
    ...(leastOfList(f) ? { least: leastOfList(f) } : {}),
  }]));
  const rest = own.filter(o => !fromIn.some(f => f.name === o.name)).map(o => {
    if (!o.initFrom?.trim()) return `  ${scalaName(o.name)} = ??? /* TODO set it in the InitWorker */`;
    known ??= [...types, ...catalogClasses(types, model)];
    const v = forTarget(mappingToScala(o.initFrom, vars, known, o), !!o.optional);
    return `  ${scalaName(o.name)} = ${v.needed ? `${v.scala}.getOrElse(??? /* TODO ${o.name} may be missing in the In */)` : v.scala}`;
  });
  let expression = `InitIn(\n${[...args, ...rest].join(',\n')}\n)`;
  const imports: string[] = [];
  const external = ((known ?? []) as Array<TypeDef & { qualified?: string }>).filter(t => t.qualified);
  // the longest first: a name that is the start of another one must not cut into it
  for (const t of [...external].sort((a, b) => b.qualified!.length - a.qualified!.length)) {
    const q = t.qualified!;
    // `GetClient.In`: the object is what is imported
    const pkg = q.slice(0, q.length - t.name.length - 1);
    const top = t.name.split('.')[0];
    const clash = external.some(o => o !== t && o.name.split('.')[0] === top && o.qualified !== q)
      || types.some(o => o.name === top) || ['In', 'Out', 'InitIn', 'InConfig'].includes(top);
    const at = new RegExp(`(?<![\\w.])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'g');
    if (clash || !pkg || !at.test(expression)) continue;
    expression = expression.replace(at, t.name);
    imports.push(`${pkg}.${top}`);
  }
  return { expression: sharedPaths(expression), imports: [...new Set(imports)].sort() };
}

/**
 * A path of the In that is read again and again (`in.renters.head.newAddress.street`, `….place`):
 * a local value for what they share - `val newAddress = in.renters.head.newAddress`, on the lines
 * before the expression. Only a sure path (fields, `head`, `last`, an index) - the longest that
 * is read at least three times.
 */
export function sharedPaths(expression: string): string {
  const SEG = String.raw`\.(?:\`[^\`]+\`|[A-Za-z_]\w*)(?:\(\d+\))?`;
  const vals: string[] = [];
  let body = expression;
  for (let round = 0; round < 5; round++) {
    const counts = new Map<string, number>();
    // the values so far read a path too (`val newAddress = in.renters.head.newAddress`)
    for (const m of [...vals, body].join('\n').matchAll(new RegExp(String.raw`(?<![\w.])in(?:${SEG})+`, 'g'))) {
      const segs = m[0].match(new RegExp(SEG, 'g')) ?? [];
      // what goes on after it (`.street`) - so the last part never counts
      for (let n = 2; n < segs.length; n++) {
        const prefix = `in${segs.slice(0, n).join('')}`;
        counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
      }
    }
    const best = [...counts].filter(([, c]) => c >= 3).sort((a, b) => b[0].length - a[0].length || b[1] - a[1])[0];
    if (!best) break;
    const [prefix] = best;
    const parts = prefix.split('.').map(p => p.replace(/\(\d+\)$/, '').replace(/\`/g, ''));
    const last = parts[parts.length - 1];
    const base = ['head', 'last', 'headOption', 'lastOption'].includes(last) || !/^[A-Za-z_]\w*$/.test(last)
      ? `${parts[parts.length - 2]?.replace(/\W/g, '') || 'value'}${last.startsWith('last') ? 'Last' : 'First'}` : last;
    let name = base === 'in' ? 'value' : base;
    for (let i = 2; vals.some(v => v.startsWith(`val ${name} =`)) || new RegExp(String.raw`(?<![\w.])${name}\b`).test(body); i++) name = `${base}${i}`;
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const shared = new RegExp(String.raw`(?<![\w.])${escaped}(?=\.)`, 'g');
    body = body.replace(shared, name);
    // before the values that read it
    vals.splice(0, vals.length, `val ${name} = ${prefix}`, ...vals.map(v => v.replace(shared, name)));
  }
  if (!vals.length) return expression;
  // the values, then the expression - without braces, the helper indents them as the body of the method
  return [...vals, body].join('\n');
}

/**
 * `val descr` of an interaction: an expression from the domain verbatim, otherwise the
 * text — multi-line as `"""…""".stripMargin`, as usual in the domain.
 */
function descrLine(ia: Interaction): string {
  // not an expression cut off in the middle of a concatenation (`"…, " +`) — that does not compile
  if (ia.descrExpr?.trim() && !/\+\s*$/.test(ia.descrExpr.trim())) return `  val descr: String = ${ia.descrExpr.trim()}`;
  const text = (ia.descr ?? '').trim();
  if (!text.includes('\n')) return `  val descr: String = ${proseLiteral(text)}`;
  const [first, ...rest] = text.split('\n');
  return [`  val descr: String =`, `    ${tripleOpen(text, PROSE)}${tripleText(first, text, PROSE)}`, ...rest.map(l => `      |${tripleText(l, text, PROSE)}`), '      |""".stripMargin'].join('\n');
}

/** The description of the process for the helper: `// descr: erste Zeile`, then `// descr| …` per line. */
export function descrComment(text: string | undefined): string[] {
  const lines = (text ?? '').trim().split('\n').map(l => escape(l.trimEnd()));
  if (!lines[0]) return [];
  return [`// descr: ${lines[0]}`, ...lines.slice(1).map(l => (l ? `// descr| ${l}` : '// descr|'))];
}

// ── Files ────────────────────────────────────────────────────────────────────
export interface ScalaFile {
  /** Path relative to the project */
  path: string;
  content: string;
  /** true = insert into the existing process object, not as a new file */
  insert?: boolean;
  /** Bracket: the own block or event subprocess the interaction belongs to */
  section?: string;
}

// Only what the type really needs: Iron refinements and service objects
// bring their imports along, everything else Orchescala provides via the
// package export.
/** All fields of a type — for an ADT the shared ones and those of all cases. */
export function allFields(t: TypeDef): Field[] {
  return t.kind === 'enum' ? [...(t.fields ?? []), ...(t.values ?? []).flatMap(v => v.fields ?? [])] : (t.fields ?? []);
}

/** `allFields`, each name once (the first) — what a mapping of an In can read, as for the In of a process. */
export function fieldsOnce(t: TypeDef | undefined): Field[] {
  const seen = new Set<string>();
  return (t ? allFields(t) : []).filter(f => f.name && !seen.has(f.name) && !!seen.add(f.name));
}

/**
 * How the code reads each field of an In (`in`): a field of the class, or a
 * shared field of an ADT, directly — `in.clientKey`. A field of some cases only
 * through a match, optional where a case does not have it:
 * `(in match { case v: In.ByKeys => Some(v.clientKeys); case _ => None })`.
 */
export function fieldAccess(t: TypeDef | undefined, typeName = 'In', at = 'in'): Array<{ field: Field; scala: string; optional: boolean; byCase?: CaseAccess }> {
  if (!t) return [];
  const shared = (t.fields ?? []).filter(f => f.name);
  const out: Array<{ field: Field; scala: string; optional: boolean; byCase?: CaseAccess }> =
    shared.map(f => ({ field: f, scala: `${at}.${scalaIdent(f.name)}`, optional: !!f.optional }));
  if (t.kind !== 'enum') return out;
  const cases = (t.values ?? []).filter(v => v.name);
  const caseRef = (c: EnumValue) => `${typeName}.${caseIdent(c.name)}`;
  const seen = new Set(shared.map(f => f.name));
  for (const v of cases) for (const f of v.fields ?? []) {
    if (!f.name || seen.has(f.name)) continue;
    seen.add(f.name);
    const holders = cases.flatMap(c => { const g = (c.fields ?? []).find(x => x.name === f.name); return g ? [{ c, g }] : []; });
    const everywhere = holders.length === cases.length;
    const optional = !everywhere || holders.some(h => h.g.optional);
    const arms = holders.map(({ c, g }) => `case v: ${caseRef(c)} => ${optional && !g.optional ? `Some(v.${scalaIdent(f.name)})` : `v.${scalaIdent(f.name)}`}`);
    if (!everywhere) arms.push('case _ => None');
    const byCase: CaseAccess = {
      at,
      cases: cases.map(caseRef),
      own: Object.fromEntries(holders.map(({ c, g }) => [caseRef(c), { scala: `v.${scalaIdent(f.name)}`, optional: !!g.optional }])),
    };
    out.push({ field: { ...f, optional }, scala: `(${at} match { ${arms.join('; ')} })`, optional, byCase });
  }
  return out;
}

/**
 * A field of some cases of an ADT, case by case: in a match on the cases
 * (`case v: In.ByKey => …`) each case reads it as `v.clientKey` — or knows it
 * is not there. FEEL `if clientKey != null then … else …` becomes one match.
 */
export interface CaseAccess {
  /** what is matched: `in` */
  at: string;
  /** all cases of the ADT: `In.ByKey`, `In.Standard` */
  cases: string[];
  /** the cases that have the field — its Scala in such a case (`v.clientKey`) */
  own: Record<string, { scala: string; optional: boolean }>;
}

/**
 * The package lines of a file: split at `domain` — `package acme.product.domain`
 * and `package lilaSet.v2` —, so that everything from `acme.product.domain` is visible
 * without an import, as in the hand-written domain files. Without `domain` one line.
 */
export function packageClause(pkg: string): string {
  const parts = pkg.split('.');
  const at = parts.indexOf('domain');
  return at >= 0 && at < parts.length - 1
    ? `package ${parts.slice(0, at + 1).join('.')}\npackage ${parts.slice(at + 1).join('.')}`
    : `package ${pkg}`;
}

/** The package of the first package line (`acme.product.domain`) — its content needs no import */
const domainStem = (pkg: string): string | null => {
  const parts = pkg.split('.');
  const at = parts.indexOf('domain');
  return at >= 0 && at < parts.length - 1 ? parts.slice(0, at + 1).join('.') : null;
};

/**
 * Does the file of a class see a package of the own process without an import? The process
 * object and the interactions live in the package of the process and insert into existing files
 * (their imports are there already); a class under `schema/` is a file of its own in
 * `<pkg>.schema` — it does not see the package above it.
 */
const visibleWithoutImport = (pkg: string, t: TypeDef, ownPkg: string): boolean => {
  if (!ownPkg) return true;
  if (isSchemaClass(t)) return pkg === `${ownPkg}.schema`;
  return pkg === ownPkg || pkg.startsWith(`${ownPkg}.`);
};

export function importsOf(t: TypeDef, idx: TypeIndex): string[] {
  const lines: string[] = [];
  const fields = allFields(t).filter(f => isFinished(f, idx));
  // Iron needs no import: `:|` comes with the project's `-Yimports`, the constraints with `orchescala.domain` (refined.scala)
  const external = new Map<string, string>(); // importPath → note
  for (const f of fields) {
    // the example value from another project needs its import — derived
    // (`clientKey` → `defaultClientKey`) or named in the example (`defaultValidUntil`)
    const d = f.example?.trim() ? null : idx.defaultOf(f);
    if (d && !isAutoImported(d.pkg)) external.set(`${d.pkg}.${d.name}`, '');
    // the objects of a description from the domain (`SendProcessEvent.processName`, `Escalation.*`)
    if (f.descriptionExpr) for (const i of f.descriptionImports ?? []) external.set(i, '');
    for (const name of f.example?.match(/\bdefault[A-Z]\w*/g) ?? []) {
      // from the domain: the import of its file — or none if the value was visible there without one
      if (f.exampleImports) {
        const own = f.exampleImports.filter(i => importName(i) === name);
        for (const i of own) external.set(i, '');
        // … except via nested packages (`package acme.product` / `package domain`):
        // the export only splits the package line at `domain` (see packageClause) — a value
        // of the own project elsewhere needs the import (below it is dropped if visible)
        const named = own.length ? null : idx.defaultNamed(name);
        if (named && idx.home && (named.pkg === idx.home || named.pkg.startsWith(`${idx.home}.`))) external.set(`${named.pkg}.${named.name}`, '');
        continue;
      }
      // entered by hand: the value from the catalog
      const named = idx.defaultNamed(name);
      if (named && !isAutoImported(named.pkg)) external.set(`${named.pkg}.${named.name}`, '');
    }
    // the objects an example of the code names (`NeoValueWrapper.exampleDate`) - with the import of its file
    for (const i of f.exampleImports ?? []) {
      const name = importName(i);
      const pkg = importedPath(i).slice(0, importedPath(i).lastIndexOf('.'));
      if (/^[A-Z]/.test(name) && new RegExp(`\\b${name}\\.`).test(f.example ?? '') && !isAutoImported(pkg)) external.set(i, '');
    }
    // the alias of the domain the field is typed with — from another package it needs its import
    const alias = typeAliasOf(f);
    if (alias) {
      const aliasPkg = alias.importPath.slice(0, alias.importPath.lastIndexOf('.'));
      if (!isAutoImported(aliasPkg) && !visibleWithoutImport(aliasPkg, t, idx.ownPkg)) external.set(alias.importPath, '');
    }
    const dom = idx.domainOf(f.type);
    // what Orchescala brings along without an import (`ProcessStatus`) needs none
    if (dom) { if (!isAutoImported(dom.pkg)) external.set(dom.importPath, ''); continue; }
    // a class of another domain: imported there instead of created here
    const ref = idx.referenced.get(f.type);
    if (ref) { external.set(ref.importPath, ''); continue; }
    const svc = idx.serviceOf(f.type);
    if (svc) external.set(svc.importPath, svc.uncertain ? '  // Pfad prüfen — aus dem Service-Namen abgeleitet' : '');
  }
  // what lives directly in `acme.product.domain` the file sees via its first package line
  const stem = domainStem(idx.ownPkg);
  for (const [path, note] of [...external.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (stem && path.slice(0, path.lastIndexOf('.')) === stem) continue;
    lines.push(`import ${path}${note}`);
  }
  // a case named without its enum (`master: Create`): `import MasterData.*` - after the imports
  // that bring the enum itself
  const bare = new Set<string>();
  for (const f of fields) if (f.enumCase && f.enumCaseBare) bare.add(idx.nameOf(f.type));
  for (const v of t.values ?? []) for (const [name, n] of Object.entries(v.narrowed ?? {})) {
    const shared = n.bare ? (t.fields ?? []).find(f => f.name === name) : undefined;
    if (shared) bare.add(idx.nameOf(shared.type));
  }
  for (const name of [...bare].sort()) lines.push(`import ${name}.*`);
  // the classes in its companion are written with it — their imports too
  for (const { type: k } of nestedOf(t, idx)) for (const l of importsOf(k, idx)) if (!lines.includes(l)) lines.push(l);
  return lines;
}

function imports(t: TypeDef, idx: TypeIndex): string {
  const lines = importsOf(t, idx);
  return lines.length ? `\n${lines.join('\n')}\n` : '\n';
}

/**
 * Package path from project and process name: `globex.savings.domain.openSavings.v1`.
 *
 * If the process name carries no version and only repeats the project
 * (`globex-ordercard`), its last segment remains — a
 * hyphen would not be allowed in a package name.
 */
export function packageOf(spec: ProcessSpec, model: Model | null = null): string {
  // a frame with a package of its own — the API of a service collection
  if (typeof spec.ownPackage === 'string' && spec.ownPackage) return spec.ownPackage;
  const echt = domainHome(spec, model);
  if (echt) return echt.pkg;
  const project = (spec.project ?? '').split('-').filter(Boolean);
  const bare = spec.project && spec.name.startsWith(`${spec.project}-`)
    ? spec.name.slice(spec.project.length + 1)
    : spec.name;
  const m = /^([A-Za-z][A-Za-z0-9]*?)V(\d+)$/.exec(bare);
  const parts = bare.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const proc = m
    ? m[1]
    : parts.length > 1 && parts.join('-') === (spec.project ?? '')
      ? parts[parts.length - 1]
      : parts.map((x, i) => (i === 0 ? x : x.replace(/^(.)/, c => c.toUpperCase()))).join('') || 'process';
  const version = m ? `v${m[2]}` : 'v1';
  return [...project, 'domain', proc, version].join('.');
}

/**
 * Where this process really lives in the domain — recognizable by the
 * `val processName` of its object. Without a catalog entry only the
 * derivation from the process ID remains, and that is a guess:
 * `globex-ordercard` yields `ordercard`, but in the domain the
 * package is called `orderCard`.
 */
function domainHome(spec: ProcessSpec, model: Model | null): { pkg: string; object: string } | null {
  const id = spec.processId ?? spec.name;
  const treffer = (model?.domainTypes ?? []).find(t => t.processName === id && t.owner);
  return treffer ? { pkg: treffer.pkg, object: treffer.owner! } : null;
}

/** The Scala name of the process object: `OpenSavingsV1`, `OrderCard`. */
export function processObject(spec: ProcessSpec, model: Model | null = null): string {
  const echt = domainHome(spec, model);
  if (echt) return echt.object;
  const teil = packageOf(spec).split('.');
  const proc = teil[teil.length - 2] ?? spec.name;
  // without version — that is in the package (`openSavings.v1` → `OpenSavings`)
  return proc.replace(/^(.)/, c => c.toUpperCase());
}

function srcDir(spec: ProcessSpec, model: Model | null): string {
  return `01-domain/src/main/scala/${packageOf(spec, model).replace(/\./g, '/')}`;
}

/** Package of the own project: `acme-product` → `acme.product`. */
export const homeOf = (spec: ProcessSpec): string => (spec.project ?? '').split('-').filter(Boolean).join('.');

/** The imports of an interaction — those of its `In` and `Out` (catalog types, example values). */
function interactionImports(ia: Interaction, spec: ProcessSpec, idx: TypeIndex, pkg: string): string {
  const typeOf = (id: string | undefined) => (spec.types ?? []).find(t => t.id === id);
  // an alias does not need the fields — only its object, if it lives elsewhere
  const aliasImport = (ref: string | undefined): string[] => {
    const d = ref?.startsWith(DOMAIN_PREFIX) ? idx.domainOf(ref) : null;
    const owner = d ? d.owner ?? d.name.split('.')[0] : null;
    return d && owner && d.pkg !== pkg ? [`import ${d.pkg}.${owner}`] : [];
  };
  const lines = [...new Set([
    ...(ia.inAlias ? aliasImport(ia.inAlias) : typeOf(ia.inTypeId) ? importsOf(typeOf(ia.inTypeId)!, idx) : []),
    ...(ia.outAlias ? aliasImport(ia.outAlias) : typeOf(ia.outTypeId) ? importsOf(typeOf(ia.outTypeId)!, idx) : []),
    // the objects in a `descr` expression
    ...(ia.descrExpr ? (ia.descrImports ?? []).map(i => `import ${i}`) : []),
  ])];
  return lines.length ? `\n${lines.join('\n')}\n` : '';
}

/** All files that result from the data model. */
export function scalaFiles(spec: ProcessSpec, model: Model | null = null): ScalaFile[] {
  const types = spec.types ?? [];
  if (!types.length && !(spec.interactions ?? []).length) return [];
  const pkg = packageOf(spec, model);
  const idx = indexTypes(types, model, homeOf(spec), pkg);
  const dir = srcDir(spec, model);
  const out: ScalaFile[] = [];

  // Process object in the order of the domain: In, InitIn, InConfig, Out —
  // then whatever else is in the object (`enum CustomProcessStatus`)
  const objectName = processObject(spec, model);
  const processParts: string[] = [];
  const processImports = new Set<string>();
  const member = (t: TypeDef, name = t.name) => {
    for (const l of importsOf(t, idx)) processImports.add(l);
    processParts.push(indent(renderType({ ...t, name }, idx)));
  };
  for (const t of types.filter(t => t.root)) member(t, 'In');
  const initIn = renderInitIn(spec, idx);
  if (initIn) processParts.push(indent(initIn));
  // the own fields of the InitIn bring their imports along — those from the In the In already has
  const initInType = types.find(t => t.initIn);
  if (initIn && initInType) for (const l of importsOf(initInType, idx)) processImports.add(l);
  const inConfig = renderInConfig(spec, processImports, idx);
  if (inConfig) processParts.push(indent(inConfig));
  for (const t of types.filter(t => t.processOut && !t.root)) member(t, 'Out');
  // what is in the process object itself — there, not in schema/
  const inObject = (t: TypeDef) => inProcessObject(t, model, pkg);
  for (const t of types.filter(t => inObject(t) && t.name?.trim())) member(t);
  const init = initInParts(spec, idx, model);
  const customInit = init?.expression ?? null;
  // the pattern «Prozess-Bezeichnung» — without values there is nothing to write
  const labels = spec.processLabels?.de?.trim() || spec.processLabels?.fr?.trim() ? spec.processLabels : undefined;

  if (processParts.length) {
    out.push({
      path: `${dir}/${objectName}.scala`,
      insert: true,
      content: [
        ...(processImports.size
          ? ['// oben in der Datei ergänzen:', ...[...processImports].map(l => `// ${l}`), '']
          : []),
        // belongs in the worker, not in the domain — the helper inserts it there
        ...(customInit
          // what the worker imports for it - one line, before the expression
          ? [...(init?.imports.length ? [`// im InitWorker (imports): ${init.imports.join(', ')}`] : []),
            '// im InitWorker (customInit):', ...customInit.split('\n').map(l => `// ${l}`), '']
          : []),
        // for a new process object — an existing one keeps its `descr`
        // the whole description: the first line `// descr: …`, every further one `// descr| …`
        // (an older helper only reads the first)
        ...descrComment(spec.description),
        ...(labels ? [`// processLabels: ${escape(labels.de)} | ${escape(labels.fr)}`] : []),
        ...(spec.description?.trim() || labels ? [''] : []),
        `// in object ${objectName} einfügen`,
        '// (InConfig und InitIn werden aus dem Ablauf erzeugt — nicht von Hand pflegen)',
        '',
        processParts.join('\n\n'),
      ].join('\n'),
    });
  }

  // One file per interaction. The same signal at two places in the
  // flow is **one** object — otherwise the file would appear twice in the export.
  // First the main flow, then a bracket per own block or event subprocess
  // — the same as in the tree and in the data model.
  const blocks = blockIndex(spec.steps);
  const sectionOf = (ia: Interaction): string | undefined => {
    const ref = blocks.get(ia.stepId);
    if (!ref) return undefined;
    return ref.eventSub ? `Ereignis-Subprozess «${ref.head.name}»` : `Eigener Block «${ref.head.name}» — ${blockStart(ref.head)}`;
  };
  const geschrieben = new Set<string>();
  const sorted = [...(spec.interactions ?? [])].map((ia, i) => ({ ia, i, section: sectionOf(ia) }))
    .sort((a, b) => (a.section ? 1 : 0) - (b.section ? 1 : 0) || (a.section ?? '').localeCompare(b.section ?? '') || a.i - b.i);
  // an interaction whose step is no longer in the flow does not get into the code
  const stepIds = new Set(allSteps(spec.steps).map(s => s.id));
  for (const { ia, section } of sorted) {
    // without a name there would be `object  extends …` — only once it has one
    if (!ia.name?.trim() || geschrieben.has(ia.name) || !stepIds.has(ia.stepId)) continue;
    // already in another domain (other process, other project): referenced —
    // not created anew, otherwise the helper would create object and worker a second time
    if (interactionOrigin(ia, model, pkg).foreign) continue;
    geschrieben.add(ia.name);
    out.push({
      path: `${dir}/${ia.name}.scala`,
      content: `${packageClause(pkg)}\n${interactionImports(ia, spec, idx, pkg)}\n${section ? `// ${section}\n` : ''}${renderInteraction(ia, spec, idx)}\n`,
      ...(section ? { section } : {}),
    });
  }

  // a class of another domain is imported (see importsOf), not created
  // a class in the companion of another is written with that one (see nestedParts) - if that one
  // comes from another domain, it is not written here at all: checkTypes reports it
  const nested = new Set([...idx.nested.values()].flat().map(x => x.type.id));
  for (const t of types.filter(t => t.name?.trim() && isSchemaClass(t) && !inObject(t) && !idx.referenced.has(t.id) && !nested.has(t.id))) {
    out.push({
      path: `${dir}/schema/${t.name}.scala`,
      content: `${packageClause(`${pkg}.schema`)}\n${imports(t, idx)}\n${renderType(t, idx)}\n`,
    });
  }
  return out;
}

/** All files as one text — for checking, copying and for the AI. */
export function scalaBundle(spec: ProcessSpec, model: Model | null = null): string {
  const files = scalaFiles(spec, model);
  if (!files.length) return '// Noch kein Datenmodell — im Klassenbauer anlegen.';
  // Bracket: a heading as soon as an own block begins — and again
  // one when the shared classes (schema/) follow afterwards
  let section: string | undefined;
  return files.map(f => {
    const head = f.section !== section ? `// ${'═'.repeat(72)}\n// ${f.section ?? 'Gemeinsame Klassen'}\n// ${'═'.repeat(72)}\n\n` : '';
    section = f.section;
    return `${head}// ${'─'.repeat(72)}\n// ${f.path}${f.insert ? '  (in die bestehende Datei einfügen)' : ''}\n// ${'─'.repeat(72)}\n\n${f.content}`;
  }).join('\n\n');
}

// ── Checks ───────────────────────────────────────────────────────────────────
export interface TypeIssue {
  typeId: string; field?: string; message: string;
  /** a hint, not a defect — shown amber, does not mark the type as faulty */
  warn?: boolean;
  /** a better name, to take over with one click — for the field, the type or the enum value `value` */
  suggestion?: string;
  /** the enum value the suggestion is for */
  value?: string;
}

/**
 * A plain Scala name from what was typed: `Mein value` → `meinValue` (field),
 * `meine Klasse` → `MeineKlasse` (type), `ONLY GAMIFICATION` → `ONLY_GAMIFICATION`
 * (enum value in capitals), `Ohne Angabe` → `OhneAngabe`. `undefined` if none
 * is better (e.g. `type` — a word, but reserved).
 */
export function nameSuggestion(kind: 'field' | 'type' | 'value', raw: string): string | undefined {
  const name = raw.replace(/^`|`$/g, '');
  // umlauts and accents written out (`Größe` → `Groesse`, `Café` → `Cafe`) — no letter may get lost
  const ascii = name
    .replace(/Ä(?=[a-z])/g, 'Ae').replace(/Ö(?=[a-z])/g, 'Oe').replace(/Ü(?=[a-z])/g, 'Ue')
    .replace(/Ä/g, 'AE').replace(/Ö/g, 'OE').replace(/Ü/g, 'UE')
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/[\p{L}\p{N}]/u.test(ascii.replace(/[\x00-\x7f]/g, ''))) return undefined;
  const words = ascii.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!words.length) return undefined;
  const pascal = words.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  const lowerFirst = pascal.charAt(0).toLowerCase() + pascal.slice(1);
  const out = kind === 'type' ? pascal
    : kind === 'field' ? lowerFirst
      : words.every(w => w === w.toUpperCase()) ? words.join('_')
        : /^[a-z]/.test(words[0]) ? lowerFirst : pascal;
  return out !== name && /^[A-Za-z_]\w*$/.test(out) && !/^\d/.test(out) && !RESERVED.has(out) ? out : undefined;
}

const SCALA_NAME = /^[a-z][A-Za-z0-9]*$/;
/** a line break or other control character — a name in backticks ends on its line */
const CONTROL = /[\u0000-\u001f\u007f]/;
const TYPE_NAME = /^[A-Z][A-Za-z0-9]*$/;
/**
 * A field name as written in Scala: a reserved word (`type`) or a name that is
 * no plain identifier goes in backticks — the domain writes it so, the import
 * reads it without them. Plain means ASCII on purpose: `größe` is legal Scala, but it
 * is written `` `größe` `` (the same name) and gets a warning — process variables
 * and FEEL are safer in ASCII.
 */
export function scalaName(name: string): string {
  return RESERVED.has(name) || !/^[A-Za-z_]\w*$/.test(name) ? `\`${name}\`` : name;
}

const RESERVED = new Set(['type', 'val', 'var', 'def', 'class', 'object', 'case', 'match', 'new', 'with', 'given', 'end', 'for', 'if', 'else', 'true', 'false', 'null', 'import', 'package', 'extends', 'lazy', 'implicit', 'private', 'sealed', 'trait', 'enum', 'then', 'do', 'while', 'yield', 'return', 'this', 'super', 'try', 'catch', 'finally', 'throw', 'abstract', 'final', 'override', 'protected', 'forSome']);

/** A name Scala takes as it is: letters, digits, _ — not a keyword (`type`, `given`) and not `_` */
export const isPlainScalaName = (name: string) => /^[A-Za-z_]\w*$/.test(name) && !RESERVED.has(name) && name !== '_';

/** What would break the generated Scala code — directly in the UI. */
/** The cases of a choice (own or from the catalog), without backticks — null if the type is not one. */
export function casesOf(typeRef: string, idx: TypeIndex): string[] | null {
  // ADT case = own class, simple case = singleton type — both selectable
  const own = idx.byId.get(typeRef);
  if (own) return own.kind === 'enum' ? (own.values ?? []).map(v => caseName(v.name)).filter(Boolean) : null;
  const dom = idx.domainOf(typeRef);
  if (dom) return dom.kind === 'enum' && dom.values?.length ? dom.values.map(caseName) : null;
  return null;
}

/** An enum without fields — its cases are values, not an ADT. */
export function isSimpleEnum(typeRef: string, idx: TypeIndex): boolean {
  const own = idx.byId.get(typeRef);
  if (own) return own.kind === 'enum' && !isAdt(own);
  const dom = idx.domainOf(typeRef);
  return !!dom && dom.kind === 'enum' && !dom.cases?.length && !dom.fields?.length;
}

export { caseName };
/** A case as a Scala identifier: `canceled`, but `` `output-mocked` `` */
export const caseIdent = (c: string): string => scalaIdent(caseName(c));

/**
 * The value of a fixed enum case (`ProcessStatus.canceled`) — it is the
 * default of the field, since the type allows no other. Only a single
 * value (not multiple, no map); optional stays without a default (`None`).
 */
export function fixedCaseValue(f: Field, idx: TypeIndex): string | null {
  if (!f.enumCase || f.collection || f.map || f.optional || !isSimpleEnum(f.type, idx)) return null;
  return `${idx.nameOf(f.type)}.${caseIdent(f.enumCase)}`;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Rename the value or case `index` of the enum `typeId` — and the fields that use it
 * as a fixed case (`enumCase`) or name it in a default or example, so that they keep pointing to it.
 */
export function renameEnumValue(types: TypeDef[], typeId: string, index: number, name: string): TypeDef[] {
  const en = types.find(t => t.id === typeId);
  const old = en?.values?.[index]?.name;
  if (en == null || old == null) return types;
  // only to a name that can be written and is still free
  const bad = !name.trim() || name !== name.trim() || name.includes('`') || CONTROL.test(name) || name === '_';
  if (bad || en.values!.some((v, k) => k !== index && caseName(v.name) === name)) return types;
  // a default or example naming the value: FEEL (`= "ONLY GAMIFICATION"`) or Scala (`ReceivingSystem.\`ONLY GAMIFICATION\``)
  // not inside a longer path (`MyIn.Foo` when renaming in `In`)
  const path = `(?<![\\w.\`])${escapeRegExp(`${en.name}.`)}(?:${escapeRegExp(caseIdent(old))}|${escapeRegExp(caseName(old))})(?![\\w\`])`;
  const rewrite = (expr: string | undefined) => {
    if (!expr) return expr;
    return expr.trim().startsWith('=')
      ? expr.replace(/"((?:[^"\\]|\\.)*)"/g, (m, v: string) => (caseName(v) === caseName(old) ? JSON.stringify(name) : m))
      // not inside a string literal of the Scala expression
      : expr.replace(new RegExp(`"(?:[^"\\\\]|\\\\.)*"|${path}`, 'g'), m => (m.startsWith('"') ? m : `${en.name}.${caseIdent(name)}`));
  };
  const follow = (fs: Field[] | undefined) => fs?.map(f => {
    if (f.type !== typeId) return f;
    const next = { ...f, default: rewrite(f.default), example: rewrite(f.example) };
    if (f.enumCase && caseName(f.enumCase) === caseName(old)) next.enumCase = name;
    // no keys that were not there
    for (const k of ['default', 'example'] as const) if (next[k] === undefined) delete next[k];
    return next;
  });
  return types.map(t => {
    const values = t.id === typeId ? t.values!.map((v, k) => (k === index ? { ...v, name } : v)) : t.values;
    return {
      ...t,
      ...(t.fields ? { fields: follow(t.fields) } : {}),
      ...(values ? { values: values.map(v => (v.fields ? { ...v, fields: follow(v.fields) } : v)) } : {}),
    };
  });
}

/** The cases of an own enum that some field uses as a fixed type. */
function fixedCasesOf(typeId: string, idx: TypeIndex): string[] {
  const out = new Set<string>();
  const visit = (fs: Field[] | undefined) => { for (const f of fs ?? []) if (f.type === typeId && f.enumCase) out.add(caseName(f.enumCase)); };
  for (const t of idx.byId.values()) {
    visit(t.fields);
    for (const v of t.values ?? []) visit(v.fields);
  }
  return [...out];
}

export function checkTypes(types: TypeDef[] = [], model: Model | null = null, ownPkg?: string): TypeIssue[] {
  const issues: TypeIssue[] = [];
  const idxAll = indexTypes(types, model);
  // a class in the companion of one that comes from another domain: that one is not exported -
  // so it would not be either
  const placed = new Map([...idxAll.nested.values()].flat().map(at => [at.type.id, at]));
  if (ownPkg) for (const at of placed.values()) {
    if (referencedClass(at.host, model, ownPkg).type) {
      issues.push({ typeId: at.type.id, message: `«${at.type.name}» liegt im Begleitobjekt von «${at.host.name}» — diese Klasse kommt aus einer anderen Domain und wird nicht exportiert, «${at.own}» damit auch nicht.` });
    }
  }
  // a fixed case or a variant: does it exist, is it usable as a type?
  const enumCaseIssues = (t: TypeDef, f: Field) => {
    if (!f.enumCase) return;
    const cases = casesOf(f.type, idxAll);
    const simple = isSimpleEnum(f.type, idxAll);
    const fixedOk = idxAll.domainOf(f.type)?.fixedCases;
    if (!cases) issues.push({ typeId: t.id, field: f.id, message: `«${f.name}»: der Typ ist keine Auswahl mit Fällen — «${f.enumCase}» kann keine Ausprägung sein.` });
    else if (!cases.includes(caseName(f.enumCase))) issues.push({ typeId: t.id, field: f.id, message: `«${f.name}»: die Ausprägung «${f.enumCase}» gibt es in ${idxAll.nameOf(f.type)} nicht.` });
    else if (simple && (f.collection || f.map)) issues.push({ typeId: t.id, field: f.id, message: `«${f.name}»: ein fester Fall ist ein einzelner Wert — nicht mehrfach und keine Map.` });
    else if (simple && fixedOk && !fixedOk.includes(caseName(f.enumCase))) {
      issues.push({ typeId: t.id, field: f.id, message: `«${f.name}»: für ${idxAll.nameOf(f.type)}.${caseName(f.enumCase)}.type gibt es keine Givens (ApiSchema / InOutCodec) — einen anderen Fall wählen: ${fixedOk.join(', ')}.` });
    }
  };
  const names = new Map<string, number>();
  const ids = new Set(types.map(t => t.id));
  // without a catalog the service reference is not checked (instead of being reported wrongly)
  const services = model ? new Set(model.services.map(s => s.id)) : null;

  /** a suggestion only if the name is still free — taking it over must not create a duplicate */
  const free = (suggestion: string | undefined, taken: Iterable<string>) =>
    suggestion && ![...taken].some(n => caseName(n) === suggestion) ? suggestion : undefined;

  for (const t of types) {
    names.set(t.name, (names.get(t.name) ?? 0) + 1);
    const otherTypes = types.filter(o => o.id !== t.id).map(o => o.name);
    // Types of an interaction are called «Objekt.In» — that is the display name;
    // what gets generated from it is `In` inside the object.
    // likewise a class in the companion of another (`Docs.\`Contract-A\`.Data`): `Data`
    const nested = placed.get(t.id);
    const displayName = t.interactionId ? (t.name.split('.').pop() ?? t.name) : nested ? nested.own : t.name;
    // a type becomes a file, an object and an import — it needs a plain name; what only
    // deviates from the convention (lowercase first, underscore) is a hint
    if (!/^[A-Za-z_]\w*$/.test(displayName) || RESERVED.has(displayName) || displayName === '_') {
      const suggestion = displayName === t.name ? free(nameSuggestion('type', t.name), otherTypes) : undefined;
      issues.push({ typeId: t.id, ...(suggestion ? { suggestion } : {}), message: `«${t.name || '(leer)'}» ist kein gültiger Scala-Typname (Buchstaben, Ziffern, _ — keine Leer- oder Sonderzeichen: daraus werden Datei und Objekt).` });
    } else if (!TYPE_NAME.test(displayName)) {
      const suggestion = displayName === t.name ? free(nameSuggestion('type', t.name), otherTypes) : undefined;
      issues.push({ typeId: t.id, warn: true, ...(suggestion ? { suggestion } : {}), message: `«${t.name}»: Typnamen beginnen nach Konvention mit einem Grossbuchstaben, ohne _.` });
    }
    if (t.kind === 'enum') {
      const vals = (t.values ?? []).map(v => v.name);
      if (!vals.length) issues.push({ typeId: t.id, message: 'Enumeration ohne Werte.' });
      // `Foo` and `` `Foo` `` are the same case
      if (new Set(vals.map(caseName)).size !== vals.length) issues.push({ typeId: t.id, message: 'Doppelte Werte in der Enumeration.' });
      for (const [k, v] of vals.entries()) {
        const name = caseName(v);
        const plain = /^[A-Za-z_]\w*$/.test(name) && !RESERVED.has(name);
        // `_` is the wildcard — not a name, not even in backticks
        if (!name.trim() || name !== name.trim() || name.includes('`') || CONTROL.test(name) || name === '_') {
          issues.push({ typeId: t.id, value: v, message: `Wert «${v || '(leer)'}» ist kein gültiger Name (kein Backtick oder Zeilenumbruch darin, kein Leerzeichen am Rand).` });
        } else if (!plain) {
          // valid — the export writes it in backticks (`ONLY GAMIFICATION`, a case with fields
          // like `QR-Rechnung`(…) with its object and end too), but every use in Scala needs them
          const suggestion = free(nameSuggestion(isAdt(t) ? 'type' : 'value', name), vals.filter((_, m) => m !== k));
          issues.push({ typeId: t.id, warn: true, value: v, ...(suggestion ? { suggestion } : {}), message: `Wert «${name}» steht in Scala in Backticks (${scalaName(name)}) — ${RESERVED.has(name) ? 'ein Scala-Schlüsselwort' : 'mit Leer- oder Sonderzeichen'}. Wenn möglich einen einfachen Namen wählen.` });
        }
      }
      // An ADT: the fields per case are checked like class fields
      if (!isAdt(t)) continue;
      const common = new Set((t.fields ?? []).map(f => caseName(f.name)));
      for (const v of t.values ?? []) {
        const inCase = new Set<string>();
        for (const f of v.fields ?? []) {
          if (common.has(caseName(f.name))) issues.push({ typeId: t.id, field: f.id, message: `«${f.name}» ist schon ein gemeinsames Feld — im Fall «${v.name}» nicht nochmals.` });
          if (inCase.has(caseName(f.name))) issues.push({ typeId: t.id, field: f.id, message: `Feld «${f.name}» kommt im Fall «${v.name}» doppelt vor.` });
          inCase.add(caseName(f.name));
        }
      }
    }
    const fields = t.kind === 'enum' ? allFields(t) : (t.fields ?? []);
    // InitIn and InConfig may be empty — then they do not exist in the export
    // (NoInput); «leer» in the list stays as a hint
    if (!fields.length && t.kind === 'case' && !t.initIn && !t.inConfig) issues.push({ typeId: t.id, message: 'Klasse ohne Felder.' });
    const seen = new Set<string>();
    // the names next to a field — common fields of an ADT stand in every case
    const siblings = (f: Field): string[] => {
      const lists = t.kind !== 'enum' ? [t.fields ?? []]
        : (t.fields ?? []).includes(f) ? [t.fields ?? [], ...(t.values ?? []).map(v => v.fields ?? [])]
          : [t.fields ?? [], (t.values ?? []).find(v => v.fields?.includes(f))?.fields ?? []];
      return lists.flat().filter(o => o !== f).map(o => o.name);
    };
    for (const f of fields) {
      // a plain name is valid Scala; any other goes in backticks (`display name`) — then only
      // a backtick or a space at the edge cannot be written. `_` is the wildcard, no name.
      const quoted = !/^[A-Za-z_]\w*$/.test(f.name);
      if (quoted ? !f.name.trim() || f.name !== f.name.trim() || f.name.includes('`') || CONTROL.test(f.name) : f.name === '_') {
        const suggestion = free(nameSuggestion('field', f.name), siblings(f));
        issues.push({ typeId: t.id, field: f.id, ...(suggestion ? { suggestion } : {}), message: `«${f.name || '(leer)'}» ist kein gültiger Feldname (mit Leer- oder Sonderzeichen ohne Backtick, ohne Zeilenumbruch und ohne Leerzeichen am Rand).` });
      } else if (!quoted && !RESERVED.has(f.name) && !SCALA_NAME.test(f.name)) {
        // valid, only off the convention (uppercase first, underscore) - e.g. taken over from an API
        const suggestion = free(nameSuggestion('field', f.name), siblings(f));
        issues.push({ typeId: t.id, field: f.id, warn: true, ...(suggestion ? { suggestion } : {}), message: `«${f.name}»: Feldnamen beginnen nach Konvention mit einem Kleinbuchstaben, ohne _.` });
      } else if (scalaName(f.name) !== f.name) {
        // valid, but every use in Scala needs the backticks — and FEEL cannot name it plainly
        const suggestion = free(nameSuggestion('field', f.name), siblings(f));
        issues.push({ typeId: t.id, field: f.id, warn: true, ...(suggestion ? { suggestion } : {}), message: `«${f.name}» steht in Scala in Backticks (${scalaName(f.name)}) — ${RESERVED.has(f.name) ? 'ein Scala-Schlüsselwort' : 'mit Leer- oder Sonderzeichen'}. Wenn möglich einen einfachen Namen wählen.` });
      }
      // in an ADT the same field name may appear in several cases
      if (t.kind === 'case' && seen.has(caseName(f.name))) issues.push({ typeId: t.id, field: f.id, message: `Feld «${f.name}» kommt doppelt vor.` });
      seen.add(caseName(f.name));
      // a default exists only in the InConfig and for optional fields of the
      // process input — and a FEEL default must be translatable to Scala
      // for a fixed case the default is the case itself — it follows from the type
      if (f.default?.trim() && !defaultIsUsed(t, f) && !isFixedCaseDefault(f.enumCase, f.default)) {
        issues.push({ typeId: t.id, field: f.id, message: t.root
          ? `Vorgabe von «${f.name}» wird nicht verwendet — nur bei einem optionalen Feld (der Init-Worker setzt es dann im InitIn).`
          : `Vorgabe von «${f.name}» wird nicht verwendet — Vorgaben gibt es nur im InConfig, im InitIn und bei optionalen Feldern der Prozess-Eingabe.` });
      } else {
        const dflt = isFinished(f, idxAll) ? scalaDefault(f, idxAll) : null;
        if (dflt?.issue) issues.push({ typeId: t.id, field: f.id, message: dflt.issue });
      }
      const ex = isFinished(f, idxAll) ? scalaExample(f, idxAll) : null;
      if (ex?.issue) issues.push({ typeId: t.id, field: f.id, message: ex.issue });
      const descr = f.descriptionExpr ? null : feelDescription(f);
      if (descr?.issue) issues.push({ typeId: t.id, field: f.id, message: descr.issue });
      const domId = parseDomainRef(f.type);
      if (domId) {
        if (model?.domainTypes && !model.domainTypes.some(d => d.id === domId)) {
          issues.push({ typeId: t.id, field: f.id, message: `«${f.name}»: der Typ «${domainNameOf(f.type)}» steht nicht (mehr) im Domain-Katalog.` });
        }
        enumCaseIssues(t, f);
        continue;
      }
      const svcRef = parseServiceRef(f.type);
      if (svcRef) {
        if (services && !services.has(svcRef.serviceId)) {
          issues.push({ typeId: t.id, field: f.id, message: `Der Service «${svcRef.serviceId}» steht nicht (mehr) im Katalog — Import von «${f.name}» prüfen.` });
        }
      } else if (!isScalar(f.type) && !ids.has(f.type) && !idxAll.domainOf(f.type) && !isScalaTypeExpression(f.type)) {
        const noCatalog = model?.domainTypes?.length ? '' : ' — kein Katalog geladen (Admin → Katalog)';
        // a type name is exported as named — only a hint; the ID of a deleted own type has no name
        if (isScalaTypeName(f.type)) issues.push({ typeId: t.id, field: f.id, warn: true, message: `Typ «${f.type}» von «${f.name}» ist weder im Modell noch im Katalog${noCatalog} — wird wie genannt exportiert, Import im Projekt prüfen.` });
        // anything else that is not a lost ID is exported as written too - but it is no type the app knows
        else if (isFinished(f, idxAll)) issues.push({ typeId: t.id, field: f.id, message: `«${f.type}» von «${f.name}» ist kein bekannter Typ — wird wie geschrieben exportiert, Typ prüfen.` });
        else issues.push({ typeId: t.id, field: f.id, message: `Typ von «${f.name}» ist nicht (mehr) vorhanden${noCatalog}.` });
      }
      enumCaseIssues(t, f);
      if (f.listConstraint?.trim() && !f.collection) {
        issues.push({ typeId: t.id, field: f.id, message: `«${f.name}» ist keine Liste — die Einschränkung «${f.listConstraint.trim()}» gilt nur mit «mehrfach».` });
      }
      const none = emptyRange(f.constraint);
      if (none) issues.push({ typeId: t.id, field: f.id, message: `«${f.name}»: kein Wert liegt zwischen ${none[0]} und ${none[1]} — «von» ist grösser als «bis».` });
      const bound = wrongBound(f.type, f.constraint);
      if (bound) issues.push({ typeId: t.id, field: f.id, message: `«${f.name}»: die Grenze ${bound} passt nicht zum Typ ${f.type} — ${bound.includes('.') ? 'er hat nur ganze Zahlen' : 'die Zahl ist zu gross'}.` });
      const bank = swissIbanBank(f.constraint);
      if (bank !== null && !/^\d{5}$/.test(bank)) {
        issues.push({ typeId: t.id, field: f.id, message: bank ? `«${f.name}»: die Clearing-Nummer hat fünf Ziffern (00230), nicht «${bank}».`
          : `«${f.name}»: die Clearing-Nummer der Bank fehlt (fünf Ziffern, z. B. 00230).` });
      }
      // both are a refined String themselves - Iron has no constraint for them
      if (f.constraint?.trim() && ['Iban', 'Iso8601Duration'].includes(f.type)) {
        issues.push({ typeId: t.id, field: f.id, message: `«${f.name}»: ${f.type} ist selbst schon eingeschränkt — eine weitere Einschränkung geht nur mit dem Typ String.` });
      }
      if (f.constraint?.trim() && !constraintKind(f.type)) {
        const label = isScalar(f.type) ? f.type : 'zusammengesetzten Typen';
        issues.push({ typeId: t.id, field: f.id, message: `Auf ${label} gibt es keine Einschränkung — sie gilt nur für Text und Zahlen.` });
      }
    }
  }
  for (const [name, n] of names) {
    if (n > 1) issues.push({ typeId: '', message: `Der Typname «${name}» ist ${n}× vergeben.` });
  }
  // Cycles over mandatory fields — those could never be built
  for (const t of types.filter(t => t.kind === 'case')) {
    const path = new Set<string>();
    const hit = (id: string): boolean => {
      if (path.has(id)) return true;
      path.add(id);
      const cur = types.find(x => x.id === id);
      for (const f of cur?.fields ?? []) {
        if (f.optional || f.collection || isScalar(f.type)) continue;
        if (parseServiceRef(f.type) || parseDomainRef(f.type)) continue;
        if (hit(f.type)) return true;
      }
      path.delete(id);
      return false;
    };
    if (hit(t.id)) issues.push({ typeId: t.id, message: `«${t.name}» enthält sich selbst über Pflichtfelder — das lässt sich nicht bauen.` });
  }
  return issues;
}
