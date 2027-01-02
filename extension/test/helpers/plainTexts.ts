/**
 * Fixed texts from code, for tests about the panel itself. Their moves often do not fit their positions, so the real
 * code would find nothing to say. The model gets fixed notes, and every sentence that it writes passes the check.
 */

import type { Walk } from '../../src/core/walkthrough.js';

/** The short text from code, and what comes after it in the longer one. */
export const CODE_TEXT = 'Code explains this move.';
export const CODE_NEXT = 'Code tells what comes next.';

/** Turn `isOff` on to use the real modules again. */
export const plainTexts = { isOff: false };

const walks: Walk[] = [{ kind: 'next', text: CODE_NEXT, moves: [] }];

const replace = <T extends object>(real: T, plain: Partial<Record<keyof T, () => unknown>>): T => {
  const mocked: any = { ...real };
  for (const [name, answer] of Object.entries<any>(plain)) {
    mocked[name] = (...args: unknown[]) => (plainTexts.isOff ? (real as any)[name](...args) : answer());
  }
  return mocked;
};

export const plainOpening = (real: typeof import('../../src/core/openingSentence.js')) => replace(real, { writeCodeText: async () => ({ opening: CODE_TEXT, closing: '' }) });
export const plainPosition = (real: typeof import('../../src/core/positionText.js')) => replace(real, { writePositionText: async () => CODE_TEXT });
export const plainFrame = (real: typeof import('../../src/core/plans.js')) => replace(real, { frameOf: () => ({}) });
export const plainWalks = (real: typeof import('../../src/core/walkthrough.js')) =>
  replace(real, { walkMove: () => walks, walkPosition: () => walks, proveMove: async () => walks, provePosition: async () => walks });
export const plainNotes = (real: typeof import('../../src/core/coachNotes.js')) => replace(real, { formatNotes: () => 'Notes.', formatNextNotes: () => 'Next notes.' });
export const plainCheck = (real: typeof import('../../src/core/coachCheck.js')) => replace(real, { checkCoachText: () => [], checkNextText: () => [] });
