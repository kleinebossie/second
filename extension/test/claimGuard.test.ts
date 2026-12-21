import { describe, expect, it } from 'vitest';
import { createClaimGuard, type ClaimContext } from '../src/core/claimGuard';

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

  it('keeps a mate claim that the engine confirms', () => {
    expect(drops(OPERA, 'Nxd7 allows Qb8+ and checkmate.')).toEqual([]);
  });

  it('replaces a false opening with engine facts and still names the best move', () => {
    const { text } = createClaimGuard(OPERA)!.check('Nxd7 forks two pieces. This wins the game.', true);
    expect(text).toBe("Nxd7 is a mistake. After Nxd7, White's best reply is Qb8+. The best move is Qxd7.");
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
});
