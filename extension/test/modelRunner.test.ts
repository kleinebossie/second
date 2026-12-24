import { describe, it, expect, vi } from 'vitest';
import {
  ModelRunner,
  MODEL_CONFIGS,
  computeOptimalThreads,
  patchGgufHeaderBlob,
  patchGgufHeaderBytes,
  patchOpfsHeaderInPlace,
} from '../src/runtime/modelRunner.js';

describe('ModelRunner Inference Controller', () => {
  it('detects hardware support structure', async () => {
    const hw = await ModelRunner.checkHardware();
    expect(hw).toHaveProperty('webAssemblySupported');
    expect(hw).toHaveProperty('webGpuSupported');
    expect(hw).toHaveProperty('isWeakDevice');
  });

  it('correctly extracts tokens from OpenAI-compatible choices[0].text chunks', async () => {
    const mockChunks = [
      { id: '1', choices: [{ text: 'The ' }] },
      { id: '2', choices: [{ text: 'move ' }] },
      { id: '3', choices: [{ text: 'Nf3 ' }] },
      { id: '4', choices: [{ text: 'controls ' }] },
      { id: '5', choices: [{ text: 'the center.' }] },
    ];

    async function* generateStream() {
      for (const c of mockChunks) {
        yield c;
      }
    }

    const mockWllama = {
      createCompletion: vi.fn().mockResolvedValue(generateStream()),
    };

    const runner = new ModelRunner(mockWllama);
    const streamedTokens: string[] = [];

    const result = await runner.generate('prompt test', (token) => {
      streamedTokens.push(token);
    });

    expect(streamedTokens).toEqual(['The ', 'move ', 'Nf3 ', 'controls ', 'the center.']);
    expect(result.text).toBe('The move Nf3 controls the center.');
  });

  it('correctly handles delta content format chunks', async () => {
    const mockChunks = [
      { choices: [{ delta: { content: 'White ' } }] },
      { choices: [{ delta: { content: 'attacks.' } }] },
    ];

    async function* generateStream() {
      for (const c of mockChunks) {
        yield c;
      }
    }

    const mockWllama = {
      createCompletion: vi.fn().mockResolvedValue(generateStream()),
    };

    const runner = new ModelRunner(mockWllama);
    const streamedTokens: string[] = [];

    const result = await runner.generate('prompt test', (token) => {
      streamedTokens.push(token);
    });

    expect(streamedTokens).toEqual(['White ', 'attacks.']);
    expect(result.text).toBe('White attacks.');
  });

  it('uses createChatCompletion when available and passes formatted messages', async () => {
    const mockChunks = [
      { choices: [{ delta: { content: 'Excell' } }] },
      { choices: [{ delta: { content: 'ent move.' } }] },
    ];

    async function* generateStream() {
      for (const c of mockChunks) {
        yield c;
      }
    }

    const mockWllama = {
      createChatCompletion: vi.fn().mockResolvedValue(generateStream()),
    };

    const runner = new ModelRunner(mockWllama);
    const streamedTokens: string[] = [];

    const prompt = '<|im_start|>system\nYou are Second.<|im_end|>\n<|im_start|>user\nExplain e4.<|im_end|>\n<|im_start|>assistant\n';
    const result = await runner.generate(prompt, (token) => {
      streamedTokens.push(token);
    });

    expect(mockWllama.createChatCompletion).toHaveBeenCalledTimes(1);
    const callArgs = mockWllama.createChatCompletion.mock.calls[0][0];
    expect(callArgs.messages).toEqual([
      { role: 'system', content: 'You are Second.' },
      { role: 'user', content: 'Explain e4.' },
    ]);
    expect(result.text).toBe('Excellent move.');
  });

  it('strips stop tokens <|im_end|> and <|endoftext|> from final output', async () => {
    const mockChunks = [
      { choices: [{ text: 'Great knight move.' }] },
      { choices: [{ text: '<|im_end|>' }] },
    ];

    async function* generateStream() {
      for (const c of mockChunks) {
        yield c;
      }
    }

    const mockWllama = {
      createCompletion: vi.fn().mockResolvedValue(generateStream()),
    };

    const runner = new ModelRunner(mockWllama);
    const tokens: string[] = [];

    const result = await runner.generate('prompt', (token) => {
      tokens.push(token);
    });

    expect(result.text).toBe('Great knight move.');
    expect(tokens.join('')).toBe('Great knight move.');
    expect(tokens).not.toContain('<|im_end|>');
  });

  it('resets loaded state and instance on WASM crash or abort', async () => {
    const mockWllama = {
      createCompletion: vi.fn().mockRejectedValue(new Error('(ABORT)')),
    };

    const runner = new ModelRunner(mockWllama);
    expect(runner.isModelLoaded()).toBe(true);

    await expect(runner.generate('prompt', () => {})).rejects.toThrow(
      'WebAssembly runtime hit an abort or memory limit'
    );

    expect(runner.isModelLoaded()).toBe(false);
  });

  it('resets loaded state on RangeError (Invalid typed array length)', async () => {
    const mockWllama = {
      createCompletion: vi.fn().mockRejectedValue(new RangeError('Invalid typed array length: 1163217991')),
    };

    const runner = new ModelRunner(mockWllama);
    expect(runner.isModelLoaded()).toBe(true);

    await expect(runner.generate('prompt', () => {})).rejects.toThrow(
      'WebAssembly runtime hit an abort or memory limit'
    );

    expect(runner.isModelLoaded()).toBe(false);
  });

  it('aborts active generation when stop() is called', async () => {
    let aborted = false;

    async function* generateStream() {
      yield { choices: [{ text: 'Start' }] };
      // simulate long running stream
      await new Promise((_, reject) => {
        const check = setInterval(() => {
          if (aborted) {
            clearInterval(check);
            reject(new Error('Generation aborted'));
          }
        }, 10);
      });
    }

    const mockWllama = {
      createCompletion: vi.fn().mockImplementation(({ abortSignal }) => {
        abortSignal.addEventListener('abort', () => {
          aborted = true;
        });
        return generateStream();
      }),
    };

    const runner = new ModelRunner(mockWllama);
    const genPromise = runner.generate('prompt', () => {});

    setTimeout(() => {
      runner.stop();
    }, 20);

    await expect(genPromise).rejects.toThrow('Generation aborted');
  });

  describe('Model Loading and Configuration', () => {
    it('MODEL_CONFIGS contains valid .gguf URLs', () => {
      expect(MODEL_CONFIGS['2B'].url).toMatch(/\.gguf$/);
      expect(MODEL_CONFIGS['2B'].url).toMatch(/-00001-of-00003\.gguf$/);
      expect(MODEL_CONFIGS['0.8B'].url).toMatch(/\.gguf$/);
    });

    it('loadModel passes a single .gguf URL string to wllama.loadModelFromUrl with optimized CPU runtime params', async () => {
      const mockWllama = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModelFromUrl: vi.fn().mockImplementation(async (url, opts) => {
          expect(typeof url).toBe('string');
          expect(url.endsWith('.gguf')).toBe(true);
          expect(opts.n_ctx).toBe(1536);
          expect(opts.n_batch).toBe(512);
          expect(opts.n_ubatch).toBe(512);
          expect(opts.n_parallel).toBe(1);
          expect(opts.n_gpu_layers).toBe(0);
          expect(opts.token_embd_on_gpu).toBe(false);
          expect(opts.flash_attn).toBe(true);
          expect(opts.cache_type_k).toBe('f16');
          expect(opts.cache_type_v).toBe('f16');
          expect(opts.cache_idle_slots).toBe(true);
          expect(opts.warmup).toBe(false);
          expect(opts.connections).toBe(4);
          opts.progressCallback({ loaded: 500, total: 1000 });
        }),
      };

      const runner = new ModelRunner(mockWllama);
      const progressMessages: string[] = [];

      await runner.loadModel('2B', (p) => {
        progressMessages.push(p.message);
      });

      expect(mockWllama.loadModelFromUrl).toHaveBeenCalledTimes(1);
      const calledUrl = mockWllama.loadModelFromUrl.mock.calls[0][0];
      expect(calledUrl).toBe(MODEL_CONFIGS['2B'].url);
      expect(calledUrl.endsWith('.gguf')).toBe(true);
      expect(progressMessages.some((msg) => msg.includes('Downloading model weights'))).toBe(true);
      expect(progressMessages.some((msg) => msg.includes('loaded and ready'))).toBe(true);
    });

    it('loadModel works for 0.8B model with .gguf URL string', async () => {
      const mockWllama = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModelFromUrl: vi.fn().mockResolvedValue(undefined),
      };

      const runner = new ModelRunner(mockWllama);
      await runner.loadModel('0.8B');

      expect(mockWllama.loadModelFromUrl).toHaveBeenCalledTimes(1);
      const calledUrl = mockWllama.loadModelFromUrl.mock.calls[0][0];
      expect(calledUrl).toBe(MODEL_CONFIGS['0.8B'].url);
      expect(calledUrl.endsWith('.gguf')).toBe(true);
    });

    it('shares a single in-flight load between concurrent loadModel calls', async () => {
      let releaseLoad!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseLoad = resolve;
      });
      const mockWllama = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModelFromUrl: vi.fn().mockImplementation(async () => {
          await gate;
        }),
      };

      const runner = new ModelRunner(mockWllama);
      const warmup = runner.loadModel('2B');
      const click = runner.loadModel('2B');

      await Promise.resolve();
      expect(mockWllama.loadModelFromUrl).toHaveBeenCalledTimes(1);

      releaseLoad();
      await Promise.all([warmup, click]);
      expect(mockWllama.loadModelFromUrl).toHaveBeenCalledTimes(1);
      expect(runner.isModelLoaded()).toBe(true);
    });

    it('throws when native wllama model load silently fails (nLayer = 0)', async () => {
      const mockWllama = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModelFromUrl: vi.fn().mockResolvedValue(undefined),
        getModelMetadata: vi.fn().mockReturnValue({ hparams: { nLayer: 0, nVocab: 0 } }),
      };

      const runner = new ModelRunner(mockWllama);
      await expect(runner.loadModel('2B')).rejects.toThrow('Failed to initialize');
      expect(runner.isModelLoaded()).toBe(false);
    });

    it('patchGgufHeaderBlob patches qwen35.block_count (25->24), nextn_predict_layers (1->0), and recurrent_layers key in-place', async () => {
      // Construct a synthetic GGUF v3 header buffer
      const buf = new Uint8Array(512);
      const dv = new DataView(buf.buffer);
      const enc = new TextEncoder();

      // Magic 'GGUF'
      buf.set(enc.encode('GGUF'), 0);

      // Place qwen35.block_count = 25 at offset 64
      const blockKey = enc.encode('qwen35.block_count');
      buf.set(blockKey, 64);
      dv.setUint32(64 + blockKey.length, 4, true); // type = UINT32
      dv.setUint32(64 + blockKey.length + 4, 25, true); // value = 25

      // Place qwen35.nextn_predict_layers = 1 at offset 128
      const nextnKey = enc.encode('qwen35.nextn_predict_layers');
      buf.set(nextnKey, 128);
      dv.setUint32(128 + nextnKey.length, 4, true); // type = UINT32
      dv.setUint32(128 + nextnKey.length + 4, 1, true); // value = 1

      // Place qwen35.attention.recurrent_layers at offset 200
      const recKey = enc.encode('qwen35.attention.recurrent_layers');
      buf.set(recKey, 200);

      const originalBlob = new Blob([buf]);
      Object.defineProperty(originalBlob, 'name', { value: 'shard-00001-of-00003.gguf' });

      const patched = await patchGgufHeaderBlob(originalBlob);
      expect(patched.size).toBe(originalBlob.size);
      expect((patched as any).name).toBe('shard-00001-of-00003.gguf');

      const patchedBuf = new Uint8Array(await patched.arrayBuffer());
      const patchedDv = new DataView(patchedBuf.buffer);

      expect(patchedDv.getUint32(64 + blockKey.length + 4, true)).toBe(24);
      expect(patchedDv.getUint32(128 + nextnKey.length + 4, true)).toBe(0);

      const patchedRecKey = new TextDecoder().decode(patchedBuf.slice(200, 200 + recKey.length));
      expect(patchedRecKey).toBe('qwen35.attention.recurrent_unused');
    });

    it('never emits a premature 95% loading spike before shard downloading progresses', async () => {
      const mockWllama: any = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModel: vi.fn().mockResolvedValue(undefined),
        loadModelFromUrl: vi.fn().mockImplementation(async (_url: string, opts: any) => {
          opts.progressCallback({ loaded: 500, total: 1000 });
          await mockWllama.loadModel([new Blob(['GGUF'])]);
        }),
      };

      const runner = new ModelRunner(mockWllama);
      const percents: number[] = [];
      const phases: string[] = [];

      await runner.loadModel('2B', (p) => {
        percents.push(p.percent);
        phases.push(p.phase);
      });

      // Expect strictly non-decreasing progress: 0% -> ~48% downloading -> 95% loading -> 100% ready
      for (let i = 1; i < percents.length; i++) {
        expect(percents[i]).toBeGreaterThanOrEqual(percents[i - 1]);
      }
      expect(phases).toEqual(['downloading', 'downloading', 'loading', 'ready']);
    });

    it('does not let a late-rejecting aborted generate() clobber a newer active generate()', async () => {
      let rejectRun1!: (err: Error) => void;
      let resolveRun2Chunk!: () => void;

      async function* stream2() {
        yield { choices: [{ text: 'Fresh ' }] };
        await new Promise<void>((r) => {
          resolveRun2Chunk = r;
        });
        yield { choices: [{ text: 'answer.' }] };
      }

      const mockWllama = {
        createCompletion: vi
          .fn()
          .mockImplementationOnce(
            () =>
              (async function* () {
                yield { choices: [{ text: 'Old' }] };
                await new Promise((_res, rej) => {
                  rejectRun1 = rej;
                });
              })()
          )
          .mockImplementationOnce(() => stream2()),
      };

      const runner = new ModelRunner(mockWllama);
      const p1 = runner.generate('p1', () => {});
      await new Promise((r) => setTimeout(r, 5));

      runner.stop();
      const p2 = runner.generate('p2', () => {});
      await new Promise((r) => setTimeout(r, 5));

      // Late rejection of run 1 must not clear run 2's active controller/generation flag
      rejectRun1(new Error('Aborted'));
      await expect(p1).rejects.toThrow('Aborted');

      // Stopping now must still abort run 2
      runner.stop();
      resolveRun2Chunk();
      await expect(p2).rejects.toThrow('Generation aborted');
    });

    it('forwards native llama-server n_predict and temp alongside max_tokens and temperature', async () => {
      async function* answerStream() {
        yield { choices: [{ text: 'Solid move.' }] };
      }

      const mockWllama = {
        createCompletion: vi.fn().mockImplementation(() => answerStream()),
      };

      const runner = new ModelRunner(mockWllama);
      const prompt = '<|im_start|>user\nhi<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n';
      await runner.generate(prompt, () => {});

      expect(mockWllama.createCompletion).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt,
          n_predict: 256,
          max_tokens: 256,
          temp: 0.0,
          temperature: 0.0,
          stop: ['<|im_end|>', '<|endoftext|>'],
        })
      );
    });

    it('holds back split stop tokens across chunks without leaking partial stop markers', async () => {
      async function* splitAnswerStream() {
        yield { choices: [{ text: 'Solid ' }] };
        yield { choices: [{ text: 'move.<|im_' }] };
        yield { choices: [{ text: 'end|>' }] };
      }

      const mockWllama = {
        createCompletion: vi.fn().mockImplementationOnce(() => splitAnswerStream()),
      };

      const runner = new ModelRunner(mockWllama);
      const tokens: string[] = [];
      const res = await runner.generate('<|im_start|>assistant\n<think>\n\n</think>\n\n', (t) => {
        tokens.push(t);
      });
      expect(res.text).toBe('Solid move.');
      expect(tokens.join('')).toBe('Solid move.');
    });

    it('resets runtime on WllamaRuntimeError (name === "RuntimeError")', async () => {
      const err = new Error('WASM OOM');
      err.name = 'RuntimeError';
      const mockWllama = {
        createCompletion: vi.fn().mockRejectedValue(err),
        exit: vi.fn().mockResolvedValue(undefined),
      };

      const runner = new ModelRunner(mockWllama);
      await expect(runner.generate('prompt', () => {})).rejects.toThrow(
        'WebAssembly runtime hit an abort or memory limit'
      );
      expect(runner.isModelLoaded()).toBe(false);
    });

    it('isModelCached checks cacheManager.list() safely even if another model has missing shards', async () => {
      const mockWllama = {
        cacheManager: {
          list: vi.fn().mockResolvedValue([
            {
              name: '0.8b.gguf',
              size: 500,
              metadata: {
                originalURL: MODEL_CONFIGS['0.8B'].url,
                originalSize: 500,
              },
            },
            {
              name: '2b-shard1.gguf',
              size: 400,
              metadata: {
                originalURL: MODEL_CONFIGS['2B'].shards[0],
                originalSize: 400,
              },
            },
          ]),
        },
        modelManager: {
          getModels: vi.fn().mockRejectedValue(new Error('Model file not found: shard 2')),
        },
      };

      const runner = new ModelRunner(mockWllama);
      await expect(runner.isModelCached('0.8B')).resolves.toBe(true);
      await expect(runner.isModelCached('2B')).resolves.toBe(false);
    });

    it('updates loading progress callback across subsequent loads and supports abortLoad()', async () => {
      const mockWllama = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModel: vi.fn().mockResolvedValue(undefined),
        loadModelFromUrl: vi.fn().mockImplementation(async (_url: string, opts: any) => {
          opts.progressCallback({ loaded: 500, total: 1000 });
          await mockWllama.loadModel([new Blob(['GGUF'])]);
          if (opts.signal?.aborted) {
            throw new Error('Aborted');
          }
        }),
      };

      const runner = new ModelRunner(mockWllama);
      const firstPhases: string[] = [];
      const secondPhases: string[] = [];

      await runner.loadModel('0.8B', (p) => firstPhases.push(p.phase));
      await runner.loadModel('2B', (p) => secondPhases.push(p.phase), { forceReload: true });

      expect(firstPhases).toContain('loading');
      expect(secondPhases).toContain('loading');

      mockWllama.loadModelFromUrl.mockImplementationOnce(async (_url: string, opts: any) => {
        await new Promise<void>((resolve) => {
          opts.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      });

      const abortedLoad = runner.loadModel('0.8B', undefined, { forceReload: true });
      await Promise.resolve();
      runner.abortLoad();
      await expect(abortedLoad).rejects.toThrow('Model loading aborted');
      expect(runner.isModelLoaded()).toBe(false);
    });

    it('uses WebGPU offloading when supported and falls back to CPU on load failure', async () => {
      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        hardwareConcurrency: 8,
        gpu: {
          requestAdapter: vi.fn().mockResolvedValue({
            limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
          }),
        },
      });

      try {
        const calls: any[] = [];
        const mockWllama = {
          unloadModel: vi.fn().mockResolvedValue(undefined),
          loadModelFromUrl: vi.fn().mockImplementation(async (_url: string, opts: any) => {
            calls.push({
              n_gpu_layers: opts.n_gpu_layers,
              n_ubatch: opts.n_ubatch,
              n_threads: opts.n_threads,
            });
            if (opts.n_gpu_layers > 0) {
              throw new Error('WebGPU shader compilation failed');
            }
          }),
          getModelMetadata: vi.fn().mockReturnValue({ hparams: { nLayer: 24, nVocab: 151936 } }),
        };

        const runner = new ModelRunner(mockWllama);
        await runner.loadModel('0.8B');

        expect(calls).toEqual([
          { n_gpu_layers: 99999, n_ubatch: 512, n_threads: 4 },
          { n_gpu_layers: 0, n_ubatch: 512, n_threads: 4 },
        ]);
        expect(runner.isModelLoaded()).toBe(true);

        // Subsequent loads for the SAME model remember CPU fallback; a different model still gets WebGPU
        await runner.loadModel('0.8B', undefined, { forceReload: true });
        expect(calls[2]).toEqual({ n_gpu_layers: 0, n_ubatch: 512, n_threads: 4 });

        await runner.loadModel('2B', undefined, { forceReload: true });
        expect(calls[3]).toEqual({ n_gpu_layers: 99999, n_ubatch: 512, n_threads: 4 });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('falls back to CPU and retries transparently when first WebGPU completion fails', async () => {
      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        hardwareConcurrency: 4,
        gpu: {
          requestAdapter: vi.fn().mockResolvedValue({
            limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
          }),
        },
      });

      try {
        const loadCalls: any[] = [];
        const mockWllama = {
          unloadModel: vi.fn().mockResolvedValue(undefined),
          loadModelFromUrl: vi.fn().mockImplementation(async (_url: string, opts: any) => {
            loadCalls.push({
              n_gpu_layers: opts.n_gpu_layers,
              n_ubatch: opts.n_ubatch,
              n_threads: opts.n_threads,
            });
          }),
          getModelMetadata: vi.fn().mockReturnValue({ hparams: { nLayer: 24, nVocab: 151936 } }),
          createCompletion: vi
            .fn()
            .mockRejectedValueOnce(new Error('WebGPU device lost during inference'))
            .mockImplementationOnce(async (opts: any) => {
              opts.onData?.({ choices: [{ text: 'Fallback CPU answer.' }] });
            }),
        };

        const runner = new ModelRunner(mockWllama);
        await runner.loadModel('0.8B');
        expect(loadCalls[0]).toEqual({ n_gpu_layers: 99999, n_ubatch: 512, n_threads: 2 });

        const streamed: string[] = [];
        const res = await runner.generate(
          '<|im_start|>user\nTest<|im_end|>\n<|im_start|>assistant\n',
          (tok) => streamed.push(tok)
        );

        expect(loadCalls).toHaveLength(2);
        expect(loadCalls[1]).toEqual({ n_gpu_layers: 0, n_ubatch: 512, n_threads: 3 });
        expect(res.text).toBe('Fallback CPU answer.');
        expect(streamed.join('')).toBe('Fallback CPU answer.');
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('streams via onData callback and passes cache_prompt: true without AsyncIterable', async () => {
      const mockWllama = {
        createCompletion: vi.fn().mockImplementation(async (opts: any) => {
          expect(opts.cache_prompt).toBe(true);
          expect(typeof opts.onData).toBe('function');
          opts.onData({ choices: [{ text: 'Play ' }] });
          opts.onData({ choices: [{ text: 'Nf3.' }] });
        }),
      };

      const runner = new ModelRunner(mockWllama);
      const streamed: string[] = [];
      const res = await runner.generate(
        '<|im_start|>user\nBest move?<|im_end|>\n<|im_start|>assistant\n',
        (tok) => streamed.push(tok)
      );

      expect(res.text).toBe('Play Nf3.');
      expect(streamed).toEqual(['Play ', 'Nf3.']);
    });

    it('caches isModelCached() result in memory and invalidates it on deleteModelCache()', async () => {
      const listMock = vi.fn().mockResolvedValue([
        {
          name: '0.8b.gguf',
          size: 500,
          metadata: {
            originalURL: MODEL_CONFIGS['0.8B'].url,
            originalSize: 500,
          },
        },
      ]);
      const mockWllama = {
        cacheManager: {
          list: listMock,
          clear: vi.fn().mockResolvedValue(undefined),
        },
        exit: vi.fn().mockResolvedValue(undefined),
      };

      const runner = new ModelRunner(mockWllama);
      await expect(runner.isModelCached('0.8B')).resolves.toBe(true);
      await expect(runner.isModelCached('0.8B')).resolves.toBe(true);
      expect(listMock).toHaveBeenCalledTimes(1);

      await runner.deleteModelCache();
      await expect(runner.isModelCached('0.8B')).resolves.toBe(true);
      expect(listMock).toHaveBeenCalledTimes(2);
    });

    it('uses one thread where the browser has no SharedArrayBuffer (Firefox add-on pages)', () => {
      vi.stubGlobal('SharedArrayBuffer', undefined);
      try {
        expect(computeOptimalThreads(16)).toBe(1);
        expect(computeOptimalThreads(16, { useWebGpu: true })).toBe(1);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('computeOptimalThreads scales appropriately across CPU, SMT laptops, WebGPU, and >3.5GB multi-RPC models', () => {
      expect(computeOptimalThreads(1)).toBe(1);
      expect(computeOptimalThreads(2)).toBe(1);
      expect(computeOptimalThreads(3)).toBe(2);
      expect(computeOptimalThreads(4)).toBe(3);
      expect(computeOptimalThreads(6)).toBe(4);
      expect(computeOptimalThreads(8)).toBe(4);
      expect(computeOptimalThreads(12)).toBe(6);
      expect(computeOptimalThreads(16)).toBe(12);
      expect(computeOptimalThreads(32)).toBe(12);
      expect(computeOptimalThreads(undefined)).toBe(3);

      // WebGPU mode caps threads to 2..4 so we never spawn 12 idle pthreads
      expect(computeOptimalThreads(16, { useWebGpu: true })).toBe(4);
      expect(computeOptimalThreads(4, { useWebGpu: true })).toBe(2);
      expect(computeOptimalThreads(2, { useWebGpu: true })).toBe(1);

      // <=3584 MB (4B Q4_K_M) fits in 1 WASM instance (0 RPC workers) -> full CPU threads
      expect(computeOptimalThreads(16, { approxSizeMB: 2800 })).toBe(12);
      // >3584 MB splits across ceil(size / 3584) workers
      expect(computeOptimalThreads(16, { approxSizeMB: 4500 })).toBe(6); // 12 / 2 workers = 6
      expect(computeOptimalThreads(16, { approxSizeMB: 9000 })).toBe(4); // 12 / 3 workers = 4
    });

    it('checkHardware requests high-performance adapter and rejects SwiftShader/fallback software GPUs', async () => {
      const reqAdapter = vi.fn().mockResolvedValue({
        info: {
          vendor: 'google',
          architecture: 'swiftshader',
          description: 'SwiftShader Device',
          isFallbackAdapter: true,
        },
        limits: { maxBufferSize: 1024 * 1024 * 1024 },
      });
      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        hardwareConcurrency: 16,
        gpu: { requestAdapter: reqAdapter },
      });

      try {
        const hw = await ModelRunner.checkHardware();
        expect(reqAdapter).toHaveBeenCalledWith({ powerPreference: 'high-performance' });
        expect(hw.webGpuSupported).toBe(false);
        expect(hw.isWeakDevice).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('isModelCached uses fast targeted per-shard getMetadata/getSize before falling back to list()', async () => {
      const listMock = vi.fn();
      const getNameFromURL = vi.fn(async (url: string) => `key_${url.split('/').pop()}`);
      const getMetadata = vi.fn(async (key: string) => {
        const url = MODEL_CONFIGS['2B'].shards.find((s) => key.endsWith(s.split('/').pop()!));
        return { originalURL: url, originalSize: 1000 };
      });
      const getSize = vi.fn(async () => 1000);

      const runner = new ModelRunner({
        cacheManager: { getNameFromURL, getMetadata, getSize, list: listMock },
      });

      await expect(runner.isModelCached('2B')).resolves.toBe(true);
      expect(getNameFromURL).toHaveBeenCalledTimes(3);
      expect(listMock).not.toHaveBeenCalled();
    });

    it('passes top_k: 1 greedy fast-path when temperature === 0 and omits it when temperature > 0', async () => {
      const calls: any[] = [];
      const mockWllama = {
        createCompletion: vi.fn().mockImplementation(async (opts: any) => {
          calls.push(opts);
          opts.onData?.({ choices: [{ text: 'Ok' }] });
        }),
      };
      const runner = new ModelRunner(mockWllama);
      await runner.generate('<|im_start|>user\nHi<|im_end|>\n<|im_start|>assistant\n', () => {}, {
        temperature: 0,
      });
      await runner.generate('<|im_start|>user\nHi<|im_end|>\n<|im_start|>assistant\n', () => {}, {
        temperature: 0.7,
      });

      expect(calls[0].top_k).toBe(1);
      expect(calls[1].top_k).toBeUndefined();
    });

    it('patches Qwen3.5 MTP GGUF header in-place via OPFS so wllama 4.x Model keeps OPFS sync handle binding', async () => {
      // Build a minimal synthetic GGUF v3 header containing Qwen3.5 MTP keys
      const enc = new TextEncoder();
      const buf = new Uint8Array(256);
      buf.set(enc.encode('GGUF'), 0);
      const dv = new DataView(buf.buffer);
      let off = 16;
      const k1 = 'qwen35.block_count';
      buf.set(enc.encode(k1), off);
      off += k1.length;
      dv.setUint32(off, 4, true);
      dv.setUint32(off + 4, 25, true);
      off += 8;
      const k2 = 'qwen35.nextn_predict_layers';
      buf.set(enc.encode(k2), off);
      off += k2.length;
      dv.setUint32(off, 4, true);
      dv.setUint32(off + 4, 1, true);
      off += 8;
      const k3 = 'qwen35.attention.recurrent_layers';
      buf.set(enc.encode(k3), off);

      const writes: Array<{ position: number; data: Uint8Array }> = [];
      const backing = new Uint8Array(buf);
      const mockFileHandle = {
        getFile: vi.fn(async () => new Blob([backing])),
        createWritable: vi.fn(async () => ({
          write: vi.fn(async (chunk: any) => {
            writes.push({ position: chunk.position, data: new Uint8Array(chunk.data) });
            backing.set(chunk.data, chunk.position);
          }),
          close: vi.fn(async () => {}),
        })),
      };
      const mockCacheDir = { getFileHandle: vi.fn(async () => mockFileHandle) };
      const mockOpfsRoot = { getDirectoryHandle: vi.fn(async () => mockCacheDir) };

      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        storage: { getDirectory: vi.fn(async () => mockOpfsRoot) },
      });

      try {
        const shardUrl = MODEL_CONFIGS['2B'].url;
        const status1 = await patchOpfsHeaderInPlace(shardUrl, 'mock_shard_key');
        expect(status1).toBe('patched');
        expect(writes).toHaveLength(1);
        expect(writes[0].position).toBe(0);
        // Second call sees already-patched header and does zero writes
        const status2 = await patchOpfsHeaderInPlace(shardUrl, 'mock_shard_key');
        expect(status2).toBe('clean');
        expect(writes).toHaveLength(1);
        // Verify pure byte-level patch helper also reports no further change needed
        expect(patchGgufHeaderBytes(backing)).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('never mutates GGUF headers for models with needsMtpHeaderPatch !== true and falls back to patchGgufHeaderBlob when OPFS write is unsupported', async () => {
      const enc = new TextEncoder();
      const buf = new Uint8Array(256);
      buf.set(enc.encode('GGUF'), 0);
      const dv = new DataView(buf.buffer);
      let off = 16;
      buf.set(enc.encode('qwen35.block_count'), off);
      off += 'qwen35.block_count'.length;
      dv.setUint32(off, 4, true);
      dv.setUint32(off + 4, 25, true);
      off += 8;
      buf.set(enc.encode('qwen35.nextn_predict_layers'), off);
      off += 'qwen35.nextn_predict_layers'.length;
      dv.setUint32(off, 4, true);
      dv.setUint32(off + 4, 1, true);

      // 1. Model with needsMtpHeaderPatch: false passes Model object untouched without opening or patching
      const prevNeedsPatch = MODEL_CONFIGS['0.8B'].needsMtpHeaderPatch;
      MODEL_CONFIGS['0.8B'].needsMtpHeaderPatch = false;
      try {
        const open08b = vi.fn();
        const received08b: any[] = [];
        const mockWllama08b: any = {
          unloadModel: vi.fn().mockResolvedValue(undefined),
          loadModel: vi.fn(async (arg: any) => {
            received08b.push(arg);
          }),
          loadModelFromUrl: vi.fn(async function (this: any) {
            await this.loadModel({ url: MODEL_CONFIGS['0.8B'].url, open: open08b, files: [] });
          }),
        };
        const runner08b = new ModelRunner(mockWllama08b);
        await runner08b.loadModel('0.8B');
        expect(open08b).not.toHaveBeenCalled();
        expect(received08b[0].url).toBe(MODEL_CONFIGS['0.8B'].url);
      } finally {
        MODEL_CONFIGS['0.8B'].needsMtpHeaderPatch = prevNeedsPatch;
      }

      // 2. 2B (needsMtpHeaderPatch: true) falls back to model.open() + patchGgufHeaderBlob when OPFS is unavailable
      const rawBlob = new Blob([buf]);
      const received2b: any[] = [];
      const mockWllama2b: any = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModel: vi.fn(async (arg: any) => {
          received2b.push(arg);
        }),
        loadModelFromUrl: vi.fn(async function (this: any) {
          await this.loadModel({
            url: MODEL_CONFIGS['2B'].url,
            files: [{ name: 'missing', metadata: { originalURL: MODEL_CONFIGS['2B'].url } }],
            open: async () => [rawBlob],
          });
        }),
      };
      const runner2b = new ModelRunner(mockWllama2b);
      await runner2b.loadModel('2B');
      expect(Array.isArray(received2b[0])).toBe(true);
      const patchedBytes = new Uint8Array(await received2b[0][0].arrayBuffer());
      expect(patchGgufHeaderBytes(patchedBytes)).toBe(false); // already patched!
    });

    it('checkHardware disables WebGPU on browsers lacking JSPI or sufficient storage binding size and does not poison cache on transient errors', async () => {
      let attempt = 0;
      const reqAdapter = vi.fn().mockImplementation(async () => {
        attempt++;
        if (attempt === 1) throw new Error('Transient GPU process restart');
        return {
          limits: {
            maxBufferSize: 1024 * 1024 * 1024,
            maxStorageBufferBindingSize: 64 * 1024 * 1024, // < 128 MiB -> rejected
          },
        };
      });
      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        userAgent: '',
        hardwareConcurrency: 8,
        gpu: { requestAdapter: reqAdapter },
      });

      try {
        const hw1 = await ModelRunner.checkHardware();
        expect(hw1.webGpuSupported).toBe(false);
        // Transient error must NOT poison cache -> second call retries requestAdapter
        const hw2 = await ModelRunner.checkHardware();
        expect(attempt).toBe(2);
        expect(hw2.webGpuSupported).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }

      // Real Chrome UA without WebAssembly.Suspending (JSPI) must disable WebGPU
      const reqAdapterChrome = vi.fn().mockResolvedValue({
        limits: { maxBufferSize: 2 * 1024 * 1024 * 1024, maxStorageBufferBindingSize: 512 * 1024 * 1024 },
      });
      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        userAgent: 'Mozilla/5.0 Chrome/130.0.0.0',
        hardwareConcurrency: 8,
        gpu: { requestAdapter: reqAdapterChrome },
      });
      try {
        const hwNoJspi = await ModelRunner.checkHardware();
        expect(hwNoJspi.webGpuSupported).toBe(false);
        expect(reqAdapterChrome).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('broadcasts load progress to concurrent loadModel() callers and honors waiter abort signal', async () => {
      let emitProg!: (p: { loaded: number; total: number }) => void;
      let finishLoad!: () => void;
      const mockWllama = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModelFromUrl: vi.fn(
          (_url: string, opts: any) =>
            new Promise<void>((resolve) => {
              emitProg = opts.progressCallback;
              finishLoad = resolve;
            })
        ),
      };

      const runner = new ModelRunner(mockWllama);
      const p1Updates: number[] = [];
      const p2Updates: number[] = [];
      const waiterCtrl = new AbortController();

      const load1 = runner.loadModel('2B', (p) => p1Updates.push(p.percent));
      const load2 = runner.loadModel('2B', (p) => p2Updates.push(p.percent), {
        signal: waiterCtrl.signal,
      });
      await new Promise((r) => setTimeout(r, 10));

      emitProg({ loaded: 500, total: 1000 });
      expect(p1Updates).toContain(48);
      expect(p2Updates).toContain(48);

      // Aborting waiter 2 rejects ONLY waiter 2 without cancelling load 1
      waiterCtrl.abort();
      await expect(load2).rejects.toThrow('Model loading aborted');
      finishLoad();
      await expect(load1).resolves.toBeUndefined();
      expect(runner.isModelLoaded()).toBe(true);
    });

    it('recovers from n_parallel=1 slot contention after stop() by awaiting prior generation', async () => {
      let releasePrev!: () => void;
      let callNum = 0;
      const mockWllama = {
        createCompletion: vi.fn(async (opts: any) => {
          callNum++;
          if (callNum === 1) {
            await new Promise<void>((r) => {
              releasePrev = r;
            });
            throw new Error('Generation aborted');
          }
          if (callNum === 2) {
            // Simulate llama-server busy during previous prefill teardown
            setTimeout(() => releasePrev(), 20);
            throw new Error('Model failed to start inference');
          }
          opts.onData?.({ choices: [{ text: 'Recovered cleanly.' }] });
        }),
      };

      const runner = new ModelRunner(mockWllama);
      const p1 = runner.generate('<|im_start|>user\nA<|im_end|>\n<|im_start|>assistant\n', () => {});
      await new Promise((r) => setTimeout(r, 5));
      runner.stop();
      const res2 = await runner.generate('<|im_start|>user\nB<|im_end|>\n<|im_start|>assistant\n', () => {});
      await p1.catch(() => {});

      expect(res2.text).toBe('Recovered cleanly.');
      expect(callNum).toBe(3);
    });

    it('passes reasoning:false + reasoning_budget_tokens:0 on loadModelFromUrl and chat_template_kwargs.enable_thinking:false on createChatCompletion', async () => {
      let loadOpts: any = null;
      let chatOpts: any = null;
      const mockWllama = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModelFromUrl: vi.fn(async (_u: string, opts: any) => {
          loadOpts = opts;
        }),
        createChatCompletion: vi.fn(async (opts: any) => {
          chatOpts = opts;
          opts.onData?.({ choices: [{ delta: { content: 'Auto template reply.' } }] });
        }),
      };

      const origChatFormat = MODEL_CONFIGS['0.8B'].chatFormat;
      MODEL_CONFIGS['0.8B'].chatFormat = 'auto';
      try {
        const runner = new ModelRunner(mockWllama);
        await runner.loadModel('0.8B');
        expect(loadOpts.reasoning).toBe(false);
        expect(loadOpts.reasoning_budget_tokens).toBe(0);

        const res = await runner.generate(
          '<|im_start|>user\nExplain Nf3<|im_end|>\n<|im_start|>assistant\n',
          () => {},
          { systemMessage: 'System', userMessage: 'Explain Nf3' }
        );
        expect(res.text).toBe('Auto template reply.');
        expect(chatOpts.chat_template_kwargs).toEqual({ enable_thinking: false });
        expect(chatOpts.reasoning).toBeUndefined();
      } finally {
        MODEL_CONFIGS['0.8B'].chatFormat = origChatFormat;
      }
    });

    it('flags deviceMemory <= 4 GB as weak device and does not permanently cache false in isModelCached()', async () => {
      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        hardwareConcurrency: 8,
        deviceMemory: 4,
        gpu: undefined,
      });
      try {
        const hw = await ModelRunner.checkHardware();
        expect(hw.isWeakDevice).toBe(true);
        expect(hw.deviceMemoryGB).toBe(4);
      } finally {
        vi.unstubAllGlobals();
      }

      let downloaded = false;
      const listMock = vi.fn(async () =>
        downloaded
          ? [{ name: '0.8b.gguf', size: 500, metadata: { originalURL: MODEL_CONFIGS['0.8B'].url, originalSize: 500 } }]
          : []
      );
      const runner = new ModelRunner({ cacheManager: { list: listMock } });
      await expect(runner.isModelCached('0.8B')).resolves.toBe(false);
      // Weights downloaded in another window -> next check discovers them immediately
      downloaded = true;
      await expect(runner.isModelCached('0.8B')).resolves.toBe(true);
      expect(listMock).toHaveBeenCalledTimes(2);
    });

    it('patchOpfsHeaderInPlace aborts writable swap file (never closes/commits) if write() throws', async () => {
      const enc = new TextEncoder();
      const buf = new Uint8Array(256);
      buf.set(enc.encode('GGUF'), 0);
      const dv = new DataView(buf.buffer);
      let off = 16;
      buf.set(enc.encode('qwen35.block_count'), off);
      off += 'qwen35.block_count'.length;
      dv.setUint32(off, 4, true);
      dv.setUint32(off + 4, 25, true);
      off += 8;
      buf.set(enc.encode('qwen35.nextn_predict_layers'), off);
      off += 'qwen35.nextn_predict_layers'.length;
      dv.setUint32(off, 4, true);
      dv.setUint32(off + 4, 1, true);

      const closeFn = vi.fn(async () => {});
      const abortFn = vi.fn(async () => {});
      const mockFileHandle = {
        getFile: vi.fn(async () => new Blob([buf])),
        createWritable: vi.fn(async () => ({
          write: vi.fn(async () => {
            throw new Error('QuotaExceededError');
          }),
          close: closeFn,
          abort: abortFn,
        })),
      };
      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        storage: {
          getDirectory: vi.fn(async () => ({
            getDirectoryHandle: vi.fn(async () => ({
              getFileHandle: vi.fn(async () => mockFileHandle),
            })),
          })),
        },
      });
      try {
        const res = await patchOpfsHeaderInPlace(MODEL_CONFIGS['2B'].url, 'shard1');
        expect(res).toBe('unsupported');
        expect(abortFn).toHaveBeenCalledTimes(1);
        expect(closeFn).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('serializes 3-way concurrent loadModel() switching and strips custom ModelConfig.stopTokens across split chunks', async () => {
      let inFlight = 0;
      let maxConcurrent = 0;
      const mockWllama = {
        unloadModel: vi.fn().mockResolvedValue(undefined),
        loadModelFromUrl: vi.fn(async (_u: string, opts: any) => {
          inFlight++;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          await new Promise((r) => setTimeout(r, 15));
          inFlight--;
          if (opts.signal?.aborted) throw new Error('Model loading aborted');
        }),
        createCompletion: vi.fn(async (opts: any) => {
          opts.onData?.({ choices: [{ text: 'Good move. END_' }] });
          opts.onData?.({ choices: [{ text: 'STOP trailing' }] });
        }),
      };

      const runner = new ModelRunner(mockWllama);
      const p1 = runner.loadModel('2B').catch(() => {});
      const p2 = runner.loadModel('0.8B').catch(() => {});
      const p3 = runner.loadModel('2B', undefined, { forceReload: true });
      await Promise.all([p1, p2, p3]);
      expect(maxConcurrent).toBe(1);

      const origStops = MODEL_CONFIGS['2B'].stopTokens;
      MODEL_CONFIGS['2B'].stopTokens = ['END_STOP'];
      try {
        const tokens: string[] = [];
        const res = await runner.generate(
          '<|im_start|>user\nTest<|im_end|>\n<|im_start|>assistant\n',
          (t) => tokens.push(t)
        );
        expect(res.text).toBe('Good move.  trailing');
        expect(tokens.join('')).not.toContain('END_STOP');
      } finally {
        MODEL_CONFIGS['2B'].stopTokens = origStops;
      }
    });

    it('probeModelCachedInOpfs verifies shard sizes directly in OPFS and delegates when crossOriginStorage is present', async () => {
      const { probeModelCachedInOpfs, computeWllamaOpfsKey } = await import(
        '../src/runtime/modelMetadata.js'
      );
      const url08b = MODEL_CONFIGS['0.8B'].url;
      const key08b = await computeWllamaOpfsKey(url08b);
      const files: Record<string, Blob> = {
        [key08b]: new Blob([new Uint8Array(123)]),
        [`__metadata__${key08b}`]: new Blob([
          JSON.stringify({ originalURL: url08b, originalSize: 123 }),
        ]),
      };

      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        storage: {
          getDirectory: vi.fn(async () => ({
            getDirectoryHandle: vi.fn(async () => ({
              getFileHandle: vi.fn(async (name: string) => {
                if (!files[name]) throw new Error('NotFoundError');
                return { getFile: async () => files[name] };
              }),
            })),
          })),
        },
      });
      try {
        await expect(probeModelCachedInOpfs('0.8B')).resolves.toBe(true);
        await expect(probeModelCachedInOpfs('2B')).resolves.toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }

      vi.stubGlobal('navigator', {
        ...globalThis.navigator,
        crossOriginStorage: {},
      });
      try {
        await expect(probeModelCachedInOpfs('0.8B')).resolves.toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('exposes getRuntimeInfo(), emits live GenerationMetrics + cancelDownload(), and awaits activeGenPromise before deleteModelCache teardown', async () => {
      const order: string[] = [];
      let releaseActiveGen!: () => void;

      const mockWllama = {
        unloadModel: vi.fn(async () => {
          order.push('unloadModel');
        }),
        loadModelFromUrl: vi.fn(async (_url: string, opts: any) => {
          opts.progressCallback({ loaded: 0, total: 1000 });
          await new Promise((r) => setTimeout(r, 120));
          opts.progressCallback({ loaded: 500, total: 1000 });
        }),
        createCompletion: vi
          .fn()
          .mockImplementationOnce(async (opts: any) => {
            opts.onData?.({ choices: [{ text: 'Strong ' }] });
            opts.onData?.({ choices: [{ text: 'central ' }] });
            opts.onData?.({ choices: [{ text: 'move.' }] });
          })
          .mockImplementationOnce(async () => {
            await new Promise<void>((resolve) => {
              releaseActiveGen = () => {
                order.push('genSettled');
                resolve();
              };
            });
            throw new Error('Generation aborted');
          }),
        cacheManager: {
          clear: vi.fn(async () => {
            order.push('cacheClear');
          }),
        },
      };

      const runner = new ModelRunner(mockWllama);
      const downloadUpdates: Array<{ bytesPerSec?: number; etaSeconds?: number }> = [];
      await runner.loadModel('0.8B', (p) => {
        if (p.phase === 'downloading') {
          downloadUpdates.push({ bytesPerSec: p.bytesPerSec, etaSeconds: p.etaSeconds });
        }
      });

      const info = runner.getRuntimeInfo();
      expect(info.loaded).toBe(true);
      expect(info.modelKey).toBe('0.8B');
      expect(info.backend).toBe('cpu');
      expect(info.threads).toBeGreaterThanOrEqual(1);
      expect(downloadUpdates.some((u) => (u.bytesPerSec ?? 0) > 0)).toBe(true);

      const streamedMetrics: any[] = [];
      const genRes = await runner.generate(
        '<|im_start|>user\nTest<|im_end|>\n<|im_start|>assistant\n',
        () => {},
        { onMetrics: (m) => streamedMetrics.push(m) }
      );
      expect(genRes.text).toBe('Strong central move.');
      expect(genRes.metrics.tokens).toBe(3);
      expect(genRes.metrics.backend).toBe('cpu');
      expect(genRes.metrics.tokensPerSec).toBeGreaterThan(0);
      expect(streamedMetrics.length).toBeGreaterThanOrEqual(1);

      // Start an in-flight generation, then call deleteModelCache() -> must wait for activeGenPromise before unloadModel!
      order.length = 0;
      const hangingGen = runner.generate('<|im_start|>user\nHang<|im_end|>\n<|im_start|>assistant\n', () => {});
      await new Promise((r) => setTimeout(r, 10));
      const deletePromise = runner.deleteModelCache();
      await new Promise((r) => setTimeout(r, 15));
      expect(order).not.toContain('unloadModel');
      releaseActiveGen();
      await hangingGen.catch(() => {});
      await deletePromise;
      expect(order.indexOf('genSettled')).toBeLessThan(order.indexOf('unloadModel'));
      expect(order).toContain('cacheClear');

      // cancelDownload() aborts an in-flight load cleanly
      mockWllama.loadModelFromUrl.mockImplementationOnce(async (_url: string, opts: any) => {
        await new Promise<void>((resolve) => {
          opts.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      });
      const cancelledLoad = runner.loadModel('0.8B', undefined, { forceReload: true });
      await Promise.resolve();
      runner.cancelDownload();
      await expect(cancelledLoad).rejects.toThrow('Model loading aborted');
    });

    it('downloads model shards with cache: no-store and leaves every other request alone', async () => {
      const calls: Array<[unknown, RequestInit | undefined]> = [];
      const original = globalThis.fetch;
      const desc = Object.getOwnPropertyDescriptor(navigator, 'storage');
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { getDirectory: async () => ({}) }, // the wllama constructor wants OPFS
      });
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        calls.push([input, init]);
        return new Response('');
      }) as typeof fetch;
      try {
        const runner = new ModelRunner();
        (runner as any).createWllamaInstance(true);
        (runner as any).createWllamaInstance(true);
        const shard = MODEL_CONFIGS['0.8B'].url;
        await fetch(shard, { headers: { Range: 'bytes=0-' } });
        await fetch('https://lichess.org/api/cloud-eval?fen=x', { method: 'GET' });
        expect(calls).toEqual([
          [shard, { headers: { Range: 'bytes=0-' }, cache: 'no-store' }],
          ['https://lichess.org/api/cloud-eval?fen=x', { method: 'GET' }],
        ]);
      } finally {
        globalThis.fetch = original;
        if (desc) Object.defineProperty(navigator, 'storage', desc);
        else delete (navigator as any).storage;
      }
    });

    it('saves the resume position after every download part', async () => {
      const { DOWNLOAD_CONFIG } = await import('@wllama/wllama');
      expect(DOWNLOAD_CONFIG.savePrefixEvery).toBe(32 * 1024 * 1024);
    });

    it('removes cached files of models that are no longer offered and keeps current ones', async () => {
      const meta = await import('../src/runtime/modelMetadata.js');
      const current = await meta.computeWllamaOpfsKey(MODEL_CONFIGS['2B'].shards[1]);
      const old = await meta.computeWllamaOpfsKey(
        'https://huggingface.co/joebos/Second-1.0-2B-GGUF/resolve/main/Second-1.0-2B-Q4_K_M-00001-of-00003.gguf'
      );
      const names = new Set([
        current,
        `__metadata__${current}`,
        `__metadata____partial__${current}`,
        old,
        `__metadata__${old}`,
        `__metadata____partial__${old}`,
      ]);
      const dir = {
        keys: async function* () {
          yield* [...names];
        },
        removeEntry: async (name: string) => {
          if (name === old) throw new DOMException('busy', 'NoModificationAllowedError');
          names.delete(name);
        },
      };
      const desc = Object.getOwnPropertyDescriptor(navigator, 'storage');
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
      });
      try {
        // A file that is locked by another window is skipped, not fatal.
        await meta.removeObsoleteModelFiles();
        expect([...names]).toEqual([
          current,
          `__metadata__${current}`,
          `__metadata____partial__${current}`,
          old,
        ]);
      } finally {
        if (desc) Object.defineProperty(navigator, 'storage', desc);
        else delete (navigator as any).storage;
      }
    });
  });

  it('starts a new load after a cancelled one instead of inheriting its error', async () => {
    const loadModelFromUrl = vi.fn(() => new Promise((r) => setTimeout(r, 50)));
    const runner = new ModelRunner({ loadModelFromUrl } as any);
    const first = runner.loadModel('0.8B');
    const firstResult = expect(first).rejects.toThrow('Model loading aborted');
    await new Promise((r) => setTimeout(r, 10));
    runner.abortLoad();
    await runner.loadModel('0.8B');
    await firstResult;
    expect(loadModelFromUrl).toHaveBeenCalledTimes(2);
    expect(runner.isModelLoaded()).toBe(true);
  });

  it('also cancels a load that waits for a cancelled one, so deleting the model never downloads it again', async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const log: string[] = [];
    let hasFiles = true;
    const runner = new ModelRunner({
      loadModelFromUrl: async () => {
        await wait(5);
        log.push(hasFiles ? 'load from disk' : 'download');
        await wait(60);
      },
      unloadModel: async () => {},
      modelManager: {
        clear: async () => {
          await wait(1);
          hasFiles = false;
          log.push('clear');
        },
      },
    } as any);
    const first = expect(runner.loadModel('2B')).rejects.toThrow('Model loading aborted');
    await wait(10);
    runner.abortLoad();
    const second = expect(runner.loadModel('2B')).rejects.toThrow('Model loading aborted');
    await wait(10);
    runner.abortLoad();
    await runner.deleteModelCache();
    await Promise.all([first, second]);
    await wait(80);
    expect(log).toEqual(['load from disk', 'clear']);
    expect(runner.isModelLoaded()).toBe(false);
  });

  it('continues the progress and the speed of a resumed download where it stopped', async () => {
    const MB = 1024 * 1024;
    const run = async (saved: { completeBytes: number; resumableBytes: number }, reports: number[], total: number) => {
      const seen: { mb: number; percent: number; bytesPerSec?: number }[] = [];
      const runner = new ModelRunner({
        // wllama counts the saved start of an unfinished shard at once, and finished shards not at all
        loadModelFromUrl: async (_url: string, params: any) => {
          for (const loaded of reports) {
            await new Promise((r) => setTimeout(r, 110));
            params.progressCallback({ loaded: loaded * MB, total: total * MB });
          }
        },
      } as any);
      await runner.loadModel(
        '2B',
        (p) => {
          if (p.phase === 'downloading' && p.loadedBytes > 0) {
            seen.push({ mb: Math.round(p.loadedBytes / MB), percent: p.percent, bytesPerSec: p.bytesPerSec });
          }
        },
        { forceReload: true, saved }
      );
      return seen;
    };

    const finishedShard = await run({ completeBytes: 500 * MB, resumableBytes: 500 * MB }, [5, 100, 200], 700);
    expect(finishedShard.map((p) => p.mb)).toEqual([505, 600, 700]);
    expect(finishedShard.at(-1)!.percent).toBe(95);

    const unfinishedShard = await run({ completeBytes: 0, resumableBytes: 400 * MB }, [405, 410], 508);
    expect(unfinishedShard.map((p) => p.mb)).toEqual([405, 410]);
    for (const p of unfinishedShard) expect(p.bytesPerSec).toBeLessThan(100 * MB);
  });
});
