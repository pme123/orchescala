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

/** The clearing number of a `SwissIban["00762"]`, empty for every bank - `null` if it is another restriction. */
export function swissIbanBank(expr: string | undefined): string | null {
  const t = CONSTRAINTS.find(c => c.id === 'swissIban')!;
  return constraintArgs(t, expr ?? '')?.[0] ?? null;
}

/** An IBAN `SwissIban` accepts, with the right check digits - the example of a field without one. */
export function swissIbanExample(bank: string): string {
  const account = `${/^\d{5}$/.test(bank) ? bank : '00762'}011623852957`;
  // the check digits: 98 - (account + «CH00» as numbers) mod 97
  const rest = [...`${account}121700`].reduce((r, d) => (r * 10 + Number(d)) % 97, 0);
  return `CH${String(98 - rest).padStart(2, '0')}${account}`;
}

/** A range nothing fits into (`(GreaterEqual[12] & LessEqual[1])`): its start and end. */
export function emptyRange(expr: string | undefined): [string, string] | null {
  for (const t of CONSTRAINTS.filter(x => x.range)) {
    const [from, to] = constraintArgs(t, expr ?? '') ?? [];
    // `1L`, `0.5` - what is no number (a constant of the domain) is not compared
    const n = (v: string | undefined) => Number(v?.replace(/[LlDdFf]$/, ''));
    if (n(from) > n(to)) return [from, to];
  }
  return null;
}
