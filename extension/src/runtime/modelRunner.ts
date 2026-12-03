/**
 * Model Runtime Controller using wllama for Second Chrome Extension.
 *
 * Implements in-browser local inference per PLAN.md Sections 9.5 and 9.6:
 * - Checks WebGPU / WebAssembly support.
 * - Detects weak hardware / suggests 0.8B fallback.
 * - Handles first-time user consent to download weights.
 * - Streams tokens word-by-word for move explanations.
 * - Caches weights and allows deleting model files.
 */

import { Wllama } from '@wllama/wllama';
import {
  HardwareSupport,
  ModelConfig,
  ModelKey,
  MODEL_CONFIGS,
  checkHardwareCapabilities,
} from './modelMetadata.js';

export type { HardwareSupport, ModelConfig, ModelKey };
export { MODEL_CONFIGS };

export interface ThreadSelectionOptions {
  useWebGpu?: boolean;
  approxSizeMB?: number;
}

/**
 * Computes optimal WASM pthread count for the host CPU and backend:
 * - On WebGPU (full offload), uses 2–4 threads (avoiding spawning 12 idle pthreads when layers run on GPU).
 * - On CPU WASM (and hybrid GPU+CPU offload), matches physical core estimates on SMT laptops and
 *   Apple Silicon P-cores (`<=8 -> 4`, `<=12 -> 6`, `>12 -> min(12, floor(hc * 0.75))`).
 * - For future >3.5 GiB models (above wllama 4.0 `RPC_CONFIG.mainMemMax = 3584 MiB`),
 *   divides the thread budget across the exact estimated WASM worker count (`ceil(approxSizeMB / 3584)`).
 */
export function computeOptimalThreads(
  hardwareConcurrency?: number,
  options: ThreadSelectionOptions = {}
): number {
  const hc =
    Number.isFinite(hardwareConcurrency) && (hardwareConcurrency as number) > 0
      ? Math.floor(hardwareConcurrency as number)
      : 4;

  if (options.useWebGpu) {
    if (hc <= 2) return 1;
    return Math.min(4, Math.max(2, Math.floor(hc / 2)));
  }

  let threads: number;
  if (hc <= 2) {
    threads = 1;
  } else if (hc <= 4) {
    threads = hc - 1;
  } else if (hc <= 8) {
    // 4C/8T SMT laptops & 4P+4E Apple Silicon: 4 threads avoids hyperthread/E-core barrier stalls
    threads = 4;
  } else if (hc <= 12) {
    // 6C/12T SMT laptops: 6 threads matches physical cores cleanly
    threads = 6;
  } else {
    threads = Math.min(12, Math.floor(hc * 0.75));
  }

  // wllama 4.0 RPC_CONFIG.mainMemMax is 3584 MiB; models <=3584 MB run in 1 WASM worker,
  // larger models split across ceil(size / 3584) workers that each spawn n_threads pthreads.
  if (options.approxSizeMB && options.approxSizeMB > 3584) {
    const estimatedWorkers = Math.ceil(options.approxSizeMB / 3584);
    threads = Math.max(2, Math.floor(threads / estimatedWorkers));
  }
  return threads;
}

export interface RuntimeInfo {
  backend: 'webgpu' | 'cpu';
  threads: number;
  modelKey: string;
  loaded: boolean;
}

export interface GenerationMetrics {
  tokens: number;
  tokensPerSec: number;
  ttftMs: number;
  totalMs: number;
  backend: 'webgpu' | 'cpu';
}

export interface ModelDownloadProgress {
  phase: 'idle' | 'downloading' | 'loading' | 'ready' | 'error';
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  message: string;
  bytesPerSec?: number;
  etaSeconds?: number;
}

export type DownloadProgress = ModelDownloadProgress;

export type ProgressCallback = (progress: ModelDownloadProgress) => void;
export type TokenCallback = (token: string) => void;

function nowHighResMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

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

/**
 * Patches shard 1's GGUF header directly in OPFS (64 KiB in-place write, exact same file size)
 * so wllama 4.x keeps its WeakMap OPFS path binding and reads ALL shards via zero-copy
 * FileSystemSyncAccessHandle inside the worker instead of bouncing chunks through the main thread.
 *
 * Returns:
 * - 'clean': file is already valid / no patch needed (safe to pass Model untouched)
 * - 'patched': header patched in-place in OPFS (safe to pass Model untouched)
 * - 'unsupported': OPFS in-place write unavailable; caller should fall back to patchGgufHeaderBlob
 */
export async function patchOpfsHeaderInPlace(
  shardUrl: string,
  cacheKey?: string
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

    if (typeof (fileHandle as any).createWritable !== 'function') {
      return 'unsupported';
    }
    const writable = await (fileHandle as any).createWritable({ keepExistingData: true });
    try {
      await writable.write({ type: 'write', position: 0, data: headerBytes });
      await writable.close();
    } catch (writeErr) {
      // Critical: abort() discards the temp swap file instead of committing a partial write over the shard
      try {
        await writable.abort?.();
      } catch {
        // ignore abort error
      }
      throw writeErr;
    }
    return 'patched';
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

const DEFAULT_STOP_TOKENS = ['<|im_end|>', '<|endoftext|>'];

function escapeRegexChars(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Returns the length of the longest suffix of `text` that is a non-empty prefix
 * of any stop token, so partial stop tokens split across stream chunks are held back.
 */
function trailingStopPrefixLength(text: string, stopTokens: readonly string[]): number {
  let maxMatch = 0;
  for (const token of stopTokens) {
    const limit = Math.min(text.length, token.length - 1);
    for (let len = limit; len >= 1; len--) {
      if (text.endsWith(token.slice(0, len))) {
        if (len > maxMatch) maxMatch = len;
        break;
      }
    }
  }
  return maxMatch;
}

export class ModelRunner {
  private wllama: any = null;
  private currentModelKey: ModelKey | null = null;
  private isLoaded: boolean = false;
  private isGenerating: boolean = false;
  private abortController: AbortController | null = null;

  private customWllamaInstance: any = null;
  private loadPromise: Promise<void> | null = null;
  private loadingModelKey: ModelKey | null = null;
  private pendingLoadConfig: ModelConfig | null = null;
  private loadAbortController: AbortController | null = null;
  private loadProgressListeners: Set<ProgressCallback> = new Set();
  private activeGenPromise: Promise<void> | null = null;
  private cpuFallbackModels: Set<string> = new Set();
  private usingWebGpu: boolean = false;
  private activeThreads: number = 0;
  private cachedModelStatus: Partial<Record<'2B' | '0.8B', boolean>> = {};

  constructor(wllamaInstance?: any) {
    if (wllamaInstance) {
      this.customWllamaInstance = wllamaInstance;
      this.wllama = wllamaInstance;
      this.isLoaded = true;
      this.currentModelKey = null;
    }
  }

  private createWllamaInstance(suppressNativeLog: boolean): Wllama {
    const wasmUrl =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('wasm/wllama.wasm')
        : typeof window !== 'undefined' && window.location?.href
          ? new URL('./wasm/wllama.wasm', window.location.href).href
          : '/wasm/wllama.wasm';
    const wllamaConfig = {
      'single-thread/wllama.wasm': wasmUrl,
      'multi-thread/wllama.wasm': wasmUrl,
      default: wasmUrl,
    };
    const instance = new Wllama(
      wllamaConfig,
      suppressNativeLog
        ? { suppressNativeLog: true, allowOffline: true, parallelDownloads: 3 }
        : {
            suppressNativeLog: false,
            allowOffline: true,
            parallelDownloads: 3,
            logger: {
              debug: (...args: any[]) => console.debug('[wllama]', ...args),
              log: (...args: any[]) => console.debug('[wllama]', ...args),
              warn: (...args: any[]) => console.debug('[wllama:warn]', ...args),
              error: (...args: any[]) => console.warn('[wllama:error]', ...args),
            },
          }
    );
    // MV3 extension CSP forbids external CDN compat scripts; native Chrome supports JSPI + Relaxed SIMD.
    if (typeof instance.setCompat === 'function') {
      instance.setCompat(null);
    }
    return instance;
  }

  private async teardownWllama(): Promise<void> {
    const instance = this.wllama;
    this.isLoaded = false;
    this.usingWebGpu = false;
    this.activeThreads = 0;
    this.currentModelKey = null;
    if (!instance) return;

    try {
      if (typeof instance.unloadModel === 'function') {
        await instance.unloadModel();
      }
      if (!this.customWllamaInstance && typeof instance.exit === 'function') {
        await instance.exit();
      } else if (this.customWllamaInstance && typeof instance.unloadModel !== 'function' && typeof instance.exit === 'function') {
        await instance.exit();
      }
    } catch {
      // ignore teardown errors
    }
    if (!this.customWllamaInstance && this.wllama === instance) {
      this.wllama = null;
    }
  }

  /**
   * Check browser hardware capabilities for WebGPU, JSPI, device memory, and WebAssembly.
   */
  public static async checkHardware(): Promise<HardwareSupport> {
    return checkHardwareCapabilities();
  }

  public isModelLoaded(): boolean {
    return this.isLoaded && this.wllama !== null;
  }

  public getCurrentModel(): '2B' | '0.8B' | null {
    return this.currentModelKey;
  }

  public getRuntimeInfo(): RuntimeInfo {
    const rawCores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
    const fallbackThreads = computeOptimalThreads(rawCores, { useWebGpu: this.usingWebGpu });
    return {
      backend: this.usingWebGpu ? 'webgpu' : 'cpu',
      threads: this.activeThreads > 0 ? this.activeThreads : fallbackThreads,
      modelKey: this.currentModelKey ?? '',
      loaded: this.isLoaded && this.wllama !== null,
    };
  }

  /**
   * Cancels any active model download or initialization cleanly.
   */
  public cancelDownload(): void {
    this.abortLoad();
  }

  /**
   * Checks whether the requested model's shards are already downloaded in OPFS cache.
   * Prefers targeted shard lookups (O(shards)) over full directory scans when available.
   */
  public async isModelCached(modelKey: '2B' | '0.8B'): Promise<boolean> {
    if (this.isLoaded && this.currentModelKey === modelKey) return true;
    // Only memoize positive cache hits; never permanently cache `false` so weights
    // downloaded in another browser window/panel are discovered immediately.
    if (this.cachedModelStatus[modelKey] === true) {
      return true;
    }
    const config = MODEL_CONFIGS[modelKey];
    if (!config) return false;
    try {
      const tempWllama: any = this.wllama || this.createWllamaInstance(true);
      const expectedShards = config.shards?.length ? config.shards : [config.url];
      const cm = tempWllama?.cacheManager;

      // Fast targeted shard check: avoids reading & JSON-parsing unrelated OPFS metadata entries
      if (
        typeof cm?.getNameFromURL === 'function' &&
        typeof cm?.getMetadata === 'function' &&
        typeof cm?.getSize === 'function'
      ) {
        const checks = await Promise.all(
          expectedShards.map(async (shardUrl) => {
            const key = await cm.getNameFromURL(shardUrl);
            const [meta, size] = await Promise.all([cm.getMetadata(key), cm.getSize(key)]);
            return Boolean(
              meta &&
                meta.originalURL === shardUrl &&
                typeof meta.originalSize === 'number' &&
                meta.originalSize > 0 &&
                size === meta.originalSize
            );
          })
        );
        const isCached = checks.every(Boolean);
        if (isCached) this.cachedModelStatus[modelKey] = true;
        return isCached;
      }

      // Fallback: cacheManager.list() safely ignores unrelated incomplete multi-shard downloads
      if (typeof cm?.list === 'function') {
        const entries = await cm.list();
        if (Array.isArray(entries)) {
          const isCached = expectedShards.every((shardUrl) =>
            entries.some(
              (entry: any) =>
                entry?.metadata?.originalURL === shardUrl &&
                typeof entry?.metadata?.originalSize === 'number' &&
                entry.metadata.originalSize > 0 &&
                entry.size === entry.metadata.originalSize
            )
          );
          if (isCached) this.cachedModelStatus[modelKey] = true;
          return isCached;
        }
      }
      if (tempWllama?.modelManager?.getModels) {
        const models = await tempWllama.modelManager.getModels();
        const isCached = models.some((m: any) => m.url === config.url);
        if (isCached) this.cachedModelStatus[modelKey] = true;
        return isCached;
      }
    } catch {
      // ignore OPFS access errors in non-browser test environments
    }
    return false;
  }

  /**
   * Aborts an in-flight model download or initialization if one is running.
   */
  public abortLoad(): void {
    if (this.loadingModelKey) {
      delete this.cachedModelStatus[this.loadingModelKey];
    }
    if (this.loadAbortController) {
      this.loadAbortController.abort();
    }
  }

  /**
   * Loads the model weights into wllama.
   *
   * Concurrent calls for the same model share a single load. This lets the
   * side panel warm the model in the background while still making
   * "Explain Move" wait for (rather than duplicate) that work.
   */
  public async loadModel(
    modelKey: ModelKey,
    onProgress?: ProgressCallback,
    forceReload: boolean | { forceReload?: boolean; signal?: AbortSignal } = false
  ): Promise<void> {
    const isForce = typeof forceReload === 'boolean' ? forceReload : Boolean(forceReload?.forceReload);
    const callerSignal = typeof forceReload === 'object' ? forceReload?.signal : undefined;

    if (callerSignal?.aborted) {
      throw new Error('Model loading aborted');
    }

    if (isForce) {
      delete this.cachedModelStatus[modelKey];
    }

    // Serialize all concurrent callers cleanly via a loop so 3-way model switches never race
    while (this.loadPromise) {
      if (callerSignal?.aborted) {
        throw new Error('Model loading aborted');
      }
      if (!isForce && this.loadingModelKey === modelKey) {
        const activeLoad = this.loadPromise;
        if (onProgress) {
          this.loadProgressListeners.add(onProgress);
        }
        try {
          if (callerSignal) {
            await new Promise<void>((resolve, reject) => {
              const onAbort = () => reject(new Error('Model loading aborted'));
              if (callerSignal.aborted) {
                onAbort();
                return;
              }
              callerSignal.addEventListener('abort', onAbort, { once: true });
              activeLoad.then(
                () => {
                  callerSignal.removeEventListener('abort', onAbort);
                  resolve();
                },
                (err) => {
                  callerSignal.removeEventListener('abort', onAbort);
                  reject(err);
                }
              );
            });
          } else {
            await activeLoad;
          }
        } finally {
          if (onProgress) {
            this.loadProgressListeners.delete(onProgress);
          }
        }
        return;
      }
      // A different model (or a forced reload) is being loaded. Abort & wait for it
      // to settle, then re-check the loop condition before starting our own load.
      const prevLoad = this.loadPromise;
      this.abortLoad();
      try {
        await prevLoad;
      } catch {
        // Ignore the previous load's error; the caller asked for a new load.
      }
    }

    if (callerSignal?.aborted) {
      throw new Error('Model loading aborted');
    }

    if (!isForce && this.isLoaded && this.currentModelKey === modelKey && this.wllama) {
      onProgress?.({
        phase: 'ready',
        percent: 100,
        loadedBytes: 0,
        totalBytes: 0,
        message: 'Model is already loaded.',
      });
      return;
    }

    const promise = this.loadModelInternal(modelKey, onProgress, callerSignal);
    this.loadPromise = promise;
    this.loadingModelKey = modelKey;
    try {
      await promise;
    } finally {
      if (this.loadPromise === promise) {
        this.loadPromise = null;
        this.loadingModelKey = null;
      }
    }
  }

  private emitLoadProgress(progress: ModelDownloadProgress): void {
    for (const listener of this.loadProgressListeners) {
      try {
        listener(progress);
      } catch {
        // isolate progress listener errors
      }
    }
  }

  private async loadModelInternal(
    modelKey: ModelKey,
    onProgress?: ProgressCallback,
    callerSignal?: AbortSignal
  ): Promise<void> {
    const config = MODEL_CONFIGS[modelKey];
    if (!config) throw new Error(`Unknown model key: ${modelKey}`);

    const localLoadController = new AbortController();
    this.loadAbortController = localLoadController;
    this.pendingLoadConfig = config;
    this.loadProgressListeners.clear();
    if (onProgress) {
      this.loadProgressListeners.add(onProgress);
    }
    const onCallerAbort = () => localLoadController.abort();
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      if (localLoadController.signal.aborted) {
        throw new Error('Model loading aborted');
      }

      const knownCached = this.cachedModelStatus[modelKey] === true;
      this.emitLoadProgress({
        phase: knownCached ? 'loading' : 'downloading',
        percent: 0,
        loadedBytes: 0,
        totalBytes: config.approxSizeMB * 1024 * 1024,
        message: knownCached
          ? `Loading local ${config.name} weights...`
          : `Connecting to Hugging Face for ${config.name}...`,
      });

      // Unload existing model if different (keep single-microtask hop for concurrent callers)
      if (this.wllama) {
        const prevWllama = this.wllama;
        this.isLoaded = false;
        this.usingWebGpu = false;
        this.currentModelKey = null;
        try {
          if (typeof prevWllama.unloadModel === 'function') {
            await prevWllama.unloadModel();
          } else if (typeof prevWllama.exit === 'function') {
            await prevWllama.exit();
          }
        } catch {
          // ignore
        }
        if (!this.customWllamaInstance && this.wllama === prevWllama) {
          this.wllama = null;
        }
      }

      const downloadStartMs = Date.now();
      let lastSampleTimeMs = downloadStartMs;
      let lastSampleBytes = 0;
      let emaBytesPerSec = 0;

      const progressCallback = ({ loaded, total }: { loaded: number; total: number }) => {
        const rawPct = total > 0 ? Math.round((loaded / total) * 95) : 0;
        const pct = Math.min(95, Math.max(0, rawPct));
        const loadedMB = (loaded / (1024 * 1024)).toFixed(1);
        const totalMB = total > 0 ? (total / (1024 * 1024)).toFixed(1) : `${config.approxSizeMB}`;
        const effectiveTotal = total || config.approxSizeMB * 1024 * 1024;

        const nowMs = Date.now();
        const dtSec = (nowMs - lastSampleTimeMs) / 1000;
        const deltaBytes = loaded - lastSampleBytes;
        if (deltaBytes > 0 && dtSec >= 0.1) {
          const instantBps = deltaBytes / dtSec;
          emaBytesPerSec =
            emaBytesPerSec > 0 ? emaBytesPerSec * 0.65 + instantBps * 0.35 : instantBps;
          lastSampleTimeMs = nowMs;
          lastSampleBytes = loaded;
        } else if (loaded > 0 && emaBytesPerSec === 0) {
          const totalElapsedSec = (nowMs - downloadStartMs) / 1000;
          if (totalElapsedSec >= 0.05) {
            emaBytesPerSec = loaded / totalElapsedSec;
          }
        }

        const bytesPerSec =
          emaBytesPerSec > 0 && Number.isFinite(emaBytesPerSec)
            ? Math.round(emaBytesPerSec)
            : undefined;
        const etaSeconds =
          bytesPerSec && bytesPerSec > 0 && effectiveTotal > loaded
            ? Math.max(0, Math.round((effectiveTotal - loaded) / bytesPerSec))
            : undefined;

        this.emitLoadProgress({
          phase: 'downloading',
          percent: pct,
          loadedBytes: loaded,
          totalBytes: effectiveTotal,
          message: `Downloading model weights: ${pct}% (${loadedMB} / ${totalMB} MB)`,
          ...(bytesPerSec !== undefined ? { bytesPerSec } : {}),
          ...(etaSeconds !== undefined ? { etaSeconds } : {}),
        });
      };

      const isModelForcedCpu = this.cpuFallbackModels.has(modelKey);
      const hasGpuApi =
        !isModelForcedCpu &&
        typeof navigator !== 'undefined' &&
        'gpu' in navigator &&
        Boolean((navigator as any).gpu);
      const hw = hasGpuApi ? await ModelRunner.checkHardware() : null;
      if (localLoadController.signal.aborted) {
        throw new Error('Model loading aborted');
      }

      const canUseWebGpu = Boolean(
        hw &&
          hw.webGpuSupported &&
          (hw.maxBufferSize === undefined || hw.maxBufferSize >= 256 * 1024 * 1024) &&
          !isModelForcedCpu
      );
      const rawThreads = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
      const modelUrl = config.url || (Array.isArray(config.shards) ? config.shards[0] : config.shards);

      const runLoadAttempt = async (
        useWebGpu: boolean,
        gpuLayerOverride?: number,
        tokenEmbdGpuOverride?: boolean
      ): Promise<void> => {
        if (!this.customWllamaInstance) {
          this.wllama = this.createWllamaInstance(true);
        }

        const isPartialHybrid = useWebGpu && gpuLayerOverride !== undefined && gpuLayerOverride < 99999;
        // During hybrid GPU+CPU offload, CPU layers need full CPU thread allocation (not GPU-minimal 2–4 threads)
        const threads = computeOptimalThreads(rawThreads, {
          useWebGpu: useWebGpu && !isPartialHybrid,
          approxSizeMB: config.approxSizeMB,
        });
        this.activeThreads = threads;
        // Use f16 KV cache on compact models (<=2.5 GB) and large-VRAM WebGPU for max speed & native FlashAttention;
        // switch to q8_0 on future large models (>2.5 GB) on CPU or tight-VRAM GPUs to halve KV footprint.
        const tightGpuVram =
          hw?.maxBufferSize !== undefined && hw.maxBufferSize < 1024 * 1024 * 1024;
        const kvCacheType: 'f16' | 'q8_0' =
          config.approxSizeMB > 2500 && (!useWebGpu || tightGpuVram) ? 'q8_0' : 'f16';
        // Guard large-vocab token_embd buffers (e.g. Qwen3.5 248K vocab = ~285 MB) against 128 MiB iGPU limits
        const storageAllowsTokenEmbd =
          hw?.maxStorageBufferBindingSize === undefined ||
          hw.maxStorageBufferBindingSize >= 256 * 1024 * 1024;
        const tokenEmbdOnGpu =
          tokenEmbdGpuOverride !== undefined
            ? tokenEmbdGpuOverride
            : useWebGpu && storageAllowsTokenEmbd;

        // Intercept loadModel to report buffer init progress and (ONLY for models explicitly flagged
        // `needsMtpHeaderPatch: true`) patch missing Qwen3.5 MTP header metadata before WASM parses it.
        // Reads `this.pendingLoadConfig` dynamically so reused wllama instances never read stale closures.
        if (this.wllama && typeof this.wllama.loadModel === 'function' && !this.wllama.__ggufPatchHooked) {
          const origLoadModel = this.wllama.loadModel.bind(this.wllama);
          this.wllama.loadModel = async (blobsOrModel: Blob[] | any, loadParams?: any) => {
            this.emitLoadProgress({
              phase: 'loading',
              percent: 95,
              loadedBytes: 0,
              totalBytes: 0,
              message: 'Initializing WebAssembly runtime buffers...',
            });
            if (!this.pendingLoadConfig?.needsMtpHeaderPatch) {
              return origLoadModel(blobsOrModel, loadParams);
            }
            if (Array.isArray(blobsOrModel)) {
              const patchedBlobs = [...blobsOrModel];
              if (patchedBlobs.length > 0) {
                patchedBlobs[0] = await patchGgufHeaderBlob(patchedBlobs[0]);
              }
              return origLoadModel(patchedBlobs, loadParams);
            }
            if (blobsOrModel && typeof blobsOrModel.open === 'function') {
              const primaryFile =
                (Array.isArray(blobsOrModel.files) &&
                  blobsOrModel.files.find(
                    (f: any) => f?.metadata?.originalURL === blobsOrModel.url
                  )) ||
                blobsOrModel.files?.[0];
              const firstUrl: string | undefined =
                primaryFile?.metadata?.originalURL || blobsOrModel.url;
              const firstKey: string | undefined = primaryFile?.name;
              if (firstUrl) {
                const status = await patchOpfsHeaderInPlace(firstUrl, firstKey);
                if (status === 'clean' || status === 'patched') {
                  return origLoadModel(blobsOrModel, loadParams);
                }
              }
              // Fallback if OPFS in-place write is unavailable
              const opened = await blobsOrModel.open();
              if (Array.isArray(opened) && opened.length > 0) {
                opened[0] = await patchGgufHeaderBlob(opened[0]);
              }
              return origLoadModel(opened, loadParams);
            }
            return origLoadModel(blobsOrModel, loadParams);
          };
          this.wllama.__ggufPatchHooked = true;
        }

        await this.wllama.loadModelFromUrl(modelUrl, {
          progressCallback,
          signal: localLoadController.signal,
          connections: 4,
          retries: 5,
          n_ctx: config.nCtx ?? 1536,
          n_parallel: 1,
          n_threads: threads,
          n_batch: 512,
          n_ubatch: 512,
          n_gpu_layers: useWebGpu ? (gpuLayerOverride ?? 99999) : 0,
          token_embd_on_gpu: tokenEmbdOnGpu,
          flash_attn: true,
          cache_type_k: kvCacheType,
          cache_type_v: kvCacheType,
          cache_idle_slots: true,
          reasoning: false,
          reasoning_budget_tokens: 0,
          warmup: false,
        });

        if (localLoadController.signal.aborted) {
          throw new Error('Model loading aborted');
        }

        // Verify that the native llama.cpp server loaded model tensors (failed loads leave nLayer or nVocab at 0).
        if (typeof this.wllama.getModelMetadata === 'function') {
          const meta = this.wllama.getModelMetadata();
          const nLayer = meta?.hparams?.nLayer ?? 0;
          const nVocab = meta?.hparams?.nVocab ?? 0;
          if (nLayer <= 0 || nVocab <= 0) {
            throw new Error(
              `Failed to initialize ${config.name} in runtime (nLayer=${nLayer}, nVocab=${nVocab}).`
            );
          }
        }
      };

      if (canUseWebGpu) {
        try {
          await runLoadAttempt(true);
          this.usingWebGpu = true;
        } catch (webGpuErr: any) {
          const isAbort =
            localLoadController.signal.aborted ||
            webGpuErr?.name === 'AbortError' ||
            webGpuErr?.message === 'Model loading aborted';
          const isNetworkErr = /Failed to fetch|HTTP \d+|NetworkError/i.test(
            String(webGpuErr?.message || '')
          );
          if (isAbort || isNetworkErr) {
            throw webGpuErr;
          }
          // For future large models (>2.5 GB), try adaptive hybrid GPU+CPU offload proportional to GPU buffer size
          let hybridSucceeded = false;
          if (config.approxSizeMB > 2500) {
            try {
              const gpuBudgetMB =
                hw?.maxBufferSize !== undefined ? hw.maxBufferSize / (1024 * 1024) : 1024;
              // Estimate safe layer count (~50% of model ratio, clamped 8..24) with token_embd on CPU
              const adaptiveLayers = Math.max(
                8,
                Math.min(24, Math.floor((gpuBudgetMB / Math.max(1, config.approxSizeMB)) * 28))
              );
              console.warn(
                `[ModelRunner] Full WebGPU offload failed on large model. Trying hybrid GPU offload (${adaptiveLayers} layers):`,
                webGpuErr
              );
              await this.teardownWllama();
              await runLoadAttempt(true, adaptiveLayers, false);
              this.usingWebGpu = true;
              hybridSucceeded = true;
            } catch (hybridErr: any) {
              if (
                localLoadController.signal.aborted ||
                hybridErr?.name === 'AbortError' ||
                hybridErr?.message === 'Model loading aborted'
              ) {
                throw hybridErr;
              }
            }
          }
          if (!hybridSucceeded) {
            console.warn('[ModelRunner] WebGPU load failed. Falling back to CPU runtime:', webGpuErr);
            this.cpuFallbackModels.add(modelKey);
            await this.teardownWllama();
            this.emitLoadProgress({
              phase: 'loading',
              percent: 95,
              loadedBytes: 0,
              totalBytes: 0,
              message: 'WebGPU failed. Falling back to CPU runtime...',
            });
            await runLoadAttempt(false);
            this.usingWebGpu = false;
          }
        }
      } else {
        await runLoadAttempt(false);
        this.usingWebGpu = false;
      }

      this.currentModelKey = modelKey;
      this.isLoaded = true;
      this.cachedModelStatus[modelKey] = true;

      this.emitLoadProgress({
        phase: 'ready',
        percent: 100,
        loadedBytes: 0,
        totalBytes: 0,
        message: `${config.name} loaded and ready.`,
      });
    } catch (err) {
      delete this.cachedModelStatus[modelKey];
      await this.teardownWllama();
      throw err;
    } finally {
      callerSignal?.removeEventListener('abort', onCallerAbort);
      if (this.loadAbortController === localLoadController) {
        this.loadAbortController = null;
      }
      this.loadProgressListeners.clear();
    }
  }

  /**
   * Run streaming generation.
   */
  public async generate(
    prompt: string,
    onToken: TokenCallback,
    options: {
      maxTokens?: number;
      temperature?: number;
      userMessage?: string;
      systemMessage?: string;
      onMetrics?: (metrics: GenerationMetrics) => void;
    } = {}
  ): Promise<{ text: string; metrics: GenerationMetrics }> {
    if (!this.isLoaded || !this.wllama) {
      throw new Error('Model is not loaded. Please download or load the model first.');
    }

    const prevGenPromise = this.activeGenPromise;
    if (this.isGenerating) {
      this.stop();
    }

    const localController = new AbortController();
    this.isGenerating = true;
    this.abortController = localController;

    let resolveThisGen!: () => void;
    const thisGenPromise = new Promise<void>((resolve) => {
      resolveThisGen = resolve;
    });
    this.activeGenPromise = thisGenPromise;

    const maxTokens = options.maxTokens ?? 256;
    const temperature = options.temperature ?? 0.0;

    let fullText = '';
    let answerBuffer = '';
    let receivedAnyChunk = false;
    let emittedAnyToken = false;
    let genStartMs = nowHighResMs();
    let firstTokenAtMs: number | null = null;
    let tokenCount = 0;
    let lastMetricsEmitMs = 0;

    const buildMetrics = (nowMs: number): GenerationMetrics => {
      const totalMs = Math.max(0, Math.round(nowMs - genStartMs));
      const ttftMs =
        firstTokenAtMs !== null ? Math.max(0, Math.round(firstTokenAtMs - genStartMs)) : totalMs;
      const decodeSec = firstTokenAtMs !== null ? (nowMs - firstTokenAtMs) / 1000 : 0;
      const totalSec = (nowMs - genStartMs) / 1000;
      const denomSec = tokenCount > 1 && decodeSec > 0.01 ? decodeSec : Math.max(0.001, totalSec);
      const tokensPerSec = tokenCount > 0 ? Number((tokenCount / denomSec).toFixed(1)) : 0;
      return {
        tokens: tokenCount,
        tokensPerSec,
        ttftMs,
        totalMs,
        backend: this.usingWebGpu ? 'webgpu' : 'cpu',
      };
    };

    const activeConfig = this.currentModelKey ? MODEL_CONFIGS[this.currentModelKey] : undefined;
    const preferAutoChatTemplate = activeConfig?.chatFormat === 'auto';
    const resolvedStopTokens =
      activeConfig?.stopTokens ?? (preferAutoChatTemplate ? undefined : DEFAULT_STOP_TOKENS);
    const activeStopTokens = resolvedStopTokens?.filter(Boolean) ?? [];
    const stopTokenRe =
      activeStopTokens.length > 0
        ? new RegExp(activeStopTokens.map(escapeRegexChars).join('|'), 'g')
        : null;
    const stopFirstChars = Array.from(new Set(activeStopTokens.map((t) => t[0])));

    const emitToken = (token: string) => {
      const nowMs = nowHighResMs();
      if (firstTokenAtMs === null) {
        firstTokenAtMs = nowMs;
      }
      tokenCount++;
      emittedAnyToken = true;
      onToken(token);
      if (
        options.onMetrics &&
        (tokenCount === 1 || tokenCount % 4 === 0 || nowMs - lastMetricsEmitMs >= 150)
      ) {
        lastMetricsEmitMs = nowMs;
        try {
          options.onMetrics(buildMetrics(nowMs));
        } catch {
          // isolate metrics callback errors
        }
      }
    };

    const mightContainStop = (buf: string): boolean => {
      for (const ch of stopFirstChars) {
        if (buf.includes(ch)) return true;
      }
      return false;
    };

    const flushAnswerChunk = (raw: string, flushAll: boolean) => {
      if (!raw && !flushAll) return;
      answerBuffer += raw;
      const hasStopLead = stopTokenRe !== null && mightContainStop(answerBuffer);
      if (hasStopLead && stopTokenRe) {
        answerBuffer = answerBuffer.replace(stopTokenRe, '');
      }
      const holdBack =
        flushAll || !hasStopLead ? 0 : trailingStopPrefixLength(answerBuffer, activeStopTokens);
      const safeLen = answerBuffer.length - holdBack;
      if (safeLen > 0) {
        const emit = answerBuffer.slice(0, safeLen);
        answerBuffer = answerBuffer.slice(safeLen);
        fullText += emit;
        emitToken(emit);
      }
    };

    const processChunk = (chunk: any) => {
      if (localController.signal.aborted) {
        throw new Error('Generation aborted');
      }
      const piece: string =
        chunk?.choices?.[0]?.text ??
        chunk?.choices?.[0]?.delta?.content ??
        chunk?.token ??
        chunk?.piece ??
        '';
      if (!piece) return;
      receivedAnyChunk = true;
      flushAnswerChunk(piece, false);
    };

    const startStream = async () => {
      const hasFormattedPrefill =
        !preferAutoChatTemplate && prompt.includes('<|im_start|>assistant');
      const canChat = typeof this.wllama.createChatCompletion === 'function';
      const canComplete = typeof this.wllama.createCompletion === 'function';
      const onData = (chunk: any) => processChunk(chunk);

      const greedyParams = temperature === 0 ? { top_k: 1 } : {};
      const stopParam = resolvedStopTokens ? { stop: resolvedStopTokens } : {};

      if (hasFormattedPrefill && canComplete) {
        // wllama's createCompletion calls llama-server directly and reads n_predict and temp.
        return await this.wllama.createCompletion({
          prompt,
          temperature,
          temp: temperature,
          ...greedyParams,
          max_tokens: maxTokens,
          n_predict: maxTokens,
          ...stopParam,
          cache_prompt: true,
          stream: true,
          onData,
          abortSignal: localController.signal,
        } as any);
      } else if (canChat) {
        let userMsg = options.userMessage;
        let systemMsg = options.systemMessage;

        if (!userMsg) {
          const userMatch = prompt.match(/<\|im_start\|>user\n([\s\S]*?)<\|im_end\|>/);
          userMsg = userMatch ? userMatch[1].trim() : prompt;
        }

        if (!systemMsg && prompt.includes('<|im_start|>system')) {
          const sysMatch = prompt.match(/<\|im_start\|>system\n([\s\S]*?)<\|im_end\|>/);
          if (sysMatch) systemMsg = sysMatch[1].trim();
        }

        const messages: any[] = [];
        if (systemMsg) {
          messages.push({ role: 'system', content: systemMsg });
        }
        messages.push({ role: 'user', content: userMsg });

        return await this.wllama.createChatCompletion({
          messages,
          temperature,
          ...greedyParams,
          max_tokens: maxTokens,
          ...stopParam,
          chat_template_kwargs: { enable_thinking: false },
          cache_prompt: true,
          stream: true,
          onData,
          abortSignal: localController.signal,
        } as any);
      } else {
        return await this.wllama.createCompletion({
          prompt,
          temperature,
          temp: temperature,
          ...greedyParams,
          max_tokens: maxTokens,
          n_predict: maxTokens,
          ...stopParam,
          cache_prompt: true,
          stream: true,
          onData,
          abortSignal: localController.signal,
        } as any);
      }
    };

    const waitForPromiseOrAbort = async (
      targetPromise: Promise<void>,
      timeoutMs?: number
    ): Promise<void> => {
      if (localController.signal.aborted) {
        throw new Error('Generation aborted');
      }
      let timer: ReturnType<typeof setTimeout> | null = null;
      let onAbort: (() => void) | null = null;
      try {
        await new Promise<void>((resolve) => {
          const finish = () => resolve();
          onAbort = finish;
          localController.signal.addEventListener('abort', finish, { once: true });
          if (timeoutMs !== undefined) {
            timer = setTimeout(finish, timeoutMs);
          }
          targetPromise.then(finish, finish);
        });
      } finally {
        if (timer !== null) clearTimeout(timer);
        if (onAbort) localController.signal.removeEventListener('abort', onAbort);
      }
      if (localController.signal.aborted) {
        throw new Error('Generation aborted');
      }
    };

    const waitForSlotRelease = async (delayMs: number): Promise<void> => {
      await waitForPromiseOrAbort(new Promise<void>(() => {}), delayMs);
    };

    const runInferenceAttempt = async () => {
      let stream: any;
      const retryDelaysMs = [50, 150, 350, 700];
      let waitedPrev = false;

      // On the real Wllama runtime, ProxyToWorker uses a single FIFO taskQueue: awaiting
      // prevGenPromise BEFORE calling startStream guarantees the prior cancel IPC finishes
      // before the new completion IPC is queued (eliminating slot contention on slow prefills).
      if (!this.customWllamaInstance && prevGenPromise) {
        waitedPrev = true;
        await waitForPromiseOrAbort(prevGenPromise);
      }

      for (let attempt = 0; ; attempt++) {
        try {
          stream = await startStream();
          break;
        } catch (startErr: any) {
          const isSlotContention =
            !localController.signal.aborted &&
            startErr?.message?.includes('Model failed to start inference');
          if (!isSlotContention || attempt >= retryDelaysMs.length) {
            throw startErr;
          }
          if (!waitedPrev && prevGenPromise) {
            waitedPrev = true;
            await waitForPromiseOrAbort(prevGenPromise);
          } else {
            await waitForSlotRelease(retryDelaysMs[attempt]);
          }
        }
      }

      // Support AsyncIterable fallback for test mocks that return a stream instead of calling onData.
      if (stream && typeof (stream as any)[Symbol.asyncIterator] === 'function') {
        for await (const chunk of stream) {
          processChunk(chunk);
        }
      }

      if (localController.signal.aborted) {
        throw new Error('Generation aborted');
      }

      // Flush any trailing buffers at end of stream.
      if (answerBuffer.length > 0) {
        flushAnswerChunk('', true);
      }
    };

    try {
      await runInferenceAttempt();
    } catch (err: any) {
      let activeErr = err;
      const isUserAbort =
        localController.signal.aborted ||
        err?.name === 'AbortError' ||
        err?.message === 'Generation aborted' ||
        err?.message === 'Model loading aborted';

      if (
        this.usingWebGpu &&
        this.currentModelKey &&
        !this.cpuFallbackModels.has(this.currentModelKey) &&
        !receivedAnyChunk &&
        !emittedAnyToken &&
        !isUserAbort
      ) {
        const modelToReload = this.currentModelKey;
        console.warn('[ModelRunner] WebGPU inference failed. Falling back to CPU runtime:', err);
        this.cpuFallbackModels.add(modelToReload);
        try {
          await this.teardownWllama();
          // Route through loadModel() so loadPromise serialization protects against concurrent
          // loadModel() / deleteModelCache() calls during the ~1–3s CPU fallback reload.
          await this.loadModel(modelToReload, undefined, {
            forceReload: true,
            signal: localController.signal,
          });
          fullText = '';
          answerBuffer = '';
          receivedAnyChunk = false;
          emittedAnyToken = false;
          genStartMs = nowHighResMs();
          firstTokenAtMs = null;
          tokenCount = 0;
          lastMetricsEmitMs = 0;
          await runInferenceAttempt();
          activeErr = null;
        } catch (retryErr: any) {
          activeErr = retryErr;
        }
      }

      if (activeErr) {
        console.warn('[ModelRunner] Inference error:', activeErr);
        const isWasmCrash =
          activeErr instanceof RangeError ||
          activeErr?.name === 'RangeError' ||
          activeErr?.name === 'RuntimeError' ||
          activeErr?.name === 'WllamaRuntimeError' ||
          activeErr?.message?.includes('1163217991') ||
          activeErr?.message?.includes('(ABORT)') ||
          activeErr?.message?.includes('RuntimeError');

        if (isWasmCrash) {
          // Teardown poisoned runtime so subsequent requests can reinitialize cleanly.
          await this.teardownWllama();
          throw new Error(
            `WebAssembly runtime encountered an abort or memory limit (${activeErr?.message || activeErr}). The runtime has been reset. Please click "Explain Move" again to reload.`
          );
        }
        throw activeErr;
      }
    } finally {
      if (this.abortController === localController) {
        this.isGenerating = false;
        this.abortController = null;
      }
      if (this.activeGenPromise === thisGenPromise) {
        this.activeGenPromise = null;
      }
      resolveThisGen();
    }

    const finalMetrics = buildMetrics(nowHighResMs());
    if (options.onMetrics) {
      try {
        options.onMetrics(finalMetrics);
      } catch {
        // isolate metrics callback errors
      }
    }

    return {
      text: fullText.trim(),
      metrics: finalMetrics,
    };
  }

  /**
   * Stop any in-flight inference.
   */
  public stop(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.isGenerating = false;
  }

  /**
   * Unload model and clear browser cache (OPFS + CacheStorage).
   */
  public async deleteModelCache(): Promise<void> {
    this.stop();
    this.abortLoad();
    this.cachedModelStatus = {};
    if (this.activeGenPromise) {
      try {
        await this.activeGenPromise;
      } catch {
        // ignore aborted generation errors
      }
    }
    if (this.loadPromise) {
      try {
        await this.loadPromise;
      } catch {
        // ignore aborted load errors
      }
    }

    const activeWllama = this.wllama;
    await this.teardownWllama();

    if (activeWllama) {
      try {
        if (activeWllama.modelManager?.clear) {
          await activeWllama.modelManager.clear();
        } else if (activeWllama.cacheManager?.clear) {
          await activeWllama.cacheManager.clear();
        }
      } catch {
        // ignore
      }
    } else {
      try {
        const tempWllama: any = this.createWllamaInstance(true);
        if (tempWllama?.modelManager?.clear) {
          await tempWllama.modelManager.clear();
        } else if (tempWllama?.cacheManager?.clear) {
          await tempWllama.cacheManager.clear();
        }
      } catch {
        // ignore
      }
    }

    // Clear CacheStorage if available
    if (typeof caches !== 'undefined') {
      try {
        const keys = await caches.keys();
        for (const k of keys) {
          if (k.includes('wllama') || k.includes('second')) {
            await caches.delete(k);
          }
        }
      } catch (err) {
        console.warn('Failed to delete cache storage:', err);
      }
    }
  }
}
