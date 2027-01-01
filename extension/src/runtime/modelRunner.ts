/**
 * Model Runtime Controller using wllama for Second Chrome Extension.
 *
 * Implements in-browser local inference:
 * - Checks WebGPU / WebAssembly support.
 * - Handles first-time user consent to download weights.
 * - Streams tokens word-by-word for move explanations.
 * - Caches weights and allows deleting model files.
 */

import { DOWNLOAD_CONFIG, Wllama } from '@wllama/wllama';
import {
  HardwareSupport,
  MODEL,
  checkHardwareCapabilities,
  probeModelCachedInOpfs,
  removeObsoleteModelFiles,
} from './modelMetadata.js';
import { guardModelDownload } from './modelFetch.js';
import { isWindowsPlatform, withModelFileLock } from './platform.js';
import { startCompletion } from './completion.js';
import {
  type ModelDownloadProgress,
  type ProgressCallback,
  createDownloadProgress,
} from './downloadProgress.js';
import { runWithGpuWatchdog } from './gpuWatchdog.js';
import { chooseLoadSettings, computeOptimalThreads } from './loadSettings.js';
import {
  DEFAULT_WIN_OPFS_RETRY_DELAYS_MS,
  isDownloadOrStorageError,
  isWasmCrash,
  isGpuFailureError,
  isWindowsOpfsLockError,
  rejectAfterAbort,
  sleepMs,
} from './runtimeErrors.js';
import { DEFAULT_STOP_TOKENS, type GenerationMetrics, type TokenCallback, TokenStream } from './tokenStream.js';

export interface ModelRunnerOptions {
  /** The start that all prompts share. */
  promptStart?: string;
  gpuLoadTimeoutMs?: number;
  gpuFirstTokenTimeoutMs?: number;
  gpuStallTimeoutMs?: number;
  wedgedWaitTimeoutMs?: number;
  windowsTeardownSettleMs?: number;
  windowsOpfsRetryDelaysMs?: number[];
}

export interface WebGpuFallbackEvent {
  reason: string;
  adapterInfo?: string;
}

// Load budget = fixed part (driver start, shaders) + time to read the file from a slow disk (20 MB/s).
const DEFAULT_GPU_LOAD_TIMEOUT_MS = 25_000;
const GPU_LOAD_TIMEOUT_MS_PER_MB = 50;
const DEFAULT_GPU_FIRST_TOKEN_TIMEOUT_MS = 30_000;
// The first prompt after a load also compiles the WebGPU shaders (the model loads with warmup: false).
const DEFAULT_GPU_COLD_FIRST_TOKEN_TIMEOUT_MS = 60_000;
const DEFAULT_GPU_STALL_TIMEOUT_MS = 25_000;
const DEFAULT_WEDGED_WAIT_TIMEOUT_MS = 2_500;
const DEFAULT_CANCELLED_IO_TIMEOUT_MS = 10_000;
const DEFAULT_WIN_TEARDOWN_SETTLE_MS = 120;

export interface RuntimeInfo {
  backend: 'webgpu' | 'cpu';
  threads: number;
  loaded: boolean;
}

// wllama saves the resume position every 256 MB, so closing the panel or cancelling at 250 MB of
// 510 MB lost everything. Save it after each 32 MB part instead (one tiny metadata file).
DOWNLOAD_CONFIG.savePrefixEvery = DOWNLOAD_CONFIG.partSize;

export class ModelRunner {
  private wllama: any = null;
  private isLoaded: boolean = false;
  /** Stays false for a ready runtime that was passed to the constructor. */
  private loadedByRunner: boolean = false;
  private isGenerating: boolean = false;
  private abortController: AbortController | null = null;

  private customWllamaInstance: any = null;
  private loadPromise: Promise<void> | null = null;
  private loadAbortController: AbortController | null = null;
  private loadProgressListeners: Set<ProgressCallback> = new Set();
  private activeGenPromise: Promise<void> | null = null;
  private hasGpuFailed: boolean = false;
  private usingWebGpu: boolean = false;
  private activeThreads: number = 0;
  private isKnownCached: boolean = false;
  private webGpuUserEnabled: boolean = true;
  private onWebGpuFallback: ((event: WebGpuFallbackEvent) => void) | null = null;
  private lastAdapterInfo: string | undefined = undefined;
  private reachedModelInit: boolean = false;
  /** False until the loaded model has produced a token: its first prompt compiles shaders. */
  private hasProducedToken: boolean = false;
  /** Settles when every Windows model download/load so far has let go of its files and lock. */
  private modelIoTask: Promise<unknown> | null = null;
  private readonly promptStart: string | undefined;
  private isReadingStart: boolean = false;
  private readonly gpuLoadTimeoutMs: number | undefined;
  private readonly gpuFirstTokenTimeoutMs: number | undefined;
  private readonly gpuStallTimeoutMs: number;
  private readonly wedgedWaitTimeoutMs: number;
  private readonly prefillStopGraceMs: number | undefined;
  private readonly cancelledIoTimeoutMs: number;
  private readonly windowsTeardownSettleMs: number;
  private readonly windowsOpfsRetryDelaysMs: number[];

  constructor(wllamaInstance?: any, options: ModelRunnerOptions = {}) {
    this.promptStart = options.promptStart;
    this.gpuLoadTimeoutMs = options.gpuLoadTimeoutMs;
    this.gpuFirstTokenTimeoutMs = options.gpuFirstTokenTimeoutMs;
    this.gpuStallTimeoutMs =
      options.gpuStallTimeoutMs ?? DEFAULT_GPU_STALL_TIMEOUT_MS;
    this.wedgedWaitTimeoutMs =
      options.wedgedWaitTimeoutMs ?? DEFAULT_WEDGED_WAIT_TIMEOUT_MS;
    this.prefillStopGraceMs = options.wedgedWaitTimeoutMs;
    this.cancelledIoTimeoutMs =
      options.wedgedWaitTimeoutMs ?? DEFAULT_CANCELLED_IO_TIMEOUT_MS;
    this.windowsTeardownSettleMs =
      options.windowsTeardownSettleMs ?? DEFAULT_WIN_TEARDOWN_SETTLE_MS;
    this.windowsOpfsRetryDelaysMs =
      options.windowsOpfsRetryDelaysMs ?? DEFAULT_WIN_OPFS_RETRY_DELAYS_MS;
    if (wllamaInstance) {
      this.customWllamaInstance = wllamaInstance;
      this.wllama = wllamaInstance;
      this.isLoaded = true;
    }
  }

  public setWebGpuEnabled(enabled: boolean): void {
    this.webGpuUserEnabled = enabled;
    if (enabled) {
      this.hasGpuFailed = false;
    }
  }

  public isWebGpuEnabled(): boolean {
    return this.webGpuUserEnabled;
  }

  public setWebGpuFallbackCallback(cb: ((event: WebGpuFallbackEvent) => void) | null): void {
    this.onWebGpuFallback = cb;
  }

  private createWllamaInstance(suppressNativeLog: boolean): Wllama {
    guardModelDownload();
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
    const parallelDownloads = isWindowsPlatform() ? 2 : 3;
    const instance = new Wllama(
      wllamaConfig,
      suppressNativeLog
        ? { suppressNativeLog: true, allowOffline: true, parallelDownloads }
        : {
            suppressNativeLog: false,
            allowOffline: true,
            parallelDownloads,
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
    this.loadedByRunner = false;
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
      // On Windows NTFS, worker.terminate() closes FileSystemSyncAccessHandle asynchronously;
      // a short settle prevents NoModificationAllowedError on immediate OPFS reopen or delete.
      if (isWindowsPlatform() && this.windowsTeardownSettleMs > 0) {
        await sleepMs(this.windowsTeardownSettleMs);
      }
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

  public getRuntimeInfo(): RuntimeInfo {
    const rawCores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
    const fallbackThreads = computeOptimalThreads(rawCores, { useWebGpu: this.usingWebGpu });
    return {
      backend: this.usingWebGpu ? 'webgpu' : 'cpu',
      threads: this.activeThreads > 0 ? this.activeThreads : fallbackThreads,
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
   * Checks whether the model is already downloaded in OPFS cache.
   * Prefers a targeted lookup over full directory scans when available.
   */
  public async isModelCached(): Promise<boolean> {
    if (this.isLoaded && this.loadedByRunner) return true;
    // Only memoize positive cache hits; never permanently cache `false` so weights
    // downloaded in another browser window/panel are discovered immediately.
    if (this.isKnownCached) return true;
    const isCached = await this.findModelInCache();
    if (isCached) this.isKnownCached = true;
    return isCached;
  }

  private async findModelInCache(): Promise<boolean> {
    const isComplete = (metadata: any, size: unknown): boolean =>
      metadata?.originalURL === MODEL.url &&
      typeof metadata.originalSize === 'number' &&
      metadata.originalSize > 0 &&
      size === metadata.originalSize;
    try {
      const tempWllama: any = this.wllama || this.createWllamaInstance(true);
      const cm = tempWllama?.cacheManager;

      // Fast targeted check: avoids reading & JSON-parsing unrelated OPFS metadata entries
      if (
        typeof cm?.getNameFromURL === 'function' &&
        typeof cm?.getMetadata === 'function' &&
        typeof cm?.getSize === 'function'
      ) {
        const key = await cm.getNameFromURL(MODEL.url);
        const [meta, size] = await Promise.all([cm.getMetadata(key), cm.getSize(key)]);
        return isComplete(meta, size);
      }

      if (typeof cm?.list === 'function') {
        const entries = await cm.list();
        if (Array.isArray(entries)) {
          return entries.some((entry: any) => isComplete(entry?.metadata, entry?.size));
        }
      }
      if (tempWllama?.modelManager?.getModels) {
        const models = await tempWllama.modelManager.getModels();
        return models.some((m: any) => m.url === MODEL.url);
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
    this.loadCancelCount++;
    this.abortActiveLoad();
  }

  /** Lets a load that waits for another one see that it was cancelled meanwhile. */
  private loadCancelCount = 0;

  private abortActiveLoad(): void {
    if (this.loadAbortController) {
      this.isKnownCached = false;
      this.loadAbortController.abort();
    }
  }

  /**
   * Loads the model weights into wllama.
   *
   * Concurrent calls share a single load. This lets the
   * side panel warm the model in the background while still making
   * "Explain Move" wait for (rather than duplicate) that work.
   */
  public async loadModel(
    onProgress?: ProgressCallback,
    forceReload:
      | boolean
      | { forceReload?: boolean; signal?: AbortSignal; knownCached?: boolean; savedBytes?: number } = false
  ): Promise<void> {
    const isForce = typeof forceReload === 'boolean' ? forceReload : Boolean(forceReload?.forceReload);
    const callerSignal = typeof forceReload === 'object' ? forceReload?.signal : undefined;
    const callerKnownCached = typeof forceReload === 'object' ? forceReload?.knownCached : undefined;
    const savedBytes = typeof forceReload === 'object' ? forceReload?.savedBytes : undefined;

    if (callerSignal?.aborted) {
      throw new Error('Model loading aborted');
    }

    if (isForce) {
      this.isKnownCached = false;
    }

    const cancelCount = this.loadCancelCount;
    // Serialize all concurrent callers cleanly via a loop so that forced reloads never race
    while (this.loadPromise) {
      if (callerSignal?.aborted) {
        throw new Error('Model loading aborted');
      }
      // A cancelled load can take seconds to end. Joining it would only pass on its error.
      if (!isForce && this.loadAbortController && !this.loadAbortController.signal.aborted) {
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
      // A forced reload, an unload, or a cancelled load is in the way. Abort & wait for it
      // to settle, then re-check the loop condition before starting our own load.
      const prevLoad = this.loadPromise;
      this.abortActiveLoad();
      try {
        await prevLoad;
      } catch {
        // Ignore the previous load's error; the caller asked for a new load.
      }
      if (cancelCount !== this.loadCancelCount) throw new Error('Model loading aborted');
    }

    if (callerSignal?.aborted) {
      throw new Error('Model loading aborted');
    }

    if (!isForce && this.isLoaded && this.loadedByRunner && this.wllama) {
      onProgress?.({
        phase: 'ready',
        percent: 100,
        loadedBytes: 0,
        totalBytes: 0,
        message: 'Model is already loaded.',
      });
      return;
    }

    const promise = this.loadModelInternal(onProgress, callerSignal, callerKnownCached, savedBytes);
    this.loadPromise = promise;
    try {
      await promise;
    } finally {
      if (this.loadPromise === promise) {
        this.loadPromise = null;
      }
    }
    void this.readPromptStart();
  }

  /**
   * Reads the start of every prompt once. This model can only go back to a place where llama.cpp kept its state, and it
   * keeps one near the end of each prompt. So without this, every explanation reads the start again.
   */
  private async readPromptStart(): Promise<void> {
    if (!this.promptStart || !this.isModelLoaded() || this.isGenerating) return;
    const reading = this.generate(this.promptStart, () => {}, { maxTokens: 1 });
    this.isReadingStart = true;
    await reading.catch((err) => console.debug('The start of the prompt was not read:', err));
    this.isReadingStart = false;
  }

  /** Uses the CPU from now on, and tells the panel why. */
  private markGpuFailed(reason: string): void {
    this.hasGpuFailed = true;
    try {
      this.onWebGpuFallback?.({ reason, adapterInfo: this.lastAdapterInfo });
    } catch {
      // isolate callback errors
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

  /**
   * Intercepts loadModel to report buffer init progress and to guard WebGPU init against
   * D3D12 shader-compile hangs.
   */
  private hookLoadModel(): void {
    if (!this.wllama || typeof this.wllama.loadModel !== 'function' || this.wllama.__loadHooked) return;
    const origLoadModel = this.wllama.loadModel.bind(this.wllama);
    this.wllama.loadModel = async (blobsOrModel: Blob[] | any, loadParams?: any) => {
      this.emitLoadProgress({
        phase: 'loading',
        percent: 95,
        loadedBytes: 0,
        totalBytes: 0,
        message: 'Initializing WebAssembly runtime buffers...',
      });
      // Use the signal of this very load: a cancelled load can get here after a newer one started.
      const activeSignal: AbortSignal | undefined =
        loadParams?.signal ?? this.loadAbortController?.signal;
      // wllama opens the files inside its own load. Open them here first, so that a download error or
      // a file that cannot be read never counts as a GPU failure.
      if (typeof blobsOrModel?.open === 'function') await blobsOrModel.open();
      if (activeSignal?.aborted) {
        throw new Error('Model loading aborted');
      }
      this.reachedModelInit = true;
      const loadTimeoutMs =
        this.gpuLoadTimeoutMs ??
        DEFAULT_GPU_LOAD_TIMEOUT_MS +
          MODEL.approxSizeMB * GPU_LOAD_TIMEOUT_MS_PER_MB;
      const shouldGuardGpuLoad = Boolean(
        loadParams?.n_gpu_layers > 0 && loadTimeoutMs > 0
      );
      if (!shouldGuardGpuLoad && !activeSignal) {
        return origLoadModel(blobsOrModel, loadParams);
      }
      let timer: ReturnType<typeof setTimeout> | null = null;
      let onAbort: (() => void) | null = null;
      const currentInstance = this.wllama;
      const loadTask = Promise.resolve().then(() => origLoadModel(blobsOrModel, loadParams));
      // If abort/timeout fired while prepareBlobs() was still running before wllama created
      // its worker, immediately terminate any late-spawned worker to avoid leaking ~1 GB+.
      void loadTask.then(
        () => {
          if (
            !this.customWllamaInstance &&
            currentInstance &&
            this.wllama !== currentInstance
          ) {
            void currentInstance.exit?.().catch?.(() => {});
          }
        },
        () => {}
      );
      try {
        return await Promise.race([
          loadTask,
          new Promise<never>((_resolve, reject) => {
            if (activeSignal) {
              onAbort = () => reject(new Error('Model loading aborted'));
              if (activeSignal.aborted) {
                onAbort();
                return;
              }
              activeSignal.addEventListener('abort', onAbort, { once: true });
            }
            if (shouldGuardGpuLoad) {
              timer = setTimeout(() => {
                timer = null;
                const secs = Math.max(1, Math.round(loadTimeoutMs / 1000));
                reject(
                  new Error(
                    `WebGPU initialization timed out after ${secs}s (the GPU driver may have stalled).`
                  )
                );
              }, loadTimeoutMs);
            }
          }),
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
        if (onAbort && activeSignal) {
          activeSignal.removeEventListener('abort', onAbort);
        }
      }
    };
    this.wllama.__loadHooked = true;
  }

  private async loadModelInternal(
    onProgress?: ProgressCallback,
    callerSignal?: AbortSignal,
    callerKnownCached?: boolean,
    savedBytes?: number
  ): Promise<void> {
    const localLoadController = new AbortController();
    this.loadAbortController = localLoadController;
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

      const isWindows = isWindowsPlatform();
      let knownCached =
        callerKnownCached !== undefined
          ? callerKnownCached
          : this.isKnownCached;
      if (isWindows && !knownCached) {
        const opfsCached = await probeModelCachedInOpfs().catch(() => null);
        if (opfsCached === true) {
          knownCached = true;
          this.isKnownCached = true;
        }
      }
      if (localLoadController.signal.aborted) {
        throw new Error('Model loading aborted');
      }

      this.emitLoadProgress({
        phase: knownCached ? 'loading' : 'downloading',
        percent: 0,
        loadedBytes: 0,
        totalBytes: MODEL.approxSizeMB * 1024 * 1024,
        message: knownCached
          ? `Loading local ${MODEL.name} weights...`
          : `Connecting to Hugging Face for ${MODEL.name}...`,
      });

      // Unload the model that is still there (on Windows, full worker teardown + NTFS settle;
      // on Linux/Ubuntu, preserve exact unloadModel/exit cleanup semantics and single-microtask hop).
      if (this.wllama) {
        if (isWindows) {
          await this.teardownWllama();
        } else {
          const prevWllama = this.wllama;
          this.isLoaded = false;
          this.usingWebGpu = false;
          this.loadedByRunner = false;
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
      }

      if (!this.customWllamaInstance) {
        await removeObsoleteModelFiles();
        if (localLoadController.signal.aborted) {
          throw new Error('Model loading aborted');
        }
      }

      const progressCallback = createDownloadProgress(MODEL.approxSizeMB, savedBytes ?? 0, (p) => this.emitLoadProgress(p));
      const isModelForcedCpu = !this.webGpuUserEnabled || this.hasGpuFailed;
      const hasGpuApi =
        !isModelForcedCpu &&
        typeof navigator !== 'undefined' &&
        'gpu' in navigator &&
        Boolean((navigator as any).gpu);
      const hw = hasGpuApi || isWindows ? await ModelRunner.checkHardware() : null;
      this.lastAdapterInfo = hw?.adapterInfo;
      if (localLoadController.signal.aborted) {
        throw new Error('Model loading aborted');
      }

      const canUseWebGpu = Boolean(
        this.webGpuUserEnabled &&
          hw &&
          hw.webGpuSupported &&
          (hw.maxBufferSize === undefined || hw.maxBufferSize >= 256 * 1024 * 1024) &&
          !isModelForcedCpu
      );

      const runLoadAttempt = async (useWebGpu: boolean): Promise<void> => {
        this.reachedModelInit = false;
        if (!this.customWllamaInstance) {
          this.wllama = this.createWllamaInstance(true);
        }

        const settings = chooseLoadSettings(hw, useWebGpu, isWindows);
        this.activeThreads = settings.n_threads;

        this.hookLoadModel();

        if (typeof this.wllama?.loadModel !== 'function') {
          // Test mocks without a separate loadModel hook invoke loadModelFromUrl directly
          this.reachedModelInit = true;
        }

        const runUrlLoad = () =>
          this.wllama.loadModelFromUrl(MODEL.url, {
            progressCallback,
            signal: localLoadController.signal,
            ...settings,
            retries: 5,
            n_ctx: MODEL.nCtx ?? 1536,
            n_parallel: 1,
            cache_idle_slots: true,
            reasoning: false,
            reasoning_budget_tokens: 0,
            warmup: false,
          });

        // Cancel answers at once, but the next load waits until wllama has really stopped (bounded,
        // because its HEAD requests ignore the signal). Otherwise an immediate retry opens a file
        // that the old download is still flushing.
        const { signal } = localLoadController;
        const runUntilStopped = async () => {
          const giveUp = rejectAfterAbort(signal, this.cancelledIoTimeoutMs);
          try {
            await Promise.race([runUrlLoad(), giveUp.promise]);
          } finally {
            giveUp.dispose();
          }
        };
        // Read now: inside the lock it would already be the task that this load is part of
        const lastLoad = this.modelIoTask;
        const runAfterLastLoad = async () => {
          await lastLoad;
          if (signal.aborted) throw new Error('Model loading aborted');
          await runUntilStopped();
        };
        const ioTask = withModelFileLock('second-opfs-model-io', knownCached ? runUntilStopped : runAfterLastLoad, {
          mode: knownCached ? 'shared' : 'exclusive',
          signal,
          onWaitingForLock: () => {
            this.emitLoadProgress({
              phase: knownCached ? 'loading' : 'downloading',
              percent: 0,
              loadedBytes: 0,
              totalBytes: MODEL.approxSizeMB * 1024 * 1024,
              message: 'Waiting for another Second window to finish with the model files...',
            });
          },
        });
        // Chained: a retry that is cancelled while it still waits settles at once, but the cancelled
        // load before it may need longer.
        this.modelIoTask = Promise.allSettled([this.modelIoTask, ioTask]);
        const cancelled = rejectAfterAbort(signal);
        try {
          await Promise.race([ioTask, cancelled.promise]);
        } finally {
          cancelled.dispose();
        }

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
              `Failed to initialize ${MODEL.name} in runtime (nLayer=${nLayer}, nVocab=${nVocab}).`
            );
          }
        }
      };

      if (canUseWebGpu) {
        try {
          await runLoadAttempt(true);
          this.usingWebGpu = true;
        } catch (webGpuErr: any) {
          const errName = String(webGpuErr?.name || '');
          const errMsg = String(webGpuErr?.message || '');
          const isAbort =
            localLoadController.signal.aborted ||
            errName === 'AbortError' ||
            errMsg === 'Model loading aborted';
          // Never blame/disable WebGPU or retry downloads when the failure happened before model init
          // or was a network/disk-quota/OPFS-lock error.
          if (isAbort || isDownloadOrStorageError(webGpuErr) || !this.reachedModelInit) {
            throw webGpuErr;
          }
          console.warn('[ModelRunner] WebGPU load failed. Falling back to CPU runtime:', webGpuErr);
          this.markGpuFailed(String(webGpuErr?.message || webGpuErr || 'WebGPU load failed'));
          await this.teardownWllama();
          if (localLoadController.signal.aborted) {
            throw new Error('Model loading aborted');
          }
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
      } else {
        await runLoadAttempt(false);
        this.usingWebGpu = false;
      }

      this.loadedByRunner = true;
      this.isLoaded = true;
      this.hasProducedToken = false;
      this.isKnownCached = true;

      this.emitLoadProgress({
        phase: 'ready',
        percent: 100,
        loadedBytes: 0,
        totalBytes: 0,
        message: `${MODEL.name} loaded and ready.`,
      });
    } catch (err) {
      this.isKnownCached = false;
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

    let prevGenPromise = this.activeGenPromise;
    // The start of the prompt is a part of this work too, so that one may finish
    if (this.isGenerating && !this.isReadingStart) {
      this.stop();
    }
    this.isReadingStart = false;

    const localController = new AbortController();
    this.isGenerating = true;
    this.abortController = localController;

    let resolveThisGen!: () => void;
    const thisGenPromise = new Promise<void>((resolve) => {
      resolveThisGen = resolve;
    });
    // Includes earlier generations: one that is stopped while it still waits for its predecessor
    // settles at once, but the predecessor may keep the only slot busy for seconds.
    const allGensSettled = Promise.all([prevGenPromise, thisGenPromise]).then(() => {});
    this.activeGenPromise = allGensSettled;

    const preferAutoChatTemplate = MODEL.chatFormat === 'auto';
    const resolvedStopTokens =
      MODEL.stopTokens ?? (preferAutoChatTemplate ? undefined : DEFAULT_STOP_TOKENS);
    const output = new TokenStream({
      stopTokens: resolvedStopTokens?.filter(Boolean) ?? [],
      backend: () => (this.usingWebGpu ? 'webgpu' : 'cpu'),
      onToken,
      onMetrics: options.onMetrics,
    });
    let onChunkActivity: (() => void) | null = null;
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
      this.hasProducedToken = true;
      onChunkActivity?.();
      output.push(piece);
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
      // This wait needs no timeout: on CPU the old prompt always ends, and on WebGPU the previous
      // generation has its own watchdog, which tears the worker down and settles it.
      if (prevGenPromise && (!this.customWllamaInstance || isWindowsPlatform())) {
        const prevToWait = prevGenPromise;
        prevGenPromise = null;
        waitedPrev = true;
        await waitForPromiseOrAbort(prevToWait);
        if (!this.isLoaded || !this.wllama) {
          await this.loadModel(undefined, {
            knownCached: true,
            signal: localController.signal,
          });
        }
      }

      const firstTokenTimeoutMs =
        this.gpuFirstTokenTimeoutMs ??
        (this.hasProducedToken
          ? DEFAULT_GPU_FIRST_TOKEN_TIMEOUT_MS
          : DEFAULT_GPU_COLD_FIRST_TOKEN_TIMEOUT_MS);
      const guardGpuStream = Boolean(
        this.usingWebGpu &&
          (firstTokenTimeoutMs > 0 || this.gpuStallTimeoutMs > 0)
      );
      const executeStream = async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            stream = await startCompletion(this.wllama, {
              prompt,
              userMessage: options.userMessage,
              systemMessage: options.systemMessage,
              maxTokens: options.maxTokens ?? 256,
              temperature: options.temperature ?? 0,
              stopTokens: resolvedStopTokens,
              usesChatTemplate: preferAutoChatTemplate,
              onData: processChunk,
              signal: localController.signal,
            });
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
      };

      if (guardGpuStream) {
        await runWithGpuWatchdog({
          signal: localController.signal,
          firstTokenTimeoutMs,
          stallTimeoutMs: this.gpuStallTimeoutMs,
          // wllama only notices the abort between batches. Before the first token that can take as
          // long as the prompt itself, so do not call a healthy GPU wedged any sooner than that.
          stopGraceMs: () =>
            output.hasReceived
              ? this.wedgedWaitTimeoutMs
              : (this.prefillStopGraceMs ?? firstTokenTimeoutMs),
          hasStarted: () => output.hasReceived,
          setOnActivity: (listener) => {
            onChunkActivity = listener;
          },
          onWedged: async () => {
            if (this.usingWebGpu) {
              this.markGpuFailed('The WebGPU worker stopped responding after cancel.');
            }
            await this.teardownWllama();
          },
          run: executeStream,
        });
      } else {
        await executeStream();
      }

      if (localController.signal.aborted) {
        throw new Error('Generation aborted');
      }

      output.end();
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

      let handledMidStreamGpu = false;
      if (
        this.usingWebGpu &&
        !this.hasGpuFailed &&
        !output.hasReceived &&
        !isUserAbort
      ) {
        console.warn('[ModelRunner] WebGPU inference failed. Falling back to CPU runtime:', err);
        this.markGpuFailed(String(err?.message || err || 'WebGPU inference failed'));
        try {
          await this.teardownWllama();
          // Route through loadModel() so loadPromise serialization protects against concurrent
          // loadModel() / deleteModelCache() calls during the ~1–3s CPU fallback reload.
          await this.loadModel(undefined, {
            forceReload: true,
            signal: localController.signal,
          });
          output.restart();
          await runInferenceAttempt();
          activeErr = null;
        } catch (retryErr: any) {
          activeErr = retryErr;
        }
      } else if (
        this.usingWebGpu &&
        !isUserAbort &&
        isGpuFailureError(err)
      ) {
        // GPU device loss, driver reset or stall in the middle of a text: persist fallback AND teardown the poisoned
        // WebGPU worker immediately so the next click reloads cleanly on CPU WASM.
        handledMidStreamGpu = true;
        const rawReason = String(err?.message || err || 'WebGPU failed during generation');
        this.markGpuFailed(rawReason);
        await this.teardownWllama();
        activeErr = new Error(
          `WebGPU error during generation (${rawReason}). Switched to CPU mode; click Explain move to retry.`
        );
      }

      if (activeErr) {
        // Stopping a text is normal. Chrome lists every warning as an error of the extension
        if (!isUserAbort) console.warn('[ModelRunner] Inference error:', activeErr);
        if (!handledMidStreamGpu && isWasmCrash(activeErr)) {
          // Teardown poisoned runtime so subsequent requests can reinitialize cleanly.
          await this.teardownWllama();
          throw new Error(
            `WebAssembly runtime hit an abort or memory limit (${activeErr?.message || activeErr}). The runtime has been reset. Click "Explain move" again to reload.`
          );
        }
        throw activeErr;
      }
    } finally {
      if (this.abortController === localController) {
        this.isGenerating = false;
        this.abortController = null;
      }
      resolveThisGen();
      void allGensSettled.then(() => {
        if (this.activeGenPromise === allGensSettled) this.activeGenPromise = null;
      });
    }

    return output.finish();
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

  /** Frees the memory of the model. Its files stay, so the next load needs no download. */
  public async unloadModel(): Promise<void> {
    if (!this.loadedByRunner || this.loadPromise || this.activeGenPromise) return;
    const unloading = this.teardownWllama();
    // A load that starts now waits until the old one is gone
    this.loadPromise = unloading;
    await unloading;
    if (this.loadPromise === unloading) this.loadPromise = null;
  }

  /**
   * Unload model and clear browser cache (OPFS + CacheStorage).
   */
  public async deleteModelCache(): Promise<void> {
    this.stop();
    this.abortLoad();
    this.isKnownCached = false;
    if (this.activeGenPromise) {
      try {
        if (this.wedgedWaitTimeoutMs > 0) {
          let genWaitTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              this.activeGenPromise,
              new Promise<void>((resolve) => {
                genWaitTimer = setTimeout(resolve, this.wedgedWaitTimeoutMs);
              }),
            ]);
          } finally {
            if (genWaitTimer !== null) clearTimeout(genWaitTimer);
          }
        } else {
          await this.activeGenPromise;
        }
      } catch {
        // ignore aborted generation errors
      }
    }
    const pendingLoad = this.loadPromise;
    if (pendingLoad) {
      const loadSettled = pendingLoad.catch(() => {});
      if (this.wedgedWaitTimeoutMs > 0) {
        await Promise.race([loadSettled, sleepMs(this.wedgedWaitTimeoutMs)]);
      } else {
        await loadSettled;
      }
    }

    const activeWllama = this.wllama;
    await this.teardownWllama();

    // Our own cancelled download may still hold 'second-opfs-model-io' (see runUntilStopped).
    await this.modelIoTask;

    const clearWithRetry = async (target: any) => {
      const clearFn = target?.modelManager?.clear
        ? () => target.modelManager.clear()
        : target?.cacheManager?.clear
          ? () => target.cacheManager.clear()
          : null;
      if (!clearFn) return;
      const delays = this.windowsOpfsRetryDelaysMs;
      let lastErr: unknown = null;
      for (let attempt = 0; attempt <= delays.length; attempt++) {
        try {
          await clearFn();
          return;
        } catch (err) {
          lastErr = err;
          if (isWindowsOpfsLockError(err) && attempt < delays.length) {
            await sleepMs(delays[attempt]);
            continue;
          }
          break;
        }
      }
      if (lastErr) {
        throw lastErr;
      }
    };

    let opfsClearErr: unknown = null;
    const performOpfsClear = async () => {
      if (activeWllama) {
        await clearWithRetry(activeWllama);
      } else {
        try {
          const tempWllama: any = this.createWllamaInstance(true);
          await clearWithRetry(tempWllama);
        } catch (err) {
          // Nothing was saved, so there is nothing to delete
          if ((err as any)?.name !== 'NotFoundError') throw err;
        }
      }
    };

    try {
      await withModelFileLock('second-opfs-model-io', performOpfsClear, { ifAvailable: true });
    } catch (err) {
      opfsClearErr = err;
    }

    // Clear CacheStorage even if OPFS had a partial lock error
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

    if (opfsClearErr) {
      throw opfsClearErr;
    }
  }
}
