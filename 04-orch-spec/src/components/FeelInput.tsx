// Input field for a mapping value with path completion.
//
// If the value starts with `=`, it is a FEEL expression (Camunda 8). While typing,
// the field suggests the process variables and their paths — `client.` shows
// the fields of `client`, `client.addr` filters within them. Arrow keys select,
// Enter or Tab accepts, Escape closes. Brackets only where one would be missing: a selection is
// wrapped, an opening one gets its closing one where none waits for it (see bracketPairs.ts). The check of the expression
// (syntax, paths, type) is done by the caller; this is only about typing.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FEEL_TYPE_LABEL, completions, isFeel, tokenizeFeel, type Completion, type FeelTokenKind, type VarNode } from '../feel';
import { cls } from '../ui';
import { bracketEdit, type BracketEdit } from '../bracketPairs';

/** keys held for the next one - their own keydown is not something typed */
const MODIFIER_KEYS = new Set(['Shift', 'Alt', 'AltGraph', 'Control', 'Meta', 'CapsLock']);

export default function FeelInput({ value, onChange, variables, isDark, disabled, placeholder, title, className, size, multiline, mono = true }: {
  value: string;
  onChange: (v: string) => void;
  /** process variables for the suggestions — without them there are none */
  variables: VarNode[] | null;
  isDark: boolean;
  disabled?: boolean;
  placeholder?: string;
  title?: string;
  className?: string;
  /** `md`: as large as the other fields in the class builder */
  size?: 'sm' | 'md';
  /** always multi-line: wraps and grows with the text (e.g. a description) — otherwise only while editing */
  multiline?: boolean;
  /** text in monospace font — FEEL (`= …`) is always shown like this */
  mono?: boolean;
}) {
  const c = cls(isDark);
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<Completion[]>([]);
  const [range, setRange] = useState<{ from: number; to: number } | null>(null);
  const [active, setActive] = useState(0);
  const open = !!range && items.length > 0;
  const backRef = useRef<HTMLDivElement>(null);
  const highlight = !!variables && isFeel(value);
  // Fully visible while editing: multi-line, wrapped, grows with the
  // text — otherwise a single line like the other fields
  const [focused, setFocused] = useState(false);
  const expanded = multiline || focused;
  const box = size === 'md' ? 'text-[11px] leading-[18px] px-2 py-1' : 'text-[10px] px-1.5 py-0.5';
  // FEEL always in monospace font — otherwise the highlighting would sit next to the text
  const font = mono || highlight ? 'font-mono' : '';
  // Colours: variables dark blue, strings green, FEEL (functions, keywords) dark violet
  const tone: Record<FeelTokenKind, string> = {
    variable: isDark ? 'text-blue-300' : 'text-blue-800',
    string: isDark ? 'text-green-400' : 'text-green-700',
    feel: isDark ? 'text-purple-300' : 'text-purple-800',
    comment: c.muted,
    plain: '',
  };

  // Suggestions only when a letter of the name stands before the cursor, or
  // a dot (`client.` → the fields) — otherwise Enter (new line) would accept
  // the topmost suggestion
  const refresh = (text: string, cursor: number | null) => {
    if (!variables || cursor == null) { setRange(null); return; }
    const r = completions(text, cursor, variables);
    // the values of an enum come right after `=` — nothing else is meant there
    const typed = !!r && (r.values || /[A-Za-z_]/.test(text.slice(r.from, cursor)) || /\.\s*$/.test(text.slice(0, r.from)));
    if (!r || !typed) { setRange(null); setItems([]); return; }
    setItems(r.items.slice(0, 40));
    setRange({ from: r.from, to: r.to });
    setActive(0);
  };

  const close = () => { setRange(null); setItems([]); };

  /** where the cursor stands after a function the suggestion brought with its brackets - `not(|)` */
  const afterCall = useRef<number | null>(null);
  /**
   * The selection after an insert, once the value is rendered - right after the render, not on the next
   * frame: a key typed before it (or a frame that does not come) would land at the end of the text
   */
  const pendingSel = useRef<{ start: number; end: number; value: string } | null>(null);
  useLayoutEffect(() => {
    const p = pendingSel.current;
    const el = inputRef.current;
    if (!p || !el || el.value !== p.value) return;
    pendingSel.current = null;
    if (document.activeElement !== el) el.focus();
    el.setSelectionRange(p.start, p.end);
  });

  const accept = (item: Completion) => {
    if (!range) return;
    // if there is already a parenthesis after it (`string|(x)`), only the name is inserted
    const hasParen = !!item.doc && /^\s*\(/.test(value.slice(range.to));
    const insert = hasParen ? item.doc!.name : item.insert;
    const next = value.slice(0, range.from) + insert + value.slice(range.to);
    // functions: the cursor goes between the parentheses
    const cursor = range.from + insert.length - (hasParen ? 0 : (item.back ?? 0));
    onChange(next);
    close();
    afterCall.current = insert.endsWith(')') && insert.length - (item.back ?? 0) > 0 && insert[cursor - range.from - 1] === '(' ? cursor : null;
    // cursor after the inserted text — the next level comes with «.»
    pendingSel.current = { start: cursor, end: cursor, value: next };
  };

  // keep the active entry in view
  useEffect(() => {
    if (!open) return;
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  /** A bracket edit as typing — through the browser, so that ⌘Z undoes it. */
  const applyEdit = (el: HTMLTextAreaElement, ed: BracketEdit) => {
    let done = true;
    if (ed.insert || ed.to > ed.from) {
      el.setSelectionRange(ed.from, ed.to);
      // `execCommand` keeps the browser's undo; where it is not there, the value goes through the caller
      done = ed.insert ? document.execCommand('insertText', false, ed.insert) : document.execCommand('delete');
      // the value always goes to the caller - not only through the browser's input event: without it the
      // field shows the brackets, the state does not have them, and the next render takes them away
      const typed = done ? el.value : value.slice(0, ed.from) + ed.insert + value.slice(ed.to);
      if (typed !== value) onChange(typed);
    }
    if (done) el.setSelectionRange(ed.selStart, ed.selEnd);
    // the value comes back from the caller — the selection once it is rendered, unless typed on already
    const expected = value.slice(0, ed.from) + ed.insert + value.slice(ed.to);
    pendingSel.current = { start: ed.selStart, end: ed.selEnd, value: expected };
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    // the `(` after a function the suggestion brought - it has it already: `not(|)` stays, no `not((|))`
    const call = afterCall.current;
    // Shift (it comes first, the `(` is Shift+8) and the other modifiers are not what is typed next
    if (!MODIFIER_KEYS.has(e.key)) afterCall.current = null;
    if (e.key === '(' && call != null && el.selectionStart === call && el.selectionEnd === call && value[call - 1] === '(') {
      e.preventDefault();
      return;
    }
    // `[` and `{` come with Option (Mac) or AltGr (Ctrl+Alt on Windows) — only shortcuts are left out
    if (!e.nativeEvent.isComposing && !e.metaKey && !(e.ctrlKey && !e.altKey) && e.key.length === 1) {
      const ed = bracketEdit(value, el.selectionStart, el.selectionEnd, e.key, isFeel(value));
      if (ed) { e.preventDefault(); applyEdit(el, ed); return; }
    }
    if (!open) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => (a + 1) % items.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => (a - 1 + items.length) % items.length); }
    else if (e.key === 'Enter' || e.key === 'Tab') {
      // already typed completely: Enter gives the new line instead of inserting the same again
      if (e.key === 'Enter' && range && items[active]?.insert === value.slice(range.from, range.to)) { close(); return; }
      e.preventDefault();
      accept(items[active]);
    }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  };

  return (
    <div className={`relative ${className ?? ''}`}>
      <textarea ref={inputRef} rows={1} wrap={expanded ? 'soft' : 'off'}
        value={value} disabled={disabled} placeholder={placeholder} title={title}
        onScroll={e => {
          if (!backRef.current) return;
          backRef.current.scrollLeft = e.currentTarget.scrollLeft;
          backRef.current.scrollTop = e.currentTarget.scrollTop;
        }}
        style={highlight ? { color: 'transparent', caretColor: isDark ? '#e5e7eb' : '#111827' } : undefined}
        onChange={e => { onChange(e.target.value); refresh(e.target.value, e.target.selectionStart); }}
        onKeyDown={onKeyDown}
        // cursor moved: an open list follows (or closes) — it only opens while typing
        onKeyUp={e => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && open) refresh(value, e.currentTarget.selectionStart); }}
        onClick={() => { if (open) close(); }}
        onFocus={() => setFocused(true)}
        onBlur={e => {
          setFocused(false);
          // collapsed, back from the start
          e.currentTarget.scrollLeft = 0;
          if (backRef.current) backRef.current.scrollLeft = 0;
          setTimeout(close, 120);
        }}
        // prose (a description) may have the spell check, expressions not
        autoComplete="off" spellCheck={!mono && !highlight}
        className={`block w-full resize-none ${box} rounded border outline-none ${font} ${expanded
          ? '[field-sizing:content] max-h-[60vh] overflow-y-auto'
          : 'overflow-hidden whitespace-pre'} ${c.input}`} />
      {highlight && (
        <div ref={backRef} aria-hidden
          className={`absolute inset-0 overflow-hidden pointer-events-none font-mono border border-transparent ${expanded ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'} ${box}`}>
          {tokenizeFeel(value, variables!).map((t, k) => <span key={k} className={tone[t.kind]}>{t.text}</span>)}
        </div>
      )}
      {open && (
        <div className={`absolute left-0 right-0 top-full mt-0.5 z-30 rounded border shadow-lg ${c.border2} ${c.panelStrong}`}>
          <div ref={listRef} className="max-h-48 overflow-y-auto">
            {items.map((it, i) => (
              <button key={`${it.doc ? 'f:' : 'v:'}${it.path}`} type="button"
                onMouseDown={e => { e.preventDefault(); accept(it); }}
                onMouseEnter={() => setActive(i)}
                className={`w-full text-left px-2 py-1 flex items-baseline gap-2 ${
                  i === active ? (isDark ? 'bg-white/10' : 'bg-black/10') : ''}`}>
                {it.enumOf ? (
                  <>
                    <span className={`text-[10px] font-mono ${tone.string}`}>{it.insert}</span>
                    <span className={`text-[9px] font-mono ${c.muted}`}>{it.enumOf.label.replace(/^Option\[|\]$/g, '')}</span>
                    <span className={`text-[9px] ml-auto flex-shrink-0 ${c.muted}`}>Wert</span>
                  </>
                ) : it.node ? (
                  <>
                    <span className={`text-[10px] font-mono ${tone.variable}`}>{it.node.name}</span>
                    <span className={`text-[9px] font-mono ${c.muted}`}>
                      {it.node.label}{it.node.type === 'context' || it.node.type === 'list' ? ' ›' : ''}
                    </span>
                    <span className={`text-[9px] ml-auto flex-shrink-0 ${c.muted}`}>
                      {FEEL_TYPE_LABEL[it.node.type]}{it.node.optional ? ' · optional' : ''}
                    </span>
                  </>
                ) : it.doc && (
                  <>
                    <span className={`text-[10px] font-mono ${tone.feel}`}>{it.doc.name}</span>
                    <span className={`text-[9px] font-mono truncate ${c.muted}`}>
                      {it.doc.kind === 'function' ? `(${it.doc.signature.slice(it.doc.name.length + 1, -1)})` : ''}
                    </span>
                    <span className={`text-[9px] ml-auto flex-shrink-0 ${c.muted}`}>{it.doc.category}</span>
                  </>
                )}
              </button>
            ))}
          </div>
          {/* explanation of the selected suggestion */}
          {items[active] && <Explain item={items[active]} isDark={isDark} tone={tone} />}
        </div>
      )}
    </div>
  );
}

/** explanation below the list: function with example, or variable with its origin */
function Explain({ item, isDark, tone }: { item: Completion; isDark: boolean; tone: Record<FeelTokenKind, string> }) {
  const c = cls(isDark);
  const box = `px-2 py-1.5 border-t text-[10px] leading-snug ${c.border2} ${c.muted}`;
  if (item.doc) {
    const d = item.doc;
    return (
      <div className={box}>
        <div className={`font-mono ${tone.feel}`}>{d.signature}</div>
        <div className="mt-0.5">{d.description}</div>
        {d.example && <div className="mt-0.5 font-mono">z. B. {d.example}</div>}
      </div>
    );
  }
  if (item.enumOf) {
    const n = item.enumOf;
    return (
      <div className={box}>
        <div><span className={`font-mono ${tone.string}`}>{item.insert}</span> — ein Wert von <span className="font-mono">{n.label.replace(/^Option\[|\]$/g, '')}</span> für <span className={`font-mono ${tone.variable}`}>{n.name}</span></div>
        <div className="mt-0.5">FEEL vergleicht ein Enum als Text</div>
      </div>
    );
  }
  const n = item.node!;
  return (
    <div className={box}>
      <div><span className={`font-mono ${tone.variable}`}>{item.path}</span> — {FEEL_TYPE_LABEL[n.type]}{n.optional ? ', optional' : ''} <span className="font-mono">({n.label})</span></div>
      {n.description && <div className="mt-0.5">{n.description}</div>}
      <div className="mt-0.5">aus {n.source}</div>
    </div>
  );
}
