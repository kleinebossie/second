/**
 * Mistakes that the user could not solve in Practice. They come back after a day, and after each good answer it takes
 * longer. Everything stays in the storage of the extension on this device.
 */

import type { ReviewedMove } from '../core/gameReview.js';
import type { EngineEval } from '../types.js';
import { withStorageLock } from './storageLock.js';

const STORAGE_KEY = 'second_old_mistakes';
const DAY_MS = 24 * 60 * 60 * 1000;
/** Days until the next time. After the last one the user knows it. */
const DAYS = [1, 4, 14];
const MAX_SAVED = 200;

export interface SavedMistake {
  move: ReviewedMove;
  /** What Stockfish found in the review, so that the best move stays the same. */
  scores?: { before: EngineEval; after: EngineEval };
  /** The name of the other player, when the page showed it. */
  opponent?: string;
  /** Good answers in a row. */
  step: number;
  /** Not before this time. */
  due: number;
}

const area = () => (typeof chrome === 'undefined' ? undefined : chrome.storage?.local);
const keyOf = ({ fenBefore, uci }: ReviewedMove): string => `${fenBefore}|${uci}`;

async function readMistakes(): Promise<SavedMistake[]> {
  const stored = await area()?.get(STORAGE_KEY);
  const saved = stored?.[STORAGE_KEY];
  return Array.isArray(saved) ? saved.filter((m) => m?.move?.fenBefore && m.move.uci && m.due) : [];
}

export const loadMistakes = (): Promise<SavedMistake[]> => readMistakes().catch(() => []);

/** The ones to practice now, the longest waiting first. */
export const dueMistakes = (saved: SavedMistake[], now = Date.now()): SavedMistake[] =>
  saved.filter((m) => m.due <= now).sort((a, b) => a.due - b.due);

/** Remembers a mistake that was not solved, and plans the next time for a known one. */
export function saveAnswer(move: ReviewedMove, isSolved: boolean, details: Pick<SavedMistake, 'scores' | 'opponent'> = {}, now = Date.now()): Promise<void> {
  const write = withStorageLock(STORAGE_KEY, async () => {
    // When the read fails, nothing may be written over the others
    const saved = await readMistakes();
    const known = saved.find((m) => keyOf(m.move) === keyOf(move));
    // A second try right after the answer proves little
    if (isSolved && (!known || known.due > now)) return;
    const step = isSolved ? known!.step + 1 : 0;
    const others = saved.filter((m) => m !== known);
    const next = step < DAYS.length ? [...others, { ...known, ...details, move, step, due: now + DAYS[step] * DAY_MS }] : others;
    await area()?.set({ [STORAGE_KEY]: next.slice(-MAX_SAVED) });
  });
  return write.catch((err) => console.debug('Could not save the mistake:', err));
}

/** Also hears answers that a panel in another window saved. */
export function onMistakesChange(listener: () => void): void {
  if (typeof chrome === 'undefined') return;
  chrome.storage?.onChanged?.addListener((changes) => {
    if (STORAGE_KEY in changes) listener();
  });
}

export async function clearMistakes(): Promise<void> {
  await withStorageLock(STORAGE_KEY, async () => area()?.remove(STORAGE_KEY));
}
