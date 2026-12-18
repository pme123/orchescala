// The spec of a project is locked while a run of the studio for it is running or waiting (E25):
// everything that may edit asks here too (usePermissions in auth.tsx). A folder can hold the specs of
// several projects - only what belongs to the project of the run is locked, the rest stays free.
// One switch per page, set by the status of the run.
import { useSyncExternalStore } from 'react';
import { sameProject } from './projectName';

const state: { project: string | undefined } = { project: undefined };
const listeners = new Set<() => void>();

/** The project a run is open for - none: nothing is locked. */
export function setLockedProject(project: string | undefined): void {
  if (state.project === project) return;
  state.project = project;
  listeners.forEach(l => l());
}

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => { listeners.delete(onChange); };
};

/** The project whose spec is locked by a run - none: nothing is. */
export const useLockedProject = (): string | undefined => useSyncExternalStore(subscribe, () => state.project, () => undefined);

/** Is what belongs to `project` locked? A spec without a project belongs to none - it is free. */
export const lockedBy = (locked: string | undefined, project: string | null | undefined): boolean =>
  locked !== undefined && sameProject(project, locked);
