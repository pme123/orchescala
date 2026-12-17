// «Aus dem API-Katalog»: choose an API instead of a file - by service, name or operation.
import { Library, Loader2, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { searchApis, type CatalogApi, type CatalogSource } from '../apiCatalog/catalog';
import type { ApiCatalog } from '../apiCatalog/useApiCatalog';
import { cls } from '../ui';
import type { OpenApiFile } from './openApiFile';

/** more than fits a list to look through - then the search narrows it */
const MAX_ROWS = 200;

export default function ApiCatalogPicker({ catalog, project, isDark, onPick, onClose }: {
  catalog: ApiCatalog;
  /** the project the collection is for - its APIs come first */
  project?: string;
  isDark: boolean;
  onPick: (file: OpenApiFile, api: CatalogApi, source: CatalogSource) => void;
  onClose: () => void;
}) {
  const c = cls(isDark);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const found = useMemo(() => searchApis(catalog.index, query, project), [catalog.index, query, project]);
  const several = catalog.index.sources.length > 1;

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center pt-20" onClick={onClose}>
      <div role="dialog" aria-label="Aus dem API-Katalog" onClick={e => e.stopPropagation()}
        className={`w-[46rem] max-w-[95vw] max-h-[75vh] flex flex-col rounded-lg border shadow-xl ${c.border2} ${c.panelStrong}`}>
        <div className={`flex items-center gap-2 px-4 py-2.5 border-b ${c.border}`}>
          <Library size={14} className={c.muted2} />
          <span className={`text-xs font-semibold ${c.text}`}>Aus dem API-Katalog</span>
          <button onClick={onClose} title="Schliessen" className={`ml-auto p-1 rounded ${c.muted} ${c.hover}`}><X size={13} /></button>
        </div>
        <div className="px-4 py-3 flex-1 min-h-0 flex flex-col gap-2">
          <div className={`flex items-center gap-1 px-2 py-1 rounded border ${c.border2}`}>
            <Search size={11} className={c.muted} />
            <input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="Service, API oder Operation …"
              className={`flex-1 bg-transparent outline-none text-[11px] ${c.text}`} />
            <span className={`text-[10px] ${c.muted}`}>{found.length} API{found.length === 1 ? '' : 's'}</span>
          </div>
          {(error || catalog.problem) && <p className="text-[11px] text-rose-500">{error || catalog.problem}</p>}
          <div className={`flex-1 min-h-0 overflow-y-auto rounded border ${c.border2}`}>
            {catalog.loading && <p className={`p-3 text-[11px] flex items-center gap-1.5 ${c.muted}`}><Loader2 size={11} className="animate-spin" /> API-Katalog wird gelesen …</p>}
            {found.slice(0, MAX_ROWS).map(({ source, api, operations }) => (
              <button key={`${source.id}:${api.id}`} disabled={!!busy}
                onClick={() => void (async () => {
                  setBusy(api.id); setError('');
                  const r = await catalog.load(source, api);
                  setBusy('');
                  if (r.ok) onPick(r.value, api, source); else setError(r.message);
                })()}
                className={`w-full text-left px-3 py-1.5 border-b last:border-b-0 ${c.border} ${c.hover}`}>
                <span className="flex items-center gap-2 text-[11px]">
                  <span className={`font-semibold ${c.text}`}>{api.name}</span>
                  <span className={c.muted2}>{api.service}</span>
                  {busy === api.id && <Loader2 size={10} className="animate-spin" />}
                  <span className={`ml-auto text-[10px] ${c.muted}`}>
                    {source.project ? <span className="font-mono">{source.project} · </span> : null}{several ? `${source.title} · ` : ''}{api.version ? `${api.version} · ` : ''}{api.operations.length} Operation{api.operations.length === 1 ? '' : 'en'}
                  </span>
                </span>
                {operations.slice(0, 3).map(o => <span key={o.key} className={`block truncate text-[10px] font-mono ${c.muted}`}>{o.key}</span>)}
                {operations.length > 3 && <span className={`block text-[10px] ${c.muted}`}>… {operations.length - 3} weitere</span>}
              </button>
            ))}
            {found.length > MAX_ROWS && <p className={`px-3 py-2 text-[10px] ${c.muted}`}>{found.length - MAX_ROWS} weitere — die Suche eingrenzen.</p>}
            {!catalog.loading && !found.length && (
              <p className={`p-3 text-[11px] ${c.muted}`}>{catalog.index.sources.some(s => s.apis.length) ? 'Keine API passt zur Suche.' : 'Der API-Katalog ist leer — im Admin-Bereich unter «API-Katalog» importieren.'}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
