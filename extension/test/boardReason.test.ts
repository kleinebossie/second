import { describe, expect, it } from 'vitest';
import { chasesToEdge, findKingAttack, findTrap, opensCentre } from '../src/core/boardReason.js';
import { readFen } from '../src/core/moveReason.js';

const on = (fen: string) => readFen(fen)!;

/** Positions from real games, with the line of Stockfish 19 from there. */
describe('reasons that a player sees on the board', () => {
  it('names a trapped piece, and the piece in its way', () => {
    // 16. Qg4 g6: the bishop takes a pawn or two, but it cannot go back to e2
    const pos = on('3rkb1r/1bq2pp1/p3p2p/1pppP2B/5BQ1/P1PP3P/1P3PP1/R4RK1 b k - 2 16');
    const line = ['g7g6', 'h5g6', 'f7g6', 'g4e6', 'c7e7'];
    expect(findTrap(pos, line)?.text).toBe('traps the bishop on h5');
    expect(findTrap(pos, line, 30)?.text).toBe('traps the bishop on h5, because the queen on g4 blocks its way out');
    // Without the queen on g4, the bishop goes back
    expect(findTrap(on('3rkb1r/1bq2pp1/p3p2p/1pppP2B/5B2/P1PP3P/1P3PP1/R2Q1RK1 b k - 2 16'), ['g7g6', 'h5e2', 'f8e7'])).toBeNull();
  });

  it('names an attack on a square next to the king, also when it is empty', () => {
    const fen = '1k1r1b1r/1bp1qppp/1p3n2/1N1p4/1P1p4/P2BP3/3P1PPP/R1BQ1RK1 w - - 0 14';
    expect(findKingAttack(on(fen), ['d1a4', 'f6e4', 'a4a7'])).toBe('joins the knight on b5 in the attack on the king');
    // The line never goes there
    expect(findKingAttack(on(fen), ['d1a4', 'f6e4', 'c1b2'])).toBeNull();
    // Without the knight, the queen is alone
    expect(findKingAttack(on(fen.replace('1N1p4', '3p4')), ['d1a4', 'f6e4', 'a4a7'])).toBeNull();
  });

  it('names a centre that opens only for the side that is ahead in development', () => {
    const line = ['c6c5', 'g1e2', 'c5d4', 'c3d4'];
    expect(opensCentre(on('r2qk2r/pbp1ppbp/1pp3p1/3nP3/3P4/1PP2PP1/P6P/RNBQK1NR b KQkq - 0 9'), line)).toBe('challenges the pawn on d4 and opens the centre before White has castled');
    expect(opensCentre(on('rn1qkb1r/pbp1pp1p/1pp3p1/3nP3/3P4/1PP2PP1/P6P/RNBQK1NR b KQkq - 0 9'), line)).toBeNull();
  });

  it('names a knight that is chased to the edge', () => {
    const pos = on('r2qk2r/pbp1ppbp/1pp3p1/3nP3/3P4/2P2PP1/PP5P/RNBQK1NR w KQkq - 1 9');
    expect(chasesToEdge(pos, ['c3c4', 'd5b4', 'a2a3', 'b4a6'])).toBe('attacks the knight on d5 and chases it to a6 with a3');
    expect(chasesToEdge(pos, ['c3c4', 'd5b4', 'b1c3', 'b4a6'])).toBeNull();
  });
});
