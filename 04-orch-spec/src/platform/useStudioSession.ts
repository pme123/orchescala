// The session of the studio in React (session.ts): asked once per page - «no login» until it answered, and
// when there is no studio.
import { useSyncExternalStore } from 'react';
import { loadStudioSession, NO_SESSION, type StudioSession } from './session';

// once per page
const state: { session: StudioSession; started: boolean } = { session: NO_SESSION, started: false };
const listeners = new Set<() => void>();

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  if (!state.started && typeof window !== 'undefined') {
    state.started = true;
    void loadStudioSession().then(s => {
      state.session = s;
      listeners.forEach(l => l());
    });
  }
  return () => { listeners.delete(onChange); };
};

/** Who is signed in at the studio - «no login» until it answered, and when there is none. */
export function useStudioSession(): StudioSession {
  return useSyncExternalStore(subscribe, () => state.session, () => NO_SESSION);
}
