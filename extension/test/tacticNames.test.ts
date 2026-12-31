import { parseUci } from 'chessops/util';
import type { NormalMove } from 'chessops/types';
import { describe, expect, it } from 'vitest';
import { explainStop } from '../src/core/bestAnswer.js';
import { purposesOf } from '../src/core/movePurpose.js';
import { findMoveReason, readFen } from '../src/core/moveReason.js';
import { nameTactics } from '../src/core/openingSentence.js';
import type { EngineEval } from '../src/types.js';

const textsOf = (fen: string, uci: string): string[] => purposesOf(readFen(fen)!, parseUci(uci) as NormalMove).map(({ text }) => text);

describe('names of tactics', () => {
  it('names a skewer', () => {
    expect(textsOf('rn1qk2r/ppp1ppbp/4b1p1/4P3/3PQ1P1/8/PPP1NP1P/R1B1KB1R b KQkq - 0 10', 'e6d5')).toContain('skewers the queen on e4 and the rook on h1');
    // With a piece in between, the rook is safe
    expect(textsOf('rn1qk2r/ppp1ppbp/4b1p1/4P3/3PQ1P1/8/PPP1NPBP/R1B1K2R b KQkq - 0 10', 'e6d5').join()).not.toContain('skewers');
  });

  it('names no skewer when the check can be blocked', () => {
    expect(textsOf('rnb1k1nr/pp3p2/2pp1b1p/4p3/P1B1P3/2PP1qR1/1P2NP1P/R1BQK3 b Qkq - 2 11', 'f3h1').join()).not.toContain('skewers');
  });

  it('names a fork', () => {
    expect(nameTactics('Nc7+ attacks the king and the rook on a8 at once.')).toBe('Nc7+ forks the king and the rook on a8.');
  });

  it('names a discovered attack', () => {
    expect(nameTactics('Ne4 uncovers an attack on the knight on h4.')).toBe('Ne4 opens a discovered attack on the knight on h4.');
    expect(nameTactics('Na2+ attacks the rook on c1 and uncovers a check.')).toBe('Na2+ attacks the rook on c1 and gives a discovered check.');
    // For a pawn, that is a big word
    expect(nameTactics('d5 uncovers an attack on the pawn on g4.')).toBe('d5 uncovers an attack on the pawn on g4.');
  });

  it('names a mate on the back rank', () => {
    const start = '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1';
    const score = (type: 'cp' | 'mate', value: number, moves: string[]): EngineEval => ({ fen: '', source: 'local', pvs: [{ score: { type, value }, moves }] });
    const after = '6k1/5ppp/8/8/8/7P/5PP1/3R2K1 b - - 0 1';
    expect(findMoveReason({ fenBefore: start, fenAfter: after, uci: 'h2h3' }, score('mate', 1, ['d1d8']), score('cp', 500, ['h7h6']))?.text).toBe('misses mate in 1 on the back rank');
    // With an open window for the king, it is no mate at all, and another mate has no name
    expect(findMoveReason({ fenBefore: '7k/8/6K1/8/8/8/8/R7 w - - 0 1', fenAfter: '7k/8/6K1/8/8/8/1R6/8 b - - 0 1', uci: 'a1b1' }, score('mate', 1, ['a1a8']), score('cp', 500, ['h8g8']))?.text).toBe('misses mate in 1');
  });

  it('names two pieces that attack on one line', () => {
    expect(textsOf('rnbq1rk1/ppb3pp/2p1pp2/2PpP3/3P4/2NB1N2/PP3PPP/R2Q1RK1 w - - 0 13', 'd1c2')).toContain('attacks the pawn on h7 together with the bishop on d3');
  });
});

describe('why a move stops another one', () => {
  const FEN = 'rnbq1rk1/ppb2ppp/2p1p3/2PpP3/3P4/2N2N2/PP2BPPP/R2Q1RK1 w - - 1 12';
  const searchWith = (moves: string[]) => async (fen: string): Promise<EngineEval> => ({ fen, source: 'local', pvs: [{ score: { type: 'cp', value: 80 }, moves }] });

  it('tells what the answer does', async () => {
    const text = 'The best move is Bd3, which stops Black from playing f6 and keeps White slightly better.';
    expect(await explainStop(text, FEN, searchWith(['d1c2', 'h7h6']))).toBe('After Bd3, if Black plays f6, Qc2 attacks the pawn on h7 together with the bishop on d3.');
  });

  it('says nothing when the answer shows nothing, or when nothing is stopped', async () => {
    expect(await explainStop('The best move is Bd3, which stops Black from playing f6.', FEN, searchWith(['g1h1', 'h7h6']))).toBeNull();
    expect(await explainStop('The best move is Bd3, which develops the bishop.', FEN, searchWith(['d1c2']))).toBeNull();
  });
});
