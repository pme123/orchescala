// Storage backend: local folder (File System Access API),
// SharePoint folder (Microsoft Graph) or a folder of the studio (platform/studioBackend.ts).
// The store works only through this
// interface; paths are relative to the selected folder
// (`model.json`, `projects/<slug>.json`).
//
// «version» is an opaque string for conflict detection: for the local
// folder lastModified, for Graph the ETag.

export interface FileInfo { name: string; version: string }
export interface ReadResult { text: string; version: string }
export type WriteResult =
  | { ok: true; version: string }
  | { ok: false; reason: 'conflict' | 'exists' | 'forbidden' | 'error'; message: string; currentVersion?: string };
export type DeleteResult =
  | { ok: true }
  | { ok: false; reason: 'forbidden' | 'error' | 'conflict'; message: string };

export interface StorageBackend {
  kind: 'local' | 'sharepoint' | 'studio';
  name: string;
  /** null = file does not exist */
  read(path: string): Promise<ReadResult | null>;
  write(path: string, text: string, opts?: { ifMatch?: string; createOnly?: boolean }): Promise<WriteResult>;
  /** files only; empty if the folder is missing */
  list(dir: string): Promise<FileInfo[]>;
  /** the names of the folders in `dir` - for what takes the whole folder (the run of the studio);
   *  a backend without it only knows the folders orch-spec writes */
  dirs?(dir: string): Promise<string[]>;
  ensureDir(dir: string): Promise<void>;
  /** Remove a file; a missing file counts as removed. With `ifMatch` only this version
   *  (otherwise `conflict`) - atomic in SharePoint, locally checked right before removing */
  delete(path: string, opts?: { ifMatch?: string }): Promise<DeleteResult>;
}

// ── Local folder ─────────────────────────────────────────────────────────────
export class LocalBackend implements StorageBackend {
  kind = 'local' as const;
  constructor(private root: FileSystemDirectoryHandle) {}
  get name() { return this.root.name || 'Ordner'; }

  private async dirOf(path: string, create: boolean): Promise<{ dir: FileSystemDirectoryHandle; file: string }> {
    const parts = path.split('/').filter(Boolean);
    const file = parts.pop()!;
    let dir = this.root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create });
    return { dir, file };
  }

  async read(path: string): Promise<ReadResult | null> {
    try {
      const { dir, file } = await this.dirOf(path, false);
      const fh = await dir.getFileHandle(file);
      const f = await fh.getFile();
      return { text: await f.text(), version: String(f.lastModified) };
    } catch {
      return null;
    }
  }

  async write(path: string, text: string, opts: { ifMatch?: string; createOnly?: boolean } = {}): Promise<WriteResult> {
    try {
      const { dir, file } = await this.dirOf(path, true);
      if (opts.createOnly) {
        let exists = true;
        try { await dir.getFileHandle(file); } catch { exists = false; }
        if (exists) return { ok: false, reason: 'exists', message: 'Datei existiert bereits.' };
      }
      const fh = await dir.getFileHandle(file, { create: true });
      if (opts.ifMatch != null) {
        const cur = await fh.getFile();
        if (cur.lastModified > Number(opts.ifMatch)) {
          return { ok: false, reason: 'conflict', message: 'Datei wurde inzwischen geändert.', currentVersion: String(cur.lastModified) };
        }
      }
      const w = await fh.createWritable();
      await w.write(text);
      await w.close();
      const f = await fh.getFile();
      return { ok: true, version: String(f.lastModified) };
    } catch (e) {
      console.error('[arch-review] LocalBackend.write:', e);
      return { ok: false, reason: 'error', message: 'Schreiben fehlgeschlagen.' };
    }
  }

  async list(dir: string): Promise<FileInfo[]> {
    const out: FileInfo[] = [];
    try {
      let d = this.root;
      for (const p of dir.split('/').filter(Boolean)) d = await d.getDirectoryHandle(p);
      for await (const [name, handle] of d.entries()) {
        if (handle.kind !== 'file') continue;
        const f = await (handle as FileSystemFileHandle).getFile();
        out.push({ name, version: String(f.lastModified) });
      }
    } catch {
      // folder missing
    }
    return out;
  }

  async dirs(dir: string): Promise<string[]> {
    try {
      const d = await dir.split('/').filter(Boolean)
        .reduce<Promise<FileSystemDirectoryHandle>>(async (parent, p) => (await parent).getDirectoryHandle(p), Promise.resolve(this.root));
      const names: string[] = [];
      for await (const [name, handle] of d.entries()) if (handle.kind === 'directory') names.push(name);
      return names.sort();
    } catch {
      return []; // folder missing
    }
  }

  async ensureDir(dir: string): Promise<void> {
    let d = this.root;
    for (const p of dir.split('/').filter(Boolean)) d = await d.getDirectoryHandle(p, { create: true });
  }

  async delete(path: string, opts: { ifMatch?: string } = {}): Promise<DeleteResult> {
    let dir: FileSystemDirectoryHandle, file: string;
    try {
      ({ dir, file } = await this.dirOf(path, false));
    } catch {
      return { ok: true }; // folder missing → file does not exist
    }
    try {
      if (opts.ifMatch !== undefined) {
        const f = await (await dir.getFileHandle(file)).getFile();
        if (String(f.lastModified) !== opts.ifMatch)
          return { ok: false, reason: 'conflict', message: 'Die Datei wurde inzwischen geändert.' };
      }
      await dir.removeEntry(file);
      return { ok: true };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') return { ok: true };
      console.error('[orch-spec] LocalBackend.delete:', e);
      if (e instanceof DOMException && e.name === 'NotAllowedError') {
        return { ok: false, reason: 'forbidden', message: 'Keine Berechtigung zum Löschen im Ordner.' };
      }
      return { ok: false, reason: 'error', message: 'Löschen fehlgeschlagen.' };
    }
  }
}

// ── Demo (development only) ──────────────────────────────────────────────────
// Reads `sample-data/` via the dev server and keeps changes in memory —
// so the PoC can be demonstrated without selecting a folder.
export class DemoBackend implements StorageBackend {
  kind = 'local' as const;
  name = 'Demo (sample-data)';
  private overrides = new Map<string, string>();
  private extra = new Map<string, Set<string>>();
  /** deleted paths — the sample data itself stays untouched */
  private removed = new Set<string>();

  private url(p: string) { return `/sample-data/${p}`; }

  async read(path: string): Promise<ReadResult | null> {
    if (this.removed.has(path)) return null;
    const own = this.overrides.get(path);
    if (own != null) return { text: own, version: String(own.length) };
    try {
      const res = await fetch(this.url(path));
      if (!res.ok) return null;
      const text = await res.text();
      return { text, version: String(text.length) };
    } catch {
      return null;
    }
  }

  async write(path: string, text: string): Promise<WriteResult> {
    this.removed.delete(path);
    this.overrides.set(path, text);
    const dir = path.split('/').slice(0, -1).join('/');
    const name = path.split('/').pop()!;
    if (!this.extra.has(dir)) this.extra.set(dir, new Set());
    this.extra.get(dir)!.add(name);
    return { ok: true, version: String(text.length) };
  }

  async list(dir: string): Promise<FileInfo[]> {
    const names = new Set<string>(this.extra.get(dir) ?? []);
    try {
      const res = await fetch(this.url(dir));
      if (res.ok) for (const n of (await res.json()) as string[]) names.add(n);
    } catch { /* folder missing */ }
    return [...names]
      .filter(name => !this.removed.has(dir ? `${dir}/${name}` : name))
      .map(name => ({ name, version: '0' }));
  }

  async ensureDir(): Promise<void> { /* nothing to do */ }

  async delete(path: string): Promise<DeleteResult> {
    this.overrides.delete(path);
    this.removed.add(path);
    return { ok: true };
  }
}
