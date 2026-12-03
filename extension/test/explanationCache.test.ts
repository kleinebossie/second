import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  makeExplanationCacheKey,
  getCachedExplanation,
  putCachedExplanation,
  updateCachedExplanationVote,
  listRecentExplanations,
  clearExplanationCache,
  MAX_EXPLANATION_CACHE_ENTRIES,
  type CachedExplanationEntry,
} from '../src/storage/explanationCache.js';

function createMockChromeStorage() {
  const store: Record<string, any> = {};
  return {
    store,
    api: {
      storage: {
        local: {
          get: vi.fn((keys: string[], cb: (res: Record<string, any>) => void) => {
            const out: Record<string, any> = {};
            for (const k of keys) {
              if (k in store) out[k] = structuredClone(store[k]);
            }
            cb(out);
          }),
          set: vi.fn((items: Record<string, any>, cb: () => void) => {
            for (const [k, v] of Object.entries(items)) {
              store[k] = structuredClone(v);
            }
            cb();
          }),
          remove: vi.fn((keys: string[], cb: () => void) => {
            for (const k of keys) delete store[k];
            cb();
          }),
        },
        onChanged: {
          addListener: vi.fn(),
        },
      },
      runtime: {
        lastError: undefined as any,
      },
    },
  };
}

function makeEntry(overrides: Partial<CachedExplanationEntry> = {}): CachedExplanationEntry {
  const fenBefore = overrides.fenBefore ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const moveUci = overrides.moveUci ?? 'e2e4';
  const level = overrides.level ?? 'club';
  const detail = overrides.detail ?? 'short';
  const modelKey = overrides.modelKey ?? '2B';
  const key = overrides.key ?? makeExplanationCacheKey(fenBefore, moveUci, level, detail, modelKey, true);
  return {
    key,
    fenBefore,
    fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    moveUci,
    moveSan: 'e4',
    ply: 1,
    gameId: 'game1234',
    level,
    detail,
    modelKey,
    text: '1. e4 stakes out the center and opens lines for the queen and light-squared bishop.',
    verdict: 'Best',
    verdictTone: 'best',
    scoreBeforeText: '+0.2',
    scoreAfterText: '+0.2',
    explanationId: 'exp_1',
    vote: null,
    timestamp: 1000,
    ...overrides,
  };
}

describe('Persistent Bounded LRU Explanation Cache', () => {
  const originalChrome = (globalThis as any).chrome;

  beforeEach(async () => {
    const mock = createMockChromeStorage();
    (globalThis as any).chrome = mock.api;
    await clearExplanationCache();
  });

  afterEach(() => {
    (globalThis as any).chrome = originalChrome;
  });

  it('builds deterministic cache keys differentiating move, level, detail, model, and cloudEval', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const k1 = makeExplanationCacheKey(fen, 'e2e4', 'club', 'short', '2B', true);
    const k2 = makeExplanationCacheKey(fen, 'E2E4', 'club', 'short', '2B', true);
    const k3 = makeExplanationCacheKey(fen, 'e2e4', 'beginner', 'short', '2B', true);
    const k4 = makeExplanationCacheKey(fen, 'e2e4', 'club', 'long', '2B', true);
    const k5 = makeExplanationCacheKey(fen, 'e2e4', 'club', 'short', '2B', false);

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe(k4);
    expect(k1).not.toBe(k5);
  });

  it('persists entries across simulated panel reopens and preserves votes, evals, and metrics', async () => {
    const mock1 = createMockChromeStorage();
    (globalThis as any).chrome = mock1.api;

    const entry = makeEntry({
      explanationId: 'exp_persist',
      evalBefore: { fen: 'f1', pvs: [{ moves: ['e2e4'], score: { type: 'cp', value: 25 } }], depth: 20, source: 'local' },
      metrics: { tokens: 42, tokensPerSec: 28.5, ttftMs: 180, totalMs: 1650, backend: 'webgpu' },
    });

    await putCachedExplanation(entry);
    const updated = await updateCachedExplanationVote(entry.key, 'up');
    expect(updated).toBe(true);
    expect(await updateCachedExplanationVote('missing_key', 'down')).toBe(false);

    // Simulate closing and reopening the sidepanel with a fresh chrome.storage.local wrapper backed by the same persisted store
    const mock2 = createMockChromeStorage();
    Object.assign(mock2.store, structuredClone(mock1.store));
    (globalThis as any).chrome = mock2.api;

    const restored = await getCachedExplanation(entry.key);
    expect(restored).not.toBeNull();
    expect(restored?.explanationId).toBe('exp_persist');
    expect(restored?.vote).toBe('up');
    expect(restored?.evalBefore?.depth).toBe(20);
    expect(restored?.metrics?.tokensPerSec).toBe(28.5);
  });

  it('lists recent explanations newest-first with optional gameId filtering and limit', async () => {
    await putCachedExplanation(makeEntry({ key: 'k1', gameId: 'gA', moveSan: 'e4', timestamp: 100 }));
    await putCachedExplanation(makeEntry({ key: 'k2', gameId: 'gB', moveSan: 'd4', timestamp: 300 }));
    await putCachedExplanation(makeEntry({ key: 'k3', gameId: 'gA', moveSan: 'Nf3', timestamp: 200 }));

    const all = await listRecentExplanations();
    expect(all.map((e) => e.key)).toEqual(['k2', 'k3', 'k1']);

    const onlyGameA = await listRecentExplanations('gA');
    expect(onlyGameA.map((e) => e.key)).toEqual(['k3', 'k1']);

    const limited = await listRecentExplanations(undefined, 2);
    expect(limited.map((e) => e.key)).toEqual(['k2', 'k3']);
  });

  it('evicts the least-recently-used entry beyond MAX_EXPLANATION_CACHE_ENTRIES (120)', async () => {
    for (let i = 0; i < MAX_EXPLANATION_CACHE_ENTRIES; i++) {
      await putCachedExplanation(makeEntry({ key: `k_${i}`, timestamp: i }));
    }
    // Touch k_0 so k_1 becomes the oldest LRU entry
    expect(await getCachedExplanation('k_0')).not.toBeNull();

    // Insert 121st entry -> should evict k_1 while retaining k_0 and k_120
    await putCachedExplanation(makeEntry({ key: 'k_overflow', timestamp: 9999 }));

    expect(await getCachedExplanation('k_0')).not.toBeNull();
    expect(await getCachedExplanation('k_1')).toBeNull();
    expect(await getCachedExplanation('k_overflow')).not.toBeNull();
  });

  it('falls back gracefully to localStorage when chrome.storage.local is unavailable', async () => {
    const lsMap = new Map<string, string>();
    const originalLs = (globalThis as any).localStorage;
    (globalThis as any).chrome = undefined;
    (globalThis as any).localStorage = {
      getItem: (k: string) => lsMap.get(k) ?? null,
      setItem: (k: string, v: string) => lsMap.set(k, v),
      removeItem: (k: string) => lsMap.delete(k),
    };

    try {
      await clearExplanationCache();
      const entry = makeEntry({ key: 'ls_key', text: 'Stored in localStorage' });
      await putCachedExplanation(entry);
      const found = await getCachedExplanation('ls_key');
      expect(found?.text).toBe('Stored in localStorage');
      await clearExplanationCache();
      expect(await getCachedExplanation('ls_key')).toBeNull();
    } finally {
      (globalThis as any).localStorage = originalLs;
    }
  });
});
