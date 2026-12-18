// The project of something new: choose one - as orch-doc shows them, in its groups with color and
// version - or type a name that is not there yet.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { projectGroups, useDocProjects } from '../docProjects';
import { useStore } from '../store';
import { cls } from '../ui';

export default function ProjectPicker({ value, known, used, onChange, onPick }: {
  value: string;
  /** what this app knows (`knownProjects`) */
  known: string[];
  /** project → how many collections and orchestrations it has here */
  used: ReadonlyMap<string, number>;
  onChange: (project: string) => void;
  /** chosen from the list (after `onChange`) - typing does not call it */
  onPick?: (project: string) => void;
}) {
  const { isDark, model } = useStore();
  const c = cls(isDark);
  const docs = useDocProjects();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => projectGroups(known, docs), [known, docs]);
  const all = groups.flatMap(g => g.projects);
  // a chosen one filters nothing: opened again, the others are there to change to
  const needle = all.some(p => p.name === value.trim()) ? '' : value.trim().toLowerCase();
  const shown = groups.map(g => ({ ...g, projects: g.projects.filter(p => p.name.toLowerCase().includes(needle)) })).filter(g => g.projects.length);
  const flat = shown.flatMap(g => g.projects);
  const colorOf = (name: string, color?: string) => model?.projects?.find(p => p.name === name)?.color ?? model?.projectColors?.[name] ?? color;

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  const pick = (name: string) => { onChange(name); onPick?.(name); setOpen(false); setAt(-1); };

  return (
    <div className="relative" ref={box}>
      <div className={`flex items-center rounded border ${c.border2}`}>
        <input role="combobox" aria-expanded={open && flat.length > 0} aria-controls="project-choices" aria-label="Projekt" aria-activedescendant={open && flat[at] ? `project-${flat[at].name}` : undefined}
          autoComplete="off" value={value} placeholder="acme-crm"
          onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={e => { if (!box.current?.contains(e.relatedTarget)) setOpen(false); }}
          onChange={e => { const v = e.target.value; onChange(v); setAt(-1); setOpen(!all.some(p => p.name === v.trim())); }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault(); setOpen(true);
              if (flat.length) setAt(i => (e.key === 'ArrowDown' ? (i + 1) % flat.length : (Math.max(i, 0) - 1 + flat.length) % flat.length));
            } else if (e.key === 'Enter' && open && flat[at]) { e.preventDefault(); pick(flat[at].name); }
            else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
          }}
          className={`min-w-0 flex-1 px-2 py-1 bg-transparent text-[11px] font-mono outline-none ${c.text}`} />
        <button type="button" tabIndex={-1} aria-label="Projekte zeigen" onMouseDown={e => e.preventDefault()} onClick={() => setOpen(!open)} className={`px-1.5 ${c.muted}`}><ChevronDown size={11} /></button>
      </div>
      {open && flat.length > 0 && (
        <div id="project-choices" role="listbox" aria-label="Projekte"
          className={`absolute z-30 left-0 mt-1 min-w-full w-80 max-w-[90vw] max-h-80 overflow-y-auto rounded border shadow-xl pb-1 ${c.border2} ${c.panelStrong}`}>
          {shown.map(g => (
            <div key={g.label} role="group" aria-label={g.label}>
              <div className={`sticky top-0 px-2 pt-1.5 pb-0.5 text-[9px] uppercase tracking-widest ${c.muted} ${c.panelStrong}`}>{g.label}</div>
              {g.projects.map(p => {
                const active = flat[at]?.name === p.name;
                const color = colorOf(p.name, p.color);
                const n = used.get(p.name) ?? 0;
                return (
                  <button key={p.name} id={`project-${p.name}`} type="button" role="option" tabIndex={-1} aria-selected={p.name === value.trim()}
                    ref={el => { if (active) el?.scrollIntoView({ block: 'nearest' }); }}
                    onMouseDown={e => e.preventDefault()} onClick={() => pick(p.name)}
                    className={`w-full flex items-center gap-2 px-2 py-1 text-left ${c.hover} ${active || p.name === value.trim() ? (isDark ? 'bg-white/10' : 'bg-black/10') : ''}`}>
                    <span className={`w-2.5 h-2.5 shrink-0 rounded-sm border ${c.border2}`} style={color ? { background: color } : undefined} />
                    <span className={`min-w-0 truncate font-mono text-[11px] ${c.text}`}>{p.name}</span>
                    <span className={`ml-auto shrink-0 text-[9px] ${c.muted}`}>{[n ? `${n} hier` : '', p.version ?? ''].filter(Boolean).join(' · ')}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
