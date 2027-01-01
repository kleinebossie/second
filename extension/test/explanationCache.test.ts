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
import { MODEL_NAME } from '../src/runtime/modelShards.js';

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
  const modelKey = overrides.modelKey ?? MODEL_NAME;
  const key = overrides.key ?? makeExplanationCacheKey(fenBefore, moveUci, level, detail, true);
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

  it('builds deterministic cache keys differentiating move, level, detail, and cloudEval', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const k1 = makeExplanationCacheKey(fen, 'e2e4', 'club', 'short', true);
    const k2 = makeExplanationCacheKey(fen, 'E2E4', 'club', 'short', true);
    const k3 = makeExplanationCacheKey(fen, 'e2e4', 'beginner', 'short', true);
    const k4 = makeExplanationCacheKey(fen, 'e2e4', 'club', 'long', true);
    const k5 = makeExplanationCacheKey(fen, 'e2e4', 'club', 'short', false);

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe(k4);
    expect(k1).not.toBe(k5);
  });

  it('does not reuse explanations from before the last change to the claim check', () => {
    const revision = Number(/\0r(\d+)$/.exec(makeExplanationCacheKey('fen', 'e2e4', 'club', 'short', true))?.[1]);
    expect(revision).toBeGreaterThanOrEqual(4);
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

  it.each(['2B', '0.8B'])('still opens an explanation that version 1.2 saved with the %s model', async (modelKey) => {
    const now = makeEntry();
    const old = makeEntry({ modelKey, key: now.key.replace(`\0${MODEL_NAME}\0`, `\0${modelKey}\0`), explanationId: 'exp_old' });
    expect(old.key).not.toBe(now.key);
    await putCachedExplanation(old);

    expect(await listRecentExplanations()).toMatchObject([{ explanationId: 'exp_old', modelKey, text: old.text }]);
    expect(await getCachedExplanation(old.key)).toMatchObject({ explanationId: 'exp_old' });
    // A text of an older model is not shown as one of this model
    expect(await getCachedExplanation(now.key)).toBeNull();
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

  it('migrates legacy v1 monolithic storage seamlessly and avoids self-invalidation on chrome.storage.onChanged', async () => {
    const store: Record<string, any> = {
      second_explanation_cache_v1: [
        makeEntry({ key: 'legacy_k1', text: 'Migrated explanation', vote: 'up', timestamp: 500 }),
      ],
    };
    const onChangedListeners: Array<(changes: Record<string, any>, area: string) => void> = [];
    const getSpy = vi.fn((keys: string[], cb: (res: Record<string, any>) => void) => {
      const out: Record<string, any> = {};
      for (const k of keys) {
        if (k in store) out[k] = structuredClone(store[k]);
      }
      cb(out);
    });
    const setSpy = vi.fn((items: Record<string, any>, cb: () => void) => {
      const changes: Record<string, any> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store[k], newValue: structuredClone(v) };
        store[k] = structuredClone(v);
      }
      cb();
      for (const fn of onChangedListeners) fn(changes, 'local');
    });
    const removeSpy = vi.fn((keys: string[], cb: () => void) => {
      const changes: Record<string, any> = {};
      for (const k of keys) {
        changes[k] = { oldValue: store[k], newValue: undefined };
        delete store[k];
      }
      cb();
      for (const fn of onChangedListeners) fn(changes, 'local');
    });

    (globalThis as any).chrome = {
      runtime: { lastError: undefined },
      storage: {
        local: { get: getSpy, set: setSpy, remove: removeSpy },
        onChanged: {
          addListener: vi.fn((fn: any) => onChangedListeners.push(fn)),
        },
      },
    };

    // First read migrates legacy v1 -> per-entry v2 and removes legacy key
    const migrated = await getCachedExplanation('legacy_k1');
    expect(migrated?.text).toBe('Migrated explanation');
    expect(migrated?.vote).toBe('up');
    expect(store.second_explanation_cache_v1).toBeUndefined();
    expect(store.second_explanation_cache_index_v2).toBeDefined();

    // Subsequent self-writes firing onChanged must NOT invalidate in-memory cache (0 extra storage.get calls)
    getSpy.mockClear();
    await putCachedExplanation(makeEntry({ key: 'fresh_k2', text: 'Fresh entry', timestamp: 600 }));
    await updateCachedExplanationVote('fresh_k2', 'down');
    const fetched = await getCachedExplanation('fresh_k2');
    expect(fetched?.vote).toBe('down');
    expect(getSpy).not.toHaveBeenCalled();

    // External update from another window (different rev) MUST invalidate memory cache
    const externalEntry = makeEntry({ key: 'fresh_k2', text: 'Updated by other tab', vote: 'up', timestamp: 700 });
    const entryKey = Object.keys(store).find((k) => k.startsWith('second_exp_v2_') && store[k]?.key === 'fresh_k2')!;
    store[entryKey] = externalEntry;
    for (const fn of onChangedListeners) {
      fn({ [entryKey]: { oldValue: fetched, newValue: externalEntry } }, 'local');
    }

    const afterExternal = await getCachedExplanation('fresh_k2');
    expect(afterExternal?.text).toBe('Updated by other tab');
    expect(afterExternal?.vote).toBe('up');
    expect(getSpy).toHaveBeenCalled();
  });

  it('keeps the older explanations when one write fails', async () => {
    const { store, api } = createMockChromeStorage();
    (globalThis as any).chrome = api;
    const first = makeEntry({ moveUci: 'e2e4' });
    const second = makeEntry({ moveUci: 'd2d4' });
    await putCachedExplanation(first);
    const before = structuredClone(store);

    const set = api.storage.local.set.getMockImplementation()!;
    api.storage.local.set.mockImplementationOnce((_items, cb) => {
      api.runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' };
      cb();
      api.runtime.lastError = undefined;
    });
    await expect(putCachedExplanation(second)).rejects.toThrow('QUOTA_BYTES');
    expect(store).toEqual(before);
    expect(await getCachedExplanation(second.key)).toBeNull();

    api.storage.local.set.mockImplementation(set);
    await putCachedExplanation(second);
    expect((await listRecentExplanations()).map((e) => e.key).sort()).toEqual([first.key, second.key].sort());
  });

  it('does not wipe the saved explanations when one read fails', async () => {
    const mock = createMockChromeStorage();
    (globalThis as any).chrome = mock.api;
    const old = makeEntry({ text: 'old' });
    await putCachedExplanation(old);

    // The panel opens again and its first read fails
    const reopened = createMockChromeStorage();
    Object.assign(reopened.store, structuredClone(mock.store));
    const read = reopened.api.storage.local.get.getMockImplementation()!;
    reopened.api.storage.local.get.mockImplementationOnce((_keys, cb) => {
      reopened.api.runtime.lastError = { message: 'IO error' };
      cb(undefined as any);
      reopened.api.runtime.lastError = undefined;
    });
    (globalThis as any).chrome = reopened.api;
    expect(await getCachedExplanation(old.key)).toBeNull();
    reopened.api.storage.local.get.mockImplementation(read);

    await putCachedExplanation(makeEntry({ moveUci: 'd2d4', text: 'new' }));
    expect((await getCachedExplanation(old.key))?.text).toBe('old');
  });

  it('keeps an explanation that is saved while the list is still loading', async () => {
    const mock = createMockChromeStorage();
    const { get, set } = mock.api.storage.local;
    const [read, write] = [get.getMockImplementation()!, set.getMockImplementation()!];
    // Chrome answers later, in the order of the calls
    get.mockImplementation((keys, cb) => read(keys, (res) => setTimeout(() => cb(res), 1)));
    set.mockImplementation((items, cb) => write(items, () => setTimeout(cb, 1)));
    (globalThis as any).chrome = mock.api;

    const first = makeEntry({ text: 'first' });
    const saving = putCachedExplanation(first);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.all([saving, listRecentExplanations()]);
    await putCachedExplanation(makeEntry({ moveUci: 'd2d4', text: 'second' }));
    expect((await listRecentExplanations()).map((e) => e.text).sort()).toEqual(['first', 'second']);
    expect((await getCachedExplanation(first.key))?.text).toBe('first');
  });
});
