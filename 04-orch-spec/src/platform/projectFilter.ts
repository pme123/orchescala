// The project as a filter of the lists (step 6.9): the processes, services and pages show everything of the
// spec - with a project chosen, its entries only. One filter for all lists, as with the epics; the head of each
// list has it (SpecList.tsx), with the projects of the studio too: also one that has nothing yet.
// What is created meanwhile is suggested for that project, and «Auf Testumgebung» is its run.
// One per tab: kept in the session storage over a reload - a second tab may look at another project.
import { useSyncExternalStore } from 'react';
import { sameProject } from './projectName';

const KEY = 'orch-spec.projectFilter';

const read = (): string | undefined => {
  try { return sessionStorage.getItem(KEY)?.trim() || undefined; } catch { return undefined; }
};

const state: { project: string | undefined } = { project: typeof window === 'undefined' ? undefined : read() };
const listeners = new Set<() => void>();

/** Shows `project` only - none: all projects. */
export function setProjectFilter(project: string | undefined): void {
  const p = project?.trim() || undefined;
  try {
    if (p) sessionStorage.setItem(KEY, p);
    else sessionStorage.removeItem(KEY);
  } catch { /* without the storage it holds until the reload */ }
  if (state.project === p) return;
  state.project = p;
  listeners.forEach(l => l());
}

/** The project of the filter, outside of React. */
export const projectFilterNow = (): string | undefined => state.project;

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => { listeners.delete(onChange); };
};

/** The project of the filter - none: all projects. */
export const useProjectFilter = (): string | undefined => useSyncExternalStore(subscribe, () => state.project, () => undefined);

/** Does an entry of `project` pass the filter - the studio writes the name in lower case, the spec as the
  * company does (projectName.ts). An entry without a project only shows without a filter. */
export const inProjectFilter = (filter: string | undefined, project: string | null | undefined): boolean =>
  !filter || sameProject(project, filter);

/** The projects to choose from, by name with their number of entries: those of the entries as the spec writes
  * them, then what else is `known` - also without an entry. */
export function filterProjects(ofEntries: (string | undefined)[], known: string[]): { name: string; n: number }[] {
  const named = [...ofEntries, ...known].map(p => p?.trim()).filter((p): p is string => !!p);
  return named.filter((p, i) => named.findIndex(q => sameProject(q, p)) === i).sort((a, b) => a.localeCompare(b, 'de'))
    .map(name => ({ name, n: ofEntries.filter(p => sameProject(p, name)).length }));
}
