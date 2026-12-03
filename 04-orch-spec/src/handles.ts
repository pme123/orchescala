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

export async function getHandle(key: string): Promise<FileSystemDirectoryHandle | null> {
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
    if (await h.queryPermission?.({ mode: 'read' }) === 'granted') return true;
    if (!ask) return false;
    // A prompt needs a user action. Without one Chrome refuses right away - other Chromium
    // browsers may leave the request open for good, and whatever waits for it never goes on
    // (the import from a BPMN: the click is long over when the file dialog closes).
    if (navigator.userActivation && !navigator.userActivation.isActive) return false;
    return await h.requestPermission?.({ mode: 'read' }) === 'granted';
  } catch {
    return false;
  }
}
