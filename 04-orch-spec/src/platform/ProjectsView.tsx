// The overview of the projects (step 6.9): orch-spec begins here when the studio has runs - with the projects
// the studio knows, from Git (step 6.8) or as configured. Per project its state (the open work, the last run,
// the test environment) and the ways in: «Neuer Prozess», «Prozesse», «Services», «Service-Orchestrierung».
// Opening a project opens the spec of the studio for it (openProject.ts) - no folder to choose. A project that
// keeps its spec elsewhere (a folder, SharePoint) says so; the choice of a folder is one click away.
import { AlertTriangle, Boxes, Database, ExternalLink, FilePlus2, FolderOpen, GitBranch, Loader2, RefreshCw, Workflow } from 'lucide-react';
import { useState } from 'react';
import { cls } from '../ui';
import { runLabel, type PlatformConfig, type PlatformProject } from './config';
import { refreshPlatformConfig, useProjectStatus } from './usePlatform';

/** Where opening a project leads. */
export type ProjectEntry = 'newProcess' | 'processes' | 'services' | 'orchestration';

/** «15:04» today, «17.12., 15:04» before. */
const when = (iso: string, now = new Date()): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const time = d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString('de-CH', { day: '2-digit', month: '2-digit' })}, ${time}`;
};

export default function ProjectsView({ isDark, config, canEdit, onOpen, onOtherSpec }: {
  isDark: boolean;
  config: PlatformConfig;
  /** may change the spec (`spec.edit`, or a studio without login) - otherwise no way in that creates something */
  canEdit: boolean;
  onOpen: (project: string, entry: ProjectEntry) => void;
  /** a folder or SharePoint instead - the choice of before */
  onOtherSpec: () => void;
}) {
  const c = cls(isDark);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState('');
  const inStudio = new Set(config.studioSpec?.projects ?? []);
  const discovery = config.discovery;
  const read = async () => {
    setReading(true); setReadError('');
    const r = await refreshPlatformConfig();
    setReading(false);
    if ('error' in r) setReadError(r.error);
  };

  return (
    <div className="max-w-5xl mx-auto px-6 py-6">
      <div className="flex items-center gap-3 mb-1">
        <h1 className={`text-sm font-semibold uppercase tracking-widest ${c.muted2}`}>Projekte</h1>
        <span className={`text-[11px] ${c.muted}`}>{config.projects.length}</span>
        {discovery && canEdit && (
          <button onClick={() => void read()} disabled={reading}
            title="Die Repos der Firma jetzt lesen – ein neues Projekt mit seiner PROJECT.conf erscheint dann hier"
            className={`ml-auto flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border disabled:opacity-50 ${c.btn}`}>
            {reading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Neu lesen
          </button>
        )}
      </div>
      <p className={`text-[11px] mb-4 ${c.muted}`}>
        Die Projekte, die das Studio kennt{discovery ? ' – aus den Repos der Firma: jeder Ordner mit einer PROJECT.conf ist eines' : ''}.
        {' '}Ein Projekt öffnen heisst seine Spez öffnen; die Listen zeigen dann nur dieses Projekt, und «Auf Testumgebung» gilt ihm.
        {discovery && (
          <span className="block mt-0.5">
            {discovery.readAt ? <>Gelesen {when(discovery.readAt)}</> : 'Noch nicht gelesen'}
            {' · '}{discovery.push ? 'wieder bei jedem Push' : 'wieder alle paar Minuten'}
          </span>
        )}
      </p>

      {[...(discovery?.problems ?? []), ...(readError ? [readError] : [])].map(p => (
        <div key={p} className={`mb-2 flex items-start gap-1.5 text-[11px] px-2 py-1.5 rounded border ${isDark ? 'border-amber-500/40 bg-amber-500/10 text-amber-300' : 'border-amber-300 bg-amber-50 text-amber-800'}`}>
          <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" /> <span className="break-all">{p}</span>
        </div>
      ))}

      {config.projects.length === 0 ? (
        <p className={`text-[11px] ${c.muted}`}>
          Das Studio kennt noch kein Projekt.{discovery ? ' Ein Projekt kommt dazu, sobald es mit seiner PROJECT.conf im Repo liegt.' : ''}
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {config.projects.map(p => (
            <ProjectCard key={p.name} isDark={isDark} project={p} inStudio={inStudio.has(p.name)} canEdit={canEdit}
              onOpen={entry => onOpen(p.name, entry)} onOtherSpec={onOtherSpec} />
          ))}
        </div>
      )}

      <button onClick={onOtherSpec}
        className={`mt-5 flex items-center gap-1.5 text-[11px] underline-offset-2 hover:underline ${c.muted}`}>
        <FolderOpen size={12} /> Eine andere Spez öffnen – ein Ordner oder SharePoint
      </button>
    </div>
  );
}

function ProjectCard({ isDark, project, inStudio, canEdit, onOpen, onOtherSpec }: {
  isDark: boolean; project: PlatformProject; inStudio: boolean; canEdit: boolean;
  onOpen: (entry: ProjectEntry) => void; onOtherSpec: () => void;
}) {
  const c = cls(isDark);
  // only the state: the lock of a run is the header's, for the project that is open
  const { value: { status, work } } = useProjectStatus(project.name, { lock: false });
  const tone = !status ? c.muted
    : status.state === 'waiting' || (status.kind === 'release' && status.state === 'error') ? (isDark ? 'text-amber-300' : 'text-amber-700')
    : status.state === 'running' ? (isDark ? 'text-sky-300' : 'text-sky-700')
    : status.state === 'ok' ? (isDark ? 'text-emerald-300' : 'text-emerald-700')
    : c.muted;
  const entry = (key: ProjectEntry, icon: React.ReactNode, label: string, title: string, primary = false) => (
    <button key={key} onClick={() => onOpen(key)} title={title}
      className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border ${primary ? `border-transparent font-semibold ${c.btnPrimary}` : c.btn}`}>
      {icon} {label}
    </button>
  );
  return (
    <div data-project={project.name} className={`flex flex-col rounded-lg border p-4 ${c.border2}`}>
      <div className="flex items-center gap-2">
        <span className={`text-xs font-semibold font-mono truncate ${c.text}`} title={project.name}>{project.name}</span>
        <span title={inStudio ? 'Die Spez des Projekts liegt im Studio' : 'Die Spez des Projekts liegt nicht im Studio – in einem Ordner oder in SharePoint'}
          className={`ml-auto flex-shrink-0 inline-flex items-center gap-1 text-[10px] px-1.5 py-px rounded border ${c.border2} ${c.muted}`}>
          {inStudio ? <Database size={10} /> : <FolderOpen size={10} />} {inStudio ? 'Studio' : 'Ordner'}
        </span>
      </div>
      <div className="mt-1.5 space-y-0.5 text-[11px]">
        <div className={`flex items-center gap-1.5 ${c.muted2}`}>
          <GitBranch size={11} className="flex-shrink-0" />
          {work
            ? <span className="truncate">Offene Arbeit «{work.work}»{work.released ? ' – freigegeben, noch nicht abgeschlossen' : work.rounds.length ? ` – ${work.rounds.length} ${work.rounds.length === 1 ? 'Lauf' : 'Läufe'} ok` : ''}</span>
            : <span className={c.muted}>Keine offene Arbeit</span>}
        </div>
        {status && <div className={`truncate ${tone}`} title={status.error?.message ?? ''}>Letzter Lauf: {runLabel(status)}</div>}
        {project.testUrl && (
          <a href={project.testUrl} target="_blank" rel="noopener noreferrer"
            className={`inline-flex items-center gap-1 underline-offset-2 hover:underline ${c.muted2}`}>
            <ExternalLink size={11} /> Testumgebung
          </a>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {inStudio ? (
          <>
            {canEdit && entry('newProcess', <FilePlus2 size={12} />, 'Neuer Prozess', 'Einen Prozess in diesem Projekt anlegen', true)}
            {entry('processes', <Workflow size={12} />, 'Prozesse', 'Die Prozesse dieses Projekts')}
            {entry('services', <Boxes size={12} />, 'Services', 'Die Service Collections und Orchestrierungen dieses Projekts')}
            {canEdit && entry('orchestration', <Workflow size={12} />, 'Service-Orchestrierung', 'Eine Service-Orchestrierung in diesem Projekt anlegen – ein Worker, der Services aufruft')}
          </>
        ) : (
          <button onClick={onOtherSpec}
            title="Die Spez dieses Projekts liegt nicht im Studio – den Ordner oder SharePoint öffnen, wo sie liegt"
            className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded border ${c.btn}`}>
            <FolderOpen size={12} /> Ordner oder SharePoint öffnen
          </button>
        )}
      </div>
    </div>
  );
}
