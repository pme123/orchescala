// A mapping row whose target is an object, field by field: per field of the class its value in
// FEEL. The row keeps one expression - a FEEL context (`= { name: value, … }`); this editor
// reads its entries and writes them back (see feelContext.ts). A field that is an object itself
// opens one level deeper.
import { useEffect, useState } from 'react';
import { AlertTriangle, Asterisk, ChevronDown, ChevronRight } from 'lucide-react';
import type { VarNode } from '../feel';
import { contextEntries, contextExpression, contextValue, inFieldOrder, withEntry, type ContextEntry } from '../feelContext';
import { cls } from '../ui';
import FeelInput from './FeelInput';

/** `= x` or `x` → `x` - what a field shows with `=` is stored without it */
const bare = (text: string) => text.trim().replace(/^=\s*/, '');
const shown = (value: string) => (value.trim() ? `= ${value}` : '');

export default function ObjectFieldsEditor({ fields, value, asExpression, typeName, variables, isDark, canEdit, depth = 0, onChange }: {
  /** the fields of the class the row writes */
  fields: VarNode[];
  /** the expression of the row (`= {…}`) - or, one level deeper, the value of a field (`{…}`) */
  value: string;
  asExpression: boolean;
  typeName: string;
  variables: VarNode[] | null;
  isDark: boolean;
  canEdit: boolean;
  depth?: number;
  onChange: (text: string) => void;
}) {
  const c = cls(isDark);
  const warn = isDark ? 'text-amber-300' : 'text-amber-700';
  const err = isDark ? 'text-rose-300' : 'text-rose-700';
  const read = contextEntries(value, !asExpression);
  const entries = read ?? [];
  const names = fields.map(f => f.name);
  const write = (next: ContextEntry[]) => {
    const ordered = inFieldOrder(next, names);
    onChange(asExpression ? contextExpression(ordered) : contextValue(ordered, '  '.repeat(depth)));
  };
  const set = (key: string, v: string) => write(withEntry(entries, key, v));
  const extra = entries.filter(e => !names.includes(e.key));
  /** fields of the class that are objects themselves and shown field by field */
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (name: string) => setOpen(o => { const n = new Set(o); if (n.has(name)) n.delete(name); else n.add(name); return n; });

  return (
    <div className={`mt-1 ml-4 pl-2 border-l space-y-1 ${c.border2}`}>
      {read == null && !!value.trim() && (
        <p className={`text-[10px] flex items-start gap-1 ${warn}`}>
          <AlertTriangle size={10} className="flex-shrink-0 mt-0.5" />
          <span>Der Ausdruck ist kein Objekt <span className="font-mono">{'{ … }'}</span> — ein Wert hier ersetzt ihn.</span>
        </p>
      )}
      {fields.map(f => {
        const v = entries.find(e => e.key === f.name)?.value ?? '';
        const nested = f.type === 'context' && !f.open && f.children?.length ? f.children : null;
        const isOpen = !!nested && open.has(f.name);
        const missing = !f.optional && !v.trim();
        return (
          <div key={f.name}>
            <div className="flex items-center gap-1.5">
              {nested
                ? <button onClick={() => toggle(f.name)} title={isOpen ? 'Als ein Ausdruck' : `Feld für Feld — die Felder von ${f.label}`}
                    className={`flex-shrink-0 ${c.muted}`}>{isOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}</button>
                : <span className="w-[10px] flex-shrink-0" />}
              <span title={f.description ? `${f.name} — ${f.description}` : f.name}
                className={`flex-[2] min-w-[6rem] truncate text-[10px] font-mono ${missing ? err : c.text}`}>{f.name}</span>
              {!f.optional && (
                <span title={`Pflichtfeld: «${f.name}» ist in ${typeName} nicht optional`} className={`flex-shrink-0 -ml-1 ${missing ? err : c.muted}`}>
                  <Asterisk size={10} />
                </span>
              )}
              <span title={`${f.label}${f.optional ? ' · optional' : ''}`}
                className={`flex-shrink-0 max-w-[8rem] truncate text-[9px] font-mono px-1 py-px rounded border ${c.border2} ${c.muted2}`}>{f.label}</span>
              {!isOpen && (
                <FieldValue value={v} variables={variables} isDark={isDark} disabled={!canEdit}
                  placeholder={f.optional ? 'Wert (optional)' : 'Wert'} onChange={x => set(f.name, x)} />
              )}
              {isOpen && <span className={`flex-[3] min-w-0 text-[10px] ${c.muted}`}>Feld für Feld</span>}
            </div>
            {isOpen && (
              <ObjectFieldsEditor fields={nested!} value={v} asExpression={false} typeName={f.label} variables={variables}
                isDark={isDark} canEdit={canEdit} depth={depth + 1} onChange={x => set(f.name, x)} />
            )}
          </div>
        );
      })}
      {extra.map(e => (
        <div key={e.key} className="flex items-center gap-1.5" title={`«${e.key}» ist kein Feld von ${typeName} — leeren entfernt es.`}>
          <AlertTriangle size={10} className={`flex-shrink-0 ${warn}`} />
          <span className={`flex-[2] min-w-[6rem] truncate text-[10px] font-mono ${warn}`}>{e.key}</span>
          <span className={`flex-shrink-0 text-[9px] ${warn}`}>nicht in {typeName}</span>
          <FieldValue value={e.value} variables={variables} isDark={isDark} disabled={!canEdit} placeholder="Wert" onChange={x => set(e.key, x)} />
        </div>
      ))}
    </div>
  );
}

/**
 * The value of one field as FEEL (`= …`). What is typed stays as typed while it means the same -
 * the stored value is trimmed, and a space at the end must not be lost while typing on.
 */
function FieldValue({ value, variables, isDark, disabled, placeholder, onChange }: {
  value: string; variables: VarNode[] | null; isDark: boolean; disabled: boolean; placeholder: string; onChange: (v: string) => void;
}) {
  const [draft, setDraft] = useState(shown(value));
  // changed from outside (the expression of the row edited, another field reordered it)
  useEffect(() => { setDraft(d => (bare(d) === value.trim() ? d : shown(value))); }, [value]);
  return (
    <FeelInput value={draft} variables={variables} isDark={isDark} disabled={disabled} placeholder={placeholder}
      onChange={t => { setDraft(t); onChange(bare(t)); }} className="flex-[3] min-w-0" />
  );
}
