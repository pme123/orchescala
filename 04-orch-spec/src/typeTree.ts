// The class list as a tree: a class in the companion of another (`Docs.`Contract-A`.Data`)
// stands under that one, in its objects - pure functions, so the list only renders them.
import { nestedIndex, scalaPath, type NestedAt } from './scala';
import type { TypeDef } from './types';

/** a class of the lists «Klassen» / «Auswahlen» — not In, Out, InitIn, InConfig or one of an interaction */
export const ownClass = (t: TypeDef) => !t.root && !t.processOut && !t.initIn && !t.inConfig && !t.interactionId;

/** the own name of a class with a path (`Docs.`Contract-A`.Data` → `Data`) */
export const ownName = (name: string) => scalaPath(name).pop() ?? name;

/** The nested classes of a list, once: per class the ones in its companion, per class its place */
export interface Nesting { byHost: Map<string, NestedAt[]>; placed: Map<string, NestedAt> }
export function nesting(types: TypeDef[]): Nesting {
  const byHost = new Map<string, NestedAt[]>();
  for (const [host, kids] of nestedIndex(types)) {
    const own = kids.filter(k => ownClass(k.type) && ownClass(k.host));
    if (own.length) byHost.set(host, own);
  }
  return { byHost, placed: new Map([...byHost.values()].flat().map(at => [at.type.id, at])) };
}

/** listed on its own — a class in the companion of a listed one stands under that one */
export const listedType = (t: TypeDef, n: Nesting) => ownClass(t) && !n.placed.has(t.id);

/** A level of the tree: its classes, then its objects - `count` all classes below it */
export interface NestNode { key: string; name: string; types: TypeDef[]; objects: NestNode[]; count: number }

/** The classes in the companion of `host` as a tree by their objects (`Docs` ⏎ `` `Contract-A` `` ⏎ `Data`) */
export function nestTree(host: TypeDef, n: Nesting): NestNode {
  const root: NestNode = { key: host.id, name: host.name, types: [], objects: [], count: 0 };
  for (const at of n.byHost.get(host.id) ?? []) {
    let node = root;
    node.count++;
    for (const o of at.objects) {
      let next = node.objects.find(x => x.name === o);
      if (!next) { next = { key: `${node.key}/${o}`, name: o, types: [], objects: [], count: 0 }; node.objects.push(next); }
      next.count++;
      node = next;
    }
    node.types.push(at.type);
  }
  const sort = (x: NestNode) => {
    x.types.sort((a, b) => a.name.localeCompare(b.name));
    x.objects.sort((a, b) => a.name.localeCompare(b.name));
    x.objects.forEach(sort);
  };
  sort(root);
  return root;
}

/** the keys of the levels above a nested class - open, so that a selected one is seen */
export function pathKeys(id: string | null | undefined, n: Nesting): string[] {
  const at = id ? n.placed.get(id) : undefined;
  if (!at) return [];
  return at.objects.reduce((keys, o) => [...keys, `${keys[keys.length - 1]}/${o}`], [at.host.id]);
}

/** `open` with `keys` added — the same set if nothing is new (no new render) */
export function withOpen(open: Set<string>, keys: string[]): Set<string> {
  return keys.every(k => open.has(k)) ? open : new Set([...open, ...keys]);
}
