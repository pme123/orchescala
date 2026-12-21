// The projects the studio finds in Git (step 6.8), in the admin area: which ones, when it read the repos the last
// time and what went wrong - and «Neu lesen», for a project that should be there before the next reading.
import { AlertTriangle, GitBranch, Loader2, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { AdminSection, StateChip, type AdminTone } from '../components/adminUi';
import { cls } from '../ui';
import type { PlatformConfig } from './config';
import { refreshPlatformConfig } from './usePlatform';

/** The state of the section - none: the studio does not look for projects in Git. */
export function gitProjectsState(config: PlatformConfig): { tone: AdminTone; label: string; detail?: string } | undefined {
  const d = config.discovery;
  if (!d) return undefined;
  const n = config.projects.length;
  const label = `${n} ${n === 1 ? 'Projekt' : 'Projekte'}`;
  return d.problems.length
    ? { tone: 'warn', label, detail: `${d.problems.length} ${d.problems.length === 1 ? 'Problem' : 'Probleme'} beim Lesen` }
    : { tone: 'ok', label, detail: d.readAt ? `gelesen ${when(d.readAt)}` : 'noch nicht gelesen' };
}

/** «15:04» today, «17.12., 15:04» before. */
const when = (iso: string, now = new Date()): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const time = d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString('de-CH', { day: '2-digit', month: '2-digit' })}, ${time}`;
};

export default function GitProjectsAdmin({ config, isDark }: { config: PlatformConfig; isDark: boolean }) {
  const c = cls(isDark);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const state = gitProjectsState(config);
  if (!state || !config.discovery) return null;
  const { problems, push } = config.discovery;
  const read = async () => {
    setReading(true); setError('');
    const r = await refreshPlatformConfig();
    setReading(false);
    if ('error' in r) setError(r.error);
  };
  return (
    <AdminSection id="git-projects" icon={<GitBranch size={13} />} title="Projekte aus Git" isDark={isDark}
      state={<StateChip tone={state.tone} label={state.label} isDark={isDark} title={state.detail} />}
      hint={`Das Studio findet sie in den Repos der Firma: jeder Ordner mit einer PROJECT.conf. Es liest sie ${push ? 'bei jedem Push und ' : ''}alle paar Minuten.`}
      action={
        <button onClick={() => void read()} disabled={reading} title="Die Repos jetzt lesen – ein neues Projekt erscheint dann im Filter der Listen"
          className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded border disabled:opacity-50 ${c.btn}`}>
          {reading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />} Neu lesen
        </button>
      }>
      <p className={`text-[11px] ${c.muted}`}>{state.tone === 'ok' && state.detail ? `Zuletzt ${state.detail}: ` : ''}
        <span className={`font-mono ${c.muted2}`}>{config.projects.map(p => p.name).join(', ') || 'noch kein Projekt'}</span>
      </p>
      {[...problems, ...(error ? [error] : [])].map(p => (
        <p key={p} className={`flex items-start gap-1.5 text-[11px] ${isDark ? 'text-amber-300' : 'text-amber-800'}`}>
          <AlertTriangle size={11} className="flex-shrink-0 mt-0.5" /> <span className="break-all">{p}</span>
        </p>
      ))}
    </AdminSection>
  );
}
