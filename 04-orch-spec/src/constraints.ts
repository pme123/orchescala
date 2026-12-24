// The restrictions the app offers (CONSTRAINTS): template + entered values ↔ Iron expression.
import { CONSTRAINTS, type ConstraintTemplate } from './types.ts';

/** The placeholders of a template: `[N]`, `[M]`, `[X]` - not a letter of a name (`Match`). */
const PLACEHOLDER = /\b[NMX]\b/g;

/** The values a template starts with, one per input - empty if it takes none. */
export const constraintStart = (t: ConstraintTemplate): string[] =>
  !t.arg ? [] : [t.start ?? (t.arg === 'text' ? '.*' : '1'), ...(t.range ? ['10'] : [])];

/** A text as a Scala literal - `"\d"` would not compile, so with a backslash or a quote as `"""\d"""` */
const literal = (v: string) => (/["\\]/.test(v) ? `"""${v}"""` : `"${v}"`);

/** The text of a Scala literal - `null` if it is something else (a constant of the domain). */
function textOf(expr: string): string | null {
  const raw = /^"""([\s\S]*)"""$/.exec(expr);
  if (raw) return raw[1];
  const plain = /^"((?:[^"\\]|\\.)*)"$/.exec(expr);
  return plain && plain[1].replace(/\\(["\\])/g, '$1');
}

/**
 * The expression with the values. Without a value the restriction would stay empty and the
 * selection would jump back - so an empty one is the start value.
 */
export function constraintOf(t: ConstraintTemplate, values: string[]): string {
  const start = constraintStart(t);
  let i = 0;
  return t.expr.replace(PLACEHOLDER, p => {
    const n = i++;
    const v = values[n]?.trim() || start[n];
    return p === 'X' ? literal(v) : v;
  });
}

/** The values in an expression of this template - `null` if it is not one of it. */
export function constraintArgs(t: ConstraintTemplate, expr: string): string[] | null {
  const pattern = t.expr
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(PLACEHOLDER, '(.+)')
    .replace(/ & /g, '\\s*&\\s*');
  const m = new RegExp(`^${pattern}$`).exec(expr.trim());
  if (!m) return null;
  const values = m.slice(1).map(v => (t.arg === 'text' ? textOf(v.trim()) : v));
  return values.every(v => v !== null) ? values : null;
}

/** The clearing number of a `SwissIban["00230"]`, empty if it is not entered yet - `null` if it is another restriction. */
export function swissIbanBank(expr: string | undefined): string | null {
  const t = CONSTRAINTS.find(c => c.id === 'swissIban')!;
  return constraintArgs(t, expr ?? '')?.[0] ?? null;
}

/** A number without what only its Scala type needs: `1L` → `1`, `1.0` → `1` - anything else as it is. */
export const plainNumber = (v: string): string =>
  (/^-?\d+(\.\d+)?[LlDdFf]?$/.test(v.trim()) ? v.trim().replace(/[LlDdFf]$/, '').replace(/\.0+$/, '') : v);

/**
 * A bound as the type of the field needs it: `Long :| GreaterEqual[1L]`, `Double :| GreaterEqual[1.0]` -
 * Tapir finds no schema otherwise. A `BigDecimal` has no literal type: its bounds are Int, Long or
 * Double (BigDecimalConstraints.scala). What is no number (a constant of the domain) stays.
 */
function boundOf(type: string, value: string): string {
  const v = plainNumber(value);
  if (!/^-?\d+(\.\d+)?$/.test(v)) return value;
  const whole = !v.includes('.');
  if (type === 'Long') return whole ? `${v}L` : v;
  if (type === 'Double') return whole ? `${v}.0` : v;
  if (type === 'BigDecimal' && whole && !holds(INT, v)) return `${v}L`;
  return v;
}

export const INT: [bigint, bigint] = [-(2n ** 31n), 2n ** 31n - 1n];
export const LONG: [bigint, bigint] = [-(2n ** 63n), 2n ** 63n - 1n];
/** Is the whole number in the range? As `bigint` - a `number` is not exact at the end of a Long. */
export const holds = ([min, max]: [bigint, bigint], v: string): boolean => BigInt(v) >= min && BigInt(v) <= max;

const NUMBER_TEMPLATES = CONSTRAINTS.filter(t => t.for === 'zahl' && t.arg);

/** The restriction with its bounds in the type of the field - any other one as it is. */
export function constraintFor(type: string, expr: string): string {
  if (!['Int', 'Long', 'Double', 'BigDecimal'].includes(type)) return expr;
  for (const t of NUMBER_TEMPLATES) {
    const args = constraintArgs(t, expr);
    if (args) return constraintOf(t, args.map(a => boundOf(type, a)));
  }
  return expr;
}

/** A bound the type of the field cannot have (`Int :| GreaterEqual[1.5]`) - it would not compile. */
export function wrongBound(type: string, expr: string | undefined): string | null {
  if (!['Int', 'Long', 'BigDecimal'].includes(type)) return null;
  for (const t of NUMBER_TEMPLATES) {
    for (const v of (constraintArgs(t, expr ?? '') ?? []).map(plainNumber)) {
      if (/^-?\d+$/.test(v) ? !holds(type === 'Int' ? INT : LONG, v) : type !== 'BigDecimal' && /^-?\d+\.\d+$/.test(v)) return v;
    }
  }
  return null;
}

/** A number the restriction allows: the wanted one, otherwise the bound next to it. */
export function numberWithin(expr: string | undefined, wanted: number): number {
  for (const t of NUMBER_TEMPLATES) {
    const args = constraintArgs(t, expr ?? '')?.map(a => Number(plainNumber(a)));
    if (!args || args.some(Number.isNaN)) continue;
    const [min, max] = t.id === 'max' ? [-Infinity, args[0]] : [args[0], args[1] ?? Infinity];
    return min > max ? wanted : Math.min(Math.max(wanted, min), max);
  }
  return wanted;
}

/** A range nothing fits into (`(GreaterEqual[12] & LessEqual[1])`): its start and end. */
export function emptyRange(expr: string | undefined): [string, string] | null {
  for (const t of CONSTRAINTS.filter(x => x.range)) {
    const [from, to] = constraintArgs(t, expr ?? '') ?? [];
    if (from === undefined) continue;
    // what is no number (a constant of the domain) is not compared
    if (Number(plainNumber(from)) > Number(plainNumber(to))) return [plainNumber(from), plainNumber(to)];
  }
  return null;
}
