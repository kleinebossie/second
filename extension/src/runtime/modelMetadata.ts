/**
 * Lightweight Model Metadata, Hardware Capability Probe & OPFS Cache Check.
 *
 * Intentionally has ZERO `@wllama/wllama` imports so the sidepanel can render
 * hardware status and download banners on startup without fetching/parsing the
 * 124 kB wllama runtime chunk on locked or non-Lichess tabs.
 */

export interface HardwareSupport {
  webGpuSupported: boolean;
  webAssemblySupported: boolean;
  jspiSupported?: boolean;
  relaxedSimdSupported?: boolean;
  adapterInfo?: string;
  maxBufferSize?: number;
  maxStorageBufferBindingSize?: number;
  deviceMemoryGB?: number;
  isWeakDevice: boolean;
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
    name: 'Second-1.1-2B (Recommended)',
    approxSizeMB: 1205,
    url: 'https://huggingface.co/joebos/Second-1.1-2B-GGUF/resolve/main/Second-1.1-2B-Q4_K_M-00001-of-00003.gguf',
    shards: [
      'https://huggingface.co/joebos/Second-1.1-2B-GGUF/resolve/main/Second-1.1-2B-Q4_K_M-00001-of-00003.gguf',
      'https://huggingface.co/joebos/Second-1.1-2B-GGUF/resolve/main/Second-1.1-2B-Q4_K_M-00002-of-00003.gguf',
      'https://huggingface.co/joebos/Second-1.1-2B-GGUF/resolve/main/Second-1.1-2B-Q4_K_M-00003-of-00003.gguf',
    ],
    needsMtpHeaderPatch: true,
    chatFormat: 'qwen-chatml',
  } as ModelConfig,
  '0.8B': {
    name: 'Second-1.1-0.8B (Fast / Low Memory)',
    approxSizeMB: 508,
    url: 'https://huggingface.co/joebos/Second-1.1-0.8B-GGUF/resolve/main/Second-1.1-0.8B-Q4_K_M.gguf',
    shards: [
      'https://huggingface.co/joebos/Second-1.1-0.8B-GGUF/resolve/main/Second-1.1-0.8B-Q4_K_M.gguf',
    ],
    needsMtpHeaderPatch: true,
    chatFormat: 'qwen-chatml',
  } as ModelConfig,
};

export type ModelKey = keyof typeof MODEL_CONFIGS;

// Minimal valid WASM module containing a relaxed-SIMD instruction (i32x4.relaxed_trunc_f32x4_s)
const WASM_RELAXED_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1,
  253, 15, 253, 129, 2, 11,
]);

const SOFTWARE_ADAPTER_RE =
  /swiftshader|llvmpipe|lavapipe|software|basic render|microsoft basic|warp/i;

const textEncoder = new TextEncoder();

interface HardwareCacheEntry {
  gpu: unknown;
  wasm: unknown;
  threads: number;
  ua: string;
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
    cachedHardwareKey.deviceMemory === deviceMemoryGB
  ) {
    return cachedHardwareKey.promise;
  }

  let transientFailure = false;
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

    let webGpuSupported = false;
    let adapterInfo: string | undefined;
    let maxBufferSize: number | undefined;
    let maxStorageBufferBindingSize: number | undefined;
    let isWeakDevice = false;

    if (gpuRef && typeof gpuRef.requestAdapter === 'function' && !nativeCompatBlocksWebGpu) {
      try {
        let adapter = await gpuRef.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) {
          adapter = await gpuRef.requestAdapter();
        }
        if (adapter) {
          const info =
            'info' in adapter && (adapter as any).info ? (adapter as any).info : undefined;
          if (info) {
            adapterInfo = `${info.vendor || ''} ${info.architecture || ''} ${info.description || ''}`.trim();
          }
          const isSoftwareAdapter = Boolean(
            (adapter as any).isFallbackAdapter === true ||
              info?.isFallbackAdapter === true ||
              (adapterInfo && SOFTWARE_ADAPTER_RE.test(adapterInfo))
          );
          maxBufferSize = adapter.limits?.maxBufferSize;
          maxStorageBufferBindingSize = adapter.limits?.maxStorageBufferBindingSize;
          const storageOk =
            maxStorageBufferBindingSize === undefined ||
            maxStorageBufferBindingSize >= 128 * 1024 * 1024;
          if (!isSoftwareAdapter && storageOk) {
            webGpuSupported = true;
            if (maxBufferSize !== undefined && maxBufferSize < 256 * 1024 * 1024) {
              isWeakDevice = true;
            }
          } else {
            webGpuSupported = false;
          }
        }
      } catch {
        transientFailure = true;
        webGpuSupported = false;
      }
    }

    if (threads < 4 || (deviceMemoryGB !== undefined && deviceMemoryGB <= 4)) {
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
      deviceMemoryGB,
      isWeakDevice,
      reason: !wasmSupported
        ? 'WebAssembly is disabled or not supported in this browser.'
        : !webGpuSupported
          ? 'WebGPU is not enabled or supported on this device. Inference will run via WebAssembly CPU.'
          : undefined,
    };
  })();

  const entry: HardwareCacheEntry = {
    gpu: gpuRef,
    wasm: wasmRef,
    threads,
    ua,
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
