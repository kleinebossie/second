import { describe, expect, it } from 'vitest';
import type { NormalMove } from 'chessops/types';
import { parseUci } from 'chessops/util';
import { describeOutcome } from '../src/core/lineOutcome.js';
import { damageOf, purposesOf } from '../src/core/movePurpose.js';
import { readFen } from '../src/core/moveReason.js';
import { compareSameMoves } from '../src/core/sameMoves.js';
import type { EngineEval } from '../src/types.js';

const moveOf = (uci: string): NormalMove => parseUci(uci) as NormalMove;
const textsOf = (fen: string, uci: string): string[] => purposesOf(readFen(fen)!, moveOf(uci)).map(({ text }) => text);
const damageTo = (fen: string, uci: string): string[] => damageOf(readFen(fen)!, moveOf(uci)).map(({ text }) => text);
const evalOf = (value: number, moves: string): EngineEval => ({ fen: '', source: 'local', pvs: [{ score: { type: 'cp', value }, moves: moves.split(' ') }] });

describe('the same moves after the played and the better move', () => {
  // A real game: which rook goes to e1?
  const fenBefore = 'r1b3k1/pp1pq1pp/n1p5/8/N2PnQ2/8/PPP2PPP/R4RK1 w - - 2 14';
  const fenAfter = 'r1b3k1/pp1pq1pp/n1p5/8/N2PnQ2/8/PPP2PPP/R3R1K1 b - - 3 14';
  const [before, after] = [evalOf(505, 'a1e1 d7d5 f2f3 a6b4 f3e4'), evalOf(-40, 'd7d5 f2f3 e7f6 f4e3 e4d6')];
  /** With a rook on f1, taking the knight is good. Without it, the queen falls. */
  const searchWith = (withRook: EngineEval, taken: EngineEval) => (fen: string): Promise<EngineEval> => {
    if (fen.split(' ')[1] === 'b') return Promise.resolve(taken);
    return Promise.resolve(fen.includes('4RRK1 w') ? withRook : evalOf(0, 'f4e3'));
  };

  it('tells which capture fails, and what protects the queen after the better move', async () => {
    const found = await compareSameMoves({ fenBefore, fenAfter, uci: 'f1e1' }, before, after, searchWith(evalOf(668, 'f3e4 f6f4 f1f4'), evalOf(-858, 'f6f4 g2g3 f4h6')));
    expect(found?.played).toBe('After d5, f3 and Qf6, White cannot take the knight on e4 with fxe4, because Qxf4 wins the queen.');
    expect(found?.better).toBe('After Rae1, White can take the knight, because the rook on f1 protects the queen on f4.');
  });

  it('says nothing when the capture works in both lines, or in none', async () => {
    const move = { fenBefore, fenAfter, uci: 'f1e1' };
    expect(await compareSameMoves(move, before, after, searchWith(evalOf(668, 'f3e4 f6f4 f1f4'), evalOf(640, 'f6d4')))).toBeNull();
    expect(await compareSameMoves(move, before, after, searchWith(evalOf(20, 'f3e4 f6f4 f1f4'), evalOf(-858, 'f6f4 g2g3 f4h6')))).toBeNull();
  });
});

describe('ideas that a player sees on the board', () => {
  it('sees a pawn that cannot take back because of the rook behind it', () => {
    const fen = 'rn1qk2r/5ppp/p3pn2/1p1pN3/3P4/2B5/PPP2PPP/R2Q1RK1 w kq - 1 14';
    expect(textsOf(fen, 'a2a4')).toContain('attacks the pawn on b5, and the pawn on a6 cannot take back because the rook on a8 would fall');
    // Nb8-d7 protects the rook, so the pawn is free to take
    expect(textsOf(fen.replace('rn1qk2r/5ppp', 'r2qk2r/3n1ppp'), 'a2a4')).toContain('challenges the pawn on b5');
  });

  it('sees a move that stops castling, when the king was ready for it', () => {
    const fen = 'rn2k2r/5ppp/pq2pn2/1p1pN3/P2P4/2B5/1PP2PPP/R2Q1RK1 w kq - 1 15';
    expect(textsOf(fen, 'c3b4')).toContain('stops Black from castling');
    // The bishop on f8 is in the way anyway
    expect(textsOf(fen.replace('rn2k2r', 'rn2kb1r'), 'c3b4')).not.toContain('stops Black from castling');
    expect(textsOf(fen.replace(' kq ', ' - '), 'c3b4')).not.toContain('stops Black from castling');
  });

  it('sees a piece in front of a centre pawn that shuts in the bishop', () => {
    const fen = 'r2qkb1r/pp2pppp/2n2n2/8/2P5/2N5/PP1PNPPP/R1BQK2R b KQkq - 0 7';
    expect(textsOf(fen, 'd8d3')).toContain('blocks the pawn on d2, so that the bishop on c1 cannot come out');
    expect(textsOf(fen.replace('PP1PNPPP', 'P2PNPPP'), 'd8d3').join()).not.toContain('blocks the pawn');
  });
});

describe('good habits that a move goes against', () => {
  it('names a piece that moves again while others are at home', () => {
    expect(damageTo('r1bqkbnr/ppp1pppp/2n5/3p4/3P4/4P3/PPP1NPPP/RNBQKB1R b KQkq - 2 3', 'c6b4')).toContain('moves the same knight again while 3 minor pieces are still at home');
    expect(damageTo('r2qkb1r/pp2pppp/2n2n2/8/2P5/2N5/PP1PNPPP/R1BQK2R b KQkq - 0 7', 'c6d4')).toContain('moves the same knight again while a minor piece and the king are still at home');
    // An attacked knight has to go somewhere
    expect(damageTo('r1bqkbnr/ppp2ppp/2np4/3Pp3/4PP2/8/PPP3PP/RNBQKBNR b KQkq - 0 4', 'c6d4').join()).not.toContain('again');
  });

  it('names a pawn on the square of the knight', () => {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
    expect(damageTo(fen, 'f7f6')).toContain('takes the square f6 away from its own knight on g8');
    expect(damageTo(fen.replace('r1bqkbnr', 'r1bqkb1r'), 'f7f6').join()).not.toContain('takes the square');
  });

  it('names a queen trade that helps the side with more material', () => {
    const fen = 'r1br2k1/pp4p1/2p1p1p1/3q1p2/3P4/P4QP1/1PB2P1P/R4RK1 w - - 2 23';
    expect(damageTo(fen, 'f3d5')).toContain('trades queens, which helps Black, who has more material');
    // With equal material, it helps nobody
    expect(damageTo(fen.replace('pp4p1', '1p4p1'), 'f3d5').join()).not.toContain('trades queens');
  });
});

describe('pawns that run at the other king', () => {
  it('names them only when the better move keeps the kings on one side', () => {
    const start = readFen('r3k2r/pppqbppp/2n1pn2/3p4/3P4/1P1PPN2/P2NQPPP/R1B2RK1 b kq - 2 9')!;
    const next = start.clone();
    next.play(moveOf('e8a8'));
    const reply = 'a2a3 d7e8 b3b4 a7a6 d2b3 f6d7 c1d2 g7g5'.split(' ');
    expect(describeOutcome(start, 'e8h8 c1b2 h7h6 f3e5 c6e5 d4e5 f6h7'.split(' '), next, reply)).toBe('White pushes the pawns towards the black king');
    expect(describeOutcome(start, ['e8a8', ...reply], next, reply)).toBeNull();
  });
});

describe('a king that can no longer castle', () => {
  const start = readFen('r1b1k2r/pp1p1ppp/1qn1p3/4P3/3P4/5N2/P3QPPP/R1B2RK1 b kq - 0 12')!;
  const next = start.clone();
  next.play(moveOf('c6d4'));
  const reply = 'f3d4 b6d4 c1a3 b7b6 f1d1 d4f4 e2b5 f4g5 a1c1'.split(' ');

  it('names the piece that stops it, when the better move leaves time to castle', () => {
    expect(describeOutcome(start, 'd7d5 c1a3 c6b4 f1b1 a7a5 e2d2 e8g8 a3b4'.split(' '), next, reply)).toBe('Ba3 keeps the black king from castling');
  });

  it('says nothing about it when the king stays there in both lines, or when the piece leaves', () => {
    expect(describeOutcome(start, 'd7d5 c1a3 c6b4 f1b1 a7a5 e2d2 a5a4 a3b4'.split(' '), next, reply) ?? '').not.toContain('castling');
    expect(describeOutcome(start, 'd7d5 c1a3 c6b4 f1b1 a7a5 e2d2 e8g8 a3b4'.split(' '), next, 'f3d4 b6d4 c1a3 b7b6 f1d1 d4f4 a3b2 f4g5 a1c1'.split(' ')) ?? '').not.toContain('castling');
  });
});
