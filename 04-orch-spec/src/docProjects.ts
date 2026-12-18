// The projects of orch-doc: on the site of a company it lies one level above this app
// (`…/site/index.json`, `…/site/<company>/docs.json` - see 04-orch-doc/src/types.ts). It knows what
// the catalog here does not: the groups of the projects, their order and the released version.
import { useEffect, useState } from 'react';
import { projectChoices } from './stepIds';

export interface DocProject { name: string; group: string; color?: string; version?: string }

type Json = Record<string, unknown>;
const list = (x: unknown): Json[] => (Array.isArray(x) ? x.filter((v): v is Json => !!v && typeof v === 'object') : []);
const text = (x: unknown): string => (typeof x === 'string' ? x : '');

/** The projects of one `docs.json`, in the order of its groups. */
export function projectsOfDocs(docs: unknown): DocProject[] {
  const d = (docs ?? {}) as Json;
  const groups = list(d.groups).map(g => text(g.name));
  const rank = (g: string) => (groups.includes(g) ? groups.indexOf(g) : groups.length);
  return list(d.projects).filter(p => text(p.name)).map((p): DocProject => {
    const [color, version] = [text(p.color), text(p.version) || text(p.workerVersion)];
    return { name: text(p.name), group: text(p.group), ...(color && color !== 'white' ? { color } : {}), ...(version ? { version } : {}) };
  }).sort((a, b) => rank(a.group) - rank(b.group));
}

async function read(): Promise<DocProject[]> {
  const json = async (url: string): Promise<Json> => { const r = await fetch(url, { cache: 'no-cache' }); return r.ok ? await r.json() as Json : {}; };
  const companies = list((await json('../index.json')).companies).map(c => text(c.id)).filter(id => /^[\w.-]+$/.test(id));
  const all = await Promise.all(companies.map(id => json(`../${id}/docs.json`).then(projectsOfDocs, () => [])));
  return all.flat().filter((p, i, l) => l.findIndex(x => x.name === p.name) === i);
}

const cache: { current?: Promise<DocProject[]> } = {};
/** Read once, when somebody needs it. Without orch-doc (a folder, the single file): none. */
export function useDocProjects(): DocProject[] {
  const [projects, setProjects] = useState<DocProject[]>([]);
  useEffect(() => {
    const alive = { current: true };
    cache.current ??= read().catch(() => []);
    void cache.current.then(p => { if (alive.current) setProjects(p); });
    return () => { alive.current = false; };
  }, []);
  return projects;
}

export interface ProjectGroup { label: string; projects: DocProject[] }

/** The projects to choose from: those of orch-doc in its groups, then what only this app knows. */
export function projectGroups(known: string[], all: DocProject[]): ProjectGroup[] {
  const docs = all.filter(p => projectChoices([p.name]).length > 0);
  const groups = [...new Set(docs.map(p => p.group))].map(g => ({ label: g || 'Orch Doc', projects: docs.filter(p => p.group === g) }));
  const rest = known.filter(k => !docs.some(p => p.name === k)).map(name => ({ name, group: '' }));
  return [...groups, ...(rest.length ? [{ label: docs.length ? 'Nicht in Orch Doc' : 'Projekte', projects: rest }] : [])];
}
