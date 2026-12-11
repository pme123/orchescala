// The search in the header: a button (or ⌘K / Ctrl+K / "/") opens a dialog that searches all pages.
import React from 'react';
import {CornerDownLeft, FileText, Hash, Search as SearchIcon} from 'lucide-react';
import {sections} from './docs';
import {highlightParts, isSearchIndexReady, search, SEARCH_LIMIT, searchIndex, type SearchHit, termsOf} from './search';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** The text with the words of the query marked. */
const Highlight = ({text, terms}: {text: string; terms: string[]}) => {
  return (
    <>
      {highlightParts(text, terms).map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="search-mark">
            {part}
          </mark>
        ) : (
          <React.Fragment key={i}>{part}</React.Fragment>
        ),
      )}
    </>
  );
};

const sectionTitleOf = (docId: string) => sections.find(s => s.docs.some(d => d.id === docId))?.title;

export const SearchButton = ({isDark, onOpen}: {isDark: boolean; onOpen: () => void}) => (
  <button
    onClick={onOpen}
    title={`Search the documentation (${isMac ? '⌘' : 'Ctrl+'}K)`}
    aria-label="Search the documentation"
    className={`inline-flex items-center gap-2 rounded-lg border px-2 sm:px-3 py-1.5 text-xs font-mono transition-colors cursor-pointer ${
      isDark
        ? 'border-white/10 text-white/45 hover:border-white/30 hover:text-white/80'
        : 'border-black/10 text-black/45 hover:border-black/30 hover:text-black/80'
    }`}
  >
    <SearchIcon className="w-4 h-4" />
    <span className="hidden md:inline w-32 text-left">Search docs…</span>
    <kbd
      className={`hidden md:inline rounded border px-1.5 text-[10px] ${isDark ? 'border-white/15' : 'border-black/15'}`}
    >
      {isMac ? '⌘K' : 'Ctrl K'}
    </kbd>
  </button>
);

export const SearchDialog = ({
  isDark,
  onClose,
  navigate,
}: {
  isDark: boolean;
  onClose: () => void;
  navigate: (href: string) => void;
}) => {
  const [query, setQuery] = React.useState('');
  const [active, setActive] = React.useState(0);
  const listRef = React.useRef<HTMLUListElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  // usually built already (App.tsx, when idle) - otherwise right after the dialog is shown, with "loading" until then
  const [ready, setReady] = React.useState(isSearchIndexReady);
  React.useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => {
      searchIndex();
      setReady(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [ready]);
  const {hits, total} = React.useMemo(() => (ready ? search(query) : {hits: [], total: 0}), [query, ready]);
  const terms = React.useMemo(() => termsOf(query), [query]);
  // on close: the focus back where it was (e.g. the search button) - taken before the search field gets it
  const [focusBefore] = React.useState(() => document.activeElement as HTMLElement | null);
  React.useEffect(() => () => focusBefore?.focus?.({preventScroll: true}), [focusBefore]);
  React.useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({block: 'nearest'});
  }, [active]);
  // no scrolling of the page behind the dialog
  React.useEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);

  const open = (hit: SearchHit) => {
    onClose();
    navigate(hit.href);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return; // Enter that ends an IME composition is no selection
    if (e.key === 'Tab') {
      // the focus stays in the dialog: in the search field (the hits are chosen with the arrow keys)
      e.preventDefault();
      inputRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(a => Math.min(a + 1, Math.max(0, hits.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(a => Math.max(a - 1, 0));
    } else if (e.key === 'Enter' && hits[active]) {
      e.preventDefault();
      open(hits[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  const faint = isDark ? 'text-white/40' : 'text-black/40';
  return (
    <div
      className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm flex items-start justify-center px-4 pt-[8vh]"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search the documentation"
        className={`w-full max-w-2xl rounded-2xl border shadow-2xl overflow-hidden ${
          isDark ? 'bg-[#1f2023] border-white/10 text-white' : 'bg-[#fbfaf7] border-black/10 text-gray-900'
        }`}
        onKeyDown={onKeyDown}
        // the focus back to the search field after a click in the dialog (not when text was selected) -
        // so the keys keep working
        onMouseUp={() => {
          if (window.getSelection()?.isCollapsed !== false) inputRef.current?.focus();
        }}
      >
        <div className={`flex items-center gap-3 px-4 border-b ${isDark ? 'border-white/10' : 'border-black/10'}`}>
          <SearchIcon className={`w-4 h-4 shrink-0 ${faint}`} />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setActive(0);
            }}
            placeholder="Search all pages - e.g. worker mocking"
            aria-label="Search"
            spellCheck={false}
            className="w-full bg-transparent py-4 font-mono text-sm outline-none placeholder:opacity-40"
          />
          <kbd className={`rounded border px-1.5 text-[10px] font-mono ${faint} ${isDark ? 'border-white/15' : 'border-black/15'}`}>
            Esc
          </kbd>
        </div>
        <div className="max-h-[65vh] overflow-y-auto">
          {!ready && terms.length > 0 ? (
            <p className={`px-5 py-8 text-center text-xs font-mono ${faint}`}>Loading the pages …</p>
          ) : terms.length === 0 ? (
            <p className={`px-5 py-8 text-center text-xs font-mono ${faint}`}>
              Searches the text, the headings and the code of all {sections.reduce((n, s) => n + s.docs.length, 0)} pages.
            </p>
          ) : hits.length === 0 ? (
            <p className={`px-5 py-8 text-center text-xs font-mono ${faint}`}>No results for «{query.trim()}».</p>
          ) : (
            <ul ref={listRef} className="p-2">
              {hits.map((hit, i) => {
                const {doc, heading, headingId} = hit.section;
                const isActive = i === active;
                return (
                  <li key={hit.href + i} data-index={i}>
                    <a
                      href={hit.href}
                      onClick={e => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                        e.preventDefault();
                        open(hit);
                      }}
                      onMouseMove={() => setActive(i)}
                      className={`flex gap-3 rounded-xl px-3 py-2.5 ${
                        isActive ? (isDark ? 'bg-white/[0.07]' : 'bg-black/[0.05]') : ''
                      }`}
                    >
                      {headingId ? (
                        <Hash className={`w-4 h-4 mt-0.5 shrink-0 ${isActive ? 'text-orange-400' : faint}`} />
                      ) : (
                        <FileText className={`w-4 h-4 mt-0.5 shrink-0 ${isActive ? 'text-orange-400' : faint}`} />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className={`text-[10px] font-mono uppercase tracking-[0.2em] truncate ${faint}`}>
                          {sectionTitleOf(doc.id)} // {doc.title}
                        </div>
                        <div className="text-sm font-semibold truncate">
                          <Highlight text={heading} terms={terms} />
                        </div>
                        {hit.snippet && (
                          <div
                            className={`mt-0.5 text-xs font-mono leading-relaxed line-clamp-2 ${
                              isDark ? 'text-white/55' : 'text-black/55'
                            }`}
                          >
                            <Highlight text={hit.snippet} terms={terms} />
                          </div>
                        )}
                      </div>
                      {isActive && <CornerDownLeft className={`w-4 h-4 mt-0.5 shrink-0 ${faint}`} />}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div
          className={`flex items-center justify-between gap-4 px-4 py-2 border-t text-[10px] font-mono ${faint} ${
            isDark ? 'border-white/10' : 'border-black/10'
          }`}
        >
          <span className="hidden sm:inline">↑ ↓ to select · ↵ to open · Esc to close</span>
          {total > 0 && (
            <span className="ml-auto">
              {total > SEARCH_LIMIT ? `${SEARCH_LIMIT} of ${total}` : total} {total === 1 ? 'result' : 'results'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

/** ⌘K / Ctrl+K toggles the search; "/" opens it (not while typing in a field). */
export function useSearchShortcut(setOpen: React.Dispatch<React.SetStateAction<boolean>>) {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(o => !o);
      } else if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);
}
