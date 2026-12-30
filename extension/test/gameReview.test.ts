import { describe, expect, it } from 'vitest';
import { chanceLoss, finishedEval, formatLine, gameAccuracy, type GamePly, inGameOrder, isBorderline, judgeMove, keyMoments, replayGame, reviewSides, whiteChanceAfter } from '../src/core/gameReview.js';
import type { EngineEval, EngineScore } from '../src/types.js';

const SCHOLARS_MATE = 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#'.split(' ');
const cp = (fen: string, value: number, moves: string[] = []): EngineEval => ({ fen, pvs: [{ moves, score: { type: 'cp', value } }] });
/** Scores are White's, one per position. */
const judgeAll = (plies: GamePly[], scores: number[]) =>
  plies.map((p, i) => judgeMove(p, cp(p.fenBefore, scores[i]), finishedEval(p.fenAfter) ?? cp(p.fenAfter, scores[i + 1])));

describe('replayGame', () => {
  it('gives every position and the UCI of each move', () => {
    const plies = replayGame(SCHOLARS_MATE)!;
    expect(plies.map((p) => p.uci)).toEqual(['e2e4', 'e7e5', 'd1h5', 'b8c6', 'f1c4', 'g8f6', 'h5f7']);
    expect(plies[3]).toMatchObject({ ply: 4, color: 'black', san: 'Nc6' });
    expect(plies[4].fenBefore).toBe(plies[3].fenAfter);
  });

  it('accepts annotations and castling with zeros', () => {
    expect(replayGame(['e4', 'e5', 'Nf3!?', 'Nc6', 'Bb5', 'a6?!', '0-0'])!.pop()!.san).toBe('O-O');
  });

  it('starts from another position, also with Black to move', () => {
    const plies = replayGame(['Kd7', 'Kf1'], '4k3/8/8/8/8/8/4P3/4K3 b - - 0 1')!;
    expect(plies.map((p) => p.color)).toEqual(['black', 'white']);
  });

  it('refuses a game with a move that does not fit', () => {
    expect(replayGame(['e4', 'e5', 'Ke3'])).toBeNull();
    expect(replayGame(['e4'], 'no position')).toBeNull();
  });
});

describe('finishedEval', () => {
  it('knows checkmate and stalemate without the engine', () => {
    expect(finishedEval(replayGame(SCHOLARS_MATE)!.pop()!.fenAfter)!.pvs[0].score).toEqual({ type: 'mate', value: 0 });
    expect(finishedEval('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')!.pvs[0].score).toEqual({ type: 'cp', value: 0 });
    expect(finishedEval('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1')).toBeNull();
  });
});

describe('the review of a game', () => {
  // 3... Nf6 allows mate in one
  const moves = judgeAll(replayGame(SCHOLARS_MATE)!, [30, 30, 30, -20, 20, 10, 10000]);

  it('gives the mating move a full win chance for its side', () => {
    expect(whiteChanceAfter(moves[6])).toBe(100);
    expect(chanceLoss(moves[6])).toBe(0);
  });

  it('finds the blunder as the only moment', () => {
    expect(keyMoments(moves, 'black').map((m) => m.san)).toEqual(['Nf6']);
    expect(keyMoments(moves, 'white')).toEqual([]);
    expect(reviewSides(moves)).toMatchObject({ white: { blunders: 0 }, black: { blunders: 1, mistakes: 0 } });
  });

  it('puts the most expensive mistake first', () => {
    const plies = replayGame('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6'.split(' '))!;
    // White loses 60, 400 and 130 centipawns with moves 1, 2 and 4. The first one is an opening move
    const reviewed = judgeAll(plies, [0, -60, -60, -460, 0, 0, 0, -130, -130]);
    expect(keyMoments(reviewed, 'white').map((m) => m.san)).toEqual(['Nf3', 'Ba4']);
    expect(inGameOrder(keyMoments(reviewed, 'white')).map((m) => m.san)).toEqual(['Nf3', 'Ba4']);
  });

  it('does not blame a small loss in the opening or in a won game', () => {
    const plies = replayGame('e4 c6 d4 d5'.split(' '))!;
    expect(keyMoments(judgeAll(plies, [30, 30, 110, 110, 110]), 'black')).toEqual([]);
    expect(keyMoments(judgeAll(plies, [30, 30, 400, 400, 400]), 'black').map((m) => m.san)).toEqual(['c6']);
    const inaccuracy = { ...judgeAll(plies, [30, 30, 30, 30, 30])[0], tone: 'inaccuracy' as const, chanceBefore: 99, fenBefore: '4k3/8/8/8/8/8/8/R3K1N1 w - - 0 30' };
    expect(keyMoments([{ ...inaccuracy, chanceAfter: 92 }], 'white')).toEqual([]);
    expect(keyMoments([{ ...inaccuracy, chanceAfter: 85 }], 'white')).toHaveLength(1);
  });
});

describe('a missed mate', () => {
  // 2. g4 allows 2... Qh4#
  const [, , , miss] = replayGame('f3 e5 g4 Nc6'.split(' '))!;
  const scores = (fen: string, score: EngineScore, move: string): EngineEval => ({ fen, source: 'local', pvs: [{ moves: [move], score }] });
  const judge = (before: EngineScore, after: EngineScore) => judgeMove(miss, scores(miss.fenBefore, before, 'd8h4'), scores(miss.fenAfter, after, 'h2h3'));

  it('is never a good move, also when the side still wins', () => {
    const move = judge({ type: 'mate', value: -1 }, { type: 'cp', value: -1500 });
    expect(move).toMatchObject({ verdict: 'Inaccuracy', missesMate: true });
    expect(keyMoments([move], 'black')).toHaveLength(1);
  });

  it('does not count when the mate is long, or only comes later', () => {
    expect(judge({ type: 'mate', value: -6 }, { type: 'cp', value: -1500 })).toMatchObject({ verdict: 'Good', missesMate: false });
    expect(judge({ type: 'mate', value: -1 }, { type: 'mate', value: -2 })).toMatchObject({ verdict: 'Good', missesMate: false });
  });
});

describe('gameAccuracy', () => {
  const move = (color: 'white' | 'black', chanceBefore: number, chanceAfter: number) => ({ color, chanceBefore, chanceAfter });

  it('is 100 for a side that loses nothing', () => {
    const { white, black } = gameAccuracy([move('white', 50, 50), move('black', 50, 40), move('white', 60, 60), move('black', 40, 30)]);
    expect(white).toBe(100);
    expect(black).toBeLessThan(90);
  });

  it('counts a move with its own loss, also when the move before it ended on another score', () => {
    // The position between the moves got 50 in the first search and 62 in the second one
    expect(gameAccuracy([move('white', 50, 50), move('black', 38, 38)])).toEqual({ white: 100, black: 100 });
  });

  it('has no number for a side without a move', () => {
    expect(gameAccuracy([])).toEqual({ white: null, black: null });
  });
});

describe('formatLine', () => {
  it('numbers the moves from the position', () => {
    expect(formatLine('4k3/8/8/8/8/8/4P3/4K3 w - - 0 16', ['e4', 'Kd7', 'e5'])).toBe('16. e4 Kd7 17. e5');
    expect(formatLine('4k3/8/8/8/8/8/4P3/4K3 b - - 0 16', ['Kd7', 'e4'])).toBe('16... Kd7 17. e4');
  });

  it('knows which verdicts another search could change', () => {
    const lose = (loss: number) => ({ ...judgeAll(replayGame(['e4'])!, [0, 0])[0], chanceBefore: 50, chanceAfter: 50 - loss });
    expect([3, 4, 6, 7, 9, 11, 15, 19, 21, 25].filter((loss) => isBorderline(lose(loss)))).toEqual([4, 6, 9, 11, 19, 21]);
  });
});
