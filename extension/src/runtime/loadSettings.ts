/** How to start a model on this device: threads, batch sizes and memory types. */

import type { HardwareSupport } from './modelMetadata.js';
import { isWindows32BitSync, isWindowsPlatform } from './platform.js';

export interface ThreadSelectionOptions {
  useWebGpu?: boolean;
  isWindows?: boolean;
  is32BitWindows?: boolean;
}

/**
 * Computes optimal WASM pthread count for the host CPU and backend:
 * - On WebGPU (full offload), uses 2–4 threads (avoiding spawning 12 idle pthreads when layers run on GPU).
 * - On CPU WASM, matches physical core estimates on SMT laptops and
 *   Apple Silicon P-cores (`<=8 -> 4`, `<=12 -> 6`, `>12 -> min(12, floor(hc * 0.75))`).
 * - Without SharedArrayBuffer (Firefox), always 1.
 */
export function computeOptimalThreads(
  hardwareConcurrency?: number,
  options: ThreadSelectionOptions = {}
): number {
  const hc =
    Number.isFinite(hardwareConcurrency) && (hardwareConcurrency as number) > 0
      ? Math.floor(hardwareConcurrency as number)
      : 4;

  // Firefox extension pages have no SharedArrayBuffer, so wllama runs on one thread whatever we ask
  if (typeof SharedArrayBuffer === 'undefined') return 1;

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

  // On Windows hybrid P+E CPUs, spawning 10-12 WASM pthreads causes Emscripten barrier stalls on
  // EcoQoS-scheduled E-cores and UI stutter; on 32-bit Windows, extra pthreads exhaust virtual RAM.
  const isWin = options.isWindows ?? isWindowsPlatform();
  if (isWin) {
    const is32Bit = options.is32BitWindows ?? isWindows32BitSync();
    if (is32Bit) {
      threads = Math.min(2, threads);
    } else {
      threads = Math.min(8, threads);
    }
  }
  return threads;
}

/** The settings for wllama that depend on the device. */
export function chooseLoadSettings(hw: HardwareSupport | null, useWebGpu: boolean, isWindows: boolean) {
  const rawThreads = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  // The f16 KV cache is fastest. 32-bit and low-RAM Windows use q8_0 to save memory.
  const isLowMemory =
    isWindows && Boolean(hw?.is32BitWindows || (hw?.deviceMemoryGB !== undefined && hw.deviceMemoryGB <= 4));
  const kvCacheType: 'f16' | 'q8_0' = isLowMemory ? 'q8_0' : 'f16';
  // Guard large-vocab token_embd buffers (e.g. Qwen3.5 248K vocab = ~285 MB) against 128 MiB iGPU limits
  // and Windows shared-VRAM integrated GPUs where large GPU embeddings cause TDR/OOM.
  const storageAllowsTokenEmbd =
    hw?.maxStorageBufferBindingSize === undefined || hw.maxStorageBufferBindingSize >= 256 * 1024 * 1024;
  const hasTightVram = hw?.maxBufferSize !== undefined && hw.maxBufferSize < 1024 * 1024 * 1024;
  const isConstrainedGpu = isWindows && Boolean(hw?.isWindowsIntegratedGpu || hasTightVram);
  const hasSmallWorkgroups =
    hw?.maxComputeWorkgroupStorageSize !== undefined && hw.maxComputeWorkgroupStorageSize < 32768;
  const flashAttn = !(isWindows && useWebGpu && hw?.isWindowsIntegratedGpu && hasSmallWorkgroups);
  // On Windows WebGPU (Dawn D3D12), smaller microbatches keep individual GPU compute passes
  // well below Windows' 2-second WDDM TDR driver-reset threshold.
  const isWindowsGpu = isWindows && useWebGpu;
  // On the CPU the browser starts with quickly compiled, slow code and only switches to the fast code
  // between two batches. With the whole prompt in one batch, the first explanation after a load took
  // 16 s instead of 2 s. Batches of 32 tokens are as fast as large ones once the fast code runs.
  const cpuBatch = 32;
  return {
    connections: isWindows ? 2 : 4,
    n_threads: computeOptimalThreads(rawThreads, { useWebGpu, isWindows, is32BitWindows: hw?.is32BitWindows }),
    n_batch: !useWebGpu ? cpuBatch : isWindowsGpu ? 256 : 512,
    n_ubatch: !useWebGpu ? cpuBatch : isWindowsGpu ? 128 : 512,
    n_gpu_layers: useWebGpu ? 99999 : 0,
    token_embd_on_gpu: useWebGpu && storageAllowsTokenEmbd && !isConstrainedGpu,
    flash_attn: flashAttn,
    cache_type_k: kvCacheType,
    cache_type_v: flashAttn ? kvCacheType : ('f16' as const),
  };
}
