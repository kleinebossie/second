import { describe, expect, it } from 'vitest';
import type { CoachInput } from '../src/core/coachNotes.js';
import { findNextSlips, findShortSlips } from '../src/core/coachSlips.js';
import type { Walk } from '../src/core/walkthrough.js';

/** Sentences of the model that reviewers called wrong, with the notes behind them. */
const inputOf = (part: Partial<CoachInput>): CoachInput => ({ fenBefore: '', uci: '', san: 'Qb4+', side: 'Black', bestSan: 'Qxf2+', verdict: 'Good', source: '', facts: [], ...part }) as CoachInput;

describe('slips in the short text', () => {
  it.each<[string, string, Partial<CoachInput>]>([
    ['played as a wish', 'Black wants to give a check with Qb4+, but White is still winning.', {}],
    ['played as better', 'Black would have been clearly better if they had played Bxf5.', { san: 'Bxf5', bestSan: 'gxf5' }],
    ['blocks the check', 'Go for c4 to step out of check.', { san: 'c4', bestSan: 'c4', isPosition: true }],
    ['threat as gain', 'White can win a bishop for a pawn with Rxc7.', { san: 'Rxc7', side: 'White', source: 'Rxc7 threatens Bg7+, which would win a bishop for a pawn.' }],
    ['lost Nd5', 'White can then reply with Qb5 to target the queen and bishop.', { source: "White's best reply is Qb5, to follow with Nd5, which attacks the queen on f6 and the bishop on b6 at once." }],
    ['odd words', 'Black should play Qg4 to pick up a pawn, even if Qxh5 follows.', {}],
  ])('finds %s', (problem, text, input) => {
    expect(findShortSlips(text, inputOf(input))).toContain(problem);
  });

  it('accepts the same words when they are right', () => {
    expect(findShortSlips('Go for Kf1 to step out of check.', inputOf({ san: 'Kf1', isPosition: true }))).toEqual([]);
    expect(findShortSlips('Black wanted to give a check with Qb4+.', inputOf({}))).toEqual([]);
  });
});

describe('slips in the longer text', () => {
  const walkOf = (text: string, ...sans: string[]): Walk => ({ kind: 'next', text, moves: sans.map((san, i) => ({ san, side: i % 2 ? 'Black' : 'White' })) });
  const file = walkOf('White moves the queen out of danger with Qh4, and Black takes the open d-file with Rd8.', 'Qh4', 'Rd8');
  const back = walkOf('White takes the pawn on f7 with Rxf7, and Black takes the queen on d7 with Rxd7.', 'Rxf7', 'Rxd7');
  const stop = walkOf('Black plays f6 and stops the threat of checkmate with Qc8#, and White wins a knight with Qc8+.', 'f6', 'Qc8+');
  const gap = walkOf('Black attacks the bishop on d5 with c6, and White attacks the knight on e5 with d4. Black takes the bishop on d5 with cxd5.', 'c6', 'd4', 'cxd5');
  const push = walkOf('White pushes a pawn towards the black king with h4, and Black plays Qd6 and offers a queen trade with Qd6.', 'h4', 'Qd6');

  it.each<[string, string, Walk]>([
    ['takes nothing', 'White plays Qh4 and Black takes with Rd8.', file],
    ['to a move', 'White moves the queen to Qh4, then Black plays Rd8.', file],
    ['empty aim', 'White plays Qh4 to keep the pressure, then Black plays Rd8.', file],
    ['takes back nothing', 'White takes on f7 with Rxf7, and Black takes back with Rxd7.', back],
    ['wrong stop', 'Black plays f6. White then plays Qc8+ to win a knight and stop the mate on c8.', stop],
    ['left out d4', 'Black plays c6 and later takes the bishop with cxd5.', gap],
    ['attacks the king', 'White pushes h4 to attack the king, and Black plays Qd6.', push],
    ['trade is only offered', 'White pushes h4 and Black trades queens with Qd6.', push],
    ['castles twice', 'White castles O-O and Black plays Qd6.', push],
  ])('finds %s', (problem, text, walk) => {
    expect(findNextSlips(text, '', [walk])).toContain(problem);
  });

  it('accepts the same words when they are right', () => {
    expect(findNextSlips('White saves the queen with Qh4, then Black takes the open d-file with Rd8.', '', [file])).toEqual([]);
    expect(findNextSlips('Black stops the mate with f6, but White wins a knight with Qc8+.', '', [stop])).toEqual([]);
    expect(findNextSlips('White takes back with Rxf7, and Black takes the queen with Rxd7.', 'Black played Bxf7+.', [back])).toEqual([]);
  });
});
