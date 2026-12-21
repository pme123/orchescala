// The project the RE works on (step 6.9): orch-spec begins - when the studio has runs - with the overview of
// its projects (ProjectsView.tsx), and opening one opens the spec of the studio for it. The lists then show
// that project only, a new process or orchestration belongs to it, and «Auf Testumgebung» is always its run.
// One per tab: kept in the session storage, so that a reload stays in the project - a second tab may work
// on another one.
import { useSyncExternalStore } from 'react';
import { sameProject } from './projectName';

const KEY = 'orch-spec.openProject';

const read = (): string | undefined => {
  try { return sessionStorage.getItem(KEY)?.trim() || undefined; } catch { return undefined; }
};

const state: { project: string | undefined } = { project: typeof window === 'undefined' ? undefined : read() };
const listeners = new Set<() => void>();

/** Opens `project` - none: back to the overview, or a folder with all its projects. */
export function setOpenProject(project: string | undefined): void {
  const p = project?.trim() || undefined;
  try {
    if (p) sessionStorage.setItem(KEY, p);
    else sessionStorage.removeItem(KEY);
  } catch { /* without the storage it holds until the reload */ }
  if (state.project === p) return;
  state.project = p;
  listeners.forEach(l => l());
}

/** The open project, outside of React (the start of the store). */
export const openProjectNow = (): string | undefined => state.project;

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => { listeners.delete(onChange); };
};

/** The open project - none: no project is open (a folder, SharePoint, or the overview). */
export const useOpenProject = (): string | undefined => useSyncExternalStore(subscribe, () => state.project, () => undefined);

/** Does an entry of `project` show: everything without an open project, otherwise only its own - the studio
  * writes the name in lower case, the spec as the company does (projectName.ts). An entry without a project
  * shows in every one («ohne Projekt»): otherwise nobody would find it to give it one. */
export const ofOpenProject = (open: string | undefined, project: string | null | undefined): boolean =>
  !open || !project?.trim() || sameProject(project, open);
