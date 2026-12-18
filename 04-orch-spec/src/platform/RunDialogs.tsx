// The dialogs of the runs (E25) - a chunk of their own, loaded when one opens:
//   - the preview before «Auf Testumgebung» (P12): on the left what is new in the spec (spec with spec,
//     specDiff.ts), on the right what the merge will do in the code and whether there are conflicts; the
//     first run of a work asks for its name;
//   - the run: the status of every step, what failed with its log (in the colours of the terminal, its
//     addresses as links), go on or cancel;
//   - «Übergeben»: the pull request;
//   - «Freigeben»: what it does, then its run - it does not wait: what fails ends it, and it starts again;
//   - the comment to development (P11): a Teams message of the RE to whom the text mentions with «@», with
//     what orch-spec knows of the run - or, where Teams is not set up, the same text to copy.
// Every dialog can be made wider or narrower at its left and right edge; the width stays for the next time.
import { AlertTriangle, Check, Circle, Copy, ExternalLink, GitPullRequest, Info, Loader2, Lock, MessageSquare, Play, Rocket, Send, Tag, X } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth, useAuthor } from '../auth';
import { initialsOf, MentionTextarea } from '../components/Comments';
import { diffSpecFolders, formatSpecDiff, isEmptyDiff, type SpecDiff } from '../specDiff';
import { useStore, type DirectorySearchResult } from '../store';
import { TEAMS_SCOPES, teamsMock } from '../teams';
import type { DirectoryUser } from '../types';
import { cls } from '../ui';
import { appLink } from '../util';
import { collectSpec, memoryFolder, specOf } from './collect';
import { callPlatform, driftForCommit, driftNote, duration, PLAN_ACTION, planLine, platformPath, runOpen, WORK_NAME, workName, type PlatformProject, type Preview, type ProjectStatus, type RunStatus, type RunStep } from './config';
import { commentHtml, commentText, recipientsOf, runFacts } from './devComment';
import { logParts, type LogColor } from './logText';
import { sendComment, type Sent } from './sendComment';
import type { RunDialog } from './RunControls';

type Props = {
  isDark: boolean;
  project: PlatformProject;
  value: ProjectStatus;
  dialog: RunDialog;
  mayEdit: boolean;
  onDialog: (d: RunDialog | null) => void;
  onValue: (v: ProjectStatus) => void;
  onRefresh: () => Promise<void>;
};

/** The editors save a second after the last change - the preview takes the folder after that. */
const SAVE_WAIT_MS = 1200;
const ACTION = PLAN_ACTION;

/** Narrower than this a dialog cannot be drawn - its footer has two buttons side by side. */
const MIN_WIDTH = 360;
const widthKey = (name: RunDialog) => `orch-spec.runDialog.${name}.width`;

/** The width the viewer gave this dialog the last time - a convenience: without it the dialog has its own. */
function storedWidth(name: RunDialog): number | null {
  try {
    const n = Number(localStorage.getItem(widthKey(name)));
    return Number.isFinite(n) && n >= MIN_WIDTH ? n : null;
  } catch {
    return null;
  }
}

function storeWidth(name: RunDialog, width: number | null) {
  try {
    if (width === null) localStorage.removeItem(widthKey(name));
    else localStorage.setItem(widthKey(name), String(width));
  } catch {
    // no storage (private window): the width holds while the dialog is open
  }
}

const link = (isDark: boolean) => `underline ${isDark ? 'text-sky-300 hover:text-sky-200' : 'text-sky-700 hover:text-sky-900'}`;

function Shell({ isDark, name, icon, title, wide, busy, onClose, children, footer }: {
  isDark: boolean; name: RunDialog; icon: React.ReactNode; title: string; wide?: boolean; busy?: boolean; onClose: () => void; children: React.ReactNode; footer: React.ReactNode;
}) {
  const c = cls(isDark);
  const box = useRef<HTMLDivElement>(null);
  // a drag that ends outside of the dialog ends with a click on the backdrop - that must not close it
  const dragged = useRef(false);
  const [width, setWidth] = useState<number | null>(() => storedWidth(name));
  const resize = (e: React.PointerEvent) => {
    const el = box.current;
    if (!el) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    // the dialog is centred: an edge follows the pointer when the width is twice its distance to the centre
    const centre = r.left + r.width / 2;
    const move = (ev: PointerEvent) => {
      dragged.current = true;
      setWidth(Math.max(MIN_WIDTH, Math.round(2 * Math.abs(ev.clientX - centre))));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setTimeout(() => { dragged.current = false; }, 0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  useEffect(() => { storeWidth(name, width); }, [name, width]);
  const edge = (side: 'left-0 rounded-l-xl' | 'right-0 rounded-r-xl') => (
    <div role="separator" aria-orientation="vertical" aria-label="Breite ändern" title="Ziehen ändert die Breite – Doppelklick setzt sie zurück"
      onPointerDown={resize} onDoubleClick={() => setWidth(null)}
      className={`absolute top-0 h-full w-1.5 cursor-ew-resize transition-colors hover:bg-sky-500/40 ${side}`} />
  );
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-6" onClick={busy ? undefined : () => { if (!dragged.current) onClose(); }}>
      <div ref={box} role="dialog" aria-label={title} style={width ? { maxWidth: `min(${width}px, 100%)` } : undefined}
        className={`relative ${width ? '' : wide ? 'max-w-4xl' : 'max-w-lg'} w-full max-h-full flex flex-col rounded-xl border ${c.border2} ${c.panelStrong}`} onClick={e => e.stopPropagation()}>
        {edge('left-0 rounded-l-xl')}
        {edge('right-0 rounded-r-xl')}
        <div className={`flex items-center gap-2 px-5 py-3 border-b ${c.border}`}>
          <span className={c.muted2}>{icon}</span>
          <h3 className={`text-sm font-semibold flex-1 ${c.text}`}>{title}</h3>
          <button onClick={onClose} disabled={busy} title="Schliessen" className={`p-1 rounded ${c.muted} hover:opacity-100 disabled:opacity-30`}><X size={14} /></button>
        </div>
        <div className="px-5 py-4 space-y-3 overflow-auto">{children}</div>
        <div className={`flex items-center gap-2 px-5 py-3 border-t ${c.border}`}>{footer}</div>
      </div>
    </div>
  );
}

/** The colours of a terminal, readable on the background of the dialog in both themes. */
const LOG_COLOR: Record<LogColor, { dark: string; light: string }> = {
  red: { dark: 'text-rose-300', light: 'text-rose-700' },
  green: { dark: 'text-emerald-300', light: 'text-emerald-700' },
  yellow: { dark: 'text-amber-300', light: 'text-amber-700' },
  blue: { dark: 'text-sky-300', light: 'text-sky-700' },
  magenta: { dark: 'text-fuchsia-300', light: 'text-fuchsia-700' },
  cyan: { dark: 'text-cyan-300', light: 'text-cyan-700' },
  gray: { dark: 'text-white/40', light: 'text-black/40' },
};

/** The log of the failed step as a terminal shows it: colours, and the addresses in it open in a new tab. */
function Log({ isDark, log }: { isDark: boolean; log: string }) {
  const parts = useMemo(() => logParts(log), [log]);
  return (
    <pre data-run="log" className="mt-1 max-h-[50vh] overflow-auto whitespace-pre-wrap break-words font-mono">
      {parts.map((part, i) => {
        const look = `${part.color ? LOG_COLOR[part.color][isDark ? 'dark' : 'light'] : ''} ${part.bold ? 'font-semibold' : ''}`.trim();
        return part.href ? <a key={i} href={part.href} target="_blank" rel="noreferrer" className={link(isDark)}>{part.text}</a>
          : look ? <span key={i} className={look}>{part.text}</span>
          : <Fragment key={i}>{part.text}</Fragment>;
      })}
    </pre>
  );
}

const Problem = ({ isDark, text }: { isDark: boolean; text: string }) => (
  <p className={`flex items-start gap-1.5 text-[11px] px-2 py-1 rounded border whitespace-pre-wrap ${isDark ? 'border-rose-500/40 bg-rose-500/10 text-rose-300' : 'border-rose-300 bg-rose-50 text-rose-700'}`}>
    <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" /> <span>{text}</span>
  </p>
);

function PreviewDialog(p: Props) {
  const c = cls(p.isDark);
  const { getBackend } = useStore();
  const author = useAuthor();
  const [loaded, setLoaded] = useState<{ preview: Preview; diff: SpecDiff; skipped: string[] } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [work, setWork] = useState('');
  const [summary, setSummary] = useState('');

  useEffect(() => {
    const gone = { value: false };
    void (async () => {
      const be = getBackend();
      if (!be) return setError('Kein Ordner offen.');
      await new Promise(done => setTimeout(done, SAVE_WAIT_MS));
      const { files, skipped } = await collectSpec(be, p.project.name);
      const r = await callPlatform<Preview>(platformPath(p.project.name, 'preview'), { files });
      if (gone.value) return;
      if ('error' in r) return setError(r.error);
      // the spec on the branch may still hold other projects (sent before only the project's spec went):
      // that they go from there is no change of the RE
      setLoaded({ preview: r.ok, diff: diffSpecFolders(memoryFolder(specOf(r.ok.before, p.project.name)), memoryFolder(files)), skipped });
    })().catch((e: unknown) => { if (!gone.value) setError(e instanceof Error ? e.message : String(e)); });
    return () => { gone.value = true; };
    // once, when the dialog opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const plan = loaded?.preview.plan ?? null;
  const first = !!loaded && loaded.preview.work === null;
  const name = first ? work.trim() : loaded?.preview.work ?? '';
  const changes = !!loaded && (!isEmptyDiff(loaded.diff) || Object.entries(plan?.summary ?? {}).some(([action, n]) => action !== 'unchanged' && n > 0));
  const diffText = loaded ? formatSpecDiff(loaded.diff).trimEnd() : '';
  // what the merge changes although the RE did not: the project's code and spec were not in sync
  const drift = driftNote(plan?.files ?? []);
  const start = async () => {
    if (!loaded) return;
    setBusy(true);
    setError('');
    const r = await callPlatform<ProjectStatus>(platformPath(p.project.name, 'test'), {
      previewId: loaded.preview.previewId,
      ...(first ? { work: name } : {}),
      // the commit: what the RE wrote, what changed in the spec - and what changes without that
      summary: [summary.trim() || `Orch Spec: ${name}`, '', diffText, ...(drift ? ['', driftForCommit(plan?.files ?? [])] : [])].join('\n'),
      ...(author.email ? { author: { name: author.name, email: author.email } } : {}),
    });
    setBusy(false);
    if ('error' in r) return setError(r.error);
    p.onValue(r.ok);
    p.onDialog('run');
  };
  const heading = `text-[10px] uppercase tracking-wider ${c.muted}`;
  return (
    <Shell isDark={p.isDark} name="preview" wide icon={<Rocket size={14} />} busy={busy} onClose={() => p.onDialog(null)}
      title={`Auf die Testumgebung – ${loaded?.preview.work ?? p.project.name}`}
      footer={<>
        <button onClick={() => p.onDialog(null)} disabled={busy} className={`text-xs px-3 py-2 rounded border transition-colors disabled:opacity-40 ${c.btn}`}>Abbrechen</button>
        <button onClick={() => void start()} disabled={busy || !loaded || !changes || (first && !WORK_NAME.test(name))}
          className={`ml-auto flex items-center gap-1.5 text-xs px-4 py-2 rounded font-semibold transition-colors disabled:opacity-40 ${c.btnPrimary}`}>
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Rocket size={12} />} Auf Testumgebung
        </button>
      </>}>
      {!loaded && !error && (
        <p className={`flex items-center gap-2 text-[11px] ${c.muted2}`}><Loader2 size={12} className="animate-spin" /> Das Studio vergleicht die Spez mit dem Code des Projekts «{p.project.name}» …</p>
      )}
      {loaded && (
        <>
          <div className="grid gap-4 min-[800px]:grid-cols-2">
            <div className="space-y-1 min-w-0">
              <div className={heading}>Fachlich</div>
              <pre data-run="diff" className={`text-[11px] leading-relaxed whitespace-pre-wrap break-words max-h-72 overflow-auto ${c.text}`}>{diffText}</pre>
            </div>
            <div className="space-y-1 min-w-0">
              <div className={heading}>Technisch</div>
              <p data-run="plan" className={`text-[11px] ${c.text}`}>{plan ? planLine(plan.summary) : 'Das Studio hat keinen Plan des Merge.'}</p>
              {!!plan?.conflicts.length && (
                <div className={`text-[11px] rounded border px-2 py-1 ${p.isDark ? 'border-amber-400/40 bg-amber-400/10 text-amber-200' : 'border-amber-400 bg-amber-50 text-amber-800'}`}>
                  <div className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={12} /> {plan.conflicts.length === 1 ? 'Ein Konflikt' : `${plan.conflicts.length} Konflikte`} – die Entwicklung muss helfen</div>
                  {plan.conflicts.map(f => <div key={f} className="font-mono text-[10px] break-all">{f}</div>)}
                </div>
              )}
              {drift && (
                <div data-run="drift" className={`flex items-start gap-1.5 text-[11px] rounded border px-2 py-1 ${p.isDark ? 'border-sky-400/40 bg-sky-400/10 text-sky-200' : 'border-sky-400 bg-sky-50 text-sky-800'}`}>
                  <Info size={12} className="mt-0.5 flex-shrink-0" /> <span>{drift}</span>
                </div>
              )}
              {!!plan?.files.length && (
                <details className={`text-[10px] ${c.muted2}`}>
                  <summary className="cursor-pointer">Dateien</summary>
                  {plan.files.map(f => (
                    <div key={f.path} className="font-mono break-all">
                      {ACTION[f.action] ?? f.action}: {f.path}
                      {f.drift && <span className="font-sans italic"> – {f.drift === 'only' ? 'nicht von dieser Änderung' : 'wich schon vorher ab'}</span>}
                    </div>
                  ))}
                </details>
              )}
              {!!loaded.skipped.length && (
                <p className={`text-[10px] ${c.muted}`}>Nicht übertragen (keine Textdatei): {loaded.skipped.join(', ')}</p>
              )}
            </div>
          </div>
          {!changes && <p className={`text-[11px] ${c.muted2}`}>Die Spez ist gleich wie im Projekt – es gibt nichts zu übernehmen.</p>}
          {changes && (
            <div className="grid gap-3 min-[800px]:grid-cols-2">
              {first && (
                <label className="space-y-1 block">
                  <span className={heading}>Name der Arbeit</span>
                  {/* typed as it may be: «Just checking» becomes «just-checking» */}
                  <input value={work} onChange={e => setWork(workName(e.target.value))} placeholder="termin-filiale" autoFocus
                    aria-invalid={!!name && !WORK_NAME.test(name)}
                    className={`w-full text-xs px-2 py-1.5 rounded border outline-none font-mono ${c.input} ${name && !WORK_NAME.test(name) ? (p.isDark ? 'border-rose-500/60' : 'border-rose-400') : ''}`} />
                  {name && !WORK_NAME.test(name)
                    ? <span className={`block text-[10px] ${p.isDark ? 'text-rose-400' : 'text-rose-600'}`}>Der Name beginnt mit einem Buchstaben oder einer Ziffer.</span>
                    : <span className={`block text-[10px] ${c.muted}`}>Klein, mit Ziffern und «-». Daraus wird der Arbeits-Branch orch-spec/{p.project.name}/{name || '…'}.</span>}
                </label>
              )}
              <label className="space-y-1 block">
                <span className={heading}>Kurz, was sich ändert</span>
                <input value={summary} onChange={e => setSummary(e.target.value)} placeholder={`Orch Spec: ${name || '…'}`}
                  className={`w-full text-xs px-2 py-1.5 rounded border outline-none ${c.input}`} />
                <span className={`block text-[10px] ${c.muted}`}>Wird mit dem Vergleich links zur Commit-Meldung.</span>
              </label>
            </div>
          )}
          <p className={`flex items-center gap-1.5 text-[10px] ${c.muted}`}><Lock size={10} /> Während des Laufs ist die Spez des Projekts «{p.project.name}» gesperrt.</p>
        </>
      )}
      {error && <Problem isDark={p.isDark} text={error} />}
    </Shell>
  );
}

function StepRow({ isDark, step }: { isDark: boolean; step: RunStep }) {
  const c = cls(isDark);
  const icon = step.state === 'ok' ? <Check size={12} className={isDark ? 'text-emerald-300' : 'text-emerald-600'} />
    : step.state === 'running' ? <Loader2 size={12} className={`animate-spin ${isDark ? 'text-sky-300' : 'text-sky-600'}`} />
    : step.state === 'failed' ? <AlertTriangle size={12} className={isDark ? 'text-rose-300' : 'text-rose-600'} />
    : <Circle size={10} className={c.muted} />;
  return (
    <div data-step={step.state} className={`flex items-center gap-2 text-[11px] ${step.state === 'pending' ? c.muted : c.text}`}>
      <span className="w-4 flex justify-center">{icon}</span>
      <span className="flex-1">{step.name}</span>
      <span className={`text-[10px] ${c.muted}`}>
        {step.durationMs !== undefined && step.state !== 'pending' ? duration(step.durationMs) : step.expectedMs ? `ca. ${duration(step.expectedMs)}` : ''}
      </span>
    </div>
  );
}

/** The bar: one part per step, as wide as the step took the last time. */
function Bar({ isDark, steps }: { isDark: boolean; steps: RunStep[] }) {
  const known = steps.flatMap(s => (s.expectedMs ? [s.expectedMs] : []));
  const usual = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  const color = (s: RunStep) => s.state === 'ok' ? 'bg-emerald-500' : s.state === 'running' ? 'bg-sky-500 animate-pulse' : s.state === 'failed' ? 'bg-rose-500' : isDark ? 'bg-white/10' : 'bg-black/10';
  return (
    <div className="flex gap-0.5 h-1.5 rounded overflow-hidden">
      {steps.map(s => <div key={s.name} title={s.name} className={color(s)} style={{ flexGrow: Math.max(s.expectedMs ?? usual, usual / 20) }} />)}
    </div>
  );
}

function RunStatusDialog(p: Props & { status: RunStatus }) {
  const c = cls(p.isDark);
  const s = p.status;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const call = async (what: 'continue' | 'cancel') => {
    setBusy(true);
    setError('');
    const r = await callPlatform<ProjectStatus>(platformPath(p.project.name, what), {});
    setBusy(false);
    if ('error' in r) return setError(r.error);
    p.onValue(r.ok);
  };
  const count = (what: string, n: RunStatus['tests']) => (n ? `${n.passed} ${what} ok${n.failed ? `, ${n.failed} fehlgeschlagen` : ''}` : null);
  const release = s.kind === 'release';
  const removed = s.removed?.length ?? 0;
  const facts = [
    count('Tests', s.tests), count('Simulationen', s.simulations), s.version ? `Version ${s.version}` : null, s.tag ? `Tag ${s.tag}` : null,
    s.docs ? `Doku und Katalog ${s.docs}` : null,
    removed ? `${removed === 1 ? 'eine Version' : `${removed} Versionen`} der Runden entfernt` : null,
  ].filter(Boolean).join(' · ');
  const title = release ? (s.state === 'running' ? 'Freigeben – läuft' : s.state === 'ok' ? 'Freigegeben' : 'Freigeben – gescheitert')
    : s.state === 'running' ? 'Auf die Testumgebung – läuft' : s.state === 'waiting' ? 'Auf die Testumgebung – wartet'
    : s.state === 'ok' ? 'Auf der Testumgebung' : 'Auf die Testumgebung – abgebrochen';
  // a «Freigeben» that failed starts again - while its work is still open
  const again = release && s.state === 'error' && p.mayEdit && p.project.handOver && !!p.value.work?.pullRequest;
  return (
    <Shell isDark={p.isDark} name="run" icon={release ? <Tag size={14} /> : <Rocket size={14} />} title={title} busy={busy} onClose={() => p.onDialog(null)}
      footer={<>
        <button onClick={() => p.onDialog(null)} disabled={busy} className={`text-xs px-3 py-2 rounded border transition-colors disabled:opacity-40 ${c.btn}`}>Schliessen</button>
        {s.state === 'waiting' && p.mayEdit && (
          <>
            <button onClick={() => void call('cancel')} disabled={busy} title="Den Lauf aufgeben: Die Spez ist wieder frei, der Arbeits-Branch bleibt"
              className={`ml-auto text-xs px-3 py-2 rounded border transition-colors disabled:opacity-40 ${c.btn}`}>Lauf abbrechen</button>
            <button onClick={() => void call('continue')} disabled={busy} title="Nach der Korrektur auf dem Arbeits-Branch"
              className={`flex items-center gap-1.5 text-xs px-4 py-2 rounded font-semibold transition-colors disabled:opacity-40 ${c.btnPrimary}`}>
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />} Fortsetzen
            </button>
          </>
        )}
        {s.state === 'ok' && !release && p.mayEdit && p.project.handOver && !p.value.work?.released && (
          <button onClick={() => p.onDialog('handOver')}
            className={`ml-auto flex items-center gap-1.5 text-xs px-4 py-2 rounded font-semibold transition-colors ${c.btnPrimary}`}>
            <GitPullRequest size={12} /> Übergeben
          </button>
        )}
        {again && (
          <button onClick={() => p.onDialog('release')}
            className={`ml-auto flex items-center gap-1.5 text-xs px-4 py-2 rounded font-semibold transition-colors ${c.btnPrimary}`}>
            <Tag size={12} /> Nochmals freigeben
          </button>
        )}
      </>}>
      <p className={`text-[11px] ${c.muted2}`}>
        Arbeit «{s.work}» · <span className="font-mono">{s.workBranch}</span> · Lauf {s.runId}
      </p>
      <Bar isDark={p.isDark} steps={s.steps} />
      <div className="space-y-1">{s.steps.map(step => <StepRow key={step.name} isDark={p.isDark} step={step} />)}</div>
      {facts && <p data-run="facts" className={`text-[11px] ${c.text}`}>{facts}</p>}
      {(s.testUrl || s.pullRequest) && (
        <p className="flex flex-wrap gap-3 text-[11px]">
          {s.testUrl && <a href={s.testUrl} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 ${link(p.isDark)}`}><ExternalLink size={11} /> Test-Umgebung</a>}
          {s.pullRequest && <a href={s.pullRequest.url} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 ${link(p.isDark)}`}><GitPullRequest size={11} /> Pull Request{s.pullRequest.merged ? ' (gemergt)' : ''}</a>}
        </p>
      )}
      {runOpen(s) && <p className={`flex items-center gap-1.5 text-[10px] ${c.muted}`}><Lock size={10} /> Die Spez des Projekts «{p.project.name}» ist gesperrt, bis der Lauf endet.</p>}
      {s.state === 'ok' && !release && !p.project.handOver && (
        <p data-run="no-hand-over" className={`flex items-start gap-1.5 text-[10px] ${c.muted}`}>
          <Info size={10} className="flex-shrink-0 mt-0.5" />
          <span>«Übergeben» ist in diesem Studio nicht eingerichtet – die Entwicklung übernimmt den Arbeits-Branch <span className="font-mono">{s.workBranch}</span>.</span>
        </p>
      )}
      {(s.warnings ?? []).map(w => (
        <p key={w} data-run="warning" className={`flex items-start gap-1.5 text-[11px] rounded border px-2 py-1 ${p.isDark ? 'border-amber-400/40 bg-amber-400/10 text-amber-200' : 'border-amber-400 bg-amber-50 text-amber-800'}`}>
          <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" /> <span>{w}</span>
        </p>
      ))}
      {release && s.state === 'ok' && (
        <p className={`text-[11px] ${c.muted2}`}>Die Arbeit «{s.work}» ist abgeschlossen – das nächste «Auf Testumgebung» beginnt eine neue.</p>
      )}
      {s.error && (
        <div className="space-y-1.5">
          <Problem isDark={p.isDark} text={`${s.error.step}: ${s.error.message}`} />
          {s.error.conflicts.map(f => <div key={f} className={`font-mono text-[10px] break-all ${c.muted2}`}>Konflikt: {f}</div>)}
          {s.state === 'waiting' && (
            <p className={`text-[11px] ${c.muted2}`}>
              Der Lauf wartet auf die Entwicklung: Sie behebt es auf dem Arbeits-Branch, danach «Fortsetzen».{' '}
              <button type="button" data-run="comment" onClick={() => p.onDialog('comment')} className={`inline-flex items-center gap-1 ${link(p.isDark)}`}>
                <MessageSquare size={11} /> Kommentar an die Entwicklung
              </button>
            </p>
          )}
          {release && s.state === 'error' && (
            <p className={`text-[11px] ${c.muted2}`}>
              «Freigeben» wartet nicht: Ist die Ursache behoben, nochmals «Freigeben» – was schon getan ist, wird nicht wiederholt.{' '}
              <button type="button" data-run="comment" onClick={() => p.onDialog('comment')} className={`inline-flex items-center gap-1 ${link(p.isDark)}`}>
                <MessageSquare size={11} /> Kommentar an die Entwicklung
              </button>
            </p>
          )}
          {s.error.log && (
            <details className={`text-[10px] ${c.muted2}`}>
              <summary className="cursor-pointer">Log</summary>
              <Log isDark={p.isDark} log={s.error.log} />
            </details>
          )}
        </div>
      )}
      {error && <Problem isDark={p.isDark} text={error} />}
    </Shell>
  );
}

function HandOverDialog(p: Props) {
  const c = cls(p.isDark);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pr = p.value.work?.pullRequest ?? null;
  const [done, setDone] = useState(false);
  const handOver = async () => {
    setBusy(true);
    setError('');
    const r = await callPlatform<ProjectStatus>(platformPath(p.project.name, 'hand-over'), {});
    setBusy(false);
    if ('error' in r) return setError(r.error);
    p.onValue(r.ok);
    setDone(true);
  };
  return (
    <Shell isDark={p.isDark} name="handOver" icon={<GitPullRequest size={14} />} title={`Übergeben – ${p.value.work?.work ?? ''}`} busy={busy} onClose={() => p.onDialog(null)}
      footer={<>
        <button onClick={() => p.onDialog(null)} disabled={busy} className={`text-xs px-3 py-2 rounded border transition-colors disabled:opacity-40 ${c.btn}`}>{done ? 'Schliessen' : 'Abbrechen'}</button>
        {!done && (
          <button onClick={() => void handOver()} disabled={busy}
            className={`ml-auto flex items-center gap-1.5 text-xs px-4 py-2 rounded font-semibold transition-colors disabled:opacity-40 ${c.btnPrimary}`}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <GitPullRequest size={12} />} Übergeben
          </button>
        )}
      </>}>
      <p className={`text-[11px] leading-relaxed ${c.muted2}`}>
        Du hast auf der Test-Umgebung getestet und bist zufrieden: Das Studio legt den Pull Request nach develop an
        {pr ? ' – oder führt den bestehenden nach' : ''}. Die Entwicklung prüft und mergt ihn. Weitere Runden auf die Test-Umgebung bleiben möglich.
      </p>
      {pr && (
        <p className="text-[11px]">
          <a href={pr.url} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 ${link(p.isDark)}`}>
            <GitPullRequest size={11} /> Pull Request #{pr.number}{pr.merged ? ' (gemergt)' : ''}
          </a>
          {done && <span className={`ml-2 ${c.muted2}`}>ist übergeben.</span>}
        </p>
      )}
      {error && <Problem isDark={p.isDark} text={error} />}
    </Shell>
  );
}

/** «Freigeben»: what it does and that it closes the work - then its run, in the dialog of the runs. */
function ReleaseDialog(p: Props) {
  const c = cls(p.isDark);
  const author = useAuthor();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const work = p.value.work;
  const pr = work?.pullRequest ?? null;
  const release = async () => {
    setBusy(true);
    setError('');
    const r = await callPlatform<ProjectStatus>(platformPath(p.project.name, 'release'), { ...(author.email ? { author: { name: author.name, email: author.email } } : {}) });
    setBusy(false);
    if ('error' in r) return setError(r.error);
    p.onValue(r.ok);
    p.onDialog('run');
  };
  return (
    <Shell isDark={p.isDark} name="release" icon={<Tag size={14} />} title={`Freigeben – ${work?.work ?? ''}`} busy={busy} onClose={() => p.onDialog(null)}
      footer={<>
        <button onClick={() => p.onDialog(null)} disabled={busy} className={`text-xs px-3 py-2 rounded border transition-colors disabled:opacity-40 ${c.btn}`}>Abbrechen</button>
        <button onClick={() => void release()} disabled={busy || !work}
          className={`ml-auto flex items-center gap-1.5 text-xs px-4 py-2 rounded font-semibold transition-colors disabled:opacity-40 ${c.btnPrimary}`}>
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Tag size={12} />} Freigeben
        </button>
      </>}>
      {work?.released ? (
        <p data-release="released" className={`text-[11px] leading-relaxed ${c.muted2}`}>
          Das Release {work.released.version} ist gemacht (Tag <span className="font-mono">{work.released.tag}</span>). Es bleibt, die Versionen der Runden
          zu entfernen und die Arbeit zu schliessen.
        </p>
      ) : (
        <p className={`text-[11px] leading-relaxed ${c.muted2}`}>
          Die Arbeit ist fertig, einmal am Ende: Das Studio prüft, dass der Pull Request gemergt ist, und macht aus develop das Release – die Version,
          ihr Tag, der Stand auf master.
        </p>
      )}
      <p className={`text-[11px] leading-relaxed ${c.muted2}`}>
        Danach entfernt es die Versionen der Runden und schliesst die Arbeit: Der Arbeits-Branch <span className="font-mono">{work?.branch}</span> wird
        gelöscht, das nächste «Auf Testumgebung» beginnt eine neue Arbeit.
      </p>
      {pr && (
        <p className="text-[11px]">
          <a href={pr.url} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 ${link(p.isDark)}`}>
            <GitPullRequest size={11} /> Pull Request #{pr.number}{pr.merged ? ' (gemergt)' : ''}
          </a>
          {!pr.merged && <span data-release="review" className={`ml-2 ${c.muted2}`}>Ist er noch im Review, endet das Freigeben mit einem Hinweis – es lässt sich wiederholen.</span>}
        </p>
      )}
      {error && <Problem isDark={p.isDark} text={error} />}
    </Shell>
  );
}

/** The comment to development: what the RE writes, with what orch-spec knows of the run. With Teams set up
  * it goes to everyone the text mentions with «@» - from the RE, not from the studio; without, the RE copies it. */
function CommentDialog(p: Props) {
  const c = cls(p.isDark);
  const { model, knownUsers, searchDirectory, storage } = useStore();
  const auth = useAuth();
  const author = useAuthor();
  const [own, setOwn] = useState('');
  const [picked, setPicked] = useState<DirectoryUser[]>([]);
  const [withLog, setWithLog] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Sent | null>(null);
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const folderUrl = storage?.kind === 'sharepoint' ? storage.webUrl : undefined;
  const specUrl = appLink(auth.ids && { ...auth.ids, ...(folderUrl ? { folderUrl } : {}) });
  const prepared = useMemo(() => runFacts({ project: p.project, value: p.value, specUrl }), [p.project, p.value, specUrl]);
  const myEmail = auth.user?.email ?? author.email;
  const users = useMemo(() => knownUsers
    .filter(u => !!u.name && !!u.email && u.email.toLowerCase() !== (myEmail ?? '').toLowerCase())
    .sort((a, b) => a.name.localeCompare(b.name, 'de')), [knownUsers, myEmail]);

  // Teams as the comments use it: switched on by the admin, sent by who is signed in (?teamsmock in development)
  const teamsOn = model?.notifications?.teams?.enabled === true;
  const me = auth.user?.email ? { id: auth.user.id, name: auth.user.name } : teamsMock() ? { name: author.name } : null;
  const ready = !!me && (teamsOn || teamsMock());
  const recipients = recipientsOf(own, picked, myEmail);
  const text = commentText({ own, facts: prepared.facts, log: withLog ? prepared.log : '' });

  const send = async () => {
    if (!me || !recipients.length) return;
    setBusy(true);
    setError('');
    setResult(null);
    const r = await sendComment({
      me, recipients, tryToken: auth.tryToken,
      html: recipientName => commentHtml({ recipientName, senderName: me.name, project: p.project.name, text }),
    }).catch((e: unknown): Sent => ({ sent: [], failed: [e instanceof Error ? e.message : String(e)], consent: false }));
    setBusy(false);
    setResult(r);
    // out to everyone: the field is empty again - a second click does not send the same once more
    if (r.sent.length && !r.failed.length) {
      setOwn('');
      setPicked([]);
    }
  };
  const copy = async () => {
    setError('');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Kopieren ging nicht – markiere den Text und kopiere ihn von Hand.');
    }
  };
  const onDirectoryProblem = (r: Extract<DirectorySearchResult, { ok: false }>) => {
    if (r.reason !== 'noLogin') setNote(`${r.message} Bis dahin schlägt «@» nur Personen vor, die in diesem Ordner schon gearbeitet haben.`);
  };
  const heading = `text-[10px] uppercase tracking-wider ${c.muted}`;
  const block = `text-[11px] leading-relaxed whitespace-pre-wrap break-words overflow-auto rounded border px-2 py-1.5 ${c.border} ${c.text}`;
  const copyButton = (primary: boolean) => (
    <button onClick={() => void copy()} disabled={busy} data-comment="copy" title="Den ganzen Kommentar als Text in die Zwischenablage"
      className={`${primary ? `ml-auto font-semibold px-4 ${c.btnPrimary}` : `ml-auto px-3 border ${c.btn}`} flex items-center gap-1.5 text-xs py-2 rounded transition-colors disabled:opacity-40`}>
      {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Kopiert' : 'Kopieren'}
    </button>
  );
  return (
    <Shell isDark={p.isDark} name="comment" icon={<MessageSquare size={14} />} title={`Kommentar an die Entwicklung – ${p.project.name}`} busy={busy} onClose={() => p.onDialog(null)}
      footer={<>
        <button onClick={() => p.onDialog(null)} disabled={busy} className={`text-xs px-3 py-2 rounded border transition-colors disabled:opacity-40 ${c.btn}`}>Schliessen</button>
        {copyButton(!ready)}
        {ready && (
          <button onClick={() => void send()} disabled={busy || !recipients.length} data-comment="send"
            title={recipients.length ? 'Eine persönliche Teams-Nachricht von dir an jede erwähnte Person' : 'Erwähne zuerst mit «@», wer die Nachricht bekommen soll'}
            className={`flex items-center gap-1.5 text-xs px-4 py-2 rounded font-semibold transition-colors disabled:opacity-40 ${c.btnPrimary}`}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />} Senden
          </button>
        )}
      </>}>
      <p className={`text-[11px] leading-relaxed ${c.muted2}`}>
        {ready
          ? 'Eine persönliche Teams-Nachricht von dir an alle, die du mit «@» erwähnst – mit dem, was orch-spec vom Projekt weiss.'
          : 'Was die Entwicklung braucht, um zu helfen – mit dem, was orch-spec vom Projekt weiss.'}
      </p>
      <div className="space-y-1">
        <div className={heading}>Das geht mit</div>
        <pre data-comment="facts" className={`max-h-44 ${block}`}>{prepared.facts}</pre>
        {prepared.log && (
          <>
            <label className={`flex items-center gap-1.5 text-[11px] ${c.muted2}`}>
              <input type="checkbox" checked={withLog} onChange={e => setWithLog(e.target.checked)} />
              Das Ende des Logs mitschicken ({prepared.log.split('\n').length} Zeilen)
            </label>
            {withLog && <pre data-comment="log" className={`max-h-24 font-mono text-[10px] ${block}`}>{prepared.log}</pre>}
          </>
        )}
      </div>
      <div className="space-y-1">
        <div className={heading}>Deine Nachricht</div>
        <MentionTextarea value={own} onChange={setOwn} onSubmit={() => void (ready ? send() : copy())}
          onMention={u => setPicked(prev => (prev.some(x => x.email.toLowerCase() === u.email.toLowerCase()) ? prev : [...prev, u]))}
          users={users} searchUsers={searchDirectory} onDirectoryProblem={onDirectoryProblem} initialsFor={initialsOf} isDark={p.isDark}
          placeholder={ready ? '@Name – was die Entwicklung wissen oder tun soll' : 'Was die Entwicklung wissen oder tun soll'} rows={4} autoFocus
          className={`w-full text-xs px-2 py-1.5 rounded border outline-none resize-y ${c.input}`} />
        {ready && (
          <p data-comment="to" className={`text-[10px] ${c.muted}`}>
            {recipients.length ? `Geht an: ${recipients.map(r => r.name).join(', ')}` : 'Mit «@» erwähnst du, wer die Nachricht bekommt.'}
          </p>
        )}
      </div>
      {!ready && (
        <p data-comment="no-teams" className={`flex items-start gap-1.5 text-[10px] ${c.muted}`}>
          <Info size={10} className="flex-shrink-0 mt-0.5" />
          <span>
            {teamsOn ? 'Ohne Microsoft-Anmeldung geht keine Teams-Nachricht.' : 'Die Teams-Benachrichtigung ist für diesen Ordner nicht eingeschaltet (Admin → Teams).'}
            {' '}Kopiere den Kommentar und schick ihn der Entwicklung selbst.
          </span>
        </p>
      )}
      {note && <p className={`text-[10px] ${c.muted}`}>{note}</p>}
      {!!result?.sent.length && (
        <p data-comment="sent" className={`flex items-center gap-1.5 text-[11px] ${p.isDark ? 'text-emerald-300' : 'text-emerald-700'}`}>
          <Check size={12} /> Teams-Nachricht gesendet an {result.sent.join(', ')}.
        </p>
      )}
      {result?.failed.map(f => <Problem key={f} isDark={p.isDark} text={f} />)}
      {result?.consent && (
        <button onClick={() => void auth.requestConsent(TEAMS_SCOPES)} className={`text-[11px] ${link(p.isDark)}`}>Zustimmung geben</button>
      )}
      {error && <Problem isDark={p.isDark} text={error} />}
    </Shell>
  );
}

export default function RunDialogs(p: Props) {
  if (p.dialog === 'preview') return <PreviewDialog {...p} />;
  if (p.dialog === 'comment') return <CommentDialog {...p} />;
  if (p.dialog === 'handOver') return <HandOverDialog {...p} />;
  if (p.dialog === 'release') return <ReleaseDialog {...p} />;
  return p.value.status ? <RunStatusDialog {...p} status={p.value.status} /> : null;
}
