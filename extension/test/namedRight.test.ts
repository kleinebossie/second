import { describe, expect, it } from 'vitest';
import { balance, followLine, isNamed } from '../src/core/claimBoard.js';
import { attackedByCaptured, damageOf, purposesOf } from '../src/core/movePurpose.js';
import { changes, outcomeOf, readFen } from '../src/core/moveReason.js';
import { writePositionText } from '../src/core/positionText.js';
import { ideaOf, readMove } from '../src/core/purposeReason.js';
import { headsFor, makesRoom, preparesPush, smallPurpose } from '../src/core/smallPurpose.js';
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

  it('makes no room for castling while the bishop is still there', () => {
    const fen = 'r1bqkbnr/ppp3pp/2np4/4pp2/2P5/2N1P1P1/PP1P1PBP/R1BQK1NR b KQkq - 0 5';
    expect(makesRoom(readFen(fen)!, 'g8f6 d2d4 g7g6 g1e2 f8g7 b2b3 e8h8'.split(' '))).toBeNull();
  });

  it('tells where a piece is going, but not when it could go there at once', () => {
    const bishop = 'r2qr1k1/1pp2pp1/p1n2bnp/2Pp1b2/1P1P4/P1N1BN1P/3QBPP1/2R2RK1 w - - 1 18';
    expect(headsFor(readFen(bishop)!, 'e2d1 g6h4 f3h4 f6h4 d1a4'.split(' '))).toBe('prepares Ba4');
    const rook = '4r1k1/6pp/8/8/1P6/1n5P/1P1R2P1/5R1K b - - 0 31';
    expect(headsFor(readFen(rook)!, 'e8c8 d2d3 c8d8'.split(' '))).toBeNull();
  });

  it('answers a check first', () => {
    expect(smallOf('1Q5k/1pp3pn/7p/p3p3/2P1P2N/qb4P1/7P/5NK1 b - - 1 27', 'h7f8')).toBe('blocks the check');
  });

  it('names what a capture takes, also when it gives up more', () => {
    const fen = 'rn1qkbnr/pbpppppp/1p6/8/4P3/3P4/PPP2PPP/RNBQKBNR b KQkq - 0 3';
    const line = 'b7e4 d3e4 e7e6 g1f3'.split(' ');
    const told = walkPosition(fen, { fen, depth: 16, source: 'local', pvs: [{ moves: ['a7a6', 'g1f3', ...line], score: { type: 'cp', value: 0 } }] }, 'The best move is a6.').map(({ text }) => text).join(' ');
    expect(told).not.toContain('plays Bxe4');
  });

  it('keeps a pin only when something chased the piece that pins', () => {
    expect(textsOf('r1b2rk1/p1qnb1pp/2p1pn2/3pN1B1/3P4/1N5P/PP3PP1/R2QR1K1 w - - 0 18', 'g5h4').join()).not.toContain('keeps the');
    expect(textsOf('r1bqkb1r/ppp1pp2/3p1n1p/6B1/3PP3/2N2N2/PPP2PPP/R2QKB1R w KQkq - 0 6', 'g5h4').join()).not.toContain('active');
  });

  it('says that a pawn move hinders the push of the other side', () => {
    expect(textsOf('r1bqkbnr/1p1ppppp/p1p5/3P4/2B1PP2/8/PPP3PP/RNBQK1NR w KQkq - 0 6', 'a2a4')).toContain('makes it harder for Black to play b5');
  });

  it('gives up the pair of bishops', () => {
    const pos = readFen('rnbq1rk1/ppp1ppbp/3p1np1/6B1/3PP3/2N2N2/PPP2PPP/R2QKB1R w KQ - 3 6')!;
    expect(damageOf(pos, readMove(pos, 'g5f6')!).map(({ text }) => text)).toContain('gives up the pair of bishops');
  });

  it('gives no room to a king that has it already', () => {
    expect(textsOf('3rr1k1/2q1bp1p/1p2b1p1/p1p1p3/4P3/P1N1QN1P/1PP2PP1/3RR1K1 b - - 1 21', 'f7f6')).not.toContain('gives the king room to move');
  });

  it('names the push that is stopped, not a bishop that could go there too', () => {
    expect(textsOf('rnbqkb1r/ppp3pp/5n2/3p1P2/3Pp1P1/8/PPP2PBP/RNBQK1NR b KQkq - 0 6', 'h7h6')).toContain('makes it harder for White to play g5');
    expect(textsOf('r1b1k2r/1pqnbppp/2p2n2/p3p1B1/2B1P3/P1N2N2/1PP2PPP/R2Q1RK1 w kq - 0 10', 'a3a4')).toContain('makes it harder for Black to play b5');
  });

  it('names the pawn that a rook attacks from the seventh rank', () => {
    expect(textsOf('8/p7/2p5/1p1b4/6kp/1P2R3/P5P1/6K1 w - - 0 37', 'e3e7')[0]).toBe('attacks the pawn on a7');
  });

  it('goes on after the moves that the short text has told', () => {
    const fen = '5r2/pbkpQ3/1p2p3/8/3P2p1/4P1N1/Pq3PPP/R4RK1 b - - 0 30';
    const line = 'f8f2 f1f2 b2a1 g3f1 b7e4 e7h4 e4f5'.split(' ');
    const told = walkPosition(fen, { fen, depth: 16, source: 'local', pvs: [{ moves: line, score: { type: 'cp', value: 800 } }] }, "The best move is Rxf2. White's best reply is Rxf2. Then Qxa1+ takes the rook on a1.").map(({ text }) => text).join(' ');
    expect(told).toMatch(/^After Qxa1\+, White blocks the check with Nf1/);
  });

  it('shows the capture that an attack leads to', () => {
    const fen = '8/p7/2p5/1p1b4/6kp/1P2R3/P5P1/6K1 w - - 0 37';
    const line = 'e3e7 a7a5 g1f2 b5b4 e7a7 g4f4 a7a5 f4e4'.split(' ');
    const told = walkPosition(fen, { fen, depth: 16, source: 'local', pvs: [{ moves: line, score: { type: 'cp', value: 350 } }] }, "The best move is Re7. Black's best reply is a5.").map(({ text }) => text).join(' ');
    expect(told).toContain('takes the pawn on a5 with Rxa5');
  });

  it('gives a check no other purpose than the check', () => {
    expect(textsOf('8/6k1/1P1R4/P4p2/4p3/4K2p/1r6/8 w - - 0 54', 'd6d7').join()).not.toContain('seventh rank');
  });

  it('says that a pawn stops the push that would hit a piece', () => {
    expect(textsOf('r1b2rk1/b1q2ppp/p3pn2/3p4/3N4/2N1P3/PPP2PPP/R1BQK2R w KQ - 5 14', 'f2f4')[0]).toBe('makes it harder for Black to play e5');
  });

  it('calls no trade a loss', () => {
    const start = readFen('r2q1rk1/ppp2ppp/2n3b1/2b1p3/2P1N3/5NP1/PP3PBP/R1BQR1K1 b - - 0 11')!;
    const best = followLine(start, 'd8d1 e4f6 g7f6 e1d1 a8d8 c1h6'.split(' '));
    expect(outcomeOf(best, balance(start, 'black'), 'black')?.gain).toBe(3);
  });

  it('names a pin that the king steps out of', () => {
    expect(textsOf('r1b2rk1/pp3pb1/2p1n2B/3pP2p/8/3BPP1q/PP1NK3/R2Q2R1 b - - 5 19', 'g8h8')).toContain('frees the bishop on g7 from the pin');
  });

  it('tells that a piece saves itself and attacks another one', () => {
    expect(textsOf('4k3/2q5/8/8/3p4/2N5/8/4K3 w - - 0 30', 'c3d5')[0]).toBe('moves the knight out of danger and attacks the queen on c7');
  });

  it('gives no file to a rook when the other one has it', () => {
    expect(textsOf('r5k1/pb1r1p1p/1p1q2p1/4R3/8/1BNP1P2/PPP1Q1PP/R5K1 w - - 1 21', 'a1e1')).not.toContain('takes the open e-file');
  });

  it('lets a check make no room, and a pawn protect the attacked one first', () => {
    const pos = readFen('rnbqkb1r/1p1p1pp1/p3pn1p/2p5/3P1B2/3BP3/PPPN1PPP/R2QK1NR w KQkq - 0 6')!;
    expect(makesRoom(pos, ['c2c3', 'b8c6', 'd3c2'])).toBeNull();
    const check = readFen('r1bqk2r/1ppn2pp/p3p3/4P3/4p3/2P1P1B1/PP3PPP/R2QKB1R w KQkq - 0 11')!;
    expect(makesRoom(check, ['d1h5', 'e8f8', 'e1c1'])).toBeNull();
  });

  it('ends a mating line with the mate', () => {
    const fen = 'r4rk1/p1p2p1p/1p1b2pP/4p3/6q1/4B3/PPP2QP1/4RRK1 w - - 0 22';
    const scores = { fen, depth: 16, source: 'local' as const, pvs: [{ moves: ['f2f6', 'g4g2', 'g1g2', 'a8e8', 'f6g7'], score: { type: 'mate' as const, value: 3 } }] };
    const [{ text }] = walkPosition(fen, scores, 'White can force checkmate in 3 moves, starting with Qf6.');
    expect(text).toContain('Black plays Rae8, and White gives checkmate with Qg7#.');
  });

  it('calls a capture a trade only when somebody takes back', () => {
    const pos = readFen('1r2kbnr/1bp2pp1/p7/1p2p3/5PPq/1P2PBNp/PnQP3P/R4KNR b k - 1 16')!;
    expect(ideaOf(pos, ['e5f4', 'g3f5', 'h4d8'], () => false)?.text).toBe('takes the pawn on f4');
  });

  it('makes no room for a capture on an empty square', () => {
    const pos = readFen('r2q1rk1/pb1p1pbp/2p2np1/4p3/2P1P3/2N1B3/PP2BPPP/R2Q1RK1 w - - 6 11')!;
    expect(makesRoom(pos, ['c4c5', 'a7a5', 'f2f3', 'b7a6', 'e2a6'])).toBeNull();
  });

  it('protects nothing by stepping off a line', () => {
    expect(textsOf('1k3r1r/1pp3p1/p3p3/5nP1/PP1PN2b/2P1PKp1/6P1/R3B2R w - - 1 23', 'f3e2').join()).not.toContain('protects');
  });

  it('pushes no pawn at the king when it has to protect another one', () => {
    expect(textsOf('rn1q1rk1/pb1n1ppp/1p2p3/2p1P3/1bBP4/2N2P2/PP2N1PP/R1BQ1RK1 w - - 0 11', 'f3f4').join()).not.toContain('towards the black king');
  });

  it('names the queen that a protected-by-tactics bishop attacks', () => {
    const pos = readFen('r1b1k1nr/pppp1ppp/2q5/2bN4/4P3/5P2/PPP2P1P/R1BQKB1R w KQkq - 1 9')!;
    expect(ideaOf(pos, ['f1b5', 'c6g6', 'd5c7'], () => false)?.text).toBe('attacks the queen on c6');
    // When the queen takes the bishop, it attacked nothing
    expect(ideaOf(pos, ['f1b5', 'c6b5', 'd5c7'], () => false)?.text).not.toBe('attacks the queen on c6');
  });

  it('calls no file open when almost every file is', () => {
    expect(textsOf('8/5p2/5k2/5r2/3R2K1/8/8/8 b - - 1 65', 'f5a5').join()).not.toContain('open a-file');
  });

  it('prepares no move back to the square that the piece came from', () => {
    const pos = readFen('4b3/4r1k1/2p2p1p/1pP4p/2pR3P/2P2BP1/5P2/6K1 b - - 0 39')!;
    expect(ideaOf(pos, ['e7b7', 'g1f1', 'b7e7'], () => false)?.text ?? '').not.toContain('Re7');
  });

  it('stops nobody from castling when the check can be blocked', () => {
    const fen = 'r3k1nr/p3n3/2p2p2/8/2Pq2p1/Q4B2/P4PPP/3RKB1R b Kkq - 1 19';
    const moves = ['d4e4', 'e1d2', 'a8d8'];
    const texts = walkPosition(fen, { fen, depth: 16, source: 'local', pvs: [{ moves, score: { type: 'cp', value: 368 } }] }, '').map(({ text }) => text);
    expect(texts.join()).not.toContain('from castling');
  });

  it('names the pin that castling ends', () => {
    expect(textsOf('r3kb1Q/ppp1n2p/6p1/1q6/3p4/3P4/PP3PPP/R1B1R1K1 b q - 1 17', 'e8c8')[0]).toBe('brings the king to safety and frees the knight on e7 from the pin');
  });

  it('gives a bishop the square that it needs', () => {
    const f4 = 'rn1q1rk1/bp3ppp/p1pp1nb1/8/2PP1PP1/1PN4P/P3N1B1/R1BQ1RK1 b - - 0 13';
    expect(textsOf(f4, 'h7h6')).toContain('gives the bishop on g6 the square h7');
    // Without the pawn on g4, f5 only loses a pawn
    expect(textsOf(f4.replace('2PP1PP1', '2PP1P2'), 'h7h6')).not.toContain('gives the bishop on g6 the square h7');
  });

  it('challenges a knight far up the board, and prepares no pawn move to its square', () => {
    const fen = 'rnbqkb1r/1pp1pppp/1n6/p3N3/P1PP4/8/1P3PPP/RNBQKB1R b KQkq - 0 7';
    expect(textsOf(fen, 'b6d7')).toContain('challenges the knight on e5');
    expect(preparesPush(readFen(fen)!, ['b6d7', 'e5f3', 'e7e5'])).toBeNull();
  });

  it('gives a bishop a way back before a knight chases it', () => {
    expect(textsOf('rnbq1rk1/p1ppb1pp/1p2pn2/5p2/3P1B2/3BPN2/PPP2PPP/RN1Q1RK1 w - - 0 7', 'h2h3')).toContain('gives the bishop on f4 the square h2');
  });

  it('calls it a queen trade when both queens go', async () => {
    const fen = 'r4rk1/p4pbp/2p1q1p1/1p6/8/1Q1PB3/PP2BPPP/1R3RK1 w - - 0 17';
    const scores = { fen, depth: 16, source: 'local' as const, pvs: [{ moves: ['b3e6', 'f7e6'], score: { type: 'cp' as const, value: 700 } }] };
    expect(await writePositionText({ fen, scores, facts: [] }, async () => null)).toContain('Qxe6, which trades queens to make things simpler, and Black takes back with fxe6.');
  });
});
