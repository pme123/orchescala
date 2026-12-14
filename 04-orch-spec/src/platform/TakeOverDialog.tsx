// «Ins Studio übernehmen» (P15, step 6.6): the dialog that copies the spec of the open folder - local or
// SharePoint - into a folder of the studio (takeOver.ts), and then opens it from there.
import { useState } from 'react';
import { AlertTriangle, Check, Database, Loader2, X } from 'lucide-react';
import { useStore } from '../store';
import { cls } from '../ui';
import type { StudioFolder } from './config';
import type { TakeOver } from './takeOver';

type Phase =
  | { at: 'ask' }
  | { at: 'busy'; done: number; of: number }
  | { at: 'result'; result: TakeOver | { status: 'error'; message: string } };

/** «12 Dateien», «1 Datei». */
const filesWord = (n: number) => `${n} ${n === 1 ? 'Datei' : 'Dateien'}`;

export default function TakeOverDialog({ isDark, folders, onClose }: { isDark: boolean; folders: StudioFolder[]; onClose: () => void }) {
  const c = cls(isDark);
  const { storage, takeOverToStudio, connectStudio } = useStore();
  const [folder, setFolder] = useState(folders[0]?.name ?? '');
  const [phase, setPhase] = useState<Phase>({ at: 'ask' });
  const busy = phase.at === 'busy';
  const target = folders.find(f => f.name === folder);
  const run = async (replace: boolean) => {
    setPhase({ at: 'busy', done: 0, of: 0 });
    const result = await takeOverToStudio(folder, { replace, onProgress: (done, of) => setPhase({ at: 'busy', done, of }) });
    setPhase({ at: 'result', result });
  };
  const result = phase.at === 'result' ? phase.result : undefined;
  const warn = `flex items-start gap-1.5 text-[11px] px-2 py-1.5 rounded border ${isDark ? 'border-amber-500/40 bg-amber-500/10 text-amber-200' : 'border-amber-300 bg-amber-50 text-amber-800'}`;
  const bad = `flex items-start gap-1.5 text-[11px] px-2 py-1.5 rounded border ${isDark ? 'border-rose-500/40 bg-rose-500/10 text-rose-300' : 'border-rose-300 bg-rose-50 text-rose-700'}`;
  const primary = `text-xs font-semibold px-3 py-1.5 rounded disabled:opacity-40 ${c.btnPrimary}`;
  const plain = `text-xs px-3 py-1.5 rounded border disabled:opacity-40 ${c.btn}`;
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-6" onClick={busy ? undefined : onClose}>
      <div role="dialog" aria-label="Ins Studio übernehmen" className={`max-w-lg w-full max-h-full flex flex-col rounded-xl border ${c.border2} ${c.panelStrong}`} onClick={e => e.stopPropagation()}>
        <div className={`flex items-center gap-2 px-5 py-3 border-b ${c.border}`}>
          <span className={c.muted2}><Database size={14} /></span>
          <h3 className={`text-sm font-semibold flex-1 ${c.text}`}>Ins Studio übernehmen</h3>
          <button onClick={onClose} disabled={busy} title="Schliessen" className={`p-1 rounded ${c.muted} hover:opacity-100 disabled:opacity-30`}><X size={14} /></button>
        </div>
        <div className={`px-5 py-4 space-y-3 overflow-auto text-xs ${c.text}`}>
          <p>
            Die Spez des Ordners «{storage?.name}» ({storage?.kind === 'sharepoint' ? 'SharePoint' : 'lokaler Ordner'}) wird ins Studio kopiert –
            mit allen Prozessen, Seiten, Services und Einstellungen. Der Ordner hier bleibt, wie er ist.
          </p>
          <label className="block">
            <span className={`block text-[10px] mb-1 ${c.muted}`}>Ordner im Studio</span>
            {folders.length > 1 ? (
              <select value={folder} disabled={phase.at !== 'ask'} onChange={e => setFolder(e.target.value)}
                className={`w-full text-xs px-2 py-1.5 rounded border bg-transparent ${c.border2} ${c.text}`}>
                {folders.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
              </select>
            ) : <span className="font-mono">{folder}</span>}
          </label>
          {target && <p className={`text-[11px] ${c.muted}`}>{target.projects.length === 1 ? 'Projekt' : 'Projekte'} mit der Spez dort: {target.projects.join(', ')}</p>}
          {busy && (
            <p className="flex items-center gap-2"><Loader2 size={12} className="animate-spin" />
              {phase.of ? `${phase.done} von ${filesWord(phase.of)} …` : 'Der Ordner wird gelesen …'}</p>
          )}
          {result?.status === 'notEmpty' && (
            <div className={warn}><AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
              <span>Im Studio liegen im Ordner «{folder}» schon {filesWord(result.existing)}. «Ersetzen» überschreibt sie mit dem Stand dieses
                Ordners; was es hier nicht gibt, wird dort entfernt.</span></div>
          )}
          {result?.status === 'error' && <div className={bad}><AlertTriangle size={12} className="flex-shrink-0 mt-0.5" /> <span>{result.message}</span></div>}
          {result?.status === 'done' && (
            <>
              <p className="flex items-center gap-2"><Check size={12} />
                {filesWord(result.written)} übernommen{result.removed ? `, ${filesWord(result.removed)} im Studio entfernt` : ''}.</p>
              {result.failed.length > 0 && (
                <div className={bad}><AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
                  <span>Nicht übernommen ({result.failed.length}):
                    <ul className="mt-1 space-y-0.5">{result.failed.map(f => <li key={f.path}><span className="font-mono">{f.path}</span> – {f.message}</li>)}</ul></span></div>
              )}
              {result.skipped.length > 0 && (
                <p className={`text-[11px] ${c.muted}`}>Kein Text, bleibt im Ordner: <span className="font-mono">{result.skipped.join(', ')}</span></p>
              )}
            </>
          )}
        </div>
        <div className={`flex items-center gap-2 px-5 py-3 border-t ${c.border}`}>
          {phase.at === 'ask' && <button className={primary} disabled={!folder} onClick={() => void run(false)}>Übernehmen</button>}
          {result?.status === 'notEmpty' && <button className={primary} onClick={() => void run(true)}>Ersetzen</button>}
          {result?.status === 'error' && <button className={primary} onClick={() => setPhase({ at: 'ask' })}>Nochmals</button>}
          {result?.status === 'done' && (
            <button className={primary} onClick={() => { void connectStudio(folder); onClose(); }}>Aus dem Studio öffnen</button>
          )}
          <button className={`${plain} ml-auto`} disabled={busy} onClick={onClose}>{result?.status === 'done' ? 'Schliessen' : 'Abbrechen'}</button>
        </div>
      </div>
    </div>
  );
}
