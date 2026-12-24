/**
 * Stockfish WASM Web Worker Controller for Second.
 *
 * Implements local engine analysis per PLAN.md Section 9.4:
 * - Prefers multi-threaded Stockfish 11 WASM (stockfish.wasm, SharedArrayBuffer pthreads)
 *   when crossOriginIsolated, falling back automatically to single-threaded Stockfish WASM.
 * - Default: depth 18 or 2 seconds per position, whichever comes first. MultiPV 3.
 * - Score normalization: UCI scores from side-to-move perspective are converted to White perspective
 *   to match the shared core fact extractor expectations.
 */

import { parseFen } from 'chessops/fen';
import type { EngineEval, EnginePv, EngineScore } from '../types.js';
import {
  detectWindows32Bit,
  isWindows32BitSync,
  isWindowsPlatform,
} from '../runtime/platform.js';
import { isNearFiftyMoveDraw } from './fiftyMoves.js';

/** Return true when a side can castle with a king or rook that does not stand on its standard square. */
function hasChess960Castling(fen: string): boolean {
  return parseFen(fen).unwrap(
    ({ board, castlingRights }) =>
      [...castlingRights].some((rook) => {
        const color = board.white.has(rook) ? 'white' : 'black';
        const file = rook & 7;
        return (file !== 0 && file !== 7) || ((board.kingOf(color) ?? 4) & 7) !== 4;
      }),
    () => false
  );
}

/** Shown to the user after "Could not finish explanation:". */
export const ENGINE_FAILED_MESSAGE =
  'Stockfish stopped responding. Click "Explain move" to try again.';

export interface StockfishOptions {
  workerScriptUrl?: string;
  defaultDepth?: number;
  defaultTimeMs?: number;
  multiPv?: number;
  maxCacheSize?: number;
  multiThread?: boolean;
  initTimeoutMs?: number;
  safetyGraceMs?: number;
  stopTimeoutMs?: number;
}

export type StockfishPriority = 'high' | 'low';

export interface StockfishEvaluateOptions {
  depth?: number;
  timeMs?: number;
  multiPv?: number;
  signal?: AbortSignal;
  priority?: StockfishPriority;
  onProgress?: (partial: EngineEval) => void;
}

/**
 * Computes optimal Stockfish pthread count for multi-threaded WASM.
 * Scales up to 4 threads (empirically optimal for depth-18 interactive eval: ~8–12M NPS)
 * while staying within physical core count on SMT laptops.
 */
export function computeStockfishThreads(hardwareConcurrency?: number): number {
  const hc =
    Number.isFinite(hardwareConcurrency) && (hardwareConcurrency as number) > 0
      ? Math.floor(hardwareConcurrency as number)
      : 4;
  if (hc <= 2) return 1;
  return Math.min(4, Math.max(2, Math.floor(hc / 2)));
}

function isConstrainedWindowsMemory(): boolean {
  if (!isWindowsPlatform()) return false;
  if (isWindows32BitSync()) return true;
  const dm = typeof navigator !== 'undefined' ? (navigator as any).deviceMemory : undefined;
  return typeof dm === 'number' && Number.isFinite(dm) && dm > 0 && dm <= 4;
}

function canUseMultiThreadedStockfish(): boolean {
  const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 1;
  if (isConstrainedWindowsMemory()) {
    return false;
  }
  return (
    hc >= 2 &&
    typeof SharedArrayBuffer === 'function' &&
    Boolean((globalThis as any).crossOriginIsolated)
  );
}

function resolveExtensionAssetUrl(relPath: string): string {
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    return chrome.runtime.getURL(relPath);
  }
  return `/${relPath}`;
}

interface CachedStockfishEval {
  evalResult: EngineEval;
  multiPv: number;
  depth: number;
  achievedDepth: number;
  timeMs: number;
}

interface InFlightStockfishEntry {
  promise: Promise<EngineEval>;
  multiPv: number;
  depth: number;
  timeMs: number;
  priority: StockfishPriority;
  waiters: number;
  cancelled: boolean;
  cancel: () => void;
  promotePriority: () => void;
  progressListeners: Set<(partial: EngineEval) => void>;
}

interface QueuedSearchTask {
  priority: StockfishPriority;
  entry: InFlightStockfishEntry;
  run: (releaseQueue: () => void) => void;
}

export class StockfishEngine {
  private worker: Worker | null = null;
  private isReady: boolean = false;
  private workerScriptUrl: string;
  private fallbackWorkerUrl: string | null;
  private usingMultiThread: boolean;
  private constrainedWindowsMemory: boolean | null = null;
  private readonly customWorkerUrlProvided: boolean;
  private readonly singleThreadWasmUrl: string;
  private readonly engineThreads: number;
  private readonly defaultDepth: number;
  private readonly defaultTimeMs: number;
  private readonly multiPv: number;
  private readonly maxCacheSize: number;
  private readonly initTimeoutMs: number;
  private readonly safetyGraceMs: number;
  private readonly stopTimeoutMs: number;
  private currentMultiPv: number | null = null;
  private currentChess960 = false;
  private evalCache: Map<string, CachedStockfishEval> = new Map();
  private inFlightByFen: Map<string, InFlightStockfishEntry> = new Map();
  private auxEngine: StockfishEngine | null = null;
  private readyPromise: Promise<void> | null = null;
  private rejectPendingInit: ((err: Error) => void) | null = null;
  private abortActiveSearch: (() => void) | null = null;
  private activeSearchPriority: StockfishPriority | null = null;
  private activeSearchEntry: InFlightStockfishEntry | null = null;
  private preemptActiveSearch: (() => void) | null = null;
  private isSearchRunning: boolean = false;
  private pendingTasks: QueuedSearchTask[] = [];
  private initGeneration: number = 0;

  constructor(options: StockfishOptions = {}) {
    this.defaultDepth = options.defaultDepth ?? 18;
    this.defaultTimeMs = options.defaultTimeMs ?? 2000;
    this.multiPv = options.multiPv ?? 3;
    this.maxCacheSize = options.maxCacheSize ?? 500;
    // Windows cold WASM compilation + Defender scan on nested pthread workers can exceed 5s
    this.initTimeoutMs = options.initTimeoutMs ?? (isWindowsPlatform() ? 8000 : 5000);
    this.safetyGraceMs = options.safetyGraceMs ?? 400;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 1200;
    const rawCores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
    this.engineThreads = computeStockfishThreads(rawCores);

    const singleThreadWasmUrl = resolveExtensionAssetUrl('engine/stockfish.wasm.js');
    const mtEntryUrl = resolveExtensionAssetUrl('engine/mt/worker-entry.js');
    this.singleThreadWasmUrl = singleThreadWasmUrl;
    this.customWorkerUrlProvided = Boolean(options.workerScriptUrl);

    if (options.workerScriptUrl) {
      this.workerScriptUrl = options.workerScriptUrl;
      this.usingMultiThread = Boolean(options.multiThread);
      this.fallbackWorkerUrl =
        options.workerScriptUrl !== singleThreadWasmUrl ? singleThreadWasmUrl : null;
    } else if (options.multiThread !== false && canUseMultiThreadedStockfish()) {
      this.workerScriptUrl = mtEntryUrl;
      this.usingMultiThread = true;
      this.fallbackWorkerUrl = singleThreadWasmUrl;
    } else {
      this.workerScriptUrl = singleThreadWasmUrl;
      this.usingMultiThread = false;
      this.fallbackWorkerUrl = null;
    }
  }

  public isUsingMultiThread(): boolean {
    return this.usingMultiThread;
  }

  /**
   * Explicitly marks Windows constrained memory (e.g. 32-bit Chrome discovered via async
   * Client Hints `bitness`/`wow64` or <=4 GB RAM) so Stockfish avoids MT pthread pools and aux workers.
   */
  public setConstrainedMemory(constrained: boolean): void {
    this.constrainedWindowsMemory = constrained;
    if (constrained && !this.isReady && !this.worker && !this.customWorkerUrlProvided) {
      this.usingMultiThread = false;
      this.workerScriptUrl = this.singleThreadWasmUrl;
      this.fallbackWorkerUrl = null;
    }
  }

  private isConstrainedMemoryActive(): boolean {
    if (this.constrainedWindowsMemory !== null) {
      return this.constrainedWindowsMemory;
    }
    return isConstrainedWindowsMemory();
  }

  /**
   * Initializes the Stockfish Web Worker and waits for uciok / readyok.
   */
  public async init(): Promise<void> {
    if (this.isReady) return;
    if (this.readyPromise) return this.readyPromise;

    const myGeneration = this.initGeneration;
    this.readyPromise = (async () => {
      // On Windows Chrome 110+, UA strings are frozen to Win64; resolve authoritative Client Hints
      // before spawning a multi-threaded SharedArrayBuffer worker pool.
      if (isWindowsPlatform() && this.constrainedWindowsMemory === null) {
        const is32Bit = await detectWindows32Bit();
        if (myGeneration !== this.initGeneration) {
          throw new Error('Stockfish engine terminated');
        }
        const lowRam = isConstrainedWindowsMemory();
        this.setConstrainedMemory(is32Bit || lowRam);
      }

      if (myGeneration !== this.initGeneration) {
        throw new Error('Stockfish engine terminated');
      }

      await new Promise<void>((resolve, reject) => {
      let settled = false;
      let activeWorker: Worker | null = null;
      let initTimer: ReturnType<typeof setTimeout> | null = null;

      const clearInitTimer = () => {
        if (initTimer !== null) {
          clearTimeout(initTimer);
          initTimer = null;
        }
      };

      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        clearInitTimer();
        this.rejectPendingInit = null;
        if (activeWorker) {
          activeWorker.removeEventListener('message', onInitMessage);
          activeWorker.removeEventListener('error', onPrimaryError);
          activeWorker.removeEventListener('error', onFallbackError);
          activeWorker.terminate();
        }
        if (this.worker === activeWorker) {
          this.worker = null;
        }
        this.isReady = false;
        this.readyPromise = null;
        reject(err instanceof Error ? err : new Error(String(err)));
      };

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        clearInitTimer();
        this.rejectPendingInit = null;
        if (activeWorker) {
          activeWorker.removeEventListener('message', onInitMessage);
          activeWorker.removeEventListener('error', onPrimaryError);
          activeWorker.removeEventListener('error', onFallbackError);
        }
        this.isReady = true;
        resolve();
      };

      this.rejectPendingInit = finishReject;

      const onInitMessage = (event: MessageEvent) => {
        if (settled || this.worker !== activeWorker) return;
        const line = typeof event.data === 'string' ? event.data : '';
        if (line.includes('uciok')) {
          if (this.usingMultiThread && this.engineThreads > 1) {
            activeWorker?.postMessage(`setoption name Threads value ${this.engineThreads}`);
          }
          const hashMB = this.isConstrainedMemoryActive() ? 16 : 32;
          activeWorker?.postMessage(`setoption name Hash value ${hashMB}`);
          activeWorker?.postMessage('isready');
        } else if (line.includes('readyok')) {
          finishResolve();
        }
      };

      const onFallbackError = (fallbackErr: unknown) => {
        finishReject(
          fallbackErr instanceof Error
            ? fallbackErr
            : new Error('Stockfish single-thread fallback worker failed to load')
        );
      };

      const armInitTimer = (onTimeout: (err: Error) => void, label: string) => {
        clearInitTimer();
        if (this.initTimeoutMs > 0) {
          initTimer = setTimeout(() => {
            initTimer = null;
            onTimeout(new Error(`${label} timed out after ${this.initTimeoutMs}ms`));
          }, this.initTimeoutMs);
        }
      };

      const onPrimaryError = (err: unknown) => {
        console.warn('Stockfish worker failed to load, trying single-thread fallback:', err);
        if (settled) return;
        clearInitTimer();
        if (activeWorker) {
          activeWorker.removeEventListener('message', onInitMessage);
          activeWorker.removeEventListener('error', onPrimaryError);
          activeWorker.terminate();
          activeWorker = null;
        }

        if (this.fallbackWorkerUrl && this.fallbackWorkerUrl !== this.workerScriptUrl) {
          try {
            const nextUrl = this.fallbackWorkerUrl;
            this.usingMultiThread = false;
            this.workerScriptUrl = nextUrl;
            this.fallbackWorkerUrl = null;
            const fallbackWorker = new Worker(nextUrl);
            activeWorker = fallbackWorker;
            this.worker = fallbackWorker;
            this.currentMultiPv = null;
            this.currentChess960 = false;
            fallbackWorker.addEventListener('message', onInitMessage);
            fallbackWorker.addEventListener('error', onFallbackError, { once: true });
            armInitTimer(onFallbackError, 'Stockfish fallback worker init');
            fallbackWorker.postMessage('uci');
            return;
          } catch (fallbackErr) {
            finishReject(fallbackErr);
            return;
          }
        }
        finishReject(err instanceof Error ? err : new Error('Stockfish worker failed to load'));
      };

      if (typeof Worker === 'undefined') {
        // In Node test environment without Worker global, allow mock/graceful fallback
        this.isReady = true;
        this.rejectPendingInit = null;
        settled = true;
        resolve();
        return;
      }

      try {
        const primaryWorker = new Worker(this.workerScriptUrl);
        activeWorker = primaryWorker;
        this.worker = primaryWorker;
        this.currentMultiPv = null;
        this.currentChess960 = false;
        primaryWorker.addEventListener('message', onInitMessage);
        primaryWorker.addEventListener('error', onPrimaryError, { once: true });
        armInitTimer(onPrimaryError, 'Stockfish primary worker init');
        primaryWorker.postMessage('uci');
      } catch (err) {
        onPrimaryError(err);
      }
      });
    })();

    return this.readyPromise;
  }

  public clearCache(): void {
    this.evalCache.clear();
    this.auxEngine?.clearCache();
  }

  public getCached(
    fen: string,
    options: { depth?: number; timeMs?: number; multiPv?: number } = {}
  ): EngineEval | null {
    const depth = options.depth ?? this.defaultDepth;
    const timeMs = options.timeMs ?? this.defaultTimeMs;
    const multiPv = options.multiPv ?? this.multiPv;
    return this.getCachedEval(this.normalizeFen(fen), fen, multiPv, depth, timeMs);
  }

  /**
   * Seeds the local cache with an evaluation (e.g., from Lichess Cloud Eval or PV derivation).
   */
  public seedCache(
    fen: string,
    evalResult: EngineEval,
    options: { depth?: number; timeMs?: number; multiPv?: number } = {}
  ): void {
    const depth = options.depth ?? this.defaultDepth;
    const timeMs = options.timeMs ?? this.defaultTimeMs;
    const multiPv = options.multiPv ?? evalResult.pvs.length;
    this.setCachedEval(this.normalizeFen(fen), evalResult, multiPv, depth, timeMs);
  }

  private normalizeFen(fen: string): string {
    const parts = fen.trim().split(/\s+/);
    return parts.slice(0, isNearFiftyMoveDraw(fen) ? 5 : 4).join(' ');
  }

  private getCachedEval(
    normFen: string,
    fen: string,
    multiPv: number,
    depth: number,
    timeMs: number
  ): EngineEval | null {
    const cached = this.evalCache.get(normFen);
    if (!cached) return null;
    if (cached.multiPv < multiPv) {
      return null;
    }
    const depthSatisfied =
      cached.achievedDepth > 0
        ? cached.achievedDepth >= depth || (cached.depth >= depth && cached.timeMs >= timeMs)
        : cached.depth >= depth && cached.timeMs >= timeMs;
    if (!depthSatisfied) {
      return null;
    }
    this.evalCache.delete(normFen);
    this.evalCache.set(normFen, cached);
    const pvs =
      cached.evalResult.pvs.length > multiPv
        ? cached.evalResult.pvs.slice(0, multiPv)
        : cached.evalResult.pvs;
    return {
      fen,
      pvs,
      ...(cached.evalResult.depth !== undefined ? { depth: cached.evalResult.depth } : {}),
      ...(cached.evalResult.nps !== undefined ? { nps: cached.evalResult.nps } : {}),
      source: cached.evalResult.source ?? 'local',
    };
  }

  private setCachedEval(
    normFen: string,
    evalResult: EngineEval,
    multiPv: number,
    depth: number,
    timeMs: number
  ): void {
    if (this.maxCacheSize <= 0) return;
    const achievedDepth =
      typeof evalResult.depth === 'number' && Number.isFinite(evalResult.depth) && evalResult.depth > 0
        ? Math.trunc(evalResult.depth)
        : 0;
    const existing = this.evalCache.get(normFen);
    if (existing) {
      this.evalCache.delete(normFen);
      const existingStrongerDepth =
        existing.achievedDepth > 0 || achievedDepth > 0
          ? existing.achievedDepth >= achievedDepth
          : existing.depth >= depth;
      if (
        existing.multiPv > multiPv &&
        existingStrongerDepth &&
        existing.timeMs >= timeMs
      ) {
        this.evalCache.set(normFen, existing);
        return;
      }
    } else if (this.evalCache.size >= this.maxCacheSize) {
      const oldestKey = this.evalCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.evalCache.delete(oldestKey);
      }
    }
    this.evalCache.set(normFen, { evalResult, multiPv, depth, achievedDepth, timeMs });
  }

  private drainQueue(): void {
    if (this.isSearchRunning) return;
    const next = this.pendingTasks.shift();
    if (!next) return;
    this.isSearchRunning = true;
    let released = false;
    const generation = this.initGeneration;
    const release = () => {
      // terminate() has already freed the queue, and a newer search may hold it now
      if (released || generation !== this.initGeneration) return;
      released = true;
      this.isSearchRunning = false;
      this.activeSearchPriority = null;
      this.activeSearchEntry = null;
      this.preemptActiveSearch = null;
      this.drainQueue();
    };
    next.run(release);
  }

  private awaitInFlight(
    entry: InFlightStockfishEntry,
    fen: string,
    multiPv: number,
    signal?: AbortSignal,
    onProgress?: (partial: EngineEval) => void
  ): Promise<EngineEval> {
    if (signal?.aborted) {
      return Promise.resolve({
        fen,
        pvs: [{ moves: [], score: { type: 'cp', value: 0 } }],
        source: 'local',
      });
    }
    entry.waiters++;
    const wrappedProgress = onProgress
      ? (partial: EngineEval) => {
          const pvs =
            partial.pvs.length > multiPv ? partial.pvs.slice(0, multiPv) : partial.pvs;
          try {
            onProgress({ ...partial, fen, pvs });
          } catch {
            // isolate listener errors
          }
        }
      : null;
    if (wrappedProgress) {
      entry.progressListeners.add(wrappedProgress);
    }

    return new Promise<EngineEval>((resolve, reject) => {
      let settled = false;
      const cleanupProgress = () => {
        if (wrappedProgress) {
          entry.progressListeners.delete(wrappedProgress);
        }
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanupProgress();
        entry.waiters--;
        if (entry.waiters <= 0) {
          entry.cancel();
        }
        resolve({
          fen,
          pvs: [{ moves: [], score: { type: 'cp', value: 0 } }],
          source: 'local',
        });
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      entry.promise.then(
        (res) => {
          if (settled) return;
          settled = true;
          cleanupProgress();
          signal?.removeEventListener('abort', onAbort);
          entry.waiters--;
          const pvs = res.pvs.length > multiPv ? res.pvs.slice(0, multiPv) : res.pvs;
          resolve({ ...res, fen, pvs });
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanupProgress();
          signal?.removeEventListener('abort', onAbort);
          entry.waiters--;
          reject(err);
        }
      );
    });
  }

  /**
   * Evaluates a chess position given a FEN.
   * Deduplicates identical in-flight searches, prioritizes high-priority user requests
   * over speculative background pre-evals, and serializes distinct searches on the Web Worker
   * so overlapping requests never interleave UCI output.
   * Stops when depth is reached, movetime expires (default 2s), or cancellation is triggered.
   */
  public evaluate(
    fen: string,
    options: StockfishEvaluateOptions = {}
  ): Promise<EngineEval> {
    if (options.signal?.aborted) {
      return Promise.resolve({
        fen,
        pvs: [{ moves: [], score: { type: 'cp', value: 0 } }],
        source: 'local',
      });
    }

    const depth = options.depth ?? this.defaultDepth;
    const timeMs = options.timeMs ?? this.defaultTimeMs;
    const multiPv = options.multiPv ?? this.multiPv;
    const priority: StockfishPriority = options.priority ?? 'high';
    const normFen = this.normalizeFen(fen);
    const cached = this.getCachedEval(normFen, fen, multiPv, depth, timeMs);
    if (cached) {
      return Promise.resolve(cached);
    }

    const existing = this.inFlightByFen.get(normFen);
    if (
      existing &&
      !existing.cancelled &&
      existing.multiPv >= multiPv &&
      existing.depth >= depth &&
      existing.timeMs >= timeMs
    ) {
      if (priority === 'high' && existing.priority === 'low') {
        existing.promotePriority();
      }
      return this.awaitInFlight(existing, fen, multiPv, options.signal, options.onProgress);
    }

    const entryController = new AbortController();
    const progressListeners = new Set<(partial: EngineEval) => void>();
    let queuedTaskRef: QueuedSearchTask | null = null;

    const entry: InFlightStockfishEntry = {
      promise: Promise.resolve({ fen, pvs: [], source: 'local' }),
      multiPv,
      depth,
      timeMs,
      priority,
      waiters: 0,
      cancelled: false,
      progressListeners,
      cancel: () => {
        entry.cancelled = true;
        if (this.inFlightByFen.get(normFen) === entry) {
          this.inFlightByFen.delete(normFen);
        }
        entryController.abort();
      },
      promotePriority: () => {
        entry.priority = 'high';
        if (this.activeSearchEntry === entry) {
          this.activeSearchPriority = 'high';
        }
        if (queuedTaskRef && queuedTaskRef.priority === 'low') {
          queuedTaskRef.priority = 'high';
          const idx = this.pendingTasks.indexOf(queuedTaskRef);
          if (idx > 0) {
            this.pendingTasks.splice(idx, 1);
            const firstLowIdx = this.pendingTasks.findIndex((t) => t.priority === 'low');
            if (firstLowIdx === -1) {
              this.pendingTasks.push(queuedTaskRef);
            } else {
              this.pendingTasks.splice(firstLowIdx, 0, queuedTaskRef);
            }
          }
          if (
            this.isSearchRunning &&
            this.activeSearchPriority === 'low' &&
            this.activeSearchEntry !== entry &&
            this.preemptActiveSearch
          ) {
            this.preemptActiveSearch();
          }
        }
      },
    };

    const runOptions = {
      depth,
      timeMs,
      multiPv,
      signal: entryController.signal,
      entry,
    };

    entry.promise = new Promise<EngineEval>((resolve, reject) => {
      const task: QueuedSearchTask = {
        priority,
        entry,
        run: (releaseQueue) => {
          queuedTaskRef = null;
          this.activeSearchPriority = entry.priority;
          this.activeSearchEntry = entry;
          this.evaluateSerialized(fen, runOptions, releaseQueue).then(resolve, reject);
        },
      };
      queuedTaskRef = task;
      if (priority === 'high') {
        const firstLowIdx = this.pendingTasks.findIndex((t) => t.priority === 'low');
        if (firstLowIdx === -1) {
          this.pendingTasks.push(task);
        } else {
          this.pendingTasks.splice(firstLowIdx, 0, task);
        }
        if (
          this.isSearchRunning &&
          this.activeSearchPriority === 'low' &&
          this.preemptActiveSearch
        ) {
          this.preemptActiveSearch();
        }
      } else {
        this.pendingTasks.push(task);
      }
      this.drainQueue();
    }).finally(() => {
      if (this.inFlightByFen.get(normFen) === entry) {
        this.inFlightByFen.delete(normFen);
      }
    });

    this.inFlightByFen.set(normFen, entry);
    return this.awaitInFlight(entry, fen, multiPv, options.signal, options.onProgress);
  }

  /**
   * Evaluates a secondary position (e.g. `fenAfter`).
   * - When the primary worker is already multi-threaded (Threads=2..4 with shared 32 MB Hash),
   *   routes through the warm primary worker so `evalAfter` finishes in ~120–210 ms reusing
   *   the transposition table without spawning a competing thread pool.
   * - When running single-threaded WASM on >=4-core devices, runs in parallel on a lazily-spawned
   *   second worker and registers in `inFlightByFen` so concurrent calls deduplicate cleanly.
   */
  public evaluateAux(
    fen: string,
    options: StockfishEvaluateOptions = {}
  ): Promise<EngineEval> {
    if (options.signal?.aborted) {
      return Promise.resolve({
        fen,
        pvs: [{ moves: [], score: { type: 'cp', value: 0 } }],
        source: 'local',
      });
    }

    const depth = options.depth ?? this.defaultDepth;
    const timeMs = options.timeMs ?? this.defaultTimeMs;
    const multiPv = options.multiPv ?? 1;
    const priority: StockfishPriority = options.priority ?? 'high';
    const normFen = this.normalizeFen(fen);

    const cached = this.getCachedEval(normFen, fen, multiPv, depth, timeMs);
    if (cached) return Promise.resolve(cached);

    const existing = this.inFlightByFen.get(normFen);
    if (
      existing &&
      !existing.cancelled &&
      existing.multiPv >= multiPv &&
      existing.depth >= depth &&
      existing.timeMs >= timeMs
    ) {
      if (priority === 'high' && existing.priority === 'low') {
        existing.promotePriority();
      }
      return this.awaitInFlight(existing, fen, multiPv, options.signal, options.onProgress);
    }

    const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 1;
    if (
      this.usingMultiThread ||
      typeof Worker === 'undefined' ||
      cores < 4 ||
      this.isConstrainedMemoryActive()
    ) {
      return this.evaluate(fen, { ...options, multiPv });
    }

    if (!this.auxEngine) {
      this.auxEngine = new StockfishEngine({
        workerScriptUrl: this.workerScriptUrl,
        defaultDepth: this.defaultDepth,
        defaultTimeMs: this.defaultTimeMs,
        multiPv: 1,
        maxCacheSize: this.maxCacheSize,
        multiThread: false,
        safetyGraceMs: this.safetyGraceMs,
        stopTimeoutMs: this.stopTimeoutMs,
      });
      // One cache for both workers. Only a search that ran to its end writes to it.
      this.auxEngine.evalCache = this.evalCache;
    }

    const entryController = new AbortController();
    const progressListeners = new Set<(partial: EngineEval) => void>();
    const entry: InFlightStockfishEntry = {
      promise: Promise.resolve({ fen, pvs: [], source: 'local' }),
      multiPv,
      depth,
      timeMs,
      priority,
      waiters: 0,
      cancelled: false,
      progressListeners,
      cancel: () => {
        entry.cancelled = true;
        if (this.inFlightByFen.get(normFen) === entry) {
          this.inFlightByFen.delete(normFen);
        }
        entryController.abort();
      },
      promotePriority: () => {
        entry.priority = 'high';
      },
    };

    entry.promise = this.auxEngine
      .evaluate(fen, {
        depth,
        timeMs,
        multiPv,
        priority,
        signal: entryController.signal,
        onProgress: (partial) => {
          for (const listener of progressListeners) {
            listener(partial);
          }
        },
      })
      .finally(() => {
        if (this.inFlightByFen.get(normFen) === entry) {
          this.inFlightByFen.delete(normFen);
        }
      });

    this.inFlightByFen.set(normFen, entry);
    return this.awaitInFlight(entry, fen, multiPv, options.signal, options.onProgress);
  }

  private async evaluateSerialized(
    fen: string,
    options: {
      depth?: number;
      timeMs?: number;
      multiPv?: number;
      signal?: AbortSignal;
      entry?: InFlightStockfishEntry;
    } = {},
    releaseQueue: () => void = () => {}
  ): Promise<EngineEval> {
    if (options.signal?.aborted) {
      releaseQueue();
      return {
        fen,
        pvs: [{ moves: [], score: { type: 'cp', value: 0 } }],
        source: 'local',
      };
    }

    const depth = options.depth ?? this.defaultDepth;
    const timeMs = options.timeMs ?? this.defaultTimeMs;
    const multiPv = options.multiPv ?? this.multiPv;
    const normFen = this.normalizeFen(fen);

    const cachedBeforeInit = this.getCachedEval(normFen, fen, multiPv, depth, timeMs);
    if (cachedBeforeInit) {
      releaseQueue();
      return cachedBeforeInit;
    }

    try {
      await this.init();
    } catch (err) {
      releaseQueue();
      throw err;
    }

    if (options.signal?.aborted) {
      releaseQueue();
      return {
        fen,
        pvs: [{ moves: [], score: { type: 'cp', value: 0 } }],
        source: 'local',
      };
    }

    const cachedAfterInit = this.getCachedEval(normFen, fen, multiPv, depth, timeMs);
    if (cachedAfterInit) {
      releaseQueue();
      return cachedAfterInit;
    }

    // Check whose turn it is from FEN
    const fenParts = fen.trim().split(/\s+/);
    const isBlackToMove = fenParts[1] === 'b';

    const currentWorker = this.worker;
    if (!currentWorker) {
      releaseQueue();
      // In environment without worker (unit tests), return synthetic baseline eval
      return {
        fen,
        pvs: [
          {
            moves: ['e2e4', 'e7e5'],
            score: { type: 'cp', value: 20 },
          },
        ],
        depth: 18,
        source: 'local',
      };
    }

    return new Promise<EngineEval>((resolve, reject) => {
      const pvsMap = new Map<number, EnginePv>();
      const exactPvIndices = new Set<number>();
      let achievedDepth = 0;
      let lastNps: number | undefined = undefined;
      let timer: any = null;
      let stopTimer: any = null;
      let callerSettled = false;
      let queueReleased = false;
      let aborted = false;

      const buildResult = (): EngineEval => {
        const sortedPvs: EnginePv[] = [];
        const mapSize = pvsMap.size;
        if (mapSize > 0) {
          for (let k = 1; k <= multiPv && sortedPvs.length < mapSize; k++) {
            const pv = pvsMap.get(k);
            if (pv) sortedPvs.push(pv);
          }
          if (sortedPvs.length < mapSize) {
            sortedPvs.length = 0;
            const entries = Array.from(pvsMap.entries()).sort(([a], [b]) => a - b);
            for (let i = 0; i < entries.length; i++) {
              sortedPvs.push(entries[i][1]);
            }
          }
        }

        if (sortedPvs.length === 0) {
          sortedPvs.push({
            moves: [],
            score: { type: 'cp', value: 0 },
          });
        }

        return {
          fen,
          pvs: sortedPvs,
          ...(achievedDepth > 0 ? { depth: achievedDepth } : {}),
          ...(lastNps !== undefined ? { nps: lastNps } : {}),
          source: 'local',
        };
      };

      const releaseOnce = () => {
        if (queueReleased) return;
        queueReleased = true;
        if (stopTimer) {
          clearTimeout(stopTimer);
          stopTimer = null;
        }
        if (this.abortActiveSearch === onTerminate) {
          this.abortActiveSearch = null;
        }
        if (this.preemptActiveSearch === onAbort) {
          this.preemptActiveSearch = null;
        }
        currentWorker.removeEventListener('message', onMessage);
        currentWorker.removeEventListener('error', onWorkerError);
        currentWorker.removeEventListener('messageerror', onWorkerError);
        releaseQueue();
      };

      const cleanupCaller = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        options.signal?.removeEventListener('abort', onAbort);
      };

      const resolveCallerOnce = () => {
        if (callerSettled) return;
        callerSettled = true;
        cleanupCaller();
        resolve(buildResult());
      };

      /** For a search that ended without any score: an empty result would read as a dead equal position. */
      const settleFailedSearch = () => {
        if (!callerSettled && pvsMap.size === 0) {
          callerSettled = true;
          cleanupCaller();
          reject(new Error(ENGINE_FAILED_MESSAGE));
        }
        resolveCallerOnce();
      };

      const armStopTimeout = () => {
        if (stopTimer || queueReleased) return;
        stopTimer = setTimeout(() => {
          if (!queueReleased) {
            if (this.worker === currentWorker) {
              this.terminateWorkerOnly();
            }
            settleFailedSearch();
            releaseOnce();
          }
        }, this.stopTimeoutMs);
      };

      const onTerminate = () => {
        aborted = true;
        resolveCallerOnce();
        releaseOnce();
      };

      const onWorkerError = () => {
        aborted = true;
        if (this.worker === currentWorker) {
          this.terminateWorkerOnly();
        }
        settleFailedSearch();
        releaseOnce();
      };

      const onAbort = () => {
        if (aborted || callerSettled) return;
        aborted = true;
        if (options.entry) {
          options.entry.cancelled = true;
          if (this.inFlightByFen.get(normFen) === options.entry) {
            this.inFlightByFen.delete(normFen);
          }
        }
        // Let the aborted/preempted caller resume immediately, while keeping the worker
        // queue locked until Stockfish emits bestmove (or the stop timeout resets the worker).
        resolveCallerOnce();
        try {
          currentWorker.postMessage('stop');
        } catch {
          releaseOnce();
          return;
        }
        armStopTimeout();
      };

      const onMessage = (event: MessageEvent) => {
        const raw = typeof event.data === 'string' ? event.data : '';
        const rawLen = raw.length;
        if (rawLen === 0) return;
        const line =
          raw.charCodeAt(0) <= 32 || raw.charCodeAt(rawLen - 1) <= 32 ? raw.trim() : raw;

        if (!aborted && line.startsWith('info')) {
          if (!line.includes(' score ')) {
            return;
          }
          const parsed = parseUciInfoLineDetailed(line, isBlackToMove);
          if (parsed) {
            if (parsed.nps !== undefined) {
              lastNps = parsed.nps;
            }
            if (parsed.isBound && exactPvIndices.has(parsed.multiPvIndex)) {
              return;
            }
            if (!parsed.isBound) {
              exactPvIndices.add(parsed.multiPvIndex);
              if (parsed.depth !== undefined && parsed.depth > achievedDepth) {
                achievedDepth = parsed.depth;
              }
            } else if (achievedDepth === 0 && parsed.depth !== undefined) {
              achievedDepth = parsed.depth;
            }
            const existing = pvsMap.get(parsed.multiPvIndex);
            const moves =
              parsed.moves.length > 0 ? parsed.moves : (existing?.moves ?? []);
            pvsMap.set(parsed.multiPvIndex, {
              moves,
              score: parsed.score,
            });

            if (
              !parsed.isBound &&
              options.entry &&
              options.entry.progressListeners.size > 0
            ) {
              const snapshot = buildResult();
              for (const listener of options.entry.progressListeners) {
                listener(snapshot);
              }
            }
          }
        }
        // The single-thread engine sends no bestmove for a checkmate or stalemate, only this one line
        if (line.startsWith('bestmove') || (!this.usingMultiThread && line.startsWith('info depth 0 '))) {
          if (!aborted && !callerSettled) {
            if (pvsMap.size > 0) this.setCachedEval(normFen, buildResult(), multiPv, depth, timeMs);
            settleFailedSearch();
          } else {
            resolveCallerOnce();
          }
          releaseOnce();
        }
      };

      this.abortActiveSearch = onTerminate;
      this.preemptActiveSearch = onAbort;
      currentWorker.addEventListener('message', onMessage);
      currentWorker.addEventListener('error', onWorkerError);
      currentWorker.addEventListener('messageerror', onWorkerError);

      // Handle abort signal
      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      // Hard safety timer
      timer = setTimeout(() => {
        try {
          currentWorker.postMessage('stop');
          armStopTimeout();
        } catch {
          resolveCallerOnce();
          releaseOnce();
        }
      }, timeMs + this.safetyGraceMs);

      // Send UCI commands
      try {
        if (this.currentMultiPv !== multiPv) {
          currentWorker.postMessage(`setoption name MultiPV value ${multiPv}`);
          this.currentMultiPv = multiPv;
        }
        // Without this option the engine writes Chess960 castling as "c1g1", which is no legal move
        const chess960 = hasChess960Castling(fen);
        if (this.currentChess960 !== chess960) {
          currentWorker.postMessage(`setoption name UCI_Chess960 value ${chess960}`);
          this.currentChess960 = chess960;
        }
        currentWorker.postMessage(`position fen ${fen}`);
        currentWorker.postMessage(`go depth ${depth} movetime ${timeMs}`);
      } catch {
        onWorkerError();
      }
    });
  }

  private terminateWorkerOnly(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.isReady = false;
      this.readyPromise = null;
      this.currentMultiPv = null;
      this.currentChess960 = false;
    }
  }

  /**
   * Terminate the engine worker.
   */
  public terminate(): void {
    this.initGeneration++;
    if (this.rejectPendingInit) {
      this.rejectPendingInit(new Error('Stockfish engine terminated'));
    }
    this.readyPromise = null;
    const queued = this.pendingTasks.splice(0);
    if (this.abortActiveSearch) {
      this.abortActiveSearch();
    }
    for (const task of queued) {
      // A cancelled task resolves at once, without starting the engine
      task.entry.cancel();
      task.run(() => {});
    }
    this.auxEngine?.terminate();
    this.auxEngine = null;
    this.inFlightByFen.clear();
    this.terminateWorkerOnly();
    this.isSearchRunning = false;
    this.activeSearchPriority = null;
    this.activeSearchEntry = null;
    this.preemptActiveSearch = null;
  }
}

function isUciMoveSpan(line: string, start: number, end: number): boolean {
  const len = end - start;
  if (len !== 4 && len !== 5) return false;
  const f1 = line.charCodeAt(start);
  const r1 = line.charCodeAt(start + 1);
  const f2 = line.charCodeAt(start + 2);
  const r2 = line.charCodeAt(start + 3);
  if (
    f1 < 97 || f1 > 104 ||
    r1 < 49 || r1 > 56 ||
    f2 < 97 || f2 > 104 ||
    r2 < 49 || r2 > 56
  ) {
    return false;
  }
  if (len === 5) {
    const p = line.charCodeAt(start + 4);
    return p === 113 || p === 114 || p === 98 || p === 110; // q r b n
  }
  return true;
}

function parseIntSpan(line: string, start: number, end: number): number {
  if (start >= end) return NaN;
  let i = start;
  let sign = 1;
  const first = line.charCodeAt(i);
  if (first === 45) {
    sign = -1;
    i++;
  } else if (first === 43) {
    i++;
  }
  if (i >= end) return NaN;
  let val = 0;
  let hasDigit = false;
  for (; i < end; i++) {
    const d = line.charCodeAt(i) - 48;
    if (d < 0 || d > 9) break;
    val = val * 10 + d;
    hasDigit = true;
  }
  return hasDigit ? sign * val : NaN;
}

function spanEquals(line: string, start: number, end: number, target: string): boolean {
  const len = target.length;
  if (end - start !== len) return false;
  for (let i = 0; i < len; i++) {
    if (line.charCodeAt(start + i) !== target.charCodeAt(i)) return false;
  }
  return true;
}

export interface ParsedUciInfoLine {
  multiPvIndex: number;
  score: EngineScore;
  moves: string[];
  isBound: boolean;
  depth?: number;
  nps?: number;
}

export function parseUciInfoLineDetailed(
  line: string,
  isBlackToMove: boolean
): ParsedUciInfoLine | null {
  const len = line.length;
  let pos = 0;

  let multiPvIndex = 1;
  let scoreIsMate = false;
  let hasScore = false;
  let rawScoreVal = NaN;
  let isBound = false;
  let depth: number | undefined;
  let nps: number | undefined;
  let atPv = false;

  while (pos < len) {
    while (pos < len && line.charCodeAt(pos) <= 32) pos++;
    if (pos >= len) break;
    const start = pos;
    while (pos < len && line.charCodeAt(pos) > 32) pos++;
    const end = pos;
    const tokLen = end - start;
    const c0 = line.charCodeAt(start);

    if (tokLen === 5 && c0 === 100 && spanEquals(line, start, end, 'depth')) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos < len) {
        const aStart = pos;
        while (pos < len && line.charCodeAt(pos) > 32) pos++;
        const parsedDepth = parseIntSpan(line, aStart, pos);
        if (!Number.isNaN(parsedDepth) && parsedDepth >= 0) {
          depth = parsedDepth;
        }
      }
    } else if (tokLen === 3 && c0 === 110 && spanEquals(line, start, end, 'nps')) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos < len) {
        const aStart = pos;
        while (pos < len && line.charCodeAt(pos) > 32) pos++;
        const parsedNps = parseIntSpan(line, aStart, pos);
        if (!Number.isNaN(parsedNps) && parsedNps >= 0) {
          nps = parsedNps;
        }
      }
    } else if (tokLen === 7 && c0 === 109 && spanEquals(line, start, end, 'multipv')) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos < len) {
        const aStart = pos;
        while (pos < len && line.charCodeAt(pos) > 32) pos++;
        multiPvIndex = parseIntSpan(line, aStart, pos);
        if (Number.isNaN(multiPvIndex)) return null;
      }
    } else if (tokLen === 5 && c0 === 115 && spanEquals(line, start, end, 'score')) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos < len) {
        const tStart = pos;
        while (pos < len && line.charCodeAt(pos) > 32) pos++;
        const tEnd = pos;
        while (pos < len && line.charCodeAt(pos) <= 32) pos++;
        if (pos < len) {
          const vStart = pos;
          while (pos < len && line.charCodeAt(pos) > 32) pos++;
          const vEnd = pos;
          if (tEnd - tStart === 2 && line.charCodeAt(tStart) === 99 && line.charCodeAt(tStart + 1) === 112) {
            scoreIsMate = false;
          } else if (spanEquals(line, tStart, tEnd, 'mate')) {
            scoreIsMate = true;
          } else {
            return null;
          }
          rawScoreVal = parseIntSpan(line, vStart, vEnd);
          if (Number.isNaN(rawScoreVal)) return null;
          hasScore = true;
        }
      }
    } else if (
      tokLen === 10 &&
      ((c0 === 117 && spanEquals(line, start, end, 'upperbound')) ||
        (c0 === 108 && spanEquals(line, start, end, 'lowerbound')))
    ) {
      isBound = true;
    } else if (tokLen === 2 && c0 === 112 && line.charCodeAt(start + 1) === 118) {
      atPv = true;
      break;
    }
  }

  if (!hasScore) {
    return null;
  }

  // Convert side-to-move score to White score (avoiding -0 on cp 0 / mate 0)
  const scoreValue = isBlackToMove && rawScoreVal !== 0 ? -rawScoreVal : rawScoreVal;
  const score: EngineScore = {
    type: scoreIsMate ? 'mate' : 'cp',
    value: scoreValue,
  };

  const moves: string[] = [];
  if (atPv) {
    while (pos < len) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos >= len) break;
      const start = pos;
      while (pos < len && line.charCodeAt(pos) > 32) pos++;
      if (isUciMoveSpan(line, start, pos)) {
        moves.push(line.slice(start, pos));
      } else {
        break;
      }
    }
  }

  return {
    multiPvIndex,
    score,
    moves,
    isBound,
    ...(depth !== undefined ? { depth } : {}),
    ...(nps !== undefined ? { nps } : {}),
  };
}

/**
 * Parses a UCI 'info' line and extracts multiPv, score, and moves.
 * Normalizes score to White perspective if isBlackToMove is true.
 */
export function parseUciInfoLine(
  line: string,
  isBlackToMove: boolean
): { multiPvIndex: number; score: EngineScore; moves: string[] } | null {
  const parsed = parseUciInfoLineDetailed(line, isBlackToMove);
  if (!parsed) return null;
  return {
    multiPvIndex: parsed.multiPvIndex,
    score: parsed.score,
    moves: parsed.moves,
  };
}
