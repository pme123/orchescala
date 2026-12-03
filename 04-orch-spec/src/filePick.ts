// Choosing files for an upload.
//
// The hidden `<input type="file">` behind a button is not reliable everywhere: in Opera its dialog
// closed and the chosen file never arrived. The browser's file picker hands the file over as the
// answer of the call - so every upload asks it, and gives the files to the input as if they had
// been chosen there (its `onChange` reads them as before). Without the picker (Firefox, Safari) the
// input opens its own dialog.

type OpenFilePicker = (o: object) => Promise<FileSystemFileHandle[]>;

/** the `accept` of an input as the picker's types: extensions and MIME types (`image/*`) */
export function pickerTypes(accept: string): Array<{ description: string; accept: Record<string, string[]> }> {
  const parts = accept.split(',').map(x => x.trim()).filter(Boolean);
  const extensions = parts.filter(x => x.startsWith('.'));
  const mimes = parts.filter(x => /^[\w.+-]+\/[\w.+*-]+$/.test(x));
  const byMime: Record<string, string[]> = {};
  for (const m of mimes) byMime[m] = [];
  if (extensions.length) {
    // the extensions go with the first MIME type - or with a neutral one
    const key = mimes.find(m => !m.endsWith('/*')) ?? 'application/octet-stream';
    byMime[key] = extensions;
  }
  if (!Object.keys(byMime).length) return [];
  return [{ description: extensions.map(x => x.slice(1).toUpperCase()).join(', ') || 'Dateien', accept: byMime }];
}

/**
 * Open the file dialog for this input - from a click. The chosen files arrive in its `onChange`.
 */
export async function chooseFile(input: HTMLInputElement | null): Promise<void> {
  if (!input) return;
  const pick = (window as unknown as { showOpenFilePicker?: OpenFilePicker }).showOpenFilePicker;
  if (!pick || typeof DataTransfer === 'undefined') { input.click(); return; }
  const types = pickerTypes(input.accept);
  const files = new DataTransfer();
  try {
    let handles: FileSystemFileHandle[];
    try {
      handles = await pick.call(window, { multiple: input.multiple, ...(types.length ? { types } : {}) });
    } catch (e) {
      // A TypeError is an option the browser does not take - here that can only be the types
      // (a closed dialog is an AbortError): ask without them. If it is thrown again, it goes the
      // way of every other error below.
      if (!(e instanceof TypeError)) throw e;
      handles = await pick.call(window, { multiple: input.multiple });
    }
    // a file gone or not readable since the choice: like a picker that failed
    for (const h of handles) files.items.add(await h.getFile());
  } catch (e) {
    // closed without a file: nothing to do - anything else: the input's own dialog
    if (!(e instanceof Error && e.name === 'AbortError')) {
      console.warn('[orch-spec] Datei-Dialog:', e);
      input.click();
    }
    return;
  }
  if (!files.files.length) return;
  input.files = files.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
