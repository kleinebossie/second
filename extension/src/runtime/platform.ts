/**
 * Windows Platform Detection, Storage Quota, OPFS Lock, Wake Lock, and Error Diagnostics Helpers.
 *
 * Isolates Windows-specific usability mitigations (Dawn D3D12 WebGPU stability,
 * NTFS OPFS locking, 32-bit Windows Chrome memory safety, storage quota checks,
 * partial download resume detection, and Edge/Chrome Windows UX) while keeping
 * Linux/Ubuntu behavior unchanged.
 */

import { MODEL_SHARDS, SMALL_MODEL_TEXT, type CanonicalModelKey } from './modelShards.js';

export interface NavigatorLike {
  userAgent?: string;
  platform?: string;
  deviceMemory?: number;
  hardwareConcurrency?: number;
  userAgentData?: {
    platform?: string;
    brands?: Array<{ brand: string; version: string }>;
    getHighEntropyValues?: (hints: string[]) => Promise<{
      bitness?: string;
      wow64?: boolean;
      architecture?: string;
      platform?: string;
      platformVersion?: string;
    }>;
  };
  storage?: {
    estimate?: () => Promise<{ usage?: number; quota?: number }>;
    persist?: () => Promise<boolean>;
    persisted?: () => Promise<boolean>;
    getDirectory?: () => Promise<FileSystemDirectoryHandle>;
  };
  locks?: {
    request?: <T>(
      name: string,
      optionsOrCallback:
        | { mode?: 'exclusive' | 'shared'; signal?: AbortSignal; ifAvailable?: boolean }
        | ((lock: unknown) => Promise<T> | T),
      callback?: (lock: unknown) => Promise<T> | T
    ) => Promise<T>;
  };
  wakeLock?: {
    request?: (type: 'screen') => Promise<{ release?: () => Promise<void> }>;
  };
}

export interface GpuAdapterMetadata {
  vendor?: string;
  architecture?: string;
  description?: string;
}

export interface StorageQuotaCheck {
  ok: boolean;
  availableMB?: number;
  requiredMB: number;
  isLikelyPrivateMode: boolean;
}

export const PENDING_EXPLAIN_COMMAND_KEY = 'second_pending_explain_command';

export interface PendingExplainCommand {
  tabId?: number;
  windowId?: number;
  commandId?: string;
  createdAt: number;
}

export interface PartialDownloadInfo {
  /** True when at least one shard is complete or has contiguous resumable progress (< all shards). */
  hasPartial: boolean;
  /** Bytes wllama will actually keep on resume (completed shards + partial `contiguous` prefix). */
  resumableBytes: number;
  /** The part of `resumableBytes` in finished shards. wllama leaves these out of its progress. */
  completeBytes: number;
  /** Physical bytes currently occupied in OPFS for this model (including non-contiguous partial bytes). */
  physicalBytes: number;
  /** Backwards-compatible alias for `resumableBytes`. */
  cachedBytes: number;
}

export interface FriendlyErrorResult {
  message: string;
  suggest08B?: boolean;
  suggestCpuFallback?: boolean;
}

const WINDOWS_IGPU_DESC_RE =
  /\b(?:intel(?:\(r\))?\s+(?:uhd|hd|iris|arc\s+graphics|graphics)|amd\s+radeon(?:\(tm\))?\s+graphics|radeon\s+vega|qualcomm\s+adreno|microsoft\s+basic)\b/i;
const INTEL_IGPU_ARCH_RE = /^(?:gen-?(?:7|8|9|10|11|12-?lp)|xe-?(?:2|3)?-?lpg|xe-?lp|intel-gen)/i;
const INTEL_DGPU_ARCH_RE = /^(?:xe-?2?-?hpg|gen-?12-?hp|dg[12]|alchemist|battlemage)/i;
const AMD_IGPU_ARCH_RE = /^(?:gcn-5|vega)/i;

const textEncoder = new TextEncoder();

function getDefaultNavigator(): NavigatorLike | undefined {
  return typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorLike) : undefined;
}

/**
 * Returns true only on real Windows browser environments (Chrome, Edge, etc.).
 * Deliberately returns false on Linux, macOS, Node.js, and default jsdom test environments
 * unless explicitly mocked with a Windows userAgent / userAgentData.
 */
export function isWindowsPlatform(nav: NavigatorLike | undefined = getDefaultNavigator()): boolean {
  if (!nav) return false;
  const uaDataPlatform = nav.userAgentData?.platform;
  if (typeof uaDataPlatform === 'string' && uaDataPlatform.length > 0) {
    return /^windows$/i.test(uaDataPlatform.trim());
  }
  const ua = typeof nav.userAgent === 'string' ? nav.userAgent : '';
  if (/\bWindows\b/i.test(ua)) {
    return true;
  }
  if (/jsdom|node\.js/i.test(ua)) {
    return false;
  }
  const plat = typeof nav.platform === 'string' ? nav.platform : '';
  return /^Win(?:32|64|CE)$/i.test(plat.trim());
}

export function isFirefox(nav: NavigatorLike | undefined = getDefaultNavigator()): boolean {
  return /\bFirefox\//.test(nav?.userAgent ?? '');
}

/** The name to use in messages. Each store wants only its own browser in the extension. */
export function browserName(nav: NavigatorLike | undefined = getDefaultNavigator()): 'Firefox' | 'Edge' | 'Chrome' {
  if (isFirefox(nav)) return 'Firefox';
  return /\bEdg\//.test(nav?.userAgent ?? '') ? 'Edge' : 'Chrome';
}

/** What the browser itself calls a private window. */
export function privateModeName(nav: NavigatorLike | undefined = getDefaultNavigator()): string {
  return { Firefox: 'private browsing', Edge: 'InPrivate', Chrome: 'Incognito' }[browserName(nav)];
}

/** True when this browser cannot run the model at all, not even slowly. */
export function isModelBlocked(hardware: { webAssemblySupported: boolean; relaxedSimdSupported?: boolean } | null): boolean {
  return hardware !== null && (!hardware.webAssemblySupported || hardware.relaxedSimdSupported === false);
}

export function relaxedSimdMessage(nav: NavigatorLike | undefined = getDefaultNavigator()): string {
  const browser = browserName(nav);
  const advice = browser === 'Edge' ? 'Update Edge or turn off "Enhance your security on the web" for extensions.' : `Update ${browser}.`;
  return `WebAssembly Relaxed SIMD is disabled. ${advice}`;
}

/**
 * Synchronous best-effort check for 32-bit Windows browsers (pre-UA-reduction or WOW64 UA).
 * Because Chrome 110+ freezes `navigator.userAgent` to `Win64; x64`, callers should also use
 * `detectWindows32Bit()` asynchronously via User-Agent Client Hints (`bitness` / `wow64`).
 */
export function isWindows32BitSync(nav: NavigatorLike | undefined = getDefaultNavigator()): boolean {
  if (!isWindowsPlatform(nav)) return false;
  const ua = typeof nav?.userAgent === 'string' ? nav.userAgent : '';
  if (!ua) return false;
  if (/\bWOW64\b/i.test(ua)) return true;
  if (/\bWindows\s+NT\b/i.test(ua) && !/\b(?:Win64|x64|ARM64|arm64)\b/i.test(ua)) {
    return true;
  }
  return false;
}

/**
 * Authoritative async check for 32-bit Windows browsers using User-Agent Client Hints
 * (`bitness === '32'` or `wow64 === true`), falling back to synchronous UA inspection.
 */
export async function detectWindows32Bit(
  nav: NavigatorLike | undefined = getDefaultNavigator()
): Promise<boolean> {
  if (!isWindowsPlatform(nav)) return false;
  try {
    if (typeof nav?.userAgentData?.getHighEntropyValues === 'function') {
      const hints = await nav.userAgentData.getHighEntropyValues(['bitness', 'wow64']);
      if (hints?.bitness === '32' || hints?.wow64 === true) return true;
      if (hints?.bitness === '64') return false;
    }
  } catch {
    // Fall back to UA string inspection
  }
  return isWindows32BitSync(nav);
}

/**
 * Identifies Windows integrated GPUs from structured WebGPU `GPUAdapterInfo`
 * (`vendor` + `architecture`, which Chrome/Edge populate even when `description === ""`
 * for privacy) as well as legacy/flag-enabled `description` strings.
 */
export function isWindowsIntegratedGpu(adapter?: GpuAdapterMetadata | string): boolean {
  if (!adapter) return false;
  if (typeof adapter === 'string') {
    const trimmed = adapter.trim();
    if (!trimmed) return false;
    if (WINDOWS_IGPU_DESC_RE.test(trimmed)) return true;
    const parts = trimmed.split(/\s+/);
    const vendor = (parts[0] || '').toLowerCase();
    const arch = (parts[1] || '').toLowerCase();
    if (vendor === 'qualcomm' || vendor === 'microsoft') return true;
    if (vendor === 'intel' && INTEL_IGPU_ARCH_RE.test(arch)) return true;
    if (vendor === 'amd' && AMD_IGPU_ARCH_RE.test(arch)) return true;
    return false;
  }

  const vendor = (adapter.vendor || '').trim().toLowerCase();
  const arch = (adapter.architecture || '').trim().toLowerCase();
  const desc = (adapter.description || '').trim();

  if (desc && WINDOWS_IGPU_DESC_RE.test(desc)) return true;
  if (vendor === 'qualcomm' || vendor === 'microsoft') return true;
  if (vendor === 'intel') {
    if (INTEL_DGPU_ARCH_RE.test(arch) || /\barc\s+a\d{3}\b/i.test(desc)) return false;
    if (INTEL_IGPU_ARCH_RE.test(arch) || !arch) return true;
  }
  if (vendor === 'amd' && AMD_IGPU_ARCH_RE.test(arch)) {
    return true;
  }
  return false;
}

/**
 * Probes OPFS for partial or already-completed shards of a model using the canonical shard URLs.
 * Respects `@wllama/wllama` v4's `__metadata____partial__<key>` `contiguous` prefix: wllama
 * truncates partial shards to `Math.min(partial.contiguous ?? file.size, file.size)` on resume,
 * so `resumableBytes` reports only truly resumable bytes while `physicalBytes` tracks total
 * on-disk OPFS bytes (the difference is immediately reclaimed on truncate).
 */
export async function probePartialDownloadBytes(
  modelKey: CanonicalModelKey,
  nav: NavigatorLike | undefined = getDefaultNavigator()
): Promise<PartialDownloadInfo> {
  const empty: PartialDownloadInfo = {
    hasPartial: false,
    resumableBytes: 0,
    completeBytes: 0,
    physicalBytes: 0,
    cachedBytes: 0,
  };
  const shards: readonly string[] | undefined = MODEL_SHARDS[modelKey];
  if (
    !shards ||
    shards.length === 0 ||
    typeof nav?.storage?.getDirectory !== 'function' ||
    typeof (nav as any)?.crossOriginStorage !== 'undefined' ||
    typeof crypto === 'undefined' ||
    !crypto.subtle?.digest
  ) {
    return empty;
  }

  try {
    const opfsRoot = await nav.storage.getDirectory();
    let cacheDir: FileSystemDirectoryHandle;
    try {
      cacheDir = await opfsRoot.getDirectoryHandle('cache', { create: false });
    } catch {
      return empty;
    }

    let resumableBytes = 0;
    let completeBytes = 0;
    let physicalBytes = 0;
    let completeShards = 0;

    for (const shardUrl of shards) {
      const hashBuf = await crypto.subtle.digest('SHA-1', textEncoder.encode(shardUrl));
      const hashHex = Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const key = `${hashHex}_${shardUrl.split('/').pop()}`;

      let fileSize = 0;
      try {
        const fh = await cacheDir.getFileHandle(key);
        const file = await fh.getFile();
        if (typeof file?.size === 'number' && file.size > 0) {
          fileSize = file.size;
          physicalBytes += fileSize;
        }
      } catch {
        // shard file not present yet
      }

      let shardComplete = false;
      if (fileSize > 0) {
        try {
          const metaHandle = await cacheDir.getFileHandle(`__metadata__${key}`);
          const metaFile = await metaHandle.getFile();
          const meta = JSON.parse(await metaFile.text());
          // wllama strictly requires fileSize === meta.originalSize; missing/truncated shards restart from 0
          if (
            meta?.originalURL === shardUrl &&
            typeof meta?.originalSize === 'number' &&
            meta.originalSize > 0 &&
            fileSize === meta.originalSize
          ) {
            shardComplete = true;
            completeShards++;
            resumableBytes += fileSize;
            completeBytes += fileSize;
          }
        } catch {
          // shard not complete
        }
      }

      if (!shardComplete && fileSize > 0) {
        try {
          const partialHandle = await cacheDir.getFileHandle(`__metadata____partial__${key}`);
          const partialFile = await partialHandle.getFile();
          const partial = JSON.parse(await partialFile.text());
          const etag = typeof partial?.etag === 'string' ? partial.etag.trim() : '';
          const isStrongEtag = etag.length > 0 && !etag.startsWith('W/') && !etag.startsWith('w/');
          const origSize =
            typeof partial?.originalSize === 'number' && Number.isFinite(partial.originalSize)
              ? partial.originalSize
              : 0;
          // Match wllama cache-manager.ts: single-stream fallback omits `contiguous` and resumes from fileSize
          const contiguous =
            partial?.contiguous === undefined
              ? fileSize
              : typeof partial.contiguous === 'number' &&
                  Number.isFinite(partial.contiguous) &&
                  partial.contiguous >= 0
                ? Math.min(partial.contiguous, fileSize)
                : 0;
          // wllama only resumes when originalURL matches, ETag is strong, and contiguous < originalSize
          if (
            partial?.originalURL === shardUrl &&
            isStrongEtag &&
            origSize > 0 &&
            contiguous > 0 &&
            contiguous < origSize
          ) {
            resumableBytes += contiguous;
          }
        } catch {
          // No valid partial metadata: wllama will restart this shard from byte 0
        }
      }
    }

    const hasPartial = completeShards < shards.length && resumableBytes > 0;
    return {
      hasPartial,
      resumableBytes,
      completeBytes,
      physicalBytes,
      cachedBytes: resumableBytes,
    };
  } catch {
    return empty;
  }
}

/**
 * Checks whether browser storage quota can accommodate a model download plus ~15% overhead
 * for shard staging and metadata, accounting for resumable bytes already saved in OPFS and
 * any non-contiguous partial bytes that wllama will immediately reclaim via `truncate(offset)`.
 */
export async function checkStorageQuotaForModel(
  approxSizeMB: number,
  nav: NavigatorLike | undefined = getDefaultNavigator(),
  resumableSavedBytes = 0,
  reclaimableBytes = 0
): Promise<StorageQuotaCheck> {
  const resumableSavedMB =
    Number.isFinite(resumableSavedBytes) && resumableSavedBytes > 0
      ? Math.floor(resumableSavedBytes / (1024 * 1024))
      : 0;
  const reclaimableSafeBytes =
    Number.isFinite(reclaimableBytes) && reclaimableBytes > 0 ? reclaimableBytes : 0;
  const remainingMB = Math.max(0, approxSizeMB - resumableSavedMB);
  const requiredMB = Math.ceil(remainingMB * 1.15);
  if (requiredMB <= 0 || typeof nav?.storage?.estimate !== 'function') {
    return { ok: true, requiredMB, isLikelyPrivateMode: false };
  }

  try {
    const estimate = await nav.storage.estimate();
    const quota = estimate?.quota;
    const usage = estimate?.usage ?? 0;
    if (typeof quota !== 'number' || !Number.isFinite(quota) || quota <= 0) {
      return { ok: true, requiredMB, isLikelyPrivateMode: false };
    }
    const availableBytes = Math.max(0, quota - Math.max(0, usage)) + reclaimableSafeBytes;
    const availableMB = Math.floor(availableBytes / (1024 * 1024));
    const quotaMB = Math.floor(quota / (1024 * 1024));
    // Chrome/Edge Incognito/InPrivate typically caps origin quota tightly (~200-1024 MB)
    const isLikelyPrivateMode = quotaMB <= 1200 && availableMB < requiredMB;
    return {
      ok: availableMB >= requiredMB,
      availableMB,
      requiredMB,
      isLikelyPrivateMode,
    };
  } catch {
    return { ok: true, requiredMB, isLikelyPrivateMode: false };
  }
}

/**
 * Best-effort request for persistent browser storage so Windows Chrome/Edge does not
 * evict downloaded GGUF weights under temporary C: drive pressure.
 */
export async function requestPersistentStorageBestEffort(
  nav: NavigatorLike | undefined = getDefaultNavigator()
): Promise<boolean> {
  try {
    if (typeof nav?.storage?.persisted === 'function') {
      const already = await nav.storage.persisted();
      if (already) return true;
    }
    if (typeof nav?.storage?.persist === 'function') {
      return await nav.storage.persist();
    }
  } catch {
    // ignore permission/unsupported errors
  }
  return false;
}

/**
 * Acquires a Screen Wake Lock best-effort during large Windows model downloads so
 * Windows Modern Standby does not drop Hugging Face connections mid-download.
 * Re-acquires automatically on `visibilitychange` if the user returns to the tab while downloading.
 */
export async function acquireWakeLockBestEffort(
  nav: NavigatorLike | undefined = getDefaultNavigator()
): Promise<() => void> {
  if (typeof nav?.wakeLock?.request !== 'function') {
    return () => {};
  }

  let released = false;
  let sentinel: { release?: () => Promise<void> } | null = null;

  const acquire = async () => {
    if (released || typeof nav?.wakeLock?.request !== 'function') return;
    if (sentinel && !(sentinel as any).released) return;
    try {
      const next = await nav.wakeLock.request('screen');
      if (released) {
        try {
          void next?.release?.();
        } catch {
          // ignore
        }
        return;
      }
      const prev = sentinel;
      sentinel = next;
      if (prev && prev !== next) {
        try {
          void prev.release?.();
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore wake lock denial or hidden-document errors
    }
  };

  await acquire();

  const onVisibilityChange = () => {
    if (!released && typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void acquire();
    }
  };

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return () => {
    if (released) return;
    released = true;
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    const current = sentinel;
    sentinel = null;
    try {
      void current?.release?.();
    } catch {
      // ignore release errors
    }
  };
}

/**
 * Lets only one panel at a time download or delete model files, with Web Locks, so that two
 * browser windows never write to the same file.
 * Supports `signal` (so Cancel immediately aborts lock waiting) and `ifAvailable`
 * (so delete/download fails fast with a clear message instead of hanging behind another window).
 */
export async function withModelFileLock<T>(
  lockName: string,
  task: () => Promise<T>,
  options: {
    mode?: 'exclusive' | 'shared';
    signal?: AbortSignal;
    ifAvailable?: boolean;
    onWaitingForLock?: () => void;
    nav?: NavigatorLike;
  } = {}
): Promise<T> {
  const nav = options.nav ?? getDefaultNavigator();
  if (typeof nav?.locks?.request !== 'function') {
    return task();
  }
  if (options.signal?.aborted) {
    throw new Error('Model loading aborted');
  }
  const mode = options.mode ?? 'exclusive';
  if (options.ifAvailable) {
    return nav.locks.request(lockName, { mode, ifAvailable: true }, async (lock) => {
      if (!lock) {
        throw new Error(
          'Another Second window is currently downloading or deleting model files. Wait for it to finish and retry.'
        );
      }
      return task();
    });
  }
  if (options.onWaitingForLock) {
    // Non-blocking probe: if the lock is free, execute immediately; if busy, notify caller before waiting.
    let ranImmediately = false;
    let immediateResult!: T;
    await nav.locks.request(lockName, { mode, ifAvailable: true }, async (lock) => {
      if (!lock) return;
      ranImmediately = true;
      immediateResult = await task();
    });
    if (ranImmediately) {
      return immediateResult;
    }
    if (options.signal?.aborted) {
      throw new Error('Model loading aborted');
    }
    try {
      options.onWaitingForLock();
    } catch {
      // isolate callback errors
    }
  }
  const lockOptions: { mode: 'exclusive' | 'shared'; signal?: AbortSignal } = { mode };
  if (options.signal) {
    lockOptions.signal = options.signal;
  }
  return nav.locks.request(lockName, lockOptions, async () => task());
}

/** The text of an error with its name: a browser puts "QuotaExceededError" in the name and not in the message. */
export function describeError(err: unknown): string {
  const { name, message } = (err ?? {}) as { name?: unknown; message?: unknown };
  const text = String(message || err || '');
  return typeof name === 'string' && name && name !== 'Error' && !text.includes(name) ? `${name}: ${text}` : text;
}

/** The user or the panel stopped the load. "Aborted(OOM)" of the runtime is a crash and no stop. */
export function isLoadStopped(err: unknown): boolean {
  const { name, message } = (err ?? {}) as { name?: unknown; message?: unknown };
  return name === 'AbortError' || message === 'Model loading aborted' || message === 'Download cancelled';
}

/** The text for an answer from Hugging Face with an error code. A proxy or firewall sends 403 and 407, so those stay connection problems. */
function describeServerError(rawMessage: string): string | null {
  const status = /\bHTTP ([45]\d\d)\b/.exec(rawMessage)?.[1];
  if (!status || status === '403' || status === '407') return null;
  return `Hugging Face answered with an error (HTTP ${status}). Your connection works. Try again later.`;
}

/**
 * Turns raw browser errors into short messages that say what to do: full disk, locked files, GPU driver
 * reset, lost connection, blocked HTTPS, blocked WebAssembly and too little memory.
 */
export function formatFriendlyError(
  rawMessage: string,
  context: 'download' | 'load' | 'generate' | 'delete'
): FriendlyErrorResult {
  const msg = String(rawMessage || '').trim();
  const isWindows = isWindowsPlatform();

  if (/QuotaExceededError|storage is full|Cannot write past|not enough space|no space|disk is full/i.test(msg)) {
    return {
      message: `Not enough browser storage space on disk (or ${
        privateModeName()
      } limit reached). Free space on your drive or switch to ${SMALL_MODEL_TEXT}.`,
      suggest08B: true,
    };
  }

  if (/Another Second window is currently downloading or deleting/i.test(msg)) {
    return { message: msg };
  }

  if (/NoModificationAllowedError|file.*locked|being used by another process/i.test(msg)) {
    if (context === 'delete') {
      return {
        message: isWindows
          ? 'Model files are temporarily locked by another tab or Windows Defender. Close other chess tabs and try again.'
          : 'The model files are in use by another tab. Close other chess tabs and try again.',
      };
    }
    return {
      message: isWindows
        ? 'Model cache file is temporarily locked by another window or Windows Defender scan. Wait a moment or close other Second panels and retry.'
        : 'The model file is in use by another window. Close other Second panels and retry.',
    };
  }

  if (
    /ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_TIMED_OUT|ERR_CONNECTION_RESET|Incomplete download/i.test(
      msg
    )
  ) {
    return {
      message:
        'Download was interrupted (network change or PC sleep). Click Retry to resume where it left off.',
    };
  }

  const serverError = describeServerError(msg);
  if (serverError) return { message: serverError };

  if (/Failed to fetch|NetworkError|ERR_CONNECTION|ERR_CERT|ERR_BLOCKED|HTTP 403|HTTP 407/i.test(msg)) {
    return {
      message: isWindows
        ? 'Could not reach Hugging Face. Check your internet connection, VPN, or Windows firewall/antivirus HTTPS scanning, then retry.'
        : 'Could not reach Hugging Face. Check your internet connection or VPN, then retry.',
    };
  }

  if (/CompileError|relaxed.?simd|WebAssembly.*compile/i.test(msg)) {
    return {
      message: relaxedSimdMessage(),
    };
  }

  if (/WebGPU|D3D12|DXGI|device lost|GPUOutOfMemory|timed out.*GPU|TDR/i.test(msg)) {
    return {
      message:
        'The GPU driver stopped responding. Switched to CPU mode; click Explain move to retry.',
      suggestCpuFallback: true,
    };
  }

  if (
    /RangeError|Out of memory|memory limit|1163217991|\(ABORT\)|RuntimeError|Cannot allocate WebAssembly\.Memory/i.test(
      msg
    )
  ) {
    return {
      message:
        `Browser ran out of memory for this model. Try closing extra tabs or switching to Second ${SMALL_MODEL_TEXT} in Settings.`,
      suggest08B: true,
    };
  }

  return { message: msg || 'An unexpected error occurred.' };
}
