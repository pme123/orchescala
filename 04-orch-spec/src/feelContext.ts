// A FEEL context (`{ name: value, … }`) as its entries - for the field-by-field editor of a
// mapping row whose target is an object. The row keeps one expression; the editor reads its
// entries and writes them back. Without UI, so that it can be tested.
//
//   = { validAfter: today() - duration("P1D"), street: address.street }
//   ⇄ [validAfter ← today() - duration("P1D"), street ← address.street]
//
// Only the top level is split: a value is FEEL as it is - a nested context is read the same way
// by the editor of that field.

export interface ContextEntry {
  /** the key as the class names it - without the quotes FEEL needs for `"a b"` */
  key: string;
  /** FEEL without `=` */
  value: string;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CLOSER: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** The parts of `text` between top-level `sep` - brackets and strings kept together; null if they do not close. */
function splitTop(text: string, sep: string): string[] | null {
  const parts: string[] = [];
  const stack: string[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      if (i >= text.length) return null;
    } else if (ch in CLOSER) stack.push(CLOSER[ch]);
    else if (ch === ')' || ch === ']' || ch === '}') { if (stack.pop() !== ch) return null; }
    else if (ch === sep && !stack.length) { parts.push(text.slice(from, i)); from = i + 1; }
  }
  if (stack.length) return null;
  parts.push(text.slice(from));
  return parts;
}

/** The body of a mapping expression: `= x` → `x` - null if it is no FEEL (`${…}`, fixed text). */
const feelBody = (expression: string): string | null => {
  const t = expression.trim();
  if (!t) return '';
  return t.startsWith('=') ? t.slice(1).trim() : null;
};

/**
 * The entries of a context - of a mapping expression (`= {…}`) or of a value (`{…}`).
 * Empty expression: no entries. Null: it is not a context literal (a path, a call, broken brackets).
 */
export function contextEntries(text: string, isValue = false): ContextEntry[] | null {
  const body = isValue ? text.trim() : feelBody(text);
  if (body == null) return null;
  if (!body) return [];
  if (!body.startsWith('{') || !body.endsWith('}')) return null;
  const inner = body.slice(1, -1);
  // the outer pair must be one pair - not `{a: 1}.a + {b: 2}`
  if (splitTop(inner, '\u0000') == null) return null;
  if (!inner.trim()) return [];
  const parts = splitTop(inner, ',');
  if (!parts) return null;
  const out: ContextEntry[] = [];
  for (const part of parts) {
    if (!part.trim()) continue;   // a comma at the end
    const kv = splitTop(part, ':');
    if (!kv || kv.length < 2) return null;
    const rawKey = kv[0].trim();
    let key = rawKey;
    if (rawKey.startsWith('"')) {
      try { key = JSON.parse(rawKey) as string; } catch { return null; }
    } else if (!NAME.test(rawKey) && !/^[A-Za-z_][\w ]*$/.test(rawKey)) return null;
    out.push({ key, value: kv.slice(1).join(':').trim() });
  }
  return out;
}

/** a key of a FEEL context - quoted where it is no name */
const keyOf = (n: string) => (NAME.test(n) ? n : JSON.stringify(n));

/** The context of the entries as a value (`{…}`) - entries without a value are left out; none left: empty text. */
export function contextValue(entries: ContextEntry[], indent = ''): string {
  const set = entries.filter(e => e.key.trim() && e.value.trim());
  if (!set.length) return '';
  const inner = `${indent}  `;
  // a value over several lines (a nested context) keeps its own indentation
  return `{\n${set.map(e => `${inner}${keyOf(e.key)}: ${e.value.trim()}`).join(',\n')}\n${indent}}`;
}

/** The mapping expression of the entries: `= {…}` - empty if no entry has a value. */
export function contextExpression(entries: ContextEntry[]): string {
  const v = contextValue(entries);
  return v ? `= ${v}` : '';
}

/** The entries with the value of `key` set - in its place, or at the end; an empty value takes it out. */
export function withEntry(entries: ContextEntry[], key: string, value: string): ContextEntry[] {
  const v = value.trim();
  if (!v) return entries.filter(e => e.key !== key);
  return entries.some(e => e.key === key) ? entries.map(e => (e.key === key ? { key, value: v } : e)) : [...entries, { key, value: v }];
}

/** Entries in the order of the fields of the class, what it does not know after them. */
export function inFieldOrder(entries: ContextEntry[], fields: string[]): ContextEntry[] {
  const known = fields.flatMap(f => entries.filter(e => e.key === f));
  return [...known, ...entries.filter(e => !fields.includes(e.key))];
}
