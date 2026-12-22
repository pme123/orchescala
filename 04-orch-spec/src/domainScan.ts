// Read the Orchescala domain.
//
// Collects from Scala sources all types that can be used as a field type
// in a specification:
//
//  · the objects in the `schema/` folder (`case class`, `enum` at the top level)
//  · the `In` / `Out` of the services and processes
//
// The parser has to know three peculiarities of the Orchescala domain:
//
//  1. **Split package clauses.** `package globex.crm.domain` followed by
//     `package account.v1` together make up the package.
//  2. **`In` as an ADT.** `enum In: case Iban(...) case Generic(...)` — an enum
//     with parameters, not just a list of values.
//  3. **`Out` is often not in the file.** It comes from the service trait.
//     That is why every service/process object gets `In` and `Out`, even if
//     the file does not spell them out.
//
// Deliberately a line parser, not a Scala compiler: the domain is formatted the same
// throughout the company, and what the parser does not recognize reliably it rather
// leaves out than guesses.

import { workerOutMappings, type WorkerOutMappings } from './services/workerOutMappings.ts';
import type { DecisionResult, DomainDefault, DomainField, DomainMapper, DomainType } from './types';
import { CHAR_LITERAL, cleanText, descriptionExpression, exampleArgs, parseParams, skipBackticks, splitParams } from './scalaTypes.ts';

const PACKAGE = /^package\s+([\w.]+)\s*$/;
const IMPORT = /^import\s/;
const OBJECT = /^(\s*)(?:case\s+)?object\s+(\w+\b|`[^`]+`)/;
/** `object X extends CompanyBpmnUserTaskDsl` — what kind of interaction the object is */
const DSL = /extends\s+\w*Bpmn(Process|UserTask|CustomTask|SignalEvent|MessageEvent|Decision|ServiceTask|Service)\w*Dsl/;
/** `type AddressType = Int :| …` at the top level — an alias with a target */
const TYPE_TOP = /^type\s+(\w+)\s*=\s*(.+)$/;
/**
 * `val descr = "…"` or `val descr: String = "…"` of an object — also `override def descr =`,
 * `"""…""".stripMargin`, `s"…"` and with the value only on the next line
 */
const DESCR = /^\s+(?:override\s+)?(?:val|lazy val|def)\s+descr(?:\s*:\s*String)?\s*=\s*(.*)$/;
const CASE_CLASS = /^(\s*)(?:final\s+)?case\s+class\s+(\w+)\s*(?:\[[^\]]*\])?\s*\(/;
const ENUM = /^(\s*)enum\s+(\w+)\b/;
// cases are sometimes called `QI-Deklaration` — with backticks, as required in Scala
const ENUM_CASE = /^\s*case\s+([A-Za-z]\w*|`[^`]+`)\s*(?:\(|$|,)/;
const ENUM_CASES = /^\s*case\s+((?:[A-Za-z]\w*|`[^`]+`)(?:\s*,\s*(?:[A-Za-z]\w*|`[^`]+`))*)\s*$/;
const FIELD = /^\s*(?:@\w+.*)?(?:^|\s)([a-z]\w*)\s*:\s*\S/;
/** `given InOutCodec[In.Standard] =` / `given x: InOutCodec[Proc.In.Standard] =` - the codec of a case of the enum `In` */
const CASE_CODEC = /^\s*given\s+(?:\w+\s*:\s*)?InOutCodec\[((?:\w+\.)*(\w+)\.(\w+|`[^`]+`))\]\s*=/;
/** `given InOutCodec[Standard] =` - the codec of a type named without what it is in */
const BARE_CODEC = /^\s*given\s+(?:\w+\s*:\s*)?InOutCodec\[(\w+|`[^`]+`)\]\s*=/;
/** `given InOutCodec[In] = …` on one line - the type and what it is set to */
const OWN_CODEC = /^\s*given\s+(?:\w+\s*:\s*)?InOutCodec\[(?:\w+\.)*(\w+)\]\s*=\s*(\S.*)$/;
/** the codecs the export writes for an enum: derived, or its own decoder with a derived encoder */
const GENERATED_CODEC = /^(?:deriveInOutCodec(?:\([^()]*\))?|deriveEnumInOutCodec|CirceCodec\.from\(\s*decoder\s*,\s*deriveInOutEncoder(?:\([^()]*\))?\s*\))$/;
/** `given encoder: InOutEncoder[In] =`, `def decoder(…): InOutDecoder[In] =`, `given InOutCodec[In] =` - of which type */
const OWN_CODER = /^\s*(?:given|def|val|lazy\s+val)\b[^=]*?\b(InOutCodec|(?:InOut)?(?:En|De)coder)\[(?:\w+\.)*(\w+)\]\s*=/;
/** `@description(` at the start of a line — the description of the class or enum after it */
const CLASS_DESCRIPTION = /^\s*@description\s*\(/;
const SCALADOC = /^\s*\/\*\*\s*(.*?)\s*\*\/\s*$/;
const END = /^(\s*)end\s+(\w+|`[^`]+`)/;
// How a service or process object can be recognized
/** `val path = "GET: /clients/{clientKey}"` of a ServiceTask — method and path of the wrapped service */
const SERVICE_PATH = /^\s+(?:(?:final|override)\s+)*(?:val|lazy val|def)\s+path(?:\s*:\s*String)?\s*=\s*"([A-Za-z]+)\s*:\s*([^"\n]*)"/;
const SERVICE_MARK = /^\s+(?:(?:final|override)\s+)*(?:val|lazy val|def)\s+(topicName|processName|name|messageName|decisionId)(?:\s*:\s*String)?\s*=\s*s?"?([^"\n]*)"?/;
/** A nested scope for type names: `object`, `trait`, `class`, `enum` (indented) */
const NESTED_SCOPE = /^(\s*)(?:(?:sealed|final|abstract|private|protected|case|open)\s+)*(?:object|trait|class|enum)\s+(\w+|`[^`]+`)/;
/** Without a comment at the end of the line (`type Id = String // a | b`) — outside of text */
function withoutComment(text: string): string {
  /** the open string's delimiter: `"` or `"""` */
  let open = '';
  for (let i = 0; i < text.length - 1; i++) {
    if (open) {
      if (open === '"' && text[i] === '\\') i++;
      else if (text.startsWith(open, i)) { i += open.length - 1; open = ''; }
      continue;
    }
    if (text[i] === '"') { open = text.startsWith('"""', i) ? '"""' : '"'; i += open.length - 1; }
    // a char literal (`'"'`, `'\''`) does not open a string
    else if (text[i] === "'") i += (CHAR_LITERAL.exec(text.slice(i))?.[0].length ?? 1) - 1;
    else if (text[i] === '`' && skipBackticks(text, i) > 0) i = skipBackticks(text, i) - 1;
    else if (text[i] === '/' && text[i + 1] === '/') return text.slice(0, i);
  }
  return text;
}
const TYPE_MEMBER = /^(\s+)type\s+(\w+)\s*=/;
/**
 * `lazy val example = In(` or `lazy val example: In.Standard = In.Standard(` in the
 * companion — likewise `exampleMinimal`; and `example = In.exampleMinimal.copy(`
 */
const EXAMPLE = /^\s+lazy\s+val\s+(example|exampleMinimal)\s*(?::\s*(?:[\w.]|`[^`]+`)+\s*)?=\s*((?:[A-Za-z]|`[^`]+`)(?:[\w.]|`[^`]+`)*)\s*\(/;
/** `given InOutCodec[Party] = deriveInOutCodec` or `… = deriveInOutCodec(discriminator = "kind")` - the discriminator */
const DERIVED_CODEC = /^\s+given\s+(?:\w+\s*:\s*)?InOutCodec\[([\w.]+)\]\s*=\s*deriveInOutCodec(?:\(\s*(?:discriminator\s*=\s*)?"([^"]+)"\s*\))?\s*$/;
/** `given InOutCodec[In] = CirceCodec.from(decoder, deriveInOutEncoder("useCase"))` - the name the encoder writes */
/** `c.downField("clientMainTypeCode").as[Option[ClientMainType1]] match` - the decoder chooses the case by a field */
const CASE_BY_FIELD = /^\s+c\.downField\("([^"]+)"\)\.as\[Option\[[\w.]+\]\]\s+match\s*$/;
/** `case Right(Some(ClientMainType1.X)) => customDecodeAccumulating[Client.Person](c)` - a value of it and its case */
const CASE_BY_VALUE = /^\s+case\s+Right\(Some\([\w.]*?\.(`[^`]+`|\w+)\)\)\s*=>\s*(?:customDecodeAccumulating\[[\w.]*?\.?(`[^`]+`|\w+)\]\(c\)|Right\([\w.]*?\.(`[^`]+`|\w+)\))\s*$/;
const ENCODER_ARG = /^\s+given\s+(?:\w+\s*:\s*)?InOutCodec\[([\w.]+)\]\s*=\s*CirceCodec\.from\(\s*\w+\s*,\s*deriveInOutEncoder\(\s*(?:discriminator\s*=\s*)?"([^"]+)"\s*\)\s*\)\s*$/;
/** `lazy val example =` with nothing after it: a block follows (local `val`s, then the class) */
const EXAMPLE_BLOCK = /^\s+lazy\s+val\s+(example|exampleMinimal)\s*(?::\s*(?:[\w.\[\]]|`[^`]+`)+\s*)?=\s*$/;
/** The example of a DSL object: `lazy val example = userTask(` — In, Out as arguments */
const FACTORY_EXAMPLE = /^\s+lazy\s+val\s+example\s*=\s*(userTask|customTask|serviceTask|signalEvent|messageEvent|timerEvent)\s*\(/;
/** `In.exampleMinimal.copy` or `exampleMinimal.copy` — the example is a copy of the minimal one */
const COPY_OF_MINIMAL = /^(?:([A-Z][\w.]*)\.)?exampleMinimal\.copy$/;
/** `lazy val decoder: InOutDecoder[In] =` or `given InOutDecoder[In] =` — a custom decoder of the `In` */
const IN_DECODER = /^(\s*)(?:(?:lazy\s+)?val\s+\w+\s*:|given\s+(?:\w+\s*:\s*)?)\s*\w*Decoder\[(?:\w+\.)?In\]/;

/**
 * The switches of a decoder: it reads `x <- c.downField("f").as[Option[…]]`;
 * a switch is such a field on whose value the decoder chooses the case
 * (`x.map: …`, `x.fold(…)`, `x match`). A field that only co-decides
 * (`(clientType, isUpdate) match`) is not one — it does not suffice on its own.
 *
 *   maybeClientType <- c.downField("clientType").as[Option[ClientType]]
 *   maybeUseCase    <- c.downField("useCase").as[Option[PutUseCaseType]]
 *   in <- maybeClientType.map: … .getOrElse: maybeUseCase.map: …
 *
 * yields `useCase`, `clientType`: first the field the decoder sets itself
 * (`_.add("useCase", …)`) — it names the case directly —, then the others.
 * Only from two switches on is there a choice.
 */
export function decoderRouting(block: string): string[] {
  const out: string[] = [];
  for (const m of block.matchAll(/(\w+)\s*<-\s*c\.downField\(\s*"(\w+)"\s*\)\.as\[Option\[/g)) {
    const [, v, field] = m;
    if (new RegExp(String.raw`\b${v}\s*\.\s*(?:map|fold|flatMap)\b|\b${v}\s+match\b`).test(block) && !out.includes(field)) out.push(field);
  }
  const added = new Set([...block.matchAll(/\.add\(\s*"(\w+)"/g)].map(m => m[1]));
  return out.length >= 2 ? [...out.filter(f => added.has(f)), ...out.filter(f => !added.has(f))] : [];
}

/**
 * Count brackets to find the end of a parameter list. Strings
 * do not count — not even triple-quoted ones (`"""…""".stripMargin`) that span
 * several lines; `state` carries their state from line to line.
 */
function balance(line: string, depth: number, state: { triple: boolean } = { triple: false }): number {
  let d = depth;
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (state.triple) {
      if (line.startsWith('"""', i)) { state.triple = false; i += 2; }
      continue;
    }
    if (inString) {
      if (ch === '"' && line[i - 1] !== '\\') inString = false;
      continue;
    }
    if (line.startsWith('"""', i)) { state.triple = true; i += 2; continue; }
    if (ch === '"') { inString = true; continue; }
    // a char literal (`'"'`, `'('`) neither opens a string nor counts as a bracket
    const char = ch === "'" ? CHAR_LITERAL.exec(line.slice(i)) : null;
    if (char) { i += char[0].length - 1; continue; }
    // a name in backticks (`Brief (neu)`) — its brackets do not count
    const bt = skipBackticks(line, i);
    if (bt > 0) { i = bt - 1; continue; }
    if (ch === '/' && line[i + 1] === '/') break; // line comment
    if (ch === '(' || ch === '[') d++;
    if (ch === ')' || ch === ']') d--;
  }
  return d;
}

/**
 * Package of the file — split clauses are combined. Only the
 * `package` lines at the start of the file (before imports and everything else) are valid.
 */
export function packageOfFile(lines: string[]): string {
  const parts: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) continue;
    const p = PACKAGE.exec(line);
    if (p) { parts.push(p[1]); continue; }
    if (IMPORT.test(t)) continue;
    break;
  }
  return parts.join('.');
}

/**
 * The imports of a file, one entry per imported name:
 * `import a.b.{C, D}` → `a.b.C`, `a.b.D`; `import a.b.*` → `a.b.*`.
 * Renames (`a.b.C as E`, `a.b.{C => E}`) become `a.b.C as E` — valid Scala 3 as an
 * import line; `importName` / `importedPath` split it. Exclusions (`C => _`, `C as _`) are left out.
 */
export function importsOfFile(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const m = /^\s*import\s+([\w.]+?)\.(\{[^}]*\}|\*|_|\w+(?:\s+as\s+\w+)?)\s*(?:\/\/.*)?$/.exec(line);
    if (!m) continue;
    const names = m[2].startsWith('{') ? m[2].slice(1, -1).split(',').map(n => n.trim()) : [m[2]];
    for (const n of names) {
      // `given` / `given Codec[X]` brings instances, no name
      if (!n || n === 'given' || n.startsWith('given ')) continue;
      const rename = /^(\w+)\s*(?:=>|\bas\b)\s*(\w+)$/.exec(n);
      if (rename) {
        if (rename[2] !== '_') out.push(`${m[1]}.${rename[1]} as ${rename[2]}`);
        continue;
      }
      if (n.includes('=>')) continue;
      out.push(`${m[1]}.${n === '_' ? '*' : n}`);
    }
  }
  return [...new Set(out)];
}

export interface ScanResult {
  types: DomainType[];
  /** the type mappers of the code (see scanMappers) - once per id, the first one read */
  mappers: DomainMapper[];
  /** example values `default…` — in file order, once per package and name */
  defaults: DomainDefault[];
  /** files without a recognizable `package` — the assignment there would be guesswork */
  skipped: string[];
  /** discarded packages (see `mergeDomainTypes`) */
  discarded: DiscardedPackage[];
}

// ── Precedence of the sources ────────────────────────────────────────────────
//
// The same interface lives in several projects — `client` exists under
// `initech.core.banking.domain` and under `globex.core.banking.domain`. Keeping both
// would mean the type selection offers two objects with the same name and the
// import becomes a matter of luck.
//
// Hence: **the source read first wins**. If later a
// package with the same key comes from another project, it is discarded —
// and reported, so that the order remains a deliberate choice.

/**
 * Package without the company segment. `initech.core.banking.domain.client.v1` and
 * `globex.core.banking.domain.client.v1` yield the same key; the version
 * stays part of the key, because `client.v1` and `client.v4` are two APIs.
 */
export function packageKey(pkg: string): string {
  const parts = pkg.split('.');
  return parts.length > 1 ? parts.slice(1).join('.') : pkg;
}

export interface DiscardedPackage {
  /** the discarded package */
  pkg: string;
  /** the package that had precedence */
  insteadOf: string;
  /** how many types were dropped with it */
  count: number;
}

export interface MergeResult {
  types: DomainType[];
  discarded: DiscardedPackage[];
}

/**
 * Merge the existing catalog and new types. `prior` has precedence: packages
 * that already exist there under the same key displace the new ones.
 */
export function mergeDomainTypes(prior: DomainType[], incoming: DomainType[]): MergeResult {
  const winner = new Map<string, string>(); // key → package with precedence
  const byId = new Map<string, DomainType>();
  const dropped = new Map<string, DiscardedPackage>();

  const take = (t: DomainType) => {
    const key = packageKey(t.pkg);
    const held = winner.get(key);
    if (held === undefined) winner.set(key, t.pkg);
    else if (held !== t.pkg) {
      const d = dropped.get(t.pkg) ?? { pkg: t.pkg, insteadOf: held, count: 0 };
      d.count++;
      dropped.set(t.pkg, d);
      return;
    }
    byId.set(t.id, t);
  };

  for (const t of prior) take(t);
  for (const t of incoming) take(t);

  return {
    types: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)),
    discarded: [...dropped.values()].sort((a, b) => b.count - a.count),
  };
}

// ── Example values ───────────────────────────────────────────────────────────
//
// The projects set `clientKey = defaultClientKey` in their examples —
// values at the top level of a package (mostly `exports.scala`):
//
//   val defaultClientKey: Long = 74854564837991L
//   lazy val defaultResponsibleUser = 57441573686194L
//
// Only the top level (without indentation): a value in an `object` would need the
// object name in front. The type is given or follows from the literal; without a type the
// value is collected but not used — better no example value than one
// that does not compile.
const DEFAULT_TOP = /^(?:final\s+)?(?:lazy\s+val|val|def)\s+(default[A-Z]\w*)\s*(?::\s*([^=]+?))?\s*=\s*(.*?)\s*$/;

function literalType(value: string): string | undefined {
  if (/^-?\d+L$/.test(value)) return 'Long';
  if (/^-?\d+$/.test(value)) return 'Int';
  if (/^-?\d+\.\d+$/.test(value)) return 'Double';
  if (/^"(?:[^"\\]|\\.)*"$/.test(value)) return 'String';
  if (/^(true|false)$/.test(value)) return 'Boolean';
  if (/^BigDecimal\(/.test(value)) return 'BigDecimal';
  if (/^LocalDate\.(parse|of)\(/.test(value)) return 'LocalDate';
  if (/^LocalDateTime\.(parse|of)\(/.test(value)) return 'LocalDateTime';
  if (/^Instant\.(parse|ofEpoch\w*)\(/.test(value)) return 'Instant';
  return undefined;
}

/**
 * A file's text with Unix line ends and without a byte order mark - one written on Windows
 * (`\r\n`, often with a BOM before `package`) or an old Mac (`\r`) is read the same way. A `\r`
 * inside a text (`"""…"""`) becomes `\n` too - as the same file saved with Unix line ends has it.
 */
export const unixLines = (text: string): string => {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return t.includes('\r') ? t.replace(/\r\n?/g, '\n') : t;
};

/** The example values of a Scala file (see above). */
export function scanDefaults(source: string): DomainDefault[] {
  const lines = unixLines(source).split('\n');
  const pkg = packageOfFile(lines);
  if (!pkg) return [];
  const out: DomainDefault[] = [];
  for (const line of lines) {
    const m = DEFAULT_TOP.exec(line);
    if (!m) continue;
    const type = m[2]?.trim().replace(/\s+/g, ' ') || literalType(m[3]);
    out.push({ name: m[1], pkg, ...(type ? { type } : {}) });
  }
  return out;
}

/** Merge example values: the one read first wins, once per package and name. */
export function mergeDefaults(prior: DomainDefault[], incoming: DomainDefault[]): DomainDefault[] {
  const seen = new Set(prior.map(d => `${d.pkg}.${d.name}`));
  return [...prior, ...incoming.filter(d => !seen.has(`${d.pkg}.${d.name}`) && seen.add(`${d.pkg}.${d.name}`))];
}

/** The `In`/`Out` a service object always has. */
const SERVICE_MEMBERS = ['In', 'Out'] as const;

/** Read a Scala file. `path` only serves traceability. */
/** the open parentheses of a text - strings are not looked at */
const depthOf = (text: string): number => [...text].reduce((d, ch) => d + (ch === '(' ? 1 : ch === ')' ? -1 : 0), 0);

/**
 * A class of a nested object refers to its neighbours without a path (`data: Rec` in
 * `Docs.\`Contract-A\`.Data`). Where that name exists in several objects of the file, the
 * reference gets the path of the nearest one (`Docs.\`Contract-A\`.Rec`) - otherwise
 * the catalog would take any of them.
 */
function qualifyNested(out: DomainType[]): void {
  const byLast = new Map<string, string[]>();
  for (const t of out) {
    if (t.kind !== 'case' && t.kind !== 'enum' && t.kind !== 'alias') continue;
    const last = t.name.slice(t.name.lastIndexOf('.') + 1);
    byLast.set(last, [...(byLast.get(last) ?? []), t.name]);
  }
  const ambiguous = new Set([...byLast].filter(([, names]) => names.length > 1).map(([last]) => last));
  if (!ambiguous.size) return;
  const qualify = (type: string, scope: string[]): string => type.replace(/(^|[^\w.`])([A-Z]\w*)\b(?!\.)/g, (all, pre: string, name: string) => {
    if (!ambiguous.has(name)) return all;
    for (let k = scope.length; k > 0; k--) {
      const full = [...scope.slice(0, k), name].join('.');
      if (byLast.get(name)!.includes(full)) return `${pre}${full}`;
    }
    return all;
  });
  // a path segment in backticks contains dots only inside the backticks
  const scopeOf = (name: string): string[] => (name.match(/`[^`]+`|[^.]+/g) ?? []).slice(0, -1);
  for (const t of out) {
    const scope = scopeOf(t.name);
    if (!scope.length) continue;
    for (const f of t.fields ?? []) f.type = qualify(f.type, scope);
    for (const c of t.cases ?? []) for (const f of c.fields ?? []) f.type = qualify(f.type, scope);
  }
}

export function scanScala(source: string, path = ''): DomainType[] {
  const lines = unixLines(source).split('\n');
  const pkg = packageOfFile(lines);
  if (!pkg) return [];
  const imports = importsOfFile(lines);

  const out: DomainType[] = [];
  const seen = new Set<string>();
  /** top-level objects that look like a service/process */
  const serviceObjects: string[] = [];
  /** `val processName = "globex-ordercard"` per object — the key
   *  by which a BPMN process can be reliably assigned to its domain. */
  const processNames = new Map<string, string>();
  /** `val topicName = "…"` per object — the same for workers */
  const topicNames = new Map<string, string>();
  /** `val name` (user task), `val messageName` (signal/message), `def decisionId` (DMN) per object */
  const keys = new Map<string, { keyName: string; key: string }>();
  /** `extends CompanyBpmn…Dsl` per object */
  const dsls = new Map<string, string>();
  /** `val descr = "…"` per object — and, if it is an expression, that expression */
  const descrs = new Map<string, string>();
  const paths = new Map<string, string>();
  const mockStatuses = new Map<string, number>();
  const mockHeaders = new Map<string, string[]>();
  const descrExprs = new Map<string, string>();
  /** `override def processLabels` per object */
  const labels = new Map<string, { de: string; fr: string }>();
  /** decision: `lazy val example = singleResult(…)` — the shape of the result */
  const decisionResults = new Map<string, DecisionResult>();
  /** the cases of an enum whose companion has a codec for them (`Proc.In.Standard`) - with the type as the given names it */
  const caseCodecs = new Map<string, string>();
  /** the codec of a case named without its enum - by `Enum.Case`, as the code writes the name */
  const bareCodecs = new Map<string, string>();
  /** the companions with an encoder or decoder of their type / with its codec */
  /** the codec of a type as the code writes it, where the export would write another */
  const codecCodes = new Map<string, string>();
  const withCoder = new Set<string>();
  const withCodec = new Set<string>();
  /** the Scaladoc above a top-level object */
  const ownerDocs = new Map<string, string>();
  const exampleCopies = new Map<string, NonNullable<DomainType['exampleCopies']>>();
  /** the switches of the decoder of `In` per object (see decoderRouting) */
  const routings = new Map<string, string[]>();
  /**
   * `lazy val example = X(…)` or `exampleMinimal = X(…)` — the call, the
   * enclosing object and the arguments (raw); `example = X.exampleMinimal.copy(…)`
   * names, instead of the call, the class whose minimal example it copies
   */
  const examples: Array<{ owner: string | null; which: string; ctor?: string; minimalOf?: string; args: string; path?: string }> = [];
  /** the classes whose companion has a `lazy val exampleMinimal` - by name (`GetAccount.In`) */
  const withMinimal = new Set<string>();
  const withExample = new Set<string>();
  /** the field that names the case in the JSON of an enum with a derived codec - by name of the enum */
  const discriminators = new Map<string, string>();
  /** per companion: the field its decoder chooses the case by, with the value per case */
  const caseBys = new Map<string, { field: string; values: Record<string, string> }>();
  const codecArgs = new Map<string, string>();
  /** the arguments of `lazy val exampleMinimal = example.copy(…)` - with the class or case it belongs to */
  const minimalCopies: Array<{ path: string; args: string; same?: boolean }> = [];
  /** `lazy val example =` / `exampleMinimal =` as a block of own code - with the class it belongs to */
  const blocks: Array<{ path: string; which: string; code: string }> = [];
  let owner: string | null = null;
  /** the most recently opened object — the companion in which an `exampleMinimal.copy(` appears */
  let companion: string | null = null;
  /**
   * The nested objects, classes, traits and enums the line is in
   * (`object In:` ⏎ `type X = …` → `In.X`, inside it `trait H:` ⏎ `type Y` → `In.H.Y`) — each
   * ends with the first line that is not indented deeper (`end In`, `}`, the next one)
   */
  const typeScopes: Array<{ name: string; indent: number; object: boolean }> = [];
  /**
   * The objects inside the top-level one a declaration at this indent is in
   * (`object Docs:` ⏎ `object \`Contract-A\`:` ⏎ `case class Data(` → `Contract-A`): in Scala
   * the class is `Docs.\`Contract-A\`.Data` - one of the same name in another object is another class
   */
  const nestedObjects = (indent: number) => typeScopes.filter(sc => sc.object && sc.indent < indent && sc.name !== owner).map(sc => sc.name);
  let doc = '';
  /** `doc` is from `@description("…")` before the class, not from a Scaladoc */
  let docAnnotation = false;

  const add = (name: string, kind: DomainType['kind'], extra: Partial<DomainType> = {}) => {
    const full = owner ? `${owner}.${name}` : name;
    const id = `${pkg}.${full}`;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      name: full,
      pkg,
      kind,
      ...(owner ? { owner } : {}),
      importPath: `${pkg}.${owner ?? name}`,
      ...(doc ? { descr: doc } : {}),
      ...(doc && docAnnotation ? { descrAnnotation: true } : {}),
      ...(path ? { source: path } : {}),
      ...(imports.length ? { imports } : {}),
      ...extra,
    });
    doc = '';
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const lineIndent = line.search(/\S/);
    // a comment (even at the far left) does not end a scope
    const comment = /^\s*(\/\/|\/\*|\*)/.test(line);
    while (!comment && typeScopes.length && lineIndent <= typeScopes[typeScopes.length - 1].indent) typeScopes.pop();
    const scope = NESTED_SCOPE.exec(line);
    if (scope && scope[1].length > 0) {
      typeScopes.push({ name: scope[2], indent: scope[1].length, object: /^\s*(?:(?:private|protected|case)\s+)*object\b/.test(line) });
    }

    const d = SCALADOC.exec(line);
    if (d) { doc = d[1]; docAnnotation = false; continue; }
    // a Scaladoc over several lines: its text without the `*` at the start of the lines
    if (/^\s*\/\*\*(?!\/)/.test(line) && !line.includes('*/')) {
      const text = [line.replace(/^\s*\/\*\*\s?/, '')];
      let j = i;
      while (j + 1 < lines.length && !lines[j].includes('*/')) { j++; text.push(lines[j].replace(/^\s*\*(?!\/)\s?/, '')); }
      text[text.length - 1] = text[text.length - 1].replace(/\s*\*\/\s*$/, '');
      doc = text.map(l => l.trimEnd()).join('\n').trim();
      docAnnotation = false;
      i = j;
      continue;
    }

    // `@description("…")` on lines of its own before a class or an enum — over several lines too
    // (`"""…""".stripMargin`). Plain text only: an expression (`clientKeyDescr`) is not kept.
    if (CLASS_DESCRIPTION.test(line)) {
      const open = line.indexOf('(');
      const state = { triple: false };
      let depth = balance(line.slice(open), 0, state);
      let text = line.slice(open + 1);
      let j = i;
      while (depth > 0 && j + 1 < lines.length) {
        j++;
        text += '\n' + lines[j];
        depth = balance(lines[j], depth, state);
      }
      const close = text.lastIndexOf(')');
      // only if nothing follows the bracket — `@description("…") def x: T` is a member
      if (depth === 0 && close >= 0 && !text.slice(close + 1).trim()) {
        const raw = text.slice(0, close);
        doc = descriptionExpression(raw) ? '' : cleanText(raw);
        docAnnotation = !!doc;
        i = j;
        continue;
      }
    }

    const e = END.exec(line);
    if (e && owner === e[2]) { owner = null; continue; }

    const o = OBJECT.exec(line);
    if (o) {
      companion = o[2];
      // Only a top-level object carries members like `In` / `Out`.
      if (o[1].length === 0) {
        owner = o[2];
        // the Scaladoc above the object - a comment of its own, next to its `descr`
        if (doc && !docAnnotation) ownerDocs.set(owner, doc);
        const dsl = DSL.exec(line);
        if (dsl) {
          dsls.set(owner, dsl[1]);
          if (!serviceObjects.includes(owner)) serviceObjects.push(owner);
        }
      }
      doc = '';
      continue;
    }

    const de = owner ? DESCR.exec(line) : null;
    if (owner && de) {
      // until the text is closed: `"""` needs its counterpart, otherwise the line suffices —
      // unless it goes on: `"…" +` at its end, or `+ "…"` at the start of the next line
      let raw = de[1];
      let j = i;
      const open = (t: string) => {
        const s = t.trim().replace(/^s(?=")/, '');
        if (!s || (s.startsWith('"""') && s.indexOf('"""', 3) < 0)) return true;
        return /\+$/.test(withoutComment(lines[j]).trimEnd()) || /^\s*\+(?!\+)/.test(lines[j + 1] ?? '');
      };
      while (open(raw) && j + 1 < lines.length && j - i < 60) { j++; raw += '\n' + lines[j]; }
      i = j;
      // a comment after the text (`"…" // note`) is not part of it — in `"""…"""` it would be text
      if (!raw.includes('"""')) raw = raw.split('\n').map(l => withoutComment(l).trimEnd()).join('\n');
      const expr = descriptionExpression(raw);
      // texts joined with `+` over several lines: one text with a line per line of the code —
      // the export writes it as a multi-line string (`"""…""".stripMargin`), not as one long line
      const parts = !expr && !raw.includes('"""') && raw.includes('\n')
        ? raw.split('\n').map(l => cleanText(l.replace(/^\s*\+\s*/, '').replace(/\s*\+\s*$/, '')).trimEnd()).filter(Boolean)
        : null;
      const text = parts ? parts.join('\n') : cleanText(raw);
      if (text) descrs.set(owner, text);
      if (expr) descrExprs.set(owner, expr);
      continue;
    }
    // `override def processLabels: ProcessLabels =` — the values on the same line or on the next
    // ones, up to the closing bracket: a formatter puts each argument on a line of its own
    if (owner && /^\s+override\s+(?:def|val|lazy\s+val)\s+processLabels\b/.test(line)) {
      let text = withoutComment(line);
      let depth = balance(line, 0);
      let j = i;
      // the lines of the definition are indented deeper; further left only its closing bracket
      // (`)` at the far left). A bracket left open does not take the rest of the file with it
      const belongs = (l: string) => !l.trim() || l.search(/\S/) > lineIndent || (depth > 0 && /^\s*\)/.test(l));
      while (j + 1 < lines.length && belongs(lines[j + 1])) {
        j++;
        text += '\n' + withoutComment(lines[j]);
        depth = balance(lines[j], depth);
      }
      const pl = /ProcessLabels\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*,?\s*\)/.exec(text);
      if (pl) labels.set(owner, { de: pl[1], fr: pl[2] });
      i = j;
      continue;
    }
    const dr = owner ? /^\s+lazy val example\s*=\s*(singleEntry|singleResult|collectEntries|resultList)\s*\(/.exec(line) : null;
    if (owner && dr) { decisionResults.set(owner, dr[1] as DecisionResult); continue; }

    // The example of the object (`userTask(OrderCardUT.In.example.copy(a = false), Out.example)`):
    // what it sets differently compared to the example of In or Out
    const fx = owner ? FACTORY_EXAMPLE.exec(line) : null;
    if (owner && fx) {
      const open = fx[0].length - 1;
      const state = { triple: false };
      let depth = balance(line.slice(open), 0, state);
      let text = line.slice(open + 1);
      let j = i;
      while (depth > 0 && j + 1 < lines.length) {
        j++;
        text += '\n' + lines[j];
        depth = balance(lines[j], depth, state);
      }
      const close = text.lastIndexOf(')');
      const copies: NonNullable<DomainType['exampleCopies']> = {};
      splitParams(close >= 0 ? text.slice(0, close) : text).forEach((arg, k) => {
        const member = k === 0 ? 'In' : k === 1 ? 'Out' : null;
        const m = member ? /^\s*[A-Z][\w.]*\.example(?:Minimal)?\.copy\(([\s\S]*)\)\s*$/.exec(arg) : null;
        if (!member || !m) return;
        const values = exampleArgs(m[1], []);
        if (values.size) copies[member] = Object.fromEntries(values);
      });
      if (copies.In || copies.Out) exampleCopies.set(owner, copies);
      i = j;
      continue;
    }

    // which class a `lazy val example` of this line belongs to: the objects around it
    const companionPath = () => [...(owner ? [owner] : []), ...typeScopes.map(sc => sc.name).filter(n => n !== owner)].join('.');
    if (/^\s+lazy\s+val\s+exampleMinimal\b/.test(line)) withMinimal.add(companionPath());
    if (/^\s+lazy\s+val\s+example\b/.test(line)) withExample.add(companionPath());
    // `lazy val exampleMinimal = example`: the minimal example sets nothing of its own
    if (/^\s+lazy\s+val\s+exampleMinimal\s*(?::\s*[\w.]+\s*)?=\s*example\s*$/.test(withoutComment(line))) minimalCopies.push({ path: companionPath(), args: '', same: true });
    // `given InOutCodec[Party] = deriveInOutCodec` in the companion: the JSON names the case
    const codec = DERIVED_CODEC.exec(withoutComment(line));
    if (codec && companionPath().split('.').pop() === codec[1].split('.').pop()) discriminators.set(companionPath(), codec[2] ?? 'type');
    // the decoder of an enum with cases that reads the case by a field (see TypeDef.caseBy)
    const byField = CASE_BY_FIELD.exec(withoutComment(line));
    if (byField) caseBys.set(companionPath(), { field: byField[1], values: {} });
    const byValue = caseBys.has(companionPath()) ? CASE_BY_VALUE.exec(withoutComment(line)) : null;
    if (byValue) caseBys.get(companionPath())!.values[(byValue[2] ?? byValue[3]).replace(/`/g, '')] = byValue[1].replace(/`/g, '');
    // the name a class gives its derived codec (`deriveInOutCodec("useCase")`), or an enum with a
    // decoder of its own its encoder (`CirceCodec.from(decoder, deriveInOutEncoder("useCase"))`)
    const named = codec?.[2] ? codec : ENCODER_ARG.exec(withoutComment(line));
    if (named?.[2] && companionPath().split('.').pop() === named[1].split('.').pop()) codecArgs.set(companionPath(), named[2]);
    // `given InOutCodec[In.Standard] = deriveInOutCodec` in the companion of an enum: the codec of
    // one of its cases - the export writes it again, not a decoder next to it
    const caseCodec = CASE_CODEC.exec(withoutComment(line));
    if (caseCodec && companionPath().split('.').pop() === caseCodec[2]) caseCodecs.set(`${companionPath()}.${caseCodec[3].replace(/`/g, '')}`, caseCodec[1]);
    // the codec of a case named without its enum (`given InOutCodec[Standard] = …` in `object In`)
    const bareCodec = BARE_CODEC.exec(withoutComment(line));
    if (bareCodec) bareCodecs.set(`${companionPath()}.${bareCodec[1].replace(/`/g, '')}`, bareCodec[1]);
    // the codec of the type in a form of the code's own (`CirceCodec.from(deriveInOutDecoder, encoder)`):
    // kept as it is - not one the export writes itself
    const own = OWN_CODEC.exec(withoutComment(line));
    if (own && companionPath().split('.').pop() === own[1] && !GENERATED_CODEC.test(own[2].trim())) codecCodes.set(companionPath(), own[2].trim());
    // an encoder or a decoder of the type itself in its companion (`given encoder: InOutEncoder[In] = …`,
    // `def decoder(id: DocId): InOutDecoder[In] = …`) - and whether it has a codec (`given InOutCodec[In]`)
    const coder = OWN_CODER.exec(withoutComment(line));
    if (coder && companionPath().split('.').pop() === coder[2]) (coder[1] === 'InOutCodec' ? withCodec : withCoder).add(companionPath());
    // the example as a block of own code (`lazy val example =` ⏎ `val content = …` ⏎ `Out(…)`):
    // kept as it is - its lines are not read as members
    const blk = EXAMPLE_BLOCK.exec(withoutComment(line));
    if (blk) {
      let j = i;
      while (j + 1 < lines.length && (!lines[j + 1].trim() || lines[j + 1].search(/\S/) > lineIndent)) j++;
      // the blank lines after the block are not its lines
      while (j > i && !lines[j].trim()) j--;
      if (j + 1 < lines.length && lines[j + 1].trim() === `end ${blk[1]}` && lines[j + 1].search(/\S/) === lineIndent) j++;
      // with the comment lines above it - they belong to the member
      let from = i;
      while (from > 0 && /^\s*\/\//.test(lines[from - 1]) && lines[from - 1].search(/\S/) === lineIndent) from--;
      const code = lines.slice(from, j + 1).map(l => l.slice(Math.min(lineIndent, Math.max(0, l.search(/\S/))))).join('\n').trimEnd();
      if (j > i) blocks.push({ path: companionPath(), which: blk[1], code });
      // the class right on the next line (`lazy val example: In.Create =` ⏎ `In.Create(`): its
      // arguments are the example data too - of a case of an enum they are the only place
      const ctor = i + 1 <= j ? /^\s+((?:[A-Z]|`[^`]+`)(?:[\w.]|`[^`]+`)*)\s*\($/.exec(lines[i + 1]) : null;
      if (ctor) {
        const state = { triple: false };
        let depth = 1;
        let text = '';
        let k = i + 1;
        while (depth > 0 && k + 1 <= j) {
          k++;
          text += (text ? '\n' : '') + lines[k];
          depth = balance(lines[k], depth, state);
        }
        const close = text.lastIndexOf(')');
        // only the call itself - not one that goes on (`In.Create(…).copy(…)`)
        if (depth === 0 && k === j && lines[k].trim() === ')') examples.push({ owner, which: blk[1], ctor: ctor[1], args: close >= 0 ? text.slice(0, close) : text, path: companionPath() });
      }
      i = j;
      continue;
    }

    // Example data in the companion: collect the arguments up to the closing bracket
    // — they are assigned at the end, when all classes are known
    const ex = EXAMPLE.exec(line);
    if (ex) {
      const open = ex[0].length - 1;
      const state = { triple: false };
      let depth = balance(line.slice(open), 0, state);
      let text = line.slice(open + 1);
      let j = i;
      while (depth > 0 && j + 1 < lines.length) {
        j++;
        text += '\n' + lines[j];
        depth = balance(lines[j], depth, state);
      }
      const close = text.lastIndexOf(')');
      const args = close >= 0 ? text.slice(0, close) : text;
      const copy = COPY_OF_MINIMAL.exec(ex[2]);
      if (copy) examples.push({ owner, which: ex[1], minimalOf: copy[1] ?? companion ?? undefined, args });
      else if (/^[A-Z`]/.test(ex[2]) && !ex[2].endsWith('.copy')) examples.push({ owner, which: ex[1], ctor: ex[2], args, path: companionPath() });
      // `lazy val exampleMinimal = example.copy(…)`: what the code sets in the minimal example
      else if (ex[1] === 'exampleMinimal' && /^(?:[\w.]+\.)?example\.copy$/.test(ex[2])) minimalCopies.push({ path: companionPath(), args });
      else {
        // a case named in lower case, in its companion (`object privateIndividual:` ⏎
        // `lazy val example = privateIndividual(`) - a call in lower case is otherwise a function
        const scopes = [...(owner ? [owner] : []), ...typeScopes.map(sc => sc.name).filter(n => n !== owner)];
        if (scopes.length > 1 && scopes[scopes.length - 1] === ex[2]) {
          examples.push({ owner, which: ex[1], ctor: scopes.slice(-2).join('.'), args, path: companionPath() });
        }
      }
      i = j;
      continue;
    }

    // a custom decoder of the `In`: the block up to the line that is not indented deeper
    const dec = owner ? IN_DECODER.exec(line) : null;
    if (owner && dec) {
      const indent = dec[1].length;
      let j = i;
      while (j + 1 < lines.length && (!lines[j + 1].trim() || lines[j + 1].search(/\S/) > indent)) j++;
      const routing = decoderRouting(lines.slice(i, j + 1).join('\n'));
      if (routing.length) routings.set(owner, routing);
      i = j;
      continue;
    }

    const sp = owner ? SERVICE_PATH.exec(line) : null;
    if (owner && sp) {
      paths.set(owner, `${sp[1].toUpperCase()}: ${sp[2].trim()}`);
      continue;
    }

    // the status of the mocked response: `MockedServiceResponse.success201(…)` / `.success(201, …)` -
    // the first mock of the object (the one its `example` takes)
    const ms = owner && !mockStatuses.has(owner) ? /\bMockedServiceResponse\.success(\d{3})?\s*\(/.exec(line) : null;
    if (owner && ms) {
      // the call up to the line that closes it: `.success(\n 200,\n example,\n etagHeaderMock ++ locationHeaderMock\n)`
      let call = line.slice(ms.index);
      for (let j = i + 1; j < lines.length && j <= i + 8 && depthOf(call) > 0; j++) call += `\n${lines[j]}`;
      const status = ms[1] ?? /\(\s*(\d{3})\b/.exec(call)?.[1];
      if (status) mockStatuses.set(owner, Number(status));
      const names = [...call.matchAll(/\b([a-z]\w*)HeaderMock\b/g)].map(m => m[1].replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`));
      if (status && names.length) mockHeaders.set(owner, [...new Set(names)]);
    }

    const mark = owner ? SERVICE_MARK.exec(line) : null;
    if (owner && mark) {
      if (!serviceObjects.includes(owner)) serviceObjects.push(owner);
      let wert = mark[2]?.trim();
      // the value on the next line (`val topicName: String =` ⏎ `"…"`) — scalafmt wraps long lines like this
      const next = !wert && /=\s*$/.test(line) ? /^\s*s?"([^"\n]*)"\s*$/.exec(lines[i + 1] ?? '') : null;
      if (next) {
        wert = next[1].trim();
        i++;
      }
      if (wert) {
        if (mark[1] === 'processName') processNames.set(owner, wert);
        else if (mark[1] === 'topicName') topicNames.set(owner, wert);
        else keys.set(owner, { keyName: mark[1], key: wert });
      }
      continue;
    }

    // `def serviceBasePath: String = s"…"` — where the API of a worker package runs; the
    // expression may follow on the next lines (indented)
    const base = !owner ? /^def\s+serviceBasePath\s*:\s*String\s*=\s*(.*)$/.exec(line) : null;
    if (base) {
      let expression = withoutComment(base[1]).trim();
      while (!expression && i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) {
        i++;
        expression = withoutComment(lines[i]).trim();
      }
      if (expression) add('serviceBasePath', 'def', { expression });
      continue;
    }

    // `type AddressType = Int :| …` — a top-level alias, with a target;
    // the target can span several lines (`any.In[(\n 11,\n 15 )]`)
    const tt = !owner ? TYPE_TOP.exec(line) : null;
    if (tt) {
      let target = withoutComment(tt[2]).trim();
      let depth = balance(target, 0);
      while (depth > 0 && i + 1 < lines.length) {
        i++;
        target += ' ' + lines[i].trim();
        depth = balance(lines[i], depth);
      }
      add(tt[1], 'alias', { target: target.replace(/\s+/g, ' ') });
      continue;
    }

    // `type Out = Seq[Account]` — also a usable type (with a target)
    const tm = TYPE_MEMBER.exec(line);
    if (tm && owner) {
      // in the companion object (`object In:` ⏎ `type ReceivingSystems = …`) it is called `In.ReceivingSystems`
      const path = typeScopes.map(sc => sc.name).filter(n => n !== owner);
      add([...path, tm[2]].join('.'), 'alias', { target: withoutComment(line.slice(line.indexOf('=') + 1)).trim() });
      continue;
    }

    const cc = CASE_CLASS.exec(line);
    if (cc) {
      const nested = nestedObjects(cc[1].length);
      const saved: string | null = owner;
      if (cc[1].length === 0) owner = null; // top level: not a member
      // Collect the whole parameter list and read it as Scala — so that
      // type, default and description are known, not just the name.
      const open = line.indexOf('(');
      const state = { triple: false };
      let depth = balance(line.slice(open), 0, state);
      let text = line.slice(open + 1);
      let j = i;
      while (depth > 0 && j + 1 < lines.length) {
        j++;
        text += '\n' + lines[j];
        depth = balance(lines[j], depth, state);
      }
      const close = text.lastIndexOf(')');
      const fields = parseParams(close >= 0 ? text.slice(0, close) : text);
      // what follows the parameters: `extends X`, `derives Y` — and with a `:` at the end a body
      // of its own (`lazy val label: String = kind match …`), up to the indent of the class
      const tail = close >= 0 ? withoutComment(text.slice(close + 1)).trim() : '';
      const clause = tail.replace(/:$/, '').trim();
      const body: string[] = [];
      if (tail.endsWith(':')) {
        // a text over several lines (`"""…"""`) belongs to the body whatever its indent is
        const inText = { triple: false };
        for (let k = j + 1; k < lines.length && (inText.triple || !lines[k].trim() || lines[k].search(/\S/) > cc[1].length); k++) {
          body.push(lines[k]);
          balance(lines[k], 0, inText);
        }
        while (body.length && !body[body.length - 1].trim()) body.pop();
        while (body.length && !body[0].trim()) body.shift();
      }
      // the indent of the body: that of its first line (a text inside it may start further left);
      // only used with a body
      const by = body.length ? body[0].search(/\S/) : 0;
      add([...nested, cc[2]].join('.'), 'case', {
        ...(fields.length ? { fields } : {}),
        ...(/^(extends|derives)\b/.test(clause) ? { classClause: clause.replace(/\s+/g, ' ') } : {}),
        ...(body.length ? { classBody: body.map(l => l.slice(Math.min(by, Math.max(0, l.search(/\S/)))).trimEnd()).join('\n') } : {}),
      });
      owner = saved;
      i = j;
      continue;
    }

    const en = ENUM.exec(line);
    if (en) {
      const indent = en[1].length;
      const nested = nestedObjects(indent);
      const saved: string | null = owner;
      if (indent === 0) owner = null;
      // Values are in the `case` lines of the block — with or without
      // parameters. With parameters (`case Standard(clientKey: Long, …)`)
      // the choice is an ADT: the parameter list is read like that of a class.
      const values: string[] = [];
      const cases: Array<{ name: string; fields?: DomainField[]; description?: string; descriptionExpr?: string; emptyParams?: boolean }> = [];
      /** `def clientKey: Long` in the body — a field shared by all cases */
      const common: DomainField[] = [];
      /** the annotations before a `def` (`@description("…")`, over several lines too) */
      let annotations = '';
      for (let j = i + 1; j < lines.length; j++) {
        // without a comment at the end (`case ACTIVE // - running`) — otherwise the case is not recognized;
        // without an annotation before it (`@description("…") case A(` or `) case A(` after a long one)
        const raw = withoutComment(lines[j]).trimEnd();
        const l = raw.replace(/^(\s*)(?:\)\s*|@\w+(?:\((?:[^()"]|"(?:[^"\\]|\\.)*")*\))?\s*)+(?=case\b)/, '$1');
        // what is before the case on its line (`@description("…") case A(`, or the `)` that closes
        // an annotation over several lines)
        const before = raw.slice(0, raw.length - l.trimStart().length).trim();
        if (!l.trim()) continue;
        if (l.search(/\S/) <= indent) break;
        // an annotation on lines of its own: kept for the `def` after it
        if (/^\s*@\w+/.test(l) && !ANNOTATED_MEMBER.test(l)) {
          const state = { triple: false };
          let depth = balance(l, 0, state);
          let text = l;
          let k = j;
          // up to the bracket that closes it — `) case A(` / `) def x: T` is the member: read below
          while (depth > 0 && k + 1 < lines.length && !CLOSES_BEFORE_MEMBER.test(lines[k + 1])) {
            k++;
            text += '\n' + lines[k];
            depth = balance(lines[k], depth, state);
          }
          annotations += depth > 0 ? `${text})\n` : `${text}\n`;
          j = k;
          continue;
        }
        const cd = /^\s*(?:\)\s*)?((?:@\w+(?:\((?:[^()"]|"(?:[^"\\]|\\.)*")*\))?\s*)*)def\s+([a-z]\w*)\s*:\s*([^=]+?)\s*$/.exec(l);
        if (cd) {
          // with its annotations read as a parameter: the description as in a case
          const annotated = annotations + cd[1];
          annotations = '';
          const field = annotated.trim() ? parseParams(`${annotated} ${cd[2]}: ${cd[3]}`)[0] : undefined;
          common.push(field?.name === cd[2] ? field : { name: cd[2], type: cd[3] });
          continue;
        }
        // `def firstName: Option[String] = None` - a field only if a case overrides it (see below)
        const dv = /^\s*(?:\)\s*)?((?:@\w+(?:\((?:[^()"]|"(?:[^"\\]|\\.)*")*\))?\s*)*)def\s+([a-z]\w*)\s*:\s*([^=]+?)\s*=\s*(\S.*?)\s*$/.exec(l);
        if (dv) {
          const annotated = annotations + dv[1];
          annotations = '';
          const field = annotated.trim() ? parseParams(`${annotated} ${dv[2]}: ${dv[3]}`)[0] : undefined;
          common.push({ ...(field?.name === dv[2] ? field : { name: dv[2], type: dv[3] }), defValue: withoutComment(dv[4]).trim() });
          continue;
        }
        // the description of the case - of a `def` it was read above
        const described = /^\s*case\b/.test(l) && (annotations + before).trim()
          ? parseParams(`${annotations}${before.replace(/^\)/, '')} x: Int`)[0] : undefined;
        const caseDescr = described?.name === 'x' ? {
          ...(described.description ? { description: described.description } : {}),
          ...(described.descriptionExpr ? { descriptionExpr: described.descriptionExpr } : {}),
        } : {};
        annotations = '';
        // a list of cases that goes on (`case a, b,` ⏎ `c`): up to the line that ends without a comma
        let list = l;
        let last = j;
        while (/^\s*case\s+[^()]*,\s*$/.test(list) && last + 1 < lines.length) {
          last++;
          list = `${list.trimEnd()} ${withoutComment(lines[last]).trim()}`;
        }
        const many = ENUM_CASES.exec(list);
        // the lines are the list's only if they are one (not `case a,` and then a case with parameters)
        if (many) j = last;
        if (many) { values.push(...splitParams(many[1]).map(v => v.trim()).filter(Boolean)); continue; }
        const one = ENUM_CASE.exec(l);
        if (!one) continue;
        values.push(one[1]);
        // the bracket after the name — not one inside it (`Brief (neu)`(…))
        const head = /^\s*case\s+(?:\w+|`[^`]+`)\s*\(/.exec(l);
        if (!head) { cases.push({ name: one[1], ...caseDescr }); continue; }
        const open = head[0].length - 1;
        const state = { triple: false };
        let depth = balance(l.slice(open), 0, state);
        let text = l.slice(open + 1);
        let k = j;
        while (depth > 0 && k + 1 < lines.length) {
          k++;
          text += '\n' + lines[k];
          depth = balance(lines[k], depth, state);
        }
        const close = text.lastIndexOf(')');
        const fields = parseParams(close >= 0 ? text.slice(0, close) : text);
        // a case with brackets and no parameter (`case None()`) stays one - it is created with `None()`
        cases.push(fields.length ? { name: one[1], fields, ...caseDescr } : { name: one[1], ...caseDescr, emptyParams: true });
        j = k;
      }
      // a `def` with a value is a method - a field where a case sets it (`override val firstName: …`)
      const shared = common.filter(f => !f.defValue || cases.some(c => c.fields?.some(p => p.name === f.name)));
      add([...nested, en[2]].join('.'), 'enum', {
        // a case named twice (a line left over from a merge) counts once
        ...(values.length ? { values: [...new Set(values)] } : {}),
        ...(cases.some(c => c.fields?.length) ? { cases } : {}),
        ...(shared.length ? { fields: shared } : {}),
      });
      owner = saved;
      continue;
    }

    doc = '';
  }

  qualifyNested(out);

  // complete `In` and `Out` of the services — `Out` is mostly in the trait
  for (const obj of serviceObjects) {
    owner = obj;
    for (const member of SERVICE_MEMBERS) add(member, 'member');
  }
  for (const ex of examples.filter(x => x.which === 'example')) {
    if (ex.ctor) applyExample(out, ex.owner, ex.ctor, [ex.args], ex.path);
    else if (ex.minimalOf) {
      // a copy of the minimal example: its values, overwritten with those of the copy
      const min = examples.find(x => x.which === 'exampleMinimal' && x.owner === ex.owner && x.ctor === ex.minimalOf);
      if (min) applyExample(out, ex.owner, ex.minimalOf, [min.args, ex.args]);
    }
  }
  for (const t of out) if (withMinimal.has(t.name) && (t.kind === 'case' || t.kind === 'enum')) t.hasMinimal = true;
  // a case with an example and no minimal one in the code: the export writes none either
  for (const t of out) for (const c of t.kind === 'enum' ? t.cases ?? [] : []) {
    if (withExample.has(`${t.name}.${c.name}`) && !withMinimal.has(`${t.name}.${c.name}`)) c.noMinimal = true;
  }
  // an enum with cases whose companion has no `example` of its own - only its cases have one
  for (const t of out) if (t.kind === 'enum' && t.cases?.some(c => c.fields?.length) && !withExample.has(t.name)) t.noExample = true;
  for (const t of out) for (const c of t.kind === 'enum' ? t.cases ?? [] : []) {
    const key = `${t.name}.${c.name.replace(/`/g, '')}`;
    const codec = caseCodecs.get(key) ?? bareCodecs.get(key);
    if (codec) c.codec = codec;
  }
  for (const t of out) if (t.kind === 'enum' && t.cases?.some(c => c.fields?.length) && codecCodes.has(t.name)) t.codecCode = codecCodes.get(t.name);
  // an enum with cases that brings its own encoder or decoder and no codec: the export writes none
  for (const t of out) if (t.kind === 'enum' && t.cases?.some(c => c.fields?.length) && withCoder.has(t.name) && !withCodec.has(t.name)) t.ownCodec = true;
  for (const t of out) {
    const by = t.kind === 'enum' && t.cases?.some(c => c.fields?.length) ? caseBys.get(t.name) : undefined;
    if (by && Object.keys(by.values).length) t.caseBy = by;
  }
  for (const t of out) {
    const d = t.kind === 'enum' && t.cases?.some(c => c.fields?.length) ? discriminators.get(t.name) : undefined;
    if (d) t.discriminator = d;
    // not where it is the discriminator of the enum already
    const arg = d ? undefined : codecArgs.get(t.name);
    if (arg) t.codecArg = arg;
  }
  // the minimal example as a call of its own (`lazy val exampleMinimal = Out.person(…)`), not a copy
  // of the example: all it sets - the export writes that call again
  const minimalCalls = examples.filter(x => x.which === 'exampleMinimal' && x.ctor && x.path
    && (x.ctor === x.path || x.path.endsWith(`.${x.ctor}`) || x.ctor.endsWith(`.${x.path.split('.').pop()}`)));
  for (const m of [...minimalCopies.map(c => ({ ...c, full: false })), ...minimalCalls.map(c => ({ path: c.path!, args: c.args, full: true }))]) {
    const values = (names: string[]) => Object.fromEntries([...exampleArgs(m.args, m.full ? names : [])].filter(([n]) => names.includes(n)));
    const cls = out.find(x => x.name === m.path && x.kind === 'case');
    const dot = m.path.lastIndexOf('.');
    const c = cls || dot < 0 ? undefined : out.find(x => x.name === m.path.slice(0, dot) && x.kind === 'enum')?.cases?.find(x => x.name === m.path.slice(dot + 1));
    const target = cls ?? c;
    const set = target ? values((target.fields ?? []).map(f => f.name)) : {};
    if (target && (Object.keys(set).length || ('same' in m && m.same && target.fields?.length))) {
      if (Object.keys(set).length) target.minimals = set;
      // what the copy leaves as the example has it
      const keeps = (target.fields ?? []).map(f => f.name).filter(n => !(n in set));
      if (keeps.length) target.minimalKeeps = keeps;
      if (m.full) target.minimalFull = true;
    }
  }
  for (const b of blocks) {
    const t = out.find(x => x.name === b.path && x.kind === 'case');
    if (t) t[b.which === 'example' ? 'exampleCode' : 'exampleMinimalCode'] = b.code;
  }
  // without an own `example` (`processExample(In(), …)`) the defaults are the example data
  const defaultsAsExample = (fs: DomainField[] | undefined): boolean => {
    if (!fs?.length || fs.some(f => f.example != null)) return false;
    for (const f of fs) if (f.default && f.default !== 'None') f.example = f.default;
    return fs.some(f => f.example != null);
  };
  for (const t of out) {
    if (t.kind !== 'enum') defaultsAsExample(t.fields); // `def x: T` of an enum has no default
    // a case of an enum: its defaults stand in for the example it does not have - the export
    // writes them as its example (the pattern), not in the signature again
    for (const c of t.cases ?? []) if (defaultsAsExample(c.fields)) c.defaultsAsExample = true;
  }
  // `In`/`Out` are often already captured as `case class` — so attach the process name
  // to all types of the object at the end, not only to new ones.
  for (const t of out) {
    if (!t.owner) continue;
    const process = processNames.get(t.owner);
    const topic = topicNames.get(t.owner);
    if (process) t.processName = process;
    if (topic) t.topicName = topic;
    const dsl = dsls.get(t.owner);
    if (dsl) t.dsl = dsl;
    const key = keys.get(t.owner);
    if (key) { t.keyName = key.keyName; t.key = key.key; }
    const descr = descrs.get(t.owner);
    if (descr) t.ownerDescr = descr;
    const path = paths.get(t.owner);
    if (path) t.ownerPath = path;
    const mockStatus = mockStatuses.get(t.owner);
    if (mockStatus) t.ownerMockStatus = mockStatus;
    const headersOfMock = mockHeaders.get(t.owner);
    if (headersOfMock) t.ownerMockHeaders = headersOfMock;
    const descrExpr = descrExprs.get(t.owner);
    if (descrExpr) t.ownerDescrExpr = descrExpr;
    const ownerDoc = ownerDocs.get(t.owner);
    if (ownerDoc) t.ownerDoc = ownerDoc;
    const pl = labels.get(t.owner);
    if (pl) t.processLabels = pl;
    const dr = decisionResults.get(t.owner);
    if (dr) t.decisionResult = dr;
    const ec = exampleCopies.get(t.owner);
    if (ec) t.exampleCopies = ec;
    const routing = routings.get(t.owner);
    if (routing && t.name === `${t.owner}.In`) t.routing = routing;
  }
  return out;
}

/**
 * Attach a `lazy val example = X(…)` to the fields of its class. `X` is
 * the class in the enclosing object (`OrderCreditcard.In`) or at the
 * top level (`CardHolder`), `In.Standard` a case of the ADT `In`. A
 * field the call does not name has its default as example — otherwise
 * the call would not compile. The first `example` per class wins.
 */
/** The bracket of an annotation closed on the line of the member — `) case A(` or `) def x: T`. */
const CLOSES_BEFORE_MEMBER = /^\s*\)\s*(?:case|def)\b/;

/** An annotation followed by the member on the same line — `@description("…") def x: T` or `… case A(`. */
const ANNOTATED_MEMBER = /^\s*(?:@\w+(?:\((?:[^()"]|"(?:[^"\\]|\\.)*")*\))?\s*)+(?:def|case)\b/;

function applyExample(types: DomainType[], owner: string | null, ctor: string, args: string[], path?: string) {
  const byName = (name: string): DomainType | null =>
    (owner ? types.find(t => t.name === `${owner}.${name}`) : undefined) ?? types.find(t => t.name === name) ?? null;
  let fields: DomainField[] | undefined;
  let ofCase: NonNullable<DomainType['cases']>[number] | undefined;
  // the companion of a class in a nested object (`object \`Contract-A\`:` ⏎ `object Data:` ⏎
  // `lazy val example = Data(…)`) names the class with its path
  const nested = path && !ctor.includes('.') && path.endsWith(`.${ctor}`)
    ? types.find(t => t.name === path && t.kind === 'case') : undefined;
  const cls = nested ?? byName(ctor);
  if (cls?.kind === 'case') fields = cls.fields;
  else {
    // a case named without its enum in its own companion (`object MasterData:` ⏎ `object Create:` ⏎
    // `lazy val example = Create(…)`): the companion says which enum
    const full = !ctor.includes('.') && path?.endsWith(`.${ctor}`) ? path : ctor;
    const dot = full.lastIndexOf('.');
    const en = dot > 0 ? byName(full.slice(0, dot)) : null;
    const c = en?.kind === 'enum' ? en.cases?.find(x => x.name === full.slice(dot + 1)) : undefined;
    // the shared fields (`def x: T`) appear again in the case
    fields = c?.fields;
    ofCase = c;
    if (c && full !== ctor) c.exampleBare = true;
  }
  if (!fields?.length || fields.some(f => f.example != null)) return;
  // several argument lists: the later one overwrites (`exampleMinimal.copy(…)`)
  const names = fields.map(f => f.name);
  const values = new Map(args.flatMap(a => [...exampleArgs(a, names)]));
  // the order of the arguments, if it is not that of the class (named arguments: `b = …, a = …`)
  const order = [...values.keys()].filter(n => names.includes(n));
  const reordered = order.some((n, i) => n !== names.filter(x => values.has(x))[i]);
  if (cls?.kind === 'case' && reordered) cls.exampleOrder = order;
  if (ofCase && reordered) ofCase.exampleOrder = order;
  // the arguments the call starts with that it does not name
  if (cls?.kind === 'case' && args.length === 1) {
    const parts = splitParams(args[0]).map(p => p.trim()).filter(Boolean);
    const unnamed = parts.findIndex(p => exampleArgs(p, []).size > 0);
    const n = unnamed < 0 ? parts.length : unnamed;
    if (n > 0 && n < parts.length) cls.examplePositional = n;
  }
  // of a case: also when it names none of them (`Create(Master.example)`)
  if (ofCase && args.length === 1) {
    const parts = splitParams(args[0]).map(p => p.trim()).filter(Boolean);
    const unnamed = parts.findIndex(p => exampleArgs(p, []).size > 0);
    const n = unnamed < 0 ? parts.length : unnamed;
    if (n > 0) ofCase.examplePositional = n;
  }
  for (const f of fields) {
    const v = values.get(f.name) ?? (f.default && f.default !== 'None' ? f.default : undefined);
    if (v) f.example = v;
    // the example names the value the parameter fixes anyway (`clientType = ClientType.person`)
    if (f.default && values.get(f.name) === f.default) f.exampleSet = true;
  }
}

/**
 * Read several files and merge them into one catalog. The **order
 * of the files is the precedence** — it results from the order of the
 * folders read.
 */
// ── Type mappers of the code ─────────────────────────────────────────────────
//
// An extension in a top-level object of the domain that converts one type into another, without
// parameters - what the export of Orch Spec writes (`ClientMasterTypeMappers`), or a developer:
//
//   object ClientMasterTypeMappers:
//     /** ClientMainType → ClientType */
//     extension (x: ClientMainType) def toClientType: ClientType = …
//
//     extension (x: BigDecimalWrapper)
//       def toBigDecimal: BigDecimal = x.value
//
// A receiver or a result with type parameters (`Option[X]`) is no type mapper of a type.

const MAPPER_OBJECT = /^object\s+(\w+)\b/;
const EXTENSION = /^(\s+)extension\s*\(\s*\w+\s*:\s*([\w.]+)\s*\)\s*(.*)$/;
// `inline` or `final` still one - a `private` one the worker cannot call
const CONVERSION = /^(?:(?:inline|transparent|final|override)\s+)*def\s+(\w+)\s*:\s*([\w.]+)\s*(?:=|$)/;
const NESTED = /^(?:(?:private|protected|final|sealed|abstract|case)\s+)*(?:object|class|trait|enum)\b/;
const DOC_LINE = /^\s*\/\*\*\s*(.*?)\s*\*\/\s*$/;

/** The type mappers of a file - see above. */
export function scanMappers(source: string, path = ''): DomainMapper[] {
  const lines = unixLines(source).split('\n');
  const pkg = packageOfFile(lines);
  if (!pkg) return [];
  const out: DomainMapper[] = [];
  const indentOf = (l: string) => l.length - l.trimStart().length;
  const plain = (t: string) => t.replace(/^.*\./, '');
  let object: string | null = null;
  let doc: string | undefined;
  const add = (from: string, method: string, to: string, descr?: string) => {
    out.push({
      id: `${pkg}.${object}.${method}(${plain(from)})`, pkg, object: object!, method, from: plain(from), to: plain(to),
      ...(descr ? { descr } : {}), ...(path ? { source: path } : {}),
    });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t) continue;
    if (indentOf(line) === 0) {
      // a top-level line: an object opens, anything else (`end X`, a class) closes it
      const o = MAPPER_OBJECT.exec(t);
      object = o ? o[1] : null;
      doc = undefined;
      continue;
    }
    if (!object) continue;
    // an object or class inside it: its extensions are not of this object - skipped as a whole
    if (NESTED.test(t)) {
      const at = indentOf(line);
      while (i + 1 < lines.length && (!lines[i + 1].trim() || indentOf(lines[i + 1]) > at)) i++;
      // its `end X`
      if (i + 1 < lines.length && indentOf(lines[i + 1]) === at && /^end\b/.test(lines[i + 1].trim())) i++;
      doc = undefined;
      continue;
    }
    const d = DOC_LINE.exec(line);
    if (d) { doc = d[1]; continue; }
    const e = EXTENSION.exec(line);
    if (!e) { if (!t.startsWith('*') && !t.startsWith('/*')) doc = undefined; continue; }
    const [, indent, from, rest] = e;
    const one = CONVERSION.exec(rest.trim());
    if (one) { add(from, one[1], one[2], doc); doc = undefined; continue; }
    if (rest.trim()) { doc = undefined; continue; }
    // the block form: the conversions below it, each with its own doc
    let inner: string | undefined = doc;
    for (let k = i + 1; k < lines.length; k++) {
      const l = lines[k];
      if (!l.trim()) continue;
      if (indentOf(l) <= indent.length) break;
      const dd = DOC_LINE.exec(l);
      if (dd) { inner = dd[1]; continue; }
      const c = CONVERSION.exec(l.trim());
      if (c && indentOf(l) > indent.length) { add(from, c[1], c[2], inner); inner = undefined; }
      i = k;
    }
    doc = undefined;
  }
  return out;
}

/** `val description = …` in the body of the super trait or its object — what follows the `=` */
const API_DESCRIPTION = /^\s+(?:final\s+)?(?:override\s+)?(?:lazy\s+)?(?:val|def)\s+description\b[^=\n]*=/m;
/** `val serviceLabel = …` and the like in the super trait or its object */
const apiValue = (name: string) => new RegExp(`^\\s+(?:final\\s+)?(?:override\\s+)?(?:lazy\\s+)?(?:val|def)\\s+${name}\\b[^=\\n]*=`, 'm');
/** a text at the start — plain or `"""…"""`, also as `Some(…)` (the older generator wrote an Option) */
const TEXT_AT_START = /^\s*(?:Some\s*\(\s*)?(?:s?("""[\s\S]*?"""(?:\.stripMargin)?)|("(?:[^"\\\n]|\\.)*"))/;

/**
 * The description of an API from its super trait (`ClientV1.scala`: `object ClientV1` and
 * `trait ClientV1`), with the package of the file. The text in the trait wins — only where
 * the trait has none (or refers to the object: `ClientV1.description`), the one of the object counts.
 */
export function scanApiDescription(text: string): { pkg: string; descr: string; label?: string; version?: string; url?: string } | null {
  const lines = unixLines(text).split('\n');
  const pkg = packageOfFile(lines);
  if (!pkg) return null;
  // the body of a top-level definition: up to the next line that is not indented
  const body = (kind: 'trait' | 'object', name?: string): { name: string; text: string } | null => {
    const head = new RegExp(`^${kind}\\s+(${name ?? '\\w+'})\\b`);
    const at = lines.findIndex(l => head.test(l));
    if (at < 0) return null;
    let end = at + 1;
    while (end < lines.length && (!lines[end].trim() || /^\s/.test(lines[end]))) end++;
    return { name: head.exec(lines[at])![1], text: lines.slice(at + 1, end).join('\n') };
  };
  const described = (part: { text: string } | null, pattern: RegExp = API_DESCRIPTION): string => {
    const m = part && pattern.exec(part.text);
    if (!m) return '';
    const value = TEXT_AT_START.exec(part!.text.slice(m.index + m[0].length));
    return value ? cleanText(value[1] ?? value[2]) : '';
  };
  const trait = body('trait');
  // only a trait of the DSL is the super trait of an API
  if (!trait || !/^\s*extends\b.*Dsl\b/m.test(trait.text.split('\n').slice(0, 2).join('\n'))) return null;
  const object = body('object', trait.name);
  const descr = described(trait) || described(object);
  // label, version and URL of the API - as the description: the trait's own text, else the object's
  const value = (name: string) => described(trait, apiValue(name)) || described(object, apiValue(name));
  const label = value('serviceLabel');
  const version = value('serviceVersion');
  const url = value('externalUrl');
  return descr || label || version || url ? { pkg, descr, ...(label ? { label } : {}), ...(version ? { version } : {}), ...(url ? { url } : {}) } : null;
}

/** Type mappers of several sources: once per id, the one read first wins (as with the types). */
export function mergeMappers(prior: DomainMapper[], incoming: DomainMapper[]): DomainMapper[] {
  const ids = new Set(prior.map(m => m.id));
  return [...prior, ...incoming.filter(m => !ids.has(m.id))];
}

export function scanFiles(files: Array<{ path: string; text: string }>): ScanResult {
  const found: DomainType[] = [];
  const mappers = new Map<string, DomainMapper>();
  const byId = new Map<string, DomainType>();
  const skipped: string[] = [];
  let defaults: DomainDefault[] = [];
  const apiDescrs = new Map<string, NonNullable<ReturnType<typeof scanApiDescription>>>();
  /** the ServiceWorkers with Out mappings - assigned to their service object once all types are known */
  const workers: WorkerOutMappings[] = [];
  for (const f of files) {
    // once per file - the scanners below then only check that there is nothing left to do
    const text = unixLines(f.text);
    const worker = workerOutMappings(text);
    if (worker) workers.push(worker);
    const api = scanApiDescription(text);
    if (api && !apiDescrs.has(api.pkg)) apiDescrs.set(api.pkg, api);
    defaults = mergeDefaults(defaults, scanDefaults(text));
    for (const m of scanMappers(text, f.path)) if (!mappers.has(m.id)) mappers.set(m.id, m);
    const types = scanScala(text, f.path);
    if (!types.length && !packageOfFile(text.split('\n'))) { skipped.push(f.path); continue; }
    for (const t of types) {
      // A spelled-out type beats the added service member
      const prev = byId.get(t.id);
      if (prev && prev.kind !== 'member') continue;
      byId.set(t.id, t);
      found.push(t);
    }
  }
  // in file order, but per id only the entry that won last
  const ordered = found.filter(t => byId.get(t.id) === t);
  const { types, discarded } = mergeDomainTypes([], ordered);
  const outMappings = outMappingsByObject(workers, new Set(types.filter(t => t.owner && t.topicName).map(t => `${t.pkg}.${t.owner}`)));
  // the description of the API (its super trait) on the services of its package
  for (const t of types) {
    const api = t.topicName ? apiDescrs.get(t.pkg) : undefined;
    if (api?.descr) t.apiDescr = api.descr;
    if (api?.label) t.apiLabel = api.label;
    if (api?.version) t.apiVersion = api.version;
    if (api?.url) t.apiUrl = api.url;
    const mapped = t.owner ? outMappings.get(`${t.pkg}.${t.owner}`) : undefined;
    if (mapped) t.ownerOutMappings = mapped;
  }
  return { types, mappers: [...mappers.values()], defaults, skipped, discarded };
}

/**
 * Per service object (`pkg.Owner`) the Out mappings of its ServiceWorker - whatever the file order.
 * A worker named after the object it imports (`GetClientWorker` → `GetClient.*`) claims that object;
 * one that is not only claims the single service object it imports whole - with two or more it is
 * not clear whose Out it builds, and it claims none. A worker named after the object wins over one
 * that only imports it; two of the same rank with different mappings: none.
 */
function outMappingsByObject(workers: WorkerOutMappings[], serviceObjects: Set<string>): Map<string, Record<string, string>> {
  const claims = new Map<string, { byName: boolean; mappings: Record<string, string>[] }>();
  for (const w of workers) {
    const keys = w.owners.map(o => `${o.pkg}.${o.owner}`).filter(k => serviceObjects.has(k));
    if (!w.byName && keys.length !== 1) continue;
    for (const key of keys) {
      const had = claims.get(key);
      if (!had || (w.byName && !had.byName)) claims.set(key, { byName: w.byName, mappings: [w.mappings] });
      else if (had.byName === w.byName) had.mappings.push(w.mappings);
    }
  }
  const result = new Map<string, Record<string, string>>();
  for (const [key, { mappings }] of claims) {
    if (mappings.every(m => sameMappings(m, mappings[0]))) result.set(key, mappings[0]);
  }
  return result;
}

function sameMappings(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && a[k] === b[k]);
}

const SKIPPED_DIRS = new Set(['target', 'node_modules', 'dist', '__MACOSX']);

/** Folders every domain scan leaves out (folder, ZIP and CLI): build output and
 *  hidden folders — e.g. `.claude/worktrees/…` holds a second, older copy of the domain. */
export function isSkippedDir(name: string): boolean {
  return SKIPPED_DIRS.has(name) || name.startsWith('.');
}

/** Only domain sources — tests, target and build folders stay out. */
export function isDomainSource(path: string): boolean {
  if (!path.endsWith('.scala')) return false;
  const p = path.replace(/\\/g, '/');
  if (/\/(target|\.bloop|\.scala-build|\.bsp|\.git|node_modules)\//.test(p)) return false;
  if (/\/src\/test\//.test(p)) return false;
  return true;
}
