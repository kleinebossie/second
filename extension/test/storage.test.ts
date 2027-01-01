import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadSettings, saveSettings, DEFAULT_SETTINGS } from '../src/storage/settings.js';
import {
  saveRating,
  deleteRating,
  getRatings,
  clearRatings,
  formatRatingsExportJson,
  UserRating,
} from '../src/storage/ratings.js';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  } as any;
}

/** A chrome.storage.local whose next read can be made to fail. */
function stubChromeStorage(store: Record<string, any>) {
  let fail = false;
  const runtime: { lastError?: { message: string } } = {};
  (globalThis as any).chrome = {
    runtime,
    storage: {
      local: {
        get: (keys: string[], cb: (res?: Record<string, any>) => void) => {
          if (fail) {
            fail = false;
            runtime.lastError = { message: 'IO error' };
            cb(undefined);
            runtime.lastError = undefined;
            return;
          }
          cb(Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, structuredClone(store[k])])));
        },
        set: (items: Record<string, any>, cb: () => void) => {
          Object.assign(store, structuredClone(items));
          cb();
        },
        remove: (keys: string[], cb: () => void) => {
          for (const k of keys) delete store[k];
          cb();
        },
      },
    },
  };
  return { store, failNextRead: () => (fail = true) };
}

describe('Settings Storage Controller', () => {
  const originalChrome = (globalThis as any).chrome;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    (globalThis as any).chrome = originalChrome;
  });

  it('loads default settings when empty', async () => {
    const settings = await loadSettings();
    expect(settings).toEqual(DEFAULT_SETTINGS);
  });

  it('saves and updates partial settings including new UX/overlay preferences', async () => {
    await saveSettings({
      level: 'beginner',
      autoExplain: true,
      showBoardArrows: false,
    });
    const settings = await loadSettings();

    expect(settings.level).toBe('beginner');
    expect(settings.cloudEval).toBe(true); // preserved default
    expect(settings.autoExplain).toBe(true);
    expect(settings.showBoardArrows).toBe(false);
  });

  it('persists and sanitizes v1.1 onboarding, attribution, and review prompt settings', async () => {
    await saveSettings({
      completedExplanationsCount: 10,
      reviewPromptDismissed: true,
      shareIncludeAttribution: false,
    });
    const settings = await loadSettings();
    expect(settings.completedExplanationsCount).toBe(10);
    expect(settings.reviewPromptDismissed).toBe(true);
    expect(settings.shareIncludeAttribution).toBe(false);
  });

  it('persists, sanitizes, and truncates Windows WebGPU fallback settings', async () => {
    const longReason = 'R'.repeat(260);
    const longAdapter = 'A'.repeat(260);
    await saveSettings({
      webGpuEnabled: false,
      webGpuAutoDisabledReason: longReason,
      webGpuAutoDisabledAdapter: longAdapter,
    });
    const saved = await loadSettings();
    expect(saved.webGpuEnabled).toBe(false);
    expect(saved.webGpuAutoDisabledReason?.length).toBe(200);
    expect(saved.webGpuAutoDisabledAdapter?.length).toBe(200);

    // Invalid types in raw storage are stripped safely
    localStorage.setItem(
      'second_settings',
      JSON.stringify({
        webGpuEnabled: 'not-a-bool',
        webGpuAutoDisabledReason: 12345,
        webGpuAutoDisabledAdapter: { bad: true },
      })
    );
    const sanitized = await loadSettings();
    expect(sanitized.webGpuEnabled).toBeUndefined();
    expect(sanitized.webGpuAutoDisabledReason).toBeUndefined();
    expect(sanitized.webGpuAutoDisabledAdapter).toBeUndefined();
  });

  it('tries the graphics card again after an update from the 2B model of 1.2', async () => {
    const failed = { webGpuEnabled: false, webGpuAutoDisabledReason: 'timed out', webGpuAutoDisabledAdapter: 'intel' };
    const load = (stored: object) => {
      localStorage.setItem('second_settings', JSON.stringify(stored));
      return loadSettings();
    };
    expect(await load({ modelSize: '2B', autoExplain: true, ...failed })).toEqual({ ...DEFAULT_SETTINGS, autoExplain: true });
    // The small model failed too, or the user turned it off
    expect(await load({ modelSize: '0.8B', ...failed })).toMatchObject(failed);
    expect(await load({ modelSize: '2B', webGpuEnabled: false, webGpuAutoDisabledReason: '' })).toMatchObject({ webGpuEnabled: false });
    // A new failure stays
    await load({ modelSize: '2B', ...failed });
    await saveSettings(failed);
    expect(await loadSettings()).toMatchObject(failed);
  });

  it('sanitizes corrupted stored settings values back to defaults', async () => {
    localStorage.setItem(
      'second_settings',
      JSON.stringify({
        level: 'grandmaster',
        reasoningMode: 'thinking',
        cloudEval: 'yes',
        autoExplain: 1,
        showBoardArrows: 'nope',
      })
    );
    const settings = await loadSettings();
    expect(settings).toEqual({
      level: 'club',
      cloudEval: true,
      autoExplain: false,
      showBoardArrows: true,
    });
  });

  it.each(['2B', '0.8B'])('drops the model choice of version 1.2 (%s) and keeps the other settings', async (modelSize) => {
    const kept = { level: 'beginner', cloudEval: false, autoExplain: true, showBoardArrows: false };
    localStorage.setItem('second_settings', JSON.stringify({ ...kept, modelSize, modelSizeExplicit: true }));
    expect(await loadSettings()).toEqual(kept);

    await saveSettings({ level: 'club' });
    expect(JSON.parse(localStorage.getItem('second_settings')!)).toEqual({ ...kept, level: 'club' });
  });

  it('serializes concurrent saveSettings calls without clobbering updates', async () => {
    const store: Record<string, any> = {};
    (globalThis as any).chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get: vi.fn((_keys, cb) => {
            setTimeout(() => cb({ ...store }), 5);
          }),
          set: vi.fn((obj, cb) => {
            setTimeout(() => {
              Object.assign(store, obj);
              cb();
            }, 5);
          }),
        },
      },
    };

    await Promise.all([
      saveSettings({ level: 'beginner' }),
      saveSettings({ cloudEval: false }),
      saveSettings({ autoExplain: true }),
    ]);

    const final = await loadSettings();
    expect(final).toEqual({
      level: 'beginner',
      cloudEval: false,
      autoExplain: true,
      showBoardArrows: true,
    });
  });

  it('rejects saveSettings and safely falls back in loadSettings on chrome.runtime.lastError', async () => {
    (globalThis as any).chrome = {
      runtime: { lastError: { message: 'QUOTA_BYTES quota exceeded' } },
      storage: {
        local: {
          get: vi.fn((_keys, cb) => cb(undefined)),
          set: vi.fn((_obj, cb) => cb()),
        },
      },
    };

    const loaded = await loadSettings();
    expect(loaded).toEqual(DEFAULT_SETTINGS);
    await expect(saveSettings({ level: 'beginner' })).rejects.toThrow('QUOTA_BYTES');
  });

  it('does not reset the other settings when the read before a save fails', async () => {
    const { store, failNextRead } = stubChromeStorage({ second_settings: { ...DEFAULT_SETTINGS, cloudEval: false } });
    failNextRead();
    await expect(saveSettings({ autoExplain: true })).rejects.toThrow('IO error');
    expect(store.second_settings.cloudEval).toBe(false);
    expect((await saveSettings({ autoExplain: true })).cloudEval).toBe(false);
  });
});

describe('User Ratings Storage & JSON Export', () => {
  beforeEach(async () => {
    localStorage.clear();
  });

  it('saves user rating and updates if ID repeats', async () => {
    const r1: UserRating = {
      id: 'r_1',
      timestamp: 1000,
      fen: 'fen_1',
      move: 'e4',
      rating: 'up',
      prompt: 'prompt_1',
      output: 'good move',
      level: 'club',
      detail: 'short',
      model: '2B',
    };

    await saveRating(r1);
    let all = await getRatings();
    expect(all).toHaveLength(1);
    expect(all[0].rating).toBe('up');

    // User toggles to down
    const r1Updated = { ...r1, rating: 'down' as const };
    await saveRating(r1Updated);

    all = await getRatings();
    expect(all).toHaveLength(1);
    expect(all[0].rating).toBe('down');
  });

  it('formats valid export JSON format', () => {
    const ratings: UserRating[] = [
      {
        id: 'r_1',
        timestamp: 1000,
        fen: 'fen_1',
        move: 'e4',
        rating: 'up',
        prompt: 'prompt_1',
        output: 'good move',
        level: 'club',
        detail: 'short',
        model: '2B',
      },
    ];

    const jsonStr = formatRatingsExportJson(ratings);
    const parsed = JSON.parse(jsonStr);

    expect(parsed.version).toBe('1.0');
    expect(parsed.count).toBe(1);
    expect(parsed.ratings[0].id).toBe('r_1');
  });

  it('clears ratings successfully', async () => {
    await saveRating({
      id: 'r_1',
      timestamp: 1000,
      fen: 'fen_1',
      move: 'e4',
      rating: 'up',
      prompt: 'p',
      output: 'o',
      level: 'club',
      detail: 'short',
      model: '2B',
    });

    await clearRatings();
    const all = await getRatings();
    expect(all).toHaveLength(0);
  });

  it('deletes a specific rating by ID when toggled off', async () => {
    await saveRating({
      id: 'r_keep',
      timestamp: 1000,
      fen: 'fen_1',
      move: 'e4',
      rating: 'up',
      prompt: 'p1',
      output: 'o1',
      level: 'club',
      detail: 'short',
      model: '2B',
    });
    await saveRating({
      id: 'r_drop',
      timestamp: 2000,
      fen: 'fen_2',
      move: 'd4',
      rating: 'down',
      prompt: 'p2',
      output: 'o2',
      level: 'club',
      detail: 'short',
      model: '2B',
    });

    await deleteRating('r_drop');
    const all = await getRatings();
    expect(all).toHaveLength(1);
    expect(all[0].id).toBe('r_keep');
  });

  it('rejects saveRating when chrome.runtime.lastError is set', async () => {
    const originalChrome = (globalThis as any).chrome;
    (globalThis as any).chrome = {
      runtime: { lastError: { message: 'QUOTA_BYTES quota exceeded' } },
      storage: {
        local: {
          get: vi.fn((_keys, cb) => cb(undefined)),
          set: vi.fn((_obj, cb) => cb()),
          remove: vi.fn((_keys, cb) => cb()),
        },
      },
    };

    try {
      const all = await getRatings();
      expect(all).toEqual([]);
      await expect(
        saveRating({
          id: 'r_fail',
          timestamp: 1000,
          fen: 'fen_1',
          move: 'e4',
          rating: 'up',
          prompt: 'p',
          output: 'o',
          level: 'club',
          detail: 'short',
          model: '2B',
        })
      ).rejects.toThrow('QUOTA_BYTES');
    } finally {
      (globalThis as any).chrome = originalChrome;
    }
  });

  it('migrates legacy second_user_ratings array into per-rating keys and index', async () => {
    const originalChrome = (globalThis as any).chrome;
    const store: Record<string, any> = {
      second_user_ratings: [
        {
          id: 'r_legacy',
          timestamp: 500,
          fen: 'fen_legacy',
          move: 'd4',
          rating: 'up',
          prompt: 'p',
          output: 'o',
          level: 'beginner',
          detail: 'short',
          model: '0.8B',
        },
      ],
    };

    (globalThis as any).chrome = {
      runtime: {},
      storage: {
        local: {
          get: vi.fn((keys, cb) => {
            if (typeof keys === 'string') {
              cb({ [keys]: store[keys] });
            } else if (Array.isArray(keys)) {
              const out: Record<string, any> = {};
              for (const k of keys) if (k in store) out[k] = store[k];
              cb(out);
            } else {
              cb({ ...store });
            }
          }),
          set: vi.fn((obj, cb) => {
            Object.assign(store, obj);
            cb();
          }),
          remove: vi.fn((keys, cb) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete store[k];
            cb();
          }),
        },
      },
    };

    try {
      const ratings = await getRatings();
      expect(ratings).toHaveLength(1);
      expect(ratings[0].id).toBe('r_legacy');
      expect(store['second_rating_r_legacy']).toMatchObject({ id: 'r_legacy' });
      expect(store['second_user_ratings_index']).toEqual(['r_legacy']);
      expect(store['second_user_ratings']).toBeUndefined();
    } finally {
      (globalThis as any).chrome = originalChrome;
    }
  });

  it('does not poison cachedIndex when legacy migration chrome.storage.set fails', async () => {
    const originalChrome = (globalThis as any).chrome;
    const store: Record<string, any> = {
      second_user_ratings: [
        {
          id: 'r_unwritten',
          timestamp: 500,
          fen: 'fen_legacy',
          move: 'e4',
          rating: 'up',
          prompt: 'p',
          output: 'o',
          level: 'club',
          detail: 'short',
          model: '2B',
        },
      ],
    };

    let shouldFailSet = true;
    const runtimeObj: { lastError?: { message: string } } = {};
    (globalThis as any).chrome = {
      runtime: runtimeObj,
      storage: {
        local: {
          get: vi.fn((keys, cb) => {
            runtimeObj.lastError = undefined;
            const out: Record<string, any> = {};
            for (const k of keys) if (k in store) out[k] = store[k];
            cb(out);
          }),
          set: vi.fn((obj, cb) => {
            if (shouldFailSet) {
              runtimeObj.lastError = { message: 'QUOTA_BYTES quota exceeded' };
              cb();
              return;
            }
            runtimeObj.lastError = undefined;
            Object.assign(store, obj);
            cb();
          }),
          remove: vi.fn((keys, cb) => {
            runtimeObj.lastError = undefined;
            for (const k of keys) delete store[k];
            cb();
          }),
        },
      },
    };

    try {
      // First call fails migration write -> does not poison cache or drop legacy data
      const first = await getRatings();
      expect(first).toEqual([]);
      expect(store['second_user_ratings']).toBeDefined();

      // Second call once storage recovers succeeds in migrating cleanly
      shouldFailSet = false;
      const second = await getRatings();
      expect(second).toHaveLength(1);
      expect(second[0].id).toBe('r_unwritten');
    } finally {
      (globalThis as any).chrome = originalChrome;
    }
  });

  it('keeps the stored ratings when the read before a change fails', async () => {
    const originalChrome = (globalThis as any).chrome;
    const rating = (id: string): UserRating => ({
      id, timestamp: 1, fen: 'f', move: 'e4', rating: 'up', prompt: 'p', output: 'o', level: 'club', detail: 'short', model: '2B',
    });
    const { failNextRead } = stubChromeStorage({ second_user_ratings_index: ['r_old'], second_rating_r_old: rating('r_old') });
    try {
      failNextRead();
      await expect(saveRating(rating('r_new'))).rejects.toThrow('IO error');
      failNextRead();
      await expect(deleteRating('r_x')).rejects.toThrow('IO error');
      await saveRating(rating('r_new'));
      expect((await getRatings()).map((r) => r.id)).toEqual(['r_old', 'r_new']);
    } finally {
      (globalThis as any).chrome = originalChrome;
    }
  });
});
