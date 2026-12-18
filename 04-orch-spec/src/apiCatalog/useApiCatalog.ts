// The API catalog of the open folder - read when somebody needs it (the admin area, «Aus dem
// API-Katalog»), not at the start: the index of a whole catalogue has some hundred KB.
import { useCallback, useEffect, useRef, useState } from 'react';
import { parseOpenApi, type OpenApiFile } from '../services/openApiFile';
import { useStore } from '../store';
import { applyImport, EMPTY_INDEX, readIndex, writeIndex, type CatalogApi, type CatalogIndex, type CatalogSource, type ImportPlan } from './catalog';

type Saved = { ok: true } | { ok: false; message: string };

export function useApiCatalog() {
  const { storage, getBackend } = useStore();
  const [state, setState] = useState<{ index: CatalogIndex; version?: string }>({ index: EMPTY_INDEX });
  const [loading, setLoading] = useState(true);
  /** the index is there but not readable - then nothing is written either */
  const [problem, setProblem] = useState('');
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    const be = getBackend();
    if (!be) return;
    try {
      const read = await readIndex(be);
      if (seq.current !== mine) return;
      setState(read); setProblem('');
    } catch (e) {
      if (seq.current !== mine) return;
      setProblem(e instanceof Error ? e.message : String(e));
    }
    setLoading(false);
  }, [getBackend]);
  useEffect(() => { setState({ index: EMPTY_INDEX }); setLoading(true); void refresh(); }, [storage, refresh]);

  /** writes through `run`, then reads what is there now */
  const write = useCallback(async (run: (be: NonNullable<ReturnType<typeof getBackend>>) => Promise<Saved>): Promise<Saved> => {
    const be = getBackend();
    if (!be) return { ok: false, message: 'Kein Ordner gewählt.' };
    if (problem) return { ok: false, message: problem };
    const r = await run(be).catch((e: unknown): Saved => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
    if (r.ok) await refresh();
    return r;
  }, [getBackend, problem, refresh]);

  const apply = useCallback((plan: ImportPlan, onProgress?: (done: number, of: number) => void) =>
    write(be => applyImport(be, state.index, state.version, plan, onProgress)), [write, state]);

  /** a new source, or the settings of one - its APIs only change with an import */
  const saveSource = useCallback((s: CatalogSource) => write(be => writeIndex(be, {
    version: 1,
    sources: [...state.index.sources.filter(x => x.id !== s.id), s].sort((a, b) => a.title.localeCompare(b.title)),
  }, state.version)), [write, state]);

  const removeSource = useCallback((s: CatalogSource) => write(async be => {
    const r = await writeIndex(be, { version: 1, sources: state.index.sources.filter(x => x.id !== s.id) }, state.version);
    if (r.ok) for (const a of s.apis) await be.delete(a.path).catch(() => undefined);
    return r;
  }), [write, state]);

  /** the OpenAPI of an API, as if its file had been chosen - with where it is from */
  const load = useCallback(async (source: CatalogSource, api: CatalogApi): Promise<{ ok: true; value: OpenApiFile } | { ok: false; message: string }> => {
    const read = await getBackend()?.read(api.path).catch(() => null);
    if (!read) return { ok: false, message: `«${api.path}» ist nicht lesbar - die Quelle im Admin-Bereich neu importieren.` };
    const r = parseOpenApi(read.text, `${[api.service, api.name].filter(Boolean).join('.')}.json`);
    return r.ok ? { ok: true, value: { ...r.value, catalog: { source: source.id, api: api.id, version: api.version } } } : r;
  }, [getBackend]);

  return { index: state.index, loading, problem, apply, saveSource, removeSource, load };
}

export type ApiCatalog = ReturnType<typeof useApiCatalog>;
