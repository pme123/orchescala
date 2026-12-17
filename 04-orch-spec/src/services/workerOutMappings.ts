// The Out mappings of a ServiceWorker read back - the way from the code into a collection that is
// imported from a project (`catalogCollections.ts`). The export writes them (feelScala.ts):
//
//   override def outputMapper(out: ServiceResponse[ServiceOut], in: In): Either[ServiceMappingError, Out] =
//     val body = out.outputBody
//     Right(
//       Out(
//         results = body.results,                    → = body.results
//         hasAddresses = body.results.nonEmpty,       → = count(body.results) > 0
//         hasOneAddress = body.results.size == 1      → = count(body.results) = 1
//       )
//     )
//
// What it reads: paths of `body` and of the In (`in.x` → `x`), literals, `.nonEmpty` / `.isEmpty`,
// `.size` / `.length`, comparisons, `&&` / `||` / `!`. Anything else is code written by hand: that
// field gets no mapping from the code (the suggestion stays), nothing is guessed.
import { closing, pathsOf, splitTop } from './workerScan.ts';

export interface WorkerOutMappings {
  /** the object of the service (`GetSearchAddress`) - the owner of its In and Out */
  owner: string;
  /** its package (`esprit.services.domain.geo.admin.addresses.v1`) */
  pkg: string;
  /** per field of the Out its FEEL - only the fields that could be read */
  mappings: Record<string, string>;
}

/** The Out mappings of a ServiceWorker file, null: no ServiceWorker with an `outputMapper` that builds an `Out(…)`. */
export function workerOutMappings(text: string): WorkerOutMappings | null {
  if (!/\bextends\s+\w*ServiceWorkerDsl\s*\[/.test(text)) return null;
  const at = text.search(/\bdef\s+outputMapper\b/);
  if (at < 0) return null;
  // the service object: `import acme.domain.client.v1.GetClient.*`
  const imp = [...text.matchAll(/^import\s+([\w.]+)\.([A-Z]\w*)\.\*\s*$/gm)].map(m => ({ pkg: m[1], owner: m[2] }));
  if (imp.length !== 1) return null;
  const rest = text.slice(at);
  const end = rest.search(/\n\s*end outputMapper\b|\n\s{0,2}(?:override\s+)?(?:def|lazy val|val)\s/);
  const body = end > 0 ? rest.slice(0, end) : rest;
  const aliases = new Map<string, string>();
  for (const m of body.matchAll(/\bval\s+(\w+)\s*=\s*out\.outputBody\s*$/gm)) aliases.set(m[1], 'body');
  const ctor = /\bOut\(/.exec(body);
  if (!ctor) return null;
  const open = ctor.index + ctor[0].length - 1;
  const close = closing(body, open);
  if (close < 0) return null;
  const mappings: Record<string, string> = {};
  for (const arg of splitTop(body.slice(open + 1, close))) {
    const named = /^\s*(`[^`]+`|[A-Za-z_]\w*)\s*=(?!=)\s*([\s\S]+)$/.exec(arg);
    if (!named) continue;
    const feel = scalaToFeel(named[2], aliases);
    if (feel != null) mappings[named[1].replace(/`/g, '')] = `= ${feel}`;
  }
  return Object.keys(mappings).length ? { ...imp[0], mappings } : null;
}

/** A Scala expression of an `outputMapper` as FEEL (without the `= `) - null: not of a form it reads. */
export function scalaToFeel(scala: string, aliases: ReadonlyMap<string, string> = new Map()): string | null {
  let t = scala.trim();
  while (t.startsWith('(') && closing(t, 0) === t.length - 1) t = t.slice(1, -1).trim();
  if (!t) return null;
  for (const [op, feel] of [['||', 'or'], ['&&', 'and']] as const) {
    const parts = splitOp(t, op);
    if (parts.length > 1) {
      const all = parts.map(p => scalaToFeel(p, aliases));
      return all.every((p): p is string => p != null) ? all.join(` ${feel} `) : null;
    }
  }
  const cmp = comparison(t);
  if (cmp) {
    const left = scalaToFeel(cmp.left, aliases);
    const right = scalaToFeel(cmp.right, aliases);
    return left != null && right != null ? `${left} ${cmp.op} ${right}` : null;
  }
  if (t.startsWith('!') && !t.startsWith('!=')) {
    const inner = scalaToFeel(t.slice(1), aliases);
    return inner != null ? `not(${inner})` : null;
  }
  return term(t, aliases);
}

function term(t: string, aliases: ReadonlyMap<string, string>): string | null {
  if (/^"(?:[^"\\]|\\.)*"$/.test(t) || /^(?:true|false)$/.test(t)) return t;
  if (/^-?\d+(?:\.\d+)?[LDdF]?$/.test(t)) return t.replace(/[LDdF]$/, '');
  if (t === 'None') return 'null';
  const some = /^Some\(([\s\S]*)\)$/.exec(t);
  if (some && closing(t, 4) === t.length - 1) return scalaToFeel(some[1], aliases);
  for (const [suffix, feel] of [['.nonEmpty', (p: string) => `count(${p}) > 0`], ['.isEmpty', (p: string) => `count(${p}) = 0`],
    ['.size', (p: string) => `count(${p})`], ['.length', (p: string) => `count(${p})`]] as const) {
    if (t.endsWith(suffix)) {
      const p = path(t.slice(0, -suffix.length), aliases);
      return p ? feel(p) : null;
    }
  }
  return path(t, aliases);
}

/** `body.results` / `out.outputBody.results` / `in.clientKey` → `body.results` / `clientKey` */
function path(t: string, aliases: ReadonlyMap<string, string>): string | null {
  const s = t.trim().replace(/^out\.outputBody\b/, 'body');
  const p = pathsOf(s, new Set());
  if (!p || p.ext || p.from.length !== 1) return null;
  const [head, ...rest] = p.from[0].split('.');
  const root = aliases.get(head) ?? head;
  if (root === 'in') return rest.length ? rest.join('.') : null;
  if (root !== 'body') return null;
  return [root, ...rest].join('.');
}

/** `a && b && c` at the top level - not inside parentheses or strings */
function splitOp(t: string, op: string): string[] {
  const parts: string[] = [];
  let depth = 0, from = 0, str = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (str) { if (ch === '\\') i++; else if (ch === '"') str = false; continue; }
    if (ch === '"') str = true;
    else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (depth === 0 && t.startsWith(op, i)) { parts.push(t.slice(from, i)); from = i + op.length; i += op.length - 1; }
  }
  parts.push(t.slice(from));
  return parts;
}

/** the one comparison at the top level: `==` → `=`, `!=`, `<=`, `>=`, `<`, `>` */
function comparison(t: string): { left: string; op: string; right: string } | null {
  let depth = 0, str = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (str) { if (ch === '\\') i++; else if (ch === '"') str = false; continue; }
    if (ch === '"') { str = true; continue; }
    if ('([{'.includes(ch)) { depth++; continue; }
    if (')]}'.includes(ch)) { depth--; continue; }
    if (depth) continue;
    const two = t.slice(i, i + 2);
    if (two === '=>') return null; // a lambda - not a comparison
    if (['==', '!=', '<=', '>='].includes(two)) return { left: t.slice(0, i), op: two === '==' ? '=' : two, right: t.slice(i + 2) };
    if ((ch === '<' || ch === '>') && t[i + 1] !== ch) return { left: t.slice(0, i), op: ch, right: t.slice(i + 1) };
  }
  return null;
}
