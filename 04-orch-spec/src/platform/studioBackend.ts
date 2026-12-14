// The storage «Studio» (P15, step 6.6): the studio keeps one spec - in its database, or in files of it - for
// the projects that keep theirs there instead of in a local folder or in SharePoint. orch-spec reads and
// writes it over REST (`/spec/…` of the studio, on the origin of the page); the «version» is the one the studio
// names (`ETag`). With a login of the studio reading asks for `spec.view`, writing for `spec.edit`; while
// a run of a project is open the studio refuses to write its files (423) - as orch-spec locks them itself.
import type { DeleteResult, FileInfo, ReadResult, StorageBackend, WriteResult } from '../backend';

const quoted = (version: string) => `"${version}"`;
const unquoted = (etag: string | null) => (etag ?? '').replace(/^W\//, '').replace(/^"(.*)"$/, '$1');

type Refusal = { error?: unknown; reason?: unknown; currentVersion?: unknown };
const refusal = async (r: Response): Promise<Refusal> => {
  const json = (await r.json().catch(() => undefined)) as unknown;
  return json && typeof json === 'object' ? json as Refusal : {};
};
/** What the studio refuses with - its own text, or what the status means. */
const messageOf = (r: Response, body: Refusal): string =>
  typeof body.error === 'string' && body.error ? body.error
    : r.status === 401 ? 'Die Anmeldung am Studio ist abgelaufen – die Seite neu laden.'
    : `Das Studio antwortet mit ${r.status}.`;

/** What orch-spec calls the spec of the studio - in the header, at the start. */
export const STUDIO_SPEC_NAME = 'Studio';

export class StudioBackend implements StorageBackend {
  kind = 'studio' as const;
  name = STUDIO_SPEC_NAME;
  constructor(private fetchFn: typeof fetch = (...args) => fetch(...args)) {}

  private file(path: string) { return `/spec/file?path=${encodeURIComponent(path)}`; }
  private call(url: string, init: RequestInit = {}) { return this.fetchFn(url, { cache: 'no-store', ...init }); }

  async read(path: string): Promise<ReadResult | null> {
    const r = await this.call(this.file(path));
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(messageOf(r, await refusal(r)));
    return { text: await r.text(), version: unquoted(r.headers.get('ETag')) };
  }

  async write(path: string, text: string, opts: { ifMatch?: string; createOnly?: boolean } = {}): Promise<WriteResult> {
    try {
      const r = await this.call(this.file(path), {
        method: 'PUT',
        body: text,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          ...(opts.ifMatch != null ? { 'If-Match': quoted(opts.ifMatch) } : {}),
          ...(opts.createOnly ? { 'If-None-Match': '*' } : {}),
        },
      });
      if (r.ok) {
        const { version } = (await r.json()) as { version?: unknown };
        return { ok: true, version: typeof version === 'string' ? version : unquoted(r.headers.get('ETag')) };
      }
      const body = await refusal(r);
      const message = messageOf(r, body);
      if (r.status === 409 && body.reason === 'exists') return { ok: false, reason: 'exists', message };
      if (r.status === 409) return { ok: false, reason: 'conflict', message, ...(typeof body.currentVersion === 'string' ? { currentVersion: body.currentVersion } : {}) };
      // no role to write, or the spec of the project is locked by a run
      if (r.status === 401 || r.status === 403 || r.status === 423) return { ok: false, reason: 'forbidden', message };
      return { ok: false, reason: 'error', message };
    } catch (e) {
      console.error('[orch-spec] StudioBackend.write:', e);
      return { ok: false, reason: 'error', message: 'Keine Verbindung zum Studio.' };
    }
  }

  private async entries(dir: string): Promise<{ files: FileInfo[]; dirs: string[] }> {
    const r = await this.call(`/spec/files?dir=${encodeURIComponent(dir.split('/').filter(Boolean).join('/'))}`, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(messageOf(r, await refusal(r)));
    const json = (await r.json()) as { files?: unknown; dirs?: unknown };
    const files = Array.isArray(json.files) ? json.files : [];
    return {
      files: files.flatMap((f): FileInfo[] => {
        const { name, version } = (f ?? {}) as Record<string, unknown>;
        return typeof name === 'string' && typeof version === 'string' ? [{ name, version }] : [];
      }),
      dirs: Array.isArray(json.dirs) ? json.dirs.filter((d): d is string => typeof d === 'string') : [],
    };
  }

  async list(dir: string): Promise<FileInfo[]> { return (await this.entries(dir)).files; }
  async dirs(dir: string): Promise<string[]> { return (await this.entries(dir)).dirs; }
  /** the studio knows no empty folder - one is there with its first file */
  async ensureDir(): Promise<void> { /* nothing to do */ }

  async delete(path: string, opts: { ifMatch?: string } = {}): Promise<DeleteResult> {
    try {
      const r = await this.call(this.file(path), { method: 'DELETE', headers: opts.ifMatch !== undefined ? { 'If-Match': quoted(opts.ifMatch) } : {} });
      if (r.ok) return { ok: true };
      const message = messageOf(r, await refusal(r));
      if (r.status === 409) return { ok: false, reason: 'conflict', message };
      if (r.status === 401 || r.status === 403 || r.status === 423) return { ok: false, reason: 'forbidden', message };
      return { ok: false, reason: 'error', message };
    } catch (e) {
      console.error('[orch-spec] StudioBackend.delete:', e);
      return { ok: false, reason: 'error', message: 'Keine Verbindung zum Studio.' };
    }
  }
}
