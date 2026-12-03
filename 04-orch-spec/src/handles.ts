// Remember folder access beyond the session.
//
// A `FileSystemDirectoryHandle` can be stored in IndexedDB — the
// browser returns it on the next start, but asks for permission
// again. That is exactly what `ensureRead` is for: it first silently asks for the existing
// permission and only then the user.
//
// Used for the data folder (`dir`) and for every project folder
// (`project:<id>`) of the domain catalog.

const DB = 'orch-spec';
const STORE = 'handles';

// A browser may leave a question about a remembered folder open for good (seen in Opera: the
// catalog build and the import never came back). So every such question has a time limit - after
// it the folder counts as not readable, and it is chosen anew (that asks the browser afresh).
/** reading the remembered folder and asking for the permission it has: no user involved */
const SILENT_MS = 5000;
/** the prompt for access: the user reads and answers it */
const PROMPT_MS = 30000;
/** a prompt was never answered in this session - none is asked for any more */
let promptStuck = false;

async function within<T>(what: string, ms: number, work: Promise<T>, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>(resolve => {
    timer = setTimeout(() => {
      console.warn(`[orch-spec] ${what}: keine Antwort des Browsers nach ${ms / 1000} s`);
      resolve(late);
    }, ms);
  });
  try { return await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putHandle(key: string, handle: FileSystemDirectoryHandle): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(handle, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn('[orch-spec] putHandle:', e);
  }
}

export function getHandle(key: string): Promise<FileSystemDirectoryHandle | null> {
  const read = async (): Promise<FileSystemDirectoryHandle | null> => {
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  };
  return within(`gemerkter Ordner «${key}» lesen`, SILENT_MS, read(), null);
}

export async function delHandle(key: string): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* then it just stays there */ }
}

/**
 * Ensure read permission — first silently, then with a prompt. With `ask: false` only
 * silently: for what runs without a click right before it (the search of the import).
 */
export async function ensureRead(handle: FileSystemDirectoryHandle, ask = true): Promise<boolean> {
  const h = handle as FileSystemDirectoryHandle & {
    queryPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
    requestPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
  };
  try {
    const has = h.queryPermission?.({ mode: 'read' });
    if (has && await within(`Zugriff auf «${handle.name}» abfragen`, SILENT_MS, has, 'prompt' as PermissionState) === 'granted') return true;
    if (!ask || promptStuck) return false;
    // A prompt needs a user action. Without one Chrome refuses right away - other Chromium
    // browsers may leave the request open for good, and whatever waits for it never goes on
    // (the import from a BPMN: the click is long over when the file dialog closes).
    if (navigator.userActivation && !navigator.userActivation.isActive) return false;
    const asked = h.requestPermission?.({ mode: 'read' });
    if (!asked) return false;
    const stuck = Symbol('stuck');
    const answer = await within<PermissionState | typeof stuck>(`Zugriff auf «${handle.name}» erfragen`, PROMPT_MS, asked, stuck);
    if (answer === stuck) promptStuck = true;
    return answer === 'granted';
  } catch {
    return false;
  }
}
