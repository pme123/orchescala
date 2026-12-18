// The runs of the studio in React: the config asked once per page (`GET /platform/config`, config.ts) -
// off until it answered, and when there is none; and the status of the project of the open folder,
// asked again every few seconds. A run that is open locks the spec of its project (lock.ts).
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { callPlatform, loadPlatformConfig, NO_STATUS, parsePlatformConfig, PLATFORM_OFF, PLATFORM_REFRESH_PATH, platformPath, runOpen, type PlatformConfig, type ProjectStatus } from './config';
import { setLockedProject } from './lock';

// once per page
const state: { config: PlatformConfig; asked: Promise<PlatformConfig> | undefined } = { config: PLATFORM_OFF, asked: undefined };
const listeners = new Set<() => void>();

/** The config of the studio, asked once per page - for what needs it before a component shows it (the
  * storage «Studio» that is opened again at the start). */
export const platformConfigOnce = (): Promise<PlatformConfig> => {
  state.asked ??= loadPlatformConfig().then(c => {
    state.config = c;
    listeners.forEach(l => l());
    return c;
  });
  return state.asked;
};

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  if (typeof window !== 'undefined') void platformConfigOnce();
  return () => { listeners.delete(onChange); };
};

/** «Neu lesen» (step 6.8): the studio reads its repos again - the projects after it, for every component that
  * shows them; or why it did not work. */
export async function refreshPlatformConfig(fetchFn: typeof fetch = fetch): Promise<{ ok: PlatformConfig } | { error: string }> {
  const r = await callPlatform<unknown>(PLATFORM_REFRESH_PATH, {}, fetchFn);
  if ('error' in r) return r;
  const config = parsePlatformConfig(r.ok);
  state.config = config;
  state.asked = Promise.resolve(config);
  listeners.forEach(l => l());
  return { ok: config };
}

/** The runs of the studio - off until it answered, and when there is none. */
export function usePlatformConfig(): PlatformConfig {
  return useSyncExternalStore(subscribe, () => state.config, () => PLATFORM_OFF);
}

/** How often the status is asked: while a run is open, and otherwise (another RE may have started one).
  * `?runpoll=<ms>` for tests. */
const OPEN_MS = 5000;
const IDLE_MS = 30000;
const pollMs = (open: boolean) => {
  const fixed = typeof location === 'undefined' ? NaN : Number(new URLSearchParams(location.search).get('runpoll'));
  return fixed > 0 ? fixed : open ? OPEN_MS : IDLE_MS;
};

/** The last run and the open work of `project` - none without a project. `lock`: an open run locks the spec of
  * the project (lock.ts) - the header does; the overview of the projects only shows the status. */
export function useProjectStatus(project: string | undefined, { lock = true }: { lock?: boolean } = {}) {
  const [value, setValue] = useState<ProjectStatus>(NO_STATUS);
  const refresh = useCallback(async () => {
    if (!project) return;
    const r = await callPlatform<ProjectStatus>(platformPath(project, 'status'));
    if ('ok' in r) setValue(r.ok);
  }, [project]);
  const open = runOpen(value.status);
  useEffect(() => {
    if (!project) {
      setValue(NO_STATUS);
      return;
    }
    void refresh();
    const timer = setInterval(() => void refresh(), pollMs(open));
    return () => clearInterval(timer);
  }, [project, open, refresh]);
  useEffect(() => {
    if (!lock) return;
    setLockedProject(project && open ? project : undefined);
    return () => setLockedProject(undefined);
  }, [project, open, lock]);
  return { value, setValue, refresh };
}
