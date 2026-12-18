// Choose a BPMN — the app finds the domain via the key.
//
// An Orchescala process carries its ID in both worlds: in the BPMN as
// process ID, in the domain as `val processName`. So whoever chooses a BPMN
// no longer has to search for the domain — the app does it:
//
//   1. in the **domain catalog** (model.json or catalog.generated.json),
//   2. in the **remembered project folders** (Admin → Katalog → Projekt-Ordner),
//   3. otherwise it asks for the project folder or a ZIP.
//
// From the domain found, the **data model** (In, InitIn, Out
// and the own types behind them) and the **interactions** (user tasks,
// own workers, signals, messages) including their In/Out are created — mapped without
// guessing: a user task via `val name` (= element ID), a worker
// via `val topicName`, signal and message via the name in the BPMN.
//
// Types from the project itself become **own types** of the specification;
// types from other projects (`CrmConsultant`) point to the
// domain catalog if it knows them — otherwise the name stays and is
// reported.

import { unzipSync } from 'fflate';
import type { DomainField, DomainType, Field, Interaction, InteractionKind, Model, ProcessSpec, ProjectFolder, Step, TypeDef } from './types.ts';
import { SCALA_TYPES } from './types.ts';
import { isDomainSource, isSkippedDir, scanFiles } from './domainScan.ts';
import { allSteps } from './bpmn.ts';
import { exampleOf, isWholeExampleOf, importedPath, importName, importsForExpression, isCompoundType, isFixedCaseDefault, typeAliasKey, typeShape, unionAllowsNone } from './scalaTypes.ts';
import { catalogEntry, createMemberType, interactionKind, missingInteractions, resolveType, suggestName, toInteraction, withOrigin, withoutWiringInteractions } from './interactions.ts';
import { defaultIsUsed, isPlainScalaName, looksLikeScala, packageOf, referencedClass } from './scala.ts';
import { INTERACTION_META } from './types.ts';
import { domainRef } from './serviceTypes.ts';
import { enumHasCase, splitEnumCase } from './feel.ts';
import { handleFor, intoProject, readSources, rememberProject } from './projects.ts';
import { within } from './handles.ts';
import { uid } from './util.ts';
import { shareCaseFields, sharedFields } from './enumCases.ts';

export { sharedFields };
import { catalogIndex } from './orchescalaTypes.ts';

export interface ProjectFile { path: string; text: string }

/** Read a folder recursively — only domain sources, build folders stay out. */
export async function readProjectDir(dir: FileSystemDirectoryHandle, prefix = ''): Promise<ProjectFile[]> {
  const out: ProjectFile[] = [];
  for await (const [name, handle] of dir.entries()) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      if (isSkippedDir(name)) continue;
      out.push(...await readProjectDir(handle as FileSystemDirectoryHandle, path));
    } else if (isDomainSource(path)) {
      out.push({ path, text: await (handle as FileSystemFileHandle).getFile().then(f => f.text()) });
    }
  }
  return out;
}

/** Read a ZIP — the same selection as for the folder. */
export function readProjectZip(data: Uint8Array): ProjectFile[] {
  const dec = new TextDecoder();
  const entries = unzipSync(data, {
    // like the folder: no file below a skipped folder (the file name itself is checked by isDomainSource)
    filter: f => isDomainSource(f.name) && !f.name.split('/').slice(0, -1).some(isSkippedDir),
  });
  return Object.entries(entries).map(([path, bytes]) => ({ path, text: dec.decode(bytes) }));
}

/** Domain types from source files. */
export const scanDomain = (files: ProjectFile[]): DomainType[] => scanFiles(files.filter(f => isDomainSource(f.path))).types;

/** Does this domain know the process? */
export const hasProcess = (domain: DomainType[], processId: string): boolean =>
  domain.some(t => t.processName === processId && t.owner);

export interface DomainHit {
  domain: DomainType[];
  /** where from: `Katalog` or `Ordner <name>` */
  source: string;
  /** Caveat about the source, e.g. an older catalog without the cases of the enums */
  note?: string;
}

/**
 * The sync found the process's own project folder remembered but could not read
 * it (no access at this address of the app, folder moved). It does not fall back
 * to the catalog — that is only as current as its last build.
 */
export interface DomainBlocked {
  blocked: true;
  /** the own project folders that could not be read */
  unreadable: string[];
}

/**
 * Does the catalog know the details of today's scanner (kind of object,
 * key, cases and shared fields of the enums)? An older catalog
 * only has names and fields — that yields no ADT and no mapping via
 * `val name`.
 */
const isDetailed = (domain: DomainType[]): boolean => domain.some(t => t.dsl || t.keyName || t.cases?.length);

/**
 * Find the domain for the process: the catalog, if it knows the process **with
 * all details**; otherwise the remembered project folders — folders whose
 * name matches the process ID first (the browser asks for read permission
 * per folder); otherwise an older catalog with a caveat. `null` = nothing.
 */
export async function findDomain(processId: string, model: Model | null, onProgress?: (text: string) => void): Promise<DomainHit | null> {
  const r = await searchDomain(processTarget(processId), model, onProgress, false);
  return r && 'blocked' in r ? null : r;
}

/**
 * What the search looks for: the ID that names the own project folder (a folder
 * `acme-crm` for `acme-crm` or `acme-crm-…`) and how to tell that a domain has it.
 */
export interface DomainTarget {
  id: string;
  has: (domain: DomainType[]) => boolean;
}

/** A process — via `val processName`. */
export const processTarget = (processId: string): DomainTarget => ({ id: processId, has: d => hasProcess(d, processId) });

/** The services of a project — via their `topicName` (`acme-crm-clientV1.GetClient`). */
export const serviceProjectTarget = (project: string): DomainTarget => ({
  id: project,
  has: d => d.some(t => !!t.owner && !!t.topicName?.startsWith(`${project}-`)),
});

/** The same search for anything a domain holds — the services of a project, see `findSyncDomain`. */
export async function findDomainFor(target: DomainTarget, model: Model | null, onProgress?: (text: string) => void): Promise<DomainHit | null> {
  const r = await searchDomain(target, model, onProgress, false);
  return r && 'blocked' in r ? null : r;
}

/** `findSyncDomain` for anything a domain holds. */
export function findSyncDomainFor(target: DomainTarget, model: Model | null, onProgress?: (text: string) => void): Promise<DomainHit | DomainBlocked | null> {
  return searchDomain(target, model, onProgress, true);
}

/**
 * Like `findDomain`, for the sync: if the process has its own remembered
 * project folder and it cannot be read, the sync does not silently use the
 * catalog — it says so, and one chooses the folder (or a ZIP). An own folder
 * that is read but does not contain the process (moved to another project,
 * renamed) is no question of access: the search goes on, the catalog included.
 */
export function findSyncDomain(processId: string, model: Model | null, onProgress?: (text: string) => void): Promise<DomainHit | DomainBlocked | null> {
  return searchDomain(processTarget(processId), model, onProgress, true);
}

/**
 * The own project folders of an ID (a process, a service project): the remembered folder
 * whose name is the longest prefix — `acme` is not the project of `acme-bpmn-…` when
 * `acme-bpmn` is listed too (folders of the same name all count).
 */
export function ownFolders(model: Model | null, id: string): ProjectFolder[] {
  const matching = (model?.projects ?? []).filter(p => id === p.name || id.startsWith(`${p.name}-`));
  const longest = Math.max(0, ...matching.map(p => p.name.length));
  return matching.filter(p => p.name.length === longest);
}

/**
 * A folder chosen in the sync (its domain has what was looked for): remembered as the own
 * project folder of the ID — the next sync reads it without asking again. A folder above
 * the project counts too: the project inside it is remembered.
 */
export async function rememberOwnFolder(model: Model | null, id: string, dir: FileSystemDirectoryHandle): Promise<boolean> {
  let any = false;
  for (const p of ownFolders(model, id)) {
    const h = await intoProject(dir, p.name).catch(() => null);
    if (!h) continue;
    await rememberProject(p, h);
    any = true;
  }
  return any;
}

/**
 * The sources of the own project folder of an ID (a service project: `acme-crm`) - the files
 * themselves, not only their classes: the code sync reads the worker too. `null`: no own folder
 * is remembered; `blocked`: there is one, but it cannot be read (then a folder or a ZIP is chosen).
 */
export async function findProjectSources(id: string, model: Model | null, onProgress?: (text: string) => void): Promise<{ files: ProjectFile[]; source: string } | DomainBlocked | null> {
  const roots = new Map<string, FileSystemDirectoryHandle | null>();
  const unreadable: string[] = [];
  for (const p of ownFolders(model, id)) {
    const handle = await handleFor(p, roots).catch(() => null);
    if (!handle) { unreadable.push(p.name); continue; }
    onProgress?.(`${p.name} wird gelesen …`);
    const files: ProjectFile[] = [];
    try {
      await readSources(handle, p.name, files, () => {});
    } catch (e) {
      const access = e instanceof DOMException && ['NotAllowedError', 'NotFoundError', 'SecurityError'].includes(e.name);
      if (!access) throw e;
      unreadable.push(p.name);
      continue;
    }
    return { files, source: `Ordner ${p.name}` };
  }
  return unreadable.length ? { blocked: true, unreadable } : null;
}

/** How long the import waits for the access to one remembered folder. */
const QUIET_ACCESS_MS = 3000;

async function searchDomain(
  target: DomainTarget, model: Model | null, onProgress: ((text: string) => void) | undefined, stopIfOwnUnreadable: boolean,
): Promise<DomainHit | DomainBlocked | null> {
  const catalog = model?.domainTypes ?? [];
  const inCatalog = target.has(catalog);
  const roots = new Map<string, FileSystemDirectoryHandle | null>();
  const unreadable: string[] = [];
  // The import (not the sync) searches after a file dialog, not after a click: it asks nobody
  // for access - and does not wait for a browser that leaves the question for the access open
  // (seen in Opera: the search never came back). After the first folder that does not answer,
  // the others are not tried any more.
  const quiet = !stopIfOwnUnreadable;
  let stuck = false;
  const access = async (p: ProjectFolder): Promise<FileSystemDirectoryHandle | null> => {
    if (!quiet) return handleFor(p, roots);
    if (stuck) return null;
    const late = Symbol('late');
    const r = await within<FileSystemDirectoryHandle | null | typeof late>(`Zugriff auf «${p.name}»`, QUIET_ACCESS_MS, handleFor(p, roots, false), late);
    if (r !== late) return r;
    stuck = true;
    console.warn(`[orch-spec] ${p.name}: der Browser antwortet nicht auf den Ordner-Zugriff - die Suche geht ohne die Projekt-Ordner weiter`);
    return null;
  };
  const fromFolder = async (p: ProjectFolder, own = false): Promise<DomainHit | null> => {
    // handleFor catches internally — a throw would still be no access, not a hit
    const handle = await access(p).catch(() => null);
    if (!handle) {
      if (own) unreadable.push(p.name);
      return null;
    }
    onProgress?.(`${p.name} wird gelesen …`);
    const files: ProjectFile[] = [];
    try {
      await readSources(handle, p.name, files, () => {});
    } catch (e) {
      // access revoked while reading, folder moved: for the own folder like no access —
      // anything else is no question of access and is shown as it is
      const access = e instanceof DOMException && ['NotAllowedError', 'NotFoundError', 'SecurityError'].includes(e.name);
      if (!own || !access) throw e;
      console.warn(`[orch-spec] ${p.name} nicht lesbar:`, e);
      unreadable.push(p.name);
      return null;
    }
    const domain = scanDomain(files);
    return target.has(domain) ? { domain, source: `Ordner ${p.name}` } : null;
  };
  // First the own project folder: it holds the current state — the
  // catalog is as old as its last build (Admin → Katalog, prepareDocs),
  // otherwise the sync would only see a change to the domain after that.
  const folders = model?.projects ?? [];
  const own = ownFolders(model, target.id);
  for (const p of own) {
    const hit = await fromFolder(p, true);
    if (hit) return hit;
  }
  // the sync does not fall back silently: the catalog may be older than the project
  if (stopIfOwnUnreadable && unreadable.length) return { blocked: true, unreadable };
  if (inCatalog && isDetailed(catalog)) return { domain: catalog, source: 'Katalog' };
  for (const p of folders.filter(p => !own.includes(p))) {
    const hit = await fromFolder(p);
    if (hit) return hit;
  }
  if (inCatalog) {
    return {
      domain: catalog, source: 'Katalog',
      note: 'Der Katalog ist von einem älteren Stand: Fälle und gemeinsame Felder der enums sowie die Schlüssel der Objekte fehlen darin. Katalog neu aufbauen (Admin → Katalog) oder den Projekt-Ordner wählen.',
    };
  }
  return null;
}

// ── Domain → own types ───────────────────────────────────────────────────────

const isScalar = (t: string) => (SCALA_TYPES as readonly string[]).includes(t);


/**
 * Does the type belong to the project of the process package (same package root
 * up to `.domain`)? `acme.addresschange.domain.x.v1` → `acme.addresschange.domain`.
 */
function inProject(t: DomainType, pkg: string): boolean {
  const stem = pkg.replace(/\.domain\..*$/, '.domain');
  return t.pkg === pkg || t.pkg.startsWith(`${stem}.`) || t.pkg === stem;
}

/**
 * Translates domain types of the project into types of the specification. What belongs
 * to the project becomes an own type; foreign ones point into the catalog.
 */
/** A value of the code in a text field that does not look like one (`importantText`, `etagExample`): it is Scala */
const isCodeValue = (f: Field, example: string): boolean =>
  (f.type === 'String' || f.type === 'Iban') && !f.enumCase && !/^\s*=/.test(example) && !looksLikeScala(example, 'example');

export class Converter {
  readonly types: TypeDef[] = [];
  readonly unresolved = new Set<string>();
  /** what the import has to say about what was recognized, e.g. recognized shared fields */
  readonly notes: string[] = [];
  private readonly ids = new Map<string, string>();

  constructor(
    private readonly domain: DomainType[], private readonly pkg: string, private readonly model: Model | null,
    /** Objects that are an interaction in the process — their In/Out stay **one** type, `Objekt.In` */
    private readonly interactionOwners: Set<string> = new Set(),
    /** the process object itself (`OrderCard`) — what is in it belongs to the specification */
    private readonly processOwner?: string,
    /**
     * Which classes are its own - instead of all of the package: a service orchestration shares the
     * schema of its API with the services of it, so only the classes the spec has as its own
     */
    private readonly ownOnly?: (t: DomainType) => boolean,
  ) {}

  /** Does the type belong to the project of the process (same package root)? */
  private own(t: DomainType): boolean {
    return inProject(t, this.pkg);
  }

  /**
   * A class **of this process** — only it gets into the data model: free-standing
   * in the package or directly in the process object (`OrderCard.CustomProcessStatus`).
   * Classes of other processes of the project and those that live in another
   * object (`ResolveTimerDueDateWithOverwrite.DueDateSpec`) already
   * exist: they are referenced (otherwise the export would write them again).
   */
  private ownProcess(t: DomainType): boolean {
    if (this.ownOnly) return this.ownOnly(t);
    // in the companion of an own class (`object Docs:` ⏎ `object \`Contract-A\`:`): as own as it
    const host = this.hostOf(t);
    if (host) return this.ownProcess(host);
    const inProcessObject = !!t.owner && t.owner === this.processOwner;
    return (!t.owner || inProcessObject) && (t.pkg === this.pkg || t.pkg.startsWith(`${this.pkg}.`));
  }

  /**
   * The class whose companion holds `t` (`Docs` for `Docs.\`Contract-A\`.Data`) —
   * a class or enum free in the same package; not the process object, not an interaction object.
   */
  private hostOf(t: DomainType): DomainType | undefined {
    if (!t.owner || t.owner === this.processOwner || this.interactionOwners.has(t.owner)) return undefined;
    return this.hosts().get(`${t.pkg}|${t.owner}`);
  }
  /** the classes free in their package, by package and name - built once (see hostOf); `domain` is fixed for a converter's life */
  private hostIndex?: Map<string, DomainType>;
  private hosts(): Map<string, DomainType> {
    if (!this.hostIndex) {
      this.hostIndex = new Map();
      for (const h of this.domain) {
        const key = `${h.pkg}|${h.name}`;
        if (!h.owner && (h.kind === 'case' || h.kind === 'enum') && !this.hostIndex.has(key)) this.hostIndex.set(key, h);
      }
    }
    return this.hostIndex;
  }

  /**
   * A type via the imports of its file: `LoadPoas.Out` with
   * `import acme.vollmacht.domain.loadPoas.v1.LoadPoas` (or a rename `… as X`) — first the
   * explicit ones, then those with `*`; a relative import (`schema.*`) also
   * from the package.
   */
  viaImports(base: string, pkg: string, imports: string[] | undefined): DomainType | null {
    if (!imports?.length) return null;
    const head = base.split('.')[0];
    const rest = base.slice(head.length);
    const index = catalogIndex(this.model?.domainTypes);
    const lookup = (id: string) => this.domain.find(t => t.id === id) ?? index.byId.get(id) ?? null;
    const at = (path: string) => lookup(path) ?? lookup(`${pkg}.${path}`);
    for (const imp of imports) if (importName(imp) === head) { const t = at(`${importedPath(imp)}${rest}`); if (t) return t; }
    for (const imp of imports) if (imp.endsWith('.*')) { const t = at(`${imp.slice(0, -2)}.${base}`); if (t) return t; }
    return null;
  }

  /**
   * A name in the target of `alias` (`Rs` in `type Maybe = Rs | Long`) → the target of that alias,
   * as Scala sees it from there: in the object of the alias first (`SendEvent.In.Rs`), then outwards.
   */
  private aliasTarget(alias: DomainType): (name: string) => string | undefined {
    const scopes = alias.name.split('.').slice(0, -1);
    return name => {
      for (let n = scopes.length; n >= 0; n--) {
        const full = [...scopes.slice(0, n), name].join('.');
        const hit = this.domain.find(t => t.kind === 'alias' && t.pkg === alias.pkg && t.name === full);
        if (hit?.target) return hit.target;
      }
      return undefined;
    };
  }

  /** Type of a field: base type without Option/Seq → field type of the specification. */
  fieldType(base: string, pkg: string, depth = 0, scope?: string, imports?: string[]): { type: string; constraint?: string; enumCase?: string; bareCase?: boolean; noneAlias?: string; alias?: { name: string; importPath: string } } {
    if (isScalar(base)) return { type: base };
    if (depth > 8) return { type: base };
    // `MockedServiceResponse[GetX.Out]` — a wrapper from Orchescala (the mock of a
    // service): it stays as a Scala type; the inner part is resolved and reported
    const wrapped = /^(MockedServiceResponse)\[(.+)\]$/.exec(base);
    if (wrapped) {
      this.fieldType(typeShape(wrapped[2]).base, pkg, depth + 1, scope, imports);
      return { type: base };
    }
    // What the file imports explicitly applies — even if the own project
    // has a class of the same name (`LoadPoas` from vollmacht, not from product).
    // Only for classes of other packages; in the same object the own one comes first.
    const inObject = scope ? this.domain.find(t => t.id === `${pkg}.${scope}.${base}`) : undefined;
    // `import MasterData.*` — a case of an ADT enum named without it (`master: Create`): the field
    // points to the enum and names the case, as `MasterData.Create` does
    if (!inObject && !base.includes('.')) {
      for (const imp of imports ?? []) {
        if (!/(^|\.)[A-Z]\w*\.\*$/.test(imp)) continue;
        const enumName = imp.slice(0, -2).split('.').pop()!;
        // the enum by its full path, in the package of the file or in one the file imports (`….schema.*`)
        const en = this.domain.find(t => t.kind === 'enum' && t.name === enumName
          && (t.id === imp.slice(0, -2) || t.pkg === pkg || (imports ?? []).includes(`${t.pkg}.*`)))
          ?? resolveType(enumName, this.model, pkg);
        if (en?.kind === 'enum' && enumHasCase(en, base)) {
          const type = this.domain.includes(en) && this.ownProcess(en) ? this.convert(en, {}) : domainRef(en.id);
          return { type, enumCase: base, bareCase: true };
        }
      }
    }
    const imported = inObject ? null : this.viaImports(base, pkg, imports);
    if (imported && imported.pkg !== this.pkg && imported.kind !== 'alias') {
      return { type: this.domain.includes(imported) && this.ownProcess(imported) ? this.convert(imported, {}) : domainRef(imported.id) };
    }
    // `CustomDocContents.\`QI-Deklaration\`` — a variant of an ADT enum:
    // the field points to the enum and names the case
    const split = splitEnumCase(base);
    if (split && !/\.(In|Out)$/.test(base)) {
      const en = (scope ? this.domain.find(t => t.id === `${pkg}.${scope}.${split.base}`) : undefined)
        ?? this.domain.find(t => t.id === `${pkg}.${split.base}`)
        ?? this.domain.find(t => this.own(t) && t.name === split.base)
        ?? resolveType(split.base, this.model, pkg);
      if (en && enumHasCase(en, split.enumCase)) {
        const type = this.domain.includes(en) && this.ownProcess(en) ? this.convert(en, {}) : domainRef(en.id);
        return { type, enumCase: split.enumCase };
      }
    }
    // in the project: the same object first (`OrderCard.CustomProcessStatus` for a
    // field of `OrderCard.Out` — not the one with the same name in another object),
    // then the same package, then the project root — there a free-standing type
    // before a nested one
    const own = (scope ? this.domain.find(t => t.id === `${pkg}.${scope}.${base}`) : undefined)
      ?? this.domain.find(t => t.id === `${pkg}.${base}`)
      // an alias the file imports (`import ….v1.schema.*`): that one - not one of the same name
      // somewhere else in the project
      ?? (imported?.kind === 'alias' && this.domain.includes(imported) ? imported : undefined)
      ?? this.domain.find(t => this.own(t) && t.name === base)
      ?? this.domain.find(t => this.own(t) && t.name.endsWith(`.${base}`));
    if (own) {
      if (own.kind === 'alias') {
        if (!own.target) { this.unresolved.add(base); return { type: base }; }
        // `type ReceivingSystems = Option[String] | Seq[X]` — a union type has no
        // counterpart in the app: the field keeps the alias (fully qualified, the export takes it over verbatim)
        if (isCompoundType(own.target)) {
          // without an object the name is not a Scala path that resolves without an import — report
          if (!own.owner) { this.unresolved.add(base); return { type: base }; }
          return unionAllowsNone(own.target, this.aliasTarget(own)) ? { type: own.name, noneAlias: own.name } : { type: own.name };
        }
        const shape = typeShape(own.target);
        const { alias: _, ...inner } = this.fieldType(shape.base, own.pkg, depth + 1);
        const resolved = shape.constraint ? { ...inner, constraint: inner.constraint ?? shape.constraint } : inner;
        // an alias of a simple type (`type InvestmentObjective = Int :| any.In[(1, 3, 5)]`): the field
        // keeps its name too, as written — the export writes the alias again, not what it resolves to
        // - the same for an alias of a class (`type PersonCreateUpdate = PersonRead`)
        const plain = !resolved.enumCase && !resolved.noneAlias && !shape.optional && !shape.collection && !shape.map;
        return plain ? { ...resolved, alias: { name: base, importPath: own.importPath } } : resolved;
      }
      if (own.kind === 'member' && !own.fields?.length) { this.unresolved.add(base); return { type: base }; }
      // `MergeContractsForCAM.In` as a field type: the In/Out of an object. If
      // the object is an interaction of this process, it is the same type as
      // there — with its full name. Otherwise it belongs to a foreign object (DMN,
      // service) and points into the catalog if that knows it.
      if (own.owner && /\.(In|Out)$/.test(own.name)) {
        if (this.interactionOwners.has(own.owner)) return { type: this.convert(own, {}, own.name) };
        const ext = resolveType(base, this.model, pkg);
        if (ext) return { type: domainRef(ext.id) };
        this.unresolved.add(base);
        return { type: base };
      }
      // a class of another process or in an object: already exists
      if (!this.ownProcess(own)) return { type: domainRef(own.id) };
      return { type: this.convert(own, {}) };
    }
    // foreign project: the catalog may know it
    const ext = resolveType(base, this.model, pkg);
    if (ext) return { type: domainRef(ext.id) };
    this.unresolved.add(base);
    return { type: base };
  }

  /** Create a domain type as an own type (exactly once per domain type). */
  convert(dom: DomainType, flags: Partial<TypeDef>, copyAs?: string): string {
    const memo = copyAs ? `${dom.id}→${copyAs}` : dom.id;
    const known = this.ids.get(memo);
    if (known) {
      // already there (e.g. as a field type) — the role is added afterwards
      const existing = this.types.find(t => t.id === known);
      if (existing) Object.assign(existing, flags);
      return known;
    }
    const id = uid('t');
    this.ids.set(memo, id);
    // a class in the companion of an own class keeps its Scala path (`Docs.\`Contract-A\`.Data`):
    // that is its name in the data model, and the export writes it there again (see nestedIn in scala.ts)
    const host = copyAs ? undefined : this.hostOf(dom);
    const name = copyAs ?? (dom.owner && !host ? dom.name.slice(dom.owner.length + 1) : dom.name);
    const t: TypeDef = {
      id,
      name,
      kind: dom.kind === 'enum' ? 'enum' : 'case',
      status: 'implemented',
      ...(dom.descr ? { description: dom.descr } : {}),
      ...(dom.descr && dom.descrAnnotation ? { descriptionAnnotation: true } : {}),
      ...(dom.exampleOrder?.length ? { exampleOrder: dom.exampleOrder } : {}),
      ...(dom.examplePositional ? { examplePositional: dom.examplePositional } : {}),
      ...(dom.classClause ? { classClause: dom.classClause } : {}),
      ...(dom.classBody ? { classBody: dom.classBody } : {}),
      // a type in the process object (not its In/Out/InitIn/InConfig) stays there on export
      ...(dom.owner && dom.owner === this.processOwner && !/^(In|Out|InitIn|InConfig)$/.test(name) ? { inProcessObject: true } : {}),
      // where from — then it counts as a class of the process, even against an older catalog
      domainId: dom.id,
      // the example as own code of the class - the export writes it back
      ...(dom.exampleCode ? { exampleCode: dom.exampleCode } : {}),
      ...(dom.exampleMinimalCode ? { exampleMinimalCode: dom.exampleMinimalCode } : {}),
      ...(dom.kind === 'enum' && dom.discriminator ? { discriminator: dom.discriminator } : {}),
      ...(dom.kind === 'enum' && dom.caseBy ? { caseBy: dom.caseBy } : {}),
      ...(dom.codecArg ? { codecArg: dom.codecArg } : {}),
      ...(dom.ownCodec ? { ownCodec: true } : {}),
      ...(dom.codecCode ? { codecCode: dom.codecCode } : {}),
      ...(dom.kind !== 'enum' && dom.minimals ? { minimals: dom.minimals } : {}),
      ...(dom.kind !== 'enum' && dom.minimalKeeps ? { minimalKeeps: dom.minimalKeeps } : {}),
      ...(dom.kind !== 'enum' && dom.minimalFull ? { minimalFull: true } : {}),
      ...flags,
    };
    this.types.push(t); // before the fields — against cycles
    // the class it lives in belongs to the data model too — the export writes it into that one
    if (host && this.ownProcess(host)) this.convert(host, {});
    const toFields = (ps: DomainField[] | undefined, pkg: string): Field[] =>
      // `InConfig` is an implementation detail — neither as a type nor as a field
      (ps ?? []).filter(p => !/^InConfig$|\.InConfig$/.test(typeShape(p.type).base)).map(p => {
        const shape = typeShape(p.type);
        const ft = this.fieldType(shape.base, pkg, 0, dom.owner, dom.imports);
        const f: Field = { id: uid('f'), name: p.name, type: ft.type };
        if (shape.optional) f.optional = true;
        if (shape.collection) f.collection = true;
        if (shape.map) f.map = true;
        if (ft.enumCase) f.enumCase = ft.enumCase;
        if (ft.enumCase && ft.bareCase) f.enumCaseBare = true;
        // a union alias that can be None — not in a Seq or Map, an Option is optional anyway
        if (ft.noneAlias && !shape.optional && !shape.collection && !shape.map) f.noneAlias = ft.noneAlias;
        const constraint = shape.constraint ?? ft.constraint;
        if (constraint) f.constraint = constraint;
        if (shape.listConstraint) f.listConstraint = shape.listConstraint;
        // not with a refinement of its own on top (`Id :| MinLength[3]`) — that is not the alias any more
        if (ft.alias && !shape.constraint) f.typeAlias = { ...ft.alias, of: typeAliasKey(f) };
        // a default only where one is used (InConfig, InitIn, an optional field of the process
        // input) - elsewhere it is the example value the class lacks (no `example` yet)
        const dflt = p.default && p.default !== 'None' && !isFixedCaseDefault(f.enumCase, p.default) ? p.default : undefined;
        const asExample = dflt && !defaultIsUsed(t, f) ? dflt : undefined;
        if (dflt && !asExample) f.default = dflt;
        // the InConfig is the configuration: its values are defaults - also when the class keeps
        // them in its `example` (`defaultConfig = InConfig.example`)
        const configValue = p.example?.trim();
        if (!dflt && t.inConfig && configValue && configValue !== 'None') f.default = configValue;
        if (p.description) f.description = p.description;
        if (p.descriptionExpr) {
          f.descriptionExpr = p.descriptionExpr;
          // the objects in it need their imports — as they are in the file
          const imports = importsForExpression(p.descriptionExpr, dom.imports);
          if (imports.length) f.descriptionImports = imports;
        }
        // the InConfig has no example - its values are the defaults (see above)
        const alias = { alias: !!f.typeAlias };
        const example = t.inConfig ? undefined : exampleOf(p, alias) ?? (asExample ? exampleOf({ type: p.type, example: asExample }, alias) : undefined);
        if (example) f.example = example;
        // a value of the code in a text field that does not look like one (`importantText`): it is Scala
        if (example && isCodeValue(f, example)) f.exampleScala = example;
        if (example && isWholeExampleOf({ type: p.type, example: p.example ?? asExample })) f.exampleWhole = true;
        // the example values (`defaultValidUntil`) with the imports of their file — which one
        // applies is decided by the file, not the catalog
        // - and the objects it names (`NeoValueWrapper.exampleDate`)
        const named = [...(example?.match(/\bdefault[A-Z]\w*/g) ?? []), ...[...(example ?? '').matchAll(/\b([A-Z]\w*)\./g)].map(m => m[1])];
        const exampleImports = (dom.imports ?? []).filter(i => named.some(n => n === importName(i)));
        if (exampleImports.length) f.exampleImports = exampleImports;
        return f;
      });
    if (dom.kind === 'enum') {
      // Shared fields (`def x: T` in the body) — they appear again in every
      // case; only the specific ones stay there
      const common = toFields(dom.fields, dom.pkg);
      // the `def` has a value: only the cases that set it have the field
      for (const f of common) {
        const value = dom.fields?.find(p => p.name === f.name)?.defValue;
        if (value) f.defValue = value;
      }
      // a `def` has neither description nor example — they are in the
      // cases (`@description(clientKeyDescr)`, `example`); those of the first apply
      const inCases = (dom.cases ?? []).flatMap(c => c.fields ?? []);
      for (const f of common) {
        const described = inCases.find(p => p.name === f.name && p.description);
        if (!f.description && described) {
          f.describedInCases = true;
          f.description = described.description;
          if (described.descriptionExpr) f.descriptionExpr = described.descriptionExpr;
        }
        const withExample = inCases.find(p => p.name === f.name && p.example);
        const example = withExample && exampleOf(withExample, { alias: !!f.typeAlias });
        if (!f.example && example) {
          f.example = example;
          if (isCodeValue(f, example)) f.exampleScala = example;
          if (isWholeExampleOf(withExample)) f.exampleWhole = true;
        }
      }
      const commonNames = new Set(common.map(f => f.name));
      const cases = new Map((dom.cases ?? []).map(c => [c.name, c.fields]));
      const perCase = (dom.values ?? []).map(v => ({
        name: v, fields: toFields((cases.get(v) ?? []).filter(p => !commonNames.has(p.name)), dom.pkg),
        // the order in the code — the export writes the parameters that way again
        order: (cases.get(v) ?? []).map(p => p.name),
        // the values the case fixes (`clientSegment: Int = 10`) - also of a shared field
        // not of a case without an example of its own: its defaults are the example data (see `EnumValue.defaults`)
        defaults: dom.cases?.find(c => c.name === v)?.defaultsAsExample ? {}
          : Object.fromEntries((cases.get(v) ?? []).filter(p => p.default?.trim()).map(p => [p.name, p.default!.trim()])),
        // a shared field the case types with one case of its ADT (`master: MasterData.Create`)
        narrowed: Object.fromEntries((cases.get(v) ?? []).flatMap(p => {
          const shared = common.find(f => f.name === p.name);
          if (!shared || shared.enumCase) return [];
          const ft = this.fieldType(typeShape(p.type).base, dom.pkg, 0, dom.owner, dom.imports);
          return ft.enumCase && ft.type === shared.type ? [[p.name, { enumCase: ft.enumCase, ...(ft.bareCase ? { bare: true } : {}) }]] : [];
        })),
      }));
      // What appears in **all** cases with the same name and the same type is
      // shared as well — even if the domain does not declare it as `def`
      const split = shareCaseFields(common, perCase);
      const shared = split.shared;
      // not a `def` in the code: none in the export either - what describes it stays in the cases
      for (const f of shared) { f.noDef = true; f.describedInCases = true; }
      if (shared.length) {
        this.notes.push(`${name}: ${shared.length} gemeinsame Feld${shared.length === 1 ? '' : 'er'} erkannt (${shared.map(f => f.name).join(', ')}) — stehen in jedem Fall gleich.`);
      }
      if (split.fields.length) t.fields = split.fields;
      // a shared field has one example - that of the first case; where a case sets another value
      // (`clientSegment = 15`), the case keeps it
      const sharedNames = new Set(split.fields.map(f => f.name));
      const firstExample = (field: string) => (dom.cases ?? []).flatMap(c => c.fields ?? []).find(p => p.name === field && p.example)?.example;
      const ownExamples = (v: string): Record<string, string> => Object.fromEntries((cases.get(v) ?? [])
        // not the value the case fixes - that is no example
        .filter(p => sharedNames.has(p.name) && p.example?.trim() && (p.exampleSet || (p.example !== p.default && p.example !== firstExample(p.name))))
        .map(p => [p.name, p.example!.trim()]));
      const minimalsOf = (v: string) => dom.cases?.find(c => c.name === v)?.minimals;
      // a shared field the code describes per case: what a case says differently
      const ownDescriptions = (v: string) => Object.fromEntries(split.fields.filter(f => f.describedInCases).flatMap(f => {
        const p = cases.get(v)?.find(x => x.name === f.name);
        if (!p || ((p.description ?? '') === (f.description ?? '') && (p.descriptionExpr ?? '') === (f.descriptionExpr ?? ''))) return [];
        return [[f.name, { ...(p.description ? { description: p.description } : {}), ...(p.descriptionExpr ? { descriptionExpr: p.descriptionExpr } : {}) }]];
      }));
      t.values = split.cases.map(c => ({
        name: c.name,
        ...(dom.cases?.find(x => x.name === c.name)?.description ? { description: dom.cases.find(x => x.name === c.name)!.description } : {}),
        ...(c.fields.length ? { fields: c.fields } : {}),
        ...(c.order.length ? { order: c.order } : {}),
        ...(Object.keys(c.defaults).length ? { defaults: c.defaults } : {}),
        ...(Object.keys(c.narrowed).length ? { narrowed: c.narrowed } : {}),
        ...(Object.keys(ownDescriptions(c.name)).length ? { descriptions: ownDescriptions(c.name) } : {}),
        ...(Object.keys(ownExamples(c.name)).length ? { examples: ownExamples(c.name) } : {}),
        ...(minimalsOf(c.name) ? { minimals: minimalsOf(c.name) } : {}),
        ...(dom.cases?.find(x => x.name === c.name)?.minimalKeeps ? { minimalKeeps: dom.cases.find(x => x.name === c.name)!.minimalKeeps } : {}),
        ...(dom.cases?.find(x => x.name === c.name)?.minimalFull ? { minimalFull: true } : {}),
        ...(dom.cases?.find(x => x.name === c.name)?.exampleBare ? { exampleBare: true } : {}),
        ...(dom.cases?.find(x => x.name === c.name)?.codec ? { codec: dom.cases.find(x => x.name === c.name)!.codec } : {}),
        ...(dom.cases?.find(x => x.name === c.name)?.exampleOrder ? { exampleOrder: dom.cases.find(x => x.name === c.name)!.exampleOrder } : {}),
        ...(dom.cases?.find(x => x.name === c.name)?.emptyParams ? { emptyParams: true } : {}),
        ...(dom.cases?.find(x => x.name === c.name)?.examplePositional ? { examplePositional: dom.cases.find(x => x.name === c.name)!.examplePositional } : {}),
        ...(dom.cases?.find(x => x.name === c.name)?.noMinimal ? { noMinimal: true } : {}),
      }));
    } else {
      t.fields = toFields(dom.fields, dom.pkg);
    }
    return id;
  }
}

/**
 * Classes of the data model that do not (yet) exist in the domain — neither in the
 * `schema` nor in the process object nor anywhere else. New, or the import is missing.
 * Only if the domain knows the process (otherwise everything would be «neu»).
 */
export function classesNotInDomain(spec: ProcessSpec, model: Model | null): string[] {
  const domain = model?.domainTypes ?? [];
  if (!domain.some(d => d.processName === spec.processId)) return [];
  const ownPkg = packageOf(spec, model);
  return (spec.types ?? [])
    .filter(t => !t.root && !t.processOut && !t.initIn && !t.inConfig && !t.interactionId && t.name?.trim())
    .filter(t => !referencedClass(t, model, ownPkg).type)
    .filter(t => !domain.some(d => (d.kind === 'case' || d.kind === 'enum' || d.kind === 'alias')
      && (d.name === t.name || d.name.endsWith(`.${t.name}`))))
    .map(t => t.name);
}

/**
 * Remove classes that already exist in the domain (see `referencedClass`) from the
 * data model: older imports copied in classes of other processes and
 * ones from an object. The fields then point to the catalog
 * entry (`dom:`), the copy is dropped — otherwise the export would create it again.
 */
export function referenceExistingClasses(spec: ProcessSpec, model: Model | null): { spec: ProcessSpec; moved: string[] } {
  const ownPkg = packageOf(spec, model);
  const refs = new Map<string, DomainType>();
  for (const t of spec.types ?? []) {
    const ref = referencedClass(t, model, ownPkg).type;
    if (ref) refs.set(t.id, ref);
  }
  if (!refs.size) return { spec, moved: [] };
  const relink = (fs: Field[]) => fs.map(f => (refs.has(f.type) ? { ...f, type: domainRef(refs.get(f.type)!.id) } : f));
  const types = (spec.types ?? []).filter(t => !refs.has(t.id)).map(t => ({
    ...t,
    ...(t.fields ? { fields: relink(t.fields) } : {}),
    ...(t.values ? { values: t.values.map(v => (v.fields ? { ...v, fields: relink(v.fields) } : v)) } : {}),
  }));
  const moved = (spec.types ?? []).filter(t => refs.has(t.id)).map(t => `${t.name} → ${refs.get(t.id)!.pkg}`);
  return { spec: { ...spec, types }, moved };
}

// ── Enrich the specification ─────────────────────────────────────────────────

export interface Enriched {
  spec: ProcessSpec;
  /** Domain object of the process */
  object: string;
  /** mapped interactions (object names) */
  matched: string[];
  /** Interaction objects of the package without a matching step */
  unmatched: string[];
  /** Type names that neither the project nor the catalog knows */
  unresolved: string[];
  warnings: string[];
  /** Notes that need no action, e.g. recognized shared fields */
  notes: string[];
  /** Steps without a domain object — prepared as an interaction in draft, with In/Out */
  prepared: string[];
}

/**
 * Steps that need an interaction the domain does not know:
 * user tasks, own workers, signals, messages without an object. They
 * are **prepared** — interaction in draft, `In` and `Out` as
 * classes with the fields from the catalog, otherwise from the mappings of the
 * step — so that the domain can be created from them instead of the other way round.
 */
export function prepareInteractions(spec0: ProcessSpec, model: Model | null): { spec: ProcessSpec; prepared: string[] } {
  // an interaction prepared earlier at a pattern step is dropped (see wiringSteps)
  const spec = withoutWiringInteractions(spec0);
  const offen = missingInteractions(spec, model);
  if (!offen.length) return { spec, prepared: [] };
  const types = [...(spec.types ?? [])];
  const interactions = [...(spec.interactions ?? [])];
  const prepared: string[] = [];
  // The same object at two places in the flow (a signal that is thrown
  // twice) is **one** object: the second place shares the classes
  const byName = new Map<string, Interaction>(interactions.map(i => [i.name, i]));
  for (const s of offen) {
    const ia: Interaction = { ...withOrigin(toInteraction(s), model, packageOf(spec, model)), status: 'draft' };
    const twin = byName.get(ia.name);
    if (twin) {
      if (twin.inTypeId) ia.inTypeId = twin.inTypeId;
      if (twin.outTypeId) ia.outTypeId = twin.outTypeId;
      interactions.push(ia);
      continue;
    }
    const entry = catalogEntry(s.step, model);
    // without a field (neither in the catalog nor in the mappings of the step) no class: the
    // export writes `NoInput` / `NoOutput`, as the domain does - not a class with an empty field
    if (INTERACTION_META[s.kind].hasIn) {
      const inT = memberFromStep(ia, 'In', s.step, entry, model, packageOf(spec, model));
      if (hasMembers(inT)) { types.push(inT); ia.inTypeId = inT.id; }
    }
    if (INTERACTION_META[s.kind].hasOut) {
      const outT = memberFromStep(ia, 'Out', s.step, entry, model, packageOf(spec, model));
      if (hasMembers(outT)) { types.push(outT); ia.outTypeId = outT.id; }
    }
    interactions.push(ia);
    byName.set(ia.name, ia);
    prepared.push(`${ia.name} (${INTERACTION_META[s.kind].label} «${s.step.name}»)`);
  }
  return { spec: { ...spec, types, interactions }, prepared };
}

/** A class with something in it: a named field or a case. */
const hasMembers = (t: TypeDef) => (t.fields ?? []).some(f => f.name.trim()) || (t.values ?? []).some(v => v.name.trim());

/** `In`/`Out` of a prepared interaction: catalog, otherwise the mappings of the step, otherwise empty. */
function memberFromStep(ia: Interaction, member: 'In' | 'Out', step: Step, entry: ReturnType<typeof catalogEntry>, model: Model | null, ownPkg: string): TypeDef {
  const t = createMemberType(ia, member, entry, model, ownPkg);
  if (!(t.fields ?? []).some(f => f.name)) {
    const maps = (member === 'In' ? step.inputs : step.outputs) ?? [];
    const fields: Field[] = maps.filter(m => !m.disabled && m.name.trim()).map(m => ({
      id: uid('f'), name: m.name.trim(), type: 'String', ...(m.description ? { description: m.description } : {}),
    }));
    if (fields.length) t.fields = fields;
  }
  return {
    ...t,
    status: 'draft',
    description: `Vorbereitet beim Import — in der Domain gibt es «${ia.name}» noch nicht. Felder und Typen prüfen.`,
  };
}

const DSL_KIND: Record<string, InteractionKind> = {
  UserTask: 'userTask', CustomTask: 'customTask', SignalEvent: 'signal', MessageEvent: 'message', Decision: 'decision',
};

/**
 * Kind of a domain object. An older catalog does not know the DSL — then
 * topic and name suffix (`…UT`, `…SE`, `…ME`) reveal what it is.
 */
function objectKind(t: DomainType): InteractionKind | null {
  if (t.dsl) return DSL_KIND[t.dsl] ?? null;
  if (t.topicName) return 'customTask';
  if (t.keyName === 'decisionId') return 'decision';
  if (/UT$/.test(t.owner ?? '')) return 'userTask';
  if (/SE$/.test(t.owner ?? '')) return 'signal';
  if (/ME$/.test(t.owner ?? '')) return 'message';
  return null;
}

/**
 * The fixed start of a signal or message name - up to its first dynamic part: `${…}` (JUEL,
 * Scala), `{…}` (Orchescala placeholder) or, in a FEEL expression (`="cancel-" + string(…)`),
 * its leading string literal. So `cancel-${SignalEvent.Dynamic_ProcessInstance}` of the domain
 * finds the signal on C7 and on C8.
 */
export function fixedStart(name: string): string {
  const t = name.trim();
  // (the literal as text - `\"` is `"`)
  if (t.startsWith('=')) return (/^=\s*"((?:[^"\\]|\\.)*)"/.exec(t)?.[1] ?? '').replace(/\\(.)/g, '$1');
  // (`${…}` JUEL / Scala, `#{…}` JUEL deferred, `{…}` Orchescala placeholder)
  return t.split(/[$#]?\{/)[0];
}

/** Has the name no dynamic part - is it all fixed text (a FEEL name: a single string literal)? */
export function isFixed(name: string): boolean {
  const t = name.trim();
  if (t.startsWith('=')) return /^=\s*"(?:[^"\\]|\\.)*"\s*$/.test(t);
  return !t.includes('{');
}

/**
 * A service orchestration (a process in service mode) with its classes from the domain: its
 * CustomTask object - found by its `topicName` - gives the In and the Out, and the classes of its
 * `schema` belong to it. The flow and the steps stay (the worker is read apart, see workerSync.ts).
 * `null` if the domain does not have the object.
 */
export function enrichServiceSpec(spec: ProcessSpec, domain: DomainType[], model: Model | null, topic: string): Enriched | null {
  const object = domain.find(t => t.topicName === topic && t.owner);
  if (!object) return null;
  const owner = object.owner!;
  const pkg = object.pkg;
  const interactionOwners = new Set(domain.filter(t => t.owner && objectKind(t)).map(t => t.owner!));
  // its own classes: those the spec has as its own (by name) - the others are of the API's services
  const ownNames = new Set((spec.types ?? []).filter(t => !t.root && !t.processOut && !t.interactionId).map(t => t.name));
  const ownOnly = (t: DomainType) => !t.owner && ownNames.has(t.name);
  const conv = new Converter(domain, pkg, model, interactionOwners, owner, ownOnly);
  const member = (name: string) => domain.find(t => t.id === `${pkg}.${owner}.${name}`) ?? null;
  const inT = member('In');
  if (inT && (inT.kind === 'case' || inT.kind === 'enum')) conv.convert(inT, { root: true }, 'In');
  const outT = member('Out');
  if (outT && (outT.kind === 'case' || outT.kind === 'enum')) conv.convert(outT, { processOut: true }, 'Out');
  for (const d of domain) {
    if (ownOnly(d) && d.pkg === `${pkg}.schema` && (d.kind === 'case' || d.kind === 'enum')) conv.convert(d, {});
  }
  return {
    spec: { ...spec, ...(object.ownerDescr && !spec.description ? { description: object.ownerDescr } : {}), types: conv.types },
    object: owner, matched: [], unmatched: [], unresolved: [...conv.unresolved].sort(), warnings: [], notes: conv.notes, prepared: [],
  };
}

/**
 * Complete a specification read from the BPMN with data model and interactions
 * from the domain. `null` if the domain does not know the process.
 */
export function enrichSpec(spec: ProcessSpec, domain: DomainType[], model: Model | null): Enriched | null {
  const warnings: string[] = [];
  const procType = domain.find(t => t.processName === spec.processId && t.owner);
  if (!procType) return null;
  const owner = procType.owner!;
  const pkg = procType.pkg;
  // Objects with an interaction kind — their In/Out stay a type with full name
  const interactionOwners = new Set(domain.filter(t => t.owner && objectKind(t)).map(t => t.owner!));
  const conv = new Converter(domain, pkg, model, interactionOwners, owner);
  const member = (obj: string, name: string) => domain.find(t => t.id === `${pkg}.${obj}.${name}`) ?? null;

  // Process: In · InitIn · Out · InConfig
  const inT = member(owner, 'In');
  if (inT && (inT.kind === 'case' || inT.kind === 'enum')) conv.convert(inT, { root: true }, 'In');
  const initT = member(owner, 'InitIn');
  if (initT?.kind === 'case') conv.convert(initT, { initIn: true }, 'InitIn');
  // the InConfig as it is in the domain — with the mocks and the
  // settings of the loops; the generator only adds what it lacks
  // (own fields of the same name come first)
  const cfgT = member(owner, 'InConfig');
  if (cfgT?.kind === 'case' && cfgT.fields?.length) conv.convert(cfgT, { inConfig: true }, 'InConfig');
  const outT = member(owner, 'Out');
  if (outT && (outT.kind === 'case' || outT.kind === 'enum')) conv.convert(outT, { processOut: true }, 'Out');

  // The classes in the `schema` package of the process always belong to it — even those
  // that In and Out do not need (yet)
  for (const d of domain) {
    if (!d.owner && d.pkg === `${pkg}.schema` && (d.kind === 'case' || d.kind === 'enum')) conv.convert(d, {});
  }

  // Interactions: the objects with an interaction kind — those of the own package
  // first, so that they win on equal names
  const objects = [...new Map(domain
    .filter(t => t.owner && objectKind(t))
    .sort((a, b) => Number(b.pkg === pkg) - Number(a.pkg === pkg))
    .map(t => [`${t.pkg}.${t.owner!}`, t])).values()];
  const interactions: Interaction[] = [];
  const matched: string[] = [];
  const processId = spec.processId ?? '';
  const startId = spec.steps.find(s => s.kind === 'start')?.id;
  /** in the package of the process or below — like `ownProcess` of the Converter */
  const inProcessPkg = (o: DomainType) => o.pkg === pkg || o.pkg.startsWith(`${pkg}.`);

  /** `type In = OrderCardUT.In`: resolved once all interactions are there — see below */
  const aliases: Array<{ iaId: string; member: 'In' | 'Out'; target: DomainType; copyId: string }> = [];
  /**
   * A message or signal whose In class has a name of its own (`case class Input` ⏎
   * `messageEvent(Input())`): the one class of the object - with its name (`inName`).
   */
  const ownIn = (o: DomainType): DomainType | undefined => {
    const k = objectKind(o);
    if (k !== 'message' && k !== 'signal') return undefined;
    const own = domain.filter(x => x.pkg === o.pkg && x.owner === o.owner && (x.kind === 'case' || x.kind === 'enum')
      && x.name.split('.').length === 2 && x.name !== `${o.owner}.Out`);
    return own.length === 1 ? own[0] : own.find(x => x.name === `${o.owner}.Input`);
  };
  const inNames = new Map<string, string>();
  /**
   * `valueField`: a decision's Out may be a simple value (`type Out = Boolean` with `singleEntry` /
   * `collectEntries`) - then it becomes the Out with exactly one field of that name, its type the
   * value (as the app models it, see dmnValueField in scala.ts; the export writes the alias again)
   */
  const memberType = (o: DomainType, name: 'In' | 'Out', iaId: string, valueField?: string): string | undefined => {
    const found = domain.find(x => x.id === `${o.pkg}.${o.owner}.${name}`);
    const other = name === 'In' && (!found || found.kind === 'member') ? ownIn(o) : undefined;
    if (other) {
      inNames.set(iaId, other.name.slice(o.owner!.length + 1));
      return conv.convert(other, { interactionId: iaId }, `${o.owner}.${name}`);
    }
    const t = found;
    if (!t) return undefined;
    if (t.kind === 'case' || t.kind === 'enum') return conv.convert(t, { interactionId: iaId }, `${o.owner}.${name}`);
    if (t.kind === 'alias' && t.target && t.target !== 'NoInput' && t.target !== 'NoOutput') {
      // `type In = AdjustOrderUT.In` — the same fields under its own name. The target as
      // Scala sees it: in the same object (`type Out = In`), via the imports of the file
      // (also a rename), in the package, then by name
      const target = domain.find(x => x.id === `${o.pkg}.${o.owner}.${t.target}`)
        ?? conv.viaImports(t.target, o.pkg, t.imports)
        ?? domain.find(x => x.id === `${o.pkg}.${t.target}` || x.id === `${pkg}.${t.target}`)
        ?? domain.find(x => x.name === t.target);
      if (target && (target.kind === 'case' || target.kind === 'enum')) {
        const copyId = conv.convert(target, { interactionId: iaId, description: `= ${t.target}` }, `${o.owner}.${name}`);
        aliases.push({ iaId, member: name, target, copyId });
        return copyId;
      }
      if (valueField && !target) {
        const value: DomainType = { ...t, kind: 'case', fields: [{ name: valueField, type: t.target }] };
        return conv.convert(value, { interactionId: iaId }, `${o.owner}.${name}`);
      }
      warnings.push(`${o.owner}.${name} = ${t.target}: Ziel nicht gefunden.`);
    }
    return undefined;
  };

  for (const step of allSteps(spec.steps)) {
    if (step.kind === 'goto' || step.id === startId) continue;
    // A worker of the project is recognized by its topic — even if it does not
    // start with the process ID (worker of a neighbouring package). Only one of
    // this project: the catalog also holds the workers of other projects
    // (`acme-graviton-person.GetConsultant`) — those are services, not own workers.
    const byTopic = step.kind === 'service' && step.topic && step.topic !== processId
      ? objects.find(o => objectKind(o) === 'customTask' && o.topicName === step.topic && inProject(o, pkg)) : undefined;
    // A signal describes the object also when the process **catches** it
    // (start event of an event subprocess, intermediate event)
    const caughtSignal = step.eventKind === 'signal' && step.messageName ? 'signal' as const : null;
    // A decision in the package of the process (or a sub-package) belongs to it — even if
    // its decisionRef does not start with the process ID (`acme-bpmn-map-actions`)
    const ownDecision = step.kind === 'rule' && !!step.topic
      && objects.some(o => inProcessPkg(o) && objectKind(o) === 'decision' && o.key?.toLowerCase() === step.topic!.toLowerCase())
      ? 'decision' as const : null;
    // A message of the package of the process likewise - its name need not start with the
    // process ID (`acme-docs-printDocumentV1.PrintDoneMsg` in `acme-docs-print-document`)
    const messageStep = step.kind === 'receive' || step.eventKind === 'message';
    const ownMessage = messageStep && !!step.messageName
      && objects.some(o => inProcessPkg(o) && objectKind(o) === 'message' && !!o.key && o.key === step.messageName)
      ? 'message' as const : null;
    const byPrefix = interactionKind(step, processId);
    const kind = byTopic ? 'customTask' : (byPrefix ?? ownDecision ?? ownMessage ?? caughtSignal);
    if (!kind) continue;
    // matched only via the package: then the object of that package — not one with the same key elsewhere
    const ownPkgOnly = !byPrefix && (kind === 'decision' || kind === 'message');
    const obj = byTopic ?? objects.find(o => {
      if (objectKind(o) !== kind) return false;
      if (kind === 'customTask') return o.topicName === step.topic;
      if (kind === 'userTask' && o.key) return o.key === step.id;
      if (kind === 'decision') return !!o.key && o.key.toLowerCase() === (step.topic ?? '').toLowerCase() && (!ownPkgOnly || inProcessPkg(o));
      if (ownPkgOnly && !inProcessPkg(o)) return false;
      // Signal / message: via the name in the BPMN (up to the dynamic part)
      // (a name without a dynamic part is compared whole - `orderCreated` is not `orderCreatedLater`)
      const key = fixedStart(o.key ?? '');
      const fixed = step.messageName ? fixedStart(step.messageName) : '';
      const whole = (name: string) => isFixed(name) ? fixedStart(name) : null;
      if (key && step.messageName && (step.messageName === o.key
        || (isFixed(o.key ?? '') ? whole(step.messageName) === key : fixed.startsWith(key)))) return true;
      // otherwise the naming convention (`KartenbestellungPrufenBackofficeTask` → `KartenbestellungPrufenBackofficeUT`)
      return o.owner === suggestName(step, kind, processId, model);
    });
    if (!obj) continue;
    const ia: Interaction = {
      id: uid('ia'), stepId: step.id, kind, name: obj.owner!,
      key: obj.key ?? obj.topicName ?? (kind === 'userTask' ? step.id : step.messageName ?? ''),
      ...(kind === 'decision' && obj.decisionResult ? { decisionResult: obj.decisionResult } : {}),
      ...(obj.ownerDescr ? { descr: obj.ownerDescr } : {}),
      // the comment above the object, as the code has it - also one that repeats the description
      ...(obj.ownerDoc ? { doc: obj.ownerDoc } : {}),
      // an expression (`s"…${X.processName}…"`) stays one — with the imports of its file
      ...(obj.ownerDescrExpr ? { descrExpr: obj.ownerDescrExpr } : {}),
      ...(obj.ownerDescrExpr && importsForExpression(obj.ownerDescrExpr, obj.imports).length
        ? { descrImports: importsForExpression(obj.ownerDescrExpr, obj.imports) } : {}),
      status: 'implemented',
    };
    // the In of the object - a message and a signal have one too (`SignalEvent[In]`)
    const inId = INTERACTION_META[kind].hasIn ? memberType(obj, 'In', ia.id) : undefined;
    if (inId) ia.inTypeId = inId;
    if (inId && inNames.has(ia.id)) ia.inName = inNames.get(ia.id);
    if (kind === 'userTask' || kind === 'customTask' || kind === 'decision') {
      // the field of a simple value: the variable the engine puts the result in - if that is a
      // Scala name (`my-result`, `a.b`, the keyword `type` are none), otherwise `value`
      const result = step.resultVariable?.trim() ?? '';
      const valueField = kind === 'decision' ? (isPlainScalaName(result) ? result : 'value') : undefined;
      const outId = memberType(obj, 'Out', ia.id, valueField);
      if (outId) ia.outTypeId = outId;
    }
    // `userTask(OrderCardUT.In.example.copy(clientKeyIsIdentityOk = false), …)` — the differing values
    if (obj.exampleCopies?.In) ia.inExample = obj.exampleCopies.In;
    if (obj.exampleCopies?.Out) ia.outExample = obj.exampleCopies.Out;
    interactions.push(ia);
    matched.push(obj.owner!);
  }
  const unmatched = objects.filter(o => o.pkg === pkg).map(o => o.owner!).filter(o => !matched.includes(o));

  // An alias stays one: the member of an interaction of the process shares
  // its fields (the copy is dropped), otherwise it refers to the type of the domain
  // and keeps the copy for the fields
  const dropped = new Set<string>();
  for (const a of aliases) {
    const ia = interactions.find(i => i.id === a.iaId);
    if (!ia) continue;
    const aliasKey = a.member === 'In' ? 'inAlias' : 'outAlias';
    const typeKey = a.member === 'In' ? 'inTypeId' : 'outTypeId';
    const targetMember = a.target.name.endsWith('.Out') ? 'Out' : 'In';
    // `type Out = In` in the same object: the own In (only the other member - `type In = In` is none)
    const other = a.target.owner
      ? interactions.find(i => i.name === a.target.owner && (i.id !== ia.id || targetMember !== a.member)) : undefined;
    const sharedId = other ? (targetMember === 'In' ? other.inTypeId : other.outTypeId) : undefined;
    if (other && sharedId) {
      ia[aliasKey] = `${other.id}.${targetMember}`;
      ia[typeKey] = sharedId;
      dropped.add(a.copyId);
    } else {
      ia[aliasKey] = domainRef(a.target.id);
    }
  }

  const enriched: ProcessSpec = {
    ...spec,
    ...(procType.ownerDescr && !spec.description ? { description: procType.ownerDescr } : {}),
    // the label per language comes from the domain — the export passes it along
    ...(procType.processLabels ? { processLabels: procType.processLabels } : {}),
    types: dropped.size ? conv.types.filter(t => !dropped.has(t.id)) : conv.types,
    interactions,
  };
  // what the domain does not know is prepared — as a draft, to catch up later
  const { spec: built, prepared } = prepareInteractions(enriched, model);
  return { spec: built, object: owner, matched, unmatched, unresolved: [...conv.unresolved].sort(), warnings, notes: conv.notes, prepared };
}
