import { describe, expect, it } from 'vitest';
import { describeOutcome } from '../src/core/lineOutcome.js';
import { readFen } from '../src/core/moveReason.js';
import { parseUci } from 'chessops/util';
import type { NormalMove } from 'chessops/types';

/** The outcome of a move from a real game, with the lines of Stockfish 19. */
function outcome(fen: string, played: string, best: string, reply: string): string | null {
  const start = readFen(fen)!;
  const next = start.clone();
  next.play(parseUci(played) as NormalMove);
  return describeOutcome(start, best.split(' '), next, reply.split(' '));
}

describe('what the best reply leads to', () => {
  const KING = 'r4rk1/ppp2pp1/2nqpn1p/3p4/3P2b1/2PBPNP1/PP1NQPP1/R3K2R w KQ - 3 11';
  const BEST = 'd3b5 c6e7 e1g1 c7c5 e3e4 f6e4 d2e4 d5e4 e2e4';

  it('names a king that loses the right to castle', () => {
    expect(outcome(KING, 'h1h4', BEST, 'e6e5 d4e5 c6e5 e1f1 c7c5 d3c2 f8e8 e2e1 e5g6')).toBe('White gives up the right to castle');
  });

  it('says nothing about a king that castles, in both ways to write it', () => {
    for (const castles of ['e1c1', 'e1a1']) expect(outcome(KING, 'h1h4', BEST, `g4h5 ${castles} a7a6 c1b1 b7b5`)).toBeNull();
  });

  it('names the passed pawn that the better move does not allow', () => {
    const fen = 'rnbq1rk1/ppb2ppp/2p1p3/2PpP3/3P4/2N2N2/PP2BPPP/R2Q1RK1 w - - 1 12';
    const best = 'e2d3 d8e7 d1c2 g7g6 f3d2 b7b6 b2b4 a7a5 a2a3';
    expect(outcome(fen, 'b2b4', best, 'f7f6 b4b5 f6e5 f3e5 c7e5 d4e5 d8g5 d1d4 f8f4')).toBe('Black gets a passed pawn on d5');
  });

  it('says nothing when the line is too short to know', () => {
    expect(outcome(KING, 'h1h4', BEST, 'e6e5 d4e5')).toBeNull();
  });
});
