/** Repairs the header of Qwen3.5 GGUF files that promise a layer which is not in the file. */

import { isWindowsPlatform, withModelFileLock } from './platform.js';
import { DEFAULT_WIN_OPFS_RETRY_DELAYS_MS, isWindowsOpfsLockError, sleepMs } from './runtimeErrors.js';

const textEncoder = new TextEncoder();

/**
 * Finds an ASCII byte sequence inside a Uint8Array buffer.
 */
function findAsciiBytes(buf: Uint8Array, str: string): number {
  const target = textEncoder.encode(str);
  outer: for (let i = 0; i <= buf.length - target.length; i++) {
    for (let j = 0; j < target.length; j++) {
      if (buf[i + j] !== target[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Patches Qwen3.5 MTP metadata keys strictly in-place (identical byte lengths)
 * inside a 64 KiB GGUF header buffer.
 * Returns true if the buffer was modified, false if no patch was needed.
 */
export function patchGgufHeaderBytes(headerBytes: Uint8Array): boolean {
  if (headerBytes.length < 64) return false;

  // Verify GGUF magic ('GGUF' = 0x47, 0x47, 0x55, 0x46)
  if (
    headerBytes[0] !== 0x47 ||
    headerBytes[1] !== 0x47 ||
    headerBytes[2] !== 0x55 ||
    headerBytes[3] !== 0x46
  ) {
    return false;
  }

  const dv = new DataView(headerBytes.buffer, headerBytes.byteOffset, headerBytes.byteLength);
  const nextnKey = 'qwen35.nextn_predict_layers';
  const nextnIdx = findAsciiBytes(headerBytes, nextnKey);
  if (nextnIdx < 0) return false;

  // In GGUF v3, key string is followed by uint32 value_type (4 = UINT32) and uint32 value
  const nextnTypeOffset = nextnIdx + nextnKey.length;
  if (nextnTypeOffset + 8 > headerBytes.length) return false;
  const nextnType = dv.getUint32(nextnTypeOffset, true);
  const nextnVal = dv.getUint32(nextnTypeOffset + 4, true);
  if (nextnType !== 4 || nextnVal === 0) return false;

  const blockKey = 'qwen35.block_count';
  const blockIdx = findAsciiBytes(headerBytes, blockKey);
  if (blockIdx < 0) return false;
  const blockTypeOffset = blockIdx + blockKey.length;
  if (blockTypeOffset + 8 > headerBytes.length) return false;
  const blockType = dv.getUint32(blockTypeOffset, true);
  const blockVal = dv.getUint32(blockTypeOffset + 4, true);
  if (blockType !== 4 || blockVal <= nextnVal) return false;

  // 1. Patch qwen35.block_count (e.g., 25 -> 24)
  dv.setUint32(blockTypeOffset + 4, blockVal - nextnVal, true);

  // 2. Patch qwen35.nextn_predict_layers (1 -> 0)
  dv.setUint32(nextnTypeOffset + 4, 0, true);

  // 3. Rename qwen35.attention.recurrent_layers -> qwen35.attention.recurrent_unused (same 33-byte length)
  const recKey = 'qwen35.attention.recurrent_layers';
  const recReplacement = 'qwen35.attention.recurrent_unused';
  const recIdx = findAsciiBytes(headerBytes, recKey);
  if (recIdx >= 0) {
    headerBytes.set(textEncoder.encode(recReplacement), recIdx);
  }

  return true;
}

function resolveOpfsHeaderPatchWorkerUrl(): string {
  try {
    if (
      typeof chrome !== 'undefined' &&
      chrome.runtime &&
      typeof chrome.runtime.getURL === 'function'
    ) {
      return chrome.runtime.getURL('opfs-header-patch-worker.js');
    }
  } catch {
    // Fallback for non-extension environments
  }
  return 'opfs-header-patch-worker.js';
}

async function writeOpfsHeaderInWorker(key: string, headerBytes: Uint8Array): Promise<void> {
  if (typeof Worker === 'undefined') {
    throw new Error('WorkerSyncHandleUnavailable');
  }

  // Must load a static 'self'-origin script (never a blob: URL) to satisfy MV3 extension_pages CSP.
  const workerUrl = resolveOpfsHeaderPatchWorkerUrl();
  const worker = new Worker(workerUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        reject(new Error('OPFS sync header patch timed out'));
      }, 10_000);
      worker.onmessage = (e: MessageEvent<any>) => {
        clearTimeout(timeoutId);
        if (e.data?.ok) {
          resolve();
        } else {
          const err = new Error(e.data?.message || 'OPFS sync header write failed');
          if (e.data?.name) err.name = e.data.name;
          reject(err);
        }
      };
      worker.onerror = (e) => {
        clearTimeout(timeoutId);
        reject(new Error(e?.message || 'OPFS sync header worker error'));
      };
      const copy = new Uint8Array(headerBytes.byteLength);
      copy.set(headerBytes);
      worker.postMessage({ key, headerBytes: copy.buffer }, [copy.buffer]);
    });
  } finally {
    worker.terminate();
  }
}

/**
 * Patches shard 1's GGUF header directly in OPFS (64 KiB in-place write, exact same file size)
 * so wllama 4.x keeps its WeakMap OPFS path binding and reads ALL shards via zero-copy
 * FileSystemSyncAccessHandle inside the worker instead of bouncing chunks through the main thread.
 *
 * On Windows NTFS, prefers an inline Worker with `createSyncAccessHandle()` (with bounded lock
 * retry for Windows Defender scan holds) to avoid Chromium's full 400-510 MB `.crswap` file copy
 * performed by `createWritable({ keepExistingData: true })`.
 *
 * Returns:
 * - 'clean': file is already valid / no patch needed (safe to pass Model untouched)
 * - 'patched': header patched in-place in OPFS (safe to pass Model untouched)
 * - 'unsupported': OPFS in-place write unavailable; caller should fall back to patchGgufHeaderBlob
 */
export async function patchOpfsHeaderInPlace(
  shardUrl: string,
  cacheKey?: string,
  retryDelaysMs: number[] = DEFAULT_WIN_OPFS_RETRY_DELAYS_MS
): Promise<'clean' | 'patched' | 'unsupported'> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage?.getDirectory ||
    typeof crypto === 'undefined' ||
    !crypto.subtle?.digest
  ) {
    return 'unsupported';
  }

  try {
    let key = cacheKey;
    if (!key) {
      const hashBuf = await crypto.subtle.digest('SHA-1', textEncoder.encode(shardUrl));
      const hashHex = Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      key = `${hashHex}_${shardUrl.split('/').pop()}`;
    }

    const opfsRoot = await navigator.storage.getDirectory();
    const cacheDir = await opfsRoot.getDirectoryHandle('cache', { create: false });
    const fileHandle = await cacheDir.getFileHandle(key);
    const file = await fileHandle.getFile();
    if (file.size < 64) return 'clean';

    const headerSize = Math.min(file.size, 65536);
    const headerBytes = new Uint8Array(await file.slice(0, headerSize).arrayBuffer());
    if (!patchGgufHeaderBytes(headerBytes)) {
      return 'clean';
    }

    const isWindows = isWindowsPlatform();
    if (isWindows) {
      let lockExhausted = false;
      const runSyncPatch = async () => {
        for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
          try {
            await writeOpfsHeaderInWorker(key, headerBytes);
            return 'patched' as const;
          } catch (err) {
            if ((err as Error)?.message === 'WorkerSyncHandleUnavailable') {
              break;
            }
            if (isWindowsOpfsLockError(err)) {
              if (attempt < retryDelaysMs.length) {
                await sleepMs(retryDelaysMs[attempt]);
                continue;
              }
              // Do NOT fall through to 5x createWritable(.crswap) 500 MB copies when locked
              lockExhausted = true;
              break;
            }
            if (/timed out/i.test((err as Error)?.message || '')) {
              // Worker timed out while holding/waiting on NTFS handle: avoid 500 MB .crswap fallback
              lockExhausted = true;
              break;
            }
            // Non-lock error (e.g. createSyncAccessHandle unsupported); fall through to createWritable
            break;
          }
        }
        return null;
      };
      // Narrow exclusive sub-lock so concurrent 'shared' cached readers never collide patching an unpatched shard
      const syncResult = await withModelFileLock('second-opfs-header-patch', runSyncPatch);
      if (syncResult === 'patched') {
        return 'patched';
      }
      if (lockExhausted) {
        return 'unsupported';
      }
    }

    if (typeof (fileHandle as any).createWritable !== 'function') {
      return 'unsupported';
    }

    const maxWritableAttempts = isWindows ? retryDelaysMs.length + 1 : 1;
    for (let attempt = 0; attempt < maxWritableAttempts; attempt++) {
      try {
        const writable = await (fileHandle as any).createWritable({ keepExistingData: true });
        try {
          await writable.write({ type: 'write', position: 0, data: headerBytes });
          await writable.close();
          return 'patched';
        } catch (writeErr) {
          // Critical: abort() discards the temp swap file instead of committing a partial write over the shard
          try {
            await writable.abort?.();
          } catch {
            // ignore abort error
          }
          throw writeErr;
        }
      } catch (err) {
        if (isWindows && isWindowsOpfsLockError(err) && attempt < maxWritableAttempts - 1) {
          await sleepMs(retryDelaysMs[attempt]);
          continue;
        }
        throw err;
      }
    }
    return 'unsupported';
  } catch {
    return 'unsupported';
  }
}

/**
 * Patches the GGUF metadata header of shard 1 in-memory (zero-copy for the bulk of the blob)
 * when a Qwen3.5 model was exported with `qwen35.nextn_predict_layers = 1` (`block_count = 25`)
 * in config.json but without the `blk.24.*` MTP tensors in the safetensors/GGUF weights.
 *
 * Used as fallback when OPFS in-place patching is unavailable (e.g. non-OPFS Blob input or tests).
 */
export async function patchGgufHeaderBlob(blob: Blob): Promise<Blob> {
  if (!blob || blob.size < 64) return blob;
  const headerSize = Math.min(blob.size, 65536);
  const headerSlice = blob.slice(0, headerSize);
  const ab =
    typeof headerSlice.arrayBuffer === 'function'
      ? await headerSlice.arrayBuffer()
      : await new Response(headerSlice).arrayBuffer();
  const headerBytes = new Uint8Array(ab);

  if (!patchGgufHeaderBytes(headerBytes)) {
    return blob;
  }

  const patchedBlob = new Blob([headerBytes, blob.slice(headerSize)], { type: blob.type });
  if ('name' in blob && (blob as any).name) {
    Object.defineProperty(patchedBlob, 'name', {
      value: (blob as any).name,
      writable: false,
      configurable: true,
    });
  }
  return patchedBlob;
}
