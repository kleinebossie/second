import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  isWindowsPlatform,
  isWindows32BitSync,
  detectWindows32Bit,
  isWindowsIntegratedGpu,
  checkStorageQuotaForModel,
  probePartialDownloadBytes,
  requestPersistentStorageBestEffort,
  acquireWakeLockBestEffort,
  withModelFileLock,
  formatFriendlyError,
} from '../src/runtime/platform.js';
import {
  checkHardwareCapabilities,
  computeWllamaOpfsKey,
  MODEL_CONFIGS,
} from '../src/runtime/modelMetadata.js';
import {
  ModelRunner,
} from '../src/runtime/modelRunner.js';
import { computeOptimalThreads } from '../src/runtime/loadSettings.js';
import { patchOpfsHeaderInPlace } from '../src/runtime/ggufHeader.js';
import { StockfishEngine } from '../src/engine/stockfish.js';

// Chrome 110+ on Windows freezes UA to Win64; x64 even on 32-bit Chrome (WOW64 / x86)
const WIN_CHROME_131_FROZEN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UBUNTU_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Second uses the GPU in Chrome and Edge on Windows, and in Firefox on every system. */
const GPU_PCS: Array<[string, Record<string, unknown>]> = [
  [
    'Chrome on Windows',
    {
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
    },
  ],
  [
    'Firefox on macOS',
    {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:153.0) Gecko/20100101 Firefox/153.0',
      userAgentData: undefined,
    },
  ],
];

function stubNavigatorProps(props: Record<string, unknown>): () => void {
  const originals: Array<[string, PropertyDescriptor | undefined]> = [];
  for (const [key, val] of Object.entries(props)) {
    originals.push([key, Object.getOwnPropertyDescriptor(navigator, key)]);
    Object.defineProperty(navigator, key, {
      value: val,
      configurable: true,
      writable: true,
    });
  }
  return () => {
    for (const [key, desc] of originals) {
      if (desc) {
        Object.defineProperty(navigator, key, desc);
      } else {
        delete (navigator as any)[key];
      }
    }
  };
}

function makeUnpatchedQwen35Header(): Uint8Array {
  const enc = new TextEncoder();
  const buf = new Uint8Array(256);
  buf.set([0x47, 0x47, 0x55, 0x46], 0); // GGUF
  const dv = new DataView(buf.buffer);
  const k1 = enc.encode('qwen35.nextn_predict_layers');
  buf.set(k1, 16);
  dv.setUint32(16 + k1.length, 4, true);
  dv.setUint32(16 + k1.length + 4, 1, true);
  const k2 = enc.encode('qwen35.block_count');
  buf.set(k2, 80);
  dv.setUint32(80 + k2.length, 4, true);
  dv.setUint32(80 + k2.length + 4, 25, true);
  return buf;
}

describe('Windows Platform & Usability Utilities', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('accurately detects Windows vs Ubuntu Linux, macOS, and jsdom', () => {
    expect(isWindowsPlatform({ userAgent: WIN_CHROME_131_FROZEN_UA })).toBe(true);
    expect(isWindowsPlatform({ userAgentData: { platform: 'Windows' }, userAgent: '' })).toBe(true);
    expect(isWindowsPlatform({ userAgent: UBUNTU_CHROME_UA, platform: 'Linux x86_64' })).toBe(false);
    expect(
      isWindowsPlatform({ userAgentData: { platform: 'Linux' }, userAgent: WIN_CHROME_131_FROZEN_UA })
    ).toBe(false);
    expect(
      isWindowsPlatform({
        userAgent: 'Mozilla/5.0 (win32) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/29.0.0',
        platform: 'Win32',
      })
    ).toBe(false);
  });

  it('detects 32-bit Windows Chrome even with frozen Chrome 131 Win64 UA via bitness/wow64 Client Hints', async () => {
    expect(isWindows32BitSync({ userAgent: WIN_CHROME_131_FROZEN_UA })).toBe(false);
    expect(isWindows32BitSync({ userAgent: UBUNTU_CHROME_UA })).toBe(false);

    expect(
      await detectWindows32Bit({
        userAgent: WIN_CHROME_131_FROZEN_UA,
        userAgentData: {
          platform: 'Windows',
          getHighEntropyValues: async () => ({ bitness: '32', wow64: false }),
        },
      })
    ).toBe(true);

    expect(
      await detectWindows32Bit({
        userAgent: WIN_CHROME_131_FROZEN_UA,
        userAgentData: {
          platform: 'Windows',
          getHighEntropyValues: async () => ({ bitness: '64', wow64: true }),
        },
      })
    ).toBe(true);

    expect(
      await detectWindows32Bit({
        userAgent: WIN_CHROME_131_FROZEN_UA,
        userAgentData: {
          platform: 'Windows',
          getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
        },
      })
    ).toBe(false);
  });

  it('identifies Windows integrated GPUs even when Chrome redacts GPUAdapterInfo.description to empty string', () => {
    // Realistic production Chrome/Edge GPUAdapterInfo where description is ""
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'gen-12lp', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'gen-12-lp', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'gen-9', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'gen-8', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'xe-lp', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'xe-lpg', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'xe2-lpg', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'xe-2-lpg', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'xe-3-lpg', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'amd', architecture: 'gcn-5', description: '' })).toBe(true);
    expect(isWindowsIntegratedGpu({ vendor: 'qualcomm', architecture: '', description: '' })).toBe(true);

    // Discrete GPUs (including Intel Arc Alchemist/Battlemage xe-hpg/xe-2-hpg/gen-12-hp and AMD RDNA2/3) must NOT be misclassified
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'xe-hpg', description: '' })).toBe(false);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'xe2-hpg', description: '' })).toBe(false);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'xe-2-hpg', description: '' })).toBe(false);
    expect(isWindowsIntegratedGpu({ vendor: 'intel', architecture: 'gen-12-hp', description: '' })).toBe(false);
    expect(isWindowsIntegratedGpu({ vendor: 'nvidia', architecture: 'ada', description: '' })).toBe(false);
    expect(isWindowsIntegratedGpu({ vendor: 'amd', architecture: 'rdna-3', description: '' })).toBe(false);
  });

  it('checks storage quota accounting for resumable saved bytes and reclaimable non-contiguous bytes', async () => {
    // 900 MB free: too small for fresh 2B (needs 1386 MB), enough when 600 MB resumable saved,
    // and non-contiguous reclaimable bytes add back to available space on truncate(0).
    const nav = {
      storage: {
        estimate: async () => ({
          quota: 1000 * 1024 * 1024,
          usage: 100 * 1024 * 1024,
        }),
      },
    };
    const freshCheck = await checkStorageQuotaForModel(1205, nav, 0, 0);
    expect(freshCheck.ok).toBe(false);
    expect(freshCheck.availableMB).toBe(900);
    expect(freshCheck.isLikelyPrivateMode).toBe(true);

    const resumeCheck = await checkStorageQuotaForModel(1205, nav, 600 * 1024 * 1024, 0);
    expect(resumeCheck.ok).toBe(true);
    expect(resumeCheck.requiredMB).toBe(Math.ceil((1205 - 600) * 1.15));

    // Reclaimable 500 MB (truncated before download) brings available from 900 MB to 1400 MB >= 1386 MB
    const reclaimCheck = await checkStorageQuotaForModel(1205, nav, 0, 500 * 1024 * 1024);
    expect(reclaimCheck.ok).toBe(true);
    expect(reclaimCheck.availableMB).toBe(1400);
  });

  it('probes partial OPFS downloads respecting wllama partial.contiguous prefix and completed shards', async () => {
    const [shard1Url, shard2Url] = MODEL_CONFIGS['2B'].shards;
    const key1 = await computeWllamaOpfsKey(shard1Url);
    const key2 = await computeWllamaOpfsKey(shard2Url);

    // Case 1: Only non-contiguous partial bytes (contiguous: 0) -> must NOT claim resumable bytes!
    const nonContigFiles: Record<string, { size: number; text?: string }> = {
      [key1]: { size: 200 * 1024 * 1024 },
      [`__metadata____partial__${key1}`]: {
        size: 128,
        text: JSON.stringify({ originalURL: shard1Url, originalSize: 420 * 1024 * 1024, contiguous: 0 }),
      },
    };
    const makeOpfsNav = (files: Record<string, { size: number; text?: string }>) => ({
      storage: {
        getDirectory: async () =>
          ({
            getDirectoryHandle: async () => ({
              getFileHandle: async (name: string) => {
                const entry = files[name];
                if (!entry) throw new Error('NotFoundError');
                return {
                  getFile: async () => ({
                    size: entry.size,
                    text: async () => entry.text ?? '',
                  }),
                };
              },
            }),
          }) as any,
      },
    });

    const nonContigInfo = await probePartialDownloadBytes('2B', makeOpfsNav(nonContigFiles));
    expect(nonContigInfo.hasPartial).toBe(false);
    expect(nonContigInfo.resumableBytes).toBe(0);
    expect(nonContigInfo.physicalBytes).toBe(200 * 1024 * 1024);

    // Case 2: Shard 1 complete (420 MB) + Shard 2 has 300 MB on disk with 256 MB contiguous + strong ETag
    const mixedFiles: Record<string, { size: number; text?: string }> = {
      [key1]: { size: 420 * 1024 * 1024 },
      [`__metadata__${key1}`]: {
        size: 128,
        text: JSON.stringify({ originalURL: shard1Url, originalSize: 420 * 1024 * 1024 }),
      },
      [key2]: { size: 300 * 1024 * 1024 },
      [`__metadata____partial__${key2}`]: {
        size: 128,
        text: JSON.stringify({
          originalURL: shard2Url,
          originalSize: 420 * 1024 * 1024,
          etag: '"strong-etag-2"',
          contiguous: 256 * 1024 * 1024,
        }),
      },
    };
    const mixedInfo = await probePartialDownloadBytes('2B', makeOpfsNav(mixedFiles));
    expect(mixedInfo.hasPartial).toBe(true);
    expect(mixedInfo.resumableBytes).toBe((420 + 256) * 1024 * 1024);
    expect(mixedInfo.completeBytes).toBe(420 * 1024 * 1024);
    expect(mixedInfo.physicalBytes).toBe((420 + 300) * 1024 * 1024);

    // Case 3: Stale __metadata__ with missing/truncated shard file AND weak ETag (W/"...") must NOT count as resumable
    const corruptFiles: Record<string, { size: number; text?: string }> = {
      // Shard 1 file is truncated (100 MB != 420 MB originalSize) -> wllama will discard it
      [key1]: { size: 100 * 1024 * 1024 },
      [`__metadata__${key1}`]: {
        size: 128,
        text: JSON.stringify({ originalURL: shard1Url, originalSize: 420 * 1024 * 1024 }),
      },
      // Shard 2 has a weak ETag (e.g. corporate antivirus/proxy) -> wllama cannot resume it
      [key2]: { size: 256 * 1024 * 1024 },
      [`__metadata____partial__${key2}`]: {
        size: 128,
        text: JSON.stringify({
          originalURL: shard2Url,
          originalSize: 420 * 1024 * 1024,
          etag: 'W/"weak-proxy-etag"',
          contiguous: 256 * 1024 * 1024,
        }),
      },
    };
    const corruptInfo = await probePartialDownloadBytes('2B', makeOpfsNav(corruptFiles));
    expect(corruptInfo.hasPartial).toBe(false);
    expect(corruptInfo.resumableBytes).toBe(0);
    expect(corruptInfo.physicalBytes).toBe((100 + 256) * 1024 * 1024);

    // Case 4: Single-stream fallback omits `contiguous` -> wllama resumes from file.size when ETag is strong
    const singleStreamFiles: Record<string, { size: number; text?: string }> = {
      [key1]: { size: 180 * 1024 * 1024 },
      [`__metadata____partial__${key1}`]: {
        size: 128,
        text: JSON.stringify({
          originalURL: shard1Url,
          originalSize: 420 * 1024 * 1024,
          etag: '"strong-single-stream"',
        }),
      },
    };
    const singleInfo = await probePartialDownloadBytes('2B', makeOpfsNav(singleStreamFiles));
    expect(singleInfo.hasPartial).toBe(true);
    expect(singleInfo.resumableBytes).toBe(180 * 1024 * 1024);
  });

  it('serializes model file access with shared/exclusive modes, waiting callback, AbortSignal, and ifAvailable fast-fail', async () => {
    const controller = new AbortController();
    const requestMock = vi.fn(async (_name: string, opts: any, cb: any) => {
      if (opts?.ifAvailable) return cb(null);
      return cb({ name: _name });
    });

    // Without Web Locks the task just runs
    const plainResult = await withModelFileLock(
      'second-opfs-model-io',
      async () => 'plain-ok',
      { nav: { userAgent: UBUNTU_CHROME_UA } }
    );
    expect(plainResult).toBe('plain-ok');

    // Forwards AbortSignal + shared mode + invokes onWaitingForLock when initially busy
    const winNav = {
      userAgent: UBUNTU_CHROME_UA,
      locks: { request: requestMock },
    };
    const onWaiting = vi.fn();
    const winResult = await withModelFileLock('second-opfs-model-io', async () => 'win-ok', {
      mode: 'shared',
      signal: controller.signal,
      onWaitingForLock: onWaiting,
      nav: winNav,
    });
    expect(winResult).toBe('win-ok');
    expect(onWaiting).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith(
      'second-opfs-model-io',
      { mode: 'shared', signal: controller.signal },
      expect.any(Function)
    );

    // ifAvailable fails fast when lock is busy
    await expect(
      withModelFileLock('second-opfs-model-io', async () => 'nope', {
        ifAvailable: true,
        nav: winNav,
      })
    ).rejects.toThrow(/Another Second window is currently downloading or deleting/i);

    // Already-aborted signal rejects immediately without acquiring lock
    controller.abort();
    await expect(
      withModelFileLock('second-opfs-model-io', async () => 'nope', {
        signal: controller.signal,
        nav: winNav,
      })
    ).rejects.toThrow(/aborted/i);
  });

  it('acquires Screen Wake Lock, avoids redundant overwrite while held, re-acquires after release on visibilitychange, and cleans up', async () => {
    const releaseSpy = vi.fn(async () => {});
    const sentinel = { released: false, release: releaseSpy };
    const requestSpy = vi.fn(async () => sentinel);
    const listeners: Record<string, Array<() => void>> = {};
    const origDoc = (globalThis as any).document;
    (globalThis as any).document = {
      visibilityState: 'visible',
      addEventListener: vi.fn((ev: string, fn: () => void) => {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
      }),
      removeEventListener: vi.fn((ev: string, fn: () => void) => {
        listeners[ev] = (listeners[ev] ?? []).filter((f) => f !== fn);
      }),
    };
    try {
      const cleanup = await acquireWakeLockBestEffort({ wakeLock: { request: requestSpy } });
      expect(requestSpy).toHaveBeenCalledTimes(1);

      // While sentinel is still active (released === false), visibilitychange does NOT leak a duplicate sentinel
      for (const fn of listeners.visibilitychange ?? []) fn();
      await Promise.resolve();
      expect(requestSpy).toHaveBeenCalledTimes(1);

      // Once Chromium releases the sentinel on tab switch, returning to visible re-acquires it
      sentinel.released = true;
      for (const fn of listeners.visibilitychange ?? []) fn();
      await Promise.resolve();
      expect(requestSpy).toHaveBeenCalledTimes(2);

      cleanup();
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect((listeners.visibilitychange ?? []).length).toBe(0);
    } finally {
      (globalThis as any).document = origDoc;
    }
  });

  it('requests persistent storage best-effort', async () => {
    const persist = vi.fn(async () => true);
    const persisted = vi.fn(async () => false);
    expect(await requestPersistentStorageBestEffort({ storage: { persist, persisted } })).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('formats common Windows errors including Modern Standby drops and Edge Enhanced Security', () => {
    expect(formatFriendlyError('QuotaExceededError: Cannot write past 1024', 'download').suggest08B).toBe(true);
    expect(formatFriendlyError('NoModificationAllowedError', 'delete').message).not.toMatch(/Windows/);
    expect(formatFriendlyError('TypeError: Failed to fetch', 'download').message).not.toMatch(/Windows/);
    const restoreNav = stubNavigatorProps({ userAgent: WIN_CHROME_131_FROZEN_UA });
    try {
      expect(formatFriendlyError('NoModificationAllowedError', 'delete').message).toMatch(/Windows Defender/i);
      expect(formatFriendlyError('TypeError: Failed to fetch', 'download').message).toMatch(/antivirus|firewall/i);
    } finally {
      restoreNav();
    }
    expect(formatFriendlyError('net::ERR_NETWORK_CHANGED', 'download').message).toMatch(/resume/i);
    expect(formatFriendlyError('Failed to fetch https://x/y.gguf: HTTP 404', 'download').message).toMatch(/HTTP 404/);
    expect(formatFriendlyError('Failed to fetch https://x/y.gguf: HTTP 403', 'download').message).toMatch(/connection/i);
    expect(formatFriendlyError('Incomplete download: 500 of 1000 bytes', 'download').message).toMatch(/resume/i);
    expect(formatFriendlyError('WebAssembly.CompileError: relaxed simd', 'load').message).toMatch(/Relaxed SIMD/);
    expect(formatFriendlyError('DXGI_ERROR_DEVICE_REMOVED during WebGPU', 'generate').suggestCpuFallback).toBe(true);
    expect(formatFriendlyError('RangeError: Invalid typed array length', 'generate').suggest08B).toBe(true);
  });

  it('keeps Linux manifest shortcuts unchanged while setting non-conflicting Chrome+Edge Windows shortcuts and min Chrome version', () => {
    const manifestPath = path.resolve(__dirname, '../manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    expect(manifest.minimum_chrome_version).toBe('114');
    expect(manifest.commands._execute_action.suggested_key.default).toBe('Alt+Shift+S');
    expect(manifest.commands._execute_action.suggested_key.windows).toBe('Ctrl+Shift+2');
    expect(manifest.commands['explain-move'].suggested_key.default).toBe('Alt+Shift+E');
    expect(manifest.commands['explain-move'].suggested_key.windows).toBe('Ctrl+Shift+9');
  });
});

describe('Windows Hardware Probing & Thread Scaling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('caps Windows hybrid CPU threads conservatively while preserving Linux thread counts', () => {
    expect(computeOptimalThreads(16, { isWindows: false })).toBe(12);
    expect(computeOptimalThreads(16, { isWindows: true, is32BitWindows: false })).toBe(8);
    expect(computeOptimalThreads(8, { isWindows: true, is32BitWindows: true })).toBe(2);
    expect(computeOptimalThreads(8, { isWindows: false })).toBe(4);
  });

  it('rejects broken Windows D3D12 adapters, destroys late-resolved devices on timeout, and does not permanently cache transient timeouts', async () => {
    const destroy = vi.fn();
    const lateDestroy = vi.fn();
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    // Real unmocked WebAssembly.validate() must validate WINDOWS_WASM_RELAXED_SIMD_PROBE on V8!

    // 1. Synchronous requestDevice rejection
    const restoreFail = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          // Chrome 114-126 fallback via async requestAdapterInfo() when adapter.info is absent
          requestAdapterInfo: vi.fn(async () => ({
            vendor: 'nvidia',
            architecture: 'ampere',
            description: '',
          })),
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 1024,
            maxComputeWorkgroupStorageSize: 32768,
          },
          requestDevice: vi.fn(async () => {
            throw new Error('D3D12 device creation failed');
          }),
        })),
      },
    });
    try {
      const hwFail = await checkHardwareCapabilities();
      expect(hwFail.isWindows).toBe(true);
      expect(hwFail.adapterInfo).toBe('nvidia ampere');
      expect(hwFail.webGpuSupported).toBe(false);
      expect(hwFail.webGpuProbeFailedReason).toMatch(/device initialization failed/i);
    } finally {
      restoreFail();
    }

    // 2. Actual 4s timeout + late-resolved GPUDevice must be destroyed AND transientFailure must prevent permanent caching
    let resolveLateDevice!: (dev: any) => void;
    let probeCall = 0;
    const sharedGpu = {
      requestAdapter: vi.fn(async () => ({
        info: { vendor: 'nvidia', architecture: 'ampere', description: '' },
        limits: {
          maxBufferSize: 1024 * 1024 * 1024,
          maxStorageBufferBindingSize: 512 * 1024 * 1024,
          maxComputeInvocationsPerWorkgroup: 1024,
          maxComputeWorkgroupStorageSize: 32768,
        },
        requestDevice: vi.fn(() => {
          probeCall++;
          if (probeCall === 1) {
            return new Promise((resolve) => {
              resolveLateDevice = resolve;
            });
          }
          return Promise.resolve({ destroy });
        }),
      })),
    };
    const restoreTimeout = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: sharedGpu,
    });
    try {
      vi.useFakeTimers();
      const timedOutPromise = checkHardwareCapabilities();
      await vi.advanceTimersByTimeAsync(4100);
      const hwTimeout = await timedOutPromise;
      expect(hwTimeout.webGpuSupported).toBe(false);
      expect(hwTimeout.webGpuProbeFailedReason).toMatch(/timed out/i);

      // Now the hung driver finally resolves late -> late GPUDevice MUST be destroyed
      resolveLateDevice({ destroy: lateDestroy });
      await Promise.resolve();
      await Promise.resolve();
      expect(lateDestroy).toHaveBeenCalledTimes(1);

      vi.useRealTimers();

      // Re-probing with the EXACT SAME navigator.gpu object must NOT return the stale cached timeout!
      const hwRecovered = await checkHardwareCapabilities();
      expect(hwRecovered.relaxedSimdSupported).toBe(true);
      expect(hwRecovered.webGpuSupported).toBe(true);
      expect(destroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      restoreTimeout();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it('detects Intel iGPU with empty description and disables WebGPU on 32-bit Windows Chrome (frozen Win64 UA)', async () => {
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    // Real unmocked WebAssembly.validate() must validate WINDOWS_WASM_RELAXED_SIMD_PROBE on V8!

    // 32-bit Chrome on 64-bit Windows with frozen Win64 UA + empty description + high-VRAM discrete GPU
    const restore32 = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '32', wow64: true }),
      },
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'intel', architecture: 'gen-9', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 256,
            maxComputeWorkgroupStorageSize: 16384,
          },
          requestDevice: vi.fn(async () => ({ destroy: vi.fn() })),
        })),
      },
    });
    try {
      const hw = await checkHardwareCapabilities();
      expect(hw.isWindows).toBe(true);
      expect(hw.is32BitWindows).toBe(true);
      expect(hw.isWindowsIntegratedGpu).toBe(true);
      expect(hw.isWeakDevice).toBe(true);
      expect(hw.webGpuSupported).toBe(false);
      expect(hw.webGpuProbeFailedReason).toMatch(/32-bit/i);
    } finally {
      restore32();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it('does not call requestDevice or add Windows fields in Firefox on Linux', async () => {
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    const requestDevice = vi.fn(async () => ({ destroy: vi.fn() }));
    const restore = stubNavigatorProps({
      userAgent: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0',
      platform: 'Linux x86_64',
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'nvidia', architecture: 'ampere', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeWorkgroupStorageSize: 32768,
          },
          requestDevice,
        })),
      },
    });
    try {
      vi.spyOn(WebAssembly, 'validate').mockReturnValueOnce(true);
      const hw = await checkHardwareCapabilities();
      expect(hw.webGpuSupported).toBe(true);
      expect(hw.isWindows).toBeUndefined();
      expect(hw.maxComputeWorkgroupStorageSize).toBeUndefined();
      expect(requestDevice).not.toHaveBeenCalled();
    } finally {
      restore();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });
});

describe('Windows ModelRunner TDR, Watchdogs, Recovery, and OPFS Locking', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes TDR-safe WebGPU params on Windows Intel iGPU with empty description', async () => {
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    // Real unmocked WebAssembly.validate() must validate WINDOWS_WASM_RELAXED_SIMD_PROBE on V8!
    const restore = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      hardwareConcurrency: 12,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'intel', architecture: 'gen-12lp', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 512,
            maxComputeWorkgroupStorageSize: 16384,
          },
          requestDevice: vi.fn(async () => ({ destroy: vi.fn() })),
        })),
      },
    });

    const loadModelFromUrl = vi.fn(async (_url: string, _opts: any) => {});
    const mockWllama = {
      unloadModel: vi.fn(async () => {}),
      loadModelFromUrl,
    };
    const runner = new ModelRunner(mockWllama, { windowsTeardownSettleMs: 0 });
    try {
      await runner.loadModel('2B');
      expect(loadModelFromUrl).toHaveBeenCalledTimes(1);
      const opts = loadModelFromUrl.mock.calls[0]?.[1];
      expect(opts.connections).toBe(2);
      expect(opts.n_batch).toBe(256);
      expect(opts.n_ubatch).toBe(128);
      expect(opts.token_embd_on_gpu).toBe(false);
      expect(opts.flash_attn).toBe(false);
    } finally {
      restore();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it('does NOT disable WebGPU or retry downloads when QuotaExceededError occurs during download on Windows WebGPU', async () => {
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    // Real unmocked WebAssembly.validate() must validate WINDOWS_WASM_RELAXED_SIMD_PROBE on V8!
    const restore = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'nvidia', architecture: 'turing', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 1024,
            maxComputeWorkgroupStorageSize: 32768,
          },
          requestDevice: vi.fn(async () => ({ destroy: vi.fn() })),
        })),
      },
    });

    const fallbackCb = vi.fn();
    const quotaErr = new Error('Cannot write past 500000 bytes, the storage is full');
    quotaErr.name = 'QuotaExceededError';
    const loadModelFromUrl = vi.fn(async () => {
      throw quotaErr;
    });
    const mockWllama = {
      unloadModel: vi.fn(async () => {}),
      loadModel: vi.fn(async () => {}),
      loadModelFromUrl,
    };

    const runner = new ModelRunner(mockWllama, { windowsTeardownSettleMs: 0 });
    runner.setWebGpuFallbackCallback(fallbackCb);
    try {
      await expect(runner.loadModel('2B')).rejects.toThrow(/storage is full/);
      expect(loadModelFromUrl).toHaveBeenCalledTimes(1);
      expect(fallbackCb).not.toHaveBeenCalled();
    } finally {
      restore();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it.each(GPU_PCS)('falls back to CPU and invokes callback when WebGPU init times out (%s)', async (_name, pc) => {
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    // Real unmocked WebAssembly.validate() must validate WINDOWS_WASM_RELAXED_SIMD_PROBE on V8!
    const restore = stubNavigatorProps({
      ...pc,
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'nvidia', architecture: 'turing', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 1024,
            maxComputeWorkgroupStorageSize: 32768,
          },
          requestDevice: vi.fn(async () => ({ destroy: vi.fn() })),
        })),
      },
    });

    const fallbackCb = vi.fn();
    let callCount = 0;
    const mockWllama: any = {
      unloadModel: vi.fn(async () => {}),
      loadModel: vi.fn(async (_blobs: any, params: any) => {
        callCount++;
        if (params.n_gpu_layers > 0) {
          await new Promise(() => {});
        }
      }),
      loadModelFromUrl: vi.fn(async function (this: any, _url: string, opts: any) {
        return this.loadModel([new Blob([new Uint8Array(64)])], opts);
      }),
    };

    const runner = new ModelRunner(mockWllama, {
      gpuLoadTimeoutMs: 40,
      windowsTeardownSettleMs: 0,
    });
    runner.setWebGpuFallbackCallback(fallbackCb);
    try {
      await runner.loadModel('2B');
      expect(callCount).toBe(2);
      expect(runner.getRuntimeInfo().backend).toBe('cpu');
      expect(fallbackCb).toHaveBeenCalledTimes(1);
      expect(fallbackCb.mock.calls[0][0].reason).toMatch(/timed out after 1s/i);
    } finally {
      restore();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it.each(GPU_PCS)('recovers via CPU fallback when WebGPU stalls before first token (%s)', async (_name, pc) => {
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    // Real unmocked WebAssembly.validate() must validate WINDOWS_WASM_RELAXED_SIMD_PROBE on V8!
    const restore = stubNavigatorProps({
      ...pc,
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'nvidia', architecture: 'turing', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 1024,
            maxComputeWorkgroupStorageSize: 32768,
          },
          requestDevice: vi.fn(async () => ({ destroy: vi.fn() })),
        })),
      },
    });

    const fallbackCb = vi.fn();
    let gpuLoaded = false;
    const mockWllama = {
      unloadModel: vi.fn(async () => {}),
      loadModelFromUrl: vi.fn(async (_url: string, opts: any) => {
        gpuLoaded = opts.n_gpu_layers > 0;
      }),
      createCompletion: vi.fn(async ({ onData }: any) => {
        if (gpuLoaded) {
          await new Promise(() => {});
        }
        onData({ choices: [{ text: 'Solid central move.' }] });
      }),
    };

    const runner = new ModelRunner(mockWllama, {
      gpuFirstTokenTimeoutMs: 40,
      windowsTeardownSettleMs: 0,
    });
    runner.setWebGpuFallbackCallback(fallbackCb);
    try {
      await runner.loadModel('2B');
      expect(runner.getRuntimeInfo().backend).toBe('webgpu');
      const res = await runner.generate('<|im_start|>assistant\n', () => {});
      expect(res.text).toBe('Solid central move.');
      expect(runner.getRuntimeInfo().backend).toBe('cpu');
      expect(fallbackCb).toHaveBeenCalledTimes(1);
    } finally {
      restore();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it('tears down poisoned WebGPU worker on mid-stream DXGI device loss so next reload uses CPU', async () => {
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    // Real unmocked WebAssembly.validate() must validate WINDOWS_WASM_RELAXED_SIMD_PROBE on V8!
    const restore = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'nvidia', architecture: 'turing', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 1024,
            maxComputeWorkgroupStorageSize: 32768,
          },
          requestDevice: vi.fn(async () => ({ destroy: vi.fn() })),
        })),
      },
    });

    const fallbackCb = vi.fn();
    let gpuLoaded = false;
    const mockWllama = {
      unloadModel: vi.fn(async () => {}),
      loadModelFromUrl: vi.fn(async (_url: string, opts: any) => {
        gpuLoaded = opts.n_gpu_layers > 0;
      }),
      createCompletion: vi.fn(async ({ onData }: any) => {
        if (gpuLoaded) {
          onData({ choices: [{ text: 'Partial ' }] });
          throw new Error('DXGI_ERROR_DEVICE_REMOVED: GPU device lost');
        }
        onData({ choices: [{ text: 'Recovered on CPU.' }] });
      }),
    };

    const runner = new ModelRunner(mockWllama, { windowsTeardownSettleMs: 0 });
    runner.setWebGpuFallbackCallback(fallbackCb);
    try {
      await runner.loadModel('2B');
      expect(runner.isModelLoaded()).toBe(true);
      await expect(runner.generate('<|im_start|>assistant\n', () => {})).rejects.toThrow(
        /DXGI_ERROR_DEVICE_REMOVED/
      );
      // Critical: poisoned WebGPU runtime MUST be unloaded, error clearly tagged as WebGPU (not OOM)
      expect(runner.isModelLoaded()).toBe(false);
      expect(fallbackCb).toHaveBeenCalledTimes(1);

      await runner.loadModel('2B');
      expect(runner.getRuntimeInfo().backend).toBe('cpu');
      const retryRes = await runner.generate('<|im_start|>assistant\n', () => {});
      expect(retryRes.text).toBe('Recovered on CPU.');
    } finally {
      restore();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it('recovers from mid-stream inter-token stall, classifies RuntimeError GPU crash as WebGPU (not OOM), and unblocks wedged workers', async () => {
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    // Real unmocked WebAssembly.validate() must validate WINDOWS_WASM_RELAXED_SIMD_PROBE on V8!
    const restore = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'nvidia', architecture: 'ampere', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 1024,
            maxComputeWorkgroupStorageSize: 32768,
          },
          requestDevice: vi.fn(async () => ({ destroy: vi.fn() })),
        })),
      },
    });

    const fallbackCb = vi.fn();
    let mode: 'stall' | 'runtime-abort' | 'wedged' | 'ok' = 'stall';
    const exitSpy = vi.fn(async () => {});
    const mockWllama: any = {
      exit: exitSpy,
      loadModelFromUrl: vi.fn(async () => {}),
      createCompletion: vi.fn(async ({ onData }: any) => {
        if (mode === 'stall') {
          onData({ choices: [{ text: 'First token ' }] });
          await new Promise(() => {}); // hangs forever after first token
        } else if (mode === 'runtime-abort') {
          onData({ choices: [{ text: 'Partial ' }] });
          const err = new Error('(ABORT)');
          err.name = 'WllamaRuntimeError';
          throw err;
        } else if (mode === 'wedged') {
          // Ignores abortSignal completely (simulates wedged D3D12 worker)
          await new Promise(() => {});
        } else {
          onData({ choices: [{ text: 'Clean CPU recovery.' }] });
        }
      }),
      modelManager: { clear: vi.fn(async () => {}) },
    };

    const runner = new ModelRunner(mockWllama, {
      gpuFirstTokenTimeoutMs: 500,
      gpuStallTimeoutMs: 35,
      wedgedWaitTimeoutMs: 35,
      windowsTeardownSettleMs: 0,
    });
    runner.setWebGpuFallbackCallback(fallbackCb);
    try {
      // 1. Mid-stream stall watchdog fires after first token and tears down WebGPU
      await runner.loadModel('2B');
      await expect(runner.generate('<|im_start|>assistant\n', () => {})).rejects.toThrow(
        /WebGPU error during generation.*stalled/i
      );
      expect(runner.isModelLoaded()).toBe(false);
      expect(fallbackCb).toHaveBeenCalledTimes(1);

      // 2. Mid-stream WllamaRuntimeError '(ABORT)' on Windows WebGPU must be formatted as GPU fallback, NOT OOM
      runner.setWebGpuEnabled(true);
      await runner.loadModel('2B');
      mode = 'runtime-abort';
      let caughtMsg = '';
      try {
        await runner.generate('<|im_start|>assistant\n', () => {});
      } catch (e: any) {
        caughtMsg = String(e?.message || e);
      }
      expect(caughtMsg).toMatch(/WebGPU error during generation/i);
      const formatted = formatFriendlyError(caughtMsg, 'generate');
      expect(formatted.suggestCpuFallback).toBe(true);
      expect(formatted.suggest08B).toBeUndefined();

      // 3. Wedged worker with real Wllama loaded/exit semantics must cleanly recover on BOTH
      // stop()-then-generate() AND overlapping generate()-preempts-wedged-generate(), plus deleteModelCache()
      let realLoaded = false;
      const realMockWllama: any = {
        exit: vi.fn(async () => {
          realLoaded = false;
        }),
        loadModelFromUrl: vi.fn(async () => {
          realLoaded = true;
        }),
        createCompletion: vi.fn(async ({ onData }: any) => {
          if (!realLoaded) {
            throw new Error('WllamaError: loadModel() is not yet called');
          }
          if (mode === 'wedged') {
            await new Promise(() => {});
          }
          onData({ choices: [{ text: 'Clean CPU recovery.' }] });
        }),
        modelManager: { clear: vi.fn(async () => {}) },
      };
      const realRunner = new ModelRunner(realMockWllama, {
        gpuFirstTokenTimeoutMs: 500,
        gpuStallTimeoutMs: 35,
        wedgedWaitTimeoutMs: 35,
        windowsTeardownSettleMs: 0,
      });
      await realRunner.loadModel('2B');
      mode = 'wedged';
      const wedgedGen = realRunner.generate('<|im_start|>assistant\n', () => {});
      void wedgedGen.catch(() => {});
      await new Promise((r) => setTimeout(r, 10));
      // Overlapping generate() preempts wedged GPU generation: must NOT crash on unloaded runtime
      mode = 'ok';
      const recovered = await realRunner.generate('<|im_start|>assistant\n', () => {});
      expect(recovered.text).toBe('Clean CPU recovery.');
      expect(realRunner.getRuntimeInfo().backend).toBe('cpu');

      // deleteModelCache() while an active generation AND in-flight loadModel() are wedged
      realRunner.setWebGpuEnabled(true);
      await realRunner.loadModel('2B');
      mode = 'wedged';
      const wedgedGen2 = realRunner.generate('<|im_start|>assistant\n', () => {});
      void wedgedGen2.catch(() => {});
      await new Promise((r) => setTimeout(r, 10));
      await realRunner.deleteModelCache();
      expect(realMockWllama.modelManager.clear).toHaveBeenCalled();
    } finally {
      restore();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it('uses shared OPFS lock for knownCached Windows loads, cancels stalled HEAD immediately, and avoids self-lock in deleteModelCache()', async () => {
    const lockCalls: Array<{ name: string; opts: any }> = [];
    const heldLocks = new Set<string>();
    const restoreWin = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      locks: {
        request: vi.fn(async (name: string, opts: any, cb: any) => {
          lockCalls.push({ name, opts });
          if (opts?.ifAvailable) {
            if (heldLocks.has(name)) return cb(null);
            heldLocks.add(name);
            try {
              return await cb({ name });
            } finally {
              heldLocks.delete(name);
            }
          }
          heldLocks.add(name);
          try {
            return await cb({ name });
          } finally {
            heldLocks.delete(name);
          }
        }),
      },
    });
    try {
      // 1. knownCached: true uses 'shared' OPFS Web Lock
      const cachedMock = {
        exit: vi.fn(async () => {}),
        loadModelFromUrl: vi.fn(async () => {}),
        modelManager: { clear: vi.fn(async () => {}) },
      };
      const cachedRunner = new ModelRunner(cachedMock, { windowsTeardownSettleMs: 0 });
      await cachedRunner.loadModel('2B', undefined, { knownCached: true });
      expect(
        lockCalls.some((c) => c.name === 'second-opfs-model-io' && c.opts?.mode === 'shared')
      ).toBe(true);

      // 2. Stalled HEAD request (loadModelFromUrl ignores AbortSignal) cancels immediately on abortLoad()
      //    AND deleteModelCache() cleanly acquires 'second-opfs-model-io' without self-locking!
      const stalledHeadMock = {
        exit: vi.fn(async () => {}),
        loadModelFromUrl: vi.fn(async () => new Promise(() => {})),
        modelManager: { clear: vi.fn(async () => {}) },
      };
      const stalledRunner = new ModelRunner(stalledHeadMock, {
        wedgedWaitTimeoutMs: 30,
        windowsTeardownSettleMs: 0,
      });
      const pendingLoad = stalledRunner.loadModel('2B');
      void pendingLoad.catch(() => {});
      await new Promise((r) => setTimeout(r, 15));
      await stalledRunner.deleteModelCache();
      expect(stalledHeadMock.modelManager.clear).toHaveBeenCalledTimes(1);
    } finally {
      restoreWin();
    }
  });

  it('tracks reachedModelInit across reused wllama instances and preserves Linux v4 exit() teardown on model switches', async () => {
    // 1. Linux wllama v4-shaped instance (has exit(), NO unloadModel()) MUST call exit() when switching models
    const restoreLinux = stubNavigatorProps({
      userAgent: UBUNTU_CHROME_UA,
      userAgentData: { platform: 'Linux' },
    });
    try {
      const exitSpy = vi.fn(async () => {});
      const linuxV4Mock = {
        exit: exitSpy,
        loadModelFromUrl: vi.fn(async () => {}),
      };
      const linuxRunner = new ModelRunner(linuxV4Mock);
      await linuxRunner.loadModel('2B');
      exitSpy.mockClear();
      await linuxRunner.loadModel('0.8B');
      expect(exitSpy).toHaveBeenCalledTimes(1);
    } finally {
      restoreLinux();
    }

    // 2. Reused instance on Windows still falls back to CPU on a second loadModel() failure inside loadModel()
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    // Real unmocked WebAssembly.validate() must validate WINDOWS_WASM_RELAXED_SIMD_PROBE on V8!
    const restoreWin = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'nvidia', architecture: 'ampere', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 1024,
            maxComputeWorkgroupStorageSize: 32768,
          },
          requestDevice: vi.fn(async () => ({ destroy: vi.fn() })),
        })),
      },
    });
    try {
      let shouldFailGpu = false;
      const reusedMock: any = {
        exit: vi.fn(async () => {}),
        loadModel: vi.fn(async (_blobs: any, opts: any) => {
          if (shouldFailGpu && opts.n_gpu_layers > 0) {
            throw new Error('D3D12 shader compilation failed');
          }
        }),
        loadModelFromUrl: vi.fn(async function (this: any, _url: string, opts: any) {
          return this.loadModel([new Blob([new Uint8Array(64)])], opts);
        }),
      };
      const runner = new ModelRunner(reusedMock, { windowsTeardownSettleMs: 0 });
      await runner.loadModel('2B');
      expect(runner.getRuntimeInfo().backend).toBe('webgpu');

      // Second load on same reused instance fails inside loadModel() -> MUST still fall back to CPU
      shouldFailGpu = true;
      await runner.loadModel('0.8B');
      expect(runner.getRuntimeInfo().backend).toBe('cpu');
    } finally {
      restoreWin();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it('aborts hung Windows WebGPU init on Cancel, does not disable WebGPU on OPFS open() error, and terminates wedged GPU worker on Stop', async () => {
    const origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    const restoreWin = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      hardwareConcurrency: 8,
      deviceMemory: 8,
      gpu: {
        requestAdapter: vi.fn(async () => ({
          info: { vendor: 'nvidia', architecture: 'ampere', description: '' },
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxComputeInvocationsPerWorkgroup: 1024,
            maxComputeWorkgroupStorageSize: 32768,
          },
          requestDevice: vi.fn(async () => ({ destroy: vi.fn() })),
        })),
      },
    });
    try {
      // 1. Cancel during hung Windows WebGPU shader compilation aborts immediately (not waiting 25s)
      const hangMock: any = {
        exit: vi.fn(async () => {}),
        loadModel: vi.fn(async () => new Promise(() => {})),
        loadModelFromUrl: vi.fn(async function (this: any, _url: string, opts: any) {
          return this.loadModel([new Blob([new Uint8Array(64)])], opts);
        }),
      };
      const cancelRunner = new ModelRunner(hangMock, {
        gpuLoadTimeoutMs: 25_000,
        windowsTeardownSettleMs: 0,
      });
      const pendingLoad = cancelRunner.loadModel('2B');
      setTimeout(() => cancelRunner.abortLoad(), 20);
      await expect(pendingLoad).rejects.toThrow(/aborted/i);

      // 2. OPFS open() read error BEFORE origLoadModel must NOT blame/disable WebGPU
      const fallbackCb = vi.fn();
      const opfsErrMock: any = {
        exit: vi.fn(async () => {}),
        loadModel: vi.fn(async () => {}),
        loadModelFromUrl: vi.fn(async function (this: any, _url: string, opts: any) {
          return this.loadModel(
            {
              url: 'https://example.com/a.gguf',
              open: async () => {
                throw new Error('NotReadableError: OPFS file busy');
              },
            },
            opts
          );
        }),
      };
      const opfsRunner = new ModelRunner(opfsErrMock, { windowsTeardownSettleMs: 0 });
      opfsRunner.setWebGpuFallbackCallback(fallbackCb);
      await expect(opfsRunner.loadModel('2B')).rejects.toThrow(/NotReadableError/);
      expect(fallbackCb).not.toHaveBeenCalled();

      // 3. Clicking stop() on a wedged Windows WebGPU stream terminates worker within wedgedWaitTimeoutMs
      const exitSpy = vi.fn(async () => {});
      const wedgedStopMock: any = {
        exit: exitSpy,
        loadModelFromUrl: vi.fn(async () => {}),
        createCompletion: vi.fn(async () => new Promise(() => {})),
      };
      const stopRunner = new ModelRunner(wedgedStopMock, {
        gpuFirstTokenTimeoutMs: 10_000,
        wedgedWaitTimeoutMs: 30,
        windowsTeardownSettleMs: 0,
      });
      await stopRunner.loadModel('2B');
      const genPromise = stopRunner.generate('<|im_start|>assistant\n', () => {});
      setTimeout(() => stopRunner.stop(), 10);
      await expect(genPromise).rejects.toThrow(/aborted/i);
      expect(exitSpy).toHaveBeenCalled();
    } finally {
      restoreWin();
      if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
      else (WebAssembly as any).Suspending = origSuspending;
    }
  });

  it('uses MV3 CSP-safe static sync-handle Worker for Windows OPFS header patch and never falls into createWritable on lock exhaustion', async () => {
    expect(fs.existsSync(path.resolve(__dirname, '../public/opfs-header-patch-worker.js'))).toBe(true);
    const header = makeUnpatchedQwen35Header();
    const createWritableSpy = vi.fn();
    const workerUrls: string[] = [];

    let workerAttempts = 0;
    let workerMode: 'succeed-on-2' | 'always-locked' | 'timeout' = 'succeed-on-2';
    class MockOpfsWorker {
      onmessage: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      constructor(url: string) {
        workerUrls.push(String(url));
      }
      postMessage() {
        workerAttempts++;
        setTimeout(() => {
          if (workerMode === 'succeed-on-2' && workerAttempts >= 2) {
            this.onmessage?.({ data: { ok: true } });
          } else if (workerMode === 'timeout') {
            this.onmessage?.({
              data: { ok: false, name: 'Error', message: 'OPFS sync header patch timed out' },
            });
          } else {
            this.onmessage?.({
              data: { ok: false, name: 'NoModificationAllowedError', message: 'Locked by Defender' },
            });
          }
        }, 0);
      }
      terminate = vi.fn();
    }

    const origWorker = globalThis.Worker;
    (globalThis as any).Worker = MockOpfsWorker;
    const restore = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: { platform: 'Windows' },
      storage: {
        getDirectory: async () => ({
          getDirectoryHandle: async () => ({
            getFileHandle: async () => ({
              getFile: async () => new Blob([header.buffer as ArrayBuffer]),
              createWritable: createWritableSpy,
            }),
          }),
        }),
      },
    });
    try {
      const okStatus = await patchOpfsHeaderInPlace('https://example.com/a.gguf', 'key_a', [1, 1]);
      expect(okStatus).toBe('patched');
      expect(workerAttempts).toBe(2);
      expect(createWritableSpy).not.toHaveBeenCalled();
      expect(workerUrls.length).toBe(2);
      expect(workerUrls.every((u) => u.endsWith('opfs-header-patch-worker.js') && !u.startsWith('blob:'))).toBe(
        true
      );

      // Exhausted lock error must return 'unsupported' directly, NEVER calling createWritable(.crswap)
      workerAttempts = 0;
      workerMode = 'always-locked';
      const lockedStatus = await patchOpfsHeaderInPlace('https://example.com/a.gguf', 'key_a', [1, 1]);
      expect(lockedStatus).toBe('unsupported');
      expect(workerAttempts).toBe(3);
      expect(createWritableSpy).not.toHaveBeenCalled();

      // Worker timeout must ALSO return 'unsupported' directly, NEVER calling createWritable(.crswap)
      workerAttempts = 0;
      workerMode = 'timeout';
      const timedOutStatus = await patchOpfsHeaderInPlace('https://example.com/a.gguf', 'key_a', [1, 1]);
      expect(timedOutStatus).toBe('unsupported');
      expect(createWritableSpy).not.toHaveBeenCalled();
    } finally {
      restore();
      globalThis.Worker = origWorker;
    }
  });

  it('executes the real public/opfs-header-patch-worker.js script for success, short write, and lock cleanup', async () => {
    const workerSrc = fs.readFileSync(
      path.resolve(__dirname, '../public/opfs-header-patch-worker.js'),
      'utf-8'
    );
    const messages: any[] = [];
    const fakeSelf: any = {
      onmessage: null,
      postMessage: (msg: any) => messages.push(msg),
    };
    const writeSpy = vi.fn((buf: Uint8Array) => buf.byteLength);
    const flushSpy = vi.fn();
    const closeSpy = vi.fn();
    let openError: Error | null = null;
    const fakeNav = {
      storage: {
        getDirectory: async () => ({
          getDirectoryHandle: async () => ({
            getFileHandle: async () => ({
              createSyncAccessHandle: async () => {
                if (openError) throw openError;
                return { write: writeSpy, flush: flushSpy, close: closeSpy };
              },
            }),
          }),
        }),
      },
    };
    const runnerFn = new Function('self', 'navigator', workerSrc);
    runnerFn(fakeSelf, fakeNav);
    expect(typeof fakeSelf.onmessage).toBe('function');

    // 1. Happy path: writes 64 bytes at offset 0, flushes, closes, posts { ok: true }
    const bytes = new Uint8Array(64).fill(7);
    await fakeSelf.onmessage({ data: { key: 'shard1.gguf', headerBytes: bytes.buffer } });
    expect(writeSpy).toHaveBeenCalledWith(expect.any(Uint8Array), { at: 0 });
    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(messages[0]).toEqual({ ok: true });

    // 2. Short write posts QuotaExceededError and still closes handle
    writeSpy.mockReturnValueOnce(12);
    await fakeSelf.onmessage({ data: { key: 'shard1.gguf', headerBytes: new Uint8Array(64).buffer } });
    expect(messages[1]).toMatchObject({ ok: false, name: 'QuotaExceededError' });
    expect(closeSpy).toHaveBeenCalledTimes(2);

    // 3. Locked file surfaces NoModificationAllowedError cleanly
    openError = Object.assign(new Error('File is locked'), { name: 'NoModificationAllowedError' });
    await fakeSelf.onmessage({ data: { key: 'shard1.gguf', headerBytes: new Uint8Array(64).buffer } });
    expect(messages[2]).toMatchObject({ ok: false, name: 'NoModificationAllowedError' });
  });

  it('retries Windows OPFS cache deletion and still cleans CacheStorage on partial failure', async () => {
    const deleteCacheMock = vi.fn(async () => true);
    const origCaches = (globalThis as any).caches;
    (globalThis as any).caches = {
      keys: vi.fn(async () => ['wllama-cache-v1']),
      delete: deleteCacheMock,
    };

    const restore = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: { platform: 'Windows' },
    });
    try {
      let clearAttempts = 0;
      const mockWllama = {
        unloadModel: vi.fn(async () => {}),
        modelManager: {
          clear: vi.fn(async () => {
            clearAttempts++;
            if (clearAttempts < 3) {
              const err = new Error('File locked');
              err.name = 'NoModificationAllowedError';
              throw err;
            }
          }),
        },
      };
      const runner = new ModelRunner(mockWllama, {
        windowsTeardownSettleMs: 0,
        windowsOpfsRetryDelaysMs: [1, 1, 1],
      });
      await runner.deleteModelCache();
      expect(clearAttempts).toBe(3);

      const stuckWllama = {
        unloadModel: vi.fn(async () => {}),
        modelManager: {
          clear: vi.fn(async () => {
            const err = new Error('File permanently locked');
            err.name = 'NoModificationAllowedError';
            throw err;
          }),
        },
      };
      const stuckRunner = new ModelRunner(stuckWllama, {
        windowsTeardownSettleMs: 0,
        windowsOpfsRetryDelaysMs: [1, 1],
      });
      deleteCacheMock.mockClear();
      await expect(stuckRunner.deleteModelCache()).rejects.toThrow(/permanently locked/);
      expect(deleteCacheMock).toHaveBeenCalledWith('wllama-cache-v1');
    } finally {
      restore();
      (globalThis as any).caches = origCaches;
    }
  });

  it('detects 32-bit Windows asynchronously inside StockfishEngine.init() even with Chrome 131 frozen Win64 UA', async () => {
    const posted: string[] = [];
    class FakeWorker {
      private listeners = new Map<string, Array<(e: any) => void>>();
      addEventListener(type: string, cb: (e: any) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(cb);
        this.listeners.set(type, list);
      }
      removeEventListener() {}
      postMessage(msg: string) {
        posted.push(msg);
        if (msg === 'uci') {
          setTimeout(() => {
            for (const cb of this.listeners.get('message') ?? []) cb({ data: 'uciok' });
          }, 0);
        } else if (msg === 'isready') {
          setTimeout(() => {
            for (const cb of this.listeners.get('message') ?? []) cb({ data: 'readyok' });
          }, 0);
        }
      }
      terminate() {}
    }

    const origWorker = globalThis.Worker;
    const origCoi = (globalThis as any).crossOriginIsolated;
    (globalThis as any).Worker = FakeWorker;
    (globalThis as any).crossOriginIsolated = true;

    const restoreWin32Frozen = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '32', wow64: true }),
      },
      hardwareConcurrency: 8,
      deviceMemory: 8,
    });
    try {
      const sf = new StockfishEngine();
      await sf.init();
      expect(sf.isUsingMultiThread()).toBe(false);
      expect(posted).toContain('setoption name Hash value 16');
      sf.terminate();
    } finally {
      restoreWin32Frozen();
      globalThis.Worker = origWorker;
      (globalThis as any).crossOriginIsolated = origCoi;
    }
  });

  it('does not spawn an orphan Stockfish Worker if terminate() is called while detectWindows32Bit() is pending', async () => {
    let workerConstructed = 0;
    class CountingWorker {
      constructor() {
        workerConstructed++;
      }
      addEventListener() {}
      removeEventListener() {}
      postMessage() {}
      terminate() {}
    }
    const origWorker = globalThis.Worker;
    (globalThis as any).Worker = CountingWorker;

    let resolveHints!: (v: any) => void;
    const restore = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: () =>
          new Promise((resolve) => {
            resolveHints = resolve;
          }),
      },
    });
    try {
      const sf = new StockfishEngine();
      const initPromise = sf.init();
      sf.terminate();
      resolveHints({ bitness: '64', wow64: false });
      await expect(initPromise).rejects.toThrow(/terminated/i);
      expect(workerConstructed).toBe(0);
    } finally {
      restore();
      globalThis.Worker = origWorker;
    }
  });
});

describe('Slow but healthy Windows PCs (default timeouts)', () => {
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  let restoreNav: () => void = () => {};
  let origSuspending: unknown;

  function useWindowsPc(withGpu: boolean, extra: Record<string, unknown> = {}): void {
    origSuspending = (WebAssembly as any).Suspending;
    (WebAssembly as any).Suspending = function () {};
    restoreNav = stubNavigatorProps({
      userAgent: WIN_CHROME_131_FROZEN_UA,
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: async () => ({ bitness: '64', wow64: false }),
      },
      hardwareConcurrency: 4,
      deviceMemory: 8,
      gpu: withGpu
        ? {
            requestAdapter: async () => ({
              info: { vendor: 'nvidia', architecture: 'turing', description: '' },
              limits: {
                maxBufferSize: 1024 * 1024 * 1024,
                maxStorageBufferBindingSize: 512 * 1024 * 1024,
                maxComputeInvocationsPerWorkgroup: 1024,
                maxComputeWorkgroupStorageSize: 32768,
              },
              requestDevice: async () => ({ destroy: () => {} }),
            }),
          }
        : undefined,
      ...extra,
    });
  }

  // Like wllama: abort is only noticed once the running prompt batch returns.
  function makeSlowWllama(prefillMs: () => number, loadMs = 0): any {
    const mock: any = {
      exit: vi.fn(async () => {}),
      loadModel: vi.fn(async () => sleep(loadMs)),
      loadModelFromUrl: vi.fn((_url: string, opts: any) =>
        mock.loadModel([new Blob([new Uint8Array(64)])], opts)
      ),
      createCompletion: vi.fn(async ({ onData, abortSignal }: any) => {
        await sleep(prefillMs());
        if (abortSignal.aborted) throw new Error('Operation aborted');
        onData({ choices: [{ text: 'Fine move.' }] });
      }),
    };
    return mock;
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    restoreNav();
    if (origSuspending === undefined) delete (WebAssembly as any).Suspending;
    else (WebAssembly as any).Suspending = origSuspending;
  });

  for (const backend of ['webgpu', 'cpu'] as const) {
    it(`picking another move during a 6s prompt keeps the loaded ${backend} model`, async () => {
      useWindowsPc(backend === 'webgpu');
      vi.useFakeTimers();
      const mock = makeSlowWllama(() => 6_000);
      const runner = new ModelRunner(mock);
      const fallbackCb = vi.fn();
      runner.setWebGpuFallbackCallback(fallbackCb);
      const load = runner.loadModel('0.8B');
      await vi.advanceTimersByTimeAsync(1_000);
      await load;
      expect(runner.getRuntimeInfo().backend).toBe(backend);
      mock.exit.mockClear();

      const first = runner.generate('<|im_start|>assistant\n', () => {});
      void first.catch(() => {});
      await vi.advanceTimersByTimeAsync(500);
      const second = runner.generate('<|im_start|>assistant\n', () => {});
      await vi.advanceTimersByTimeAsync(20_000);

      expect((await second).text).toBe('Fine move.');
      await expect(first).rejects.toThrow(/aborted/i);
      expect(fallbackCb).not.toHaveBeenCalled();
      expect(mock.exit).not.toHaveBeenCalled();
      expect(mock.loadModelFromUrl).toHaveBeenCalledTimes(1);
      expect(runner.getRuntimeInfo().backend).toBe(backend);
    });
  }

  it('three quick move clicks never run two prompts at once', async () => {
    useWindowsPc(false);
    vi.useFakeTimers();
    let running = 0;
    let maxRunning = 0;
    const mock = makeSlowWllama(() => 6_000);
    const complete = mock.createCompletion;
    mock.createCompletion = async (opts: any) => {
      maxRunning = Math.max(maxRunning, ++running);
      try {
        return await complete(opts);
      } finally {
        running--;
      }
    };
    const runner = new ModelRunner(mock);
    const load = runner.loadModel('0.8B');
    await vi.advanceTimersByTimeAsync(1_000);
    await load;
    const results = [];
    for (let i = 0; i < 3; i++) {
      results.push(runner.generate('<|im_start|>assistant\n', () => {}).catch((e) => e));
      await vi.advanceTimersByTimeAsync(200);
    }
    await vi.advanceTimersByTimeAsync(20_000);
    expect(((await results[2]) as any).text).toBe('Fine move.');
    expect(maxRunning).toBe(1);
  });

  it('keeps WebGPU when a slow disk needs 40s to read the 0.8B model', async () => {
    useWindowsPc(true);
    vi.useFakeTimers();
    const mock = makeSlowWllama(() => 100, 40_000);
    const runner = new ModelRunner(mock);
    const load = runner.loadModel('0.8B');
    await vi.advanceTimersByTimeAsync(120_000);
    await load;
    expect(runner.getRuntimeInfo().backend).toBe('webgpu');
    expect(mock.loadModelFromUrl).toHaveBeenCalledTimes(1);
  });

  it('allows 45s of shader compilation for the first prompt, but only 30s for later ones', async () => {
    useWindowsPc(true);
    vi.useFakeTimers();
    let prefillMs = 45_000;
    const mock = makeSlowWllama(() => prefillMs);
    const runner = new ModelRunner(mock);
    const fallbackCb = vi.fn();
    runner.setWebGpuFallbackCallback(fallbackCb);
    const load = runner.loadModel('0.8B');
    await vi.advanceTimersByTimeAsync(1_000);
    await load;

    const first = runner.generate('<|im_start|>assistant\n', () => {});
    await vi.advanceTimersByTimeAsync(46_000);
    expect((await first).text).toBe('Fine move.');
    expect(fallbackCb).not.toHaveBeenCalled();

    const second = runner.generate('<|im_start|>assistant\n', () => {});
    await vi.advanceTimersByTimeAsync(29_000);
    expect(fallbackCb).not.toHaveBeenCalled();
    prefillMs = 100;
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await second).metrics.backend).toBe('cpu');
    expect(fallbackCb).toHaveBeenCalledTimes(1);
  });

  it('never starts the old model after a cancelled cached load continues in the background', async () => {
    useWindowsPc(false);
    const started: string[] = [];
    let releaseOld!: () => void;
    const oldGate = new Promise<void>((r) => (releaseOld = r));
    const make = (name: string, gate?: Promise<void>) => {
      const inst: any = {
        exit: vi.fn(async () => {}),
        loadModel: vi.fn(async () => {
          started.push(name);
        }),
        loadModelFromUrl: vi.fn(async (_url: string, opts: any) => {
          await gate; // wllama does not look at the signal while it lists cached files
          return inst.loadModel([new Blob([new Uint8Array(64)])], opts);
        }),
      };
      return inst;
    };
    const instances = [make('old', oldGate), make('new')];
    vi.spyOn(ModelRunner.prototype as any, 'createWllamaInstance').mockImplementation(() =>
      instances.shift()
    );
    const runner = new ModelRunner(undefined, { windowsTeardownSettleMs: 0 });
    const old = runner.loadModel('2B', undefined, { knownCached: true });
    void old.catch(() => {});
    await sleep(20);
    await runner.loadModel('0.8B', undefined, { knownCached: true });
    releaseOld();
    await sleep(20);
    expect(started).toEqual(['new']);
    await expect(old).rejects.toThrow(/aborted/i);
  });

  it('holds the model I/O lock until a cancelled download has closed its file', async () => {
    let held: Promise<unknown> = Promise.resolve();
    let busy = false;
    useWindowsPc(false, {
      locks: {
        request: async (_name: string, opts: any, cb: any) => {
          if (opts.ifAvailable && busy) return cb(null);
          while (busy) await held.catch(() => {});
          busy = true;
          const run = Promise.resolve(cb({})).finally(() => (busy = false));
          held = run;
          return run;
        },
      },
    });
    const events: string[] = [];
    let n = 0;
    const mock: any = {
      exit: async () => {},
      loadModelFromUrl: async (_url: string, opts: any) => {
        const id = ++n;
        events.push(`open${id}`);
        if (id === 1) {
          await new Promise<void>((r) => opts.signal.addEventListener('abort', () => r()));
          await sleep(60); // flush() on a slow disk
          events.push('close1');
          throw new Error('Aborted');
        }
      },
    };
    const runner = new ModelRunner(mock, { windowsTeardownSettleMs: 0 });
    const first = runner.loadModel('0.8B');
    void first.catch(() => {});
    await sleep(20);
    runner.cancelDownload();
    const t0 = Date.now();
    await expect(first).rejects.toThrow(/aborted/i);
    expect(Date.now() - t0).toBeLessThan(50); // Cancel still answers at once
    await runner.loadModel('0.8B');
    expect(events).toEqual(['open1', 'close1', 'open2']);
  });

  it('deletes the model after cancel, retry and delete while the first download still holds the lock', async () => {
    let holder: Promise<unknown> | null = null;
    useWindowsPc(false, {
      locks: {
        request: async (_name: string, opts: any, cb: any) => {
          if (opts.ifAvailable && holder) return cb(null);
          while (holder) {
            await Promise.race([
              holder.catch(() => {}),
              new Promise((_, reject) =>
                opts.signal?.addEventListener('abort', () => reject(new Error('AbortError')))
              ),
            ]);
          }
          const run = Promise.resolve(cb({})).finally(() => (holder = null));
          holder = run;
          return run;
        },
      },
    });
    const events: string[] = [];
    const mock: any = {
      exit: async () => {},
      loadModelFromUrl: async (_url: string, opts: any) => {
        events.push('open');
        await new Promise<void>((r) => opts.signal.addEventListener('abort', () => r()));
        await sleep(80); // flush() on a slow disk
        events.push('close');
        throw new Error('Aborted');
      },
      modelManager: { clear: async () => void events.push('clear') },
    };
    const runner = new ModelRunner(mock, { windowsTeardownSettleMs: 0 });
    const first = runner.loadModel('0.8B');
    void first.catch(() => {});
    await sleep(20);
    runner.cancelDownload();
    await expect(first).rejects.toThrow(/aborted/i);
    const retry = runner.loadModel('0.8B');
    void retry.catch(() => {});
    await sleep(10);
    await runner.deleteModelCache();
    expect(events).toEqual(['open', 'close', 'clear']);
  });
});
