// Existing collections — the services a project already has.
//
// The service catalog knows them by their topic, `<project>-<api>V<n>.<Name>`
// (`acme-crm-clientV1.GetClient`). A collection is what one OpenAPI offers — in
// the catalog that is a project with its APIs (`client.v1`, `crm.v2`, …); the
// user takes all of them or some. The domain catalog has the `In` and `Out` of
// each service with the real Scala types; without it, the names of the catalog
// entry (as `String`).
//
// The request comes from the ServiceTask as far as the domain says it: method
// and path (`val path = "GET: /clients/{clientKey}"`, the placeholders become
// path parameters) and the bodies (`type ServiceIn` / `type ServiceOut`). Query,
// headers and the mappings of the body are not in the domain — an OpenAPI read
// in afterwards completes the service (same name or same method and path)
// instead of adding a second one. Without `val path` (an older catalog) the
// service has no path yet.
//
// The types of the API (`…crm.v2.schema.ProductGroup`) become types of the
// collection, as the BPMN import does it for a process. A start all paths share up
// to a placeholder no `In` has (`/banks/{bankNumber}`) is the base the company puts
// into `serviceBasePath` — no parameter of the services.
import { resolveType } from '../interactions';
import { Converter } from '../projectImport';
import { isCompoundType, typeShape, type TypeShape } from '../scalaTypes';
import { catalogObject, domainRef, objectOf } from '../serviceTypes';
import { SCALA_TYPES, type DomainType, type Field, type Mapping, type Model, type ServiceDef, type TypeDef } from '../types';
import { uid } from '../util';
import { knownPrefixes, projectChoices } from '../stepIds';
import { adoptHierarchyTypes, typesOf, type Adopted } from './hierarchy';
import { API_NAME, apiKey, apiLeaf, apiOf, apisOf, renameApi, topicPrefix, basePathParams, collectionPackage, newCollection, sameApi, serviceTopic, suggestPathBase, withSuggestedOutMappings, workerPackage, type ApiRef } from './collection';
import { camelName } from './openApiRest';
import { HTTP_METHODS, type BodyRef, type CollectionService, type HttpMethod, type RequestParam, type ServiceCollectionSpec } from './types';

const TOPIC = /^([a-z][a-z0-9]*(?:-[a-z][A-Za-z0-9]*)+)-([a-z][A-Za-z0-9]*)V(\d+)\.([A-Z][A-Za-z0-9]*)$/;
/** an older naming without the API - `acme-crmV1.PatchFile`: the API from the package of its object */
const TOPIC_WITHOUT_API = /^([a-z][a-z0-9]*(?:-[a-z][A-Za-z0-9]*)+)V(\d+)\.([A-Z][A-Za-z0-9]*)$/;
/**
 * an older naming without a version - `acme-docs-eventStatus.get`: the object (`GetEventStatus`) and its
 * package come from the catalog, the worker is in `<project>.worker.<api>`
 */
const TOPIC_WITHOUT_VERSION = /^([a-z][a-z0-9]*(?:-[a-z][A-Za-z0-9]*)+)-([a-z][A-Za-z0-9]*)\.([a-z][A-Za-z0-9]*)$/;
/** the naming with a dash before the name - `acme-crm-mailsV1-SendEmail` (Orchescala's `topicName` of many projects) */
const TOPIC_DASH = /^([a-z][a-z0-9]*(?:-[a-z][A-Za-z0-9]*)+)-([a-z][A-Za-z0-9]*)V(\d+)-([A-Z][A-Za-z0-9]*)$/;

interface TopicParts {
  project: string; leaf: string; version: string; name: string;
  /** a topic without a version: where its object and its worker are - not in the packages of an API */
  packages?: { domain: string; worker: string };
}

/**
 * Project, API (its last part), version and name of a service of the catalog - by its topic, or for
 * one of the older naming (`acme-crmV1.PatchFile`) the API by the package of its object
 * (`acme.crm.domain.file.v1`). null: neither.
 */
function topicParts(topic: string, pkg: string | undefined, object?: string): TopicParts | null {
  const m = TOPIC.exec(topic) ?? TOPIC_DASH.exec(topic);
  if (m) return { project: m[1], leaf: m[2], version: m[3], name: m[4] };
  // without a version and with a dash - `acme-crm-freeSlots`: project and API from the package of its object
  // (`acme.crm.domain.appointments`), the topic is the project with the object's name
  if (pkg && object && !topic.includes('.')) {
    const [stem, api] = pkg.split('.domain.');
    const project = stem?.split('.').join('-');
    if (project && api && API_NAME.test(api) && !/\.v\d+$/.test(pkg) && topic === `${project}-${object.charAt(0).toLowerCase()}${object.slice(1)}`)
      return { project, leaf: apiLeaf(api), version: '1', name: object, packages: { domain: pkg, worker: `${stem}.worker.${api}` } };
  }
  // without a version: only with its object of the catalog - the name cannot be derived from the topic
  const unversioned = TOPIC_WITHOUT_VERSION.exec(topic);
  if (unversioned && pkg && object) {
    const [, project, leaf] = unversioned;
    return { project, leaf, version: '1', name: object, packages: { domain: pkg, worker: `${project.split('-').join('.')}.worker.${leaf}` } };
  }
  const old = TOPIC_WITHOUT_API.exec(topic);
  if (!old || !pkg) return null;
  const [, project, version, name] = old;
  const stem = `${project.split('-').join('.')}.domain.`;
  const tail = `.v${version}`;
  if (!pkg.startsWith(stem) || !pkg.endsWith(tail)) return null;
  const full = pkg.slice(stem.length, -tail.length);
  return full ? { project, leaf: apiLeaf(full), version, name } : null;
}

export interface CatalogApi extends ApiRef {
  /** `acme-crm-clientV1` */
  prefix: string;
  services: ServiceDef[];
  /**
   * other APIs of the project with the same topics (`clientMaster.persons` and `other.persons`,
   * both `acme-crm-personsV1`) — the catalog cannot tell them apart; this entry is the first one
   */
  sameTopics?: string[];
}

export interface CatalogProject {
  project: string;
  /** the group of the catalog entries, e.g. «Acme CRM» */
  group?: string;
  apis: CatalogApi[];
}

/**
 * A worker of the project that wraps no REST call (`UpdateClientsClientKey` — a GET and a
 * PUT in a CustomTask): the domain knows its object, but it has no `ServiceIn` / `ServiceOut`.
 * Without a domain — or one that names no request at all — everything counts as a service.
 */
function isCustomWorker(s: ServiceDef, model: Model | null, knowsRequests: boolean): boolean {
  const inDom = domainMember(s, 'In', model) ?? domainMember(s, 'Out', model);
  if (!inDom) return false;
  if (inDom.dsl) return inDom.dsl !== 'ServiceTask';
  return knowsRequests && !inDom.ownerPath && !domainMember(s, 'ServiceIn', model) && !domainMember(s, 'ServiceOut', model);
}

/**
 * The API of a service with its levels, as the package of its object says it: the topic
 * names only the last one (`acme-crm-multipleNaturalPersonsV1.GetX`), the object lives in
 * `acme.crm.domain.clientMaster.multipleNaturalPersons.v1` → `clientMaster.multipleNaturalPersons`.
 * Without a domain (or another package): the name of the topic.
 */
export function nestedApi(project: string, api: string, version: number, pkg: string | undefined): string {
  const stem = `${project.split('-').filter(Boolean).join('.')}.domain.`;
  const tail = `.v${version}`;
  if (!pkg?.startsWith(stem) || !pkg.endsWith(tail)) return api;
  const full = pkg.slice(stem.length, -tail.length);
  return full !== api && apiLeaf(full) === api && API_NAME.test(full) ? full : api;
}

/**
 * The projects of the catalog with their APIs — the service workers grouped by their topic.
 * `customWorkers`: with the workers that wrap no REST call (a CustomTask, another orchestration) -
 * no collection of their own, but a service orchestration calls them the same way.
 */
export function catalogProjects(model: Model | null, opts: { customWorkers?: boolean; unversioned?: boolean } = {}): CatalogProject[] {
  const projects = new Map<string, CatalogProject>();
  const knowsRequests = (model?.domainTypes ?? []).some(t => t.ownerPath || /\.Service(In|Out)$/.test(t.name));
  for (const s of model?.services ?? []) {
    if (s.kind && s.kind !== 'service') continue;
    if (!opts.customWorkers && isCustomWorker(s, model, knowsRequests)) continue;
    const obj = catalogObject(s.id, model);
    // a topic without a version only where a service is called (an orchestration) - a collection of it
    // would write its object anew, in the packages of an API
    const parts = topicParts(s.topic ?? s.id, obj?.pkg, opts.unversioned ? obj?.object : undefined);
    if (!parts) continue;
    const { project, leaf, version } = parts;
    const p = projects.get(project) ?? { project, ...(s.group ? { group: s.group } : {}), apis: [] };
    const prefix = `${project}-${leaf}V${version}`;
    const api = nestedApi(project, leaf, Number(version), catalogObject(s.id, model)?.pkg);
    let a = p.apis.find(x => x.prefix === prefix);
    if (!a) {
      a = { prefix, project, api, apiVersion: Number(version), services: [] };
      p.apis.push(a);
    } else if (a.api !== api && !a.sameTopics?.includes(api)) a.sameTopics = [...(a.sameTopics ?? []), api];
    if (!a.services.some(x => x.id === s.id)) a.services.push(s);
    projects.set(project, p);
  }
  for (const p of projects.values()) {
    p.apis.sort((a, b) => a.prefix.localeCompare(b.prefix));
    // the name of the project: the group most of its entries carry
    const count = new Map<string, number>();
    for (const s of p.apis.flatMap(a => a.services)) if (s.group) count.set(s.group, (count.get(s.group) ?? 0) + 1);
    const group = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (group) p.group = group;
  }
  return [...projects.values()].sort((a, b) => a.project.localeCompare(b.project));
}

/** In or Out of a catalog service without a domain: the names of the catalog entry (as `String`). */
function memberFromEntry(svc: ServiceDef, which: 'In' | 'Out', serviceId: string): TypeDef {
  const params = (which === 'In' ? svc.inputs : svc.outputs) ?? [];
  const fields: Field[] = params.map(p => ({
    id: uid('f'), name: p.name, type: 'String',
    ...(p.required ? {} : { optional: true }),
    ...(p.description ? { description: p.description } : {}),
  }));
  return { id: uid('t'), name: which, kind: 'case', status: 'implemented', interactionId: serviceId, fields };
}

/** The domain type of a member of the service object — `GetClient.In`, `GetClient.ServiceOut`. */
function domainMember(svc: ServiceDef, which: string, model: Model | null): DomainType | undefined {
  const { object, pkg } = objectOf(svc.id, model);
  return (model?.domainTypes ?? []).find(t => t.id === `${pkg}.${object}.${which}`);
}

/** `ProductGroups` with `type ProductGroups = Seq[ProductGroup]` → `Seq[ProductGroup]` (the shape across aliases). */
function unalias(expr: string, pkg: string, model: Model | null): TypeShape {
  let shape = typeShape(expr);
  for (let depth = 0; depth < 5; depth++) {
    if ((SCALA_TYPES as readonly string[]).includes(shape.base)) break;
    const alias = resolveType(shape.base, model, pkg);
    if (alias?.kind !== 'alias' || !alias.target || isCompoundType(alias.target)) break;
    const inner = typeShape(alias.target);
    shape = { ...inner, collection: shape.collection || inner.collection, optional: shape.optional || inner.optional };
    pkg = alias.pkg;
  }
  return shape;
}

/**
 * `type ServiceOut = Seq[PaymentRule]` → the body; `NoInput` / `NoOutput` → none. A type of
 * the API becomes a type of the collection (see `servicesOf`), others point into the catalog.
 */
function bodyOf(t: DomainType | undefined, model: Model | null, conv: Converter, own: { In: string; Out: string }): BodyRef | undefined {
  if (!t) return undefined;
  if (t.kind !== 'alias') return { type: domainRef(t.id) };
  // `type ServiceIn = In` — the request sends the In of the service as it is (the same for Out)
  const self = /^(?:\w+\.)?(In|Out)$/.exec(typeShape(t.target ?? '').base);
  if (self && (!t.owner || !typeShape(t.target ?? '').base.includes('.') || typeShape(t.target ?? '').base.startsWith(`${t.owner}.`))) {
    const shape = typeShape(t.target ?? '');
    return { type: own[self[1] as 'In' | 'Out'], ...(shape.collection ? { collection: true } : {}), ...(shape.optional ? { optional: true } : {}) };
  }
  const shape = unalias(t.target ?? '', t.pkg, model);
  if (!shape.base || /^No(Input|Output)$/.test(shape.base)) return undefined;
  // the alias the code names the body with, where it is more than the class itself
  const named = typeShape(t.target ?? '');
  return {
    type: conv.fieldType(shape.base, t.pkg, 0, t.owner, t.imports).type,
    ...(named.base !== shape.base && !named.collection && !named.optional && !named.map ? { alias: named.base } : {}),
    ...(shape.collection ? { collection: true } : {}),
    ...(shape.optional ? { optional: true } : {}),
  };
}

/** `type In = NoInput` / `type Out = NoOutput` in the service object. */
const isNothing = (t: DomainType | undefined): boolean =>
  t?.kind === 'alias' && /^No(Input|Output)$/.test(typeShape(t.target ?? '').base);

/** `GET: clients/{clientKey}` → method and path (always with a leading `/`). */
export function parseServicePath(raw: string | undefined): { method: HttpMethod; path: string } | null {
  const m = /^\s*([A-Za-z]+)\s*:\s*(\S*)\s*$/.exec(raw ?? '');
  const method = m?.[1].toUpperCase() as HttpMethod | undefined;
  if (!m || !method || !(HTTP_METHODS as readonly string[]).includes(method)) return null;
  return { method, path: m[2].startsWith('/') ? m[2] : `/${m[2]}` };
}

/**
 * The services of an API with their types. What lives in the package of the API
 * (`…crm.v2.schema.ProductGroup`) becomes a type of the collection — as in the project;
 * types of other packages point into the catalog.
 */
function servicesOf(api: CatalogApi, model: Model | null): { services: CollectionService[]; types: TypeDef[] } {
  const conv = new Converter(model?.domainTypes ?? [], collectionPackage(api), model);
  const extra: TypeDef[] = [];
  const services: CollectionService[] = [];
  const memberOf = (svc: ServiceDef, which: 'In' | 'Out', serviceId: string): TypeDef => {
    const dom = domainMember(svc, which, model);
    // `type In = NoInput`: an empty class, the service says `noIn` (see below)
    if (isNothing(dom)) {
      const t: TypeDef = { id: uid('t'), name: which, kind: 'case', status: 'implemented', interactionId: serviceId, fields: [] };
      extra.push(t);
      return t;
    }
    // an enum with cases (`case Standard(…)`, `case ClientKey(…)`) has no fields of its own
    if (!dom?.fields?.length && !dom?.cases?.length) {
      const t = memberFromEntry(svc, which, serviceId);
      // `case class Out()` in the code: a class without fields, not `NoOutput`
      if (dom?.kind === 'case' && !t.fields?.length) t.emptyClass = true;
      extra.push(t);
      return t;
    }
    const id = conv.convert(dom, { interactionId: serviceId }, which);
    const t = conv.types.find(x => x.id === id)!;
    // an enum whose companion has no example of its own in the code: none in the export either
    if (dom.noExample) t.noExample = true;
    // In and Out live in the service object — not a class of their own in the domain
    delete t.domainId;
    return t;
  };
  for (const svc of api.services) {
    const topic = svc.topic ?? svc.id;
    const obj = catalogObject(svc.id, model);
    const parts = topicParts(topic, obj?.pkg, obj?.object);
    const name = parts?.name ?? topic.slice(topic.lastIndexOf('.') + 1);
    // a topic of the older naming stays as it is - the BPMNs call it so
    const ownTopic = serviceTopic(api, { name }) !== topic ? { topic } : {};
    const id = uid('svc');
    const inType = memberOf(svc, 'In', id);
    const outType = memberOf(svc, 'Out', id);
    // the request as far as the ServiceTask says it: method, path, its placeholders, the bodies
    const inDom = domainMember(svc, 'In', model);
    const request = parseServicePath(inDom?.ownerPath);
    const params: RequestParam[] = request
      ? [...request.path.matchAll(/\{([^}]+)\}/g)].map(m => {
          const field = (inType.fields ?? []).find(f => f.name === camelName(m[1]) || f.name === m[1]);
          return { name: m[1], in: 'path' as const, type: field?.type ?? 'String', required: true, expression: field ? `= ${field.name}` : '' };
        })
      : [];
    const own = { In: inType.id, Out: outType.id };
    const serviceIn = bodyOf(domainMember(svc, 'ServiceIn', model), model, conv, own);
    const serviceOut = bodyOf(domainMember(svc, 'ServiceOut', model), model, conv, own);
    const mockStatus = [inDom, domainMember(svc, 'Out', model), domainMember(svc, 'ServiceOut', model)].find(t => t?.ownerMockStatus)?.ownerMockStatus;
    const mockHeaders = [inDom, domainMember(svc, 'Out', model), domainMember(svc, 'ServiceOut', model)].find(t => t?.ownerMockHeaders)?.ownerMockHeaders;
    // the Out mappings its ServiceWorker builds - the fields of the Out the code maps in a form FEEL has
    const fromCode = [inDom, domainMember(svc, 'Out', model)].find(t => t?.ownerOutMappings)?.ownerOutMappings;
    const outMappings = fromCode ? (outType.fields ?? []).filter(f => f.name && Object.hasOwn(fromCode, f.name)).map(f => ({ name: f.name, expression: fromCode[f.name] })) : [];
    services.push({
      id, name, ...ownTopic, ...(parts?.packages ? { packages: parts.packages } : {}), api: api.api, apiVersion: api.apiVersion, status: 'implemented',
      ...(svc.description ? { description: svc.description } : {}),
      method: request?.method ?? 'GET', path: request?.path ?? '', params,
      ...(serviceIn ? { serviceIn } : {}),
      ...(serviceOut ? { serviceOut } : {}),
      // the status its mock answers with (`success201`) - the one of the service
      ...(mockStatus ? { responseStatus: mockStatus } : {}),
      ...(mockHeaders?.length ? { responseHeaders: mockHeaders } : {}),
      ...(outMappings.length ? { outMappings } : {}),
      ...(request ? { fromCatalog: true } : {}),
      ...(isNothing(inDom) ? { noIn: true } : {}),
      ...(isNothing(domainMember(svc, 'Out', model)) ? { noOut: true } : {}),
      inTypeId: inType.id, outTypeId: outType.id,
    });
  }
  // - the same for the enums of the API's schema
  for (const t of conv.types) {
    if (t.kind === 'enum' && t.domainId && model?.domainTypes?.find(d => d.id === t.domainId)?.noExample) t.noExample = true;
  }
  const types = [...conv.types, ...extra];
  // the outputMapper is in the worker's code: what it maps in a form FEEL has comes from there (the scan
  // of the project folder), what is obvious otherwise comes pre-filled
  return { services: services.map(sv => withSuggestedOutMappings({ types }, countsOnLists(sv, types))), types };
}

/**
 * The mappings of the code with `count(x)` only where `x` is a list that is always there: from
 * `.nonEmpty` / `.size` of an Option or `.length` of a text, `count` would be something else (FEEL:
 * `count(null)` is null) - such a field keeps the suggestion.
 */
function countsOnLists(s: CollectionService, types: TypeDef[]): CollectionService {
  if (!s.outMappings?.length) return s;
  const fieldsOf = (id: string | undefined) => types.find(t => t.id === id)?.fields ?? [];
  const isList = (path: string): boolean => {
    const [head, ...rest] = path.split('.');
    let cur: { type: string; collection?: boolean; optional?: boolean } | undefined =
      head === 'body' ? s.serviceOut : fieldsOf(s.inTypeId).find(f => f.name === head);
    for (const seg of rest) {
      if (!cur || cur.collection || cur.optional) return false;
      cur = fieldsOf(cur.type).find(f => f.name === seg);
    }
    return !!cur?.collection && !cur.optional;
  };
  const ok = (m: Mapping) => [...m.expression.matchAll(/\bcount\(([\w.]+)\)/g)].every(c => isList(c[1]));
  const outMappings = s.outMappings.filter(ok);
  if (outMappings.length === s.outMappings.length) return s;
  const { outMappings: _, ...rest } = s;
  return outMappings.length ? { ...rest, outMappings } : rest;
}

const capitalize = (s: string) => s.replace(/^(.)/, c => c.toUpperCase());

/**
 * The name of a collection from a project: the project for all its APIs, otherwise
 * the project and the chosen APIs — «Acme CRM PaymentRule», «Acme CRM Client + Crm».
 * The version only where the project has the same API in two versions.
 */
export function catalogTitle(project: CatalogProject, apis: CatalogApi[]): string {
  const base = project.group || project.project;
  if (!apis.length || apis.length === project.apis.length) return base;
  const name = (a: CatalogApi) =>
    `${capitalize(apiLeaf(a.api))}${project.apis.filter(x => x.api === a.api).length > 1 ? ` V${a.apiVersion}` : ''}`;
  return `${base} ${apis.map(name).join(' + ')}`;
}

/** A collection from the chosen APIs of a project — its services exist, so they are «Umgesetzt». */
export function collectionFromCatalog(project: CatalogProject, apis: CatalogApi[], model: Model | null, title?: string): ServiceCollectionSpec {
  const first = apis[0] ?? project.apis[0];
  const c = newCollection({ title: title?.trim() || catalogTitle(project, apis), project: project.project, api: first.api, apiVersion: first.apiVersion });
  const parts = apis.map(a => servicesOf(a, model));
  // the description of the API: what its super trait says (`ClientV1.description`)
  const ofTrait = (key: 'apiDescr' | 'apiLabel' | 'apiVersion' | 'apiUrl') => apis.flatMap(a => a.services).map(s => domainMember(s, 'In', model)?.[key]?.trim()).find(Boolean);
  const description = ofTrait('apiDescr');
  // label, version and URL of the super trait - the export writes them again
  const label = ofTrait('apiLabel');
  const version = ofTrait('apiVersion');
  const url = ofTrait('apiUrl');
  const source = { ...(project.group ? { title: project.group } : {}), ...(version ? { version } : {}), ...(url ? { basePath: url } : {}) };
  const spec: ServiceCollectionSpec = {
    ...c, status: 'implemented',
    ...(description ? { description } : {}),
    ...(label ? { serviceLabel: label } : {}),
    types: parts.flatMap(p => p.types),
    services: parts.flatMap(p => p.services),
    ...(Object.keys(source).length ? { source } : {}),
  };
  const basePaths = serviceBasePathsOf(apis, model);
  if (Object.keys(basePaths).length) spec.serviceBasePaths = basePaths;
  // the start the company puts into serviceBasePath (`/banks/{bankNumber}`): its
  // placeholders are no parameters of the services
  const pathBase = suggestPathBase(spec);
  // a class the project has higher up in the hierarchy of an API: taken from there
  if (!pathBase) return adoptHierarchyTypes(spec, model).spec;
  const withBase = { ...spec, pathBase };
  return adoptHierarchyTypes({
    ...withBase,
    services: withBase.services.map(s => {
      const fromBase = basePathParams(withBase, s);
      return { ...s, params: s.params.filter(p => !(p.in === 'path' && fromBase.has(p.name))) };
    }),
  }, model).spec;
}

/**
 * The model with a domain read from the project folder: its types win over those of the
 * catalog (same id), its ServiceTasks are the services (`val topicName`, `val descr`) —
 * with the group the catalog gives them, if it knows them. As the process sync does it:
 * the folder has the current state, the catalog the one of its last build.
 */
export function withProjectDomain(model: Model | null, domain: DomainType[]): Model {
  const ids = new Set(domain.map(t => t.id));
  const known = new Map((model?.services ?? []).map(s => [s.topic ?? s.id, s]));
  const services: ServiceDef[] = [];
  const seen = new Set<string>();
  for (const t of domain) {
    if (!t.owner || !t.topicName || t.name !== `${t.owner}.In` || seen.has(t.topicName) || !topicParts(t.topicName, t.pkg)) continue;
    seen.add(t.topicName);
    const cat = known.get(t.topicName);
    services.push({
      id: t.topicName, name: t.owner, kind: 'service', topic: t.topicName,
      ...(cat?.group ? { group: cat.group } : {}),
      ...(t.ownerDescr?.trim() ? { description: t.ownerDescr.trim() } : cat?.description ? { description: cat.description } : {}),
    });
  }
  const projectTopics = new Set(services.map(s => s.id));
  return {
    ...(model ?? { version: 1, services: [] }),
    services: [...services, ...(model?.services ?? []).filter(s => !projectTopics.has(s.topic ?? s.id))],
    domainTypes: [...domain, ...(model?.domainTypes ?? []).filter(t => !ids.has(t.id))],
  };
}

/** `def serviceBasePath` of the worker package of each API, as the domain has it (from the project's `exports.scala`). */
function serviceBasePathsOf(apis: ApiRef[], model: Model | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of apis) {
    const def = (model?.domainTypes ?? []).find(t => t.kind === 'def' && t.name === 'serviceBasePath' && t.pkg === workerPackage(a));
    if (def?.expression) out[apiKey(a)] = def.expression;
  }
  return out;
}

/** Where a service of the catalog is described already: topic → title of the collection. */
export function describedTopics(collections: ServiceCollectionSpec[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of collections) for (const s of c.services) out.set(serviceTopic(apiOf(c, s), s), c.title || c.slug);
  return out;
}

// ── Abgleich: a collection against the catalog ─────────────────────────────

export interface CatalogSync {
  spec: ServiceCollectionSpec;
  /** new services of its APIs */
  added: string[];
  /** services whose request, In/Out or types changed */
  updated: string[];
  /** workers that are no REST service (a CustomTask) — taken over by an older import */
  removed: string[];
  /** types of the API new in the collection */
  addedTypes: string[];
  /** types of the collection no service uses any more after the Abgleich — the domain has them elsewhere now */
  removedTypes: string[];
  /** APIs the project has in a hierarchy — `multipleNaturalPersons v1 → clientMaster.multipleNaturalPersons` */
  renamedApis: string[];
  /** APIs whose topics several APIs of the project have — not renamed: `persons v1: clientMaster.persons, other.persons` */
  ambiguousApis: string[];
  /** types of the collection the project has higher up in the hierarchy — taken from there */
  adopted: Adopted[];
  /**
   * what the collection has and the project not (any more) — deleted or moved there: its
   * services, and its own types no service uses and the domain does not know. Kept unless the
   * user deletes them (`drop` of the Abgleich); deleting a service lists its types too.
   */
  stale: Stale[];
}

/** a service or a type of the collection the project does not have */
export interface Stale { id: string; name: string; kind: 'service' | 'type' }

const fieldTypes = (t: TypeDef, map: (type: string) => string): TypeDef => ({
  ...t,
  ...(t.fields ? { fields: t.fields.map(f => ({ ...f, type: map(f.type) })) } : {}),
  ...(t.values ? { values: t.values.map(v => (v.fields ? { ...v, fields: v.fields.map(f => ({ ...f, type: map(f.type) })) } : v)) } : {}),
});

/**
 * Why the Abgleich has nothing to compare with: `null` — the project is unknown; otherwise
 * the APIs of the collection the project does not have (by their topics, `acme-crm-clientsV1`)
 * and the APIs it has — a name that differs (`clients` / `client`) shows that way. `apis`: the
 * collection's own, for when the topics are there but no API of the project is clearly it.
 */
export function missingApis(given: ServiceCollectionSpec, model: Model | null): { apis: string[]; missing: string[]; known: string[] } | null {
  const project = catalogProjects(model).find(p => p.project === given.project);
  if (!project) return null;
  return {
    apis: apisOf(given).map(x => `${x.api} v${x.apiVersion}`),
    missing: apisOf(given).filter(x => !project.apis.some(a => a.prefix === topicPrefix(x))).map(x => `${x.api} v${x.apiVersion} (${topicPrefix(x)})`),
    known: project.apis.map(a => `${a.api} v${a.apiVersion}`),
  };
}

/**
 * Compare a collection with the catalog of its project — without starting anew. What the
 * domain knows wins (request, bodies, the fields of In and Out, the types of the API); what
 * only the collection has stays: its mappings, further In/Out fields, query and headers of
 * an OpenAPI and its status - a description only where the code has none. Services of its APIs the collection lacks are added,
 * custom workers an older import took over are removed. `null`: the catalog does not know the project.
 * @param keep the ids of the types the user keeps as the collection's own instead of the class of the hierarchy
 * @param drop the ids of services and types the project does not have that the user deletes (see `stale`)
 */
export function syncWithCatalog(given: ServiceCollectionSpec, model: Model | null, keep: ReadonlySet<string> = new Set(), drop: ReadonlySet<string> = new Set()): CatalogSync | null {
  if (!given.services.some(s => s.name.trim())) return syncClasses(given, model, drop);
  const project = catalogProjects(model).find(p => p.project === given.project);
  if (!project) return null;
  // an API is the same by its topics (the last part and the version) — where the project
  // has it in a hierarchy (`clientMaster.multipleNaturalPersons`), the collection follows
  let c = given;
  const renamedApis: string[] = [];
  const ambiguousApis: string[] = [];
  for (const x of apisOf(given)) {
    const a = project.apis.find(y => y.prefix === topicPrefix(x));
    if (!a || sameApi(a, x)) continue;
    // several APIs of the project with these topics: which one is meant, the catalog does not know
    if (a.sameTopics?.length) {
      if (!a.sameTopics.includes(x.api)) ambiguousApis.push(`${x.api} v${x.apiVersion}: ${[a.api, ...a.sameTopics].join(', ')}`);
      continue;
    }
    c = renameApi(c, x, a);
    renamedApis.push(`${x.api} v${x.apiVersion} → ${a.api}`);
  }
  const apis = project.apis.filter(a => apisOf(c).some(x => sameApi(x, a)));
  // nothing to compare with — but say which API is not clear
  if (!apis.length) return ambiguousApis.length
    ? { spec: given, added: [], updated: [], removed: [], addedTypes: [], removedTypes: [], renamedApis: [], ambiguousApis, adopted: [], stale: [] }
    : null;
  const fresh = collectionFromCatalog(project, apis, model, c.title);
  const keyOf = (s: CollectionService) => serviceTopic(apiOf(c, s), s);
  const freshByKey = new Map(fresh.services.map(s => [keyOf(s), s]));
  const known = new Set((model?.services ?? []).map(s => s.topic ?? s.id));
  const pathBase = c.pathBase ?? fresh.pathBase;

  // fresh type id → the id it has in the collection (In/Out of a service, a type of the same domain class or name)
  const ids = new Map<string, string>();
  for (const s of c.services) {
    const f = freshByKey.get(keyOf(s));
    if (!f) continue;
    if (f.inTypeId && s.inTypeId) ids.set(f.inTypeId, s.inTypeId);
    if (f.outTypeId && s.outTypeId) ids.set(f.outTypeId, s.outTypeId);
  }
  const own = c.types.filter(t => !t.interactionId);
  for (const t of fresh.types.filter(x => !x.interactionId)) {
    const hit = own.find(x => t.domainId && x.domainId === t.domainId) ?? own.find(x => !x.domainId && x.name === t.name);
    if (hit) ids.set(t.id, hit.id);
  }
  const byDomain = new Map<string, string>();
  for (const t of fresh.types) if (t.domainId) byDomain.set(t.domainId, ids.get(t.id) ?? t.id);
  // a fresh id to the collection's; a reference into the catalog to the type the collection has now
  const mapType = (type: string): string => {
    const dom = type.startsWith('dom:') ? byDomain.get(type.slice(4)) : undefined;
    return ids.get(type) ?? dom ?? type;
  };
  const mapBody = (b: BodyRef | undefined) => (b ? { ...b, type: mapType(b.type) } : b);

  const removed: string[] = [];
  const updated: string[] = [];
  const stale: Stale[] = [];
  // In/Out of services that go: deleted once no service that stays uses them
  const freed = new Set<string>();
  const types = new Map(c.types.map(t => [t.id, fieldTypes(t, mapType)]));
  const services: CollectionService[] = [];
  for (const s of c.services) {
    const f = freshByKey.get(keyOf(s));
    if (!f) {
      // the catalog knows it, but not as a service: a custom worker — otherwise the collection's own one
      if (known.has(keyOf(s)) && !s.operationId) { removed.push(s.name); for (const id of [s.inTypeId, s.outTypeId]) if (id) freed.add(id); continue; }
      // the project does not have it (any more): it stays — unless the user deletes it
      stale.push({ id: s.id, name: s.name, kind: 'service' });
      if (drop.has(s.id)) { for (const id of [s.inTypeId, s.outTypeId]) if (id) freed.add(id); continue; }
      services.push(s);
      continue;
    }
    const before = JSON.stringify([s, types.get(s.inTypeId ?? ''), types.get(s.outTypeId ?? '')]);
    // In and Out: the fields of the domain, then those only the collection has
    for (const [mine, theirs] of [[s.inTypeId, f.inTypeId], [s.outTypeId, f.outTypeId]] as const) {
      const cur = mine ? types.get(mine) : undefined;
      const dom = fresh.types.find(t => t.id === theirs);
      if (!cur || !dom) continue;
      const domFields = (dom.fields ?? []).map(df => {
        const old = cur.fields?.find(x => x.name === df.name);
        return { ...df, ...(old ? { id: old.id } : {}), type: mapType(df.type) };
      });
      const extra = (cur.fields ?? []).filter(x => !domFields.some(d => d.name === x.name));
      types.set(cur.id, { ...cur, fields: [...domFields, ...extra], ...(dom.kind === 'enum' ? { kind: 'enum', values: syncCases(cur, dom, mapType) } : {}) });
    }
    // the request: path parameters from the domain (with the value the collection gave), query and headers stay
    const params = f.path
      ? [
          ...f.params.map(p => {
            const old = s.params.find(x => x.in === p.in && x.name === p.name);
            return { ...p, type: mapType(p.type), ...(old?.expression.trim() ? { expression: old.expression } : {}) };
          }),
          ...s.params.filter(p => p.in !== 'path'),
        ]
      : s.params;
    const next: CollectionService = {
      ...s,
      ...(f.path ? { method: f.method, path: f.path } : {}),
      params,
      ...(f.serviceIn ? { serviceIn: mapBody(f.serviceIn) } : {}),
      ...(f.serviceOut ? { serviceOut: mapBody(f.serviceOut) } : {}),
      ...(f.responseStatus ? { responseStatus: f.responseStatus } : {}),
      // the headers of the mock in the code, and those the collection knows (from an OpenAPI)
      ...(f.responseHeaders?.length ? { responseHeaders: [...new Set([...f.responseHeaders, ...(s.responseHeaders ?? [])])] } : {}),
      // `val descr` of the code wins - the export would write the collection's text over it
      ...(f.description ? { description: f.description } : {}),
    };
    // `NoInput` / `NoOutput` as the domain says it — where it knows the member
    for (const [flag, theirs] of [['noIn', f.inTypeId], ['noOut', f.outTypeId]] as const) {
      if (f[flag]) next[flag] = true;
      else if ((fresh.types.find(t => t.id === theirs)?.fields ?? []).length) delete next[flag];
    }
    // still to complete by an OpenAPI — unless one did it already
    if (!f.path || s.operationId || (s.path && !s.fromCatalog)) delete next.fromCatalog;
    else next.fromCatalog = true;
    if (!f.serviceIn && s.fromCatalog) delete next.serviceIn;
    const filled = withSuggestedOutMappings({ types: [...types.values()] }, next);
    services.push(filled);
    if (JSON.stringify([filled, types.get(next.inTypeId ?? ''), types.get(next.outTypeId ?? '')]) !== before) updated.push(s.name);
  }
  // new services of the APIs
  const have = new Set(c.services.map(keyOf));
  const added = fresh.services.filter(f => !have.has(keyOf(f)));
  for (const f of added) {
    services.push({ ...f, params: f.params.map(p => ({ ...p, type: mapType(p.type) })), serviceIn: mapBody(f.serviceIn), serviceOut: mapBody(f.serviceOut) });
    for (const id of [f.inTypeId, f.outTypeId]) {
      const t = fresh.types.find(x => x.id === id);
      if (t) types.set(t.id, fieldTypes(t, mapType));
    }
  }
  // used by a service that stays - also through the fields of its types
  const all = [...types.values()];
  const stillUsed = new Set(services.flatMap(s => [s.inTypeId, s.outTypeId, ...typesOf({ ...s, noIn: false, noOut: false }, all)]));
  for (const id of freed) if (!stillUsed.has(id)) types.delete(id);
  // the types of the API: the domain's version, under the id the collection gives it
  const addedTypes: string[] = [];
  for (const t of fresh.types.filter(x => !x.interactionId)) {
    const id = ids.get(t.id) ?? t.id;
    const cur = types.get(id);
    if (!cur) addedTypes.push(t.name);
    types.set(id, { ...fieldTypes({ ...t, id }, mapType), ...(cur?.description && !t.description ? { description: cur.description } : {}) });
  }
  // the base the company sets: no parameter of a service; `serviceBasePath` as the project has it
  const basePaths = { ...(c.serviceBasePaths ?? {}), ...(fresh.serviceBasePaths ?? {}) };
  const spec: ServiceCollectionSpec = {
    ...c, ...(pathBase ? { pathBase } : {}), services, types: [...types.values()],
    ...(Object.keys(basePaths).length ? { serviceBasePaths: basePaths } : {}),
  };
  spec.services = spec.services.map(s => {
    const fromBase = basePathParams(spec, s);
    return fromBase.size ? { ...s, params: s.params.filter(p => !(p.in === 'path' && fromBase.has(p.name))) } : s;
  });
  // own types the project has higher up in the hierarchy: taken from there
  const h = adoptHierarchyTypes(spec, model, keep);
  // types a service used before and none uses now: the domain moved them (to a `schema` higher up,
  // under another name) — they go; a type no service used before stays, the collection keeps it
  const usedBefore = usedTypes(c);
  const usedNow = usedTypes(h.spec);
  const orphans = h.spec.types.filter(t => !t.interactionId && usedBefore.has(t.id) && !usedNow.has(t.id));
  // own types no service uses and the domain does not know: deleted or moved in the project —
  // they stay, unless the user deletes them (a type without a service may be the collection's own)
  // without a domain there is nothing to compare a type with - none is listed
  const inDomain = new Set((model?.domainTypes ?? []).map(t => t.id));
  if (inDomain.size) for (const t of h.spec.types) {
    if (t.interactionId || orphans.includes(t) || usedNow.has(t.id) || (t.domainId && inDomain.has(t.domainId))) continue;
    stale.push({ id: t.id, name: t.name, kind: 'type' });
  }
  const gone = new Set([...orphans.map(t => t.id), ...stale.filter(x => x.kind === 'type' && drop.has(x.id)).map(x => x.id)]);
  const cleaned = gone.size ? { ...h.spec, types: h.spec.types.filter(t => !gone.has(t.id)) } : h.spec;
  // the description of the super trait - as that of a service: what the code says wins
  // - also its label, version and URL
  const ofCode = {
    ...(fresh.description ? { description: fresh.description } : {}),
    ...(fresh.serviceLabel ? { serviceLabel: fresh.serviceLabel } : {}),
    ...(fresh.source?.version || fresh.source?.basePath
      ? { source: { ...cleaned.source, ...(fresh.source.version ? { version: fresh.source.version } : {}), ...(fresh.source.basePath ? { basePath: fresh.source.basePath } : {}) } }
      : {}),
  };
  const merged = { ...cleaned, ...ofCode };
  const result = JSON.stringify(merged) === JSON.stringify(cleaned) ? cleaned : merged;
  return {
    spec: result, added: added.map(s => s.name), updated, removed,
    addedTypes: addedTypes.filter(n => !h.adopted.some(a => a.name === n)),
    removedTypes: orphans.map(t => t.name),
    renamedApis, ambiguousApis, adopted: h.adopted, stale,
  };
}

/**
 * A collection with only classes (no services): the classes the domain has in its schema
 * (`acme.crm.domain.clientMaster.v1.schema`) - the domain's version of each, under the id the
 * collection gives it (same class or name), with the description it gave; one only the
 * collection has stays. `null`: the domain has no class there.
 */
export function syncClasses(c: ServiceCollectionSpec, model: Model | null, drop: ReadonlySet<string> = new Set()): CatalogSync | null {
  const pkg = `${collectionPackage(apiOf(c))}.schema`;
  const there = (model?.domainTypes ?? []).filter(d => d.pkg === pkg && !d.owner && (d.kind === 'case' || d.kind === 'enum' || d.kind === 'alias'));
  if (!there.length) return null;
  const conv = new Converter(model?.domainTypes ?? [], collectionPackage(apiOf(c)), model);
  for (const d of there) conv.convert(d, {});
  const own = c.types.filter(t => !t.interactionId);
  // fresh id → the id the collection has for it
  const ids = new Map<string, string>();
  for (const t of conv.types) {
    const hit = own.find(x => t.domainId && x.domainId === t.domainId) ?? own.find(x => !x.domainId && x.name === t.name);
    if (hit) ids.set(t.id, hit.id);
  }
  const mapType = (type: string) => ids.get(type) ?? type;
  const types = new Map(c.types.map(t => [t.id, t]));
  const addedTypes: string[] = [];
  const updated: string[] = [];
  for (const t of conv.types) {
    const id = ids.get(t.id) ?? t.id;
    const cur = types.get(id);
    const next = { ...fieldTypes({ ...t, id }, mapType), ...(cur?.description && !t.description ? { description: cur.description } : {}) };
    if (!cur) addedTypes.push(t.name);
    else if (JSON.stringify(cur) !== JSON.stringify(next)) updated.push(t.name);
    types.set(id, next);
  }
  // own classes the domain does not have (any more) - deleted or moved in the project: they stay,
  // unless the user deletes them; the export would write them again, with what they had then
  const fresh = new Set(conv.types.map(t => ids.get(t.id) ?? t.id));
  const inDomain = new Set((model?.domainTypes ?? []).map(t => t.id));
  const stale: Stale[] = [...types.values()]
    .filter(t => !t.interactionId && !fresh.has(t.id) && !(t.domainId && inDomain.has(t.domainId)))
    .map(t => ({ id: t.id, name: t.name, kind: 'type' }));
  const gone = new Set(stale.filter(x => drop.has(x.id)).map(x => x.id));
  return {
    spec: { ...c, types: [...types.values()].filter(t => !gone.has(t.id)) }, added: [], updated, removed: [], addedTypes, removedTypes: [],
    renamedApis: [], ambiguousApis: [], adopted: [], stale,
  };
}

/**
 * The cases of an In or Out that is an enum: those of the domain with their fields (the ids and
 * the description the collection gave them), then the fields and cases only the collection has.
 */
function syncCases(cur: TypeDef, dom: TypeDef, map: (type: string) => string): NonNullable<TypeDef['values']> {
  const shared = new Set((dom.fields ?? []).map(f => f.name));
  const fromDomain = (dom.values ?? []).map(dv => {
    const old = cur.values?.find(v => v.name === dv.name);
    const fields = (dv.fields ?? []).map(df => {
      const o = old?.fields?.find(x => x.name === df.name);
      return { ...df, ...(o ? { id: o.id } : {}), type: map(df.type) };
    });
    const extra = (old?.fields ?? []).filter(x => !shared.has(x.name) && !fields.some(d => d.name === x.name));
    const all = [...fields, ...extra];
    const { fields: _, ...rest } = { ...old, ...dv };
    return { ...rest, ...(old?.description && !dv.description ? { description: old.description } : {}), ...(all.length ? { fields: all } : {}) };
  });
  const own = (cur.values ?? []).filter(v => !fromDomain.some(d => d.name === v.name));
  return [...fromDomain, ...own];
}

/** The ids of the types the services of a collection use — In, Out, bodies, parameters and what they reach. */
function usedTypes(c: ServiceCollectionSpec): Set<string> {
  const out = new Set<string>();
  for (const s of c.services) for (const id of typesOf(s, c.types)) out.add(id);
  return out;
}

/**
 * The company/project prefixes to choose from for a collection or an orchestration —
 * the projects with services first (the services in the folder, the service projects of
 * the catalog), then the others as for a process (project folders, the catalog's
 * processes, the specifications in the folder); each part sorted. Without the company's
 * own project (`projectChoices`).
 */
export function knownProjects(
  model: Model | null,
  serviceProjects: Array<string | undefined>,
  processProjects: Array<string | undefined>,
): string[] {
  const services = knownPrefixes(null, [...serviceProjects, ...catalogProjects(model).map(p => p.project)]);
  const others = knownPrefixes(model, processProjects).filter(p => !services.includes(p));
  return projectChoices([...services, ...others]);
}
