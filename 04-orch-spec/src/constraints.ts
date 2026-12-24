// The restrictions the app offers (CONSTRAINTS): template + entered values ↔ Iron expression.
import { CONSTRAINTS, type ConstraintTemplate } from './types.ts';

/** The placeholders of a template: `[N]`, `[M]`, `["X"]` - not a letter of a name (`Match`). */
const PLACEHOLDER = /\b[NMX]\b/g;

/** The values a template starts with, one per input - empty if it takes none. */
export const constraintStart = (t: ConstraintTemplate): string[] =>
  !t.arg ? [] : t.arg === 'text' ? ['.*'] : t.range ? ['1', '10'] : ['1'];

/**
 * The expression with the values. Without a value the restriction would stay empty and the
 * selection would jump back - so an empty one is the start value.
 */
export function constraintOf(t: ConstraintTemplate, values: string[]): string {
  const start = constraintStart(t);
  let i = 0;
  return t.expr.replace(PLACEHOLDER, () => { const n = i++; return values[n]?.trim() || start[n]; });
}

/** The values in an expression of this template - `null` if it is not one of it. */
export function constraintArgs(t: ConstraintTemplate, expr: string): string[] | null {
  const pattern = t.expr
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(PLACEHOLDER, '(.+)')
    .replace(/ & /g, '\\s*&\\s*');
  const m = new RegExp(`^${pattern}$`).exec(expr.trim());
  return m && m.slice(1);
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
