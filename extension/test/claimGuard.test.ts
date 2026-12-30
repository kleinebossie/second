import { describe, expect, it } from 'vitest';
import { extractFacts } from '../../core/ts/src/facts';
import { type ClaimContext, createClaimGuard } from '../src/core/claimGuard';

const cp = (value: number, moves: string) => ({ fen: '', pvs: [{ score: { type: 'cp' as const, value }, moves: moves.split(' ') }] });
const mate = (value: number, moves: string) => ({ fen: '', pvs: [{ score: { type: 'mate' as const, value }, moves: moves.split(' ') }] });

// Morphy's Opera Game before 15... Nxd7, which allows 16. Qb8+ and mate.
const OPERA: ClaimContext = {
  fen: '4kb1r/p2B1ppp/4qn2/4p1B1/4P3/1Q6/PPP2PPP/2KR4 b k - 0 15',
  moveUci: 'f6d7',
  evalBefore: cp(500, 'e6d7 d1d7 f6d7'),
  evalAfter: mate(2, 'b3b8 d7b8 d1d8'),
  facts: ["After Nxd7, White's best reply is Qb8+.", 'White threatens checkmate with Qb8+.'],
  verdict: 'Mistake',
};
// 1. e4 e5 2. Nf3 Nc6: quiet, equal, no motif.
const QUIET: ClaimContext = {
  fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  moveUci: 'b8c6',
  evalBefore: cp(30, 'b8c6 f1b5 a7a6'),
  evalAfter: cp(30, 'f1b5 a7a6'),
  facts: ["After Nc6, White's best reply is Bb5.", 'Material: equal.'],
  verdict: 'Best',
};
// The same moves with longer engine lines, in which nobody wins anything
const QUIET_LONG: ClaimContext = {
  ...QUIET,
  evalBefore: cp(30, 'b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1'),
  evalAfter: cp(30, 'f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1'),
};
const drops = (ctx: ClaimContext, text: string) => createClaimGuard(ctx)!.check(text, true).dropped;

describe('claim guard', () => {
  it('knows whether a side wins a pawn, also in a trade that leaves it a pawn better', () => {
    expect(drops(QUIET_LONG, 'Nc6 develops the knight. After this, Black wins a pawn.')).toEqual(['After this, Black wins a pawn.']);
    // 11... gxh6 takes a knight, and White takes a bishop back after 13. fxe3
    const trade: ClaimContext = {
      fen: 'r1b2rk1/ppp2pp1/2np1q1N/2bB4/4PB2/8/PPP2PPP/R2QK2R b KQ - 0 11',
      moveUci: 'g8h7',
      evalBefore: cp(-626, 'g7h6 f4e3 c5e3 f2e3 f6h4 g2g3 h4h3 d5c6 b7c6'),
      evalAfter: cp(-124, 'h6f7 f8f7 d1h5 h7g8 h5f7 f6f7 d5f7 g8f7 a2a3'),
      facts: ["After Kh7, White's best reply is Nxf7.", 'Unlike Kh7, the best line with gxh6 wins a pawn.'],
      verdict: 'Blunder',
    };
    expect(drops(trade, 'The best move is gxh6. After taking the knight, Black wins a pawn.')).toEqual([]);
  });

  it('knows whether a move really forces the king to move', () => {
    const claim = 'This forces the white king to move.';
    expect(drops(QUIET_LONG, `Nc6 develops the knight. ${claim}`)).toEqual([claim]);
    const rook: ClaimContext = {
      fen: '4r3/8/p6B/6p1/2k3P1/P2p1P2/1P1K4/8 b - - 0 41',
      moveUci: 'e8e2',
      evalBefore: cp(-300, 'e8e2 d2d1 e2f2 h6g5 f2b2'),
      evalAfter: cp(-300, 'd2d1 e2f2 h6g5 f2b2'),
      facts: ["After Re2+, White's best reply is Kd1."],
      verdict: 'Best',
    };
    expect(drops(rook, `Re2+ is the best move. ${claim} The white king must move to d1.`)).toEqual([]);
  });

  it('accepts a real attack on a piece or the king', () => {
    expect(drops(OPERA, 'Qb8+ attacks the king on e8.')).toEqual([]);
    expect(drops(OPERA, "Black's queen is under attack.")).toEqual([]);
  });

  it.each([
    'Nc6 forks the queen and the rook.',
    'This creates a discovered attack on the queen.',
    'Black skewers the king.',
    'White is up a pawn.',
    'Black holds an extra knight.',
    'White now threatens checkmate.',
    'The white queen on h5 joins the attack.',
    'Black keeps a winning advantage.',
    'The move forces a queen trade.',
    "Black's knight on c6 is undefended.",
    "Black's queen is under attack.",
    'It attacks the white king.',
    'This move attacks the white king on e1.',
  ])('drops a claim that the board contradicts: %s', (claim) => {
    expect(drops(QUIET, `Nc6 develops the knight. ${claim}`)).toEqual([claim]);
  });

  it.each([
    'The position stays balanced with equal material.',
    'The knight on c6 defends the pawn on e5.',
    'This avoids losing a pawn and stops White from going up a piece.',
    'White will likely play Bb5.',
    'If Black tries to trade queens, White is happy.',
    'Black gets active pieces and good chances.',
  ])('keeps a claim that is true or that it cannot check: %s', (claim) => {
    expect(drops(QUIET, `Nc6 develops the knight. ${claim}`)).toEqual([]);
  });

  it.each([
    'Without a white queen on the board, the king is safe.',
    'There is no black knight left to defend.',
    'With no white bishop to attack it, the pawn is safe.',
    'The black queen is gone.',
    'There is no knight on c6 any more.',
    'White does not have a bishop on c4.',
    'The black knight has already been captured.',
  ])('keeps a sentence that says a piece is missing: %s', (claim) => {
    const pawns = { ...QUIET, fen: '4k3/pppp4/8/8/8/8/PPPP4/4K3 w - - 0 1', moveUci: 'd2d4', evalBefore: cp(0, 'd2d4 d7d5'), evalAfter: cp(0, 'd7d5') };
    expect(drops(pawns, `d4 takes space. ${claim}`)).toEqual([]);
  });

  it('still drops a piece that is not there when the sentence denies something else', () => {
    const claim = 'This does not stop the threat because the white queen controls the center.';
    const pawns = { ...QUIET, fen: '4k3/pppp4/8/8/8/8/PPPP4/4K3 w - - 0 1', moveUci: 'd2d4', evalBefore: cp(0, 'd2d4 d7d5'), evalAfter: cp(0, 'd7d5') };
    expect(drops(pawns, `d4 takes space. ${claim}`)).toEqual([claim]);
  });

  it('writes the check sign instead of the word plus', () => {
    const text = 'Nxd7 allows Qb8 plus. The knight plus the bishop cannot help.';
    expect(createClaimGuard(OPERA)!.check(text, true).text).toBe('Nxd7 allows Qb8+. The knight plus the bishop cannot help.');
  });

  it('keeps a mate claim that the engine confirms', () => {
    expect(drops(OPERA, 'Nxd7 allows Qb8+ and checkmate.')).toEqual([]);
  });

  it('replaces a false opening with engine facts and still names the best move', () => {
    const { text } = createClaimGuard(OPERA)!.check('Nxd7 forks two pieces. This wins the game.', true);
    expect(text).toBe("Nxd7 is a mistake. After Nxd7, White's best reply is Qb8+. The best move is Qxd7.");
  });

  it('keeps the refutation when only the remark about it is false', () => {
    // Caro-Kann smothered mate: 5... Ngf6 6. Nd6#
    const smothered: ClaimContext = {
      fen: 'r1bqkbnr/pp1npppp/2p5/8/3PN3/8/PPP1QPPP/R1B1KBNR b KQkq - 2 5',
      moveUci: 'g8f6',
      evalBefore: cp(30, 'd7f6 g1f3'),
      evalAfter: mate(1, 'e4d6'),
      facts: ["After Ngf6, White's best reply is Nd6#.", 'White threatens checkmate with Nd6#.'],
      verdict: 'Blunder',
    };
    const { text } = createClaimGuard(smothered)!.check(
      'Ngf6 is a blunder. White plays Nd6 to deliver mate in two moves. The best move is Ndf6.',
      true
    );
    expect(text).toBe(
      "Ngf6 is a blunder. After Ngf6, White's best reply is Nd6#, which is checkmate. The best move is Ndf6."
    );
  });

  it('checks what a move captures, who plays it, and what a pin holds', () => {
    // After 1. e4 d5: exd5 takes a pawn and Qxd5 takes it back
    const scandi: ClaimContext = {
      fen: 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      moveUci: 'e4d5',
      evalBefore: cp(60, 'e4d5 d8d5 b1c3'),
      evalAfter: cp(60, 'd8d5 b1c3'),
      facts: ["After exd5, Black's best reply is Qxd5.", 'Bb5 pins the knight on c6 to the king on e8.'],
      verdict: 'Best',
    };
    const good = 'White plays exd5 to capture a pawn.';
    for (const bad of [
      'After exd5 White takes the knight.',
      'White replies with Qxd5.',
      'Later the bishop pins the knight to the queen.',
    ]) {
      expect(drops(scandi, `${good} ${bad}`)).toEqual([bad]);
    }
    expect(drops(scandi, `${good} Black replies with Qxd5. The bishop pins the knight to the king.`)).toEqual([]);
  });

  it('tells a trade from a loss, and knows who owns a file', () => {
    // 1. e4 d5 2. exd5 Qxd5: an even trade of pawns
    const trade: ClaimContext = {
      fen: 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      moveUci: 'e4d5',
      evalBefore: cp(60, 'e4d5 d8d5 b1c3'),
      evalAfter: cp(60, 'd8d5 b1c3'),
      facts: ['exd5 is an even trade, because Black recaptures with Qxd5.'],
      verdict: 'Best',
    };
    expect(drops(trade, 'exd5 opens the center. It loses a pawn.')).toEqual(['It loses a pawn.']);
    expect(drops(trade, 'exd5 opens the center. The h-file helps White.')).toEqual([]);
    expect(drops(trade, 'exd5 opens the center. The c-file helps Black.')).toEqual(['The c-file helps Black.']);
    expect(drops(trade, 'exd5 opens the center. White is fine, but Black controls the d-file.')).toEqual([]);
    expect(drops(trade, 'exd5 opens the center. The game is drawn.')).toEqual([]);
    expect(drops({ ...trade, evalBefore: cp(900, 'e4d5'), evalAfter: cp(900, 'd8d5') }, 'exd5 opens. The game is drawn.')).toEqual([
      'The game is drawn.',
    ]);
  });

  it('reads "up a pawn" as a pawn, not as a point of material', () => {
    // White has a knight for two pawns
    const trade: ClaimContext = {
      fen: '4k3/pp3ppp/8/8/8/8/5PPP/4KN2 w - - 0 30',
      moveUci: 'f1e3',
      evalBefore: cp(200, 'f1e3 e8e7'),
      evalAfter: cp(200, 'e8e7'),
      facts: ['White is ahead in material.'],
      verdict: 'Best',
    };
    expect(drops(trade, 'Ne3 is good. White is up a pawn.')).toEqual(['White is up a pawn.']);
    expect(drops(trade, 'Ne3 is good. White has an extra knight. White is ahead in material.')).toEqual([]);
  });

  it('drops threats that nobody can play and pieces that a move does not develop', () => {
    expect(drops(QUIET, 'Nc6 is good. It keeps the threat of Qd4 alive.')).toEqual(['It keeps the threat of Qd4 alive.']);
    expect(drops(QUIET, 'Nc6, which develops the bishop, is good. White plays Bb5 next.')).toEqual([
      'Nc6, which develops the bishop, is good.',
    ]);
    expect(drops(QUIET, 'Nc6 is good. White plays Bb5, developing the bishop.')).toEqual([]);
  });

  it('does not call a piece free when the engine line takes back', () => {
    const trade: ClaimContext = {
      fen: '4k3/8/2p5/3n4/8/4N3/8/4K3 w - - 0 1',
      moveUci: 'e3d5',
      evalBefore: cp(-80, 'e3d5 c6d5'),
      evalAfter: cp(-80, 'c6d5'),
      facts: [],
      verdict: 'Best',
    };
    expect(drops(trade, 'White starts a trade. Nxd5 wins a knight for free.')).toEqual(['Nxd5 wins a knight for free.']);
    expect(drops({ ...trade, evalAfter: cp(300, 'e8d7') , evalBefore: cp(300, 'e3d5 e8d7') }, 'Good. Nxd5 wins a knight for free.')).toEqual([]);
  });

  it('does not call an even trade a won piece, but accepts a won exchange', () => {
    const line = (fen: string, move: string, reply: string): ClaimContext => ({
      fen, moveUci: move, evalBefore: cp(0, `${move} ${reply}`), evalAfter: cp(0, reply), facts: [], verdict: 'Best',
    });
    const even = line('4k3/8/2p5/3n4/8/4N3/8/4K3 w - - 0 1', 'e3d5', 'c6d5');
    expect(drops(even, 'White trades. Nxd5 wins a piece.')).toEqual(['Nxd5 wins a piece.']);
    const exchange = line('4k3/8/2p5/3r4/8/4N3/8/4K3 w - - 0 1', 'e3d5', 'c6d5');
    expect(drops(exchange, 'White attacks. Nxd5 wins a rook.')).toEqual([]);
  });

  it('knows which side O-O castles to', () => {
    expect(drops(QUIET, 'Nc6 is good. O-O brings the king to the queenside.')).toEqual(['O-O brings the king to the queenside.']);
    expect(drops(QUIET, 'Nc6 is good. O-O-O castles queenside.')).toEqual([]);
  });

  it('does not call an equal game a win', () => {
    expect(drops(QUIET, 'Nc6 develops the knight. It secures the win.')).toEqual(['It secures the win.']);
    expect(drops(QUIET, 'Nc6 is good. The game has good chances for both sides.')).toEqual([]);
  });

  it('reads a denied motif and "gives up" as what they say', () => {
    expect(drops(QUIET, 'Nc6 is good. There is no fork here. White has no forced mate.')).toEqual([]);
    expect(drops(QUIET, 'Nc6 is good. White gives up a pawn in some lines.')).toEqual([]);
  });

  it('keeps true sentences about avoided motifs, plans and castling', () => {
    const start: ClaimContext = {
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      moveUci: 'e2e4',
      evalBefore: cp(30, 'e2e4 e7e5'),
      evalAfter: cp(30, 'e7e5 g1f3 b8c6'),
      facts: [],
      verdict: 'Best',
    };
    for (const text of [
      'White avoids a fork on c7.',
      'This stops Black from forking the king and rook.',
      'White prevents any mating attack.',
      'It is played to avoid the pin on the knight.',
      'White hopes to place a knight on d5.',
      'White wants a strong knight on f5 later.',
      'This move prepares O-O and keeps the queenside flexible.',
      'After O-O the king is safe and the queenside pawns can advance.',
      'Black cannot win a piece here.',
    ]) {
      expect(drops(start, `e4 is good. ${text}`)).toEqual([]);
    }
    for (const text of [
      'Black cannot stop the fork on c7.',
      'White forks the king and rook.',
      'White has a knight on d5.',
      'White is completely winning.',
    ]) {
      expect(drops(start, `e4 is good. ${text}`)).toEqual([text]);
    }
  });

  it('checks material after the move that the sentence names', () => {
    // Petrov: 4... Nf6 loses the queen, and 4... Qe7 costs a pawn
    const petrov: ClaimContext = {
      fen: 'rnbqkb1r/pppp1ppp/8/4N3/4n3/8/PPPPQPPP/RNB1KB1R b KQkq - 1 4',
      moveUci: 'e4f6',
      evalBefore: cp(110, 'd8e7 e2e4 d7d6 d2d4 d6e5 d4e5 b8c6'),
      evalAfter: cp(810, 'e5c6 f8e7 c6d8 e8d8 d2d4 h8e8'),
      facts: [],
      verdict: 'Blunder',
    };
    const text = 'Nf6 is a blunder because of Nc6+. Qe7 keeps material equal. Black has equal material after losing the queen.';
    expect(drops(petrov, text)).toEqual(['Qe7 keeps material equal.', 'Black has equal material after losing the queen.']);
    // 5. Nc6+ uncovers the check of the queen
    expect(drops(petrov, 'Nf6 is a blunder. Nc6+ is a discovered check that wins the queen.')).toEqual([]);
    for (const claim of [
      'Black is winning.',
      'White is a piece down.',
      'Nf6 is a good move.',
      'Black is better in this position.',
    ]) {
      expect(drops(petrov, `Nf6 allows Nc6+. ${claim}`)).toEqual([claim]);
    }
    for (const claim of ['White is winning.', 'White is a queen up.', 'Black is worse now.', 'Black is losing.']) {
      expect(drops(petrov, `Nf6 allows Nc6+. ${claim}`)).toEqual([]);
    }
  });

  it('does not say that a move develops a piece that is already out', () => {
    const caro: ClaimContext = {
      fen: 'r1bqkbnr/pp1npppp/2p5/8/3PN3/8/PPP1QPPP/R1B1KBNR b KQkq - 3 5',
      moveUci: 'g8f6',
      evalBefore: cp(40, 'd7f6 e4f6'),
      evalAfter: { fen: '', pvs: [{ moves: ['e4d6'], score: { type: 'mate', value: 1 } }] },
      facts: [],
      verdict: 'Blunder',
    };
    expect(drops(caro, 'Ngf6 allows Nd6#. Ndf6, which develops the knight, is best.')).toEqual([
      'Ndf6, which develops the knight, is best.',
    ]);
  });

  it('drops a sentence that leans on a dropped one', () => {
    const { text } = createClaimGuard(QUIET)!.check(
      'Nc6 develops the knight. It forks the queen and rook. This wins material. White plays Bb5 next.',
      true
    );
    expect(text).toBe('Nc6 develops the knight. White plays Bb5 next.');
  });

  it('never shows a sentence during a stream that the final text does not have', () => {
    const full = 'Playing 2... Nc6 develops. White is up a queen. That decides the game. The position is balanced.';
    const guard = createClaimGuard(QUIET)!;
    const final = guard.check(full, true).text;
    for (let n = 1; n <= full.length; n++) {
      expect(final.startsWith(guard.check(full.slice(0, n), false).text)).toBe(true);
    }
    expect(final).toBe('Playing 2... Nc6 develops. The position is balanced.');
  });

  it('works for a position without a move and gives up on bad input', () => {
    const position = { ...QUIET, moveUci: undefined, evalAfter: null, verdict: null };
    expect(drops(position, 'Black can develop. Black is up a rook.')).toEqual(['Black is up a rook.']);
    expect(createClaimGuard({ ...QUIET, fen: 'nonsense' })).toBeNull();
    expect(createClaimGuard({ ...QUIET, moveUci: 'a1a8' })).toBeNull();
  });

  // 1. e4 e5 2. Nf3 Qg5 3. Nxg5: White wins the queen for nothing.
  const QUEEN_WON: ClaimContext = {
    fen: 'rnb1kbnr/pppp1ppp/8/4p1q1/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
    moveUci: 'f3g5',
    evalBefore: cp(900, 'f3g5 b8c6 d2d3'),
    evalAfter: cp(900, 'b8c6 d2d3'),
    facts: ["After Nxg5, Black's best reply is Nc6."],
    verdict: 'Best',
  };

  it('reads which side loses material', () => {
    for (const text of ['Black loses a queen.', 'This means Black loses material.', 'Nxg5 is the best choice because Black loses a full queen.']) {
      expect(drops(QUEEN_WON, text)).toEqual([]);
    }
    for (const text of ['White loses a queen.', 'Nxg5 loses a piece.']) expect(drops(QUEEN_WON, text)).toEqual([text]);
    expect(drops(QUIET, 'White then loses a pawn.')).toEqual(['White then loses a pawn.']);
  });

  it('counts the last capture of a line when nobody can take back', () => {
    const line = { ...QUEEN_WON, evalBefore: cp(900, 'f3g5'), evalAfter: null };
    expect(drops(line, 'White is up a queen.')).toEqual([]);
    expect(drops(line, 'Black is up a queen.')).toEqual(['Black is up a queen.']);
  });

  it.each(['White checkmates next move.', 'This leads to mate.', 'Black threatens mate on f7.'])('drops a mate that is not there: %s', (claim) => {
    expect(drops(QUIET, claim)).toEqual([claim]);
  });

  it('keeps a threat of mate that the engine line avoids', () => {
    // 1. e4 e5 2. Bc4 Nc6 3. Qh5: Qxf7# is a threat, and Black stops it.
    const scholar: ClaimContext = {
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3',
      moveUci: 'd1h5',
      evalBefore: cp(20, 'g1f3 g8f6'),
      evalAfter: cp(-10, 'g7g6 h5f3'),
      facts: [],
      verdict: 'Good',
    };
    expect(drops(scholar, 'Qh5 threatens mate on f7.')).toEqual([]);
    expect(drops(scholar, 'White checkmates next move.')).toEqual(['White checkmates next move.']);
  });

  it('keeps advice against a queen trade', () => {
    for (const text of ['Black should avoid a queen trade.', 'Black should not trade queens.']) expect(drops(QUIET, text)).toEqual([]);
  });

  it('drops praise that contradicts the badge', () => {
    const bad: ClaimContext = { ...QUIET, evalBefore: cp(30, 'g8f6 f3e5'), verdict: 'Blunder' };
    for (const text of ['Nc6 is actually a good move.', 'Nc6 was a great move.', 'This is the best move for Black.']) {
      expect(drops(bad, text)).toEqual([text]);
      expect(drops(QUIET, text)).toEqual([]);
    }
    expect(drops(bad, 'Black should play Nf6. This is the best move for Black.')).toEqual([]);
    expect(drops(bad, 'Nc6 is not a good move.')).toEqual([]);
    expect(drops({ ...bad, verdict: 'Inaccuracy' }, 'Nc6 is a good move. Nc6 is the best move.')).toEqual(['Nc6 is the best move.']);
  });

  it.each([
    'White controls the e-file with a pawn.',
    'Castling helps White prepare to open the f-file.',
    'The bishop can pin the knight on c6.',
    'Neither side has a decisive advantage.',
    'O-O keeps the king away from attacks on the queenside.',
    'The knight on f3 attacks the pawn.',
  ])('keeps a true or careful sentence: %s', (claim) => {
    expect(drops(QUIET, claim)).toEqual([]);
  });

  it.each([
    'The black king is in check.',
    'The knight on c6 attacks the queen.',
    'White is losing the game.',
    'O-O brings the king to the queenside.',
  ])('drops a simple false claim: %s', (claim) => {
    expect(drops(QUIET, claim)).toEqual([claim]);
  });

  it('knows that stalemate is a draw', () => {
    const stalemate: ClaimContext = {
      fen: '7k/8/8/5K2/8/8/8/6Q1 w - - 0 1',
      moveUci: 'g1g6',
      evalBefore: mate(3, 'f5f6 h8h7 g1g7'),
      evalAfter: cp(0, ''),
      facts: ['Qg6 is stalemate. Black has no legal move and the game is a draw.'],
      verdict: 'Blunder',
    };
    const { text, dropped } = createClaimGuard(stalemate)!.check('White is winning. The game is a draw. Kf6 keeps a winning advantage.', true);
    expect(dropped).toEqual(['White is winning.']);
    expect(text).toBe('Qg6 is stalemate, so the game is a draw. The game is a draw. Kf6 keeps a winning advantage.');
  });

  it('reads who wins from the line that the sentence names', () => {
    const thrown: ClaimContext = { ...QUIET, evalBefore: cp(-560, 'g8f6 f3e5'), evalAfter: cp(980, 'f1b5 a7a6'), verdict: 'Blunder' };
    expect(drops(thrown, 'After Nc6, Black is winning.')).toEqual(['After Nc6, Black is winning.']);
    for (const text of ['After Nc6, White is winning.', 'After Nf6, Black is winning.', 'Nc6 throws away a winning advantage for Black.']) {
      expect(drops(thrown, text)).toEqual([]);
    }
  });

  it('keeps a fork that a named move really makes', () => {
    const fork: ClaimContext = {
      fen: 'r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1',
      moveUci: 'e1e2',
      evalBefore: cp(600, 'd5c7 e8d7 c7a8'),
      evalAfter: cp(0, 'e8d7'),
      facts: [],
      verdict: 'Mistake',
    };
    expect(drops(fork, 'The best move is Nc7+, which forks the king and the rook.')).toEqual([]);
    expect(drops(fork, 'The best move is Nc7+, which forks the king and the queen.')).toHaveLength(1);
    expect(drops(fork, 'Ke2 forks the king and the rook.')).toHaveLength(1);
  });

  it('checks which side is said to win or mate', () => {
    const bad: ClaimContext = { ...QUIET, evalBefore: cp(30, 'g8f6 f3e5'), evalAfter: cp(440, 'f1b5 a7a6'), verdict: 'Blunder' };
    for (const text of ['Black wins the game.', 'Black wins easily.', 'This gives Black a forced win.', 'Nc6 is a sound developing move.', 'This is a solid developing move.']) {
      expect(drops(bad, text)).toEqual([text]);
    }
    expect(drops(bad, 'White wins easily.')).toEqual([]);
    expect(drops(bad, 'The black king is drawn into the open.')).toEqual([]);
    expect(drops(OPERA, 'Nxd7 is a mistake. White has a forced mate. Black checkmates White.')).toEqual(['Black checkmates White.']);
  });

  // Positions and sentences below come from the odd half of eval/testset-1.1, except where noted
  const QUEEN_OUT: ClaimContext = {
    fen: 'rnbqkbnr/ppppp1pp/5p2/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2',
    moveUci: 'g7g5',
    evalBefore: cp(155, 'e7e6 g1f3 d7d5 f1d3 d5e4 d3e4'),
    evalAfter: mate(1, 'd1h5'),
    facts: ["After g5, White's best reply is Qh5#.", 'White threatens checkmate with Qh5#.'],
    verdict: 'Blunder',
  };
  const PINNED_KNIGHT: ClaimContext = {
    fen: 'rn5r/1ppbkppp/p2p1n1q/3Pp3/4P3/2N2N1P/PPP1QPP1/1K1R1B1R w - - 1 15',
    moveUci: 'g2g4',
    evalBefore: cp(156, 'h1g1 g7g6 g2g4 h6f4 d1d3 a6a5'),
    evalAfter: cp(-77, 'd7g4 h3g4 h6h1'),
    facts: ["After g4, Black's best reply is Bxg4.", 'Material: equal.'],
    verdict: 'Blunder',
  };

  it('keeps a real pin that does not hold a piece to the king', () => {
    expect(drops(PINNED_KNIGHT, 'g4 is a blunder. This capture pins the white knight on f3 against the queen on e2.')).toEqual([]);
    expect(drops(PINNED_KNIGHT, 'g4 is a blunder. Bxg4 pins the knight on f3. This pin is dangerous.')).toEqual([]);
    expect(drops(QUEEN_OUT, 'g5 is a blunder. White responds with Qh5, pinning the h7 pawn to the rook.')).toEqual([]);
    for (const bad of ['Bxg4 pins the rook on h1.', 'Bxg4 pins the knight to the rook.', 'Bxg4 pins the knight on c3.']) {
      expect(drops(PINNED_KNIGHT, `g4 is a blunder. ${bad}`)).toEqual([bad]);
    }
  });

  it('does not read "behind the pawns" or "moves the knight up" as a material count', () => {
    expect(drops(QUIET, 'Nc6 is good. The king remains safe behind the pawns.')).toEqual([]);
    expect(drops(QUIET, 'Nc6 is good. White brings the bishop up next.')).toEqual([]);
    expect(drops(QUIET, 'Nc6 is good. White is up the exchange.')).toEqual(['White is up the exchange.']);
  });

  it('does not read a better chance to win the game as a won game', () => {
    expect(drops(QUIET, 'Nc6 is good. Playing Nc6 gives Black a better chance to win the game.')).toEqual([]);
    expect(drops(QUIET, 'Nc6 is good. Black wins the game.')).toEqual(['Black wins the game.']);
  });

  it('knows a fork of the king and a pawn, and names only the forked pieces', () => {
    const fork: ClaimContext = {
      fen: '1r5k/1p4pp/3Q1b1q/p1p5/2Pp4/P2P1R2/1P4PP/4R1K1 b - - 0 28',
      moveUci: 'b8d8',
      evalBefore: cp(600, 'b8a8 e1d1 a5a4 d6c5'),
      evalAfter: mate(2, 'd6d8 f6d8 e1e8'),
      facts: ["After Rd8, White's best reply is Qxd8+."],
      verdict: 'Blunder',
    };
    const attack = 'White replies with Qxd8+ to attack the king and the a5 pawn at once.';
    expect(drops(fork, `Rd8 is a blunder. ${attack} This fork wins material for White.`)).toEqual([]);
    expect(drops(fork, 'Rd8 is a blunder. Qxd8+ forks the king and the rook.')).toEqual(['Qxd8+ forks the king and the rook.']);
  });

  it('accepts a promotion as a threat', () => {
    const promotion: ClaimContext = {
      fen: 'rn2kbnr/pbPq3p/1p2pp2/8/3P1p1N/2P5/PP3PPP/RN1QKB1R b KQkq - 2 9',
      moveUci: 'b7d5',
      evalBefore: cp(-280, 'b8a6 d1h5 e8e7'),
      evalAfter: cp(330, 'c7b8n'),
      facts: ["After Bd5, White's best reply is cxb8=N."],
      verdict: 'Blunder',
    };
    expect(drops(promotion, 'Bd5 is a blunder. It ignores the threat of cxb8=Q.')).toEqual([]);
  });

  it('keeps "and win a pawn" when the capture wins a pawn in the end', () => {
    const net: ClaimContext = {
      fen: 'r2qkbnr/pp3ppp/2n1p3/1B1pPb2/3N4/8/PPP2PPP/RNBQ1RK1 b kq - 0 7',
      moveUci: 'd8c7',
      evalBefore: cp(45, 'g8e7 c1g5'),
      evalAfter: cp(250, 'd4f5 e6f5 d1d5'),
      facts: ['Unlike Qc7, the best line with Ne7 avoids losing a pawn.'],
      verdict: 'Mistake',
    };
    expect(drops(net, 'Qc7 is a mistake. White can play Nxf5 and win a pawn.')).toEqual([]);
    expect(drops(net, 'Qc7 is a mistake. White can play Nxf5 to capture the pawn.')).toEqual(['White can play Nxf5 to capture the pawn.']);
  });

  it('drops a threat that the named move does not make', () => {
    // Qe5+ follows the played Qf6, but not the best move Ne7
    const threat: ClaimContext = {
      fen: 'rn1qk1nr/p1pp1pbp/1p2p1p1/8/2PP4/P1N2P1P/1P3PP1/R1BQKB1R b KQkq - 0 7',
      moveUci: 'd8f6',
      evalBefore: cp(10, 'g8e7 d4d5 c7c6'),
      evalAfter: cp(110, 'c3b5'),
      facts: ["After Qf6, White's best reply is Nb5.", 'Black threatens Qe5+.'],
      verdict: 'Inaccuracy',
    };
    const best = 'The best move is Ne7. This develops the knight.';
    expect(drops(threat, `${best} It also creates a threat of Qe5+.`)).toEqual(['It also creates a threat of Qe5+.']);
    expect(drops(threat, 'Qf6 is an inaccuracy. It creates a threat of Qe5+.')).toEqual([]);
    expect(drops(threat, `${best} White can answer with Nb5. It also creates a threat of Qe5+.`)).toEqual([]);
  });

  it('drops castling plans of a side that has lost its castling rights', () => {
    const walked: ClaimContext = {
      fen: 'r1bk1bnr/p3pp2/2p4p/6p1/2p1P3/2N3B1/PP3PPP/R3KB1R b KQ - 1 11',
      moveUci: 'f7f6',
      evalBefore: cp(100, 'g8f6 e1c1 d8e8'),
      evalAfter: cp(260, 'f1c4'),
      facts: ["After f6, White's best reply is Bxc4."],
      verdict: 'Mistake',
    };
    const best = 'The best move is Nf6.';
    expect(drops(walked, `${best} It also helps Black castle safely.`)).toEqual(['It also helps Black castle safely.']);
    expect(drops(walked, `${best} This move prepares for castling.`)).toEqual(['This move prepares for castling.']);
    expect(drops(walked, `${best} White prepares to castle.`)).toEqual([]);
    for (const claim of ['Black can castle kingside.', 'Black will castle next.', 'White waits, and this move helps Black castle.']) {
      expect(drops(walked, `${best} ${claim}`)).toEqual([claim]);
    }
    for (const claim of ['Black can no longer castle, and this move helps White castle safely.', 'White can still castle.', 'Black cannot castle.']) {
      expect(drops(walked, `${best} ${claim}`)).toEqual([]);
    }
  });

  it('keeps true sentences about a file that opens and material that is up for one move', () => {
    const scandi: ClaimContext = {
      fen: 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      moveUci: 'e4d5',
      evalBefore: cp(60, 'e4d5 d8d5 b1c3'),
      evalAfter: cp(60, 'd8d5 b1c3 d5a5'),
      facts: ["After exd5, Black's best reply is Qxd5.", 'Material: equal.'],
      verdict: 'Best',
    };
    for (const claim of ['The capture opens the e-file for the white rook.', 'White is up a pawn until Black recaptures.']) {
      expect(drops(scandi, `exd5 takes a pawn. ${claim}`)).toEqual([]);
    }
    for (const claim of [
      'White has an extra pawn for now.',
      'White is up a pawn until it is recaptured.',
      'White is up a pawn until the pawn is regained.',
      'White is up a pawn until Black plays Qxd5.',
    ]) {
      expect(drops(scandi, `exd5 takes a pawn. ${claim}`)).toEqual([]);
    }
    const bishopLeaves: ClaimContext = {
      fen: '4k3/pppp1ppp/8/8/8/8/PPPPBPPP/4R1K1 w - - 0 1',
      moveUci: 'e2d3',
      evalBefore: cp(500, 'e2d3 e8f8'),
      evalAfter: cp(500, 'e8f8 d3h7'),
      facts: ['White is up a rook and a bishop.'],
      verdict: 'Best',
    };
    for (const claim of ['It opens the e-file for the white rook.', 'It opens the e-file.']) {
      expect(drops(bishopLeaves, `Bd3 attacks h7. ${claim}`)).toEqual([]);
    }
    for (const claim of ['It opens the e-file for the black rook.', 'It opens the d-file for the white rook.']) {
      expect(drops(bishopLeaves, `Bd3 attacks h7. ${claim}`)).toEqual([claim]);
    }
    for (const claim of [
      'The white rook controls the e-file.',
      'White is up a piece.',
      'White is temporarily up a rook.',
      'White is up a pawn until the endgame.',
      'The capture opens the c-file for the white rook.',
    ]) {
      expect(drops(scandi, `exd5 takes a pawn. ${claim}`)).toEqual([claim]);
    }
    const quiet: ClaimContext = {
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      moveUci: 'g1f3',
      evalBefore: cp(30, 'g1f3 g8f6 d2d4'),
      evalAfter: cp(30, 'g8f6 d2d4 d7d5'),
      facts: ['Material: equal.'],
      verdict: 'Best',
    };
    for (const claim of [
      'White is up a queen until the endgame.',
      'White is temporarily up a rook.',
      'White has an extra rook for now.',
      'It opens the e-file for the white rook.',
      'It opens the e-file.',
    ]) {
      expect(drops(quiet, `Nf3 develops the knight. ${claim}`)).toEqual([claim]);
    }
  });

  it('drops claims about pieces that are not there', () => {
    const rooks: ClaimContext = {
      fen: '8/5ppk/3p2p1/3r2P1/1p2RPK1/6P1/P7/8 b - - 1 42',
      evalBefore: cp(0, 'f7f5 g5f6 g7f6 e4b4 h7h6 b4b8'),
      facts: ['Black is up a pawn.'],
    };
    for (const bad of ['Black wins the white bishop.', 'White takes the h8 pawn.', 'Black captures the b4 pawn.']) {
      expect(drops(rooks, `Black should play f5+. ${bad}`)).toEqual([bad]);
    }
    expect(drops(rooks, 'Black should play f5+. The white rook attacks the b4 pawn. White captures the b4 pawn.')).toEqual([]);
  });

  it('knows what "this move" captures', () => {
    const trade: ClaimContext = {
      fen: '3r4/p1p1k1p1/7p/2N1p3/4n3/2P2P2/P4PKP/5R2 w - - 0 24',
      moveUci: 'c5e4',
      evalBefore: cp(600, 'c5e4 e7f7 h2h4 d8d5'),
      evalAfter: cp(600, 'e7f7 h2h4 d8d5'),
      facts: ['Nxe4 captures the knight on e4.', 'White is up a knight.'],
      verdict: 'Best',
    };
    expect(drops(trade, 'White plays Nxe4. This move captures a strong pawn.')).toEqual(['This move captures a strong pawn.']);
    expect(drops(trade, 'White plays Nxe4. This move captures the knight. Taking the knight is the best choice.')).toEqual([]);
    expect(drops(trade, 'White plays Nxe4. Taking the pawn is the best choice.')).toEqual(['Taking the pawn is the best choice.']);
  });

  it('gives a win, a lead or extra material to the side that the sentence means', () => {
    // White is lost: Bb4 is only the longest defense
    const lost: ClaimContext = {
      fen: '1r6/2p2p2/p1k5/8/P1KPq3/B1P5/2n1p3/8 w - - 0 37',
      evalBefore: mate(-3, 'a3b4 c2b4 c4b3 e4c2 b3c4 c2a2'),
      facts: ['Black is far ahead in material.'],
    };
    const best = 'The best move is Bb4.';
    for (const bad of [
      'This move forces a quick win.',
      'This move secures a win for White.',
      'This move keeps the extra pawn.',
      'This move keeps White ahead.',
      'White keeps a strong advantage.',
      'White holds a material advantage.',
    ]) {
      expect(drops(lost, `${best} ${bad}`)).toEqual([bad]);
    }
    expect(drops(lost, `${best} Black secures a win. Black holds a material advantage. Black keeps a strong advantage.`)).toEqual([]);
    expect(drops(QUIET, 'Nc6 is good. Black gets more space, which is a strong advantage.')).toEqual([]);
  });

  it('ends a denial at the next verb', () => {
    expect(drops(QUIET, 'Nc6 is good. This avoids losing the knight and keeps White up a pawn.')).toHaveLength(1);
    expect(drops(QUIET, 'Nc6 is good. This avoids losing the knight or going down a pawn.')).toEqual([]);
  });

  it('knows on which wing the king is', () => {
    const castled: ClaimContext = {
      fen: 'rnbq1rk1/ppp1ppbp/3p1np1/8/3PP3/2N2N2/PPP1BPPP/R1BQK2R w KQ - 4 6',
      moveUci: 'e1h1',
      evalBefore: cp(50, 'e1h1 c8g4'),
      evalAfter: cp(50, 'b8c6'),
      facts: ['O-O castles to safeguard the king.'],
      verdict: 'Best',
    };
    const bad = 'The king is now safe behind the pawns on the queenside.';
    expect(drops(castled, `White plays O-O. ${bad}`)).toEqual([bad]);
    expect(drops(castled, 'White plays O-O. The king is now safe behind the pawns on the kingside.')).toEqual([]);
  });

  it('checks who owns, defends and wins what', () => {
    // The sentences below come from the even half of eval/testset-1.1
    const trade: ClaimContext = {
      fen: 'r2qkbnr/pp2pppp/2n5/3p1b2/3P4/2PB1N2/PP3PPP/RNBQK2R b KQkq - 2 6',
      evalBefore: cp(5, 'f5d3 d1d3 g8f6 c1g5 e7e6 e1g1'),
      facts: ['Black can capture the bishop on d3 with Bxd3.', 'Material: equal.'],
    };
    const take = 'Black should play Bxd3 to take the bishop.';
    expect(drops(trade, `${take} This move wins a full piece.`)).toEqual(['This move wins a full piece.']);
    expect(drops(trade, 'Black is fine. Bxd3 captures the undefended bishop on d3.')).toEqual(['Bxd3 captures the undefended bishop on d3.']);
    expect(drops(trade, 'Black is fine. Taking the knight now secures the win.')).toEqual(['Taking the knight now secures the win.']);
    expect(drops(trade, `${take} White has an advantage in material.`)).toEqual(['White has an advantage in material.']);
    expect(drops(trade, `${take} The undefended bishop on f5 leaves the board.`)).toEqual([]);

    const center: ClaimContext = {
      fen: 'rnbq1rk1/pp2ppbp/3p1np1/2pP4/4P3/2PB1N2/PP3PPP/RNBQ1RK1 b - - 0 7',
      evalBefore: cp(30, 'e7e6 c3c4 e6d5 e4d5 c8g4 b1c3'),
      facts: ['Material: equal.'],
    };
    const push = 'The best move is e6.';
    expect(drops(center, `${push} This move supports the d5 pawn.`)).toEqual(['This move supports the d5 pawn.']);
    expect(drops(center, `${push} This move supports the d6 pawn.`)).toEqual([]);

    const noQueen: ClaimContext = {
      fen: '8/p4pkp/1p2p1p1/1Pbr4/P2r2PP/8/5P2/2Q2RK1 b - - 6 30',
      moveUci: 'd4g4',
      evalBefore: cp(-800, 'd4g4 g1h2 d5h5 c1c3'),
      evalAfter: cp(-800, 'g1h2 d5h5 c1c3'),
      facts: ['Black is ahead in material.'],
      verdict: 'Best',
    };
    expect(drops(noQueen, 'Rxg4+ is best. The black rook and queen work together well.')).toEqual(['The black rook and queen work together well.']);
    expect(drops(noQueen, 'Rxg4+ is best. The black rook and bishop work together well.')).toEqual([]);
    expect(drops(noQueen, 'Rxg4+ is best. Black has the option to trade by playing Kh2.')).toHaveLength(1);
  });

  it('counts a knight for two pawns as the won pawn that the facts name', () => {
    const net: ClaimContext = {
      fen: 'r1b1k2r/5p2/2p2n1p/3pq1p1/6n1/PRN1P1P1/3QBP1P/4NRK1 w kq - 0 21',
      moveUci: 'b3b6',
      evalBefore: cp(200, 'h2h3 g4f2 f1f2 e5g3 e1g2 g3e5'),
      evalAfter: cp(100, 'a8a3'),
      facts: ['Unlike Rb6, the best line with h3 wins a pawn.'],
      verdict: 'Inaccuracy',
    };
    expect(drops(net, 'Rb6 is an inaccuracy. After h3, White keeps the extra pawn.')).toEqual([]);
    expect(drops(net, 'Rb6 is an inaccuracy. Black keeps the extra pawn.')).toEqual([]);
    expect(drops({ ...net, facts: [] }, 'Rb6 is an inaccuracy. After h3, White keeps the extra pawn.')).toHaveLength(1);
  });

  it('knows that "this pin" goes on about the pin before it', () => {
    const pawn: ClaimContext = {
      fen: '8/5pk1/6b1/8/Q7/1pq2P2/6P1/6K1 w - - 0 44',
      moveUci: 'a4a3',
      evalBefore: cp(-800, 'a4a3 c3e1 g1h2'),
      evalAfter: cp(-800, 'c3e1 g1h2'),
      facts: ["After Qa3, Black's best reply is Qe1+."],
      verdict: 'Best',
    };
    expect(drops(pawn, 'White plays Qa3 to pin the black pawn on b3. Even so, this pin is not enough.')).toEqual([]);
    expect(drops(pawn, 'White plays Qa3. This pin traps the b3 pawn against the queen.')).toEqual([]);
    expect(drops(pawn, 'White plays Qa3. This pin traps the b3 pawn against the king.')).toHaveLength(1);
  });

  it('reads "this capture" and "this pawn push" as the move named just before', () => {
    // The sentences below come from eval/devset-1.1
    const rook: ClaimContext = {
      fen: '2r1k2r/1b1nbppp/p2p4/3P4/4QB2/Pqp2N1P/1P2BPP1/2KRR3 w k - 0 20',
      moveUci: 'd1d2',
      evalBefore: cp(560, 'e4e7 e8e7 e2c4'),
      evalAfter: cp(-900, 'c3d2 f4d2'),
      facts: [],
      verdict: 'Blunder',
    };
    const allows = 'The move Rd2 is a blunder because it allows Black to play cxd2+.';
    expect(drops(rook, `${allows} This capture forks the white king and rook.`)).toEqual([]);
    expect(drops(rook, `${allows} This capture forks the white king and queen.`)).toEqual(['This capture forks the white king and queen.']);

    const bishop: ClaimContext = {
      fen: 'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
      moveUci: 'b5a4',
      evalBefore: cp(40, 'b5a4 g8f6 e1g1'),
      evalAfter: cp(35, 'g8f6 e1g1'),
      facts: [],
      verdict: 'Best',
    };
    const push = 'This aggressive pawn push forces Black to react.';
    expect(drops(bishop, `The move Ba4 is the best choice because it challenges the knight on c6. ${push}`)).toEqual([push]);
  });

  it('knows who has lost, and which side a pinned piece belongs to', () => {
    const mated: ClaimContext = {
      fen: 'rnbk1b1r/pppp1Bpp/8/8/4n3/5N2/PPPP1PqP/RNBQK1R1 b Q - 1 7',
      moveUci: 'g2f2',
      evalBefore: mate(-1, 'g2f2'),
      evalAfter: { fen: '', pvs: [] },
      facts: ['Qxf2# captures the pawn on f2.'],
      verdict: 'Only move',
    };
    expect(drops(mated, 'Qxf2 is checkmate. The position is completely lost for White.')).toEqual([]);
    expect(drops(mated, 'Qxf2 is checkmate. The position is completely lost for Black.')).toEqual(['The position is completely lost for Black.']);

    const queen: ClaimContext = {
      fen: 'r1b2rk1/2p2ppp/1p1p1n2/p2PqN2/P1P3Q1/2PB4/6PP/2R2RK1 w - - 0 20',
      moveUci: 'g4g7',
      evalBefore: mate(1, 'g4g7'),
      evalAfter: { fen: '', pvs: [] },
      facts: ['Qxg7# captures the pawn on g7.'],
      verdict: 'Only move',
    };
    expect(drops(queen, 'Qxg7 is checkmate. It pins the f6 knight to the black queen.')).toEqual([]);
    expect(drops(queen, 'Qxg7 is checkmate. It pins the f6 knight to the white queen.')).toEqual(['It pins the f6 knight to the white queen.']);
  });

  it('counts a mating move as won, although the engine gives mate 0 no side', () => {
    const mated: ClaimContext = {
      fen: 'rnbk1b1r/pppp1Bpp/8/8/4n3/5N2/PPPP1PqP/RNBQK1R1 b Q - 1 7',
      moveUci: 'g2f2',
      evalBefore: mate(-1, 'g2f2'),
      evalAfter: { fen: '', pvs: [{ score: { type: 'mate', value: 0 }, moves: [] }] },
      facts: ['Qxf2# captures the pawn on f2.'],
      verdict: 'Checkmate',
    };
    expect(drops(mated, 'Qxf2 is checkmate. The position stays balanced.')).toEqual(['The position stays balanced.']);
    expect(drops(mated, 'Qxf2 is checkmate. Black wins the game.')).toEqual([]);
  });

  it.each([
    'This keeps the advantage.',
    'Black turns a winning position into a lost one.',
    'This drops the winning chances sharply.',
    'White is better.',
  ])('compares the text with the win chances: %s', (claim) => {
    expect(drops(QUIET, `Nc6 develops the knight. ${claim}`)).toEqual([claim]);
  });

  it('keeps the same claims when the win chances support them', () => {
    const won: ClaimContext = { ...QUIET, evalBefore: cp(-600, 'b8c6 f1b5'), evalAfter: cp(-100, 'f1b5 a7a6'), verdict: 'Mistake' };
    for (const claim of ['This keeps the advantage.', 'This drops the winning chances sharply.', 'White must respond with Bb5.', 'Black is better.']) {
      expect(drops(won, `Nc6 develops the knight. ${claim}`)).toEqual([]);
    }
  });

  it('drops hope for a side that is lost', () => {
    const lost: ClaimContext = { ...QUIET, evalBefore: cp(900, 'b8c6 f1b5'), evalAfter: cp(900, 'f1b5 a7a6') };
    for (const claim of ['Black keeps chances alive.', 'Black fights for equality.']) {
      expect(drops(lost, `Nc6 develops the knight. ${claim}`)).toEqual([claim]);
    }
  });

  it('does not call an even trade a win of material', () => {
    // 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Bxc6 dxc6
    const trade: ClaimContext = {
      fen: 'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
      moveUci: 'b5c6',
      evalBefore: cp(30, 'b5a4 g8f6'),
      evalAfter: cp(20, 'd7c6 e1g1'),
      facts: ["After Bxc6, Black's best reply is dxc6."],
      verdict: 'Good',
    };
    expect(drops(trade, 'Bxc6 damages the pawns. Bxc6 wins material.')).toEqual(['Bxc6 wins material.']);
    expect(drops(trade, 'Bxc6 damages the pawns. Bxc6 trades a bishop for a knight.')).toEqual([]);
    expect(drops(trade, 'Bxc6 damages the pawns. This move forces an even trade.')).toEqual([]);
    expect(drops(trade, 'Bxc6 damages the pawns. Black recaptures with dxc6, leading to an even trade.')).toEqual([]);
    // Black just took a knight on d5, so taking back ends the trade
    const back: ClaimContext = { fen: '4k3/8/8/3n4/4P3/8/8/4K3 w - - 0 30', moveUci: 'e4d5', evalBefore: cp(200, 'e4d5 e8e7 e1e2'), evalAfter: cp(200, 'e8e7 e1e2'), facts: [], verdict: 'Best' };
    expect(drops(back, 'exd5 is the best move. exd5 completes an even trade.')).toEqual([]);
    // Nxg6 hxg6 is only the start: Rxe7 wins a bishop too
    const wins: ClaimContext = {
      fen: '4r1k1/1pq1bppp/2p2nn1/3pNBB1/3P1P2/1P1QR2P/r1P2KP1/4R3 b - - 2 26',
      moveUci: 'e8a8',
      evalBefore: cp(100, 'e7b4 e1e2 c6c5 e5f3'),
      evalAfter: cp(500, 'e5g6 h7g6 e3e7 c7d6 g5f6'),
      facts: ["After Ra8, White's best reply is Nxg6."],
      verdict: 'Blunder',
    };
    expect(drops(wins, 'Ra8 is a mistake. White simply plays Nxg6 to force an even trade.')).toEqual(['White simply plays Nxg6 to force an even trade.']);
  });

  it('does not call a side that is a knight and a pawn up "a pawn up"', () => {
    const ahead: ClaimContext = {
      fen: '4k3/1p3ppp/8/8/8/8/PP3PPP/4KN2 w - - 0 30',
      moveUci: 'f1e3',
      evalBefore: cp(500, 'f1e3 e8e7'),
      evalAfter: cp(500, 'e8e7'),
      facts: ['White is ahead in material.'],
      verdict: 'Best',
    };
    expect(drops(ahead, 'Ne3 is good. White is up a pawn.')).toEqual(['White is up a pawn.']);
    expect(drops(ahead, 'Ne3 is good. White is a knight and a pawn up. White is up a knight and a pawn.')).toEqual([]);
  });

  it('says "should" when the best reply is not the only legal one', () => {
    const text = (ctx: ClaimContext, t: string) => createClaimGuard(ctx)!.check(t, true).text;
    expect(text(QUIET, 'Nc6 develops the knight. White must respond with Bb5.')).toBe('Nc6 develops the knight. White should respond with Bb5.');
    const free: ClaimContext = {
      fen: '3qk3/8/8/8/8/8/3PPPPP/3QKB1R b - - 0 1',
      moveUci: 'd8a5',
      evalBefore: cp(0, 'd8a5 d2d4'),
      evalAfter: cp(0, 'd2d4'),
      facts: ["After Qa5, White's best reply is d4."],
      verdict: 'Best',
    };
    expect(text(free, 'Qa5 is active. White must play d4.')).toBe('Qa5 is active. White should play d4.');
    // Kxg1 is the only legal move
    const corner: ClaimContext = {
      fen: '6k1/8/8/8/8/8/r5PP/1r4RK b - - 0 1',
      moveUci: 'b1g1',
      evalBefore: cp(-900, 'b1g1 h1g1'),
      evalAfter: cp(-900, 'h1g1'),
      facts: ["After Rxg1+, White's best reply is Kxg1."],
      verdict: 'Best',
    };
    expect(text(corner, 'Rxg1+ is a check. White must play Kxg1.')).toBe('Rxg1+ is a check. White must play Kxg1.');
  });

  it.each([
    'White then plays the knight to c6.',
    'Black will likely develop the bishop to b5.',
    'The follow-up plan involves developing the bishop to b5.',
    'This comes with a rook lift.',
    'It connects the rooks.',
    'White struggles to hold on.',
    'Black takes over the open e-file.',
  ])('drops a move of the wrong side and other claims the board contradicts: %s', (claim) => {
    const ctx = claim.startsWith('White struggles') ? { ...QUIET, evalBefore: cp(300, 'b8c6 f1b5'), evalAfter: cp(300, 'f1b5 a7a6') } : QUIET;
    expect(drops(ctx, `Nc6 develops the knight. ${claim}`)).toEqual([claim]);
  });

  it.each([
    'White will likely develop the bishop to b5.',
    'Black must watch out for Bb5.',
    'The follow-up plan involves pushing a6.',
    'If White plays anything else, Black gains a clear advantage.',
    'If White plays h4 instead, Black wins easily.',
    'It prepares to connect the rooks later.',
  ])('keeps a move of the right side: %s', (claim) => {
    expect(drops(QUIET, `Nc6 develops the knight. ${claim}`)).toEqual([]);
  });

  it('checks a change of the position against the win chances', () => {
    const lost: ClaimContext = { ...QUIET, evalBefore: cp(0, 'b8c6 f1b5'), evalAfter: cp(500, 'f1b5 a7a6'), verdict: 'Blunder' };
    const claim = 'The game goes from a win for Black to a drawn position.';
    expect(drops(lost, `Nc6 is a blunder. ${claim}`)).toEqual([claim]);
    expect(drops(lost, 'Nc6 is a blunder. The game goes from a drawn position to a lost one.')).toEqual([]);
  });
});

/** Build a context from one line for the best move and one for the played move. */
const context = (fen: string, moveUci: string, best: [number, string], after: [number, string], verdict: string): ClaimContext => {
  const evalBefore = cp(...best);
  const evalAfter = cp(...after);
  return { fen, moveUci, evalBefore, evalAfter, facts: extractFacts('explain_move', fen, evalBefore, evalAfter, moveUci), verdict };
};
const KNIGHT_F3 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
const ITALIAN = context('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', 'f1c4', [30, 'f1b5 a7a6 b5a4 g8f6'], [25, 'g8f6 d2d3 f8c5 e1g1'], 'Good');
const QUEENS_GAMBIT = context('rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2', 'e7e6', [25, 'e7e6 b1c3 g8f6 c1g5'], [25, 'b1c3 g8f6 c1g5 f8e7'], 'Best');
const STILL_WON = context(KNIGHT_F3, 'f7f6', [-900, 'b8c6 f1b5'], [-500, 'f1c4 b8c6'], 'Inaccuracy');
const NOW_LOST = context(KNIGHT_F3, 'f7f6', [0, 'd7d5 f3e5'], [500, 'f3e5 f6e5 d1h5 e8e7'], 'Blunder');
const STILL_LOST = context(KNIGHT_F3, 'b8c6', [900, 'b8c6 f1b5'], [900, 'f1b5 a7a6'], 'Best');
const LOST_ENDGAME = context('8/5k2/8/3K4/3P4/8/6r1/3R4 b - - 0 1', 'g2g5', [600, 'g2g5 d5d6 g5g6 d6c5'], [610, 'd5d6 g5g6 d6c5'], 'Best');
const STALEMATE = context('7k/8/6K1/8/8/8/8/5Q2 w - - 0 1', 'f1f7', [9990, 'f1f8'], [0, ''], 'Blunder');
const CHESS960 = context('nrkbbqnr/pppppppp/8/8/8/8/PPPPPPPP/NRKBBQNR w HBhb - 0 1', 'g1f3', [20, 'g1f3 g8f6 g2g3'], [20, 'g8f6 g2g3 g7g6'], 'Best');

describe('true sentences that must stay', () => {
  it.each<[string, ClaimContext, string[]]>([
    ['a square is not a move', QUEENS_GAMBIT, ['Black fights for control of e4.', 'Black can place a knight on e4.', 'White fights for the center with e4.', 'White places a knight on e5 later.']],
    ['a square of the best pawn move', NOW_LOST, ['White is winning and controls the d5 square.', 'White is winning because the knight can go to d5.', 'White is winning, and Black no longer controls d5.', 'White goes from an equal game to a winning one.', 'The game shifts from a balanced position to a winning one for White.']],
    ['a move that is better than another one', STILL_WON, ['Nc6 is slightly better.', 'Nc6 is much better.', 'f6 is only slightly worse than Nc6.', 'Black does not need to fight for equality.']],
    ['a piece that is better placed', STILL_LOST, ['This is much better than f6.', 'The white king is much safer.', 'The bishop becomes much stronger on b5.', 'White becomes stronger on the queenside.']],
    ['a small advantage', ITALIAN, ['White is slightly better.', 'White has yet to connect the rooks.', 'White gets closer to connecting the rooks.', 'The best move is Bb5, which attacks the knight on c6.', "Black's best reply is Nf6.", 'Bc4 attacks the pawn on f7.', 'White can castle kingside next.']],
    ['no draw', LOST_ENDGAME, ['Black cannot hold a draw.', 'A draw is no longer possible.', 'White avoids a draw.', 'Black still hopes for a draw.', 'Black is not winning.']],
    ['a win thrown away by stalemate', STALEMATE, ['This turns a winning position into a drawn one.', 'White is no longer winning.', 'The game is a draw.']],
    ['Chess960 kings on other squares', CHESS960, ['Both sides have not castled yet.', 'White prepares to castle.']],
  ])('%s', (_name, ctx, sentences) => {
    for (const sentence of sentences) expect([sentence, drops(ctx, `Some words first. ${sentence}`)]).toEqual([sentence, []]);
  });

  it.each([ITALIAN, QUEENS_GAMBIT, STILL_WON, NOW_LOST, STILL_LOST, LOST_ENDGAME, STALEMATE, CHESS960, OPERA])('every fact of the prompt: $fen', (ctx) => {
    for (const fact of ctx.facts) expect([fact, drops(ctx, `Some words first. ${fact}`)]).toEqual([fact, []]);
  });
});

describe('claims that one look at the lines settles', () => {
  it.each([
    'The best move is Nc3.',
    "Black's best reply is Qh4.",
    'Bc4 gives check.',
    'Bc4 captures the pawn.',
    'Bc4 attacks the black queen on d8.',
    'Black castled queenside.',
    'White has already castled.',
  ])('drops: %s', (claim) => {
    expect(drops(ITALIAN, `Some words first. ${claim}`)).toEqual([claim]);
  });

  it('counts an en passant pawn as taken back', () => {
    const ctx = context('rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3', 'e5f6', [40, 'd2d4 e7e6'], [0, 'e7f6 d2d4 f8d6'], 'Good');
    expect(drops(ctx, 'Some words first. exf6 wins a pawn for free.')).toEqual(['exf6 wins a pawn for free.']);
    expect(drops(ctx, 'Some words first. exf6 captures the pawn on f5.')).toEqual([]);
  });

  it('knows that a mistake turns the game in favor of the other side', () => {
    const [wrong, right] = ["This error shifts the balance in Black's favor.", "This error shifts the balance in White's favor."];
    expect(drops(OPERA, `Nxd7 is a mistake. ${wrong}`)).toEqual([wrong]);
    expect(drops(OPERA, `Nxd7 is a mistake. ${right}`)).toEqual([]);
    // It did not happen, so it says nothing about who is better now
    const missed = "Black misses a chance to turn the game in Black's favor.";
    expect(drops(OPERA, `Nxd7 is a mistake. ${missed}`)).toEqual([]);
  });

  it('leaves out a reason that is true of every mistake', () => {
    const text = (t: string) => createClaimGuard(OPERA)!.check(t, true).text;
    for (const reason of ["it fails to improve Black's position", 'it fails to seize the initiative', 'it ignores the immediate threat', 'it fails to secure a clear advantage immediately']) {
      expect(text(`The move Nxd7 is a mistake because ${reason}.`)).toMatch(/^The move Nxd7 is a mistake\./);
    }
    expect(text('The move Nxd7 is a mistake because it fails to protect the king.')).toContain('because it fails to protect the king');
  });

  it('compares "allows Black to trade bishops" and "avoids the loss of material" with the lines', () => {
    const nf5 = context('r1bqr1k1/1p2bppp/p1p2nn1/3pN1B1/3P1P2/3BR1NP/PPPQ2P1/4R1K1 w - - 7 20', 'g3f5', [392, 'e5g6 h7g6 f4f5 c8f5 d3f5 g6f5'], [147, 'c8f5 d3f5 d8c7 e5g6 f7g6 g5f6'], 'Mistake');
    const trade = 'It allows Black to trade bishops.';
    expect(drops(nf5, `Nf5 is a mistake. ${trade}`)).toEqual([trade]);
    // 8. Bd2 Bxd2+ 9. Qxd2
    const bishops = context('rnbqk2r/pppp1ppp/4pn2/8/1bPP4/5N2/PP2PPPP/RNBQKB1R w KQkq - 3 4', 'c1d2', [30, 'b1c3 e8g8 e2e3 d7d5 f1d3 c7c5'], [0, 'b4d2 d1d2 d7d5 e2e3 e8g8 b1c3'], 'Inaccuracy');
    expect(drops(bishops, `Bd2 is an inaccuracy. ${trade}`)).toEqual([]);

    const pawn = context('r5kb/4pp1p/3p2p1/r2Pn3/6P1/1P6/B1P2R2/1KB4R w - - 4 28', 'c1d2', [-347, 'c2c4 e5g4 f2c2 h7h5 h1h3 a8b8 c1d2'], [-700, 'a5a2 f2f1 e5c4 b3c4 a2a1 b1c2'], 'Blunder');
    for (const claim of ['This advance keeps the position closed without losing material.']) {
      expect(drops(pawn, `Bd2 is a blunder. The best move is c4. ${claim}`)).toEqual([claim]);
    }
    const saves = context('4k3/8/8/3p4/4N3/8/8/4K2R w - - 0 1', 'h1h2', [900, 'e4c3 d5d4 c3e4 e8e7 h1h5 e7e6'], [400, 'd5e4 h2e2 e8d7 e2e4 d7d6 e1e2'], 'Blunder');
    expect(drops(saves, 'Rh2 is a blunder. The best move is Nc3, which avoids the immediate loss of material. This retreat saves the knight without losing material.')).toEqual([]);
  });

  it('knows whether a move ignores a piece that really falls', () => {
    const fen = 'r3r1k1/pp3ppp/1b6/3p3n/1P3P2/B1PnP1K1/P2N1PBP/R2R4 w - - 1 20';
    const king = context(fen, 'g3h4', [-250, 'g3f3 d3f2 f3f2 e8e3 f2f1'], [-900, 'd3f2 d2f3 b6e3'], 'Blunder');
    const claim = 'It ignores the undefended knight on h5.';
    expect(drops(king, `Kh4 is a blunder. ${claim}`)).toEqual([claim]);
    // 7... Bc5 leaves the knight on e5 to 8. Qxd8+ Rxd8 9. Nxe5
    const bishop = context('r2qk1nr/ppp2ppp/3b4/4n3/4P1b1/5N2/PPP1BPPP/RNBQK2R b KQkq - 3 7', 'd6c5', [0, 'g4f3 e2f3 d8f6'], [350, 'd1d8 a8d8 f3e5'], 'Blunder');
    expect(drops(bishop, 'Bc5 is a blunder. It ignores the undefended knight on e5.')).toEqual([]);
  });

  it('knows an even trade also when the sentence starts with the side', () => {
    // 4. Bxc6 dxc6 5. O-O: a bishop for a knight
    const ruy = context(
      'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
      'b5c6',
      [30, 'b5a4 g8f6 e1g1 f8e7 f1e1 b7b5'],
      [15, 'd7c6 e1g1 f7f6 d2d4 e5d4 f3d4'],
      'Good'
    );
    for (const text of ['White wins a knight for free.', 'White wins a knight.', 'White now wins a pawn.', 'It gives White doubled pawns.']) {
      expect(drops(ruy, `White plays Bxc6. ${text}`), text).toEqual([text]);
    }
    for (const text of ['It gives Black doubled pawns.', 'White gives up the bishop for a knight.', 'Black recaptures with dxc6.']) {
      expect(drops(ruy, `White plays Bxc6. ${text}`), text).toEqual([]);
    }
    // 2. exd5 Nf6?? 3. ... : the pawn stays won
    const pawnUp = context(
      'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      'e4d5',
      [60, 'e4d5 g8f6 c2c4 c7c6 b1c3 e7e6'],
      [60, 'g8f6 c2c4 c7c6 b1c3 e7e6 d2d4'],
      'Best'
    );
    expect(drops(pawnUp, 'White plays exd5. White wins a pawn.')).toEqual([]);
  });

  it('knows a won rook from an even trade', () => {
    const ctx = context('r2r2k1/5p1p/6p1/7p/8/8/3R1PPP/3R2K1 b - - 0 1', 'h5h4', [0, 'd8d2 d1d2'], [600, 'd2d8 a8d8 d1d8 g8g7'], 'Blunder');
    expect(ctx.facts.join(' ')).not.toContain('even trade');
    expect(drops(ctx, 'Some words first. Rxd8+ wins a rook.')).toEqual([]);
  });
});

describe('wording that once cost a true sentence', () => {
  const PIN = context('r1bqkb1r/pp2pppp/2np1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R w KQkq - 2 6', 'c1g5', [40, 'c1g5 e7e6 d1d2'], [40, 'e7e6 d1d2 a7a6'], 'Best');
  const CHECK = context('rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3', 'f1b5', [30, 'd2d4 c5d4'], [25, 'c8d7 b5d7 d8d7'], 'Good');
  const FORK = context('r1b1kb1r/ppp2ppp/2np1q2/1N2p3/4P3/8/PPPP1PPP/R1BQKB1R w KQkq - 0 1', 'b5c7', [400, 'b5c7 e8d8 c7a8'], [400, 'e8d8 c7a8 f6g6'], 'Best');
  const NAJDORF = context('rnbqkb1r/pp2pppp/3p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R b KQkq - 1 5', 'a7a6', [35, 'a7a6 c1e3 e7e5'], [35, 'c1e3 e7e5 d4b3'], 'Best');
  const LONG = context('r4rk1/pppq1ppp/2npbn2/4p3/4P3/2NPBN2/PPPQ1PPP/R3KB1R w KQ - 0 8', 'e1c1', [30, 'e1c1 a7a5 d3d4'], [30, 'a7a5 d3d4 e5d4'], 'Best');
  const GREEDY = context('r2qkbnr/ppp2ppp/2np4/4p3/2B1P1b1/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 5', 'f3e5', [60, 'h2h3 g4f3 d1f3'], [-600, 'g4d1 c4f7 e8e7'], 'Blunder');
  const EVEN_TRADE = context('3r1rk1/pp3ppp/2n2q2/2bB4/5B2/2PP1Q1P/PP4P1/R4R1K w - - 1 17', 'd5c6', [450, 'd3d4 c6d4 c3d4 c5d4'], [100, 'b7c6 f4e3 f6f3 f1f3'], 'Mistake');
  const IMBALANCE = context('r2q1rk1/ppp2ppp/3b4/3pp3/8/2N1P1B1/PP3PPP/R2Q1RK1 w - - 0 15', 'a1c1', [20, 'c3d5 g8h8'], [10, 'c7c6 e3e4 d5d4'], 'Good');
  const QUEENS = context('3q1rk1/pp3ppp/8/8/8/1P6/P4PPP/3Q1RK1 b - - 0 20', 'd8f6', [0, 'd8d1 f1d1'], [0, 'd1d7 b7b6'], 'Good');

  it.each<[string, ClaimContext, string[]]>([
    ['a square after "on"', PIN, ['The bishop on g5 attacks the knight on f6.', 'The knight on d4 attacks the knight on c6.']],
    ['a check by a piece on a square', CHECK, ['The bishop on b5 gives check.', 'Bb5+ gives check.']],
    ['a rook that a fork wins later', FORK, ['Nxc7+ forks the king and the rook, winning the rook on a8.']],
    ['half-open files', NAJDORF, ['The half-open c-file gives Black counterplay.', 'Black will use the half-open c-file for a rook.', 'The black king is exposed on the e-file.']],
    ['the king of the other side', LONG, ['After O-O-O, White can storm the black king on the kingside with pawns.', 'After O-O-O, White faces a black king on the kingside.']],
    ['queens that can be traded', QUEENS, ['Black declines the queen exchange.', 'White offers a queen trade.']],
    ['defenders', NAJDORF, ['The pawn on b7 defends the pawn on a6.', 'The knight on c3 defends the pawn on e4.']],
  ])('%s', (_name, ctx, sentences) => {
    for (const sentence of sentences) expect([sentence, drops(ctx, `Some words first. ${sentence}`)]).toEqual([sentence, []]);
  });

  it.each<[string, ClaimContext]>([
    ['The bishop on g5 defends the pawn on e4.', PIN],
    ['The bishop on g5 attacks the pawn on d6.', PIN],
    ['The knight on d4 is undefended.', PIN],
    ['The knight on c6 is not defended.', PIN],
    ['The pawn on e4 is hanging.', PIN],
    ['Bb5+ defends the pawn on e4.', CHECK],
    ['Bg5 attacks the pawn on d6.', PIN],
    ['White has pressure on the half-open c-file.', NAJDORF],
    ['O-O-O brings the king to safety on the kingside.', LONG],
    ['O-O-O brings the white king to safety on the kingside.', LONG],
  ])('still drops: %s', (claim, ctx) => {
    expect(drops(ctx, `Some words first. ${claim}`)).toEqual([claim]);
  });

  it('knows more ways to say who stands better', () => {
    expect(drops(QUIET, 'Nc6 is fine. White has more material.')).toEqual(['White has more material.']);
    const wrong = [
      'White has the better position.',
      'White is in full control.',
      'The position is roughly even.',
      'The game remains level.',
      'Neither side has an advantage.',
    ];
    for (const claim of wrong) expect([claim, drops(STILL_WON, `f6 is fine. ${claim}`)]).toEqual([claim, [claim]]);
    const fine = ['Black has the better position.', 'The position is even better for Black.', 'White has better control of the light squares.'];
    for (const claim of fine) expect([claim, drops(STILL_WON, `f6 is fine. ${claim}`)]).toEqual([claim, []]);
  });

  it('knows that a quiet move takes nothing', () => {
    expect(drops(PIN, 'Bg5 is the best move. This move captures the pawn.')).toEqual(['This move captures the pawn.']);
    expect(drops(PIN, 'Bg5 is the best move. This leads to a queen trade.')).toEqual(['This leads to a queen trade.']);
  });

  it.each<[string, ClaimContext, string[]]>([
    ['the other side captures', GREEDY, ['The move Nxe5 is a blunder because Black can capture the queen.', 'Nxe5 is a blunder because it lets Black capture the queen.', 'Black captures the queen after Nxe5.', 'Nxe5 captures the pawn on e5.']],
    ['another move wins', EVEN_TRADE, ['Bxc6 is a mistake because d4 wins material.', 'Unlike Bxc6, the best line wins material.']],
    ['more pawns for a piece', IMBALANCE, ['White is up a knight, but Black has two extra pawns.', 'White is up a knight.']],
    ['a king behind its pawns', IMBALANCE, ['The pawn on g2 protects the king.', 'The pawn on f2 protects the king on g1.']],
    ['"losing" with an object', IMBALANCE, ['Black is losing control of the e-file.', 'Black is winning back the pawn.']],
    ['a piece that would be there', IMBALANCE, ['A knight on f5 would be very strong.']],
    ['a wish to trade queens', IMBALANCE, ['White wants to trade queens.']],
    ['an attack at the end of the sentence', ITALIAN, ['White plays Bc4 to attack the pawn on f7.', 'Bc4 develops the bishop, attacking the pawn on f7.', 'Playing Bb5 is stronger than attacking the pawn on f7 with Bc4.', 'Bb5 develops the bishop, which attacks the knight on c6.']],
  ])('keeps the truth about: %s', (_name, ctx, sentences) => {
    for (const sentence of sentences) expect([sentence, drops(ctx, `Some words first. ${sentence}`)]).toEqual([sentence, []]);
  });

  it.each<[string, ClaimContext]>([
    ['Nxe5 captures the queen.', GREEDY],
    ['Nxe5 is strong because it captures the bishop.', GREEDY],
    ['Bxc6 wins material.', EVEN_TRADE],
    ['The move Nxe5 is a mistake because White can capture the queen.', GREEDY],
    ['Playing Bc4 allows Black to take the rook.', ITALIAN],
    ['Bc4 develops the bishop, attacking the queen on d8.', ITALIAN],
    ['White plays Bc4 to attack the knight on c6.', ITALIAN],
    ['Bc4 develops the bishop, which defends the pawn on b2.', ITALIAN],
    ['White plays Bc4+.', ITALIAN],
    ['White plays Bc4 with check.', ITALIAN],
    ['Black has three extra pawns.', IMBALANCE],
    ['Black is losing.', { ...STILL_WON }],
  ])('drops: %s', (claim, ctx) => {
    expect(drops(ctx, `Some words first. ${claim}`)).toEqual([claim]);
  });

  it('knows which side plays a move that both sides can play', () => {
    const ctx = context('r3kb1r/ppp2ppp/8/3q4/6b1/3P1n2/PPP1B1PP/R1BQK2R w KQkq - 0 10', 'e2f3', [0, 'e2f3 g4f3 g2f3'], [0, 'g4f3 g2f3 d5f3'], 'Only move');
    expect(drops(ctx, 'Black simply replies with Bxf3. This captures the bishop. This attacks the queen on d1.')).toEqual([]);
    expect(drops(ctx, 'White simply plays Bxf3. This captures the bishop.')).toEqual(['This captures the bishop.']);
  });

  it('reads "remains equal" after a losing move as the position after it', () => {
    expect(drops(NOW_LOST, 'f6 is a blunder. The position remains equal.')).toEqual(['The position remains equal.']);
    expect(drops(NOW_LOST, 'The best move is d5. The position remains equal.')).toEqual([]);
  });

  it('says nothing about a third move, wherever the sentence names it', () => {
    const ctx = context('8/8/8/8/8/8/8/2R1K1nk w - - 0 1', 'e1f2', [9000, 'e1f2 g1h3'], [9000, 'g1h3 f2g3'], 'Best');
    expect(drops(ctx, 'Some words first. White would be slightly better after the second-best move Rc2.')).toEqual([]);
  });

  // Positions and engine lines from the fourth review of v1.1.4
  const context4 = (fen: string, move: string, bestScore: number, best: string, score: number, reply: string, verdict: string): ClaimContext =>
    context(fen, move, [bestScore, best], [score, reply], verdict);
  const QUIET_ITALIAN = context4('r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQ1RK1 b - - 0 6', 'd7d6', -41, 'h7h6 b1c3 d7d6 c3a4 c5b6 c2c3 c6e7', 47, 'c2c3 c5b6 a2a4 h7h6 h2h3 a7a5 b1a3', 'Inaccuracy');
  const FRIED_LIVER = context4('r1bqkb1r/ppp2ppp/2n5/3np1N1/2B5/8/PPPP1PPP/RNBQK2R w KQkq - 0 6', 'g5f7', 218, 'g5f7 e8f7 d1f3 f7e8 c4d5 d8f6 f3d1', 114, 'e8f7 d1f3 f7e8 c4d5 d8f6 e1g1 f6f3', 'Best');
  const SHORT_LINE = context4('4rrk1/1ppn1pp1/p2p3p/3P2q1/4PR2/1PP3P1/P2NQ2P/R5K1 b - - 2 19', 'd7f6', -257, 'g5d5', -21, 'e2d3 g5g6 a1f1 h6h5 c3c4 e8e7 f4f5', 'Blunder');
  const SPANISH = context4('r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4', 'b5c6', 87, 'b5c6 d7c6 e1g1 f8d6 d2d4 e5d4 d1d4', 48, 'd7c6 e1g1 f8d6 c2c3 c8g4 d2d4 g8f6', 'Good');
  const SCANDINAVIAN = context4('rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', 'e4d5', 60, 'e4d5 d8d5 b1c3 d5a5 d2d4 g8f6 g1f3', 60, 'd8d5 b1c3 d5a5 d2d4 g8f6 g1f3 c8f5', 'Best');
  const CASTLED = context4('r4rk1/pp3ppp/2p1b3/4q3/8/2P1B3/PPQ2PPP/3R1RK1 b - - 0 18', 'e5h5', 0, 'a8d8 d1d8 f8d8 a2a3 h7h6 f1d1 d8d1', 5, 'a2a3 a8d8 d1d8 f8d8 f1d1 d8d1 c2d1', 'Good');

  it.each<[string, ClaimContext, string[]]>([
    ['a pin in other words', QUIET_ITALIAN, ['The f7 pawn is pinned to the king.', 'The f7 pawn is pinned.']],
    ['a planned pin', QUIET_ITALIAN, ['White could play Bg5 to pin the knight on f6.', 'White can play Bg5, pinning the knight on f6 to the queen.']],
    ['material during a series of checks', FRIED_LIVER, ['White is down a piece after Kxf7.', 'Black is up a piece for a pawn.', 'White loses a knight for a pawn.']],
    ['a short line that ends on a capture', SHORT_LINE, ['After Qxd5, Black is up a pawn.', 'Playing Qxd5 secures an extra pawn.']],
    ['a side line in the sentence', SPANISH, ['After dxc6 Nxe5, Qd4 attacks the knight.', 'Nxe5 looks tempting, but Qd4 attacks the knight and the pawn on e4.']],
    ['a rook lift that is only possible', SPANISH, ['A rook lift to d4 is possible.']],
    ['pawns after a trade', SPANISH, ['Black has doubled pawns on the c-file.']],
    ['pieces and squares', CASTLED, ['The white king is on g1.', 'The bishop on e6 is defended by the pawn on f7.', 'Black recaptures with the rook.', 'White castled kingside.', 'White has not castled queenside.', 'Black has no isolated pawns.']],
    ['a recapture', SCANDINAVIAN, ['Black recaptures with the queen.', 'Black takes back with the queen on d5.', 'White has not castled yet.', 'The d-file is not open.']],
  ])('keeps the truth about %s', (_name, ctx, sentences) => {
    for (const sentence of sentences) expect([sentence, drops(ctx, `Some words first. ${sentence}`)]).toEqual([sentence, []]);
  });

  it.each<[string, ClaimContext, string[]]>([
    ['pins', QUIET_ITALIAN, ['White can play Bg5, pinning the bishop on c5.', 'The knight on c6 is pinned to the king.', 'The knight on f6 is pinned to the queen.']],
    ['places', CASTLED, ['The white king is on e1.', 'The rook on f1 is attacked by the queen.', 'Black has more space with pawns on d5 and e5.']],
    ['castling', CASTLED, ['Black has not castled yet.', 'White castles queenside.', 'White should castle now.']],
    ['pawns', CASTLED, ['Black has doubled pawns.', 'White has doubled pawns on the c-file.', 'The pawn on c3 is isolated.', 'Black has a passed pawn.', 'The e-file is closed.']],
    ['the pieces that are left', CASTLED, ['Black still has both knights.', 'White has the bishop pair.']],
    ['the verdict', CASTLED, ['This is a losing move.', 'Qh5 is a terrible move.']],
    ['what falls', CASTLED, ['Qh5 drops a rook.', 'Qh5 hangs the bishop.', 'Qh5 wins material.', 'White will win the queen.']],
    ['recaptures and trades', SCANDINAVIAN, ['Black takes back with the bishop.', 'Black recaptures with the knight on f6.', 'The queens come off the board.', 'White traded queens.', 'exd5 develops a piece.', 'This is an endgame.']],
    ['checks', SPANISH, ['White plays Nxe5 to check the queen.', 'White threatens Qd4#.']],
  ])('drops false claims about %s', (_name, ctx, sentences) => {
    for (const sentence of sentences) expect([sentence, drops(ctx, `Some words first. ${sentence}`)]).toEqual([sentence, [sentence]]);
  });

  it('names the best move once when it replaces the opening of a position text', () => {
    const { moveUci: _move, evalAfter: _after, ...position } = QUIET;
    const guard = createClaimGuard({ ...position, facts: [], verdict: null })!;
    expect(guard.check('White has already castled. The best move is Nc6.', true).text).toBe('The best move is Nc6.');
    expect(guard.check('White has already castled. The center is open.', true).text).toBe('The best move here is Nc6. The center is open.');
  });

  it('does not call a move good when nobody judged it', () => {
    const guard = createClaimGuard({ ...QUIET, verdict: null })!;
    expect(guard.check('Nc6 forks the king and the queen.', true).text).toBe("After Nc6, White's best reply is Bb5.");
  });

  // Positions and engine lines from the fifth review of v1.1.4
  const ROOK_ENDING = context('8/pr3pkp/4p1p1/4P3/P2P4/1rP5/RP4PP/5RK1 w - - 0 23', 'f1f2', [250, 'f1f2 b3b6 b2b4 b6a6 a4a5 h7h5 h2h3'], [250, 'b3b6 b2b4 b6a6 a4a5 h7h5 h2h3'], 'Best');
  const PAWN_ENDING = context('8/8/p5k1/1p4P1/1P4K1/3b4/8/8 b - - 5 57', 'a6a5', [-900, 'a6a5 b4a5 b5b4 a5a6 b4b3 a6a7 d3e4'], [-900, 'b4a5 b5b4 a5a6 b4b3 a6a7 d3e4'], 'Only move');
  const BACK_RANK = context('6k1/5ppp/8/8/8/8/5PPP/3RQ1K1 w - - 0 1', 'e1e8', [9990, 'e1e8'], [10000, ''], 'Best');
  const SAME_SQUARE = context('r3qrk1/pbp1n1bp/np4p1/3p2B1/8/P1N2NP1/1PP1QPBP/3R1RK1 w - - 0 15', 'c3d5', [30, 'd1e1 c7c5 g5e7 e8e7 e2e7'], [-200, 'e7d5 e2e8 a8e8 c2c4 d5f6 b2b4'], 'Blunder');
  const UNCASTLED_960 = context('nrkbbrqn/pppppppp/8/8/8/8/PPPPPPPP/NRKBBRQN w KQkq - 0 1', 'e2e4', [20, 'e2e4 e7e5'], [20, 'e7e5 h1g3'], 'Best');
  const KNIGHT_FORK = context('r3k3/2N2ppp/8/8/8/8/5PPP/6K1 b q - 0 1', 'e8d8', [300, 'e8d7 c7a8'], [300, 'c7a8 f7f6'], 'Good');
  const LINED_UP = context('4r1k1/5ppp/8/4q3/8/8/5PPP/1R2R1K1 w - - 0 1', 'g1f1', [900, 'e1e5 e8e5'], [-300, 'e5e1 b1e1'], 'Blunder');

  it.each<[string, ClaimContext, string[]]>([
    ['who holds the advantage', ROOK_ENDING, ['This precise rook move maintains the winning position without allowing Black any real chances.', "Rf2 secures the win by limiting Black's counterplay.", 'Rf2 gives a clear advantage to White.']],
    ['the side that plays the move', PAWN_ENDING, ["Playing a5 secures the win by limiting White's counterplay effectively."]],
    ['a mate named by its square', BACK_RANK, ['The queen on e8 delivers checkmate.', 'The queen moves to e8 and delivers checkmate.', 'Qe8# is checkmate.']],
    ['both sides taking on one square', SAME_SQUARE, ['Black replies with Nxd5, winning a knight for a pawn.']],
    ['a Chess960 king that has not castled', UNCASTLED_960, ['White has not castled yet.', 'White can castle kingside.', 'White will castle kingside.']],
    ['a fork on the board', KNIGHT_FORK, ['The knight on c7 forks the king and the rook.']],
    ['a skewer on the board', LINED_UP, ['The rook on e1 skewers the queen and the rook.']],
    ['a verdict for one side', SAME_SQUARE, ['Nxd5 is bad for White.', 'Nxd5 is best met by Nxd5.']],
  ])('is right about %s', (_name, ctx, sentences) => {
    for (const sentence of sentences) expect([sentence, drops(ctx, `Some words first. ${sentence}`)]).toEqual([sentence, []]);
  });

  it.each<[string, ClaimContext]>([
    ['Black has a small edge.', ROOK_ENDING],
    ['The position favors Black.', ROOK_ENDING],
    ['This keeps Black on top.', ROOK_ENDING],
    ['Rf2 gives a clear advantage to Black.', ROOK_ENDING],
    ["Black's move gives a clear advantage to White.", PAWN_ENDING],
    ['Rf2 threatens the rook on b7.', ROOK_ENDING],
    ['Rf2 wins a pawn.', ROOK_ENDING],
    ['b4 captures a pawn.', ROOK_ENDING],
    ['Qe7 is checkmate.', BACK_RANK],
    ['The knight on c7 forks the queen and the rook.', KNIGHT_FORK],
    ['The rook on e1 skewers the queen and the bishop.', LINED_UP],
  ])('is not fooled by: %s', (claim, ctx) => {
    expect(drops(ctx, `Some words first. ${claim}`)).toEqual([claim]);
  });

  it('drops a capture on another square than the move takes on', () => {
    // 6... Bxd3 takes the bishop on d3; the bishop on f5 is Black's own
    const ctx: ClaimContext = {
      fen: 'r2qkbnr/pp2pppp/2n5/3p1b2/3P4/2PB1N2/PP3PPP/RNBQK2R b KQkq - 2 6',
      evalBefore: cp(0, 'f5d3 d1d3 e7e6'),
      facts: ['Top candidate moves: Bxd3, Bg6, Qd7.'],
    };
    const wrong = 'This move captures the undefended bishop on f5.';
    expect(drops(ctx, `The best move is Bxd3. ${wrong}`)).toEqual([wrong]);
    expect(drops(ctx, 'The best move is Bxd3. This move captures the bishop on d3.')).toEqual([]);
  });

  it('drops a mate on a square where the piece only gives check', () => {
    // 16... Rh1+ 17. Kxh1 Qh4+ 18. Kg1 Qh2#
    const ctx: ClaimContext = {
      fen: 'rn2k1nr/1b2qpp1/ppppp3/8/2PPPP2/3Q2p1/PP2B1P1/RN2BRK1 b kq - 0 16',
      moveUci: 'e7h4',
      evalBefore: mate(-3, 'h8h1 g1h1 e7h4 h1g1 h4h2'),
      evalAfter: cp(150, 'e1g3 h4f6'),
      facts: ["After Qh4, White's best reply is Bxg3."],
      verdict: 'Blunder',
    };
    const start = 'Black should have played Rh1+ instead.';
    expect(drops(ctx, `${start} Then the queen delivers checkmate on h4.`)).toEqual(['Then the queen delivers checkmate on h4.']);
    expect(drops(ctx, `${start} Then the queen delivers checkmate on h2.`)).toEqual([]);
  });

  it('drops "develops" for a piece that already left its first rank', () => {
    const ctx: ClaimContext = {
      fen: '1r2k1nr/3qbppp/2b1p3/1p2P3/3P4/2P1BN2/2QN1PPP/R3R1K1 b k - 1 19',
      moveUci: 'b5b4',
      evalBefore: cp(150, 'e7d8 c3c4'),
      evalAfter: cp(280, 'c3c4 g8h6'),
      facts: ["After b4, White's best reply is c4."],
      verdict: 'Mistake',
    };
    const wrong = 'This develops the bishop and prepares to castle safely.';
    expect(drops(ctx, `The best move is Bd8. ${wrong}`)).toEqual([wrong]);
    expect(drops(QUIET, 'The best move is Nc6. This develops the knight.')).toEqual([]);
  });

  it('calls a move what the panel calls it', () => {
    const say = (verdict: string, text: string) =>
      createClaimGuard({ ...QUIET, verdict, evalBefore: cp(30, 'g8f6 f3e5'), evalAfter: cp(130, 'f1b5 a7a6') })!.check(text, true).text;
    expect(say('Inaccuracy', 'The move Nc6 is a serious mistake because it lets White play Bb5.')).toMatch(/^The move Nc6 is an inaccuracy because/);
    expect(say('Mistake', 'The move Nc6 is a blunder because it lets White play Bb5.')).toMatch(/^The move Nc6 is a mistake because/);
    expect(say('Blunder', 'The move Nc6 is a mistake because it lets White play Bb5.')).toMatch(/^The move Nc6 is a mistake because/);
  });
});

describe('small details that the board settles', () => {
  const quiet = (fen: string, moveUci: string): ClaimContext => ({ fen, moveUci, evalBefore: cp(0, moveUci), evalAfter: { fen: '', pvs: [] }, facts: [], verdict: 'Good' });
  // 8... Kf8 after 8. Nxc7+: the knight gives the check
  const KNIGHT_CHECK = quiet('rnb1k1nr/ppNp2pp/5p2/2b2q2/2Bp1B2/5Q2/PPP1NPPP/R3K2R b KQkq - 0 10', 'e8f8');
  const BISHOP_E2_GUARDED = quiet('1rr3k1/1pRbpp1p/p2p2p1/3P4/1P1n4/P3P3/3QBPPP/1R4K1 b - - 0 19', 'd4e2');
  const BISHOP_E2_LOOSE = quiet('1rr3k1/1pRbpp1p/p2p2p1/3P4/1P1n4/P1Q1P3/4BPPP/1R4K1 b - - 0 19', 'd4e2');
  const BISHOP_RETREATS = quiet('r2qkb1r/ppp1pppp/n4n2/3P3b/2PP2P1/5P2/PP5P/RNBQKBNR b KQkq - 0 6', 'h5g6');
  const ONE_ROOK = quiet('8/pp1R2pp/8/2r1k3/R5P1/1K5P/P7/b7 b - - 5 33', 'c5c3');
  const TAKES_PAWN = quiet('r2q1rk1/6p1/p3p3/3pP3/4b1B1/2P1P3/P2K4/R6R w - - 1 28', 'h1h4');
  const QUEEN_F5 = quiet('1rb1kb1r/pp3ppp/4pn2/2p5/4q3/1PP1P3/P2N1PPP/R2QKBNR b KQk - 2 9', 'e4f5');
  const BLACK_BISHOPS = quiet('2k1r3/pp3ppp/8/8/PP1b4/5b2/5R1P/6K1 w - - 1 30', 'a4a5');

  it.each<[string, ClaimContext, string[], string[]]>([
    ['the piece that gives check', KNIGHT_CHECK, ['Black plays Kf8 to escape the check from the white bishop.'], ['Black plays Kf8 to escape the check from the white knight.', 'Black plays Kf8 to escape the check from the knight.']],
    ['a captured piece', TAKES_PAWN, ['White threatens to capture the bishop with Bxe6+.'], ['White threatens to capture the pawn with Bxe6+.']],
    ['a defended piece', BISHOP_E2_GUARDED, ['Black plays Nxe2+ to capture the undefended bishop.'], ['Black plays Nxe2+ to capture the bishop.']],
    ['one rook', ONE_ROOK, ["It creates problems for Black's rooks."], ["It creates problems for Black's rook.", "It creates problems for White's rook."]],
    ['who captures what', BLACK_BISHOPS, ['The bishop on f3 is undefended, allowing Black to capture it.'], []],
    ['the attacker', QUEEN_F5, ['It saves the queen from being captured by the white bishop.'], ['It saves the queen from being captured by the white knight.']],
    ['a challenge', BISHOP_RETREATS, ['White will likely reply with Nc3 to challenge the bishop.'], ['White will likely reply with h4 to challenge the bishop.', 'White will likely reply with Bd3 to challenge the bishop.']],
  ])('knows %s', (_, ctx, wrong, right) => {
    for (const text of wrong) expect(drops(ctx, `Some words first. ${text}`), text).toEqual([text]);
    for (const text of right) expect(drops(ctx, `Some words first. ${text}`), text).toEqual([]);
  });

  it('keeps "undefended" for a piece that nobody can take back', () => {
    const loose = 'Black plays Nxe2+ to capture the undefended bishop.';
    expect(drops({ ...BISHOP_E2_LOOSE }, `Some words first. ${loose}`)).toEqual([]);
  });

  it('knows an open file from one with a pawn on it', () => {
    const text = 'This move puts the rook on a strong open file.';
    expect(drops(quiet('4k3/8/8/8/8/8/4P3/R3K3 w - - 0 1', 'a1b1'), `Rb1 is a good move. ${text}`)).toEqual([]);
    expect(drops(quiet('4k3/1p6/8/8/8/8/4P3/R3K3 w - - 0 1', 'a1b1'), `Rb1 is a good move. ${text}`)).toEqual([text]);
  });
});

describe('who is better, in the words that the models use most', () => {
  // 11. Qd2? Ba3+: Black is better, also after the best move 11. Be3
  const BLACK_BETTER: ClaimContext = {
    fen: 'r1bqr1k1/1p1nbppp/2p2n2/p2p4/3P1B2/2NB1N1P/PPP1QPP1/R3K2R w KQ - 0 11',
    moveUci: 'e2d2',
    evalBefore: cp(-61, 'f4e3 e7d6'),
    evalAfter: cp(-209, 'e7a3 e1f1'),
    facts: ['After Qd2, Black is clearly better.', 'After Be3, Black would be slightly better.', 'Material: equal.'],
    verdict: 'Mistake',
  };

  it.each([
    'This choice keeps White slightly ahead and avoids losing a pawn.',
    'This choice avoids losing a pawn and keeps White slightly better.',
    "This choice keeps White's position slightly better.",
    'This choice leaves White clearly better.',
    'White keeps the advantage by using extra space.',
    'White keeps a small advantage.',
    'This gives White a slight advantage.',
  ])('drops: %s', (text) => {
    expect(drops(BLACK_BETTER, `The best move is Be3. ${text}`)).toEqual([text]);
  });

  it.each([
    'This choice keeps Black slightly better and avoids losing a pawn.',
    'Playing Qd2 leaves Black clearly better.',
    'This does not leave White slightly better.',
    "White's extra space does not keep the advantage.",
    'Black keeps a small advantage.',
    'It keeps White better developed.',
  ])('keeps: %s', (text) => {
    expect(drops(BLACK_BETTER, `The best move is Be3. ${text}`)).toEqual([]);
  });

  it('puts the right score in place of the wrong one', () => {
    const { text } = createClaimGuard(BLACK_BETTER)!.check('Qd2 is a mistake. The best move is Be3. This choice keeps White slightly ahead.', true);
    expect(text).toBe('Qd2 is a mistake. The best move is Be3. After Be3, Black would be slightly better.');
  });
});

describe('what the bug hunt of December 25 found', () => {
  const score = (value: number, moves: string) => ({ fen: '', pvs: [{ score: { type: 'cp' as const, value }, moves: moves.split(' ') }] });
  const FEN = 'r1bq1rk1/ppp2ppp/2n2n2/3pp3/2B5/3P1N2/PPP2PPP/RNBQ1RK1';
  const at = (fen: string, moveUci: string, before: [number, string], after: [number, string], verdict: ClaimContext['verdict'], facts: string[] = []): ClaimContext =>
    ({ fen, moveUci, evalBefore: score(...before), evalAfter: score(...after), facts, verdict });
  const H6 = at(`${FEN} b - - 0 7`, 'h7h6', [-350, 'c8g4 c4b3'], [-180, 'c4b3 c8e6'], 'Mistake');
  const BG4 = at(`${FEN} b - - 0 7`, 'c8g4', [-220, 'c8g4 c4b3'], [-220, 'c4b3 d5d4'], 'Best');
  const BB3 = at(`${FEN} w - - 0 7`, 'c4b3', [-120, 'c4b3 c8g4'], [-120, 'c8g4 h2h3'], 'Best', ['Black is up a pawn.']);
  const C3 = at('r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQ1RK1 w - - 2 6', 'c2c3', [10, 'c2c3 d7d6'], [10, 'd7d6 b1d2'], 'Best');
  const NXE5 = at('rnbqkbnr/pppp1ppp/8/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 3', 'f3e5', [200, 'f3e5 d8e7'], [200, 'd8e7 d2d4'], 'Best');
  const QUIET_H6 = at('rnbqkb1r/pppppppp/5n2/8/3PP3/2N5/PPP2PPP/R1BQKBNR b KQkq - 0 3', 'h7h6', [50, 'd7d5 e4e5'], [80, 'g1f3 d7d5'], 'Inaccuracy');
  const QXH8 = at('r1bq1b1r/pp1nk3/2p3p1/4P2Q/2P1p3/4P3/PP4PP/R1B1KB1R w KQ - 0 13', 'h5h8', [622, 'h5h8 e7e8 f1e2 d8a5'], [588, 'e7e8 f1e2 d8e7 e1g1'], 'Only move');
  const QD2 = at('r1bqr1k1/1p1nbppp/2p2n2/p2p4/3P1B2/2NB1N1P/PPP1QPP1/R3K2R w KQ - 0 11', 'e2d2', [-61, 'f4e3 e7d6'], [-209, 'e7a3 e1f1'], 'Mistake',
    ['After Qd2, Black is clearly better.', 'After Be3, Black would be slightly better.']);
  const RXG2 = at('6r1/1p2kp1p/8/1p6/4P3/1PB2N2/r1P2PPP/2KR3R b - - 0 20', 'g8g2', [500, 'g8c8 d1d3'], [600, 'c1b1 g2f2'], 'Good', ['After Rxg2, White is winning.', 'After Rc8, White would be winning.']);

  it.each([
    ['a comparison', H6, "This makes Black's position worse."],
    ['the owner before "by"', BG4, 'Black keeps the advantage by creating problems for White.'],
    ['the owner before "with"', BG4, 'Black has a clear advantage with no counterplay for White.'],
    ['a shelter', C3, 'The black king is tucked safely behind three pawns.'],
    ['a phrasal verb', C3, 'The bishop ties down a knight.'],
    ['the extra pawn of the other side', BB3, "White fights against Black's extra pawn."],
    ['two pieces in one sentence', NXE5, 'The bishop on c4 is active, and the pawn on e5 is undefended, allowing White to capture it.'],
    ['a prevented attack', QUIET_H6, 'This pawn move prevents the knight from being attacked by the white bishop.'],
    ['a captured piece', QXH8, 'Capturing the rook on h8 also attacks the black bishop.'],
    ['a slightly better line', RXG2, 'Although this capture is good, the best move is actually Rc8. That move leads to a slightly better sequence for Black.'],
  ])('keeps %s', (_, c, text) => expect(drops(c, `Some words first. ${text}`)).toEqual([]));

  it.each([
    ['White stays ahead in this position.', 'White is slightly ahead.', 'This gives White an advantage.', 'White has an advantage here.'],
  ])('drops a wrong leader', (...texts) => {
    for (const text of texts) expect(drops(QD2, `The best move is Be3. ${text}`), text).toEqual([text]);
    for (const text of texts) expect(drops(QD2, `The best move is Be3. ${text.replace('White', 'Black')}`)).toEqual([]);
    expect(drops(QD2, 'The best move is Be3. White is ahead in development.')).toEqual([]);
  });

  it('gives the score of the best move after "although this move ..."', () => {
    const { text } = createClaimGuard(QD2)!.check('Qd2 is a mistake. Although this move develops the queen, the best move is Be3. That choice keeps White slightly ahead.', true);
    expect(text).toContain('the best move is Be3. After Be3, Black would be slightly better.');
  });

  it('leaves a whole sentence behind when it weakens "forces the queen to"', () => {
    const c4 = at('r1b2rk1/ppp2ppp/2n2n2/3qp3/4P3/5N2/PPP1BPPP/RNBQ1RK1 w - - 0 9', 'c2c4', [50, 'c2c4 d5d6'], [50, 'd5d6 b1c3'], 'Best');
    const after = (text: string) => createClaimGuard(c4)!.check(text, true).text;
    expect(after('c4 forces the black queen to retreat to d6 to avoid being captured.')).toBe('c4 forces the black queen to move to avoid being captured.');
    expect(after('c4 forces the black queen to retreat to d6 to avoid the attack.')).toBe('c4 forces the black queen to move.');
    expect(after('c4 forces the black queen to retreat to d6, where it stays active.')).toBe('c4 forces the black queen to retreat to d6, where it stays active.');
  });
});

describe('a missed mate that still leaves the win', () => {
  // 1. f3 e5 2. g4 Nc6: Black is still winning, but 2... Qh4 was mate
  const FEN = 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2';
  const missed: ClaimContext = {
    fen: FEN,
    moveUci: 'b8c6',
    evalBefore: { ...mate(-1, 'd8h4'), fen: FEN },
    evalAfter: cp(-900, 'e2e4 d7d5'),
    facts: ["After Nc6, White's best reply is e4."],
    verdict: 'Inaccuracy',
  };

  it('is not called a good move', () => {
    expect(drops(missed, 'Nc6 is a good move.')).toHaveLength(1);
    expect(drops(missed, 'Nc6 is an inaccuracy.')).toEqual([]);
    expect(createClaimGuard(missed)!.check('Nc6 is a good move.', true).text).toMatch(/^Nc6 is an inaccuracy\./);
  });

  it('may still be called winning', () => {
    expect(drops(missed, 'Black is still winning.')).toEqual([]);
  });

  it('does not lose the advantage, and does not make it slight', () => {
    expect(drops(missed, 'Nc6 is an inaccuracy. Black loses the advantage here.')).toEqual(['Black loses the advantage here.']);
    expect(drops(missed, 'Nc6 is an inaccuracy. This allows Black to gain a slight advantage.')).toHaveLength(1);
    expect(drops(missed, 'Nc6 is an inaccuracy. Black has a slight advantage in development.')).toEqual([]);
    const thrownAway = { ...NOW_LOST, evalBefore: { ...NOW_LOST.evalBefore, pvs: cp(-900, 'd7d5 f3e5').pvs } };
    expect(drops(thrownAway, 'f6 is a blunder because Black loses the advantage.')).toEqual([]);
  });

  it('reads an attack that comes second in the sentence', () => {
    // Nothing of White attacks b4 after e5
    const push: ClaimContext = {
      fen: 'r2q1rk1/pbpn1pp1/1p2pn1p/8/1bBPP3/2N2N2/PP2QPPP/R1B2RK1 w - - 0 11',
      moveUci: 'a2a3',
      evalBefore: cp(80, 'e4e5 f6d5 c3d5 e6d5 c4d3 c7c5'),
      evalAfter: cp(20, 'b4c3 b2c3 f6e4 c1b2'),
      facts: [],
      verdict: 'Inaccuracy',
    };
    const wrong = 'This advance gains central space and immediately attacks the undefended bishop on b4.';
    expect(drops(push, `The best move is e5. ${wrong}`)).toEqual([wrong]);
    expect(drops(push, 'The best move is e5. This advance gains central space and attacks the knight on f6.')).toEqual([]);
  });

  it('knows that a check can also be answered without the king', () => {
    // Kasparov - Topalov, 1999: 25... Qxe7 is legal
    const immortal: ClaimContext = {
      fen: 'b2r3r/k4p1p/p2q1np1/Np1P4/3R1Q2/P4PPB/1PP4P/1K2R3 w - - 0 25',
      moveUci: 'e1e7',
      evalBefore: cp(300, 'e1e7 a7b6 f4d6 d8d6 e7a7'),
      evalAfter: cp(300, 'a7b6 f4d6 d8d6 e7a7'),
      facts: [],
      verdict: 'Best',
    };
    const wrong = 'This check forces the black king to move.';
    expect(drops(immortal, `Re7+ is the best move. ${wrong}`)).toEqual([wrong]);
  });

  it('knows that nobody is better at 0.0, and that a bare king has nothing to lose', () => {
    const level: ClaimContext = {
      fen: '8/4k3/8/4PK2/8/8/8/8 w - - 0 1',
      moveUci: 'e5e6',
      evalBefore: cp(0, 'e5e6 e7e8 f5f6 e8f8 e6e7 f8e8'),
      evalAfter: cp(0, 'e7e8 f5f6 e8f8 e6e7 f8e8 f6e6'),
      facts: [],
      verdict: 'Best',
    };
    const slight = 'White holds an extra pawn, which gives a slight advantage.';
    expect(drops(level, `e6 is a solid move. ${slight}`)).toEqual([slight]);
    const bare: ClaimContext = {
      fen: '8/4P3/3k4/8/3K4/8/8/8 w - - 0 1',
      moveUci: 'e7e8n',
      evalBefore: mate(9, 'e7e8q d6c7 d4c5'),
      evalAfter: cp(0, 'd6c6'),
      facts: [],
      verdict: 'Blunder',
    };
    const wins = 'This forces a sequence where White wins material.';
    expect(drops(bare, `The best move is e8=Q. ${wins}`)).toEqual([wins]);
  });

  it('does not blame a trade for the piece that falls after it', () => {
    // 17... Qb5 18. Qxb5 Nxb5 19. Bxc8 wins the exchange
    const fork: ClaimContext = {
      fen: '2r1qrk1/pBp2pp1/1p1npn1p/4N3/3P4/P1P5/1B2QPPP/R2R2K1 b - - 0 17',
      moveUci: 'e8b5',
      evalBefore: cp(-20, 'd6b7 e2f3 b7d6 c3c4'),
      evalAfter: cp(250, 'e2b5 d6b5 b7c8 f8c8 c3c4 b5d6'),
      facts: ["After Qb5, White's best reply is Qxb5."],
      verdict: 'Blunder',
    };
    const text = createClaimGuard(fork)!.check('The move Qb5 is a blunder because it allows White to trade queens.', true).text;
    expect(text).not.toMatch(/because/);
  });
});
