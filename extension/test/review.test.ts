// @vitest-environment jsdom
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardPageState, EngineEval } from '../src/types.js';

const mocks = vi.hoisted(() => ({
  followPage: () => {},
  refreshAccess: vi.fn(async () => true),
  runExplanation: vi.fn(async () => {}),
  showMistake: vi.fn(),
  clearBoardHighlight: vi.fn(),
  highlightBoard: vi.fn(),
  navigateBoardMove: vi.fn(),
  evaluate: vi.fn(),
  cache: new Map<string, unknown>(),
  helpers: [] as { evaluate: unknown; terminate: unknown }[],
  reviewedScores: (_ctx: unknown): unknown => null,
}));

vi.mock('../src/sidepanel/explain.js', () => ({
  onPageStateChange: (f: () => void) => {
    mocks.followPage = f;
  },
  refreshAccess: mocks.refreshAccess,
  runExplanation: mocks.runExplanation,
  showMistake: mocks.showMistake,
}));
vi.mock('../src/sidepanel/board.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/sidepanel/board.js')>()),
  navigateBoardMove: mocks.navigateBoardMove,
  clearBoardHighlight: mocks.clearBoardHighlight,
  highlightBoard: mocks.highlightBoard,
}));
vi.mock('../src/sidepanel/evaluation.js', () => ({
  deriveEvalAfterFromPv: () => null,
  stockfish: {
    createHelpers: () => mocks.helpers,
    evaluate: mocks.evaluate,
    getCached: (fen: string, o: { multiPv: number }) => mocks.cache.get(`${fen}|${o.multiPv}`) ?? null,
    seedCache: (fen: string, scores: unknown, o: { multiPv: number }) => mocks.cache.set(`${fen}|${o.multiPv}`, scores),
  },
  useReviewedScores: (source: (ctx: unknown) => unknown) => {
    mocks.reviewedScores = source;
  },
  scheduleLocalPreEval: () => {},
  cancelLocalPreEval: () => {},
}));

// 3... Nf6 allows mate. Every other position is equal.
const MOVES = 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#'.split(' ');
const MATE_THREAT = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
const page = (over: Partial<BoardPageState> = {}): BoardPageState =>
  ({ isAllowed: true, moves: MOVES, whitePlayer: 'Anna <b>', blackPlayer: 'Bob', orientation: 'black', variant: 'standard', ...over }) as BoardPageState;
const scoreOf = (fen: string): EngineEval => ({
  fen,
  pvs: [{ moves: [], score: fen.split(' ')[0] === MATE_THREAT.split(' ')[0] ? { type: 'mate', value: 1 } : { type: 'cp', value: 20 } }],
});

const { VERIFYING_GAME_MESSAGE } = await import('../src/lock.js');
const { listenToReview } = await import('../src/sidepanel/review.js');
const { panel } = await import('../src/sidepanel/state.js');
const { refreshElements } = await import('../src/sidepanel/elements.js');
const { renderEngineIntelligence } = await import('../src/sidepanel/view.js');
const { renderReview } = await import('../src/sidepanel/reviewView.js');
const { replayGame } = await import('../src/core/gameReview.js');

const $ = (id: string) => document.getElementById(id)!;
const isShown = (id: string) => $(id).style.display !== 'none';
const moments = () => [...document.querySelectorAll<HTMLElement>('.review-moment')];
/** Puts a page and one of its moves in the panel. */
function visit(state: BoardPageState | null, ply = 0): void {
  panel.currentPageState = state;
  const move = state?.moves && replayGame(state.moves)?.[ply - 1];
  panel.currentMoveCtx = (move ? { fenBefore: move.fenBefore, fenAfter: move.fenAfter, moveUci: move.uci, moveSan: move.san } : null) as never;
  mocks.followPage();
}
const isDone = () => $('btn-review-white').textContent!.includes('accuracy');
async function review(): Promise<void> {
  $('btn-review-start').click();
  await vi.waitFor(() => expect(isDone()).toBe(true), 3000);
}

beforeEach(() => {
  document.documentElement.innerHTML = fs.readFileSync(path.resolve(__dirname, '../sidepanel.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  refreshElements();
  ($('btn-explain-move') as HTMLButtonElement).disabled = false;
  vi.clearAllMocks();
  mocks.refreshAccess.mockImplementation(async () => true);
  mocks.cache.clear();
  mocks.helpers = [];
  mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
    mocks.cache.set(`${fen}|${o.multiPv}`, scoreOf(fen));
    return scoreOf(fen);
  });
  Object.assign(panel, { isGenerating: false, isWarmingModel: false, modelMissing: false, isDownloadingModel: false });
  listenToReview();
});

describe('when the review is there', () => {
  it('offers it for a finished game', () => {
    visit(page());
    expect(isShown('review-panel')).toBe(true);
    expect(isShown('review-body')).toBe(false);
    expect(mocks.evaluate).not.toHaveBeenCalled();
  });

  it.each([
    ['a locked page', page({ isAllowed: false })],
    ['a game of a few moves', page({ moves: MOVES.slice(0, 4) })],
    ['another variant', page({ variant: 'atomic' })],
    ['moves that do not fit', page({ moves: [...MOVES.slice(0, 5), 'Ke4', 'a3'] })],
    ['no page', null],
  ])('hides it for %s', (_name, state) => {
    visit(page());
    visit(state);
    expect(isShown('review-panel')).toBe(false);
  });

  it('does not start when the page turns out to be a live game', async () => {
    visit(page());
    mocks.refreshAccess.mockImplementation(async () => {
      visit(page({ isAllowed: false }));
      return false;
    });
    $('btn-review-start').click();
    await new Promise((r) => setTimeout(r, 20));
    expect(mocks.evaluate).not.toHaveBeenCalled();
  });
});

describe('a review', () => {
  it('shows the side at the bottom of the board first, with its mistakes', async () => {
    visit(page());
    await review();
    expect($('btn-review-black').getAttribute('aria-pressed')).toBe('true');
    expect(moments().map((m) => m.dataset.ply)).toEqual(['6']);
    expect(moments()[0].textContent).toBe('3... Nf6??allows mate in 1');
    $('btn-review-white').click();
    expect(moments()).toHaveLength(0);
    expect($('review-moments').textContent).toBe('No costly mistakes by White.');
  });

  it('shows player names as text', async () => {
    visit(page());
    await review();
    expect($('btn-review-white').querySelector('.review-side-text')!.textContent).toBe('Anna <b>');
  });

  it('stops the engine and hides everything when the page locks', async () => {
    let signal: AbortSignal | undefined;
    mocks.evaluate.mockImplementation((_fen: string, o: { signal: AbortSignal }) => {
      signal = o.signal;
      return new Promise(() => {});
    });
    visit(page());
    $('btn-review-start').click();
    await vi.waitFor(() => expect(signal).toBeDefined());
    visit(page({ isAllowed: false }));
    expect(signal!.aborted).toBe(true);
    expect(isShown('review-panel')).toBe(false);
  });

  it('goes on by itself when the user comes back to the game', async () => {
    mocks.evaluate.mockImplementationOnce(() => new Promise(() => {}));
    visit(page());
    $('btn-review-start').click();
    await vi.waitFor(() => expect(mocks.evaluate).toHaveBeenCalled());
    visit(null);
    visit(page());
    await vi.waitFor(() => expect($('btn-review-white').textContent).toContain('accuracy'), 3000);
  });

  it('also goes on when the user left before it really started', async () => {
    visit(page());
    $('btn-review-start').click();
    visit(null);
    await new Promise((r) => setTimeout(r, 10));
    visit(page());
    await vi.waitFor(() => expect(isDone()).toBe(true), 3000);
  });

  it('does not go on after Stop', async () => {
    mocks.evaluate.mockImplementation(() => new Promise(() => {}));
    visit(page());
    $('btn-review-start').click();
    await vi.waitFor(() => expect(mocks.evaluate).toHaveBeenCalledTimes(1));
    $('btn-review-stop').click();
    expect(isShown('btn-review-start')).toBe(true);
    visit(null);
    visit(page());
    await new Promise((r) => setTimeout(r, 20));
    expect(mocks.evaluate).toHaveBeenCalledTimes(1);
  });

  it('searches again when something else pushed the search aside', async () => {
    mocks.evaluate.mockImplementationOnce(async (fen: string) => scoreOf(fen)).mockImplementationOnce(async () => {
      throw new Error('preempted');
    });
    visit(page());
    await review();
    expect(moments()).toHaveLength(1);
  });

  it('says so when the engine keeps failing', async () => {
    mocks.evaluate.mockImplementation(async () => {
      throw new Error('no engine');
    });
    visit(page());
    $('btn-review-start').click();
    await vi.waitFor(() => expect($('review-start-note').textContent).toContain('Try again'), 3000);
    expect(isShown('btn-review-start')).toBe(true);
  });

  const makeHelpers = (evaluate: (fen: string, o: { multiPv: number }) => Promise<unknown>) =>
    Array.from({ length: 3 }, () => ({ evaluate: vi.fn(evaluate), terminate: vi.fn() }));

  it('shares the positions between more engines, and ends them afterwards', async () => {
    visit(page());
    await review();
    const alone = [$('review-moments').innerHTML, $('btn-review-white').innerHTML];
    visit(null);
    mocks.cache.clear();
    mocks.evaluate.mockClear();
    const helpers = makeHelpers(async (fen, o) => {
      await new Promise((resolve) => setTimeout(resolve, fen.length % 7));
      mocks.cache.set(`${fen}|${o.multiPv}`, scoreOf(fen));
    });
    mocks.helpers = helpers;
    visit(page({ gameId: 'other001' }));
    $('btn-review-start').click();
    await vi.waitFor(() => expect(helpers[0].terminate).toHaveBeenCalled(), 3000);
    await vi.waitFor(() => expect(isShown('review-progress')).toBe(false), 3000);
    expect([$('review-moments').innerHTML, $('btn-review-white').innerHTML]).toEqual(alone);
    expect(mocks.evaluate).not.toHaveBeenCalled();
    for (const { evaluate, terminate } of helpers) {
      expect(evaluate).toHaveBeenCalled();
      expect(terminate).toHaveBeenCalledOnce();
    }
  });

  it('finishes with the main engine when the others do not start', async () => {
    mocks.helpers = makeHelpers(async () => Promise.reject(new Error('out of memory')));
    visit(page({ gameId: 'other002' }));
    await review();
    expect(moments().length).toBeGreaterThan(0);
  });

  it('keeps the result for the next visit', async () => {
    visit(page());
    await review();
    const searches = mocks.evaluate.mock.calls.length;
    visit(null);
    visit(page());
    expect(moments()).toHaveLength(1);
    expect(mocks.evaluate).toHaveBeenCalledTimes(searches);
  });
});

describe('a jump to a move', () => {
  beforeEach(async () => {
    visit(page());
    await review();
  });

  it('moves the board first and explains when the board is there', () => {
    moments()[0].click();
    expect(mocks.navigateBoardMove).toHaveBeenCalledWith('ply', 6);
    expect(mocks.runExplanation).not.toHaveBeenCalled();
    visit(page(), 5);
    expect(mocks.runExplanation).not.toHaveBeenCalled();
    visit(page(), 6);
    expect(mocks.runExplanation).toHaveBeenCalledExactlyOnceWith('short');
    expect(moments()[0].getAttribute('aria-current')).toBe('true');
  });

  it('explains at once when the board already shows the move', () => {
    visit(page(), 6);
    expect(mocks.runExplanation).not.toHaveBeenCalled();
    moments()[0].click();
    expect(mocks.runExplanation).toHaveBeenCalledOnce();
    expect(mocks.navigateBoardMove).not.toHaveBeenCalled();
  });

  it('explains without a model too', () => {
    panel.modelMissing = true;
    visit(page(), 6);
    moments()[0].click();
    expect(mocks.runExplanation).toHaveBeenCalledOnce();
  });

  it('does not explain when the page locks before the board gets there', () => {
    moments()[0].click();
    visit(page({ isAllowed: false }));
    visit(page(), 6);
    expect(mocks.runExplanation).not.toHaveBeenCalled();
  });
});

describe('the page behind a review', () => {
  it('keeps the review when the user plays on from the last position', async () => {
    visit(page({ moves: MOVES.slice(0, 6) }));
    await review();
    const longer = page({ moves: [...MOVES.slice(0, 6), 'Nc3', 'g6'] });
    visit(longer, 8);
    expect(isDone()).toBe(true);
    expect(isShown('btn-review-start')).toBe(false);
  });

  it('finds the review of a game again after the user played on and left', async () => {
    visit(page({ moves: MOVES.slice(0, 6) }));
    await review();
    visit(null);
    visit(page({ moves: [...MOVES.slice(0, 6), 'Nc3', 'g6'] }), 8);
    expect(isDone()).toBe(true);
    expect(moments()).toHaveLength(1);
  });

  it('offers a new review for a longer line that starts with the same moves', async () => {
    visit(page({ moves: 'e4 e5 Nf3 Nc6 Bb5 a6'.split(' ') }));
    await review();
    visit(page({ moves: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6'.split(' ') }));
    expect(isShown('btn-review-start')).toBe(true);
  });

  it('keeps two games with the same moves apart', async () => {
    visit(page({ gameId: 'aaaaaaaa' }));
    await review();
    visit(page({ gameId: 'bbbbbbbb', whitePlayer: 'Carl' }));
    expect(isShown('btn-review-start')).toBe(true);
  });

  it('follows names and the side of the board until the user chooses a side', async () => {
    visit(page({ whitePlayer: undefined, orientation: undefined }));
    await review();
    expect($('btn-review-white').getAttribute('aria-pressed')).toBe('true');
    visit(page());
    expect($('btn-review-white').textContent).toContain('Anna');
    expect($('btn-review-black').getAttribute('aria-pressed')).toBe('true');
    $('btn-review-white').click();
    visit(page());
    expect($('btn-review-white').getAttribute('aria-pressed')).toBe('true');
  });

  it('says that a player resigned in a winning position', async () => {
    // After 3... Nf6 White can mate
    visit(page({ moves: MOVES.slice(0, 6), resignedBy: 'white' }));
    await review();
    expect($('review-note').textContent).toContain('White resigned while winning (100% win chance).');
    visit(page({ moves: MOVES.slice(0, 6), resignedBy: 'black' }));
    expect($('review-note').textContent).toBe('');
  });
});

describe('one verdict in the whole panel', () => {
  const ctx = (ply = 6) => {
    const move = replayGame(MOVES)![ply - 1];
    return { fenBefore: move.fenBefore, fenAfter: move.fenAfter, moveUci: move.uci, moveSan: move.san };
  };
  const judge = (ply = 6, value = 25) =>
    renderEngineIntelligence(ctx(ply) as never, { ...scoreOf(ctx(ply).fenBefore) }, { fen: ctx(ply).fenAfter, pvs: [{ moves: ['b1c3'], score: { type: 'cp', value } }] });

  it('gives its scores to the rest of the panel, and they do not change any more', async () => {
    visit(page());
    expect(mocks.reviewedScores(ctx())).toBeNull();
    await review();
    expect(mocks.reviewedScores(ctx())).toMatchObject({ after: { pvs: [{ score: { type: 'mate', value: 1 } }] } });
    judge();
    expect(moments()).toHaveLength(1);
    visit(page({ moves: [...MOVES.slice(0, 5), 'g6', 'd3'] }));
    expect(mocks.reviewedScores(ctx())).toBeNull();
  });

  it('keeps the score of an Explain that came during the second look', async () => {
    visit(page());
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      if (o.multiPv === 3) judge();
      mocks.cache.set(`${fen}|${o.multiPv}`, scoreOf(fen));
    });
    await review();
    expect(moments()).toHaveLength(0);
  });

  it('shows a strong reply as what the move allows, with a small board', () => {
    visit(page(), 6);
    const scores = (fen: string, value: number, ...lines: string[]) => ({ fen, pvs: lines.map((line) => ({ moves: line.split(' '), score: { type: 'cp', value } })) }) as EngineEval;
    const show = (reply: string, best = 'g7g6 h5f3') => renderEngineIntelligence(ctx() as never, scores(ctx().fenBefore, 0, best, 'd8e7 b1c3'), scores(ctx().fenAfter, 150, reply));
    // The better move allows the same check
    show('h5e5 f8e7 d2d4', 'b8c6 h5e5');
    expect($('move-reason').textContent).toMatch(/^Better: 3\.\.\. /);
    show('h5e5 f8e7 d2d4 d7d6 e5g3');
    expect($('move-reason').textContent).toBe('Allows: 4. Qxe5+ Be7 5. d4');
    $('move-reason').querySelector('.line-move')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(document.querySelector<HTMLElement>('.line-board')!.hidden).toBe(false);
    show('h5f3 f8e7 d2d3 d7d6 b1c3');
    expect($('move-reason').textContent).toBe('Better: 3... g6 4. Qf3');
  });

  it('shows the better line, but never the played move as the better one', () => {
    visit(page(), 6);
    const after = { fen: ctx().fenAfter, pvs: [{ moves: ['b1c3'], score: { type: 'cp' as const, value: 400 } }] };
    const best = (moves: string[]) => ({ fen: ctx().fenBefore, pvs: [{ moves, score: { type: 'cp' as const, value: 20 } }] });
    renderEngineIntelligence(ctx() as never, best(['g7g6', 'h5f3']), after);
    expect($('move-reason').textContent).toBe('Better: 3... g6 4. Qf3');
    renderEngineIntelligence(ctx() as never, best(['g8f6', 'h5f3']), after);
    expect($('move-reason').hidden).toBe(true);
  });

  it('leaves the inaccuracies out of the list when there are enough mistakes, and starts with two moves', () => {
    const plies = replayGame('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O'.split(' '))!;
    const draw = (tones: string[]) => {
      const moves = plies.map((ply, i) => ({ ...ply, verdict: '', tone: tones[i / 2] ?? 'best', chanceBefore: 60, chanceAfter: tones[i / 2] ? 40 - i : 60, missesMate: false }));
      const model = { status: 'done', length: moves.length, moves, final: null, progress: 1, names: { white: 'W', black: 'B' }, side: 'white', isExpanded: false, scores: new Map(), selectedPly: 0 };
      renderReview(model as never);
      return [moments().map((m) => m.textContent), isShown('btn-review-all') ? $('btn-review-all').textContent : ''];
    };
    expect(draw(['', '', '', '', '', 'inaccuracy', 'mistake', 'inaccuracy'])).toEqual([['6. Re1?!', '7. Bb3?', '8. c3?!'], '']);
    expect(draw(['', '', '', '', 'blunder', 'inaccuracy', 'mistake', 'mistake'])).toEqual([['5. O-O??', '7. Bb3?', '8. c3?'], '']);
    expect(draw(['', '', '', 'mistake', 'blunder', 'inaccuracy', 'mistake', 'mistake'])).toEqual([['7. Bb3?', '8. c3?'], '+2 more']);
  });

  it('starts with what each mistake cost, and folds for the text about one move', () => {
    const plies = replayGame('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O'.split(' '))!;
    const moves = plies.map((ply, i) => ({ ...ply, verdict: '', tone: i % 2 || i < 6 ? 'best' : 'mistake', chanceBefore: 60, chanceAfter: 40 - i, missesMate: false }));
    const model = { status: 'done', length: moves.length, moves, final: null, progress: 1, names: { white: 'W', black: 'B' }, side: 'white', isExpanded: true, scores: new Map(), selectedPly: 0 };
    const draw = (over: object) => {
      renderReview({ ...model, ...over } as never);
      return moments().map((m) => m.textContent);
    };
    expect(draw({})).toHaveLength(5);
    expect(draw({})[0]).toBe('4. Ba4?win chance 60% → 34%');
    expect($('btn-review-all').textContent).toBe('Fewer');
    // The move on the board, and the one after it
    expect(draw({ isExpanded: false, selectedPly: 11 })).toEqual(['6. Re1?', '7. Bb3?']);
    expect(draw({ isExpanded: false, selectedPly: 15 })).toEqual(['7. Bb3?', '8. c3?']);
    expect($('btn-review-all').textContent).toBe('+3 more');
  });

  it('takes a score of Explain for a move that had no second look', async () => {
    visit(page());
    await review();
    expect(mocks.reviewedScores(ctx(4))).toBeNull();
    judge(4, 600);
    expect(moments().map((m) => m.dataset.ply)).toEqual(['4', '6']);
  });

  it('gives every suspicious move its second look, with less time for each when there are many', async () => {
    visit(page());
    await review();
    const second = mocks.evaluate.mock.calls.filter(([, o]) => o.multiPv === 3);
    expect(second.map(([, o]) => o.timeMs)).toEqual([1500]);
  });

  it('also takes one from before the review', async () => {
    visit(page());
    judge();
    await review();
    expect(moments()).toHaveLength(0);
  });

  it('does not replace a move in the list while the rest of the game comes in', async () => {
    const seen = new Set<Element>();
    visit(page());
    const observer = new MutationObserver(() => { for (const m of moments()) seen.add(m); });
    observer.observe($('review-moments'), { childList: true });
    await review();
    observer.disconnect();
    expect(seen.size).toBe(1);
  });
});

describe('practice', () => {
  const BETTER = { uci: 'g7g6', san: 'g6' };
  /** The user plays a move from the position before 3... Nf6. */
  const play = (uci: string, san: string, fenAfter: string) => {
    panel.currentMoveCtx = { fenBefore: replayGame(MOVES)![5].fenBefore, fenAfter, moveUci: uci, moveSan: san } as never;
    mocks.followPage();
  };
  const message = () => $('practice-message').textContent;

  beforeEach(async () => {
    visit(page({ canTryMoves: true }));
    await review();
    $('btn-review-practice').click();
  });

  it('goes to the position before the mistake and shows nothing that gives the answer', () => {
    expect(mocks.navigateBoardMove).toHaveBeenLastCalledWith('ply', 5);
    expect($('practice-question').textContent).toMatch(/Play a better move than 3\.\.\. Nf6\?\?/);
    expect(document.querySelector('.container')!.classList.contains('is-practicing')).toBe(true);
    expect(isShown('review-body')).toBe(false);
    visit(page({ canTryMoves: true }), 5);
    expect(message()).toBe('');
  });

  it('accepts a good move, and is finished after the last one', async () => {
    play(BETTER.uci, BETTER.san, 'r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4');
    await vi.waitFor(() => expect(message()).toContain('3... g6 is a good move'));
    expect(isShown('btn-practice-next')).toBe(true);
    $('btn-practice-next').click();
    expect(message()).toBe('You found a better move in 1 of 1 position.');
    expect(isShown('btn-practice-retry')).toBe(false);
    $('btn-practice-end').click();
    expect(isShown('review-body')).toBe(true);
    expect(document.querySelector('.container')!.classList.contains('is-practicing')).toBe(false);
  });

  it('searches longer before it rejects a move, and keeps the scores of the review', async () => {
    const fenAfter = 'r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4';
    const long: string[] = [];
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number; timeMs?: number }) => {
      const isLong = (o.timeMs ?? 0) > 2000;
      if (isLong) long.push(fen);
      const score = { type: 'cp', value: fen.includes(' w ') && !isLong ? 170 : 20 };
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: [isLong ? 'a7a6' : 'h7h6'], score }] });
    });
    // The first search gives White an advantage after 3... g6, the longer one does not
    play(BETTER.uci, BETTER.san, fenAfter);
    await vi.waitFor(() => expect(message()).toContain('3... g6 is good enough'));
    expect(long).toEqual([replayGame(MOVES)![5].fenBefore, fenAfter]);
    const kept = mocks.cache.get(`${replayGame(MOVES)![5].fenBefore}|3`) as EngineEval;
    expect(kept.pvs[0].moves[0]).toBe('h7h6');
  });

  it('gives Explain the scores that decided about the move', async () => {
    const fenAfter = 'r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4';
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number; timeMs?: number }) => {
      const isLong = (o.timeMs ?? 0) > 2000;
      const score = { type: 'cp', value: fen.includes(' w ') && !isLong ? 170 : 20 };
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: [isLong ? 'a7a6' : 'h7h6'], score }] });
    });
    play(BETTER.uci, BETTER.san, fenAfter);
    await vi.waitFor(() => expect(message()).toContain('good enough'));
    expect(mocks.reviewedScores(panel.currentMoveCtx)).toMatchObject({ before: { pvs: [{ moves: ['a7a6'] }] }, after: { pvs: [{ score: { value: 20 } }] } });
  });

  it('tells after the answer why the mistake was one', async () => {
    mocks.cache.clear();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      const isMate = fen.split(' ')[0] === MATE_THREAT.split(' ')[0];
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [isMate ? { moves: ['h5f7'], score: { type: 'mate', value: 1 } } : { moves: ['g7g6'], score: { type: 'cp', value: 20 } }] });
    });
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect($('practice-lines').textContent).toContain('3... Nf6 allows mate in 1: 4. Qxf7#'));
    expect(message()).toBe('Best move:');
  });

  it('names the found move as the best one when the deciding search puts it first', async () => {
    const fenAfter = 'r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4';
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number; timeMs?: number }) => {
      const isLong = (o.timeMs ?? 0) > 2000;
      const score = { type: 'cp', value: fen.includes(' w ') && !isLong ? 170 : 20 };
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: [isLong ? 'g7g6' : 'h7h6'], score }] });
    });
    play(BETTER.uci, BETTER.san, fenAfter);
    await vi.waitFor(() => expect(message()).toBe('3... g6 is the best move.'));
    // Another try starts from the scores of the review again
    expect((mocks.cache.get(`${fenAfter}|1`) as EngineEval).pvs[0].score.value).toBe(170);
  });

  it('counts a move that was found after a wrong try, but not as a first try', async () => {
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      if (fen.includes('/p1n5/')) mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['h5f7'], score: { type: 'mate', value: 1 } }] });
      else mocks.cache.set(`${fen}|${o.multiPv}`, scoreOf(fen));
    });
    play('a7a6', 'a6', 'r1bqkbnr/1ppp1ppp/p1n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4');
    await vi.waitFor(() => expect(message()).toContain('allows mate'));
    $('btn-practice-retry').click();
    play(BETTER.uci, BETTER.san, 'r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4');
    await vi.waitFor(() => expect(message()).toContain('is a good move'));
    $('btn-practice-explain').click();
    $('btn-practice-next').click();
    expect(message()).toBe('You found a better move in 1 of 1 position, 0 on the first try.');
    // The explanation of the last mistake is gone
    expect(document.querySelector('.container')!.classList.contains('is-practicing')).toBe(true);
  });

  it('explains the move that the user found, but the mistake after the answer', async () => {
    play(BETTER.uci, BETTER.san, 'r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4');
    await vi.waitFor(() => expect(message()).toContain('3... g6 is a good move'));
    mocks.navigateBoardMove.mockClear();
    panel.hasMoveSelected = true;
    $('btn-practice-explain').click();
    expect(mocks.runExplanation).toHaveBeenCalledWith('short');
    expect(mocks.navigateBoardMove).not.toHaveBeenCalled();
  });

  it('explains the mistake after the answer, also when the board still shows a failed try', async () => {
    play('a7a6', 'a6', 'r1bqkbnr/1ppp1ppp/p1n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4');
    await vi.waitFor(() => expect(message()).not.toContain('Checking'));
    mocks.cache.clear();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['g7g6'], score: { type: 'cp', value: 20 } }] });
    });
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect(message()).toBe('Best move:'));
    mocks.navigateBoardMove.mockClear();
    $('btn-practice-explain').click();
    expect(mocks.navigateBoardMove).toHaveBeenCalledWith('ply', 6);
  });

  it('shows a small board for a move of the line, with the pointer and with the arrow keys', async () => {
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      if (fen.includes('/p1n5/')) mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['h5f7'], score: { type: 'mate', value: 1 } }] });
    });
    play('a7a6', 'a6', 'r1bqkbnr/1ppp1ppp/p1n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4');
    const move = await vi.waitFor(() => {
      const found = $('practice-lines').querySelector<HTMLElement>('.line-move');
      expect(found?.textContent).toBe('Qxf7#');
      return found!;
    });
    const board = () => document.querySelector<HTMLElement>('.line-board');
    expect(board()).toBeNull();
    move.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(board()!.hidden).toBe(false);
    expect(board()!.querySelectorAll('img')).toHaveLength(31);
    // Black is at the bottom, so f7 is in the third column and the second row from below
    expect(board()!.querySelector('img[src$="wQ.svg"]')!.getAttribute('style')).toBe('transform:translate(200%,600%)');
    $('practice-lines').dispatchEvent(new MouseEvent('mouseleave'));
    expect(board()!.hidden).toBe(true);
    const press = (key: string) => $('practice-lines').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    $('practice-lines').focus();
    press('ArrowRight');
    expect(board()!.hidden).toBe(false);
    press('Escape');
    expect(board()!.hidden).toBe(true);
    press('ArrowRight');
    $('practice-lines').blur();
    expect(board()!.hidden).toBe(true);
    // A new text takes the board away too
    move.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    $('practice-lines').innerHTML = '';
    await vi.waitFor(() => expect(board()!.hidden).toBe(true));
  });

  it('brings back the moves that the user did not solve', async () => {
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['g7g6'], score: { type: 'cp', value: 20 } }] });
    });
    mocks.cache.clear();
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect(message()).toBe('Best move:'));
    $('btn-practice-next').click();
    expect(message()).toBe('You found a better move in 0 of 1 position.');
    $('btn-practice-retry').click();
    expect($('practice-question').textContent).toMatch(/3\.\.\. Nf6/);
    expect($('practice-step').textContent).toBe('Mistake 1 of 1');
    expect($('btn-practice-retry').textContent).toBe('Try again');
  });

  it('refuses the move from the game, and another blunder', async () => {
    $('btn-practice-hint').focus();
    visit(page({ canTryMoves: true }), 6);
    expect(message()).toContain('was the game move');
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      if (fen.includes('/p1n5/')) mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['h5f7'], score: { type: 'mate', value: 1 } }] });
    });
    play('a7a6', 'a6', 'r1bqkbnr/1ppp1ppp/p1n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4');
    await vi.waitFor(() => expect(message()).toBe('3... a6 allows mate in 1.'));
    expect($('practice-lines').textContent).toContain('4. Qxf7#');
    expect(isShown('btn-practice-next')).toBe(false);
    expect(document.activeElement).toBe($('btn-practice-retry'));
  });

  /** Stockfish wants 3... g6, and gives `score` for the position after any other move. */
  const wants = (before: object, score: object) =>
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      const isQuestion = fen === replayGame(MOVES)![5].fenBefore;
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [isQuestion ? { moves: ['g7g6', 'h5f3'], score: before } : { moves: ['h5f3'], score }] });
    });

  it('accepts the first choice of Stockfish, also when a second search likes it less', async () => {
    mocks.cache.clear();
    wants({ type: 'cp', value: 0 }, { type: 'cp', value: 300 });
    play(BETTER.uci, BETTER.san, 'r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4');
    await vi.waitFor(() => expect(message()).toBe('3... g6 is the best move.'));
  });

  it('refuses a good move that misses a short mate, without the answer', async () => {
    mocks.cache.clear();
    wants({ type: 'mate', value: -1 }, { type: 'cp', value: -900 });
    play('a7a6', 'a6', 'r1bqkbnr/1ppp1ppp/p1n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4');
    await vi.waitFor(() => expect(message()).toBe('3... a6 is better, but not good enough. White replies:'));
    expect($('practice-lines').textContent).toBe('4. Qf3');
    expect(isShown('btn-practice-next')).toBe(false);
  });

  it('draws the answer only when the board is back at the question', async () => {
    visit(page({ canTryMoves: true }), 6);
    mocks.cache.clear();
    wants({ type: 'cp', value: 0 }, { type: 'mate', value: 1 });
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect($('practice-lines').textContent).toContain('3... g6'));
    expect(mocks.highlightBoard).not.toHaveBeenCalled();
    visit(page({ canTryMoves: true }), 5);
    expect(mocks.highlightBoard).toHaveBeenLastCalledWith({ arrows: [expect.objectContaining({ from: 'g7', to: 'g6' })] });
  });

  it('first hints at what it is about, then at the piece', async () => {
    visit(page({ canTryMoves: true }), 5);
    mocks.cache.clear();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      const pv = fen.includes(' w ') ? { moves: ['h5f7'], score: { type: 'mate', value: 1 } } : { moves: ['g7g6', 'h5f3', 'g8f6', 'b1c3', 'a7a6'], score: { type: 'cp', value: 20 } };
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [pv] });
    });
    $('btn-practice-hint').click();
    await vi.waitFor(() => expect(message()).toBe('Hint: 3... Nf6 allows mate in 1.'));
    expect(isShown('btn-practice-hint')).toBe(true);
    $('btn-practice-hint').click();
    await vi.waitFor(() => expect(message()).toBe('Hint: move the pawn on g7.'));
    expect(isShown('btn-practice-hint')).toBe(false);
  });

  it('keeps the keyboard focus on a button that is there', async () => {
    $('btn-practice-answer').focus();
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect(isShown('btn-practice-next')).toBe(false), 100).catch(() => {});
    await vi.waitFor(() => expect($('practice-message').textContent).toMatch(/[Bb]est move:|could not/));
    expect((document.activeElement as HTMLElement).closest('#review-practice')).not.toBeNull();
    expect((document.activeElement as HTMLElement).style.display).not.toBe('none');
  });

  it('ends when the page locks', () => {
    visit(page({ isAllowed: false }));
    expect(isShown('review-panel')).toBe(false);
    expect(panel.isPracticing).toBe(false);
    visit(page({ canTryMoves: true }));
    expect(isShown('review-practice')).toBe(false);
    expect(isShown('review-body')).toBe(true);
  });

  it('asks for the analysis board on a Chess960 page where the pieces do not move', () => {
    $('btn-practice-end').click();
    visit(page({ canTryMoves: false, variant: 'chess960' }));
    $('btn-review-practice').click();
    expect(isShown('review-practice')).toBe(false);
    expect($('review-note').textContent).toContain('analysis board');
  });
});

describe('the threat behind a mistake', () => {
  it('is in the review when the scores alone show no reason', async () => {
    // 3... Nf6 is only a little worse here. When Black skips the next turn, White mates.
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      const [board, turn, , , , move] = fen.split(' ');
      const isAfter = board === MATE_THREAT.split(' ')[0];
      const line = (moves: string[], value: number, type = 'cp') => mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves, score: { type, value } }] });
      if (isAfter && turn === 'w') return line(['b1c3', 'a7a6', 'a2a3', 'a6a5', 'a3a4'], 200);
      if (board.includes('2N5') && turn === 'w' && move === '4') return line(['h5f7'], 1, 'mate');
      return line(turn === 'w' ? ['a2a3', 'a7a6', 'b2b3', 'b7b6', 'c2c3'] : ['g7g6', 'h5f3', 'g8f6', 'b1c3', 'a7a6'], 20);
    });
    visit(page());
    await review();
    visit(page(), 6);
    const [mistake] = replayGame(MOVES)!.slice(5);
    const cached = (fen: string, multiPv: number) => mocks.cache.get(`${fen}|${multiPv}`) as EngineEval;
    renderEngineIntelligence(panel.currentMoveCtx!, cached(mistake.fenBefore, 3), cached(mistake.fenAfter, 1));
    expect($('move-reason').textContent).toBe('Allows a mate threat: 4. Nc3, then Qxf7#');
  });
});

describe('a saved review', () => {
  it('is back when the panel opens again', async () => {
    let stored: Record<string, unknown> = {};
    const session = { get: vi.fn(async () => structuredClone(stored)), set: vi.fn(async (o: object) => { stored = { ...stored, ...structuredClone(o) }; }) };
    vi.stubGlobal('chrome', { storage: { local: session } });
    try {
      visit(page());
      await review();
      await vi.waitFor(() => expect(session.set).toHaveBeenCalled());
      mocks.evaluate.mockClear();
      mocks.cache.clear();
      listenToReview();
      visit(page());
      await vi.waitFor(() => expect(isDone()).toBe(true));
      expect(moments()).toHaveLength(1);
      expect(mocks.evaluate).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('old mistakes', () => {
  const OLD = { ...replayGame(MOVES)![5], verdict: 'Blunder', tone: 'blunder', chanceBefore: 50, chanceAfter: 0, missesMate: false };
  const GOOD = 'r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4';
  let stored: Record<string, any>;
  const tabs = { update: vi.fn(async () => {}), create: vi.fn(async () => ({ id: 9 })), get: vi.fn(async (): Promise<{ url?: string }> => ({})) };
  const message = () => $('practice-message').textContent;
  const empty = (over: Partial<BoardPageState> = {}) => page({ moves: [], pageType: 'analysis', canTryMoves: true, ...over });
  const listeners: ((changes: object) => void)[] = [];
  /** The analysis board of the old mistake, with or without a move on it. */
  const board = (move?: { uci: string; san: string; fenAfter: string }) => {
    panel.currentPageState = empty({ initialFen: OLD.fenBefore, moves: move ? [move.san] : [] });
    panel.currentMoveCtx = { fenBefore: OLD.fenBefore, ...(move && { fenAfter: move.fenAfter, moveUci: move.uci, moveSan: move.san }) } as never;
    mocks.followPage();
  };

  beforeEach(async () => {
    stored = { second_old_mistakes: [{ move: OLD, step: 0, due: 1 }] };
    listeners.length = 0;
    const local = {
      get: async () => structuredClone(stored),
      set: async (o: object) => {
        Object.assign(stored, structuredClone(o));
        for (const listener of listeners) listener(Object.fromEntries(Object.entries(o).map(([key, newValue]) => [key, { newValue }])));
      },
      remove: async (key: string) => {
        delete stored[key];
        for (const listener of listeners) listener({ [key]: {} });
      },
    };
    vi.stubGlobal('chrome', { storage: { local, onChanged: { addListener: (f: (changes: object) => void) => void listeners.push(f) } }, tabs });
    for (const call of Object.values(tabs)) call.mockClear();
    panel.activeTabId = 3;
    listenToReview();
    visit(empty());
    await vi.waitFor(() => expect(isShown('btn-old-mistakes')).toBe(true));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('offers them only without a game, and never on a locked page', () => {
    expect($('btn-old-mistakes').textContent).toBe('Practice past mistakes (1)');
    expect(isShown('review-panel')).toBe(true);
    expect(isShown('btn-review-start')).toBe(false);
    visit(page());
    expect(isShown('btn-review-start')).toBe(true);
    expect(isShown('btn-old-mistakes')).toBe(false);
    visit(empty({ isAllowed: false }));
    expect(isShown('review-panel')).toBe(false);
  });

  it('opens the position in this tab, asks when it is there, and plans the next time', async () => {
    $('btn-old-mistakes').click();
    expect(tabs.update).toHaveBeenCalledWith(3, { url: `https://lichess.org/analysis/standard/${OLD.fenBefore.replaceAll(' ', '_')}?color=black`, active: true });
    expect(message()).toBe('Opening the position...');
    // The page is on its way
    visit(null);
    expect(isShown('review-panel')).toBe(false);
    board();
    expect(message()).toBe('');
    expect(isShown('btn-practice-hint')).toBe(true);
    board({ uci: 'g7g6', san: 'g6', fenAfter: GOOD });
    await vi.waitFor(() => expect(message()).toContain('3... g6 is a good move'));
    await vi.waitFor(() => expect(stored.second_old_mistakes[0].step).toBe(1));
    $('btn-practice-next').click();
    expect(message()).toBe('You found a better move in 1 of 1 position.');
    expect(isShown('btn-old-mistakes')).toBe(false);
  });

  it('offers them after a review without mistakes on that side', async () => {
    visit(page({ gameId: 'g1', pageType: 'game' }));
    expect(isShown('btn-old-mistakes')).toBe(false);
    await review();
    expect(isShown('btn-review-practice')).toBe(true);
    expect(isShown('btn-old-mistakes')).toBe(false);
    $('btn-review-white').click();
    expect(isShown('btn-review-practice')).toBe(false);
    expect(isShown('btn-old-mistakes')).toBe(true);
  });

  it('says who the game was against', () => {
    stored.second_old_mistakes[0].opponent = 'Anna';
    for (const listener of listeners) listener(stored);
    return vi.waitFor(() => {
      $('btn-old-mistakes').click();
      expect($('practice-step').textContent).toBe('Mistake 1 of 1 (vs Anna)');
    });
  });

  it('comes after a practice too, and then opens a new tab, so that the game stays', async () => {
    stored.second_old_mistakes.push({ move: { ...OLD, uci: 'g8h6' }, step: 0, due: 1 });
    visit(page({ canTryMoves: true }));
    await review();
    $('btn-review-practice').click();
    expect(isShown('btn-old-mistakes')).toBe(false);
    panel.currentMoveCtx = { fenBefore: OLD.fenBefore, fenAfter: GOOD, moveUci: 'g7g6', moveSan: 'g6' } as never;
    mocks.followPage();
    await vi.waitFor(() => expect(message()).toContain('3... g6 is a good move'));
    $('btn-practice-next').click();
    await vi.waitFor(() => expect($('btn-old-mistakes').textContent).toBe('Practice past mistakes (1)'));
    expect(isShown('btn-old-mistakes')).toBe(true);
    $('btn-old-mistakes').click();
    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalledTimes(1));
    expect(tabs.update).not.toHaveBeenCalled();
    board();
    expect(isShown('btn-practice-hint')).toBe(true);
  });

  it('ends when the user goes to another page or a game starts', () => {
    $('btn-old-mistakes').click();
    board();
    visit(empty({ isAllowed: false }));
    expect(isShown('review-panel')).toBe(false);
    expect(document.querySelector('.container')!.classList.contains('is-practicing')).toBe(false);
  });

  it('can be deleted in Settings, with a second click', async () => {
    $('btn-delete-reviews').click();
    expect($('btn-delete-reviews').textContent).toContain('Click again');
    expect(stored.second_old_mistakes).toHaveLength(1);
    $('btn-delete-reviews').click();
    await vi.waitFor(() => expect(isShown('btn-old-mistakes')).toBe(false));
    expect(stored.second_old_mistakes).toBeUndefined();
    // Some browsers do not focus a button on a click, so that no blur event takes the question back
    expect($('btn-delete-reviews').textContent).toContain('Delete reviews and past mistakes');
  });

  it('stops a review that runs during the deletion, so that it does not come back', async () => {
    mocks.evaluate.mockImplementation(() => new Promise(() => {}));
    visit(page());
    $('btn-review-start').click();
    await vi.waitFor(() => expect(mocks.evaluate).toHaveBeenCalled());
    const [, { signal }] = mocks.evaluate.mock.calls.at(-1)! as [string, { signal: AbortSignal }];
    $('btn-delete-reviews').click();
    $('btn-delete-reviews').click();
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    expect(isShown('btn-review-start')).toBe(true);
    expect(stored.second_game_reviews).toBeUndefined();
  });

  it('forgets a review that another window deleted', async () => {
    visit(page());
    await review();
    await vi.waitFor(() => expect(stored.second_game_reviews).toHaveLength(1));
    delete stored.second_game_reviews;
    for (const listener of listeners) listener({ second_game_reviews: { oldValue: [] } });
    expect(isShown('review-body')).toBe(false);
    expect(isShown('btn-review-start')).toBe(true);
  });

  it.each([
    [105, 'is no better.'],
    [60, 'is good enough.'],
  ])('compares a try with the mistake: +%i for White %s', async (value, verdict) => {
    // The mistake left Black 38.5%, and 3... g6 leaves 40.5% or 44.5%
    stored.second_old_mistakes[0].move = { ...OLD, chanceBefore: 50, chanceAfter: 38.5 };
    for (const listener of listeners) listener({ second_old_mistakes: {} });
    await new Promise((r) => setTimeout(r, 0));
    $('btn-old-mistakes').click();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['a7a6'], score: { type: 'cp', value: fen.includes(' w ') ? value : 0 } }] });
    });
    board({ uci: 'g7g6', san: 'g6', fenAfter: GOOD });
    board();
    board({ uci: 'g7g6', san: 'g6', fenAfter: GOOD });
    await vi.waitFor(() => expect(message()).toContain(verdict));
  });

  it('explains the mistake after the answer, although the board shows only the position before it', async () => {
    $('btn-old-mistakes').click();
    board();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['g7g6'], score: { type: 'cp', value: 20 } }] });
    });
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect(message()).toBe('Best move:'));
    expect(isShown('btn-practice-explain')).toBe(true);
    expect(isShown('btn-practice-next')).toBe(true);
    // The user can also look around on that board
    $('btn-practice-explain').click();
    expect(mocks.runExplanation).toHaveBeenCalledWith('short');
  });

  /** A game in which Stockfish finds the mistake, with the answer asked for. */
  async function failInGame(over: Partial<BoardPageState> = {}) {
    stored.second_old_mistakes = [];
    visit(page({ canTryMoves: true, ...over }));
    await review();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      const scores = { fen, pvs: [{ moves: ['g7g6'], score: { type: 'cp', value: 20 } }] };
      mocks.cache.set(`${fen}|${o.multiPv}`, scores);
      return scores;
    });
    mocks.cache.clear();
    $('btn-review-practice').click();
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect(message()).toBe('Best move:'));
  }

  it('saves a mistake with its scores when the user asks for the answer in a game', async () => {
    await failInGame();
    await vi.waitFor(() => expect(stored.second_old_mistakes).toHaveLength(1));
    const [old] = stored.second_old_mistakes;
    expect(old.move.uci).toBe(OLD.uci);
    expect(old.opponent).toBe('Anna <b>');
    expect(old.scores.before.fen).toBe(OLD.fenBefore);
    expect(old.scores.after.fen).toBe(OLD.fenAfter);
  });

  it('opens the position on Lichess when the pieces on the page do not move', async () => {
    stored.second_old_mistakes = [];
    const game = page({ gameId: 'chesscom1', pageType: 'game', canTryMoves: false });
    visit(game);
    await review();
    expect($('btn-review-practice').title).toBe('Opens each position on lichess.org');
    $('btn-review-practice').click();
    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalled());
    expect(tabs.create).toHaveBeenCalledWith({ url: `https://lichess.org/analysis/standard/${OLD.fenBefore.replaceAll(' ', '_')}?color=black` });
    expect(message()).toBe('Opening the position...');
    // The game is still on screen until the new tab has loaded
    visit(game);
    expect(message()).toBe('Opening the position...');
    board();
    expect(isShown('btn-practice-hint')).toBe(true);
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['g7g6'], score: { type: 'cp', value: 20 } }] });
    });
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect(message()).toBe('Best move:'));
    await vi.waitFor(() => expect(stored.second_old_mistakes).toHaveLength(1));
    expect(stored.second_old_mistakes[0]).toMatchObject({ opponent: 'Anna <b>', scores: { before: { fen: OLD.fenBefore } } });
    // The user can look back at the game, also while that page is being checked
    visit(page({ isAllowed: false, pageType: 'game', lockReason: VERIFYING_GAME_MESSAGE }));
    expect(isShown('review-panel')).toBe(false);
    visit(game);
    expect(isShown('review-practice')).toBe(true);
    expect(isShown('review-body')).toBe(false);
    expect($('practice-step').textContent).toBe('Mistake 1 of 1');
    board();
    expect(message()).toBe('Best move:');
    // Closing it brings the game back
    tabs.update.mockClear();
    $('btn-practice-end').click();
    expect(tabs.update).toHaveBeenCalledWith(3, { active: true });
    visit(game);
    expect(isShown('review-practice')).toBe(false);
    expect(isShown('review-body')).toBe(true);
    expect(isDone()).toBe(true);
  });

  it('goes back to its own board from the game, and ends on a locked page or in another game', async () => {
    const game = page({ gameId: 'chesscom1', pageType: 'game', canTryMoves: false });
    const start = async () => {
      visit(game);
      $('btn-review-practice').click();
      await vi.waitFor(() => expect(tabs.create).toHaveBeenCalled());
      board();
      visit(game);
      expect(isShown('review-practice')).toBe(true);
    };
    visit(game);
    await review();
    await start();
    tabs.update.mockClear();
    tabs.create.mockClear();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['g7g6'], score: { type: 'cp', value: 20 } }] });
    });
    tabs.get.mockResolvedValueOnce({ url: `https://lichess.org/analysis/standard/${OLD.fenBefore.replaceAll(' ', '_')}?color=black` });
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect(tabs.update).toHaveBeenCalledWith(9, expect.objectContaining({ active: true })));
    expect(tabs.create).not.toHaveBeenCalled();
    visit(page({ isAllowed: false, pageType: 'game', lockReason: 'Off during your game.' }));
    expect(document.querySelector('.container')!.classList.contains('is-practicing')).toBe(false);
    visit(game);
    expect(isShown('review-practice')).toBe(false);
    $('btn-review-practice').click();
    board();
    visit(page({ gameId: 'other', moves: MOVES.slice(0, -1) }));
    expect(isShown('review-practice')).toBe(false);
  });

  it('leaves its tab alone when the user has another position there', async () => {
    const game = page({ gameId: 'chesscom1', pageType: 'game', canTryMoves: false });
    visit(game);
    await review();
    $('btn-review-practice').click();
    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalled());
    board();
    visit(game);
    tabs.create.mockClear();
    tabs.update.mockClear();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['g7g6'], score: { type: 'cp', value: 20 } }] });
    });
    tabs.get.mockResolvedValueOnce({ url: 'https://lichess.org/analysis/standard/8/8/8/8/8/8/8/8_w' });
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalled());
    expect(tabs.update).not.toHaveBeenCalled();
  });

  it.each(['btn-practice-hint', 'btn-practice-answer'])('goes on in a new tab when the user closed the board and clicks %s', async (button) => {
    const game = page({ gameId: 'chesscom1', pageType: 'game', canTryMoves: false });
    visit(game);
    await review();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['g7g6'], score: { type: 'cp', value: 20 } }] });
    });
    $('btn-review-practice').click();
    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalled());
    board();
    visit(game);
    tabs.create.mockClear();
    $(button).click();
    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalled());
    // A new tab has no address yet
    visit({ url: '', pageType: 'other', isAllowed: false, timestamp: 0 } as never);
    board();
    expect(isShown('review-practice')).toBe(true);
    expect(message()).toMatch(button === 'btn-practice-hint' ? /^Hint: move the pawn/ : /^Best move:/);
    // From here on, another page ends it
    visit({ url: '', pageType: 'other', isAllowed: false, timestamp: 0 } as never);
    board();
    expect(isShown('review-practice')).toBe(false);
  });

  it('offers Explain only on the board with the move, and keeps the result on the game page', async () => {
    const game = page({ gameId: 'chesscom1', pageType: 'game', canTryMoves: false });
    visit(game);
    await review();
    $('btn-review-practice').click();
    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalled());
    board();
    mocks.evaluate.mockImplementation(async (fen: string, o: { multiPv: number }) => {
      mocks.cache.set(`${fen}|${o.multiPv}`, { fen, pvs: [{ moves: ['g7g6'], score: { type: 'cp', value: 20 } }] });
    });
    board({ uci: 'g7g6', san: 'g6', fenAfter: GOOD });
    await vi.waitFor(() => expect(isShown('btn-practice-next')).toBe(true));
    expect(isShown('btn-practice-explain')).toBe(true);
    visit(game);
    expect(isShown('btn-practice-explain')).toBe(false);
    $('btn-practice-next').click();
    const result = message();
    visit(game);
    expect(isShown('review-practice')).toBe(true);
    expect(message()).toBe(result);
  });

  it('opens a board of its own when a study starts from the same position', () => {
    $('btn-old-mistakes').click();
    board();
    $('btn-practice-end').click();
    visit(empty({ pageType: 'study', canTryMoves: false, initialFen: OLD.fenBefore }));
    $('btn-old-mistakes').click();
    expect(message()).toBe('Opening the position...');
    return vi.waitFor(() => expect(tabs.create).toHaveBeenCalled());
  });

  it('does not save a mistake of a Chess960 game', async () => {
    await failInGame({ variant: 'chess960' });
    await new Promise((r) => setTimeout(r, 20));
    expect(stored.second_old_mistakes).toEqual([]);
  });

  it('gives the saved scores to the engine, so that the best move is the same as in the review', async () => {
    const scoresOf = (fen: string) => ({ fen, pvs: [{ moves: ['d8e7'], score: { type: 'cp', value: 20 } }] });
    stored.second_old_mistakes[0].scores = { before: scoresOf(OLD.fenBefore), after: scoresOf(OLD.fenAfter) };
    listenToReview();
    await vi.waitFor(() => expect(isShown('btn-old-mistakes')).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    $('btn-old-mistakes').click();
    board();
    mocks.evaluate.mockImplementation(async () => null);
    $('btn-practice-answer').click();
    await vi.waitFor(() => expect(message()).toBe('Best move:'));
    expect($('practice-lines').textContent).toContain('3... Qe7');
  });

  it('asks a mistake on the first move, for which the page names no start position', () => {
    const [first] = replayGame(['g4'])!;
    stored.second_old_mistakes = [{ move: { ...first, tone: 'mistake' }, step: 0, due: 1 }];
    for (const listener of listeners) listener(stored);
    return vi.waitFor(() => {
      $('btn-old-mistakes').click();
      panel.currentPageState = empty();
      panel.currentMoveCtx = { fenBefore: first.fenBefore } as never;
      mocks.followPage();
      expect($('practice-question').textContent).toContain('1. g4');
      expect(isShown('btn-practice-hint')).toBe(true);
    });
  });

  it('asks five at a time, and offers the rest after that', async () => {
    stored.second_old_mistakes = Array.from({ length: 7 }, (_, i) => ({ move: { ...OLD, uci: `a${i}` }, step: 0, due: 1 }));
    for (const listener of listeners) listener(stored);
    await vi.waitFor(() => expect($('btn-old-mistakes').textContent).toBe('Practice past mistakes (5)'));
    $('btn-old-mistakes').click();
    expect($('practice-step').textContent).toBe('Mistake 1 of 5');
  });

  it('ends when a game or another board opens instead of the position', () => {
    for (const other of [page({ isAllowed: false, pageType: 'game' }), page(), page({ gameId: 'other' })]) {
      visit(empty());
      $('btn-old-mistakes').click();
      expect(isShown('review-practice')).toBe(true);
      visit(other);
      expect(isShown('review-practice')).toBe(false);
    }
  });

  it('can skip a position that does not open, and saves nothing about it', async () => {
    vi.useFakeTimers();
    try {
      $('btn-old-mistakes').click();
      visit(empty());
      vi.advanceTimersByTime(12_000);
      expect(message()).toBe('Could not open the position.');
      expect(isShown('btn-practice-answer')).toBe(false);
      // Another update of the page leaves the choice to the user
      visit(empty());
      expect(isShown('btn-practice-retry')).toBe(true);
      $('btn-practice-next').click();
      expect(message()).toBe('You found a better move in 0 of 1 position.');
      expect(stored.second_old_mistakes[0]).toMatchObject({ step: 0, due: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers the ones that become due while the panel is open', async () => {
    const day = 24 * 60 * 60 * 1000;
    stored.second_old_mistakes[0].due = Date.now() + day;
    for (const listener of listeners) listener(stored);
    await vi.waitFor(() => expect(isShown('btn-old-mistakes')).toBe(false));
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * day);
    visit(empty());
    expect(isShown('btn-old-mistakes')).toBe(true);
    vi.mocked(Date.now).mockRestore();
  });

  it('explains the move on the board, also when the user played on', async () => {
    $('btn-old-mistakes').click();
    board();
    board({ uci: 'g7g6', san: 'g6', fenAfter: GOOD });
    await vi.waitFor(() => expect(message()).toContain('3... g6 is a good move'));
    panel.hasMoveSelected = true;
    panel.currentMoveCtx = { fenBefore: GOOD, fenAfter: 'later', moveUci: 'h5f3', moveSan: 'Qf3' } as never;
    mocks.followPage();
    $('btn-practice-explain').click();
    expect(mocks.runExplanation).toHaveBeenCalled();
  });

  it('never takes the place of a game, but reuses the board of the last old mistake', async () => {
    visit(empty({ pageType: 'game' }));
    expect(isShown('btn-old-mistakes')).toBe(false);
    const other = replayGame(MOVES)![3];
    stored.second_old_mistakes.push({ move: { ...OLD, ...other }, step: 0, due: 2 });
    for (const listener of listeners) listener(stored);
    visit(empty());
    await vi.waitFor(() => expect($('btn-old-mistakes').textContent).toBe('Practice past mistakes (2)'));
    $('btn-old-mistakes').click();
    board();
    board({ uci: 'g7g6', san: 'g6', fenAfter: GOOD });
    await vi.waitFor(() => expect(message()).toContain('3... g6 is a good move'));
    tabs.update.mockClear();
    $('btn-practice-next').click();
    expect(tabs.create).not.toHaveBeenCalled();
    expect(tabs.update).toHaveBeenCalledTimes(1);
  });
});
