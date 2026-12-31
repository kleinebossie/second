import { describe, expect, it } from 'vitest';
import { balance, followLine, isNamed } from '../src/core/claimBoard.js';
import { attackedByCaptured, purposesOf } from '../src/core/movePurpose.js';
import { changes, outcomeOf, readFen } from '../src/core/moveReason.js';
import { ideaOf, readMove } from '../src/core/purposeReason.js';
import { makesRoom, preparesPush, smallPurpose } from '../src/core/smallPurpose.js';
import { walkPosition } from '../src/core/walkthrough.js';

const textsOf = (fen: string, uci: string): string[] => {
  const pos = readFen(fen)!;
  return purposesOf(pos, readMove(pos, uci)!).map(({ text }) => text);
};
const smallOf = (fen: string, uci: string): string | null => {
  const pos = readFen(fen)!;
  return smallPurpose(pos, readMove(pos, uci)!);
};

describe('what reviewers found wrong', () => {
  it('names the pawn that falls en passant', () => {
    const texts = textsOf('4k3/5p2/8/3Pp3/8/8/8/4K3 w - e6 0 2', 'd5e6').join();
    expect(texts).not.toContain('challenges');
    expect(texts).toContain('trades pawns on e6');
    expect(textsOf('4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 2', 'd5e6')).toContain('takes the pawn on e5');
  });

  it('calls an even exchange a trade', () => {
    expect(textsOf('r2r2k1/pp2b3/2pNb1Bp/1n2Pp1n/8/2P5/PP1B2PP/3R1R1K b - - 0 21', 'b5d6')).toContain('trades knights on d6');
  });

  it('doubles rooks only once', () => {
    expect(smallOf('4r1k1/p3rppp/8/1p1b4/1P1p1p2/P2P1P1P/2P3P1/R2B1RK1 b - - 1 23', 'e7e6')).toBeNull();
  });

  it('gives no piece more room that had enough', () => {
    expect(smallOf('3r2k1/p4pb1/7p/8/6P1/1P2qP1Q/P2p3P/3R1R1K b - - 2 36', 'g7e5')).toBeNull();
  });

  it('gives nothing up when nobody takes it', () => {
    const pos = readFen('r1b1rk2/ppp3pp/3p1p2/3Pn3/2PR3B/PPN4P/1nB2PP1/5RK1 b - - 4 21')!;
    expect(ideaOf(pos, ['c8h3', 'f2f4', 'h3g2'], () => false)?.text).toBe('takes the pawn on h3');
  });

  it('prepares only what was not there before', () => {
    const knights = '5rk1/1R3pbp/2n1p1p1/3pP3/3P1PP1/3QB1KP/q2N4/8 b - - 2 30';
    expect(ideaOf(readFen(knights)!, ['a2a1', 'd2f3', 'a1a8'], () => false)?.text ?? '').not.toContain('Qa8');
    expect(preparesPush(readFen('rnbq1rk1/4ppbp/3p1np1/p1pP4/PpP2B2/5NP1/1P2PPBP/RN1Q1RK1 w - - 4 10')!, ['f1e1', 'a8a7', 'e2e4'])).toBe('prepares e4');
  });

  it('makes no room on the square where the piece itself stands', () => {
    const fen = '3rr1k1/p3n2p/2p5/3n2p1/8/2Np4/PP3PPP/3R2K1 b - - 0 24';
    expect(makesRoom(readFen(fen)!, ['d3d2', 'd1d2', 'd5c3', 'b2c3', 'd8d2'], true)).toBeNull();
  });

  it('keeps the king out of the centre while there are queens', () => {
    expect(textsOf('r4k1r/ppp3pp/3p1q2/8/8/B1P1Q3/P1P2PPP/4R1K1 b - - 2 17', 'f8f7')).not.toContain('brings the king towards the centre');
  });

  it('knows whose Bxf3 a text means', () => {
    expect(isNamed('The best move is Bxf3, which takes the knight on f3.', 'Bxf3', 'Bxf3')).toBe(false);
    expect(isNamed("The best move is Bxf3. White's best reply is Bxf3.", 'Bxf3', 'Bxf3')).toBe(true);
    expect(isNamed("White's best reply is Qh4+.", 'Qh4+', 'Bxf3')).toBe(true);
  });

  it('offers no trade to a pinned knight', () => {
    const texts = textsOf('r1bqr1k1/ppp2pbp/2n2np1/4p1B1/8/2PBP3/PP1NQPPP/R3K1NR w KQ - 2 10', 'd2e4');
    expect(texts).not.toContain('offers a knight trade');
    expect(texts).toContain('attacks the pinned knight on f6');
  });

  it('says that a capture takes the piece that gives check', () => {
    const fen = 'r1bq1rn1/1pp1npbk/p2p3p/3Pp1NP/2P1P3/2NBB1P1/PP1Q1P2/R3K2R b KQ - 0 14';
    expect(attackedByCaptured(readFen(fen)!, readMove(readFen(fen)!, 'h6g5')!)).toBe(' that gives check');
  });

  it('gets a bishop away from a knight before it makes room for another piece', () => {
    const fen = '4rr1k/p1p3pp/1p2bp2/8/2pN4/2Qn3P/P4PP1/R5K1 b - - 2 26';
    expect(makesRoom(readFen(fen)!, ['e6g8', 'd4b5', 'e8e5'], true)).toBeNull();
    expect(smallOf(fen, 'e6g8')).toBe('gets the bishop away from the knight on d4');
  });

  it('adds protection with a pawn before it gains space', () => {
    expect(smallOf('rnb1kbnr/pp1q1ppp/2p5/3Np1B1/3pP3/3P4/PPP2PPP/R2QKBNR w KQkq - 2 6', 'c2c4')).toBe('adds protection to the knight on d5');
  });

  it('calls only the middle four squares the centre', () => {
    expect(textsOf('r2q1rk1/bpp2pp1/p2pbnnp/4pN2/B2PP3/2P2N1P/PP1Q1PP1/R1B1R1K1 b - - 3 17', 'g6f4')).toContain('brings the knight to an active square');
  });

  it('counts the rook that takes the queen when it falls next', () => {
    const line = followLine(readFen('5r1k/4n2p/5p2/1p2P3/2r4Q/6P1/5PBP/3R2K1 b - - 0 34')!, 'c4h4 e5f6 e7f5 g3h4 f5h4 g2e4 f8f6'.split(' '));
    const outcome = outcomeOf(line, balance(line.all[0], 'white'), 'white')!;
    expect(changes(line, outcome.plies, 'white').pieces.get('rook')).toBe(1);
  });

  it('takes back only when something was lost on that square', () => {
    const fen = 'r1bqr1k1/pp3pbp/2p3p1/4n3/2P5/2N2N1P/PP3PP1/R1BQRBK1 w - - 1 14';
    const line = 'f3e5 g7e5 c1e3 e5c3 b2c3'.split(' ');
    const told = walkPosition(fen, { fen, depth: 16, source: 'local', pvs: [{ moves: line, score: { type: 'cp', value: 0 } }] }, 'The best move is Nxe5.').map(({ text }) => text).join(' ');
    expect(told).not.toMatch(/^After Nxe5, Black takes the/);
  });
});
