// Dedicated MV3 CSP-compliant Worker for Windows NTFS in-place OPFS GGUF header patching.
// Uses FileSystemSyncAccessHandle so Chromium writes only 64 KiB at offset 0 instead of
// copying an entire 400-508 MB shard into a .crswap temp file via createWritable().
self.onmessage = async (e) => {
  const { key, headerBytes } = e.data || {};
  let access = null;
  try {
    if (typeof key !== 'string' || !key || !(headerBytes instanceof ArrayBuffer)) {
      self.postMessage({ ok: false, name: 'TypeError', message: 'Invalid OPFS header patch payload' });
      return;
    }
    const root = await navigator.storage.getDirectory();
    const cacheDir = await root.getDirectoryHandle('cache', { create: false });
    const fileHandle = await cacheDir.getFileHandle(key);
    access = await fileHandle.createSyncAccessHandle();
    const written = access.write(new Uint8Array(headerBytes), { at: 0 });
    access.flush();
    access.close();
    access = null;
    if (written !== headerBytes.byteLength) {
      self.postMessage({ ok: false, name: 'QuotaExceededError', message: 'Short header write' });
      return;
    }
    self.postMessage({ ok: true });
  } catch (err) {
    if (access) {
      try {
        access.close();
      } catch {
        // ignore close error
      }
    }
    self.postMessage({
      ok: false,
      name: err && err.name ? String(err.name) : 'Error',
      message: err && err.message ? String(err.message) : String(err),
    });
  }
};
