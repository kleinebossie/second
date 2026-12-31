// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  computeWllamaOpfsKey,
  hasObsoleteModelFiles,
  removeObsoleteModelFiles,
} from '../src/runtime/modelMetadata.js';
import { MODEL_URL } from '../src/runtime/modelShards.js';
import { ModelRunner } from '../src/runtime/modelRunner.js';
import { describeError, formatFriendlyError } from '../src/runtime/platform.js';

function createInMemoryOpfs(initialFiles: Record<string, string | Uint8Array> = {}) {
  const files = new Map<string, Uint8Array>();
  for (const [k, v] of Object.entries(initialFiles)) {
    files.set(k, typeof v === 'string' ? new TextEncoder().encode(v) : v);
  }
  const cacheDir: any = {
    keys: async function* () {
      for (const k of files.keys()) yield k;
    },
    getFileHandle: async (name: string) => {
      if (!files.has(name)) {
        throw new DOMException('Not found', 'NotFoundError');
      }
      return {
        getFile: async () => {
          const data = files.get(name)!;
          return {
            size: data.byteLength,
            text: async () => new TextDecoder().decode(data),
            slice: (start: number, end: number) => ({
              arrayBuffer: async () => data.slice(start, end).buffer,
            }),
          };
        },
      };
    },
    removeEntry: async (name: string) => {
      if (!files.has(name)) throw new DOMException('Not found', 'NotFoundError');
      files.delete(name);
    },
  };
  return {
    files,
    storage: {
      getDirectory: async () => ({
        getDirectoryHandle: async (dir: string) => {
          if (dir === 'cache') return cacheDir;
          throw new DOMException('Not found', 'NotFoundError');
        },
      }),
    },
  };
}

describe('Model runtime', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('answers Cancel at once on every system', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0',
      platform: 'Linux x86_64',
      hardwareConcurrency: 8,
    });

    // Simulate wllama's loadModelFromUrl stuck on a HEAD request or origLoadModel that ignores AbortSignal
    const mockWllama = {
      loadModelFromUrl: vi.fn(() => new Promise<void>(() => {})),
      exit: vi.fn(async () => {}),
    };
    const runner = new ModelRunner(mockWllama);
    const loadPromise = runner.loadModel(undefined, { forceReload: true });

    await new Promise((r) => setTimeout(r, 20));
    runner.cancelDownload();

    const outcome = await Promise.race([
      loadPromise.then(
        () => 'resolved',
        (err) => `rejected:${err.message}`
      ),
      new Promise<string>((r) => setTimeout(() => r('STUCK'), 250)),
    ]);

    expect(outcome).toBe('rejected:Model loading aborted');
  });

  it('frees the memory of the model, and a load that starts meanwhile waits for it', async () => {
    const order: string[] = [];
    const mockWllama = {
      loadModelFromUrl: vi.fn(async () => void order.push('load')),
      unloadModel: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 30));
        order.push('unloaded');
      }),
    };
    const runner = new ModelRunner(mockWllama);
    await runner.unloadModel();
    expect(mockWllama.unloadModel).not.toHaveBeenCalled();
    await runner.loadModel();
    order.length = 0;
    const unloading = runner.unloadModel();
    expect(runner.isModelLoaded()).toBe(false);
    await runner.loadModel();
    await unloading;
    expect(order[0]).toBe('unloaded');
    expect(order.at(-1)).toBe('load');
    expect(order.filter((step) => step === 'load')).toHaveLength(1);
    expect(runner.isModelLoaded()).toBe(true);
  });

  it('deletes the files of 1.2, finished or not, and keeps the new model', async () => {
    const hub = 'https://huggingface.co/joebos';
    const finished2B = `${hub}/Second-1.2-2B-GGUF/resolve/v1.2.0/Second-1.2-2B-Q4_K_M-00001-of-00003.gguf`;
    const unfinished2B = `${hub}/Second-1.2-2B-GGUF/resolve/v1.2.0/Second-1.2-2B-Q4_K_M-00002-of-00003.gguf`;
    const old08B = `${hub}/Second-1.2-0.8B-GGUF/resolve/v1.2.0/Second-1.2-0.8B-Q4_K_M.gguf`;
    const initial: Record<string, string | Uint8Array> = {};
    for (const url of [finished2B, unfinished2B, old08B, MODEL_URL]) {
      const key = await computeWllamaOpfsKey(url);
      const prefix = url === unfinished2B ? '__metadata____partial__' : '__metadata__';
      initial[key] = new Uint8Array(1024);
      initial[`${prefix}${key}`] = JSON.stringify({ originalURL: url, originalSize: 1024, etag: '"abc"' });
    }
    const { files, storage } = createInMemoryOpfs(initial);
    // Another window is using the files: they must stay
    vi.stubGlobal('navigator', { storage, locks: { request: async (_n: string, _o: unknown, run: (lock: null) => unknown) => run(null) } });
    await removeObsoleteModelFiles();
    expect(files.size).toBe(8);

    vi.stubGlobal('navigator', { storage });
    expect(await hasObsoleteModelFiles()).toBe(true);
    await removeObsoleteModelFiles();
    const current = await computeWllamaOpfsKey(MODEL_URL);
    expect([...files.keys()]).toEqual([current, `__metadata__${current}`]);
    expect(await hasObsoleteModelFiles()).toBe(false);
  });

  it('reports a WebGPU failure in Firefox too', async () => {
    const reqAdapter = vi.fn().mockResolvedValue({
      info: { vendor: 'amd', architecture: 'rdna2', description: 'AMD Radeon' },
      limits: {
        maxBufferSize: 2 * 1024 * 1024 * 1024,
        maxStorageBufferBindingSize: 512 * 1024 * 1024,
      },
    });
    vi.stubGlobal('WebAssembly', {
      validate: WebAssembly.validate.bind(WebAssembly),
      Suspending: function Suspending() {},
    });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0',
      platform: 'Linux x86_64',
      hardwareConcurrency: 8,
      gpu: { requestAdapter: reqAdapter },
    });

    let calls = 0;
    const mockWllama = {
      loadModelFromUrl: vi.fn(async (_url: string, opts: any) => {
        calls++;
        if (opts.n_gpu_layers > 0) {
          throw new Error('WebGPU shader compile failed');
        }
      }),
      unloadModel: vi.fn(async () => {}),
      exit: vi.fn(async () => {}),
    };
    const runner = new ModelRunner(mockWllama);
    const onFallback = vi.fn();
    runner.setWebGpuFallbackCallback(onFallback);

    await runner.loadModel(undefined, { forceReload: true });

    expect(calls).toBe(2); // fell back to CPU
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it('does not blame WebGPU for a storage error', async () => {
    const reqAdapter = vi.fn().mockResolvedValue({
      info: { vendor: 'amd', architecture: 'rdna2', description: 'AMD Radeon' },
      limits: {
        maxBufferSize: 2 * 1024 * 1024 * 1024,
        maxStorageBufferBindingSize: 512 * 1024 * 1024,
      },
    });
    vi.stubGlobal('WebAssembly', {
      validate: WebAssembly.validate.bind(WebAssembly),
      Suspending: function Suspending() {},
    });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0',
      platform: 'Linux x86_64',
      hardwareConcurrency: 8,
      gpu: { requestAdapter: reqAdapter },
    });

    const mockWllama = {
      loadModel: vi.fn(async () => {}),
      loadModelFromUrl: vi.fn(async () => {
        // Fails during OPFS open BEFORE origLoadModel (reachedModelInit === false)
        throw new DOMException('Storage directory access is denied', 'SecurityError');
      }),
      exit: vi.fn(async () => {}),
    };
    const runner = new ModelRunner(mockWllama);
    await expect(runner.loadModel(undefined, { forceReload: true })).rejects.toThrow(
      /Storage directory access is denied/
    );
    expect(mockWllama.loadModelFromUrl).toHaveBeenCalledTimes(1);
  });

  it('keeps the name of an error in its text', () => {
    const lockErr = new DOMException(
      'An entry cannot be removed if there is an open Access Handle or Writable stream associated with it.',
      'NoModificationAllowedError'
    );
    const oomErr = new RangeError('Array buffer allocation failed');

    const lockResult = formatFriendlyError(describeError(lockErr), 'delete');
    const oomResult = formatFriendlyError(describeError(oomErr), 'generate');

    expect(lockResult).toMatch(/in use by another tab/i);
    expect(oomResult).toMatch(/ran out of memory.*Close other tabs/i);
  });

  it('tells that the model files could not be deleted', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36',
      platform: 'Linux x86_64',
      hardwareConcurrency: 8,
    });
    const mockWllama = {
      modelManager: {
        clear: vi.fn(async () => {
          throw new DOMException('Entry cannot be removed', 'NoModificationAllowedError');
        }),
      },
      exit: vi.fn(async () => {}),
    };
    const runner = new ModelRunner(mockWllama);
    await expect(runner.deleteModelCache()).rejects.toThrow(/Entry cannot be removed/);
  });
});
