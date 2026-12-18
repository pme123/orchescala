// FEEL → JUEL: the specification speaks FEEL, Camunda 7 speaks JUEL.
//
// In the specification, mapping values and conditions are FEEL
// (`= client.address.zip`), independent of the engine. On export the app
// translates them into what the engine understands: Camunda 8 takes FEEL as it
// is; for Camunda 7 it becomes JUEL (`${client.address.zip}`).
//
// The translation is **structural** via the parse tree of feelin (lezer-feel),
// not by text replacement — otherwise `a = b` inside a string would become
// a `==`. The subset that has a JUEL counterpart:
//
//   Paths            client.address.zip      → client.prop("address").prop("zip").stringValue()
//   Literals         "x" · 1 · true · null   → same
//   Arithmetic       + - * /                 → same  (text + text → concat)
//   Comparisons      = != < > <= >=          → == != < > <= >=
//   between / in     a between 1 and 3       → (a >= 1 && a <= 3)
//   Logic            and · or · not(x)       → && · || · !(x)
//   Condition        if c then a else b      → (c ? a : b)
//   List index       items[1]                → items[0]  (FEEL counts from 1)
//   Filter           items[item.x = 1]       → S(items).jsonPath("$[?(@.x == 1)]").elementList()
//   Count            count(x)                → x.size()
//   empty list       x = []                  → empty x
//   set field        context put(x, "k", 1)  → x.prop("k", 1)
//
// A variable that may be missing is read by Camunda 7 with `execution.getVariable("x")`
// — `${x}` throws «Unknown property» if `x` is not set. This applies to
// every variable that is compared with `null` or checked for empty
// (`x != null`, `empty x`), and to every one that is optional according to the data model
// (`JuelOptions.optional`).
//
// A path reads JSON in Camunda 7: Orchescala stores objects as Spin JSON.
// So `prop("…")` per step and at the end the value according to the type of the field
// (`stringValue()`, `numberValue()`, `boolValue()`; a list for `count` and
// index as `elementList()`) — as written by hand in the project. Without a
// known type the value stays the JSON node, in a comparison `value()`.
// `a.b != null` checks every step (`hasProp`, `isNull`) — `prop` throws
// otherwise. The result of a DMN decision is not JSON but a Map or
// List (`JuelOptions.plainRoots`): there `a.b` stays.
//
// Everything else — other functions, contexts, date values, for/some/every —
// has no JUEL counterpart; the translation reports that instead of guessing.

import { parseExpression, SyntaxError as FeelSyntaxError } from 'feelin';
import type { SyntaxNode } from '@lezer/common';
import type { EngineId } from './types';
import type { FeelType, VarNode } from './feel';

export type JuelResult =
  | {
      ok: true; juel: string;
      /** bare variable path without `${}` — for `camunda:in source` */ plain?: string;
      /** a guarded path (`(….hasProp("x") && … ? v : null)`): `v` alone — to compare with an older row */ value?: string;
      /**
       * A text with a line break joined with values: the whole value as a template
       * (`Deposit⏎CHF ${amount}`) - JUEL has no `\n` in a text. Written instead of `${juel}`.
       */
      template?: string;
      /** a context built field by field (`JSON('{}').prop("k", v)`) - where a script can go, the script is written */
      built?: boolean;
    }
  | { ok: false; reason: string };

/** What the target field of a mapping expects — see `JuelOptions.target` */
export interface JuelTarget { type: FeelType; optional: boolean }

/** Body of a FEEL value: `= a + 1` → `a + 1`; null if it is not FEEL. */
export function feelBody(expression: string): string | null {
  const t = expression.trim();
  return t.startsWith('=') ? escapeBreaks(t.slice(1).trim()) : null;
}

/**
 * A line break (or tab) typed into a text of the expression (`"Deposit⏎CHF "`) as FEEL writes
 * it: `\n`. A text over several lines is no FEEL - the parser would drop its quotes.
 */
export function escapeBreaks(body: string): string {
  if (!/[\n\r\t]/.test(body)) return body;
  let out = '';
  let inString = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (inString && c === '\\') { out += c + (body[i + 1] ?? ''); i++; continue; }
    if (c === '"') inString = !inString;
    out += inString && c === '\n' ? '\\n' : inString && c === '\r' ? '\\r' : inString && c === '\t' ? '\\t' : c;
  }
  return out;
}

/** The value of a translated expression as the BPMN takes it: `${…}` - or its template. */
export const juelText = (r: { juel: string; template?: string }): string => r.template ?? `\${${r.juel}}`;

class Unsupported extends Error {}

/** What Camunda 7 has on the execution — counterpart to the import (juelFeel.ts) */
const OWN_KEY = '__ownProcessInstanceKey';
const OWN_BUSINESS_ID = '__ownBusinessId';
const EXECUTION_JUEL: Record<string, string> = {
  [OWN_KEY]: 'execution.processInstanceId',
  [OWN_BUSINESS_ID]: 'execution.processBusinessKey',
  processDefinitionKey: 'execution.getProcessDefinition().getKey()',
};

const children = (n: SyntaxNode): SyntaxNode[] => {
  const out: SyntaxNode[] = [];
  for (let c = n.firstChild; c; c = c.nextSibling) out.push(c);
  return out;
};

export interface JuelOptions {
  /** Process variables that may be missing (optional in the data model) — `execution.getVariable("x")` */
  optional?: ReadonlySet<string>;
  /** every variable may be missing — all are read with `execution.getVariable("x")` (a counter on a gateway) */
  allOptional?: boolean;
  /** the variables with their fields — determine how a Spin path ends (`stringValue()` …) */
  vars?: readonly VarNode[];
  /** Variables that are not JSON in Camunda 7 (result of a DMN decision) — their paths stay `a.b` */
  plainRoots?: ReadonlySet<string>;
  /**
   * What the target field of the mapping expects (`docId: Option[String]`). If the
   * type of the source path is unknown (`any` or not described), its end comes from
   * here (`stringValue()` …) — and an optional target first checks every step
   * whose type is unknown (`hasProp`, `isNull`; the variable at the start with
   * `execution.getVariable("x") != null`): `prop` and `stringValue()` on a
   * missing or null field throw. A required target gets no checks — a missing
   * value is an error there anyway (`prop` throws as it did before).
   * Only a path as the whole expression takes the target: a bare variable (`x`, a
   * `source` in Camunda 7) and a path inside a calculation (`a.b + 1`) get neither
   * the end nor the checks.
   */
  target?: JuelTarget | null;
}

/** How a Spin path ends, depending on the type of the field */
const SPIN_VALUE: Partial<Record<FeelType, string>> = {
  string: 'stringValue()', date: 'stringValue()', 'date time': 'stringValue()', time: 'stringValue()', duration: 'stringValue()',
  number: 'numberValue()', boolean: 'boolValue()',
};
/** What a value is used for: as a result, in a comparison or a calculation, as a list, in a test for empty */
type Use = 'value' | 'scalar' | 'list' | 'empty';

/**
 * The own instance is always the context `camunda.processInstance` (Camunda 8 from 8.10):
 * its key is in Camunda 7 `execution.processInstanceId`, its business id
 * `execution.processBusinessKey`. Outside text literals it becomes a placeholder that
 * EXECUTION_JUEL translates — a variable named `processInstanceId` or `businessKey`
 * stays a variable.
 */
const ownInstance = (body: string): string =>
  body.split(/("(?:[^"\\]|\\.)*")/).map((part, i) => (i % 2 === 1 ? part
    : part.replace(/(?<![\w.])(?:string\(\s*camunda\.processInstance\.key\s*\)|camunda\.processInstance\.key)(?![\w])/g, OWN_KEY)
      .replace(/(?<![\w.])camunda\.processInstance\.businessId(?![\w])/g, OWN_BUSINESS_ID))).join('');
/**
 * A name in backticks (`` `letter-id` ``) — FEEL reads it as one variable, the parser
 * here does not. Outside text literals it becomes a placeholder (`__bqName0`) that the
 * translation maps back: in JUEL to `execution.getVariable("letter-id")`, in the
 * Groovy JSON script to `v('letter-id')`.
 */
function hideBackticks(body: string): { src: string; real: (name: string) => string; back: (text: string) => string } {
  // a prefix the expression does not contain — a variable may be called `__bqName0` itself
  let BQ = '__bqName';
  while (body.includes(BQ)) BQ += '_';
  const names: string[] = [];
  const src = body.split(/("(?:[^"\\]|\\.)*")/).map((part, i) => (i % 2 === 1 ? part
    : part.replace(/`([^`]+)`/g, (_, n: string) => `${BQ}${names.push(n) - 1}`))).join('');
  const re = new RegExp(`${BQ}(\\d+)`, 'g');
  return {
    src,
    real: name => (name.startsWith(BQ) ? names[Number(name.slice(BQ.length))] ?? name : name),
    back: text => text.replace(re, (_, k: string) => `\`${names[Number(k)]}\``),
  };
}

/** A reason names the expression as written - not the placeholders of `ownInstance`. */
const ownBack = (reason: string): string =>
  reason.replaceAll(OWN_KEY, 'camunda.processInstance.key').replaceAll(OWN_BUSINESS_ID, 'camunda.processInstance.businessId');

/** Translate a FEEL body to JUEL (without `${}`). */
export function feelToJuel(body: string, opts: JuelOptions = {}): JuelResult {
  const bq = hideBackticks(ownInstance(escapeBreaks(body.trim())));
  const src = bq.src;
  if (!src) return { ok: false, reason: 'leerer Ausdruck' };
  let top: SyntaxNode;
  try {
    top = parseExpression(src, {}, 'expression').topNode;
  } catch (e) {
    return { ok: false, reason: e instanceof FeelSyntaxError ? 'kein gültiges FEEL' : String(e) };
  }
  const text = (n: SyntaxNode) => src.slice(n.from, n.to);
  /** out: the bare path (`plain`, for `camunda:in source`) — without `execution.getVariable` */
  let wrap = true;
  /** the guarded value of the whole expression, without its checks (see `JuelResult.value`) */
  let topValue: string | undefined;
  /** a context was built field by field (`JSON('{}').prop(…)`) */
  let built = false;
  const getVariable = (name: string) => `execution.getVariable("${bq.real(name)}")`;
  /**
   * A variable that may be missing here: compared with `null` or checked
   * for empty. For a path (`a.b`) its start — `null.b` is null in JUEL.
   */
  const unsetSafe = (n: SyntaxNode): string => {
    if (n.name === 'PathExpression') {
      const [base, , prop] = children(n).filter(k => !k.type.isError);
      if (base && prop) return spin(n) ? `${unsetSafe(base)}.prop("${text(prop)}")` : `${unsetSafe(base)}.${text(prop)}`;
    }
    const raw = n.name === 'VariableName' ? text(n) : '';
    // the real name of a name in backticks (`letter-id`) — that one is always read from the execution
    const name = bq.real(raw);
    return name && wrap && !EXECUTION_JUEL[name] && name !== 'item' && (raw !== name || /^[A-Za-z_]\w*$/.test(name)) ? getVariable(name) : tr(n);
  };

  /** the variable at the start of a path (`a` in `a.b[1].c`) */
  const rootOf = (n: SyntaxNode): SyntaxNode | null => {
    if (n.name === 'VariableName') return n;
    const [base, , index] = children(n).filter(k => !k.type.isError);
    if (n.name === 'PathExpression' && base) return rootOf(base);
    if (n.name === 'FilterExpression' && base && index?.name === 'NumericLiteral') return rootOf(base);
    return null;
  };
  /** a path in JSON (Spin) — not on the execution and not in the result of a DMN decision */
  const spin = (n: SyntaxNode): boolean => {
    if (n.name !== 'PathExpression') return false;
    const root = rootOf(n);
    const name = root ? bq.real(text(root)) : '';
    return !!root && !EXECUTION_JUEL[name] && !opts.plainRoots?.has(name);
  };
  /** the node in the variable tree — for the type at the end of a path */
  const varOf = (n: SyntaxNode): VarNode | null => {
    const [base, , prop] = children(n).filter(k => !k.type.isError);
    if (n.name === 'VariableName') return opts.vars?.find(v => v.name === bq.real(text(n))) ?? null;
    if (n.name === 'PathExpression' && base && prop) return varOf(base)?.children?.find(c => c.name === text(prop)) ?? null;
    if (n.name === 'FilterExpression' && base) {
      const list = varOf(base);
      return list?.type === 'list' ? { ...list, type: list.children?.length ? 'context' : 'any' } : null;
    }
    return null;
  };
  /** the target of the mapping speaks for the whole expression when the path itself has no type */
  const fromTarget = (n: SyntaxNode, top: boolean): boolean => {
    const known = varOf(n)?.type;
    return top && !!opts.target && (!known || known === 'any') && !!SPIN_VALUE[opts.target.type];
  };
  const typeOf = (n: SyntaxNode, top: boolean): FeelType =>
    fromTarget(n, top) ? opts.target!.type : varOf(n)?.type ?? 'any';
  /** the end of a Spin path: the value as `use` needs it */
  const ending = (n: SyntaxNode, chain: string, use: Use, top = false): string => {
    if (!spin(n)) return chain;
    const type = typeOf(n, top);
    if (use === 'list') return `${chain}.elementList()`;
    if (use === 'empty') return type === 'string' ? `${chain}.stringValue()` : type === 'list' ? `${chain}.elementList()` : chain;
    const value = SPIN_VALUE[type];
    if (value) return `${chain}.${value}`;
    return use === 'scalar' && type !== 'list' && type !== 'context' ? `${chain}.value()` : chain;
  };
  /**
   * What a Spin path must check before it reads: per optional step (according to the
   * data model) `hasProp` and `isNull` — `prop` throws «Unable to find …» otherwise;
   * an optional variable at the start with `!= null`. Empty if nothing may be missing.
   * `unknown`: also every step whose type is unknown (for an optional target).
   */
  const guards = (n: SyntaxNode, unknown = false): string[] => {
    // already checked by the condition of an `if` around it (`if a.b != null then a.b …`)
    if (proven.has(text(n))) return [];
    if (n.name === 'VariableName') {
      const name = bq.real(text(n)), v = varOf(n);
      return v?.optional || opts.optional?.has(name) || (unknown && (!v || v.type === 'any')) ? [`${unsetSafe(n)} != null`] : [];
    }
    if (n.name !== 'PathExpression' || !spin(n)) return [];
    const [base, , prop] = children(n).filter(k => !k.type.isError);
    if (!base || !prop || (base.name !== 'VariableName' && base.name !== 'PathExpression')) return [];
    const before = guards(base, unknown);
    const v = varOf(n);
    if (!v?.optional && !(unknown && (!v || v.type === 'any'))) return before;
    const b = tr(base), p = JSON.stringify(text(prop));
    return [...before, `${b}.hasProp(${p})`, `!${b}.prop(${p}).isNull()`];
  };
  const val = (n: SyntaxNode, use: Use, top = false): string => {
    const v = ending(n, tr(n), use, top);
    if ((use !== 'value' && use !== 'scalar') || n.name !== 'PathExpression' || !spin(n)) return v;
    // unknown whether the steps may be missing — the optional target says so
    const g = guards(n, fromTarget(n, top) && opts.target!.optional);
    if (!g.length) return v;
    if (top) topValue = v;
    return `(${g.join(' && ')} ? ${v} : null)`;
  };
  /**
   * Paths (FEEL text) the condition of an enclosing `if` has shown to be set — with their prefixes,
   * each with the variable it starts from (its real name). Keyed by the text as written: `a . b` is
   * not recognised as the checked one - that only keeps a guard that could be left out. A path
   * through an index (`a[1].b`) proves nothing at all.
   */
  const proven = new Map<string, string>();
  /** What a condition shows to be set: `x != null` (also joined with `and`) — `x = null` for the else */
  const setBy = (n: SyntaxNode, negated: boolean): Array<[string, string]> => {
    const kids = children(n).filter(k => !k.type.isError);
    if (n.name === 'ParenthesizedExpression') {
      const inner = kids.find(k => k.name !== '(' && k.name !== ')');
      return inner ? setBy(inner, negated) : [];
    }
    if (n.name === (negated ? 'Disjunction' : 'Conjunction')) return kids.filter(k => k.name !== 'and' && k.name !== 'or').flatMap(k => setBy(k, negated));
    if (n.name !== 'Comparison') return [];
    const [a, op, b] = kids;
    if (!a || !b || op?.name !== 'CompareOp' || text(op) !== (negated ? '=' : '!=')) return [];
    const x = b.name === 'null' ? a : a.name === 'null' ? b : null;
    const paths: string[] = [];
    let k: SyntaxNode | undefined = x ?? undefined;
    for (; k?.name === 'PathExpression'; k = children(k)[0]) paths.push(text(k));
    // only a plain path from a variable - not one through an index or a call
    if (k?.name !== 'VariableName') return [];
    paths.push(text(k));
    const root = bq.real(text(k));
    // keyed by the FEEL text: a name bound anew inside the branch would count as checked. JUEL here
    // has no `for`, `some`/`every` or function (they are «kein JUEL-Gegenstück», asserted in the
    // tests) - a filter binds `item` anew, so a path from `item` never counts as checked; a context
    // binds its keys (see `Context`)
    return root === 'item' ? [] : paths.map(p => [p, root]);
  };
  /** translate `n` while `paths` are known to be set */
  const withProven = (paths: Array<[string, string]>, f: () => string): string => {
    const added = paths.filter(([p]) => !proven.has(p));
    added.forEach(([p, root]) => proven.set(p, root));
    try { return f(); } finally { added.forEach(([p]) => proven.delete(p)); }
  };
  /** is the value set? For a Spin path every step — `prop` throws if the field is missing */
  const present = (n: SyntaxNode): string => {
    if (spin(n)) {
      const [base, , prop] = children(n).filter(k => !k.type.isError);
      const b = unsetSafe(base), p = JSON.stringify(text(prop));
      return `${present(base)} && ${b}.hasProp(${p}) && !${b}.prop(${p}).isNull()`;
    }
    return `${unsetSafe(n)} != null`;
  };

  /**
   * A list or a context of fixed values only, as JSON text
   * (`[6026, 102]`, `{"a": 1}`) — null as soon as something in it is not a literal.
   */
  const constantJson = (n: SyntaxNode): string | null => {
    const kids = children(n).filter(k => !k.type.isError);
    switch (n.name) {
      case 'List': {
        const items = kids.filter(k => k.name !== '[' && k.name !== ']').map(constantJson);
        return items.some(x => x == null) ? null : `[${items.join(', ')}]`;
      }
      case 'Context': {
        const parts: string[] = [];
        for (const e of kids.filter(k => k.name === 'ContextEntry')) {
          const [key, value] = children(e).filter(k => !k.type.isError);
          if (!key || !value) return null;
          const name = children(key)[0];
          const k = name?.name === 'StringLiteral' ? JSON.parse(text(name)) as string : text(key).trim();
          const v = constantJson(value);
          if (v == null) return null;
          parts.push(`${JSON.stringify(k)}: ${v}`);
        }
        return `{${parts.join(', ')}}`;
      }
      case 'StringLiteral': return JSON.stringify(JSON.parse(text(n)) as string);
      case 'NumericLiteral': case 'BooleanLiteral': case 'null': return text(n);
      case 'ArithmeticExpression': {
        // a negative number (`-5`) is a calculation here
        const t = text(n).replace(/\s+/g, '');
        return /^-\d+(\.\d+)?$/.test(t) ? t : null;
      }
      default: return null;
    }
  };

  /** `string(x)` → the expression inside, otherwise null */
  const stringCall = (n: SyntaxNode): SyntaxNode | null => {
    if (n.name !== 'FunctionInvocation') return null;
    const [fn, , params] = children(n).filter(k => !k.type.isError);
    const args = params ? children(params) : [];
    return fn && text(fn) === 'string' && args.length === 1 ? args[0] : null;
  };
  /** does the node yield text? Literal, `string(…)` or a concatenation of these */
  const stringy = (n: SyntaxNode): boolean => {
    if (n.name === 'StringLiteral' || stringCall(n)) return true;
    if (n.name === 'ParenthesizedExpression') { const inner = children(n).find(k => k.name !== '(' && k.name !== ')'); return !!inner && stringy(inner); }
    if (n.name !== 'ArithmeticExpression') return false;
    const [a, op, b] = children(n).filter(k => !k.type.isError);
    return !!a && !!op && !!b && text(op) === '+' && (stringy(a) || stringy(b));
  };
  /**
   * The condition of a filter (`item.code = 22 or …`) as a JSONPath filter
   * (`@.code == 22 || …`) — this is how Spin reads a JSON list in Camunda 7.
   */
  const jpCond = (n: SyntaxNode): string => {
    const kids = children(n).filter(k => !k.type.isError);
    const operand = (x: SyntaxNode): string => {
      if (x.name === 'VariableName' && text(x) === 'item') return '@';
      if (x.name === 'PathExpression') return `${operand(kids0(x))}.${text(children(x).filter(k => !k.type.isError)[2] ?? x)}`;
      if (x.name === 'StringLiteral') return `'${JSON.parse(text(x)).replace(/'/g, "\\'")}'`;
      if (x.name === 'NumericLiteral' || x.name === 'BooleanLiteral' || x.name === 'null') return text(x);
      throw new Unsupported(`im Filter nur «item.feld» und feste Werte — nicht «${text(x)}»`);
    };
    switch (n.name) {
      case 'ParenthesizedExpression': { const inner = kids.find(k => k.name !== '(' && k.name !== ')'); if (!inner) throw new Unsupported('leere Klammer'); return `(${jpCond(inner)})`; }
      case 'Conjunction': case 'Disjunction': return kids.filter(k => k.name !== 'and' && k.name !== 'or').map(jpCond).join(n.name === 'Conjunction' ? ' && ' : ' || ');
      case 'Comparison': {
        const [a, op, b] = kids;
        if (!a || !op || !b || op.name !== 'CompareOp') throw new Unsupported('im Filter nur einfache Vergleiche');
        const o = text(op);
        return `${operand(a)} ${o === '=' ? '==' : o} ${operand(b)}`;
      }
      case 'FunctionInvocation': {
        const [fn, , params] = kids;
        const args = params ? children(params) : [];
        if (fn && text(fn) === 'not' && args.length === 1) return `!(${jpCond(args[0])})`;
        break;
      }
    }
    throw new Unsupported(`Filter «${text(n)}» hat kein JSONPath-Gegenstück`);
  };
  const kids0 = (x: SyntaxNode): SyntaxNode => children(x).filter(k => !k.type.isError)[0];
  /** an empty list `[]` */
  const emptyList = (x: SyntaxNode | undefined): boolean => !!x && x.name === 'List' && !children(x).some(k => k.name !== '[' && k.name !== ']');

  /** Argument of `concat`: `string(x)` needs no string() there anymore */
  const textArg = (n: SyntaxNode): string => { const inner = stringCall(n); return inner ? val(inner, 'scalar') : val(n, 'scalar'); };

  /**
   * Texts joined with values, one of the texts with a line break: the template of it - the texts
   * as they are, each value in `${…}`. Undefined: no such expression, or a text that reads as an
   * expression itself (`${`).
   */
  const templateOf = (n: SyntaxNode): string | undefined => {
    const parts: SyntaxNode[] = [];
    const flatten = (x: SyntaxNode): boolean => {
      if (x.name !== 'ArithmeticExpression') { parts.push(x); return true; }
      const [a, op, b] = children(x).filter(k => !k.type.isError);
      if (!a || !op || !b || text(op) !== '+' || !stringy(x)) return false;
      return flatten(a) && flatten(b);
    };
    // a text alone is one part
    if (n.name === 'StringLiteral') parts.push(n);
    else if (n.name !== 'ArithmeticExpression' || !flatten(n)) return undefined;
    const literal = (x: SyntaxNode) => (x.name === 'StringLiteral' ? JSON.parse(text(x)) as string : null);
    const texts = parts.map(literal);
    if (!texts.some(t => t != null && /[\n\r\t]/.test(t)) || texts.some(t => t != null && /[$#]\{/.test(t))) return undefined;
    return parts.map((x, i) => texts[i] ?? `\${${textArg(x)}}`).join('');
  };

  /**
   * A point in time: `today()`, `now()` and what a duration of years, months, weeks or days
   * moves it by — in Camunda 7 `dateTime()` (Joda): `dateTime().toLocalDate().minusDays(1)`.
   * Null if the node is something else.
   */
  const timeOf = (n: SyntaxNode): string | null => {
    const kids = children(n).filter(k => !k.type.isError);
    if (n.name === 'ParenthesizedExpression') {
      const inner = kids.find(k => k.name !== '(' && k.name !== ')');
      return inner ? timeOf(inner) : null;
    }
    if (n.name === 'FunctionInvocation') {
      const [fn, , params] = kids;
      const name = fn ? text(fn) : '';
      if (params && children(params).length) return null;
      return name === 'today' ? 'dateTime().toLocalDate()' : name === 'now' ? 'dateTime()' : null;
    }
    if (n.name !== 'ArithmeticExpression') return null;
    const [a, op, b] = kids;
    const o = op ? text(op) : '';
    const base = a && b && (o === '+' || o === '-') ? timeOf(a) : null;
    if (base == null) return null;
    // `duration("P1D")` is a DateTimeLiteral in the tree
    const [fn, , params] = b.name === 'DateTimeLiteral' || b.name === 'FunctionInvocation' ? children(b).filter(k => !k.type.isError) : [];
    const arg = params ? children(params) : [];
    if (!fn || text(fn) !== 'duration' || arg.length !== 1 || arg[0].name !== 'StringLiteral') {
      throw new Unsupported(`zu einem Datum nur «duration("P…")» — nicht «${text(b)}»`);
    }
    const d = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?$/.exec(JSON.parse(text(arg[0])) as string);
    if (!d || !d.slice(1).some(Boolean)) throw new Unsupported(`Dauer «${text(arg[0])}»: in JUEL nur Jahre, Monate, Wochen und Tage`);
    const move = o === '+' ? 'plus' : 'minus';
    return base + ['Years', 'Months', 'Weeks', 'Days'].map((u, i) => (d[i + 1] ? `.${move}${u}(${Number(d[i + 1])})` : '')).join('');
  };

  const tr = (n: SyntaxNode): string => {
    if (n.type.isError) throw new Unsupported('kein gültiges FEEL');
    const kids = children(n).filter(k => !k.type.isError);
    // a point in time is its ISO text, as it is in JSON (`2026-12-06`) — that also compares
    if (n.name === 'FunctionInvocation' || n.name === 'ArithmeticExpression') {
      const time = timeOf(n);
      if (time != null) return `${time}.toString()`;
    }
    switch (n.name) {
      case 'Expression':
        if (kids.length !== 1) throw new Unsupported('unerwarteter Aufbau');
        return val(kids[0], 'value', true);
      case 'VariableName': {
        const name = text(n);
        // a name in backticks is no JUEL identifier: always read from the execution
        // (in a bare `source` the name itself)
        if (bq.real(name) !== name) return wrap ? getVariable(name) : bq.real(name);
        if (/\s/.test(name)) throw new Unsupported(`Name mit Leerzeichen «${name}» geht in JUEL nicht`);
        // what Camunda 8 keeps as a variable, Camunda 7 has on the execution;
        // an optional variable is read so that it may be missing
        return EXECUTION_JUEL[name] ?? (wrap && (opts.allOptional || opts.optional?.has(name)) ? getVariable(name) : name);
      }
      case 'PathExpression': {
        const [base, , prop] = kids;
        if (!base || !prop) throw new Unsupported('unvollständiger Pfad');
        return spin(n) ? `${tr(base)}.prop(${JSON.stringify(text(prop))})` : `${tr(base)}.${text(prop)}`;
      }
      case 'StringLiteral':
      case 'NumericLiteral':
      case 'BooleanLiteral':
      case 'null':
        return text(n);
      case 'ParenthesizedExpression': {
        const inner = kids.find(k => k.name !== '(' && k.name !== ')');
        if (!inner) throw new Unsupported('leere Klammer');
        return `(${val(inner, 'scalar')})`;
      }
      case 'ArithmeticExpression': {
        const [a, op, b] = kids;
        if (!a || !op || !b) throw new Unsupported('unvollständige Rechnung');
        const o = text(op);
        if (o === '**') throw new Unsupported('Potenz «**» gibt es in JUEL nicht');
        // Text + text: JUEL always computes «+» numerically. `concat` turns
        // the argument itself into a String — `string(x)` is dropped.
        if (o === '+' && (stringy(a) || stringy(b))) return `${val(a, 'scalar')}.concat(${textArg(b)})`;
        return `${val(a, 'scalar')} ${o} ${val(b, 'scalar')}`;
      }
      case 'Comparison': {
        const [a, op, ...rest] = kids;
        if (!a || !op) throw new Unsupported('unvollständiger Vergleich');
        if (op.name === 'CompareOp') {
          const o = text(op);
          const b = rest[0];
          if (!b) throw new Unsupported('unvollständiger Vergleich');
          // `x = []` — the empty list is called `empty` in JUEL
          if ((o === '=' || o === '!=') && (emptyList(b) || emptyList(a))) {
            const xn = emptyList(b) ? a : b;
            const x = ending(xn, unsetSafe(xn), 'list');
            return o === '=' ? `empty ${x}` : `!empty ${x}`;
          }
          // `x != null` — precisely then `x` may be missing
          if ((o === '=' || o === '!=') && (b.name === 'null' || a.name === 'null')) {
            const x = b.name === 'null' ? a : b;
            if (spin(x)) return o === '!=' ? present(x) : `!(${present(x)})`;
            return `${unsetSafe(a)} ${o === '=' ? '==' : o} ${unsetSafe(b)}`;
          }
          return `${val(a, 'scalar')} ${o === '=' ? '==' : o} ${val(b, 'scalar')}`;
        }
        if (op.name === 'between') {
          const lo = rest[0], hi = rest.find((k, i) => i > 0 && k.name !== 'and');
          if (!lo || !hi) throw new Unsupported('unvollständiges between');
          const x = val(a, 'scalar');
          return `(${x} >= ${val(lo, 'scalar')} && ${x} <= ${val(hi, 'scalar')})`;
        }
        if (op.name === 'in') {
          const test = rest[0];
          const list = test?.name === 'PositiveUnaryTest' ? children(test)[0] : test;
          if (list?.name !== 'List') throw new Unsupported('«in» nur mit einer Liste von Werten');
          const items = children(list).filter(k => k.name !== '[' && k.name !== ']');
          if (!items.length) throw new Unsupported('leere Liste bei «in»');
          const x = val(a, 'scalar');
          return `(${items.map(it => `${x} == ${val(it, 'scalar')}`).join(' || ')})`;
        }
        throw new Unsupported(`Vergleich «${text(op)}» hat kein JUEL-Gegenstück`);
      }
      case 'Conjunction':
      case 'Disjunction': {
        const parts = kids.filter(k => k.name !== 'and' && k.name !== 'or');
        if (parts.length < 2) throw new Unsupported('unvollständige Verknüpfung');
        // `x = null or x = "" or x = []` is JUEL's `empty x` (that is how the import translates it)
        if (n.name === 'Disjunction') {
          // `a or b or c` is nested — flatten first
          const flat = (x: SyntaxNode): SyntaxNode[] => (x.name === 'Disjunction'
            ? children(x).filter(k => !k.type.isError && k.name !== 'or').flatMap(flat) : [x]);
          const tested = parts.flatMap(flat).map(c => {
            const [a, op, b] = c.name === 'Comparison' ? children(c).filter(k => !k.type.isError) : [];
            return a && op?.name === 'CompareOp' && text(op) === '=' && b ? { x: text(a), v: emptyList(b) ? '[]' : text(b) } : null;
          });
          const x = tested[0]?.x;
          if (x && tested.every(t => t?.x === x) && new Set(tested.map(t => t!.v)).size === 3
            && tested.every(t => ['null', '""', '[]'].includes(t!.v))) {
            const xn = kids0(parts.flatMap(flat)[0]);
            return `empty ${ending(xn, unsetSafe(xn), 'empty')}`;
          }
        }
        return parts.map(x => val(x, 'scalar')).join(n.name === 'Conjunction' ? ' && ' : ' || ');
      }
      case 'IfExpression': {
        const parts = kids.filter(k => !['if', 'then', 'else'].includes(k.name));
        if (parts.length !== 3) throw new Unsupported('if braucht then und else');
        // what the condition checks is not checked again in its branch
        const [cond, then, other] = parts;
        return `(${val(cond, 'scalar')} ? ${withProven(setBy(cond, false), () => val(then, 'value'))} : ${withProven(setBy(cond, true), () => val(other, 'value'))})`;
      }
      case 'FunctionInvocation': {
        const [fn, , params] = kids;
        const name = fn ? text(fn) : '';
        const args = params ? children(params) : [];
        if (name === 'not' && args.length === 1) return `!(${val(args[0], 'scalar')})`;
        // `string(x)` alone: JUEL has no toString — «empty + x» turns it into text
        if (name === 'string' && args.length === 1) return `"".concat(${val(args[0], 'scalar')})`;
        // `count(x)` — a list (Java or Spin) has `size()`
        if (name === 'count' && args.length === 1) return `${val(args[0], 'list')}.size()`;
        // `context put(x, "k", v)` — Spin sets the field with `prop("k", v)` and returns the node
        if (name === 'context put' && args.length === 3) {
          if (args[1].name !== 'StringLiteral') throw new Unsupported('«context put» nur mit festem Feldnamen');
          return `${tr(args[0])}.prop(${tr(args[1])}, ${val(args[2], 'value')})`;
        }
        // `split(x, "/")` — Java's split takes a regular expression too; with the limit -1 it keeps
        // the empty parts at the end, as FEEL does (`"a/b/"` → `["a", "b", ""]`)
        if (name === 'split' && args.length === 2) return `${val(args[0], 'scalar')}.split(${tr(args[1])}, -1)`;
        throw new Unsupported(`Funktion «${name}()» hat kein JUEL-Gegenstück`);
      }
      case 'FilterExpression': {
        const [base, , index] = kids;
        if (!base || !index) throw new Unsupported('unvollständiger Index');
        // a filter over `item`: in Camunda 7 Spin reads the JSON list via JSONPath
        if (index.name !== 'NumericLiteral') return `S(${tr(base)}).jsonPath("$[?(${jpCond(index)})]").elementList()`;
        const i = Number(text(index));
        if (!Number.isInteger(i) || i === 0) throw new Unsupported('Index muss eine ganze Zahl sein, nicht 0 (FEEL zählt ab 1, von hinten ab -1)');
        if (i > 0) return `${val(base, 'list')}[${i - 1}]`;
        // from the end: `split(x, "/")[-1]` is what follows the last `/` - a Java array has no size()
        const call = base.name === 'FunctionInvocation' ? children(base) : [];
        if (call[0] && text(call[0]) === 'split') {
          const parts = call[2] ? children(call[2]) : [];
          const sep = parts[1]?.name === 'StringLiteral' ? JSON.parse(text(parts[1])) as string : null;
          if (i !== -1 || parts.length !== 2 || !sep || /[\\^$.|?*+()[\]{}]/.test(sep)) {
            throw new Unsupported('von hinten nur «split(x, \"/\")[-1]» mit einem festen Trennzeichen');
          }
          const x = val(parts[0], 'scalar');
          return `${x}.substring(${x}.lastIndexOf(${text(parts[1])}) + ${sep.length})`;
        }
        const list = val(base, 'list');
        return `${list}[${list}.size() - ${-i}]`;
      }
      // from fixed values: JSON via Spin — `JSON('[6026, 102]')`, as by hand in the project
      case 'List':
      case 'Context': {
        const json = constantJson(n);
        if (json != null) return `JSON('${json.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}')`;
        if (n.name === 'List') throw new Unsupported('Listen «[…]» gibt es in JUEL nur aus festen Werten (JSON)');
        // a context with values that are read: Spin sets field by field —
        // `JSON('{}').prop("street", …).prop("city", …)` (`prop` returns the node)
        built = true;
        // in FEEL an entry sees the keys before it (`{a: …, x: a.b}`): a checked path whose start
        // is such a key is not the one the condition checked - it counts as unchecked in here
        const keys = new Set(kids.filter(k => k.name === 'ContextEntry').map(e => {
          const key = children(e).filter(k => !k.type.isError)[0];
          const name = key ? children(key)[0] : undefined;
          return name?.name === 'StringLiteral' ? JSON.parse(text(name)) as string : key ? bq.real(text(key).trim()) : '';
        }));
        // by the variable a checked path starts from - not by its text
        const hidden = [...proven].filter(([, root]) => keys.has(root));
        hidden.forEach(([p]) => proven.delete(p));
        try {
          return kids.filter(k => k.name === 'ContextEntry').reduce((node, e) => {
            const [key, value] = children(e).filter(k => !k.type.isError);
            if (!key || !value) throw new Unsupported('unvollständiger Eintrag');
            const name = children(key)[0];
            const k = name?.name === 'StringLiteral' ? JSON.parse(text(name)) as string : text(key).trim();
            return `${node}.prop(${JSON.stringify(k)}, ${val(value, 'value')})`;
          }, "JSON('{}')");
        } finally {
          hidden.forEach(([p, root]) => proven.set(p, root));
        }
      }
      case 'DateTimeLiteral':
        throw new Unsupported('Datums- und Zeitwerte gibt es in JUEL nicht');
      default:
        throw new Unsupported(`«${n.name}» hat kein JUEL-Gegenstück`);
    }
  };

  try {
    const juel = tr(top);
    const value = topValue;
    const first = children(top)[0];
    // the bare path — without `execution.getVariable`, that does not belong in a `source`
    wrap = false;
    const plain = first && (first.name === 'VariableName' || first.name === 'PathExpression') ? tr(top) : undefined;
    wrap = true;
    const template = first ? templateOf(first) : undefined;
    return { ok: true, juel, ...(plain ? { plain } : {}), ...(value ? { value } : {}), ...(template ? { template } : {}), ...(built ? { built } : {}) };
  } catch (e) {
    return { ok: false, reason: bq.back(ownBack(e instanceof Error ? e.message : String(e))) };
  }
}

// ── FEEL → Groovy (JSON in Camunda 7) ───────────────────────────────────────
//
// A list or a context (`[{ accountKey: x, validUntil: "2299-12-31" }]`)
// has no counterpart in JUEL. Camunda 7 builds JSON with a Groovy script and
// Spin — following the house convention (`org.camunda.spin.Spin.JSON(…)`):
//
//   // FEEL: [{accountKey: x, validUntil: "2299-12-31"}]
//   def v = { … }   // read variable or path — if missing, null
//   org.camunda.spin.Spin.JSON(groovy.json.JsonOutput.toJson([['accountKey': v('x'), 'validUntil': '2299-12-31']]))
//
// The first line carries the FEEL: the import reads it back from there (see
// `fachlich` in bpmn.ts), so a sync with the diagram does not replace it
// with the script. What makes up JSON is translated: lists, contexts,
// literals, variables and paths (`client.address.zip`) — calculations, functions,
// `if` inside are not (that is reported).

/** Marks a script that originated from FEEL — the FEEL follows it */
export const FEEL_SCRIPT_MARK = '// FEEL: ';

/** Reads a variable or a path in the script — if missing, null; JSON (Spin) becomes Map/List */
const GROOVY_READ = [
  'def v = { String name, String... path ->',
  '  def x = execution.getVariable(name)',
  '  for (p in path) {',
  '    if (x == null) return null',
  '    x = x instanceof org.camunda.spin.json.SpinJsonNode ? (x.hasProp(p) ? x.prop(p) : null) : x instanceof Map ? x[p] : x."$p"',
  '  }',
  '  x instanceof org.camunda.spin.json.SpinJsonNode ? new groovy.json.JsonSlurper().parseText(x.toString()) : x',
  '}',
].join('\n');

export type GroovyResult = { ok: true; script: string } | { ok: false; reason: string };

/** Is the FEEL body syntactically complete? (Otherwise the parser yields error nodes instead of throwing.) */
export function feelSyntaxOk(body: string): boolean {
  try {
    const c = parseExpression(body.trim(), {}, 'expression').cursor();
    do { if (c.type.isError) return false; } while (c.next());
    return !!body.trim();
  } catch {
    return false;
  }
}

/** Is the expression a list or a context (JSON)? */
export function isJsonLiteral(body: string): boolean {
  try {
    const first = children(parseExpression(body.trim(), {}, 'expression').topNode)[0];
    return first?.name === 'List' || first?.name === 'Context';
  } catch {
    return false;
  }
}

/**
 * A FEEL value (list, context, value, variable, path) as a Groovy expression — without the
 * script around it. `reads`: it needs the read helper `v(…)` (`GROOVY_READ`).
 */
export function feelToGroovyValue(body: string): { ok: true; expr: string; reads: boolean } | { ok: false; reason: string } {
  const r = groovyLiteral(`[${body.trim()}]`, {}, false);
  if (!r.ok) return r;
  return { ok: true, expr: r.literal.slice(1, -1), reads: r.reads };
}

/** The read helper of the generated scripts — `v('order', 'items')` */
export const GROOVY_READ_HELPER = (): string => GROOVY_READ;

/**
 * A JUEL collection of a Camunda 7 multi-instance that can be iterated: a path into a
 * JSON variable ends in a Spin node — `.elements()` makes it a Java list.
 */
export const iterableJuel = (juel: string): { text: string; path: boolean } =>
  /\.prop\("[^"]*"\)\}$/.test(juel) ? { text: `${juel.slice(0, -1)}.elements()}`, path: true } : { text: juel, path: false };

/** What the script reads directly by its name: a required variable with a simple value (see feelToGroovy) */
export interface GroovyOptions {
  vars?: readonly VarNode[];
  optional?: ReadonlySet<string>;
  allOptional?: boolean;
}

/** Names a Groovy script of Camunda 7 has bound itself or that Groovy reserves - read with `v` */
const GROOVY_TAKEN = new Set(['execution', 'task', 'connector', 'v', 'JSON', 'JsonOutput', 'S', 'XML',
  'as', 'def', 'in', 'is', 'it', 'new', 'null', 'true', 'false', 'class', 'return', 'if', 'else', 'for', 'while', 'this', 'super']);

/**
 * A FEEL list or context as a Groovy script that yields JSON (Spin) - in the form of the house:
 *
 *   // FEEL: [{ name: "fileName", value: docId }]
 *   import groovy.json.JsonOutput
 *   import static org.camunda.spin.Spin.JSON
 *
 *   JSON(JsonOutput.toJson([[name: 'fileName', value: docId]]))
 *
 * A required variable with a simple value is read by its name; one that may be missing, a JSON
 * one and a path go through the read helper `v(…)`, which gives null instead of throwing.
 */
export function feelToGroovy(body: string, opts: GroovyOptions = {}): GroovyResult {
  const r = groovyLiteral(body, opts);
  if (!r.ok) return r;
  const script = [
    `${FEEL_SCRIPT_MARK}${body.trim().replace(/\s*\n\s*/g, ' ')}`,
    'import groovy.json.JsonOutput',
    'import static org.camunda.spin.Spin.JSON',
    '',
    ...(r.reads ? [GROOVY_READ, ''] : []),
    `JSON(JsonOutput.toJson(${r.literal}))`,
  ].join('\n');
  return { ok: true, script };
}

/** A FEEL list or context as a Groovy literal - `reads`: it uses the read helper `v(…)`. */
function groovyLiteral(body: string, opts: GroovyOptions = {}, plainKeys = true): { ok: true; literal: string; reads: boolean } | { ok: false; reason: string } {
  const bq = hideBackticks(body.trim());
  const src = bq.src;
  let top: SyntaxNode;
  try {
    top = parseExpression(src, {}, 'expression').topNode;
  } catch {
    return { ok: false, reason: 'kein gültiges FEEL' };
  }
  const text = (n: SyntaxNode) => src.slice(n.from, n.to);
  const kids = (n: SyntaxNode) => children(n).filter(k => !k.type.isError);
  const str = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  let reads = false;
  const path = (n: SyntaxNode): string[] => {
    if (n.name === 'VariableName') return [bq.real(text(n))];
    if (n.name === 'PathExpression') {
      const [base, , prop] = kids(n);
      if (base && prop) return [...path(base), text(prop)];
    }
    throw new Unsupported(`«${text(n)}» geht im JSON nicht — nur Werte, Variablen und Pfade`);
  };
  const tr = (n: SyntaxNode): string => {
    if (n.type.isError) throw new Unsupported('kein gültiges FEEL');
    switch (n.name) {
      case 'Expression': {
        const k = kids(n);
        if (k.length !== 1) throw new Unsupported('unerwarteter Aufbau');
        return tr(k[0]);
      }
      case 'List':
        return `[${kids(n).filter(k => k.name !== '[' && k.name !== ']').map(tr).join(', ')}]`;
      case 'Context': {
        const entries = kids(n).filter(k => k.name === 'ContextEntry');
        if (!entries.length) return '[:]';
        return `[${entries.map(e => {
          const [key, value] = kids(e);
          if (!key || !value) throw new Unsupported('unvollständiger Eintrag');
          const name = kids(key)[0];
          const k = name?.name === 'StringLiteral' ? JSON.parse(text(name)) as string : text(key).trim();
          return `${plainKeys && /^[A-Za-z_]\w*$/.test(k) && !GROOVY_TAKEN.has(k) ? k : str(k)}: ${tr(value)}`;
        }).join(', ')}]`;
      }
      case 'StringLiteral': return str(JSON.parse(text(n)) as string);
      case 'NumericLiteral': case 'BooleanLiteral': case 'null': return text(n);
      case 'ParenthesizedExpression': {
        const inner = kids(n).find(k => k.name !== '(' && k.name !== ')');
        if (!inner) throw new Unsupported('leere Klammer');
        return tr(inner);
      }
      case 'VariableName': case 'PathExpression': {
        const [name, ...rest] = path(n);
        // a required variable with a simple value: by its name, as written by hand
        const node = !rest.length && /^[A-Za-z_]\w*$/.test(name) && !GROOVY_TAKEN.has(name)
          ? opts.vars?.find(x => x.name === name) : undefined;
        if (node && ['string', 'number', 'boolean'].includes(node.type) && !node.optional
          && !opts.allOptional && !opts.optional?.has(name)) return name;
        reads = true;
        return `v(${[name, ...rest].map(str).join(', ')})`;
      }
      default:
        throw new Unsupported(`«${text(n)}» geht im JSON nicht — nur Werte, Variablen und Pfade`);
    }
  };
  try {
    const first = kids(top)[0];
    if (!first || (first.name !== 'List' && first.name !== 'Context')) return { ok: false, reason: 'nur eine Liste oder ein Kontext wird zu JSON' };
    const literal = tr(top);
    return { ok: true, literal, reads };
  } catch (e) {
    return { ok: false, reason: bq.back(e instanceof Unsupported ? e.message : e instanceof Error ? e.message : String(e)) };
  }
}

/**
 * An expression of the specification in the form the engine needs.
 * FEEL (`= …`) becomes `=…` for Camunda 8, `${…}` for Camunda 7; everything
 * else (JUEL from an old import) stays as it is.
 */
export function engineExpression(expression: string, engine: EngineId | undefined, opts: JuelOptions = {}): { text: string; issue?: string } {
  const body = feelBody(expression);
  if (body == null) return { text: expression };
  if (engine === 'c8') return { text: `=${body}` };
  const r = feelToJuel(body, opts);
  if (r.ok) return { text: juelText(r) };
  return { text: expression, issue: r.reason };
}
