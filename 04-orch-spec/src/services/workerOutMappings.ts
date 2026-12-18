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
// field gets no mapping from the code (the suggestion stays), nothing is guessed. `count(…)` is right
// for a list only - the import keeps it where the path is a list that is always there (see
// catalogCollections.ts), not for an Option or a text (`.length`).
import { closing, pathsOf, splitTop } from './workerScan.ts';

export interface WorkerOutMappings {
  /**
   * the objects the worker imports whole (`import acme.domain.client.v1.GetClient.*`) - one is the
   * object of the service, the owner of its In and Out; the scan takes the one that is a service
   * object of the domain (`scala.jdk.CollectionConverters` is none). The one the worker is named
   * after (`GetClientWorker`) alone, where it imports it.
   */
  owners: { pkg: string; owner: string }[];
  /** true: the owner is the object the worker is named after - it wins over a worker that only imports it */
  byName: boolean;
  /** per field of the Out its FEEL - only the fields that could be read */
  mappings: Record<string, string>;
}

/** The Out mappings of a ServiceWorker file, null: no ServiceWorker with an `outputMapper` that builds an `Out(…)`. */
export function workerOutMappings(source: string): WorkerOutMappings | null {
  const text = source.replace(/\r\n?/g, '\n');
  if (!/\bextends\s+\w*ServiceWorkerDsl\s*\[/.test(text)) return null;
  const at = text.search(/\bdef\s+outputMapper\b/);
  if (at < 0) return null;
  // the candidates for the service object: `import acme.domain.client.v1.GetClient.*`
  const imported = [...text.matchAll(/^import\s+([\w.]+)\.([A-Z]\w*)\.\*\s*$/gm)].map(m => ({ pkg: m[1], owner: m[2] }));
  // the export names the worker after its object (`GetClientWorker` of `GetClient`): that one only -
  // another service object it imports whole does not get its mappings
  const named = /\bclass\s+(\w+)Worker\b/.exec(text)?.[1];
  const own = imported.filter(o => o.owner === named);
  const owners = own.length ? own : imported;
  if (!owners.length) return null;
  // the method up to `end outputMapper` or the next member: the first line not deeper than its `def`
  // that is no closing bracket of the signature (`): Either[…] =`)
  const lineStart = text.lastIndexOf('\n', at) + 1;
  const indent = /^\s*/.exec(text.slice(lineStart, at))![0].length;
  const lines = text.slice(lineStart).split('\n');
  const last = lines.findIndex((l, i) => i > 0 && l.trim() && l.length - l.trimStart().length <= indent && !/^\s*[)\]]/.test(l));
  const body = (last > 0 ? lines.slice(0, last) : lines).join('\n');
  // its parameters as the method names them: `out: ServiceResponse[ServiceOut]`, `in: In`
  const roots = new Map<string, Root>();
  const outName = /\b(\w+)\s*:\s*ServiceResponse\b/.exec(body)?.[1];
  const inName = /\b(\w+)\s*:\s*In\b/.exec(body)?.[1];
  if (outName) roots.set(outName, 'out');
  if (inName) roots.set(inName, 'in');
  if (outName) for (const m of body.matchAll(new RegExp(`\\bval\\s+(\\w+)\\s*=\\s*${outName}\\.outputBody\\s*$`, 'gm'))) roots.set(m[1], 'body');
  // one `Out(…)` only: with several (`if`/`match` branches) the first is no mapping that always holds
  const ctors = [...body.matchAll(/\bOut\(/g)];
  if (ctors.length !== 1) return null;
  const ctor = ctors[0];
  const open = ctor.index + ctor[0].length - 1;
  const close = closing(body, open);
  if (close < 0) return null;
  const mappings: Record<string, string> = {};
  for (const arg of splitTop(body.slice(open + 1, close))) {
    const named = /^\s*(`[^`]+`|[A-Za-z_]\w*)\s*=(?!=)\s*([\s\S]+)$/.exec(arg);
    if (!named) continue;
    const feel = scalaToFeel(named[2], roots);
    if (feel != null) mappings[named[1].replace(/`/g, '')] = `= ${feel}`;
  }
  return Object.keys(mappings).length ? { owners, byName: own.length > 0, mappings } : null;
}

/** what a name of the `outputMapper` stands for: the response, its body (`val body = out.outputBody`), the In */
export type Root = 'out' | 'body' | 'in';
/** the names the export gives them */
const EXPORT_ROOTS: ReadonlyMap<string, Root> = new Map([['out', 'out'], ['in', 'in']]);

/**
 * A Scala expression of an `outputMapper` as FEEL (without the `= `) - null: not of a form it reads.
 * `roots`: the names of the method - `body` only as the method binds it (`val body = out.outputBody`).
 */
export function scalaToFeel(scala: string, roots: ReadonlyMap<string, Root> = EXPORT_ROOTS): string | null {
  const t = unwrap(scala);
  if (!t) return null;
  for (const [op, feel] of [['||', 'or'], ['&&', 'and']] as const) {
    const parts = splitOp(t, op);
    if (parts.length > 1) {
      const all = parts.map(p => operand(p, roots));
      return all.every((p): p is string => p != null) ? all.join(` ${feel} `) : null;
    }
  }
  const cmp = comparison(t);
  if (cmp) {
    // `a == b == c` is `(a == b) == c` in Scala - a chain is not read
    if (comparison(cmp.right)) return null;
    const left = operand(cmp.left, roots);
    const right = operand(cmp.right, roots);
    return left != null && right != null ? `${left} ${cmp.op} ${right}` : null;
  }
  if (t.startsWith('!') && !t.startsWith('!=')) {
    const inner = scalaToFeel(t.slice(1), roots);
    return inner != null ? `not(${inner})` : null;
  }
  return term(t, roots);
}

/** `(a)` → `a` */
function unwrap(scala: string): string {
  let t = scala.trim();
  while (t.startsWith('(') && closing(t, 0) === t.length - 1) t = t.slice(1, -1).trim();
  return t;
}

/**
 * A part of `&&`, `||` or a comparison - in parentheses where it is one itself: FEEL binds `and`
 * tighter than `or`, so `(a || b) && c` must stay `(a or b) and c`.
 */
function operand(scala: string, roots: ReadonlyMap<string, Root>): string | null {
  const feel = scalaToFeel(scala, roots);
  if (feel == null) return null;
  const t = unwrap(scala);
  return splitOp(t, '||').length > 1 || splitOp(t, '&&').length > 1 || comparison(t) ? `(${feel})` : feel;
}

function term(t: string, roots: ReadonlyMap<string, Root>): string | null {
  if (/^"(?:[^"\\]|\\.)*"$/.test(t) || /^(?:true|false)$/.test(t)) return t;
  if (/^-?\d+(?:\.\d+)?[LDdF]?$/.test(t)) return t.replace(/[LDdF]$/, '');
  if (t === 'None') return 'null';
  const some = /^Some\(([\s\S]*)\)$/.exec(t);
  if (some && closing(t, 4) === t.length - 1) return scalaToFeel(some[1], roots);
  for (const [suffix, feel] of [['.nonEmpty', (p: string) => `count(${p}) > 0`], ['.isEmpty', (p: string) => `count(${p}) = 0`],
    ['.size', (p: string) => `count(${p})`], ['.length', (p: string) => `count(${p})`]] as const) {
    if (t.endsWith(suffix)) {
      const p = path(t.slice(0, -suffix.length), roots);
      return p ? feel(p) : null;
    }
  }
  return path(t, roots);
}

/** `body.results` / `out.outputBody.results` / `in.clientKey` → `body.results` / `clientKey` */
function path(t: string, roots: ReadonlyMap<string, Root>): string | null {
  const p = pathsOf(t.trim(), new Set());
  if (!p || p.ext || p.from.length !== 1) return null;
  const [head, ...rest] = p.from[0].split('.');
  const root = roots.get(head);
  if (root === 'in') return rest.length ? rest.join('.') : null;
  if (root === 'body') return ['body', ...rest].join('.');
  if (root === 'out' && rest[0] === 'outputBody') return ['body', ...rest.slice(1)].join('.');
  return null;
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
