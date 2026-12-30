import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadReviews, saveReview } from '../src/sidepanel/reviewStore.js';
import { loadMistakes, saveAnswer } from '../src/storage/mistakes.js';

const review = (key: string) => ({ key, revision: 1, moves: [], scores: [], final: {} as never });
const mistake = (fenBefore: string) => ({ fenBefore, uci: 'e2e4' }) as never;

describe('saved reviews and mistakes', () => {
  let stored: Record<string, unknown>;
  let isBroken: boolean;

  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    isBroken = false;
    stored = { second_game_reviews: [review('a'), review('b')], second_old_mistakes: [{ move: mistake('x'), step: 0, due: 1 }] };
    const get = async () => {
      if (isBroken) throw new Error('IO error');
      return structuredClone(stored);
    };
    vi.stubGlobal('chrome', { storage: { local: { get, set: async (o: object) => void Object.assign(stored, structuredClone(o)) } } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('stay when one read fails during a save', async () => {
    isBroken = true;
    expect(await loadReviews()).toEqual([]);
    await saveReview(review('c'));
    await saveAnswer(mistake('y'), false);
    isBroken = false;
    expect((await loadReviews()).map((r) => r.key)).toEqual(['a', 'b']);
    expect(await loadMistakes()).toHaveLength(1);
    // The next save works again
    await saveReview(review('d'));
    expect(await loadReviews()).toHaveLength(3);
  });

  it('are all there after two saves at the same moment', async () => {
    await Promise.all([saveReview(review('c')), saveReview(review('d')), saveAnswer(mistake('y'), false), saveAnswer(mistake('z'), false)]);
    expect((await loadReviews()).map((r) => r.key)).toEqual(['a', 'b', 'c', 'd']);
    expect(await loadMistakes()).toHaveLength(3);
  });

  it('use the lock of the browser, which panels in other windows share', async () => {
    const request = vi.fn(async (_name: string, task: () => Promise<void>) => task());
    vi.stubGlobal('navigator', { locks: { request } });
    await saveReview(review('c'));
    expect(request).toHaveBeenCalledTimes(1);
    expect(await loadReviews()).toHaveLength(3);
  });
});
