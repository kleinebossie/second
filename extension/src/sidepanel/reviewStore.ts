/** Finished reviews stay on this device, so that a game gets the same verdicts each time, without the wait. */

import type { ReviewedMove } from '../core/gameReview.js';
import type { EngineEval } from '../types.js';
import { withStorageLock } from '../storage/storageLock.js';
import type { MoveScores } from './evaluation.js';

const STORAGE_KEY = 'second_game_reviews';
const MAX_SAVED = 30;
/** Raise this when the review judges moves in another way. Older reviews then do not come back. */
const REVISION = 1;

export interface SavedReview {
  revision?: number;
  key: string;
  moves: Pick<ReviewedMove, 'verdict' | 'tone' | 'chanceBefore' | 'chanceAfter' | 'missesMate'>[];
  /** The full scores of the moves that got a second look, by ply. */
  scores: [ply: number, scores: MoveScores][];
  final: EngineEval;
}

const area = () => (typeof chrome === 'undefined' ? undefined : chrome.storage?.local);

async function readReviews(): Promise<SavedReview[]> {
  const stored = await area()?.get(STORAGE_KEY);
  const saved = stored?.[STORAGE_KEY];
  return Array.isArray(saved) ? saved.filter((r) => r?.revision === REVISION) : [];
}

export const loadReviews = (): Promise<SavedReview[]> => readReviews().catch(() => []);

export async function saveReview(review: SavedReview): Promise<void> {
  // Another window can have saved one in the meantime. When the read fails, nothing may be written over the others.
  await withStorageLock(STORAGE_KEY, async () => {
    const others = (await readReviews()).filter((r) => r.key !== review.key);
    await area()?.set({ [STORAGE_KEY]: [...others, { ...review, revision: REVISION }].slice(-MAX_SAVED) });
  }).catch((err) => console.debug('Could not save the review:', err));
}

/** Also hears it when a panel in another window deletes them. */
export function onReviewsCleared(listener: () => void): void {
  if (typeof chrome === 'undefined') return;
  chrome.storage?.onChanged?.addListener((changes) => {
    if (changes[STORAGE_KEY] && changes[STORAGE_KEY].newValue === undefined) listener();
  });
}

export async function clearReviews(): Promise<void> {
  await withStorageLock(STORAGE_KEY, async () => {
    await area()?.remove(STORAGE_KEY);
  });
}
