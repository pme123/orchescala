// A mapping of a service in FEEL → a Scala expression for the worker.
//
// What the mappings of a service read is small and typed: the fields of the
// `In`, the `body` of the response and its `headers`. So most mappings are a
// path or a literal, and those translate exactly — with `Option` along the way:
//
//   = clientKey            → in.clientKey
//   = body.address.city    → body.address.flatMap(_.city)     (address optional)
//   = headers.etag         → headers.find(_._1.equalsIgnoreCase("etag")).map(_._2)
//                            (the server decides the case: `ETag`, `X-Core-Transaction-Id`)
//   = "CH" · = 3 · = true  → "CH" · 3L (for a Long) · true
//   = "Account"            → ProductType.Account (for an enum field, as the process writes it)
//   = [ clientKey ]        → Seq(in.clientKey)
//   = in.clientKey         → in.clientKey      (`in.` names the In — as in the process)
//   = body.persons[1]      → body.persons.flatMap(_.headOption)   (1-based; [-1] the last)
//   = persons[age > 17]    → in.persons.filter(item => item.age > 17)   (`item` or its fields)
//   = persons.name         → in.persons.map(_.name)             (flatMap for an optional field)
//   = for p in persons return p.name         → in.persons.map(p => p.name)
//   = count(keys) · sum(…) · min(…) · max(…) · mean(…)
//                          → in.keys.size · .sum · .minOption · .maxOption · the mean where there is one
//   = append(keys, key) · concatenate(a, b) · union(a, b)
//                          → (in.keys :+ in.key) · (in.a ++ in.b) · (in.a ++ in.b).distinct
//   = sort(keys, function(a, b) a < b)       → in.keys.sortWith((a, b) => a < b)
//   = distinct values(keys) · reverse(keys) · flatten(lists) · sublist(keys, 2, 3)
//                          → .distinct · .reverse · .flatten · .slice(1, 4)
//   = index of(keys, key) · list contains(keys, key) · string join(names, ", ")
//                          → the positions (from 1) · .contains(…) · .mkString(", ")
//     (a list that may be missing: the step inside its Option — `in.keys.map(_.distinct)`)
//   = if a > 3 then b else c                 → if in.a > 3 then in.b else in.c
//   = if key != null then [ key ] else keys  → in.key match
//                                                case Some(key) => Some(Seq(key))
//                                                case None => in.keys
//     (an optional variable checked against null is there in `then` — no `.get`)
//   = if key != null then [ key ] else keys  → in match          (key, keys: fields of some cases of an ADT In)
//                                                case v: In.ByKey => Seq(v.key)
//                                                case v: In.Standard => v.keys
//   key = null             → !in.isInstanceOf[In.ByKey]   (key: required in the cases that have it)
//
// Everything else stays FEEL for a human: `??? /* TODO FEEL: … */` — the project
// compiles and the place is easy to find.
import type { Field, TypeDef } from '../types';
import type { CaseAccess } from '../scala.ts';
import { headerVar } from './names.ts';
import { contextEntries } from '../feelContext.ts';
import { caseName } from '../scalaTypes.ts';

/** A variable a mapping can read — its Scala expression and its shape. */
export interface ScalaVar {
  /** Scala for the variable itself: `in.clientKey`, `body` */
  scala: string;
  /** TypeDef id or ScalaType — for the way into its fields */
  type?: string;
  optional?: boolean;
  collection?: boolean;
  /**
   * the headers: a `Map[String, String]` with the names as the server sends them — the
   * headers of the response by their real name (`X-Core-Transaction-Id`, read in FEEL
   * as `headers.xCoreTransactionId`)
   */
  headers?: string[];
  /** a field of some cases of an ADT In — how each case reads it */
  byCase?: CaseAccess;
  /** a refined list: the elements it has at least (`Seq[T] :| MinLength[1]` → 1) - those are there */
  least?: number;
}

export interface Translated {
  scala: string;
  /** the result may be missing (`Option[…]`) */
  optional: boolean;
  /** could not be translated — `scala` is a `???` with the FEEL in a comment */
  todo?: boolean;
}

/** a translation with what is known of its value: its type (TypeDef id or ScalaType) and whether it is a list */
type Result = Translated & { type?: string; collection?: boolean; least?: number };

/** How many elements a refined list has at least: `MinLength[2]` / `FixedLength[2]` → 2; 0 without one. */
export function leastOfList(f: Pick<Field, 'collection' | 'listConstraint'>): number {
  const m = f.collection ? /\b(?:MinLength|FixedLength)\[(\d+)\]/.exec(f.listConstraint ?? '') : null;
  return m ? Number(m[1]) : 0;
}
type Target = Pick<Field, 'type' | 'optional' | 'collection'>;

const todo = (expr: string, why = 'FEEL'): Translated =>
  ({ scala: `??? /* TODO ${why}: ${expr.replace(/\*\//g, '* /')} */`, optional: false, todo: true });

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$|^`[^`]+`$/;
const bare = (n: string) => n.replace(/^`|`$/g, '');
/** a field name that is no Scala identifier gets backticks */
const ident = (n: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? n : `\`${n}\``);

/** Translate the expression (with or without `=`) for a target field. */
export function feelToScala(expression: string, vars: Map<string, ScalaVar>, types: TypeDef[], target?: Pick<Field, 'type' | 'optional' | 'collection'>): Translated {
  const { type: _type, collection: _collection, ...t } = translate(expression, vars, types, target);
  return t;
}

/** `feelToScala` with the type of its value where it is a path - a type mapper converts from it. */
export function feelToScalaTyped(expression: string, vars: Map<string, ScalaVar>, types: TypeDef[], target?: Pick<Field, 'type' | 'optional' | 'collection'>): Translated & { type?: string; collection?: boolean } {
  return translate(expression, vars, types, target);
}

/** The index of the bracket that closes the `(` at 0 - texts skipped; -1 for none. */
function closingParen(t: string): number {
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '"') { for (i++; i < t.length && t[i] !== '"'; i++) if (t[i] === '\\') i++; continue; }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return -1;
}

/** The parts of `a + b + c` at the top level - not in a text, not in brackets; null: no `+`. */
function plusParts(body: string): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"') { for (i++; i < body.length && body[i] !== '"'; i++) if (body[i] === '\\') i++; continue; }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === '+' && depth === 0) { parts.push(body.slice(start, i).trim()); start = i + 1; }
  }
  if (!parts.length) return null;
  parts.push(body.slice(start).trim());
  return parts.every(Boolean) ? parts : null;
}

/**
 * `"Datei " + fileId + " fehlt"` → a text joined in Scala, `n + 1` → a sum; `string(x)` → `x.toString`.
 * A value that may be missing: in a text its value or `null` (as FEEL writes it), in a sum the sum
 * only where it is there (one such value). null: no `+`, or a part that does not translate.
 */
function sumOf(body: string, vars: Map<string, ScalaVar>, types: TypeDef[]): Translated | null {
  const parts = plusParts(body);
  if (!parts) return null;
  const xs = parts.map(part => translate(`= ${part}`, vars, types));
  if (xs.some(x => x.todo)) return todo(body);
  const text = parts.some(p => /^"/.test(p) || /^string\(/.test(p));
  if (text) return { scala: xs.map(x => (x.optional ? `${x.scala}.fold("null")(_.toString)` : x.scala)).join(' + '), optional: false };
  const missing = xs.filter(x => x.optional);
  if (!missing.length) return { scala: xs.map(x => x.scala).join(' + '), optional: false };
  if (missing.length > 1) return todo(body, 'more than one value that may be missing');
  const at = xs.indexOf(missing[0]);
  const rest = xs.map((x, i) => (i === at ? 'x' : x.scala)).join(' + ');
  return { scala: `${missing[0].scala}.map(x => ${rest})`, optional: true };
}

/** `in.clientKey` → `clientKey`: `in` names the In, its fields are the variables (unless a variable is called `in`) */
function withoutIn(body: string, vars: Map<string, ScalaVar>): string {
  return vars.has('in') ? body : body.replace(/^in\.(?=[A-Za-z_`])/, '');
}

/** `feelToScala` with the type of a path (TypeDef id or ScalaType) — for a literal compared with it. */
function translate(expression: string, vars: Map<string, ScalaVar>, types: TypeDef[], target?: Pick<Field, 'type' | 'optional' | 'collection'>): Translated & { type?: string; collection?: boolean } {
  const raw = expression.trim();
  const body = withoutIn(raw.startsWith('=') ? raw.slice(1).trim() : raw, vars);
  if (!body) return todo(raw, 'no value');
  // not FEEL: a fixed text
  if (!raw.startsWith('=')) return { scala: JSON.stringify(raw), optional: false };

  // brackets around the whole: what is inside - `(if a != null then a else b)`
  if (body.startsWith('(') && closingParen(body) === body.length - 1) return translate(`= ${body.slice(1, -1)}`, vars, types, target);
  // `string(x)`: its text
  if (body.startsWith('string(') && closingParen(body.slice(6)) === body.length - 7) {
    const inner = translate(`= ${body.slice(7, -1)}`, vars, types);
    return inner.todo ? inner : { scala: inner.optional ? `${inner.scala}.map(_.toString)` : `${inner.scala}.toString`, optional: inner.optional };
  }

  // `number(x)`: a text read as the number the target is - missing where the text is none
  if (body.startsWith('number(') && closingParen(body.slice(6)) === body.length - 7) return numberOf(body, vars, types, target);

  const time = timeOf(body, target);
  if (time) return time;
  const literal = literalOf(body, target, types);
  if (literal) return literal;
  const built = contextOf(body, vars, types, target);
  if (built) return built;

  const choice = ifThenElse(body, vars, types, target);
  if (choice) return choice;
  const loop = forIn(body, vars, types);
  if (loop) return loop;
  const list = listOf(body, vars, types, target);
  if (list) return list;
  // a condition as a value: `count(body) = 0`, `a > 1 and b` - a Boolean (before `+`, which binds closer)
  if (isCondition(body)) {
    const c = condition(body, vars, types);
    return c && !c.todo ? { ...c, type: 'Boolean' } : todo(body);
  }
  const sum = sumOf(body, vars, types);
  if (sum) return sum;
  const call = listCall(body, vars, types);
  if (call) return call;

  // after a list in brackets: an element (`persons[1]`) or a filter (`persons[age > 17]`)
  const open = openingBracket(body);
  if (open > 0) {
    const inside = body.slice(open + 1, -1).trim();
    const list: Result = translate(`= ${body.slice(0, open)}`, vars, types);
    if (list.todo || !list.collection) return todo(body);
    const shape = list.type ? { type: list.type } : {};
    // an element: FEEL counts from 1, `[-1]` is the last — it may be missing
    if (/^-?\d+$/.test(inside)) {
      const n = Number(inside);
      if (n === 0) return todo(body);
      // an element the list has for sure (`Seq[T] :| MinLength[1]`): it is there
      if (!list.optional && n > 0 && (list.least ?? 0) >= n) return { scala: n === 1 ? `${list.scala}.head` : `${list.scala}(${n - 1})`, optional: false, ...shape };
      if (!list.optional && n === -1 && (list.least ?? 0) >= 1) return { scala: `${list.scala}.last`, optional: false, ...shape };
      const pick = n === 1 ? 'headOption' : n === -1 ? 'lastOption' : n > 0 ? `lift(${n - 1})` : `reverse.lift(${-n - 1})`;
      return { scala: list.optional ? `${list.scala}.flatMap(_.${pick})` : `${list.scala}.${pick}`, optional: true, ...shape };
    }
    // a filter: `item` is the element, its fields are there by their name
    const keep = condition(inside, elementVars(vars, 'item', list, types, true), types);
    if (!keep || keep.todo) return todo(body, 'filter');
    return { scala: onList(list, xs => `${xs}.filter(item => ${keep.scala})`), optional: list.optional, ...shape, collection: true };
  }
  // a field of what a call or brackets give: `persons[age > 17].name`, `persons[1].name`
  // … and on through its fields: `persons[1].address.street`
  const after = /^(.*[\])])((?:\s*\.\s*(?:`[^`]+`|[A-Za-z_][A-Za-z0-9_]*))+)$/s.exec(body);
  if (after) {
    let cur: Result = translate(`= ${after[1]}`, vars, types);
    if (cur.todo) return todo(body);
    for (const name of after[2].match(/`[^`]+`|[A-Za-z_][A-Za-z0-9_]*/g) ?? []) {
      cur = member(cur, bare(name), types, body);
      if (cur.todo) return cur;
    }
    return cur;
  }

  const parts = splitPath(body);
  if (!parts || !parts.every(p => NAME.test(p))) return todo(body);
  const root = vars.get(bare(parts[0]));
  if (!root) return todo(body, `unknown «${bare(parts[0])}»`);

  if (root.headers) {
    if (parts.length !== 2) return todo(body);
    const name = bare(parts[1]);
    const real = root.headers.find(h => headerVar(h) === name || h.toLowerCase() === name.toLowerCase()) ?? name;
    return { scala: `${root.scala}.find(_._1.equalsIgnoreCase(${JSON.stringify(real)})).map(_._2)`, optional: true };
  }

  let cur: Result = { scala: root.scala, optional: !!root.optional, ...(root.type ? { type: root.type } : {}), ...(root.collection ? { collection: true } : {}), ...(root.collection && root.least ? { least: root.least } : {}) };
  for (const p of parts.slice(1)) {
    cur = member(cur, bare(p), types, body);
    if (cur.todo) return cur;
  }
  return cur;
}

const NUMBER_TYPES = ['Int', 'Long', 'Double', 'BigDecimal'];

/**
 * `number(x)` → the number the target field is (`Long`, `Int`, `Double`, `BigDecimal` - without
 * a target `BigDecimal`, as FEEL counts). A text that is no number gives none, as in FEEL
 * (`.toLongOption`); a number is converted (`.toLong`).
 */
function numberOf(body: string, vars: Map<string, ScalaVar>, types: TypeDef[], target?: Target): Result {
  const inner: Result = translate(`= ${body.slice(7, -1)}`, vars, types);
  if (inner.todo) return todo(body);
  const to = target?.type ?? 'BigDecimal';
  if (!NUMBER_TYPES.includes(to)) return todo(body, `number: the target is no number (${to})`);
  if (inner.collection) return todo(body, 'number of a list');
  // already that number
  if (inner.type === to) return inner;
  const x = inner.optional ? '_' : inner.scala;
  if (inner.type && NUMBER_TYPES.includes(inner.type)) {
    const converted = to === 'BigDecimal' ? `BigDecimal(${x})` : `${x}.to${to}`;
    return { scala: inner.optional ? `${inner.scala}.map(${converted})` : converted, optional: inner.optional, type: to };
  }
  if (inner.type && inner.type !== 'String') return todo(body, `number: «${inner.type}» is no text`);
  const parsed = to === 'BigDecimal' ? `scala.util.Try(BigDecimal(${x})).toOption` : `${x}.to${to}Option`;
  return { scala: inner.optional ? `${inner.scala}.flatMap(${parsed})` : parsed, optional: true, type: to };
}

/**
 * The type of a value that is one case of an ADT (`Seq[Party.Renter]`): the enum and the case -
 * so a path reads the fields of that case too, not only what all cases share.
 */
export const caseType = (type: string, enumCase?: string): string => (enumCase ? `${type}\u0000${enumCase}` : type);

/** The fields a path can go on with: of a class, of an ADT the shared ones - of one of its cases those of the case too. */
function fieldsOfType(types: TypeDef[], type: string | undefined): Field[] {
  const [id, enumCase] = (type ?? '').split('\u0000');
  const t = types.find(x => x.id === id);
  if (!t) return [];
  return enumCase ? [...(t.fields ?? []), ...((t.values ?? []).find(v => caseName(v.name) === caseName(enumCase))?.fields ?? [])] : t.fields ?? [];
}

/**
 * `today()`, `now()` and what a duration of years, months, weeks or days moves it by -
 * `LocalDate.now().minusDays(1)`; for a text field its ISO text. null: something else.
 */
function timeOf(body: string, target?: Target): Result | null {
  const m = /^(today|now)\(\)((?:\s*[+-]\s*duration\(\s*"[^"]*"\s*\))*)$/.exec(body);
  if (!m) return null;
  let scala = m[1] === 'today' ? 'LocalDate.now()' : 'LocalDateTime.now()';
  for (const step of m[2].matchAll(/([+-])\s*duration\(\s*"([^"]*)"\s*\)/g)) {
    const d = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?$/.exec(step[2]);
    if (!d || !d.slice(1).some(Boolean)) return todo(body, `duration «${step[2]}»: only years, months, weeks and days`);
    const move = step[1] === '+' ? 'plus' : 'minus';
    scala += ['Years', 'Months', 'Weeks', 'Days'].map((u, i) => (d[i + 1] ? `.${move}${u}(${Number(d[i + 1])})` : '')).join('');
  }
  const type = m[1] === 'today' ? 'LocalDate' : 'LocalDateTime';
  // a target that is no date (a text, an alias of one): its ISO text
  const asText = !!target?.type && !['LocalDate', 'LocalDateTime'].includes(target.type);
  return asText ? { scala: `${scala}.toString`, optional: false, type: 'String' } : { scala, optional: false, type };
}

/**
 * A field of a value: of a class — or an ADT: the fields all its cases share (`body.master`).
 * Of a list it is the field of each element (`persons.name` → `.map(_.name)`); an optional
 * field falls away where it is missing, a list in a list is one list (`.flatMap`).
 */
function member(cur: Result, name: string, types: TypeDef[], body: string): Result {
  const field = fieldsOfType(types, cur.type).find(f => f.name === name);
  if (!field) return todo(body, `«${name}» does not exist`);
  const type = field.type ? { type: caseType(field.type, field.enumCase) } : {};
  if (cur.collection) {
    const each = `${field.optional || field.collection ? 'flatMap' : 'map'}(_.${ident(name)})`;
    return { scala: cur.optional ? `${cur.scala}.map(_.${each})` : `${cur.scala}.${each}`, optional: cur.optional, ...type, collection: true };
  }
  const least = leastOfList(field);
  const list = field.collection ? { collection: true, ...(least ? { least } : {}) } : {};
  if (cur.optional) return { scala: `${cur.scala}.${field.optional ? 'flatMap' : 'map'}(_.${ident(name)})`, optional: true, ...type, ...list };
  return { scala: `${cur.scala}.${ident(name)}`, optional: !!field.optional, ...type, ...list };
}

/**
 * A context for a class: its constructor, per field the value of its entry -
 * `{street: a.street}` for `Address` → `Address(street = in.a.street, city = None)`.
 * A field without an entry is `None` if optional, a TODO otherwise; so is an entry the class lacks.
 */
function contextOf(body: string, vars: Map<string, ScalaVar>, types: TypeDef[], target?: Target): Result | null {
  if (!body.startsWith('{')) return null;
  const entries = contextEntries(body, true);
  if (!entries) return null;
  const cls = target?.collection ? undefined : types.find(t => t.id === target?.type);
  if (!cls || cls.kind !== 'case') return todo(body, 'an object needs a class as its target');
  const fields = (cls.fields ?? []).filter(f => f.name);
  const unknown = entries.filter(e => !fields.some(f => f.name === e.key)).map(e => e.key);
  if (unknown.length) return todo(body, `${cls.name} has no ${unknown.map(n => `«${n}»`).join(', ')}`);
  const args = fields.map(f => {
    const e = entries.find(x => x.key === f.name);
    if (!e) return `${ident(f.name)} = ${f.optional ? 'None' : `??? /* TODO ${f.name} is missing */`}`;
    const v = forTarget(translate(`= ${e.value}`, vars, types, f), !!f.optional);
    return `${ident(f.name)} = ${v.needed ? `${v.scala}.getOrElse(??? /* TODO ${f.name} may be missing */)` : v.scala}`;
  });
  // a class of the catalog by its full name - the worker has no import for it
  const name = (cls as { qualified?: string }).qualified ?? cls.name;
  return { scala: `${name}(${args.join(', ')})`, optional: false, type: cls.id };
}

/** The index of the `[` that the `]` at the end closes - texts skipped; -1 where the end is no such bracket. */
function openingBracket(t: string): number {
  if (!t.endsWith(']')) return -1;
  const open: number[] = [];
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '"') { for (i++; i < t.length && t[i] !== '"'; i++) if (t[i] === '\\') i++; continue; }
    if (ch === '[') open.push(i);
    else if (ch === ']') {
      const at = open.pop();
      if (at === undefined) return -1;
      if (i === t.length - 1) return at;
    }
  }
  return -1;
}

/** A step on a list — inside its Option where the list may be missing (`in.keys.map(_.distinct)`). */
function onList(list: Result, step: (xs: string) => string): string {
  if (!list.optional) return step(list.scala);
  const hole = '\u0000';
  const probe = step(hole);
  // the list once, at the start: `_` says it
  return probe.startsWith(hole) && probe.split(hole).length === 2
    ? `${list.scala}.map(${probe.replace(hole, '_')})`
    : `${list.scala}.map(xs => ${step('xs')})`;
}

/** The variables with an element of `list` as `name` — and, in a filter, its fields by their name. */
function elementVars(vars: Map<string, ScalaVar>, name: string, list: Result, types: TypeDef[], fields = false): Map<string, ScalaVar> {
  const out = new Map(vars);
  if (fields) for (const f of fieldsOfType(types, list.type)) {
    out.set(f.name, { scala: `${name}.${ident(f.name)}`, type: caseType(f.type, f.enumCase), optional: !!f.optional, collection: !!f.collection });
  }
  out.set(name, { scala: name, ...(list.type ? { type: list.type } : {}) });
  return out;
}

/** `for p in persons return p.name` → `.map(p => …)`; a value that may be missing falls away (`.flatMap`). */
function forIn(body: string, vars: Map<string, ScalaVar>, types: TypeDef[]): Result | null {
  const m = /^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+(.+)$/s.exec(body);
  if (!m) return null;
  const parts = splitTop(m[2], 'return');
  if (parts.length !== 2) return todo(body);
  const list: Result = translate(`= ${parts[0]}`, vars, types);
  if (list.todo || !list.collection) return todo(body);
  const each: Result = translate(`= ${parts[1]}`, elementVars(vars, m[1], list, types), types);
  if (each.todo) return todo(body);
  const fn = each.optional ? 'flatMap' : 'map';
  return { scala: onList(list, xs => `${xs}.${fn}(${m[1]} => ${each.scala})`), optional: list.optional, ...(each.type ? { type: each.type } : {}), collection: true };
}

const LIST_CALL = /^(count|sum|min|max|mean|append|concatenate|sort|distinct values|flatten|index of|list contains|sublist|reverse|union|string join)\s*\(/;
/** these take a list or its elements: `min(a, b)` is `min([a, b])` */
const OF_ELEMENTS = new Set(['count', 'sum', 'min', 'max', 'mean']);

/**
 * The functions of FEEL on a list → the methods of a `Seq`. A list that may be missing: the step
 * inside its Option — where several lists come together (`concatenate`, `union`, `append`) a
 * missing one adds nothing. `min`, `max` and `mean` of an empty list are missing (`Option`).
 */
function listCall(body: string, vars: Map<string, ScalaVar>, types: TypeDef[]): Result | null {
  const m = LIST_CALL.exec(body);
  if (!m) return null;
  const at = m[0].length - 1;
  if (closingParen(body.slice(at)) !== body.length - at - 1) return null;
  const fn = m[1];
  const args = splitComma(body.slice(at + 1, -1));
  if (!args.length) return todo(body);
  const list: Result = translate(`= ${args.length > 1 && OF_ELEMENTS.has(fn) ? `[${args.join(', ')}]` : args[0]}`, vars, types);
  if (list.todo || !list.collection) return todo(body);
  const shape = list.type ? { type: list.type } : {};
  /** a list of the same elements */
  const same = (step: (xs: string) => string): Result => ({ scala: onList(list, step), optional: list.optional, ...shape, collection: true });
  /** a value in the type of the elements */
  const element = (expr: string): Result => translate(`= ${expr}`, vars, types, list.type ? { type: list.type } : undefined);
  /** a list for sure: a missing one is empty */
  const whole = (l: Result) => (l.optional ? `${l.scala}.toSeq.flatten` : l.scala);
  switch (fn) {
    case 'count': return { scala: onList(list, xs => `${xs}.size`), optional: list.optional, type: 'Int' };
    case 'sum': return { scala: onList(list, xs => `${xs}.sum`), optional: list.optional, ...shape };
    case 'min':
    case 'max': return { scala: list.optional ? `${list.scala}.flatMap(_.${fn}Option)` : `${list.scala}.${fn}Option`, optional: true, ...shape };
    case 'mean': {
      const integral = list.type === 'Int' || list.type === 'Long';
      if (!integral && list.type !== 'Double' && list.type !== 'BigDecimal') return todo(body, 'mean: the type of the elements is not known');
      const some = list.optional ? list.scala : `Some(${list.scala})`;
      return { scala: `${some}.filter(_.nonEmpty).map(xs => ${integral ? 'xs.sum.toDouble' : 'xs.sum'} / xs.size)`, optional: true, type: integral ? 'Double' : list.type };
    }
    case 'append': {
      const xs = args.slice(1).map(element);
      if (!xs.length || xs.some(x => x.todo)) return todo(body);
      // an element that may be missing: there or not (`:++` of its Option - it binds as `:+` does)
      return { scala: `(${whole(list)}${xs.map(x => (x.optional ? ` :++ ${x.scala}` : ` :+ ${x.scala}`)).join('')})`, optional: false, ...shape, collection: true };
    }
    case 'concatenate':
    case 'union': {
      const lists: Result[] = [list, ...args.slice(1).map(a => translate(`= ${a}`, vars, types))];
      if (lists.some(l => l.todo || !l.collection)) return todo(body);
      const joined = lists.length === 1 ? whole(list) : `(${lists.map(whole).join(' ++ ')})`;
      return { scala: fn === 'union' ? `${joined}.distinct` : joined, optional: false, ...shape, collection: true };
    }
    case 'sort': {
      if (args.length === 1) return same(xs => `${xs}.sorted`);
      const f = /^function\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*(.+)$/s.exec(args[1]);
      if (!f || args.length > 2) return todo(body);
      const before = condition(f[3], elementVars(elementVars(vars, f[1], list, types), f[2], list, types), types);
      if (!before || before.todo) return todo(body, 'condition');
      return same(xs => `${xs}.sortWith((${f[1]}, ${f[2]}) => ${before.scala})`);
    }
    case 'distinct values': return args.length === 1 ? same(xs => `${xs}.distinct`) : todo(body);
    case 'reverse': return args.length === 1 ? same(xs => `${xs}.reverse`) : todo(body);
    // what the lists in it hold is not known here
    case 'flatten': return args.length === 1 ? { scala: onList(list, xs => `${xs}.flatten`), optional: list.optional, collection: true } : todo(body);
    case 'index of': {
      const x = args.length === 2 ? element(args[1]) : null;
      if (!x || x.todo || x.optional) return todo(body);
      // FEEL counts from 1
      return { scala: onList(list, xs => `${xs}.zipWithIndex.collect { case (v, i) if v == ${x.scala} => i + 1 }`), optional: list.optional, type: 'Int', collection: true };
    }
    case 'list contains': {
      const x = args.length === 2 ? element(args[1]) : null;
      if (!x || x.todo) return todo(body);
      const has = (v: string) => (list.optional ? `${list.scala}.exists(_.contains(${v}))` : `${list.scala}.contains(${v})`);
      return { scala: x.optional ? `${x.scala}.exists(v => ${has('v')})` : has(x.scala), optional: false, type: 'Boolean' };
    }
    case 'sublist': {
      // from a position (1 is the first), with a length or to the end
      if (args.length < 2 || args.length > 3 || !/^[1-9]\d*$/.test(args[1]) || (args[2] !== undefined && !/^\d+$/.test(args[2]))) return todo(body);
      const from = Number(args[1]) - 1;
      return same(xs => (args[2] === undefined ? `${xs}.drop(${from})` : `${xs}.slice(${from}, ${from + Number(args[2])})`));
    }
    case 'string join': {
      if (args.length > 2) return todo(body);
      const by = args[1] === undefined ? null : translate(`= ${args[1]}`, vars, types, { type: 'String' });
      if (by && (by.todo || by.optional)) return todo(body);
      return { scala: onList(list, xs => `${xs}.mkString${by ? `(${by.scala})` : ''}`), optional: list.optional, type: 'String' };
    }
  }
  return todo(body);
}

/**
 * A condition in FEEL → a Scala `Boolean` — for the branches of an exclusive gateway:
 * a Boolean path, comparisons (`=`, `!=`, `<`, `<=`, `>`, `>=`, also with `null`),
 * `and`, `or`, `not(…)` and parentheses. An optional value compares as Option:
 * `segment = 3` → `segment.contains(3)`, `etag != null` → `etag.isDefined`.
 */
export function feelCondition(expression: string, vars: Map<string, ScalaVar>, types: TypeDef[]): Translated {
  const raw = expression.trim();
  const body = raw.startsWith('=') ? raw.slice(1).trim() : raw;
  if (!body) return todo(raw, 'no condition');
  const out = condition(body, vars, types);
  return out ?? todo(body, 'condition');
}

/** split at a top-level keyword (`and`, `or`) — not inside quotes or parentheses */
function splitTop(text: string, word: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = false, start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && text[i - 1] !== '\\') quote = !quote;
    if (quote) continue;
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && text.slice(i, i + word.length + 2) === ` ${word} `) {
      parts.push(text.slice(start, i));
      start = i + word.length + 2;
      i += word.length + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map(p => p.trim());
}

/** the outer parentheses belong together: `(a and b)` */
const wrapped = (t: string): boolean => {
  if (!t.startsWith('(') || !t.endsWith(')')) return false;
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '(') depth++;
    if (t[i] === ')') depth--;
    if (depth === 0 && i < t.length - 1) return false;
  }
  return true;
};

/** `left op right` at the first comparison outside texts, parentheses and brackets (`count(xs[ok = true]) > 0`) */
function comparison(t: string): [string, string, string] | null {
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '"') { for (i++; i < t.length && t[i] !== '"'; i++) if (t[i] === '\\') i++; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (depth !== 0 || i === 0) continue;
    const op = ['!=', '<=', '>=', '=', '<', '>'].find(o => t.startsWith(o, i));
    if (!op) continue;
    const right = t.slice(i + op.length).trim();
    return right ? [t.slice(0, i).trim(), op, right] : null;
  }
  return null;
}

/** A comparison, `and`/`or` or `not(…)` at the top - what `condition` reads, not a value on its own. */
function isCondition(body: string): boolean {
  return !!comparison(body) || splitTop(body, 'or').length > 1 || splitTop(body, 'and').length > 1
    || (/^not\s*\(/.test(body) && closingParen(body.slice(body.indexOf('('))) === body.length - body.indexOf('(') - 1);
}

/**
 * `count(list)` against 0 or 1 says whether the list is empty: `= 0`, `< 1` → `.isEmpty`;
 * `!= 0`, `> 0`, `>= 1` → `.nonEmpty`. A list that may be missing is neither (FEEL: null).
 */
function emptiness(left: string, op: string, right: string, vars: Map<string, ScalaVar>, types: TypeDef[]): Translated | null {
  const call = /^count\s*\(/.exec(left);
  if (!call || closingParen(left.slice(call[0].length - 1)) !== left.length - call[0].length) return null;
  const empty = (right === '0' && op === '=') || (right === '1' && op === '<');
  const some = (right === '0' && (op === '!=' || op === '>')) || (right === '1' && op === '>=');
  if (!empty && !some) return null;
  const args = splitComma(left.slice(call[0].length, -1));
  if (args.length !== 1) return null;
  const list: Result = translate(`= ${args[0]}`, vars, types);
  if (list.todo || !list.collection) return null;
  const is = empty ? 'isEmpty' : 'nonEmpty';
  return { scala: list.optional ? `${list.scala}.exists(_.${is})` : `${list.scala}.${is}`, optional: false };
}

function condition(text: string, vars: Map<string, ScalaVar>, types: TypeDef[]): Translated | null {
  const t = text.trim();
  if (wrapped(t)) {
    const inner = condition(t.slice(1, -1), vars, types);
    return inner && { scala: `(${inner.scala})`, optional: false };
  }
  for (const [word, op] of [['or', '||'], ['and', '&&']] as const) {
    const parts = splitTop(t, word);
    if (parts.length > 1) {
      const each = parts.map(p => condition(p, vars, types));
      if (each.some(e => !e || e.todo)) return null;
      return { scala: each.map(e => e!.scala).join(` ${op} `), optional: false };
    }
  }
  const not = /^not\s*\((.*)\)$/s.exec(t);
  if (not) {
    const inner = condition(not[1], vars, types);
    return inner && !inner.todo ? { scala: `!(${inner.scala})`, optional: false } : null;
  }
  const cmp = comparison(t);
  if (cmp) {
    const [left, op, right] = cmp;
    const filled = emptiness(left, op, right, vars, types);
    if (filled) return filled;
    // a field of some cases of an ADT In, required where it is: `= null` is «another case»
    const v = vars.get(bare(withoutIn(left.trim(), vars)));
    if (right.trim() === 'null' && (op === '=' || op === '!=') && v?.byCase) {
      const holders = Object.entries(v.byCase.own);
      if (holders.length && holders.every(([, o]) => !o.optional)) {
        const is = holders.map(([c]) => `${v.byCase!.at}.isInstanceOf[${c}]`);
        const any = is.length === 1 ? is[0] : `(${is.join(' || ')})`;
        return { scala: op === '!=' ? any : `!${any}`, optional: false };
      }
    }
    const l = translate(`= ${left}`, vars, types);
    if (l.todo) return null;
    if (right.trim() === 'null') {
      if (op === '=') return { scala: l.optional ? `${l.scala}.isEmpty` : 'false', optional: false };
      if (op === '!=') return { scala: l.optional ? `${l.scala}.isDefined` : 'true', optional: false };
      return null;
    }
    // the right side in the type of the left one — an enum case, a Long literal
    const r = feelToScala(`= ${right}`, vars, types, l.type ? { type: l.type } : undefined);
    if (r.todo) return null;
    const scalaOp = op === '=' ? '==' : op;
    if (l.optional && !r.optional) {
      if (op === '=') return { scala: `${l.scala}.contains(${r.scala})`, optional: false };
      if (op === '!=') return { scala: `!${l.scala}.contains(${r.scala})`, optional: false };
      return { scala: `${l.scala}.exists(_ ${scalaOp} ${r.scala})`, optional: false };
    }
    if (!l.optional && r.optional) {
      if (op === '=') return { scala: `${r.scala}.contains(${l.scala})`, optional: false };
      if (op === '!=') return { scala: `!${r.scala}.contains(${l.scala})`, optional: false };
      // FEEL: a comparison with null is null - not true
      return { scala: `${r.scala}.exists(${l.scala} ${scalaOp} _)`, optional: false };
    }
    // both may be missing: an order holds only where both are there
    if (l.optional && r.optional && op !== '=' && op !== '!=') {
      return { scala: `${l.scala}.zip(${r.scala}).exists((a, b) => a ${scalaOp} b)`, optional: false };
    }
    return { scala: `${l.scala} ${scalaOp} ${r.scala}`, optional: false };
  }
  // a Boolean on its own
  const b = feelToScala(`= ${t}`, vars, types, { type: 'Boolean' });
  if (b.todo) return null;
  return { scala: b.optional ? `${b.scala}.contains(true)` : b.scala, optional: false };
}

/**
 * `if C then A else B` at the top (not inside parentheses, brackets or quotes) —
 * the three parts; nested `if`s belong to their part.
 */
function splitIf(body: string): [string, string, string] | null {
  if (!/^if\s/.test(body)) return null;
  let depth = 0, quote = false, nested = 0, thenAt = -1;
  const word = (i: number, w: string) => body.startsWith(w, i) && /\s/.test(body[i - 1] ?? ' ') && /\s/.test(body[i + w.length] ?? ' ');
  for (let i = 2; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"' && body[i - 1] !== '\\') quote = !quote;
    if (quote) continue;
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth !== 0) continue;
    if (word(i, 'if')) nested++;
    else if (word(i, 'then') && nested === 0 && thenAt < 0) thenAt = i;
    else if (word(i, 'else')) {
      if (nested > 0) nested--;
      else if (thenAt >= 0) return [body.slice(2, thenAt).trim(), body.slice(thenAt + 4, i).trim(), body.slice(i + 4).trim()];
    }
  }
  return null;
}

/** One of two values, as the target needs it: `Some(…)` where only the other one may be missing. */
function sameShape(a: Translated, b: Translated): [string, string, boolean] {
  const [all, optional] = sameShapes([a, b]);
  return [all[0], all[1], optional];
}

/** `sameShape` for several values — the arms of a match */
function sameShapes(ts: Translated[]): [string[], boolean] {
  const optional = ts.some(t => t.optional);
  const some = (t: Translated) => (t.optional || !optional ? t.scala : t.scala === 'None' ? 'None' : `Some(${t.scala})`);
  return [ts.map(some), optional];
}

/**
 * `if x != null then A else B` with `x` a field of some cases of an ADT In: one
 * match on the cases. A case with `x` takes `A`, the others `B`; in each case its
 * own fields are `v.field` — a field it does not have is `None`. A case where `x`
 * is optional decides by it.
 */
function byCases(x: string, v: ScalaVar & { byCase: CaseAccess }, present: string, missing: string, vars: Map<string, ScalaVar>, types: TypeDef[], target?: Pick<Field, 'type' | 'optional' | 'collection'>): Translated | null {
  const { at, cases } = v.byCase;
  // only vars of the same match — the cases of another In are not known here
  if ([...vars.values()].some(o => o.byCase && o.byCase.at !== at)) return null;
  const arms: Translated[] = [];
  for (const c of cases) {
    const inCase = new Map([...vars].map(([n, o]): [string, ScalaVar] => {
      if (!o.byCase) return [n, o];
      const { byCase: _b, ...plain } = o;
      const own = o.byCase.own[c];
      return [n, own ? { ...plain, scala: own.scala, optional: own.optional } : { ...plain, scala: 'None', optional: true }];
    }));
    const own = v.byCase.own[c];
    if (!own) { arms.push(translate(`= ${missing}`, inCase, types, target)); continue; }
    if (!own.optional) { arms.push(translate(`= ${present}`, inCase, types, target)); continue; }
    const bound = new Map(inCase).set(x, { ...inCase.get(x)!, scala: ident(x), optional: false });
    const a = translate(`= ${present}`, bound, types, target);
    const b = translate(`= ${missing}`, inCase, types, target);
    if (a.todo || b.todo) return null;
    const [sa, sb, optional] = sameShape(a, b);
    arms.push({ scala: `(${own.scala} match { case Some(${ident(x)}) => ${sa}; case None => ${sb} })`, optional });
  }
  if (arms.some(a => a.todo)) return null;
  const [scalas, optional] = sameShapes(arms);
  return { scala: `(${at} match { ${cases.map((c, i) => `case v: ${c} => ${scalas[i]}`).join('; ')} })`, optional };
}

function ifThenElse(body: string, vars: Map<string, ScalaVar>, types: TypeDef[], target?: Pick<Field, 'type' | 'optional' | 'collection'>): Translated | null {
  const parts = splitIf(body);
  if (!parts) return null;
  const [cond, yes, no] = parts;
  // `x != null` (or `x = null`) of an optional variable: in its branch x is there — a match binds it
  const known = /^([A-Za-z_][A-Za-z0-9_]*)\s*(!=|=)\s*null$/.exec(withoutIn(cond, vars));
  const v = known ? vars.get(known[1]) : undefined;
  if (known && v?.byCase) {
    const [present, missing] = known[2] === '!=' ? [yes, no] : [no, yes];
    const matched = byCases(known[1], v as ScalaVar & { byCase: CaseAccess }, present, missing, vars, types, target);
    if (matched) return matched;
  }
  if (known && v?.optional && !v.headers) {
    const [present, missing] = known[2] === '!=' ? [yes, no] : [no, yes];
    const bound = new Map(vars).set(known[1], { ...v, scala: ident(known[1]), optional: false });
    const a = translate(`= ${present}`, bound, types, target);
    const b = translate(`= ${missing}`, vars, types, target);
    if (a.todo || b.todo) return todo(body);
    const [sa, sb, optional] = sameShape(a, b);
    return { scala: `(${v.scala} match { case Some(${ident(known[1])}) => ${sa}; case None => ${sb} })`, optional };
  }
  const c = condition(cond, vars, types);
  if (!c || c.todo) return todo(body, 'condition');
  const a = translate(`= ${yes}`, vars, types, target);
  const b = translate(`= ${no}`, vars, types, target);
  if (a.todo || b.todo) return todo(body);
  const [sa, sb, optional] = sameShape(a, b);
  return { scala: `(if ${c.scala} then ${sa} else ${sb})`, optional };
}

/** the elements of a list — split at commas outside quotes, parentheses and brackets */
function splitComma(text: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = false, start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && text[i - 1] !== '\\') quote = !quote;
    if (quote) continue;
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out.map(x => x.trim()).filter(Boolean);
}

/** `[ a, b ]` → `Seq(a, b)`; optional elements fall away where they are missing (`.flatten`). */
function listOf(body: string, vars: Map<string, ScalaVar>, types: TypeDef[], target?: Target): Result | null {
  // one list: its `[` closes at the end — not `[1, 2][item > 1]`
  if (!body.startsWith('[') || openingBracket(body) !== 0) return null;
  const inner = body.slice(1, -1).trim();
  if (!inner) return { scala: 'Seq.empty', optional: false, collection: true };
  const items = splitComma(inner);
  const element = target ? { type: target.type } : undefined;
  const each: Result[] = items.map(x => translate(`= ${x}`, vars, types, element));
  if (each.some(e => e.todo)) return todo(body);
  // what its elements are: as the target says, as they all say — or the numbers written
  const said = each[0].type && each.every(e => !e.collection && e.type === each[0].type) ? each[0].type : undefined;
  const written = items.every(x => /^-?\d+$/.test(x)) ? 'Int' : items.every(x => /^-?\d+(\.\d+)?$/.test(x)) ? 'Double' : undefined;
  const type = target?.type ?? said ?? written;
  const shape = { optional: false, ...(type ? { type } : {}), collection: true };
  if (each.every(e => !e.optional)) return { scala: `Seq(${each.map(e => e.scala).join(', ')})`, ...shape };
  return { scala: `Seq(${each.map(e => (e.optional ? e.scala : `Some(${e.scala})`)).join(', ')}).flatten`, ...shape };
}

/** `a.b.c` → the names; null if it is not a plain path */
function splitPath(body: string): string[] | null {
  const out: string[] = [];
  const re = /\s*(`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)\s*(\.|$)/y;
  let at = 0;
  while (at < body.length) {
    re.lastIndex = at;
    const m = re.exec(body);
    if (!m) return null;
    out.push(m[1]);
    at = re.lastIndex;
    if (m[2] === '') break;
  }
  return at >= body.length && out.length ? out : null;
}

const TIME_TYPES = ['LocalDate', 'LocalDateTime', 'Instant'];

function literalOf(body: string, target: Pick<Field, 'type'> | undefined, types: TypeDef[]): Translated | null {
  if (body === 'null') return { scala: 'None', optional: true };
  if (body === 'true' || body === 'false') return { scala: body, optional: false };
  const str = /^"((?:[^"\\]|\\.)*)"$/.exec(body);
  if (str) {
    // a case of an enum: `ProductType.Account` — a name the enum lacks stays to check
    const en = enumOf(target?.type, types);
    if (en) {
      if (en.adt) return todo(body, `${en.name} has cases with fields — a text is not enough`);
      if (en.cases.includes(str[1]) || (en.open && /^[A-Za-z_]\w*$/.test(str[1]))) return { scala: `${en.name}.${ident(str[1])}`, optional: false };
      return todo(body, `«${str[1]}» is no case of ${en.name}`);
    }
    // a text for a date field: parsed, as JSON reads it (`"2299-12-31"` → `LocalDate.parse(…)`)
    const time = TIME_TYPES.includes(target?.type ?? '') ? target!.type : null;
    if (time) return { scala: `${time}.parse("${str[1]}")`, optional: false };
    return { scala: `"${str[1]}"`, optional: false };
  }
  // `date("2299-12-31")`, `date and time("…")`: the date itself - its text for a text field
  const date = /^(date|date and time)\(\s*("(?:[^"\\]|\\.)*")\s*\)$/.exec(body);
  if (date) {
    const type = date[1] === 'date' ? 'LocalDate' : 'LocalDateTime';
    const wanted = target?.type;
    if (wanted && !TIME_TYPES.includes(wanted)) return { scala: date[2], optional: false };
    return { scala: `${wanted ?? type}.parse(${date[2]})`, optional: false };
  }
  if (/^-?\d+(\.\d+)?$/.test(body)) {
    const t = target?.type;
    if (t === 'Long' && !body.includes('.')) return { scala: `${body}L`, optional: false };
    if (t === 'BigDecimal') return { scala: `BigDecimal(${JSON.stringify(body)})`, optional: false };
    if ((t === 'Double') && !body.includes('.')) return { scala: `${body}.0`, optional: false };
    return { scala: body, optional: false };
  }
  return null;
}

/** The enum a target type is (a type of the collection) — with its cases; an ADT has fields in them. */
function enumOf(type: string | undefined, types: TypeDef[]): { name: string; cases: string[]; adt: boolean; open?: boolean } | null {
  const own = type ? types.find(t => t.id === type) : undefined;
  if (own?.kind !== 'enum') return null;
  // an enum of the catalog by its full name (nothing imports it), one known only by an import with any case
  const ext = own as { qualified?: string; openCases?: boolean };
  return { name: ext.qualified ?? own.name, ...(ext.openCases ? { open: true } : {}), cases: (own.values ?? []).map(v => v.name), adt: (own.values ?? []).some(v => v.fields?.length) };
}

/**
 * The value for a target field: `Some(…)` where an optional field gets a sure
 * value; where a required one gets an optional value the caller decides
 * (`needed`) — in the output mapper it becomes a step that fails with a message.
 */
export function forTarget(t: Translated, targetOptional: boolean): { scala: string; needed?: boolean } {
  if (t.todo) return { scala: t.scala };
  if (targetOptional) return { scala: t.optional ? t.scala : t.scala === 'None' ? 'None' : `Some(${t.scala})` };
  return t.optional ? { scala: t.scala, needed: true } : { scala: t.scala };
}

/** A Scala value as text — for a header or a query value. */
export const asText = (scala: string, type: string | undefined): string =>
  type === 'String' ? scala : `${scala}.toString`;

export { ident as scalaIdent };
