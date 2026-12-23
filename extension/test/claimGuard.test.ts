import { describe, expect, it } from 'vitest';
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
const drops = (ctx: ClaimContext, text: string) => createClaimGuard(ctx)!.check(text, true).dropped;

describe('claim guard', () => {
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
});
