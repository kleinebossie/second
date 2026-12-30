/**
 * Lightweight Model Metadata, Hardware Capability Probe & OPFS Cache Check.
 *
 * Intentionally has ZERO `@wllama/wllama` imports so the sidepanel can render
 * hardware status and download banners on startup without fetching/parsing the
 * 124 kB wllama runtime chunk on locked or non-Lichess tabs.
 */

import { MODEL_SHARDS, MODEL_SIZE_MB } from './modelShards.js';
import {
  detectWindows32Bit,
  isFirefox,
  isWindowsIntegratedGpu,
  isWindowsPlatform,
  withModelFileLock,
} from './platform.js';

export interface HardwareSupport {
  webGpuSupported: boolean;
  webAssemblySupported: boolean;
  jspiSupported?: boolean;
  relaxedSimdSupported?: boolean;
  adapterInfo?: string;
  maxBufferSize?: number;
  maxStorageBufferBindingSize?: number;
  maxComputeWorkgroupStorageSize?: number;
  deviceMemoryGB?: number;
  isWeakDevice: boolean;
  isWindows?: boolean;
  is32BitWindows?: boolean;
  isWindowsIntegratedGpu?: boolean;
  webGpuProbeFailedReason?: string;
  reason?: string;
}

export interface ModelConfig {
  name: string;
  approxSizeMB: number;
  url: string;
  shards: string[];
  /**
   * True ONLY for GGUF exports known to declare `qwen35.nextn_predict_layers > 0`
   * without shipping the corresponding `blk.<last>.nextn.*` tensors.
   * Future models with real MTP layers leave this false so OPFS weights are never mutated.
   */
  needsMtpHeaderPatch?: boolean;
  /**
   * 'qwen-chatml' uses raw formatted ChatML prefill (exact Second-1.0 fine-tune parity);
   * 'auto' delegates formatting to the GGUF's embedded tokenizer.chat_template via createChatCompletion.
   */
  chatFormat?: 'qwen-chatml' | 'auto';
  /** Optional model-specific context length (defaults to 1536). */
  nCtx?: number;
  /** Optional model-specific stop tokens (defaults to Qwen ChatML stop tokens for qwen-chatml). */
  stopTokens?: string[];
}

export const MODEL_CONFIGS = {
  '2B': {
    name: 'Second-1.2-2B',
    approxSizeMB: MODEL_SIZE_MB['2B'],
    url: MODEL_SHARDS['2B'][0],
    shards: [...MODEL_SHARDS['2B']],
    needsMtpHeaderPatch: true,
    chatFormat: 'qwen-chatml',
  } as ModelConfig,
  '0.8B': {
    name: 'Second-1.2-0.8B (Fast / Low Memory)',
    approxSizeMB: MODEL_SIZE_MB['0.8B'],
    url: MODEL_SHARDS['0.8B'][0],
    shards: [...MODEL_SHARDS['0.8B']],
    needsMtpHeaderPatch: true,
    chatFormat: 'qwen-chatml',
  } as ModelConfig,
};

export type ModelKey = keyof typeof MODEL_CONFIGS;

// The smallest module with a Relaxed SIMD instruction (i8x16.relaxed_swizzle), as in @wllama/wllama
const WASM_RELAXED_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 0,
  253, 15, 65, 0, 253, 15, 253, 128, 2, 11,
]);

const SOFTWARE_ADAPTER_RE =
  /swiftshader|llvmpipe|lavapipe|software|basic render|microsoft basic|warp/i;
const WINDOWS_VIRTUAL_ADAPTER_RE =
  /swiftshader|llvmpipe|lavapipe|software|basic render|microsoft basic|warp|vmware|virtualbox|parallels|citrix|remote desktop|rdpdd/i;

const textEncoder = new TextEncoder();

interface HardwareCacheEntry {
  gpu: unknown;
  wasm: unknown;
  threads: number;
  ua: string;
  uaPlatform: unknown;
  deviceMemory: unknown;
  promise: Promise<HardwareSupport>;
}

let cachedHardwareKey: HardwareCacheEntry | null = null;

/**
 * Checks browser hardware capabilities for WebGPU, JSPI, device memory, and WebAssembly.
 * Requests a high-performance adapter, rejects software fallback renderers (SwiftShader/llvmpipe),
 * and memoizes cleanly without caching transient adapter errors.
 */
export async function checkHardwareCapabilities(): Promise<HardwareSupport> {
  const gpuRef =
    typeof navigator !== 'undefined' && 'gpu' in navigator ? (navigator as any).gpu : undefined;
  const wasmRef = typeof WebAssembly === 'object' ? WebAssembly : undefined;
  const threads = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  const ua =
    typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
      ? navigator.userAgent
      : '';
  const uaPlatform =
    typeof navigator !== 'undefined' ? (navigator as any).userAgentData?.platform : undefined;
  const rawDeviceMemory =
    typeof navigator !== 'undefined' ? (navigator as any).deviceMemory : undefined;
  const deviceMemoryGB =
    typeof rawDeviceMemory === 'number' && Number.isFinite(rawDeviceMemory) && rawDeviceMemory > 0
      ? rawDeviceMemory
      : undefined;

  if (
    cachedHardwareKey &&
    cachedHardwareKey.gpu === gpuRef &&
    cachedHardwareKey.wasm === wasmRef &&
    cachedHardwareKey.threads === threads &&
    cachedHardwareKey.ua === ua &&
    cachedHardwareKey.uaPlatform === uaPlatform &&
    cachedHardwareKey.deviceMemory === deviceMemoryGB
  ) {
    return cachedHardwareKey.promise;
  }

  let transientFailure = false;
  const isWindows = isWindowsPlatform();
  const promise = (async (): Promise<HardwareSupport> => {
    const wasmSupported =
      typeof WebAssembly === 'object' && typeof WebAssembly.validate === 'function';
    const jspiSupported =
      wasmSupported && typeof (WebAssembly as any).Suspending === 'function';
    let relaxedSimdSupported = false;
    if (wasmSupported) {
      try {
        relaxedSimdSupported = WebAssembly.validate(WASM_RELAXED_SIMD_PROBE);
      } catch {
        relaxedSimdSupported = false;
      }
    }
    // In real browsers, wllama 4.0 WebGPU with setCompat(null) requires native JSPI + Relaxed SIMD
    const isBrowserUa = /Chrome|Chromium|Edg|Firefox|Safari/i.test(ua);
    const nativeCompatBlocksWebGpu = isBrowserUa && (!jspiSupported || !relaxedSimdSupported);
    // Chrome and Edge on Linux and macOS always use the CPU: WebGPU is not tested there yet
    const isWebGpuTested = isWindows || isFirefox() || !isBrowserUa;

    const is32BitWindows = isWindows ? await detectWindows32Bit() : false;

    let webGpuSupported = false;
    let adapterInfo: string | undefined;
    let maxBufferSize: number | undefined;
    let maxStorageBufferBindingSize: number | undefined;
    let maxComputeWorkgroupStorageSize: number | undefined;
    let windowsIntegratedGpu = false;
    let webGpuProbeFailedReason: string | undefined;
    let isWeakDevice = false;

    if (gpuRef && typeof gpuRef.requestAdapter === 'function' && isWebGpuTested && !nativeCompatBlocksWebGpu) {
      try {
        let adapter = await gpuRef.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) {
          adapter = await gpuRef.requestAdapter();
        }
        if (adapter) {
          let info =
            'info' in adapter && (adapter as any).info ? (adapter as any).info : undefined;
          if (
            !info &&
            isWindows &&
            typeof (adapter as any).requestAdapterInfo === 'function'
          ) {
            try {
              info = await (adapter as any).requestAdapterInfo();
            } catch {
              // ignore Chrome 114-126 requestAdapterInfo error
            }
          }
          if (info) {
            adapterInfo = `${info.vendor || ''} ${info.architecture || ''} ${info.description || ''}`.trim();
          }
          const adapterRe = isWindows ? WINDOWS_VIRTUAL_ADAPTER_RE : SOFTWARE_ADAPTER_RE;
          const isSoftwareAdapter = Boolean(
            (adapter as any).isFallbackAdapter === true ||
              info?.isFallbackAdapter === true ||
              (adapterInfo && adapterRe.test(adapterInfo))
          );
          maxBufferSize = adapter.limits?.maxBufferSize;
          maxStorageBufferBindingSize = adapter.limits?.maxStorageBufferBindingSize;
          maxComputeWorkgroupStorageSize = adapter.limits?.maxComputeWorkgroupStorageSize;
          const maxComputeInvocations = adapter.limits?.maxComputeInvocationsPerWorkgroup;

          const storageOk =
            maxStorageBufferBindingSize === undefined ||
            maxStorageBufferBindingSize >= 128 * 1024 * 1024;
          const computeOk =
            !isWindows ||
            ((maxComputeInvocations === undefined || maxComputeInvocations >= 256) &&
              (maxComputeWorkgroupStorageSize === undefined ||
                maxComputeWorkgroupStorageSize >= 16384));

          if (isWindows) {
            windowsIntegratedGpu = isWindowsIntegratedGpu({
              vendor: info?.vendor,
              architecture: info?.architecture,
              description: info?.description,
            });
          }

          const constrainedWindowsIgpu = Boolean(
            isWindows &&
              windowsIntegratedGpu &&
              ((maxBufferSize !== undefined && maxBufferSize < 512 * 1024 * 1024) ||
                (deviceMemoryGB !== undefined && deviceMemoryGB <= 4))
          );

          if (is32BitWindows) {
            webGpuSupported = false;
            webGpuProbeFailedReason =
              '32-bit Windows browser detected; using CPU WASM to avoid 2 GB memory exhaustion.';
          } else if (isSoftwareAdapter) {
            webGpuSupported = false;
            if (isWindows) {
              webGpuProbeFailedReason = 'Software or virtual GPU renderer detected.';
            }
          } else if (!storageOk || !computeOk) {
            webGpuSupported = false;
            if (isWindows) {
              webGpuProbeFailedReason = 'GPU compute/buffer limits are below WebGPU inference requirements.';
            }
          } else if (constrainedWindowsIgpu) {
            webGpuSupported = false;
            webGpuProbeFailedReason =
              'Integrated GPU with tight shared memory; preferring stable CPU WASM.';
          } else {
            let deviceVerified = true;
            if (isWindows && typeof adapter.requestDevice === 'function') {
              let probeTimer: ReturnType<typeof setTimeout> | null = null;
              let timedOut = false;
              try {
                const deviceReq = Promise.resolve()
                  .then(() => adapter.requestDevice())
                  .then(
                    (dev: any) => {
                      if (timedOut) {
                        try {
                          dev?.destroy?.();
                        } catch {
                          // ignore late cleanup error
                        }
                        return null;
                      }
                      return dev;
                    },
                    () => null
                  );
                const probeDevice = await Promise.race([
                  deviceReq,
                  new Promise<null>((resolve) => {
                    probeTimer = setTimeout(() => {
                      probeTimer = null;
                      timedOut = true;
                      resolve(null);
                    }, 4000);
                  }),
                ]);
                if (!probeDevice) {
                  deviceVerified = false;
                  if (timedOut) {
                    transientFailure = true;
                  }
                  webGpuProbeFailedReason = timedOut
                    ? 'Windows WebGPU device probe timed out.'
                    : 'Windows WebGPU device initialization failed.';
                } else {
                  try {
                    probeDevice.destroy?.();
                  } catch {
                    // ignore cleanup error
                  }
                }
              } catch {
                deviceVerified = false;
                webGpuProbeFailedReason = 'Windows WebGPU device initialization failed.';
              } finally {
                if (probeTimer !== null) {
                  clearTimeout(probeTimer);
                }
              }
            }

            if (deviceVerified) {
              webGpuSupported = true;
              if (maxBufferSize !== undefined && maxBufferSize < 256 * 1024 * 1024) {
                isWeakDevice = true;
              }
            } else {
              webGpuSupported = false;
            }
          }
        }
      } catch {
        transientFailure = true;
        webGpuSupported = false;
      }
    }

    if (
      threads < 4 ||
      (deviceMemoryGB !== undefined && deviceMemoryGB <= 4) ||
      is32BitWindows ||
      (isWindows && isBrowserUa && !jspiSupported)
    ) {
      isWeakDevice = true;
    }

    return {
      webGpuSupported,
      webAssemblySupported: wasmSupported,
      jspiSupported,
      relaxedSimdSupported,
      adapterInfo,
      maxBufferSize,
      maxStorageBufferBindingSize,
      ...(isWindows && maxComputeWorkgroupStorageSize !== undefined
        ? { maxComputeWorkgroupStorageSize }
        : {}),
      deviceMemoryGB,
      isWeakDevice,
      ...(isWindows ? { isWindows: true } : {}),
      ...(is32BitWindows ? { is32BitWindows: true } : {}),
      ...(windowsIntegratedGpu ? { isWindowsIntegratedGpu: true } : {}),
      ...(webGpuProbeFailedReason ? { webGpuProbeFailedReason } : {}),
      reason: !wasmSupported
        ? 'WebAssembly is disabled or not supported in this browser.'
        : !webGpuSupported
          ? webGpuProbeFailedReason ||
            'WebGPU is not enabled or supported on this device. Inference will run via WebAssembly CPU.'
          : undefined,
    };
  })();

  const entry: HardwareCacheEntry = {
    gpu: gpuRef,
    wasm: wasmRef,
    threads,
    ua,
    uaPlatform,
    deviceMemory: deviceMemoryGB,
    promise,
  };
  cachedHardwareKey = entry;
  promise.then(() => {
    if (transientFailure && cachedHardwareKey === entry) {
      cachedHardwareKey = null;
    }
  });
  return promise;
}

/**
 * Computes the exact wllama OPFS cache key for a shard URL (`${sha1(url)}_${basename}`).
 */
export async function computeWllamaOpfsKey(shardUrl: string): Promise<string> {
  const hashBuf = await crypto.subtle.digest('SHA-1', textEncoder.encode(shardUrl));
  const hashHex = Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${hashHex}_${shardUrl.split('/').pop()}`;
}

/** Lists cached files of models this version no longer offers. Older versions of Second used other URLs. */
async function listObsoleteModelFiles(): Promise<{ cacheDir: FileSystemDirectoryHandle; names: string[] }> {
  const root = await navigator.storage.getDirectory();
  const cacheDir = await root.getDirectoryHandle('cache', { create: false });
  const current = await Promise.all(Object.values(MODEL_SHARDS).flat().map(computeWllamaOpfsKey));
  const names: string[] = [];
  for await (const name of (cacheDir as any).keys()) {
    // Metadata files are named `__metadata__<key>` and `__metadata____partial__<key>`
    if (!current.some((key) => name.endsWith(key))) names.push(name);
  }
  return { cacheDir, names };
}

/** True when a model of an older version (of this size, if given) is still on disk, so this person already used Second. */
export async function hasObsoleteModelFiles(size?: ModelKey): Promise<boolean> {
  try {
    const { names } = await listObsoleteModelFiles();
    return names.some(
      (name) => name.endsWith('.gguf') && !name.startsWith('__metadata__') && (!size || name.includes(`-${size}-`))
    );
  } catch {
    return false;
  }
}

/** Runs a cleanup of model files, except while another window is downloading: it would delete finished parts of that download. */
async function cleanUpModelFiles(task: () => Promise<void>): Promise<void> {
  try {
    await withModelFileLock('second-opfs-model-io', task, { ifAvailable: true });
  } catch {
    // no OPFS, nothing cached yet, or the files are in use
  }
}

/** Deletes a download of another model that was never finished, so it cannot take the space for this one. */
export function removeUnfinishedModelFiles(keep: ModelKey): Promise<void> {
  return cleanUpModelFiles(async () => {
    const root = await navigator.storage.getDirectory();
    const cacheDir = await root.getDirectoryHandle('cache', { create: false });
    for (const other of (Object.keys(MODEL_CONFIGS) as ModelKey[]).filter((key) => key !== keep)) {
      if ((await probeModelCachedInOpfs(other)) !== false) continue;
      const keys = await Promise.all(MODEL_SHARDS[other].map(computeWllamaOpfsKey));
      const names: string[] = [];
      for await (const name of (cacheDir as any).keys()) {
        if (keys.some((key) => name.endsWith(key))) names.push(name);
      }
      for (const name of names) await cacheDir.removeEntry(name).catch(() => {});
    }
  });
}

/** Deletes files of older models. Without this they (about 1.2 GB for 2B) stay on disk forever after an update. */
export function removeObsoleteModelFiles(): Promise<void> {
  return cleanUpModelFiles(async () => {
    const { cacheDir, names } = await listObsoleteModelFiles();
    for (const name of names) await cacheDir.removeEntry(name).catch(() => {});
  });
}

/**
 * Lightweight OPFS check verifying all expected shards exist and match `originalSize`
 * without importing `@wllama/wllama`. Returns `null` if OPFS is unavailable (e.g., Node/jsdom tests)
 * so callers can fall back to `ModelRunner.isModelCached()`.
 */
export async function probeModelCachedInOpfs(modelKey: ModelKey): Promise<boolean | null> {
  const config = MODEL_CONFIGS[modelKey];
  if (!config) return false;
  // If browser enables Cross-Origin Storage (wllama 4.0 COSBackend), shard bytes live outside OPFS -> delegate
  if (typeof navigator !== 'undefined' && 'crossOriginStorage' in navigator && (navigator as any).crossOriginStorage) {
    return null;
  }
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage?.getDirectory ||
    typeof crypto === 'undefined' ||
    !crypto.subtle?.digest
  ) {
    return null;
  }

  try {
    const opfsRoot = await navigator.storage.getDirectory();
    let cacheDir: FileSystemDirectoryHandle;
    try {
      cacheDir = await opfsRoot.getDirectoryHandle('cache', { create: false });
    } catch {
      return false;
    }

    const expectedShards = config.shards?.length ? config.shards : [config.url];
    const checks = await Promise.all(
      expectedShards.map(async (shardUrl) => {
        try {
          const key = await computeWllamaOpfsKey(shardUrl);
          const [fileHandle, metaHandle] = await Promise.all([
            cacheDir.getFileHandle(key),
            cacheDir.getFileHandle(`__metadata__${key}`),
          ]);
          const [file, metaFile] = await Promise.all([fileHandle.getFile(), metaHandle.getFile()]);
          const meta = JSON.parse(await metaFile.text());
          return Boolean(
            meta &&
              meta.originalURL === shardUrl &&
              typeof meta.originalSize === 'number' &&
              meta.originalSize > 0 &&
              file.size === meta.originalSize
          );
        } catch {
          return false;
        }
      })
    );
    return checks.every(Boolean);
  } catch {
    return null;
  }
}
