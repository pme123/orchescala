// The examples of an `Out` where its fields are computed from the response (`hasAddresses =
// count(body.results) > 0`): the generated test compares what the outputMapper makes of
// `ServiceOut.mockMinimal` with `Out.exampleMinimal` - so the example must say what the mapping
// gives for that response, not the example of a Boolean (`true`). The mappings are evaluated in FEEL
// against the response and the `In` as their examples are (full and minimal, by the rules of
// `exampleMinimal` in scala.ts); a field the code or the user gives an example stays as it is.
import { evaluate } from 'feelin';
import { caseName } from '../scalaTypes.ts';
import type { Field, TypeDef } from '../types';
import type { CollectionService, ServiceCollectionSpec } from './types';

/** the values the examples of the domain have for these types (`SCALAR_EXAMPLE` in scala.ts) */
const SCALAR: Record<string, unknown> = { String: 'Beispiel', Boolean: true, Int: 1, Long: 1, Double: 1.0, BigDecimal: 100 };
const NUMBERS = new Set(['Int', 'Long', 'Double']);
/** a mapping that only takes a value over (`= body.name`) - nothing computed */
const PLAIN = /^=\s*[A-Za-z_][\w.]*\s*$/;

type Types = ReadonlyMap<string, TypeDef>;

/** The value of a field's own example, as JSON - `undefined` where it is no literal. */
function ownValue(f: Field): unknown {
  const e = f.example?.trim();
  if (!e) return undefined;
  if (!e.startsWith('=')) return f.type === 'String' ? e : undefined;
  try {
    const v = evaluate(e.slice(1), {}).value;
    return v === null || typeof v === 'object' ? undefined : v;
  } catch { return undefined; }
}

/** The JSON of a value of the type, as its `example` or `exampleMinimal` writes it. */
function valueOf(type: string, types: Types, minimal: boolean, depth: number, f?: Field): unknown {
  if (f) {
    const own = ownValue(f);
    if (own !== undefined) return own;
  }
  if (type in SCALAR) return SCALAR[type];
  const t = types.get(type);
  if (!t || depth > 8) return undefined;
  if (t.kind === 'enum') {
    // a simple enum is its name; a case of an ADT is not followed
    if ((t.fields ?? []).length || (t.values ?? []).some(v => (v.fields ?? []).length)) return undefined;
    const name = f?.enumCase ?? t.values?.find(v => v.name)?.name;
    return name && caseName(name);
  }
  const out: Record<string, unknown> = {};
  for (const x of t.fields ?? []) {
    if (!x.name) continue;
    const v = fieldValue(x, types, minimal, depth + 1);
    if (v !== undefined) out[x.name] = v;
  }
  return out;
}

function fieldValue(f: Field, types: Types, minimal: boolean, depth: number): unknown {
  if (minimal && f.optional) return null;
  const one = valueOf(f.type, types, minimal, depth, f);
  if (f.map) return minimal ? {} : { key: one };
  // a refined list stays as the example has it - empty it may not fit
  if (f.collection) return minimal && !f.listConstraint?.trim() ? [] : one === undefined ? [] : [one];
  return one;
}

/** Scala and FEEL of a value the mapping gave - `undefined` where it does not fit the field. */
function literal(v: unknown, f: Field): { scala: string; feel: string } | undefined {
  if (typeof v === 'boolean' && f.type === 'Boolean') return { scala: String(v), feel: `= ${v}` };
  if (typeof v === 'number' && NUMBERS.has(f.type) && Number.isFinite(v)) {
    if (f.type !== 'Double' && !Number.isInteger(v)) return undefined;
    const scala = f.type === 'Long' ? `${v}L` : f.type === 'Double' && Number.isInteger(v) ? `${v}.0` : String(v);
    return { scala, feel: `= ${v}` };
  }
  if (typeof v === 'string' && f.type === 'String') return { scala: JSON.stringify(v), feel: `= ${JSON.stringify(v)}` };
  return undefined;
}

function evaluated(expression: string, context: Record<string, unknown>): unknown {
  try { return evaluate(expression.trim().replace(/^=/, ''), context).value; } catch { return undefined; }
}

/** The `Out` of the service with the examples its computed fields have for the examples of the response. */
function outWithExamples(s: CollectionService, out: TypeDef, types: Types): TypeDef {
  const context = (minimal: boolean): Record<string, unknown> => {
    const inValue = s.inTypeId ? valueOf(s.inTypeId, types, minimal, 0) : undefined;
    const body = !s.serviceOut ? null
      : minimal && s.serviceOut.optional ? null
        : s.serviceOut.collection ? (minimal ? [] : [valueOf(s.serviceOut.type, types, false, 0)])
          : valueOf(s.serviceOut.type, types, minimal, 0);
    const headers = Object.fromEntries((s.responseHeaders ?? []).map(h => [h, s.responseHeaderExamples?.[h] ?? 'Beispiel']));
    return { ...(inValue && typeof inValue === 'object' ? inValue : {}), body, headers };
  };
  const full = context(false);
  const minimal = context(true);
  const minimals: Record<string, string> = { ...(out.minimals ?? {}) };
  let changed = false;
  const fields = (out.fields ?? []).map(f => {
    const m = s.outMappings?.find(x => x.name === f.name)?.expression?.trim();
    // only a computed value of a simple field - a refined one may not take what it gives
    if (!m || PLAIN.test(m) || f.optional || f.collection || f.map || f.constraint?.trim() || f.example?.trim()) return f;
    const atFull = literal(evaluated(m, full), f);
    const atMinimal = literal(evaluated(m, minimal), f);
    if (!atFull || !atMinimal) return f;
    changed = true;
    if (atMinimal.scala !== atFull.scala && !(f.name in minimals)) minimals[f.name] = atMinimal.scala;
    return { ...f, example: atFull.feel };
  });
  if (!changed) return out;
  return { ...out, fields, ...(Object.keys(minimals).length ? { minimals } : {}) };
}

/** The collection with the examples of its `Out`s as their mappings give them. */
export function withOutExamples(c: ServiceCollectionSpec): ServiceCollectionSpec {
  const types = new Map(c.types.map(t => [t.id, t]));
  const next = new Map<string, TypeDef>();
  for (const s of c.services) {
    const out = s.outTypeId ? types.get(s.outTypeId) : undefined;
    if (!out || out.kind !== 'case' || s.noOut || s.outCases?.length) continue;
    const t = outWithExamples(s, out, types);
    if (t !== out) next.set(t.id, t);
  }
  return next.size ? { ...c, types: c.types.map(t => next.get(t.id) ?? t) } : c;
}
