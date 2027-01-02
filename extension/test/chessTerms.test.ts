import { parseUci } from 'chessops/util';
import { makeFen } from 'chessops/fen';
import { describe, expect, it } from 'vitest';
import { nameIdeas } from '../src/core/chessTerms.js';
import { mendCoachText } from '../src/core/coachTidy.js';
import { readFen } from '../src/core/moveReason.js';
import { openingAt } from '../src/core/openingNames.js';
import { addFrame, dropFrame, type Frame, frameOf } from '../src/core/plans.js';
import type { EngineEval } from '../src/types.js';

const scores = (fen: string, line: string, value = 20): EngineEval => ({ fen, source: 'local', pvs: [{ moves: line.split(' '), score: { type: 'cp', value } }] }) as EngineEval;

function play(fen: string, uci: string): string {
  const pos = readFen(fen)!;
  pos.play(parseUci(uci)!);
  return makeFen(pos.toSetup());
}

/** The text about the first move of the line, when that is also the best move. */
function named(fen: string, line: string, text: string): string {
  const [uci, ...rest] = line.split(' ');
  return nameIdeas(text, { move: { fenBefore: fen, uci }, before: scores(fen, line), after: scores(play(fen, uci), rest.join(' ')) });
}

describe('the names of ideas', () => {
  const scandi = 'rnb1kbnr/ppp1pppp/8/3q4/8/8/PPPP1PPP/RNBQKBNR w KQkq - 0 3';

  it('names a tempo only when the piece has to go', () => {
    const text = 'Nc3 attacks the queen on d5.';
    expect(named(scandi, 'b1c3 d5a5', text)).toBe('Nc3 develops with tempo by hitting the queen on d5.');
    expect(named(scandi, 'b1c3 g8f6', text)).toBe(text);
    // The knight goes, and hits the queen in turn
    const back = 'Qg5 attacks the knight on f6.';
    expect(named('6k1/2qb1p2/p3pnp1/1p1pP3/3N2P1/1P2Q1K1/P1B5/8 w - - 0 41', 'e3g5 f6h7', back)).toBe(back);
  });

  it('sees a queen that faces a queen as a trade', () => {
    const text = 'Qf3 attacks the queen on f6.';
    expect(named('4k3/pp6/5q2/8/8/8/PP4P1/3QK3 w - - 0 30', 'd1f3 f6e7', text)).toBe(text);
  });

  it('kicks a piece with a pawn', () => {
    const fen = 'rnbqk2r/pppp1ppp/5n2/4p3/1b2P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 4 4';
    expect(named(fen, 'a2a3 b4a5', 'a3 attacks the bishop on b4.')).toBe('a3 kicks the bishop on b4.');
    expect(named(fen, 'a2a3 b8c6', 'a3 attacks the bishop on b4.')).toBe('a3 attacks the bishop on b4.');
  });

  it('calls a piece hanging when nothing protects it, and not in a trade', () => {
    expect(named('4k3/8/8/3r4/8/8/8/3RK3 w - - 0 1', 'd1d5 e8e7', 'Rxd5 takes the rook on d5.')).toBe('Rxd5 picks up the hanging rook on d5.');
    expect(named('4k3/8/4p3/3r4/8/8/8/3RK3 w - - 0 1', 'd1d5 e6d5', 'Rxd5 takes the rook on d5.')).toBe('Rxd5 takes the rook on d5.');
    const trade = '3rk3/8/8/3R4/8/8/8/3RK3 b - - 0 1';
    expect(named(trade, 'd8d5 d1d5', 'Rxd5 takes the rook on d5, and White takes back with Rxd5.')).toBe('Rxd5 takes the rook on d5, and White takes back with Rxd5.');
    expect(named('4k3/8/8/3r4/8/8/8/3RK3 w - - 0 1', 'd1d5 e8e7', 'Rxd5 takes the rook on d5, so material is even again.')).toContain('takes the rook');
  });

  it('calls a pawn move a storm only when it is one', () => {
    const text = 'g4 pushes a pawn towards the black king.';
    expect(named('r1bq1rk1/ppp2ppp/2np1n2/8/8/2NQ1N2/PPP2PPP/2KR1B1R w - - 0 12', 'g2g4 a7a5', text)).toBe('g4 starts a pawn storm against the black king.');
    expect(named('r1bq1rk1/ppp2ppp/2np1n2/8/8/2NQ1N2/PPP2PPP/R4RK1 w - - 0 12', 'g2g4 a7a5', text)).toBe(text);
  });

  it('activates a king only without queens and out of check', () => {
    const text = 'Ke2 brings the king towards the centre.';
    expect(named('4k3/pp6/8/8/8/8/PP6/4K3 w - - 0 40', 'e1e2 e8e7', text)).toBe('Ke2 activates the king.');
    expect(named('4k3/pp2r3/8/8/8/8/PP6/3K4 w - - 0 40', 'd1d2 e8d8', 'Kd2 brings the king towards the centre.')).toBe('Kd2 activates the king.');
    expect(named('3qk3/pp6/8/8/8/8/PP6/3QK3 w - - 0 40', 'e1e2 d8d1', text)).toBe(text);
  });

  it('mends the pawn break that the model breaks down', () => {
    const notes = 'The best move is c5, which hits the pawn on d4 with a pawn break.';
    expect(mendCoachText('Black can play c5 to break down that d4 pawn.', notes)).toBe('Black can play c5 to hit that d4 pawn with a pawn break.');
    expect(mendCoachText('Black can play c5, breaking away from d4.', notes)).toBe('Black can play c5, hitting d4 with a pawn break.');
    expect(mendCoachText('Black can play c5 to break down that e5 pawn.', notes)).toBe('Black can play c5 to break down that e5 pawn.');
    expect(mendCoachText('c5 would have broken down on d4.', notes)).toBe('c5 would have hit d4 with a pawn break.');
    expect(mendCoachText('The best reply is c5 to break away with a pawn.', notes)).toBe('The best reply is c5 to hit d4 with a pawn break.');
    expect(mendCoachText('Black can play c5 to break down that d4 pawn.')).toBe('Black can play c5 to break down that d4 pawn.');
  });
});

describe('the sentences around an explanation', () => {
  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const after = (...moves: string[]): string => moves.reduce(play, START);
  const frame = (fen: string, uci: string, best = uci, rest: Partial<Parameters<typeof frameOf>[0]> = {}): Frame =>
    frameOf({ isPosition: false, move: { fenBefore: fen, fenAfter: play(fen, uci), uci }, verdict: 'Good', before: scores(fen, best), after: scores(play(fen, uci), 'a7a6'), source: 'A short text.', ...rest });

  it.each([
    [['e2e4', 'c7c5'], 'the Sicilian Defense'],
    [['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5'], 'the Ruy Lopez'],
    [['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'a7a6'], 'the Najdorf Variation of the Sicilian Defense'],
    [['d2d4', 'd7d5', 'c1f4'], 'the Accelerated London System'],
    [['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'b2b4'], 'the Evans Gambit'],
    [['e2e4', 'e7e5', 'g1f3', 'g8f6'], "Petrov's Defense"],
  ])('knows the opening after %s', (moves, name) => {
    expect(openingAt(after(...moves))?.name).toBe(name);
  });

  it('names a new opening once, and the one of the best move', () => {
    const fen = after('e2e4', 'e7e5', 'g1f3', 'b8c6');
    expect(frame(fen, 'f1b5').start).toBe('This is the Ruy Lopez.');
    expect(frame(fen, 'f1b5', 'f1b5', { told: new Set(['the Ruy Lopez']) })).toEqual({});
    expect(frame(START, 'a2a3', 'c2c4').end).toBe('c4 would be the English Opening.');
  });

  const calm = { source: 'Kb1 is a reasonable move.' };
  const opposite = 'r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/2KR1B1R w - - 3 10';

  it('tells the plan when both moves are quiet', () => {
    expect(frame(opposite, 'c1b1', 'g2g4', calm)).toMatchObject({ topic: 'oppositeCastling' });
    expect(frame(opposite, 'c1b1', 'd4c6', calm)).toEqual({});
    expect(frame(opposite, 'c1b1', 'g2g4', { source: 'Kb1 loses a knight.' })).toEqual({});
    expect(frame(opposite, 'c1b1', 'g2g4', { ...calm, verdict: 'Blunder' })).toEqual({});
    expect(frame(opposite, 'c1b1', 'g2g4', { source: 'word '.repeat(40) })).toEqual({});
    expect(frame(opposite, 'c1b1', 'g2g4', { ...calm, told: new Set(['oppositeCastling']) }).topic).not.toBe('oppositeCastling');
  });

  it.each([
    ['r1bq1rk1/pp1nbppp/4pn2/8/3P4/2N2N2/PP2BPPP/R1BQ1RK1 w - - 0 12', 'a2a3', 'isolatedQueenPawn'],
    ['8/4kp2/6p1/P7/8/6P1/5PK1/8 w - - 0 40', 'g2f3', 'outsidePasser'],
    ['8/5pk1/6p1/4p3/8/4P1P1/5PK1/8 w - - 0 40', 'g2f3', 'pawnEndgame'],
    ['3r2k1/5ppp/4p3/8/8/4P3/5PPP/3R2K1 w - - 0 40', 'h2h3', 'rookEndgame'],
    ['6k1/5ppp/4p3/3b4/8/4P3/3B1PPP/6K1 w - - 0 40', 'h2h3', 'oppositeBishopsEnd'],
  ])('finds the plan in %s', (fen, uci, topic) => {
    expect(frame(fen, uci, uci, calm).topic).toBe(topic);
  });

  it('sees a zwischenzug before White takes back, and not when White is in check', () => {
    const fen = 'rnbqk2r/ppp1ppbp/3p1np1/8/2B1P1P1/2N4P/PPPP1P2/R1BQK1NR b KQkq - 0 5';
    const line = 'f6e4 c4f7 e8f7 c3e4 d6d5';
    const ask = (moves: string, reply = 'Bxf7+') => frame(fen, 'f6e4', moves, { isPosition: true, before: scores(fen, moves), source: `The best move is Nxe4. White's best reply is ${reply}.` });
    expect(ask(line).end).toBe('Bxf7+ is a zwischenzug: White takes back on e4 a move later.');
    expect(ask('f6e4 c3e4 d6d5', 'Nxe4').end).toBeUndefined();
    expect(ask(line, 'Nxe4').end).toBeUndefined();
  });

  it('calls a centre locked only when no pawn can take in it', () => {
    const fen = (black: string) => `r1bq1rk1/pp2${black}/2n1p3/2ppP3/3P4/2P2N2/PP1Q1PPP/R3KB1R w KQ - 0 12`;
    expect(frame(fen('bppp'), 'h2h3', 'h2h3', calm).topic).not.toBe('chain');
    expect(frame(fen('bppp').replace('2ppP3', '3pP3'), 'h2h3', 'h2h3', calm).topic).toBe('chain');
  });

  it('leaves no holes in a sentence', () => {
    expect(frame('r1bq1rk1/pp1nbppp/4pn2/8/3P4/2N2N2/PP2BPPP/R1BQ1RK1 w - - 0 12', 'a2a3', 'a2a3', calm).end).toMatch(/^[^{}]*\bd4\b[^{}]*\.$/);
  });

  it('goes around the first part of a text, and off again', () => {
    const around = { start: 'This is the Ruy Lopez.', end: 'Nf6 would be the Berlin.' };
    const text = 'Bb5 develops the bishop.\n\nThen Black castles.';
    expect(addFrame(text, around)).toBe('This is the Ruy Lopez. Bb5 develops the bishop. Nf6 would be the Berlin.\n\nThen Black castles.');
    expect(dropFrame(addFrame(text, around), around)).toBe(text);
    expect(dropFrame(text, undefined)).toBe(text);
  });
});
