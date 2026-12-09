// The classes of the domain catalog as the FEEL → Scala translator reads types: a `TypeDef` each,
// its fields typed by reference (`dom:…`). The translator walks the classes of the model only -
// with these it follows a path into a class of the catalog too (`renters[1].newAddress.street`)
// and builds one from a context. Only what the seeds reach.
import { SCALA_TYPES, type DomainType, type Field, type Model, type TypeDef } from './types.ts';
import { DOMAIN_PREFIX, domainRef } from './serviceTypes.ts';
import { resolveType } from './interactions.ts';
import { typeShape } from './scalaTypes.ts';

/** A type known only by the import of a catalog class */
const EXTERNAL = 'ext:';
const isScalar = (t: string) => (SCALA_TYPES as readonly string[]).includes(t);

/** The catalog classes the types of the model reach (through their fields, and on) - as TypeDefs. */
export function catalogClasses(types: TypeDef[], model: Model | null): TypeDef[] {
  if (!model?.domainTypes?.length) return [];
  let byRef: Map<string, DomainType> | null = null;
  const find = (ref: string) => (byRef ??= new Map(model.domainTypes!.map(d => [domainRef(d.id), d]))).get(ref);
  const out = new Map<string, TypeDef>();
  const queue = types.flatMap(t => [...(t.fields ?? []), ...(t.values ?? []).flatMap(v => v.fields ?? [])]).map(f => f.type);
  while (queue.length) {
    const ref = queue.pop()!;
    if (!ref?.startsWith(DOMAIN_PREFIX) || out.has(ref)) continue;
    const d = find(ref);
    if (!d) continue;
    if (d.kind === 'enum' && !d.cases?.length) {
      out.set(ref, { id: ref, name: d.name, kind: 'enum', values: (d.values ?? []).map(name => ({ name })), qualified: `${d.pkg}.${d.name}` } as TypeDef);
      continue;
    }
    if (d.kind !== 'case') continue;
    const fields: Field[] = (d.fields ?? []).map(p => {
      const shape = typeShape(p.type);
      const hit = shape.map ? null : resolveType(shape.base, model, d.pkg);
      // a type the catalog lacks but the file imports (`acme.shared.domain.DispatchType`): taken as an
      // enum whose cases are not known - a text for it is one of its cases
      const imported = hit || shape.map || isScalar(shape.base) ? undefined : (d.imports ?? []).find(i => i.endsWith(`.${shape.base}`));
      if (imported && !out.has(`${EXTERNAL}${imported}`)) {
        out.set(`${EXTERNAL}${imported}`, { id: `${EXTERNAL}${imported}`, name: shape.base, kind: 'enum', values: [], qualified: imported, openCases: true } as TypeDef);
      }
      const type = hit ? domainRef(hit.id) : imported ? `${EXTERNAL}${imported}` : shape.base;
      if (hit) queue.push(type);
      return { id: `${ref}#${p.name}`, name: p.name, type, ...(shape.optional ? { optional: true } : {}), ...(shape.collection ? { collection: true } : {}), ...(shape.map ? { map: true } : {}) } as Field;
    });
    // `qualified`: the constructor where nothing imports the class (the init worker)
    out.set(ref, { id: ref, name: d.name, kind: 'case', fields, qualified: `${d.pkg}.${d.name}` } as TypeDef);
  }
  return [...out.values()];
}
