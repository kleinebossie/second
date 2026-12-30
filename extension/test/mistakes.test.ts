import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewedMove } from '../src/core/gameReview.js';
import { clearMistakes, dueMistakes, loadMistakes, saveAnswer } from '../src/storage/mistakes.js';

const DAY = 24 * 60 * 60 * 1000;
const move = (uci: string) => ({ fenBefore: 'some fen', uci }) as ReviewedMove;
let stored: Record<string, unknown>;

beforeEach(() => {
  stored = {};
  const local = {
    get: async () => structuredClone(stored),
    set: async (o: object) => void Object.assign(stored, structuredClone(o)),
    remove: async (key: string) => void delete stored[key],
  };
  vi.stubGlobal('chrome', { storage: { local } });
});
afterEach(() => vi.unstubAllGlobals());

const dueAt = async (now: number) => dueMistakes(await loadMistakes(), now).map((m) => m.move.uci);

describe('old mistakes', () => {
  it('brings back only what the user did not solve, a day later', async () => {
    await saveAnswer(move('a2a3'), false, {}, 0);
    await saveAnswer(move('b2b3'), true, {}, 0);
    expect(await dueAt(DAY - 1)).toEqual([]);
    expect(await dueAt(DAY)).toEqual(['a2a3']);
  });

  it('waits longer after each good answer, and then lets it go', async () => {
    await saveAnswer(move('a2a3'), false, {}, 0);
    await saveAnswer(move('a2a3'), true, {}, DAY);
    expect(await dueAt(5 * DAY - 1)).toEqual([]);
    expect(await dueAt(5 * DAY)).toEqual(['a2a3']);
    await saveAnswer(move('a2a3'), true, {}, 5 * DAY);
    expect(await dueAt(19 * DAY)).toEqual(['a2a3']);
    await saveAnswer(move('a2a3'), true, {}, 19 * DAY);
    expect(await loadMistakes()).toEqual([]);
  });

  it('starts again after a wrong answer, and does not count a retry on the same day', async () => {
    await saveAnswer(move('a2a3'), false, {}, 0);
    await saveAnswer(move('a2a3'), true, {}, DAY);
    await saveAnswer(move('a2a3'), false, {}, 5 * DAY);
    await saveAnswer(move('a2a3'), true, {}, 5 * DAY + 1);
    expect(await dueAt(6 * DAY)).toEqual(['a2a3']);
  });

  it('asks the longest waiting one first, and keeps answers that come at the same time', async () => {
    await Promise.all([saveAnswer(move('a2a3'), false, {}, 5), saveAnswer(move('b2b3'), false, {}, 1)]);
    expect(await dueAt(2 * DAY)).toEqual(['b2b3', 'a2a3']);
    await clearMistakes();
    expect(await loadMistakes()).toEqual([]);
  });

  it('skips entries that it cannot read', async () => {
    stored.second_old_mistakes = [null, {}, { move: {}, due: 1 }];
    await saveAnswer(move('a2a3'), false, {}, 0);
    expect(await dueAt(DAY)).toEqual(['a2a3']);
  });

  it('keeps the scores of the review when a later answer has none', async () => {
    const scores = { before: { fen: 'a', pvs: [] }, after: { fen: 'b', pvs: [] } };
    await saveAnswer(move('a2a3'), false, { scores }, 0);
    await saveAnswer(move('a2a3'), false, {}, DAY);
    expect((await loadMistakes())[0].scores).toEqual(scores);
  });
});
