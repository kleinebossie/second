import { describe, it, expect } from 'vitest';
import { computeStockfishThreads, ENGINE_FAILED_MESSAGE, StockfishEngine } from '../src/engine/stockfish.js';
import { parseUciInfoLine, parseUciInfoLineDetailed } from '../src/engine/uciInfo.js';

describe('Stockfish UCI Info Line Parser', () => {
  it('parses multiPV line for White to move with cp score', () => {
    const line = 'info depth 18 seldepth 24 multipv 1 score cp 45 nodes 12345 nps 500000 time 25 pv e2e4 e7e5 g1f3';
    const parsed = parseUciInfoLine(line, false); // isBlackToMove = false

    expect(parsed).not.toBeNull();
    expect(parsed?.multiPvIndex).toBe(1);
    expect(parsed?.score).toEqual({ type: 'cp', value: 45 });
    expect(parsed?.moves).toEqual(['e2e4', 'e7e5', 'g1f3']);
  });

  it('inverts cp score to White perspective when Black is to move', () => {
    // If Black is winning by 120 cp, UCI outputs score cp 120
    // From White perspective, this is -120 cp
    const line = 'info depth 18 seldepth 22 multipv 1 score cp 120 nodes 45000 pv c7c5 g1f3';
    const parsed = parseUciInfoLine(line, true); // isBlackToMove = true

    expect(parsed).not.toBeNull();
    expect(parsed?.score).toEqual({ type: 'cp', value: -120 });
    expect(parsed?.moves).toEqual(['c7c5', 'g1f3']);
  });

  it('inverts mate score to White perspective when Black is to move', () => {
    const line = 'info depth 10 seldepth 12 multipv 2 score mate 4 nodes 5000 pv d8h4 g2g3';
    const parsed = parseUciInfoLine(line, true); // isBlackToMove = true

    expect(parsed).not.toBeNull();
    expect(parsed?.multiPvIndex).toBe(2);
    expect(parsed?.score).toEqual({ type: 'mate', value: -4 });
  });

  it('parses promotion moves in PV line', () => {
    const line = 'info depth 15 multipv 1 score cp 900 pv e7e8q d8e8';
    const parsed = parseUciInfoLine(line, false);

    expect(parsed?.moves).toEqual(['e7e8q', 'd8e8']);
  });

  it('returns null for non-multipv info lines', () => {
    expect(parseUciInfoLine('info string starting search', false)).toBeNull();
    expect(parseUciInfoLine('info currmove e2e4 currmovenumber 1', false)).toBeNull();
    expect(parseUciInfoLine('info depth 5 nodes 200', false)).toBeNull();
  });

  it('parses single-PV or terminal mate-0 info lines without multipv', () => {
    const parsed = parseUciInfoLine('info depth 0 score mate 0', false);
    expect(parsed).toEqual({
      multiPvIndex: 1,
      score: { type: 'mate', value: 0 },
      moves: [],
    });
  });
});

import { vi, afterEach } from 'vitest';

describe('StockfishEngine Abort Serialization & Lifecycle', () => {
  const originalWorker = (globalThis as any).Worker;

  afterEach(() => {
    (globalThis as any).Worker = originalWorker;
  });

  function createMockWorkerClass(options: {
    ignoreStop?: boolean;
    failInit?: boolean;
    failSecondWorker?: boolean;
    onCreate?: (instance: any) => void;
  } = {}) {
    const sentCommands: string[] = [];
    let workerCount = 0;

    class MockWorker {
      private listeners = new Map<string, Set<(ev: any) => void>>();
      public terminated = false;
      private index: number;

      constructor() {
        this.index = ++workerCount;
        options.onCreate?.(this);
      }

      addEventListener(type: string, fn: (ev: any) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(fn);
      }

      removeEventListener(type: string, fn: (ev: any) => void) {
        this.listeners.get(type)?.delete(fn);
      }

      postMessage(msg: string) {
        if (this.terminated) return;
        sentCommands.push(msg);
        if (msg === 'uci') {
          if (options.failInit && this.index === 1) {
            queueMicrotask(() => this.emitType('error', new Error('wasm load failed')));
          } else if (options.failSecondWorker && this.index === 2) {
            queueMicrotask(() => this.emitType('error', new Error('js fallback failed')));
          } else {
            this.emit('uciok');
          }
        } else if (msg === 'isready') {
          this.emit('readyok');
        }
      }

      terminate() {
        this.terminated = true;
        this.listeners.clear();
      }

      emit(line: string) {
        this.emitType('message', { data: line });
      }

      emitType(type: string, payload: any) {
        for (const fn of [...(this.listeners.get(type) ?? [])]) {
          fn(payload);
        }
      }
    }

    return { MockWorker, sentCommands };
  }

  it('keeps evalQueue locked after abort until Worker emits bestmove so stale UCI output never bleeds into the next search', async () => {
    let activeWorker: any;
    const { MockWorker, sentCommands } = createMockWorkerClass({
      onCreate: (w) => {
        activeWorker = w;
      },
    });

    (globalThis as any).Worker = MockWorker;
    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 500 });

    const ac1 = new AbortController();
    const fen1 = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const fen2 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

    const p1 = engine.evaluate(fen1, { signal: ac1.signal });
    const p2 = engine.evaluate(fen2, {});

    await new Promise((r) => setTimeout(r, 15));
    expect(sentCommands).toContain(`position fen ${fen1}`);
    expect(sentCommands.filter((c) => c.startsWith('go ')).length).toBe(1);

    // Abort first evaluation; p1 resolves cleanly, Worker receives 'stop',
    // and fen2 MUST NOT start until Stockfish emits bestmove for fen1.
    ac1.abort();
    await expect(p1).resolves.toMatchObject({ fen: fen1 });
    expect(sentCommands).toContain('stop');
    expect(sentCommands).not.toContain(`position fen ${fen2}`);

    // Delayed stale info + bestmove from aborted fen1 search:
    activeWorker.emit('info depth 10 multipv 1 score cp 999 pv a2a3');
    activeWorker.emit('bestmove a2a3');

    await new Promise((r) => setTimeout(r, 10));
    // Now fen2 starts cleanly
    expect(sentCommands).toContain(`position fen ${fen2}`);
    activeWorker.emit('info depth 12 multipv 1 score cp -35 pv e7e5 g1f3');
    activeWorker.emit('bestmove e7e5');

    const res2 = await p2;
    expect(res2.fen).toBe(fen2);
    expect(res2.pvs).toEqual([{ moves: ['e7e5', 'g1f3'], score: { type: 'cp', value: 44 } }]);
    engine.terminate();
  });

  it('waits for the bestmove of a stalemate, so that the next search does not get it', async () => {
    let activeWorker: any;
    const { MockWorker, sentCommands } = createMockWorkerClass({
      onCreate: (w) => {
        activeWorker = w;
      },
    });
    (globalThis as any).Worker = MockWorker;
    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 500 });
    const fen = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
    const result = engine.evaluate(fen);
    await new Promise((r) => setTimeout(r, 15));
    const next = engine.evaluate('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    const searches = () => sentCommands.filter((c) => c.startsWith('go ')).length;
    activeWorker.emit('info depth 0 score cp 0');
    await new Promise((r) => setTimeout(r, 15));
    expect(searches()).toBe(1);
    activeWorker.emit('bestmove (none)');
    expect((await result).pvs[0].score).toMatchObject({ type: 'cp' });

    // The same worker is free for the next position
    await new Promise((r) => setTimeout(r, 15));
    expect(activeWorker.terminated).toBe(false);
    expect(searches()).toBe(2);
    activeWorker.emit('info depth 12 multipv 1 score cp 30 pv e2e4');
    activeWorker.emit('bestmove e2e4');
    expect((await next).pvs[0].moves).toEqual(['e2e4']);
    engine.terminate();
  });

  it('ignores bestmove (none) and keeps exact PVs from being overwritten by bound lines or empty PVs', async () => {
    let activeWorker: any;
    const { MockWorker } = createMockWorkerClass({
      onCreate: (w) => {
        activeWorker = w;
      },
    });
    (globalThis as any).Worker = MockWorker;

    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 500 });
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

    const p1 = engine.evaluate(fen);
    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 14 multipv 1 score cp 30 pv e2e4 e7e5');
    activeWorker.emit('info depth 15 multipv 1 score cp 90 lowerbound pv d2d4');
    activeWorker.emit('info depth 15 multipv 1 score cp 32'); // no pv
    activeWorker.emit('bestmove e2e4');
    const res1 = await p1;
    expect(res1.pvs).toEqual([{ moves: ['e2e4', 'e7e5'], score: { type: 'cp', value: 40 } }]);

    const fen2 = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
    const p2 = engine.evaluate(fen2);
    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 0 score cp 0');
    activeWorker.emit('bestmove (none)');
    const res2 = await p2;
    expect(res2.pvs).toEqual([{ moves: [], score: { type: 'cp', value: 0 } }]);
    engine.terminate();
  });

  it('recovers and releases evalQueue when safety timer fires and worker never emits bestmove', async () => {
    const workers: any[] = [];
    const { MockWorker } = createMockWorkerClass({
      onCreate: (w) => workers.push(w),
    });
    (globalThis as any).Worker = MockWorker;

    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 30 });
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

    // First search hangs past timeMs + 100 + 500ms stop timeout
    const p1 = engine.evaluate(fen, { timeMs: 20 });
    // It found nothing, so it must fail instead of reporting an equal position (0.0)
    await expect(p1).rejects.toThrow(ENGINE_FAILED_MESSAGE);
    expect(workers[0].terminated).toBe(true);

    // Second search re-initializes a fresh worker cleanly
    const p2 = engine.evaluate(fen, { timeMs: 200 });
    await new Promise((r) => setTimeout(r, 20));
    workers[1].emit('info depth 10 multipv 1 score cp 15 pv d2d4 d7d5');
    workers[1].emit('bestmove d2d4');
    const res2 = await p2;
    expect(res2.pvs[0].moves).toEqual(['d2d4', 'd7d5']);
    engine.terminate();
  });

  it('settles in-flight evaluate() immediately when terminate() is called', async () => {
    const { MockWorker } = createMockWorkerClass();
    (globalThis as any).Worker = MockWorker;

    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 5000 });
    const p1 = engine.evaluate('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    const outcome = expect(p1).rejects.toThrow(ENGINE_FAILED_MESSAGE);
    await new Promise((r) => setTimeout(r, 15));
    engine.terminate();

    // A stopped search has no score, and 0.00 would read as an equal position
    await outcome;
  });

  it('clears readyPromise when both primary and fallback workers fail to load so retries work', async () => {
    let fail = true;
    const { MockWorker } = createMockWorkerClass({
      failInit: true,
      failSecondWorker: true,
      onCreate: () => {},
    });

    class RetryableMockWorker extends MockWorker {
      override postMessage(msg: string) {
        if (!fail) {
          if (msg === 'uci') this.emit('uciok');
          else if (msg === 'isready') this.emit('readyok');
          return;
        }
        super.postMessage(msg);
      }
    }

    (globalThis as any).Worker = RetryableMockWorker;
    const engine = new StockfishEngine({ workerScriptUrl: '/engine/stockfish-18-lite-single.js' });

    await expect(engine.init()).rejects.toThrow();
    fail = false;
    await expect(engine.init()).resolves.toBeUndefined();
    engine.terminate();
  });

  it('caches evaluations by normalized FEN, allows multiPv=1 to reuse multiPv=3, and sends MultiPV only when changed', async () => {
    let activeWorker: any;
    const { MockWorker, sentCommands } = createMockWorkerClass({
      onCreate: (w) => {
        activeWorker = w;
      },
    });
    (globalThis as any).Worker = MockWorker;

    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 500 });
    const fen1 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const fen1DiffClock = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 4 12';

    const p1 = engine.evaluate(fen1, { multiPv: 3 });
    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 18 multipv 1 score cp -20 pv c7c5 g1f3');
    activeWorker.emit('info depth 18 multipv 2 score cp -25 pv e7e5 g1f3');
    activeWorker.emit('bestmove c7c5');
    const r1 = await p1;
    expect(r1.pvs).toHaveLength(2);

    // Same normalized FEN with multiPv=1 hits cache immediately without Worker command
    const commandsBeforeCacheHit = sentCommands.length;
    const r2 = await engine.evaluate(fen1DiffClock, { multiPv: 1 });
    expect(r2.fen).toBe(fen1DiffClock);
    expect(r2.pvs).toEqual([{ moves: ['c7c5', 'g1f3'], score: { type: 'cp', value: 25 } }]);
    expect(sentCommands.length).toBe(commandsBeforeCacheHit);

    // Different FEN with same multiPv=3 skips redundant setoption MultiPV
    const fen2 = 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const p3 = engine.evaluate(fen2, { multiPv: 3 });
    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 18 multipv 1 score cp 25 pv g1f3');
    activeWorker.emit('bestmove g1f3');
    await p3;

    const multiPvCmds = sentCommands.filter((c) => c.startsWith('setoption name MultiPV'));
    expect(multiPvCmds).toEqual(['setoption name MultiPV value 3']);

    // Requesting multiPv=1 for a new FEN DOES send MultiPV=1, and subsequent multiPv=3 misses 1-PV cache
    const fen3 = 'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
    const p4 = engine.evaluate(fen3, { multiPv: 1 });
    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 18 multipv 1 score cp -15 pv d7d6');
    activeWorker.emit('bestmove d7d6');
    await p4;

    const p5 = engine.evaluate(fen3, { multiPv: 3 });
    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 18 multipv 1 score cp -15 pv d7d6');
    activeWorker.emit('info depth 18 multipv 2 score cp -22 pv b8c6');
    activeWorker.emit('bestmove d7d6');
    const r5 = await p5;
    expect(r5.pvs).toHaveLength(2);

    const multiPvCmdsAfter = sentCommands.filter((c) => c.startsWith('setoption name MultiPV'));
    expect(multiPvCmdsAfter).toEqual([
      'setoption name MultiPV value 3',
      'setoption name MultiPV value 1',
      'setoption name MultiPV value 3',
    ]);

    engine.terminate();
  });

  it('asks for Chess960 castling moves only when the position needs them', async () => {
    let activeWorker: any;
    const { MockWorker, sentCommands } = createMockWorkerClass({
      onCreate: (w) => {
        activeWorker = w;
      },
    });
    (globalThis as any).Worker = MockWorker;
    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 500 });
    const standard = 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1';
    const chess960 = '1rk2r2/pppppppp/8/8/8/8/PPPPPPPP/1RK2R2 w FBfb - 0 1';
    const castled = '1rk2r2/pppppppp/8/8/8/8/PPPPPPPP/1R3RK1 b - - 1 1';
    for (const [i, fen] of [standard, chess960, castled].entries()) {
      const search = engine.evaluate(fen, { multiPv: 3 });
      await vi.waitFor(() => expect(sentCommands.filter((c) => c.startsWith('go '))).toHaveLength(i + 1));
      activeWorker.emit('info depth 18 multipv 1 score cp 0 pv c1f1');
      activeWorker.emit('bestmove c1f1');
      await search;
    }
    expect(sentCommands.filter((c) => c.includes('Chess960'))).toEqual([
      'setoption name UCI_Chess960 value true',
      'setoption name UCI_Chess960 value false',
    ]);
    engine.terminate();
  });

  it('sets 32 MB Hash table on uciok, deduplicates in-flight searches with isolated abort signals, and supports evaluateAux parallel worker', async () => {
    const workers: any[] = [];
    const { MockWorker, sentCommands } = createMockWorkerClass({
      onCreate: (w) => workers.push(w),
    });
    (globalThis as any).Worker = MockWorker;
    vi.stubGlobal('navigator', { ...globalThis.navigator, hardwareConcurrency: 8 });

    try {
      const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 500 });
      const fenA = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
      const fenB = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';

      // Two concurrent calls for the same FEN deduplicate to a single Worker search
      const ctrl1 = new AbortController();
      const ctrl2 = new AbortController();
      const p1 = engine.evaluate(fenA, { multiPv: 3, signal: ctrl1.signal });
      const p2 = engine.evaluate(fenA, { multiPv: 1, signal: ctrl2.signal });

      // Launch aux search on fenB concurrently -> spawns 2nd Worker on >=4 cores
      const pAux = engine.evaluateAux(fenB, { multiPv: 1 });
      await new Promise((r) => setTimeout(r, 20));

      expect(sentCommands).toContain('setoption name Hash value 32');
      expect(workers).toHaveLength(2);
      const goFenA = sentCommands.filter((c) => c === `position fen ${fenA}`);
      expect(goFenA).toHaveLength(1);

      // Aborting only waiter 1 must NOT abort waiter 2's shared search
      ctrl1.abort();
      const r1 = await p1;
      expect(r1.pvs[0].moves).toEqual([]);

      workers[0].emit('info depth 18 multipv 1 score cp -18 pv e7e5 g1f3');
      workers[0].emit('info depth 18 multipv 2 score cp -24 pv c7c5 g1f3');
      workers[0].emit('bestmove e7e5');

      workers[1].emit('info depth 18 multipv 1 score cp 22 pv g1f3 b8c6');
      workers[1].emit('bestmove g1f3');

      const [r2, rAux] = await Promise.all([p2, pAux]);
      expect(r2.pvs).toEqual([{ moves: ['e7e5', 'g1f3'], score: { type: 'cp', value: 23 } }]);
      expect(rAux.pvs).toEqual([{ moves: ['g1f3', 'b8c6'], score: { type: 'cp', value: 28 } }]);

      // Aux result is cached on primary engine (zero extra commands)
      expect(engine.getCached(fenB, { multiPv: 1 })?.pvs).toEqual(rAux.pvs);

      // Terminating primary also terminates aux worker
      engine.terminate();
      expect(workers[0].terminated).toBe(true);
      expect(workers[1].terminated).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('allows a new search for the same FEN immediately after all previous waiters abort', async () => {
    let activeWorker: any;
    const { MockWorker } = createMockWorkerClass({
      onCreate: (w) => {
        activeWorker = w;
      },
    });
    (globalThis as any).Worker = MockWorker;

    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 500 });
    const fen = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';

    const ctrl = new AbortController();
    const p1 = engine.evaluate(fen, { multiPv: 3, signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 15));
    ctrl.abort();
    // Immediately start a fresh search for the exact same FEN before worker emits bestmove
    const p2 = engine.evaluate(fen, { multiPv: 3 });
    await p1;
    activeWorker.emit('bestmove (none)'); // finishes aborted search
    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 18 multipv 1 score cp -10 pv d7d5 c2c4');
    activeWorker.emit('bestmove d7d5');

    const r2 = await p2;
    expect(r2.pvs).toEqual([{ moves: ['d7d5', 'c2c4'], score: { type: 'cp', value: 13 } }]);
    engine.terminate();
  });

  it('deduplicates concurrent evaluate() against an in-flight evaluateAux() search and configures Threads on multi-threaded workers', async () => {
    const workers: any[] = [];
    const { MockWorker, sentCommands } = createMockWorkerClass({
      onCreate: (w) => workers.push(w),
    });
    (globalThis as any).Worker = MockWorker;
    vi.stubGlobal('navigator', { ...globalThis.navigator, hardwareConcurrency: 8 });

    try {
      expect(computeStockfishThreads(1)).toBe(1);
      expect(computeStockfishThreads(4)).toBe(2);
      expect(computeStockfishThreads(8)).toBe(4);
      expect(computeStockfishThreads(16)).toBe(4);

      // 1. Single-threaded engine: evaluateAux registers in inFlightByFen so evaluate() joins it
      const stEngine = new StockfishEngine({
        workerScriptUrl: '/mock-st.js',
        defaultTimeMs: 500,
        multiThread: false,
      });
      const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
      const pAux = stEngine.evaluateAux(fen, { multiPv: 1 });
      const pJoin = stEngine.evaluate(fen, { multiPv: 1 });
      await new Promise((r) => setTimeout(r, 20));

      // Only the aux worker was spawned (primary never duplicated the search)
      expect(workers).toHaveLength(1);
      workers[0].emit('info depth 18 multipv 1 score cp 25 pv g1f3 b8c6');
      workers[0].emit('bestmove g1f3');
      const [rAux, rJoin] = await Promise.all([pAux, pJoin]);
      expect(rAux.pvs).toEqual(rJoin.pvs);
      stEngine.terminate();

      // 2. Multi-threaded engine sends Threads option on uciok and routes evaluateAux to primary
      const mtEngine = new StockfishEngine({
        workerScriptUrl: '/engine/stockfish-18-lite.js',
        defaultTimeMs: 500,
        multiThread: true,
      });
      expect(mtEngine.isUsingMultiThread()).toBe(true);
      await mtEngine.init();
      expect(sentCommands).toContain('setoption name Threads value 4');
      expect(sentCommands).toContain('setoption name Hash value 32');
      mtEngine.terminate();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back to single-thread worker when primary worker init times out or throws synchronously', async () => {
    let workerNum = 0;
    const urls: string[] = [];

    class HangThenOkWorker {
      private listeners: Array<(ev: any) => void> = [];
      terminated = false;
      constructor(url: string) {
        urls.push(url);
        workerNum++;
      }
      addEventListener(type: string, fn: any) {
        if (type === 'message') this.listeners.push(fn);
      }
      removeEventListener(type: string, fn: any) {
        if (type === 'message') this.listeners = this.listeners.filter((l) => l !== fn);
      }
      postMessage(msg: string) {
        // Worker 1 hangs forever; Worker 2 (fallback) responds cleanly
        if (workerNum === 2) {
          if (msg === 'uci') {
            this.listeners.forEach((l) => {
              l({ data: 'uciok' });
            });
          }
          if (msg === 'isready') {
            this.listeners.forEach((l) => {
              l({ data: 'readyok' });
            });
          }
        }
      }
      terminate() {
        this.terminated = true;
      }
    }

    (globalThis as any).Worker = HangThenOkWorker;
    const engine = new StockfishEngine({
      workerScriptUrl: '/engine/stockfish-18-lite.js',
      multiThread: true,
      initTimeoutMs: 35,
    });
    await engine.init();
    expect(urls).toEqual(['/engine/stockfish-18-lite.js', '/engine/stockfish-18-lite-single.js']);
    expect(engine.isUsingMultiThread()).toBe(false);
    // After MT->ST fallback, a subsequent crash + re-init goes straight to ST without retrying broken MT worker
    engine.terminate();
    workerNum = 1; // next worker is workerNum === 2 so it responds immediately
    await engine.init();
    expect(urls).toEqual([
      '/engine/stockfish-18-lite.js',
      '/engine/stockfish-18-lite-single.js',
      '/engine/stockfish-18-lite-single.js',
    ]);
    engine.terminate();

    // Synchronous Worker throw rejects cleanly instead of faking readiness
    (globalThis as any).Worker = class {
      constructor() {
        throw new Error('CSP blocked worker');
      }
    };
    const badEngine = new StockfishEngine({ workerScriptUrl: '/engine/stockfish-18-lite-single.js' });
    await expect(badEngine.init()).rejects.toThrow('CSP blocked worker');
  });

  it('goes to the single-thread worker when the other one crashes in two searches in a row', async () => {
    const FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const urls: string[] = [];
    let isHealthy = false;
    class CrashingWorker {
      private listeners: Record<string, ((ev: any) => void)[]> = {};
      constructor(private url: string) {
        urls.push(url);
      }
      addEventListener(type: string, fn: any) {
        this.listeners[type] = [...(this.listeners[type] ?? []), fn];
      }
      removeEventListener(type: string, fn: any) {
        this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== fn);
      }
      emit(type: string, event: unknown) {
        queueMicrotask(() => { for (const l of this.listeners[type] ?? []) l(event); });
      }
      postMessage(msg: string) {
        if (msg === 'uci') this.emit('message', { data: 'uciok' });
        if (msg === 'isready') this.emit('message', { data: 'readyok' });
        if (!msg.startsWith('go')) return;
        if (!isHealthy && !this.url.includes('single')) {
          this.emit('error', new Error('memory access out of bounds'));
          return;
        }
        this.emit('message', { data: 'info depth 12 multipv 1 score cp 20 nps 5 pv e7e5' });
        this.emit('message', { data: 'bestmove e7e5' });
      }
      terminate() {
        this.listeners = {};
      }
    }
    (globalThis as any).Worker = CrashingWorker;
    const engine = new StockfishEngine({ workerScriptUrl: '/engine/stockfish-18-lite.js', multiThread: true });
    const search = (fen = FEN) => engine.evaluate(fen, { depth: 12, multiPv: 1 }).then(() => 'ok', () => 'failed');
    expect(await search()).toBe('failed');
    // One crash is no reason yet, and a good search in between starts the count again
    isHealthy = true;
    expect(await search()).toBe('ok');
    isHealthy = false;
    expect(await search(FEN.replace('4P3', '3P4'))).toBe('failed');
    expect(engine.isUsingMultiThread()).toBe(true);
    expect(await search(FEN.replace('4P3', '3P4'))).toBe('failed');
    expect(engine.isUsingMultiThread()).toBe(false);
    expect(await search(FEN.replace('4P3', '3P4'))).toBe('ok');
    expect(urls.at(-1)).toContain('single');
    engine.terminate();
  });

  it('parses depth/nps telemetry, streams onProgress updates, validates achieved depth in cache, and preempts low-priority searches', async () => {
    const detailed = parseUciInfoLineDetailed(
      'info depth 18 seldepth 25 multipv 1 score cp 42 nodes 200000 nps 1500000 time 133 pv e2e4 e7e5',
      false
    );
    expect(detailed).toEqual({
      multiPvIndex: 1,
      score: { type: 'cp', value: 42 },
      moves: ['e2e4', 'e7e5'],
      isBound: false,
      depth: 18,
      nps: 1500000,
    });

    let activeWorker: any;
    const { MockWorker, sentCommands } = createMockWorkerClass({
      onCreate: (w) => {
        activeWorker = w;
      },
    });
    (globalThis as any).Worker = MockWorker;

    const engine = new StockfishEngine({
      workerScriptUrl: '/mock.js',
      defaultDepth: 18,
      defaultTimeMs: 2000,
    });

    const fenLow = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const fenHigh = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
    const progressDepths: number[] = [];

    // 1. Start a low-priority speculative pre-eval
    const pLow = engine.evaluate(fenLow, { priority: 'low', multiPv: 1 });
    const lowOutcome = expect(pLow).rejects.toThrow(ENGINE_FAILED_MESSAGE);
    await new Promise((r) => setTimeout(r, 15));
    expect(sentCommands).toContain(`position fen ${fenLow}`);

    // 2. High-priority user search arrives -> immediately preempts low-priority search with 'stop'
    const pHigh = engine.evaluate(fenHigh, {
      priority: 'high',
      multiPv: 1,
      onProgress: (partial) => {
        if (partial.depth) progressDepths.push(partial.depth);
      },
    });
    expect(sentCommands).toContain('stop');
    // The low-priority search ends without a score, worker waits for bestmove before starting fenHigh
    await lowOutcome;
    expect(sentCommands).not.toContain(`position fen ${fenHigh}`);

    activeWorker.emit('bestmove (none)');
    await new Promise((r) => setTimeout(r, 15));
    expect(sentCommands).toContain(`position fen ${fenHigh}`);

    activeWorker.emit('info depth 10 multipv 1 score cp -15 nps 900000 pv d7d5 c2c4');
    activeWorker.emit('info depth 18 multipv 1 score cp -22 nps 1200000 pv d7d5 c2c4 e7e6');
    activeWorker.emit('bestmove d7d5');

    const resHigh = await pHigh;
    expect(resHigh.depth).toBe(18);
    expect(resHigh.nps).toBe(1200000);
    expect(resHigh.source).toBe('local');
    expect(progressDepths).toEqual([10, 18]);

    // Achieved depth 18 satisfies cache even with larger timeMs request
    const cmdCount = sentCommands.length;
    const cachedHit = await engine.evaluate(fenHigh, { depth: 18, timeMs: 5000, multiPv: 1 });
    expect(cachedHit.depth).toBe(18);
    expect(cachedHit.source).toBe('local');
    expect(sentCommands.length).toBe(cmdCount);

    // A short search that only achieved depth 11 does NOT satisfy a deeper depth-18 + higher-timeMs lookup
    const fenShallow = 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const pShallow = engine.evaluate(fenShallow, { depth: 18, timeMs: 200, multiPv: 1 });
    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 11 multipv 1 score cp 20 pv g1f3');
    activeWorker.emit('bestmove g1f3');
    const rShallow = await pShallow;
    expect(rShallow.depth).toBe(11);
    expect(engine.getCached(fenShallow, { depth: 18, timeMs: 2000, multiPv: 1 })).toBeNull();
    expect(engine.getCached(fenShallow, { depth: 11, timeMs: 2000, multiPv: 1 })?.depth).toBe(11);

    // Avoid -0 when inverting mate 0 / cp 0 for Black to move
    const mateZeroBlack = parseUciInfoLineDetailed('info depth 0 score mate 0', true);
    expect(mateZeroBlack).not.toBeNull();
    expect(Object.is(mateZeroBlack?.score.value, 0)).toBe(true);
    expect(Object.is(mateZeroBlack?.score.value, -0)).toBe(false);

    // Re-requesting a preempted FEN synchronously in the same tick must NOT join the cancelled entry
    const fenPreempted = 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const fenInterrupter = 'rnbqkbnr/pp1ppppp/8/2p5/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2';
    const pLowVictim = engine.evaluate(fenPreempted, { priority: 'low', multiPv: 1 });
    await new Promise((r) => setTimeout(r, 15));
    // High-priority interrupter preempts fenPreempted synchronously
    const pInterrupter = engine.evaluate(fenInterrupter, { priority: 'high', multiPv: 1 });
    // Immediately re-request fenPreempted in the same tick -> must enqueue a fresh search, not join cancelled victim
    const pReRequested = engine.evaluate(fenPreempted, { priority: 'high', multiPv: 1 });

    await expect(pLowVictim).rejects.toThrow(ENGINE_FAILED_MESSAGE);
    activeWorker.emit('bestmove (none)'); // finishes preempted low search
    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 14 multipv 1 score cp 15 pv d4c5');
    activeWorker.emit('bestmove d4c5');
    await pInterrupter;

    await new Promise((r) => setTimeout(r, 15));
    activeWorker.emit('info depth 16 multipv 1 score cp 30 pv e4d5 d8d5');
    activeWorker.emit('bestmove e4d5');
    const resReRequested = await pReRequested;
    expect(resReRequested.pvs).toEqual([{ moves: ['e4d5', 'd8d5'], score: { type: 'cp', value: 38 } }]);

    engine.terminate();
  });

  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const AFTER_D4 = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
  const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

  it('settles searches that still wait in the queue when terminate() is called', async () => {
    const { MockWorker } = createMockWorkerClass();
    (globalThis as any).Worker = MockWorker;
    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 5000 });
    const running = engine.evaluate(START);
    const queued = engine.evaluate(AFTER_E4);
    await tick();
    engine.terminate();

    const outcome = await Promise.race([Promise.allSettled([running, queued]), tick(100).then(() => 'hangs')]);
    expect(outcome).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
  });

  it('does not run two searches at once after terminate() during start-up', async () => {
    const workers: any[] = [];
    const { MockWorker, sentCommands } = createMockWorkerClass({ onCreate: (w) => workers.push(w) });
    let silent = true;
    class SlowWorker extends MockWorker {
      override postMessage(msg: string) {
        if (!silent) super.postMessage(msg);
      }
    }
    (globalThis as any).Worker = SlowWorker;
    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 5000 });
    const first = engine.evaluate(START).catch(() => 'terminated');
    await tick(5);
    engine.terminate();
    silent = false;
    const second = engine.evaluate(AFTER_E4);
    const third = engine.evaluate(AFTER_D4);
    expect(await first).toBe('terminated');
    await tick();

    expect(sentCommands.filter((c) => c.startsWith('go '))).toHaveLength(1);
    const last = workers[workers.length - 1];
    last.emit('info depth 18 multipv 1 score cp 30 pv e7e5');
    last.emit('bestmove e7e5');
    await tick(5);
    last.emit('info depth 18 multipv 1 score cp 20 pv d7d5');
    last.emit('bestmove d7d5');
    expect((await second).pvs[0].moves).toEqual(['e7e5']);
    expect((await third).pvs[0].moves).toEqual(['d7d5']);
    engine.terminate();
  });

  it('rejects when the worker crashes before it found anything, instead of reporting 0.0', async () => {
    const workers: any[] = [];
    const { MockWorker } = createMockWorkerClass({ onCreate: (w) => workers.push(w) });
    (globalThis as any).Worker = MockWorker;
    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 5000 });
    const crashed = engine.evaluate(START);
    const next = engine.evaluate(AFTER_E4);
    void crashed.catch(() => {});
    await tick();
    workers[0].emitType('error', new Error('out of memory'));

    await expect(crashed).rejects.toThrow(ENGINE_FAILED_MESSAGE);
    await tick();
    workers[1].emit('info depth 18 multipv 1 score cp 30 pv e7e5');
    workers[1].emit('bestmove e7e5');
    expect((await next).pvs[0].moves).toEqual(['e7e5']);
    engine.terminate();
  });

  it('rejects a best move without a score, and searches again next time', async () => {
    const workers: any[] = [];
    const { MockWorker } = createMockWorkerClass({ onCreate: (w) => workers.push(w) });
    (globalThis as any).Worker = MockWorker;
    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 5000 });
    const first = engine.evaluate(START);
    void first.catch(() => {});
    await tick();
    workers[0].emit('bestmove e2e4');
    await expect(first).rejects.toThrow(ENGINE_FAILED_MESSAGE);
    expect(engine.getCached(START)).toBeNull();
    const second = engine.evaluate(START);
    await tick();
    workers[0].emit('info depth 18 multipv 1 score cp 30 pv e2e4');
    workers[0].emit('bestmove e2e4');
    expect((await second).pvs[0].score).toEqual({ type: 'cp', value: 38 });
    engine.terminate();
  });

  it('does not cache what the second worker found before it crashed', async () => {
    const workers: any[] = [];
    const { MockWorker } = createMockWorkerClass({ onCreate: (w) => workers.push(w) });
    (globalThis as any).Worker = MockWorker;
    vi.stubGlobal('navigator', { ...globalThis.navigator, hardwareConcurrency: 8 });
    try {
      const engine = new StockfishEngine({ workerScriptUrl: '/mock.js', defaultTimeMs: 5000 });
      const partial = engine.evaluateAux(AFTER_E4, { multiPv: 1 });
      await tick();
      workers[0].emit('info depth 3 multipv 1 score cp 90 pv a7a6');
      workers[0].emitType('error', new Error('out of memory'));
      expect((await partial).depth).toBe(3);
      expect(engine.getCached(AFTER_E4, { multiPv: 1 })).toBeNull();
      engine.terminate();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps evaluations apart when the 50-move rule is near', () => {
    const engine = new StockfishEngine({ workerScriptUrl: '/mock.js' });
    const rook = '8/8/8/4k3/8/8/4K3/7R w - -';
    engine.seedCache(`${rook} 10 60`, { fen: '', pvs: [{ moves: ['h1h5'], score: { type: 'cp', value: 900 } }], depth: 20 });
    expect(engine.getCached(`${rook} 12 61`, { multiPv: 1 })?.pvs[0].score.value).toBe(900);
    expect(engine.getCached(`${rook} 98 104`, { multiPv: 1 })).toBeNull();
  });
});
