import { describe, expect, it } from 'vitest';
import { replayGame } from '../src/core/gameReview.js';
import { describeGameEnd, findMoveReason, nameLoss } from '../src/core/moveReason.js';
import type { EngineEval, EngineScore } from '../src/types.js';

const cp = (value: number): EngineScore => ({ type: 'cp', value });
const mate = (value: number): EngineScore => ({ type: 'mate', value });

/** The last move of `moves` is the mistake. Both lines are in UCI, the best one from the position before it. */
function reasonOf(moves: string, best: [EngineScore, string], reply: [EngineScore, string], fen?: string) {
  const move = replayGame(moves.split(' '), fen)!.at(-1)!;
  const scores = (at: string, [score, line]: [EngineScore, string]): EngineEval => ({ fen: at, source: 'local', pvs: [{ score, moves: line.split(' ') }] });
  return findMoveReason(move, scores(move.fenBefore, best), scores(move.fenAfter, reply));
}

describe('findMoveReason', () => {
  it('names a mate that the move allows', () => {
    expect(reasonOf('e4 e5 Qh5 Nc6 Bc4 Nf6', [cp(20), 'g7g6 h5f3'], [mate(1), 'h5f7'])).toEqual({ kind: 'allows mate', text: 'allows mate in 1', line: '4. Qxf7#' });
  });

  it('names a mate that the move misses, for Black too', () => {
    expect(reasonOf('f3 e5 g4 Nc6', [mate(-1), 'd8h4'], [cp(-100), 'b1c3 h7h5'])).toEqual({ kind: 'misses mate', text: 'misses mate in 1', line: '2... Qh4#' });
  });

  it('names a draw that ends a won game at once', () => {
    const knight = '8/4P3/3k4/8/3K4/8/8/8 w - - 0 1';
    expect(reasonOf('e8=N+', [mate(9), 'e7e8q d6c7'], [cp(0), ''], knight)).toEqual({ kind: 'draw', text: 'draws, with too few pieces left to mate', line: '' });
    const queen = '7k/8/5K2/6Q1/8/8/8/8 w - - 0 1';
    expect(reasonOf('Qg6', [mate(2), 'f6f7 h8h7 g5g7'], [cp(0), ''], queen)).toEqual({ kind: 'draw', text: 'draws by stalemate', line: '' });
    expect(describeGameEnd('Qg6', '7k/8/5KQ1/8/8/8/8/8 b - - 1 1')).toMatch(/stalemate/);
    expect(describeGameEnd('Qg7#', '7k/6Q1/5K2/8/8/8/8/8 b - - 1 1')).toMatch(/checkmate/);
    expect(describeGameEnd('e4', 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1')).toBeNull();
  });

  it('stops at the queen, not at what falls after it in a lost position', () => {
    // White gives a knight too, because nothing matters any more
    const fen = 'r5k1/5ppp/4bq2/8/3n1Q2/5N2/5PPP/4R1K1 w - - 0 1';
    expect(reasonOf('Re5', [cp(0), 'f4f6 g7f6 f3d4'], [cp(-1500), 'f6f4 f3d4 f4d4 h2h3 d4e5'], fen)?.text).toBe('loses the queen');
  });

  it('says nothing when the mate only comes sooner, or later', () => {
    expect(reasonOf('f3 e5 g4 Nc6', [mate(-1), 'd8h4'], [mate(-3), 'b1c3 h7h5'])).toBeNull();
  });

  it('names a piece that the reply wins, and stops when the exchange is over', () => {
    // 3. Nxe5 gives a knight for a pawn
    const reason = reasonOf('e4 e5 Nf3 Nc6 Nxe5', [cp(30), 'f1b5 a7a6 b5a4 g8f6'], [cp(-250), 'c6e5 d2d4 e5g6 h2h4']);
    expect(reason).toMatchObject({ kind: 'loses', text: 'loses a knight for a pawn', line: '3... Nxe5' });
  });

  it('gives the same reason for a short line and a long one', () => {
    // 12. Qb3 Bxd2+ 13. Nxd2 Kxd6. In two of the lines the knight on e4 falls too, much later
    const fen = 'rn5r/pp1k1ppp/3N1n2/q7/1b1pp3/5N2/PP1B1PPP/R2QKB1R w KQ - 0 12';
    const best: [EngineScore, string] = [cp(511), 'd6b7 a5b6 f3d4 d7c8 d4b5 c8b7 d2b4 b8c6 b5d6'];
    const lines = [
      'b4d2 f3d2 d7d6 e1c1 d6e7 b3b7 b8d7 d2b3 a5g5 c1b1 h8b8 b7a6 e7f8',
      'b4d2 f3d2 d7d6 e1c1 d6e7 d2e4 a5c7 c1b1 f6e4 d1e1 h8d8 b3f3 e7f8 f3e4 g7g6 e4h4 f8g7',
      'b4d2 f3d2 d7d6 e1c1 d6e7',
    ];
    const texts = lines.map((line) => reasonOf('Qb3', best, [cp(0), line], fen)?.text);
    expect(texts).toEqual(lines.map(() => 'loses a knight'));
  });

  it('sees that one of two captures on the same square gives a piece back', () => {
    const fen = 'r2qk2r/pppb1pp1/2np1n2/2b1p1p1/3NP1b1/2PP3P/PP3PB1/RNBQR1K1 w kq - 0 12';
    expect(reasonOf('Bh1 a6 hxg4', [cp(0), 'h3g4'], [cp(0), 'g4g5'], fen)).toBeNull();
    const taken = 'r3k2r/ppp2pp1/2np1n2/2b1p3/3NP1b1/2PPB2P/PP3P2/RN1QRBK1 w kq - 0 12';
    const best: [EngineScore, string] = [cp(390), 'h3g4 c6e5 g4g5 f6g4 b1c3 d6d5'];
    expect(reasonOf('hxg4', best, [cp(390), 'c6e5 g4g5 f6g4'], taken)).toBeNull();
  });

  it('leaves out a swap that only Stockfish plays before the same piece falls', () => {
    // 20... Nxh5 attacks two bishops. 21. Nb5 Bxb5 22. Bxb5 only swaps a knight for a bishop first
    const fen = '5k2/pp3pbp/2b1pnp1/7q/2Br1B2/P1N4P/1P2QPP1/5RK1 w - - 1 20';
    expect(reasonOf('Qxh5', [cp(-90), 'f4e3 h5e2 c4e2'], [cp(-630), 'f6h5 c3b5 c6b5 c4b5 h5f4'], fen)).toEqual({ kind: 'loses', text: 'loses a bishop', line: '20... Nxh5, then Nxf4', proof: '20... Nxh5 21. Nb5 Bxb5 22. Bxb5 Nxf4' });
  });

  it('counts an even trade as nothing', () => {
    expect(reasonOf('e4 e5 Nf3 Nc6 Bb5 a6 Bxc6', [cp(30), 'b5a4 g8f6 e1g1 f8e7'], [cp(-60), 'd7c6 e1g1 f8d6'])).toBeNull();
  });

  it('names what the better move wins', () => {
    // 2... Qxd5 takes the pawn back, 2... a6 does not
    const reason = reasonOf('e4 d5 exd5 a6', [cp(-10), 'd8d5 b1c3 d5a5 d2d4'], [cp(90), 'd2d4 g8f6 c2c4 e7e6']);
    expect(reason).toEqual({ kind: 'misses', text: 'misses a chance to win back a pawn', line: '2... Qxd5' });
  });

  it('does not count a pawn that the other side can take back', () => {
    expect(reasonOf('e4 d5 Nc3', [cp(60), 'e4d5 g8f6 g1f3 b8d7'], [cp(-20), 'd5d4 c3e2 e7e5 e2g3'])).toBeNull();
  });

  it('knows the exchange', () => {
    const fen = '6k1/8/8/2b5/8/4P3/3R4/6K1 w - - 0 1';
    expect(reasonOf('Rd4', [cp(300), 'g1f2 g8f7'], [cp(60), 'c5d4 e3d4 g8f7 g1f2'], fen)).toMatchObject({ text: 'loses the exchange', line: '1... Bxd4 2. exd4' });
  });

  it('gives no reason after a single capture that can be taken back', () => {
    expect(reasonOf('e4 d5 Nc3', [cp(30), 'e4d5 d8d5 b1c3 d5a5'], [cp(-20), 'd5e4 c3e4'])).toBeNull();
  });

  it('does not count on a pawn at the end of a long line', () => {
    expect(reasonOf('e4 e5 Nf3 Qf6', [cp(20), 'b8c6 f1b5 g8f6 e1g1 f6e4 d2d4'], [cp(90), 'b1c3 c7c6 d2d4 e5d4'])).toBeNull();
  });

  it('stops the line when the queen is gone, although a pawn follows', () => {
    // 16... Qb8 17. Rc8+ wins the queen for a rook
    const fen = 'r3k2r/p4ppp/3b1n2/4N3/4N3/8/Q4PPP/2R3K1 b kq - 0 16';
    const reason = reasonOf('Qb8', [cp(0), 'd8b6 g2g3'], [cp(500), 'c1c8 b8c8 e4d6 e8f8 d6c8 a8c8 a2a4 h7h6 a4a7'], fen.replace('r3k2r', 'r2qk2r'));
    expect(reason).toMatchObject({ kind: 'loses', line: '17. Rc8+ Qxc8 18. Nxd6+ Kf8 19. Nxc8 Rxc8' });
  });

  it('names a promotion, not a queen that was never there', () => {
    const lets = reasonOf('Kc1', [cp(-200), 'b1a1 a3a4'], [cp(-900), 'a3a2 c1d2 b3b2 d2e3 b2b1q'], '8/8/8/8/8/kp6/8/1K6 w - - 0 73');
    expect(lets?.text).toBe('lets a pawn promote');
    const misses = reasonOf('Kf3', [cp(900), 'b7b8q g8g7'], [cp(100), 'g8g7 f3e4'], '6k1/1P6/8/8/8/8/6K1/8 w - - 0 50');
    expect(misses).toMatchObject({ text: 'misses a promotion', line: '50. b8=Q+' });
    // It promoted, only not in the best way
    expect(reasonOf('e8=Q', [cp(0), 'e7f8q'], [cp(-300), 'h1b7'], '5n2/4P2k/8/8/8/8/K7/7q w - - 0 1')).toBeNull();
  });

  it('does not call a queen lost that is won back a moment later', () => {
    const fen = '3q1rk1/p4pp1/8/8/8/8/PPBQ1PPP/3R2K1 w - - 0 1';
    const reason = reasonOf('Qd4', [cp(200), 'd2d8 f8d8 d1d8'], [cp(-10), 'd8d4 c2h7 g8h7 d1d4 f8e8 g1f1'], fen);
    expect(reason?.text ?? '').not.toContain('queen');
  });

  it('gives no reason when the only move of the reply can be taken back', () => {
    const fen = '3q2k1/5ppp/8/8/8/2P5/3R1PPP/3R2K1 w - - 0 1';
    expect(reasonOf('Rd4', [cp(300), 'd2d8 g8h7'], [cp(0), 'd8d4'], fen)?.kind).not.toBe('loses');
  });

  it('does not blame the move for material that the best move loses too', () => {
    const fen = 'r2q1rk1/ppp1ppbp/5n2/3p1Bp1/1n1P3N/2N1PP2/PPP3PP/R1BQ1RK1 w - - 0 1';
    expect(reasonOf('Nxd5', [cp(-150), 'f5h3 g5h4 f3f4'], [cp(-300), 'b4d5 f5g4 g5h4'], fen)).toBeNull();
  });

  it('names a mate that the reply threatens', () => {
    // The bishop already aims at h7, so the threat was there before a6
    const fen = '3q1rk1/pp3ppp/8/8/8/3Q4/PP3PPP/1B3RK1 b - - 0 1';
    expect(reasonOf('a6', [cp(0), 'g7g6 b1c2'], [cp(200), 'b1c2 g7g6'], fen)?.kind).not.toBe('threat');
    const other = '3q1rk1/pp3ppp/8/8/8/3Q4/PP3PPP/3B1RK1 b - - 0 1';
    expect(reasonOf('a6', [cp(0), 'g7g6 a2a3 a7a6'], [cp(200), 'd1c2 g7g6'], other)).toEqual({ kind: 'threat', text: 'allows a mate threat', line: '2. Bc2, then Qxh7#' });
    // The best move allows the same threat, so that is not what went wrong
    expect(reasonOf('a6', [cp(0), 'b7b6 d1c2 g7g6'], [cp(200), 'd1c2 g7g6'], other)?.kind).not.toBe('threat');
  });

  it('names a perpetual check that the move misses, and one that it allows', () => {
    const fen = '6k1/6p1/8/7Q/8/8/qr6/7K w - - 0 1';
    const checks = 'h5e8 g8h7 e8h5 h7g8 h5e8 g8h7';
    expect(reasonOf('Qg5', [cp(0), checks], [cp(-900), 'a2a1 g5c1 a1c1'], fen)).toEqual({ kind: 'misses', text: 'misses a draw by perpetual check', line: '1. Qe8+ Kh7 2. Qh5+ Kg8 3. Qe8+' });
    const black = '6k1/6p1/8/7Q/8/8/qr6/7K b - - 0 1';
    expect(reasonOf('Qa1+', [cp(-900), 'g7g6 h5h4 b2b1'], [cp(0), 'h1h2'], black)?.text ?? '').not.toContain('perpetual');
    const allows = reasonOf('Qa3', [cp(-900), 'g7g6 h5h4 b2b1'], [cp(0), checks], black);
    expect(allows).toMatchObject({ kind: 'draw', text: 'allows a draw by perpetual check', line: '2. Qe8+ Kh7 3. Qh5+ Kg8 4. Qe8+' });
    // The same moves with a winning score are only a detour
    expect(reasonOf('Qg5', [cp(300), checks], [cp(-900), 'a2a1 g5c1 a1c1'], fen)?.text ?? '').not.toContain('perpetual');
  });

  it('survives lines without moves', () => {
    const move = replayGame(['e4', 'a5'])![1];
    const empty = (fen: string): EngineEval => ({ fen, pvs: [], source: 'local' });
    expect(findMoveReason(move, empty(move.fenBefore), empty(move.fenAfter))).toBeNull();
  });
});

describe('findMoveReason in real games', () => {
  it('names two pawns that fall within six plies', () => {
    const fen = 'r1b2rk1/p2n1ppp/2p2b2/qp2p3/8/P1NP1N1P/1PP1QPP1/2KR1B1R w - - 0 12';
    const reason = reasonOf('b4', [cp(-155), 'e2e1 a5c7 d3d4 e5d4 f3d4'], [cp(-540), 'a5a3 c1d2 a7a5 d1b1 a5b4'], fen);
    expect(reason).toMatchObject({ kind: 'loses', text: 'loses two pawns' });
  });

  it('blames the move when the best line loses something only at its very end', () => {
    const fen = 'r4rk1/p1p2ppp/2p1p3/3pP3/7B/2P2P1K/P6P/R6R b - - 0 20';
    const reason = reasonOf('Rad8', [cp(230), 'f7f6 e5f6 g7f6 a1b1 g8f7 b1b7 f8c8 h4g3 f7g6 g3c7'], [cp(510), 'h4d8 f8d8 h3g3 h7h5'], fen);
    expect(reason).toEqual({ kind: 'loses', text: 'loses the exchange', line: '21. Bxd8 Rxd8' });
  });

  it('prefers a bigger win that was there over a small loss', () => {
    const fen = 'rn1q1r1k/ppp3b1/3p2pp/5P2/3P1P2/3B3P/PP4P1/RN1Q1RK1 b - - 0 15';
    const best = 'g7d4 g1h2 d4b2 b1d2 b2a1 d1a1 d8f6 a1f6 f8f6 f5g6';
    const reason = reasonOf('Nc6', [cp(-140), best], [cp(75), 'b1c3 d8f6 g1h2 g6f5'], fen);
    expect(reason).toEqual({ kind: 'misses', text: 'misses a chance to win two pawns', line: '15... Bxd4+ 16. Kh2 Bxb2' });
  });

  it('does not say that a move misses what it takes itself', () => {
    const fen = 'r2q1rk1/pp3pp1/3bb1np/2pp4/5n2/2PP3P/PPBBNQP1/RN2K2R w KQ - 0 16';
    expect(reasonOf('Nxf4', [cp(150), 'd2f4 g6f4 e2f4 d8g5'], [cp(20), 'd6f4 d2f4 g6f4 e1g1'], fen)?.text ?? '').not.toContain('misses');
    const start = 'r1b1kb2/ppp2Nqp/5n2/3Pp3/2Bn4/2N5/PPPP1PPP/R1BQK2R b KQq - 0 9';
    // 9... Qxg2 wins the knight too, and a pawn more
    expect(reasonOf('Qxf7', [cp(-300), 'g7g2 h1f1 e8f7 f2f3'], [cp(320), 'c3b5 c8g4 f2f3 g4f3 g2f3 e8c8 c2c3'], start)).toBeNull();
  });

  it('names what falls after a capture that looked good', () => {
    // 19... Bb5 attacks the queen and the rook that just took on f1
    const skewer = reasonOf('Rxf1', [cp(-60), 'e2f1 a8f8 f1e1 g6c2'], [cp(-470), 'd7b5 e2f3 b5f1 f3f1 a8f8 f1c1'], 'r5k1/1pBb2pp/p3p1q1/3p4/8/2P1P3/PP2Q1PP/R4rK1 w - - 0 19');
    expect(skewer).toMatchObject({ kind: 'loses', text: 'loses the exchange', line: '19... Bb5 20. Qf3 Bxf1 21. Qxf1' });
    // 29... Bxg5 takes a bishop, but after a check on h7 White takes it back
    const fen = 'r5k1/1pq1bppp/2p5/3pP1B1/3PB2P/1P1QR3/r1P2KP1/4R3 b - - 0 29';
    const check = reasonOf('Bxg5', [cp(160), 'd5e4 d3e4 h7h6 g5e7 c7e7 f2g3'], [cp(630), 'e4h7 g8f8 h4g5 c6c5 e5e6 c5c4'], fen);
    expect(check?.text).toBe('misses a chance to win a bishop for a pawn');
    // Either piece takes on e5, so the rook does not miss that pawn
    const same = '3r2k1/pp3ppp/8/4pP2/3P4/6KP/PP1r4/R3R3 w - - 2 27';
    expect(reasonOf('Rxe5', [cp(-87), 'd4e5 d8d3 g3f4 d3d4 f4f3'], [cp(-207), 'd8d3 g3f2 d3d4 e5e7 d4d2 f2f3'], same)).toBeNull();
  });

  it('names the queen that is lost in the middle of a longer exchange', () => {
    const fen = 'r1b1k3/p1p2q1p/5n2/1N1Pp3/1bBn4/3P4/PPPB1PPP/R2QK2R b KQq - 0 12';
    const best = 'c8g4 f2f3 g4f3 g2f3 f6e4 b5d4 b4d2 e1e2 f7f4 d3e4';
    const reason = reasonOf('c5', [cp(520), best], [cp(870), 'b5d6 e8f8 d6f7 b4d2 d1d2 f8f7 e1g1 c8b7'], fen);
    expect(reason).toMatchObject({ kind: 'loses', text: 'loses the queen for a knight' });
  });

  it('names a much bigger loss when the best move loses something too', () => {
    // The knight on a4 falls either way, the rook does not
    const fen = '3r2k1/5ppp/8/1p6/N7/7P/5PP1/4R1K1 w - - 0 1';
    const reason = (reply: string) => reasonOf('Rd1', [cp(-300), 'g2g3 b5a4'], [cp(-900), reply], fen);
    expect(reason('d8d1 g1h2 b5a4')).toMatchObject({ kind: 'loses', text: 'loses a rook' });
    expect(reason('b5a4 d1d2')).toBeNull();
  });

  it('keeps a trade of many pieces short', () => {
    const change = new Map([['queen', -1], ['rook', -1], ['bishop', 1]] as const);
    expect(nameLoss(change as never)).toBe('material');
    const queen = new Map([['queen', -1], ['bishop', 1], ['knight', 1]] as const);
    expect(nameLoss(queen as never)).toBe('the queen for a bishop and a knight');
    // The pawn is not worth more words
    const pieces = new Map([['rook', -1], ['bishop', -1], ['pawn', 1]] as const);
    expect(nameLoss(pieces as never)).toBe('a rook and a bishop');
  });
});
