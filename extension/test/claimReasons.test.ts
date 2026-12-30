// Reasons that 1.2 gave in test texts, each next to a true one of the same kind that must stay.
import { describe, expect, it } from 'vitest';
import { type ClaimContext, createClaimGuard } from '../src/core/claimGuard';

type Score = { type: 'cp' | 'mate'; value: number };
const line = (score: Score, moves: string) => ({ fen: '', pvs: [{ score, moves: moves.split(' ') }] });
const cp = (value: number, moves: string) => line({ type: 'cp', value }, moves);
const mate = (value: number, moves: string) => line({ type: 'mate', value }, moves);
const ctx = (fen: string, moveUci: string, evalBefore: any, evalAfter: any, verdict: ClaimContext['verdict'], facts: string[] = []): ClaimContext =>
  ({ fen, moveUci, evalBefore, evalAfter, facts, verdict });
const check = (c: ClaimContext, text: string) => createClaimGuard(c)!.check(text, true);

const QD7 = ctx('1r3rk1/5ppp/p1q2n2/3pb3/2p3P1/2P1P2Q/PP4BP/R1B2RK1 b - - 1 19', 'c6d7',
  cp(-456, 'f6e4 b2b3 c4b3 a2b3 e5c3 a1b1 c6e6 g4g5 e6h3 g2h3'), cp(-334, 'g4g5 d7h3 g2h3 f6e4 f1d1 f8d8 h3g2 f7f5 g5f6 g7f6'), 'Inaccuracy', ["After Qd7, White's best reply is g5."]);
const NXD4 = ctx('r1bqr1k1/ppp2pbp/3p1np1/3Np1B1/2BnP3/3P1Q1P/PPP1NPP1/R3K2R w KQ - 5 12', 'e2d4',
  cp(825, 'e2d4 c7c6 d5f6 g7f6 g5f6 d8a5 c2c3 d6d5 c4b3 a5b6'), cp(838, 'f6d5 g5d8 e5d4 c4d5 e8d8 d5f7 g8h8 f7b3 g7e5 f3d1'), 'Best');
const RXF7 = ctx('r5k1/pp1b1r2/2n4p/2Bn3N/8/PB6/1P4PP/4RRK1 w - - 5 31', 'f1f7',
  cp(700, 'b3d5 d7f5 d5f7 g8f7 f1f5 f7g6'), cp(650, 'g8f7 b3d5 f7g6 h5f4 g6g5 e1f1 a8e8 g2g3'), 'Good');
const BG2 = ctx('rn1qk2r/ppp1ppbp/3p2p1/3n2P1/3P2bP/5N2/PPP1PP2/RNBQKB1R w KQkq - 1 7', 'f1g2',
  cp(22, 'f3h2 g4h5 f1h3 e8g8 h2f1 c7c5 d4c5 d6c5 f1g3 d8a5'), cp(20, 'c7c6 f3h2 d8d7 d1d3 b8a6 h2g4 d7g4 g2d5 c6d5 c1e3'), 'Good');
const RFF8 = ctx('r5k1/p5pp/2p5/4p3/q2p1r2/3P3N/1P1Q1P2/1K1R2R1 b - - 4 24', 'f4f8',
  cp(229, 'f4f7 h3g5 f7b7 d2c2 a4c2 b1c2 a7a5 d1a1 a5a4 a1a2'), cp(359, 'h3g5 a8b8 g5e6 f8f7 e6c5 a4b5 d1c1 a7a5 d2e2 f7e7'), 'Inaccuracy',
  ['After Rff8, White is clearly better.', "After Rff8, White's best reply is Ng5."]);
const NGE2 = ctx('rnbqk2r/pp2ppbp/2pp1np1/8/2PPP3/2NB4/PP3PPP/R1BQK1NR w KQkq - 0 6', 'g1e2',
  cp(61, 'h2h3 e8g8 g1f3 e7e5 e1g1 e5d4 f3d4 b8d7 c1f4 d7c5'), cp(53, 'a7a6 e1g1 b7b5 c1g5 h7h6 g5e3 e7e5 h2h3 e8g8 d1d2'), 'Good', ["After Nge2, Black's best reply is a6."]);
const C6 = ctx('2kr1b1r/1ppq1ppp/4pn2/PN1p4/1P1P1B2/2PQPN2/5PPP/R5K1 b - - 0 18', 'c7c6',
  cp(308, 'f8d6 a5a6 b7b6 c3c4 d5c4 d3c4 c8b8 a6a7 b8b7 f3e5'), mate(1, 'b5a7'), 'Blunder', ["After c6, White's best reply is Na7#."]);
const NGF6 = ctx('r1bqkbnr/pp1npppp/2p5/8/3PN3/8/PPP1QPPP/R1B1KBNR b KQkq - 2 5', 'g8f6', cp(40, 'd7f6 e4f6 e7f6'), mate(1, 'e4d6'), 'Blunder');
const RD1 = ctx('1r3r1k/p1p4p/5pp1/q7/4Q2P/1n1B1P2/PP3P2/R4K1R w - - 4 19', 'a1d1',
  cp(-99, 'e4e1 b3d2 f1g2 f8e8 e1c1 d2f3 c1c6 f3e5 c6f6 h8g8'), cp(-511, 'b3d2 d1d2 a5d2 b2b3 f8e8 e4c4 b8d8 d3e4 d2f4 f1g2'), 'Blunder', ["After Rd1, Black's best reply is Nd2+."]);
const A5 = ctx('1r1qkbnr/p1pn2pp/5p2/4pb2/3p4/PP1P2P1/1BP1PPBP/RN1QK1NR b KQk - 0 8', 'a7a5',
  cp(100, 'g8h6 g1f3 f8e7 e1g1 c7c5 a3a4 d7b6'), cp(171, 'g1f3 f8d6 b1d2 d7b6 e1g1 g8e7 c2c3 c7c5 d2e4 e8g8'), 'Inaccuracy', ["After a5, White's best reply is Nf3."]);
const B6 = ctx('r4b2/1p3k2/p1p3r1/2N4p/8/P5Pb/1PPP1P1P/R1B1R1K1 b - - 0 19', 'b7b6',
  cp(-349, 'f8c5 d2d3 c5d4 a1b1 g6e6 e1e6 h3e6 c1d2 a8e8 d2c3'), cp(556, 'c5e4 f8g7 c2c3 c6c5 d2d3 f7g8 f2f3 a8f8 g1f2 h5h4'), 'Blunder',
  ['After b6, White is winning.', "After b6, White's best reply is Ne4."]);
const CXD5 = ctx('3r1rk1/p1pqnpbp/1p2n1p1/3b4/1PP5/P3PNNP/4BPP1/1RBQ1RK1 w - - 0 16', 'c4d5',
  cp(718, 'c4d5 e7d5 c1b2 g7b2 b1b2 c7c5 d1a1 c5b4 a3b4 f7f5'), cp(708, 'e7d5 c1d2 d5c3 d2c3 d7d1 e2d1 g7c3 g1h2 c3g7 d1b3'), 'Only move');
const BG5 = ctx('r3kb1r/2q2ppp/p4n2/1ppbpP2/8/3PB1P1/PPP1NQBP/R4RK1 w kq - 0 15', 'e3g5',
  cp(46, 'e2c3 d5g2 f2g2 a8d8 e3g5 c5c4 a1d1 c4d3 d1d3 d8d3'), cp(-26, 'f6g4 f2e1 d5g2 g1g2 h7h6 g5d2 g4f6 e2c3 f8e7 c3e4'), 'Inaccuracy');
const BC6 = ctx('r2q1rk1/1bpnppbp/pp1p1np1/1B1P4/4P3/2N1BN2/PPPQ1PPP/2KR3R w - - 0 10', 'b5c6',
  cp(49, 'b5c6 b7c6 d5c6 d7c5 e4e5 f6g4 h2h4 h7h5 d2e2 a8a7'), cp(49, 'b7c6 d5c6 d7c5 e4e5 f6g4 h1e1 c5e6 d2e2 d8e8 e2c4'), 'Best');
const BXC6 = ctx('r4rk1/ppq1ppbp/2n2np1/3p1bN1/B2P4/P1P4P/1P1N1PP1/R1BQ1RK1 w - - 7 15', 'a4c6',
  cp(13, 'f1e1 a7a6 d2f1 b7b5 a4b3 a6a5 f1e3 e7e6'), cp(-36, 'b7c6 d2b3 h7h6 g5f3 f6e4 f1e1 f8b8 f3d2 e4d2'), 'Good');
const GXH3 = ctx('r2qkbnr/1pp2ppp/p1np4/4p3/2B1P3/2P2N1b/PP1P1PP1/RNBQ1RK1 w kq - 0 7', 'g2h3',
  cp(449, 'g2h3 d8d7 g1h2 h7h6 d2d4 g7g5 c4e2 g5g4 d4d5 c6e7'), cp(468, 'd8d7 d2d4 h7h6 g1h2 g7g5 f1g1 e8c8 d1a4 e5d4 c3d4'), 'Only move');
const RF1 = ctx('5rk1/5bbp/p4pp1/qp1N4/2rPp3/P1N1P1PP/1P2Q1P1/R1R3K1 w - - 1 24', 'c1f1',
  cp(292, 'b2b3 f7d5 b3c4 d5c4 e2e1 f6f5 a3a4 a5d8 a4b5 a6b5'), cp(48, 'a5d8 d5f4 f6f5 g3g4 g6g5 f4h5 f7h5 g4h5 h7h6 a3a4'), 'Blunder', ['Unlike Rf1, the best line with b3 wins a pawn.']);
const RXB2 = ctx('1rb2rk1/3nbpp1/p4n1p/q3p3/B3P3/4BN1P/1P1N1PP1/2RQR1K1 b - - 0 17', 'b8b2',
  cp(62, 'e7b4 d2c4 a5d8 e1e2 d8e7 e3d2 b4d2 d1d2 d7c5 f3e5'), cp(561, 'd2c4 a5b4 c4b2 b4b2 c1c7 b2b8 d1c2 e7d6 c7c4 a6a5'), 'Blunder');
const RXH8 = ctx('2kr3N/pp3Qpp/2np1n2/4p3/4p1qP/8/PPPN1PP1/R3K2R b KQ - 6 16', 'd8h8',
  cp(-364, 'c6d4 e1f1 g4e2 f1g1 e2d2 h1h3 c8b8 f7e7 d8d7 e7f8'), cp(28, 'd2c4 g4d7 f7d7 c8d7 e1c1 d6d5 h1e1 b7b5 c4d2 d7e6'), 'Blunder');
const NC6 = ctx('rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2', 'b8c6',
  cp(30, 'b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1'), cp(30, 'f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1'), 'Best');

describe('a position that is lost already', () => {
  const LOST = ctx('rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2', 'b8c6', cp(1100, 'd7d6 f1b5'), cp(1150, 'f1b5 a7a6'), 'Good');
  it('gets no praise for a move that only does not make it worse', () => {
    expect(check(LOST, 'The best move is d6, but Nc6 is still a solid choice in this complex opening.').text).toBe('The best move is d6, but Nc6 is not much worse.');
    expect(check(LOST, 'Although d6 is technically the best move, Nc6 keeps the position manageable.').text).toBe('Although d6 is technically the best move, Nc6 is not much worse.');
    const KE2 = ctx('1r6/5pp1/7p/p3p3/Pr1pPkP1/1P1K1P2/1R1R4/8 w - - 27 58', 'd3e2', cp(-673, 'd3c2 b8c8 c2b1 c8c3 b1a2 b4b7 a2a3 c3f3 d2e2 f3e3'), cp(-741, 'b4b3 b2c2 b3f3 c2c7 f7f6 c7g7 f4e4 g7d7 f3e3 e2f1'), 'Good');
    expect(check(KE2, 'Although Kc2 is technically the best move, Ke2 keeps the position manageable.').text).toBe('Although Kc2 is technically the best move, Ke2 is not much worse.');
    expect(check(LOST, 'Nc6 is a solid choice in this opening.').text).toBe('Nc6 changes little in a lost position.');
    expect(check(LOST, 'Nc6 is a solid choice that attacks the d4 square.').text).toBe('Nc6 attacks the d4 square.');
    expect(check(LOST, 'This is a good move in the opening.').text).toBe('This changes little in a lost position.');
    expect(check(LOST, 'Although the best move is d6, Nc6 remains a good option.').text).toBe('Although the best move is d6, Nc6 is not much worse.');
    expect(check({ ...LOST, fen: 'r3k2r/ppp2ppp/8/8/8/8/PPP2PPP/4K2R w Kkq - 0 1', moveUci: 'e1h1', evalBefore: cp(-900, 'e1e2 e8c8'), evalAfter: cp(-950, 'e8c8 f1e1') }, 'O-O keeps going. Although White is lost, castling remains the most practical response.').text).toContain('castling changes little.');
    expect(check(LOST, "White's most natural response is Bb5.").dropped).toEqual([]);
    expect(check(LOST, 'Nc6 develops the knight. White replies with Bb5.').dropped).toEqual([]);
    expect(check({ ...LOST, evalBefore: cp(30, 'd7d6 f1b5'), evalAfter: cp(40, 'f1b5 a7a6') }, 'Nc6 is a solid choice.').dropped).toEqual([]);
  });
});

describe('reasons', () => {
  it.each([
    ['attacks', QD7, 'White replies with g5.', 'This attacks the knight and rook at the same time.', 'This attacks the knight and queen at the same time.'],
    ['king safety', RXH8, 'The best move is Nd4.', 'This move also improves king safety.', 'This move also attacks the c2 pawn.'],
    ['threat', RD1, 'Rd1 is a blunder.', 'It ignores the immediate check.', 'It ignores the fork with Nd2+.'],
    ['material', RXB2, 'The best move is Bb4.', 'This keeps Black up a pawn.', 'This keeps material equal.'],
    ['advantage', B6, 'b6 is a blunder.', 'This allows White to keep a winning advantage.', 'This allows White to take a winning advantage.'],
    ['advantage', CXD5, 'cxd5 wins a bishop.', 'While the move Qb3 offers a slightly better position, cxd5 is the right decision.', 'While the move Qb3 is also good, cxd5 is the right decision.'],
    ['pawns', NC6, 'Nc6 develops the knight.', 'It adds to the tension between the d2 and e4 pawns.', 'It protects the pawn on e5.'],
    ['material', A5, 'The best move is Nh6.', 'Nh6 avoids losing a pawn.', 'Nh6 develops the knight.'],
  ])('%s', (reason, c, lead, wrong, right) => {
    expect(check(c, `${lead} ${wrong}`)).toMatchObject({ dropped: [wrong], reasons: [reason] });
    expect(check(c, `${lead} ${right}`).text).toBe(`${lead} ${right}`);
  });

  it('knows a defender, a retreat and a move for the center', () => {
    const defender = 'This capture removes a key defender.';
    expect(check(NXD4, `Nxd4 is the best move. ${defender}`).dropped).toEqual([defender]);
    expect(check(RXF7, `Rxf7 is a good move. ${defender}`).dropped).toEqual([]);
    expect(check(BG2, 'Bg2 is a good move. This bishop retreat keeps things flexible.').dropped).toHaveLength(1);
    expect(check(RFF8, 'Rff8 is an inaccuracy. This rook retreat is passive.').dropped).toEqual([]);
    expect(check(NC6, 'Nc6 is the best move. It fights for the center.').dropped).toEqual([]);
  });

  it('knows which mate was a threat before the move', () => {
    expect(check(C6, 'c6 is a blunder because it ignores the immediate threat of Na7 checkmate.').dropped).toHaveLength(1);
    expect(check(RD1, 'Rd1 is a blunder because it ignores a dangerous check.').dropped).toEqual([]);
    expect(check(NGF6, 'Ngf6 is a blunder because it ignores the immediate threat of Nd6 checkmate.').dropped).toEqual([]);
  });
});

describe('an undefended piece that a move attacks', () => {
  // 6. Nxe5 in the trap of Legal: the pawn on b7 defends the knight on c6
  const LEGAL = ctx('r2qkbnr/ppp2ppp/2np4/4p2b/2B1P3/2N2N1P/PPPP1PP1/R1BQK2R w KQkq - 1 6', 'f3e5', cp(150, 'f3e5 c6e5 d1h5 e5c4 h5b5 c7c6 b5c4'), cp(150, 'c6e5 d1h5 e5c4 h5b5 c7c6 b5c4'), 'Best');
  it('is undefended after that move, not after the exchanges that follow', () => {
    expect(check(LEGAL, 'Nxe5 captures a pawn to attack the undefended black knight.').dropped).toHaveLength(1);
    expect(check(LEGAL, 'Nxe5 captures a pawn to attack the black knight.').dropped).toEqual([]);
    expect(check(LEGAL, 'Nxe5 is the best move here. It attacks the undefended bishop on h5.').dropped).toEqual([]);
  });
});

describe('what a real game showed', () => {
  const NXD5 = ctx('rnbq1rk1/pp1p1ppp/2p5/2bnP3/2B2B2/2NP4/PPP3PP/R2QK1NR w KQ - 1 8', 'c3d5', cp(63, 'c4d5 c6d5 d1f3 b8c6 g1e2 d7d6 e5d6 d5d4'), cp(-114, 'c6d5 d3d4 c5b4 c2c3 d5c4 c3b4 d7d6'), 'Mistake');
  it('only a piece can take', () => {
    expect(check(NXD5, 'Capturing the knight with the nose is a mistake.').dropped).toHaveLength(1);
    expect(check(NXD5, 'Capturing the knight with the other knight is a mistake.').dropped).toEqual([]);
    expect(check(NXD5, 'Capturing the knight with the knight is a mistake. Black recaptures with the c-pawn.').dropped).toEqual([]);
  });
  it('a move without an x takes nothing', () => {
    expect(check(NXD5, 'Nxd5 is a mistake. White responds by capturing the rook with Re8+.').dropped).toHaveLength(1);
    expect(check(NXD5, 'Nxd5 is a mistake. Black captures the knight with cxd5.').dropped).toEqual([]);
  });
  it('nobody pins a pawn of the same side', () => {
    const QH5 = ctx('r3k2r/ppp2ppp/3qb3/3nn3/8/2P5/PP1P1PPP/RNBQRBK1 w kq - 0 12', 'd1h5', cp(0, 'd2d4 e8c8'), cp(-600, 'e5d3 e1e6 d6e6'), 'Blunder');
    expect(check(QH5, 'Qh5 allows Black to play Nd3. This reply attacks the rook on e1 while pinning the f7 pawn to the king.').dropped).toHaveLength(1);
  });
  it('a sacrifice wins no material', () => {
    const RDG1 = ctx('r2qr1k1/pp1bppbp/2pp2p1/3P3n/4P1P1/2N2P2/PPPQN3/2KR3R w - - 0 17', 'd1g1', cp(239, 'h1h5 g6h5 e2g3 h5h4 g3f5 d7f5 e4f5 d8d7'), cp(103, 'h5f6 d5c6 b7c6 g4g5 f6h5 g1g4'), 'Mistake');
    expect(check(RDG1, 'Rdg1 is a mistake because it misses a chance to win material.').dropped).toHaveLength(1);
  });
});

describe('whose piece it is', () => {
  it('drops a sentence that gives a piece to the wrong side', () => {
    // The knight on f6 is Black's, the bishop on g2 White's
    expect(check(QD7, 'White cannot save the knight on f6.').dropped).toHaveLength(1);
    expect(check(QD7, 'White then recaptures using the knight on f6.').dropped).toHaveLength(1);
    expect(check(QD7, 'This forces Black to lose the bishop on g2.').dropped).toHaveLength(1);
  });

  it('keeps it when the piece belongs to that side', () => {
    expect(check(QD7, 'Black cannot save the knight on f6.').reasons).not.toContain('side');
    expect(check(QD7, 'White can protect the bishop on g2.').reasons).not.toContain('side');
  });
});

describe('rewritten reasons', () => {
  it.each([
    // Nf3 is also the reply to the best move, so it is no reason
    [A5, 'The move a5 is an inaccuracy because it lets White play Nf3.', "The move a5 is an inaccuracy. After a5, White's best reply is Nf3."],
    [RFF8, 'The move Rff8 is an inaccuracy because it allows White to play Ng5, making White clearly better.', "The move Rff8 is an inaccuracy. After Rff8, White's best reply is Ng5, making White clearly better."],
    [B6, 'The move b6 is a blunder because it allows White to play Ne4.', null],
    [NGE2, 'Nge2 is a good move. Black will likely respond with a6 to challenge the center.', 'Nge2 is a good move. Black will likely respond with a6.'],
    [NGE2, 'Nge2 is a good move. The reply a6 misses the chance to fight for the center.', null],
    [BG5, 'Bg5 is an inaccuracy. This exchange leads to an equal position.', 'Bg5 is an inaccuracy. This leads to an equal position.'],
    [GXH3, 'gxh3 is the best move. White is winning after this exchange.', 'gxh3 is the best move. White is winning after this.'],
    [BC6, 'Bc6 offers a trade. White is slightly better after this exchange.', null],
    // The exchange is the one on c6, although another move stands closer
    [BXC6, 'Bxc6 is a good move. The best move is actually Re1. The position stays equal after the exchange.', null],
    [GXH3, 'gxh3 is the best move. This move keeps White ahead in material.', 'gxh3 is the best move. This move puts White ahead in material.'],
    [CXD5, 'cxd5 is the best move. This move keeps White ahead in material.', null],
    [RF1, 'Rf1 is a blunder. The best move is b3, which wins a pawn.', 'Rf1 is a blunder. The best move is b3, which wins material.'],
  ])('%#', (c, text, expected) => expect(check(c, text).text).toBe(expected ?? text));
});

describe('attacks that the board does not show', () => {
  // 24. Rac1: 24... Ng4 attacks f2, and White's queen on e6 is not attacked
  const RAC1 = ctx('1k1r3r/pp4p1/3pQn2/7p/5q2/8/PP3PPP/R3R1K1 w - - 2 24', 'a1c1',
    cp(-700, 'e6e3 f4e3 e1e3 h8e8'), cp(-980, 'f6g4 g2g3 f4f2'), 'Mistake');
  // 9... Nxd5, with h6 as the better move
  const NXD5 = ctx('r1bqkb1r/ppp2ppp/5nn1/3P2N1/3P4/1B6/PP3PPP/RNBQK2R b KQkq - 0 9', 'f6d5',
    cp(-20, 'h7h6 g5f3 f6d5'), cp(90, 'd1f3 c8e6'), 'Inaccuracy');

  const H6 = ctx(NXD5.fen, 'h7h6', cp(-20, 'h7h6 g5f3 f6d5'), cp(-20, 'g5f3 f6d5'), 'Good');
  const THROWN = { ...H6, evalBefore: cp(50, 'f6d5 d1f3'), evalAfter: cp(900, 'd1f3 f6d5'), verdict: 'Blunder' };

  it.each([
    [RAC1, 'Rac1 is a mistake because it allows Black to play Ng4. This knight jump attacks both the f2 pawn and the queen.', false],
    [RAC1, 'Rac1 is a mistake because it allows Black to play Ng4. This knight jump attacks the f2 pawn.', true],
    [NXD5, "Nxd5 is an inaccuracy. The best move is h6, preparing to challenge White's queenside structure.", false],
    [NXD5, 'Nxd5 is an inaccuracy. The best move is h6, which creates pressure on the kingside.', true],
    [H6, 'h6 is a good move. It opens the long diagonal for the bishop, creating pressure on the queenside.', true],
    [H6, 'h6 is a good move. It misses the chance to attack the queenside.', true],
    [H6, 'h6 is a good move. It is slow and lets the opponent build an attack on the queenside.', true],
    [H6, 'h6 is a good move. It creates pressure on the queenside.', false],
    [THROWN, "h6 is a blunder that turns White's slight advantage into a winning one.", true],
    [RAC1, 'Rac1 is a mistake because of Ng4. It attacks the f2 pawn and the queen has to defend it.', true],
  ])('%#', (c, text, isTrue) => expect(check(c, text).dropped.length === 0).toBe(isTrue));
});
