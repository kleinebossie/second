/** Reviews a whole game with Stockfish, and jumps to the moves that cost the most. */

import type { Color } from 'chessops/types';
import { opposite } from 'chessops/util';
import { type GamePly, isBorderline, momentCost, judgeMove, replayGame, type ReviewedMove } from '../core/gameReview.js';
import type { MoveContext } from '../core/moveResolution.js';
import { VERIFYING_GAME_MESSAGE } from '../lock.js';
import type { BoardPageState, EngineEval } from '../types.js';
import { navigateBoardMove } from './board.js';
import { ui } from './elements.js';
import { onPageStateChange, refreshAccess, runExplanation, showMistake } from './explain.js';
import type { StockfishEngine } from '../engine/stockfish.js';
import { stockfish, useReviewedScores } from './evaluation.js';
import { isUnsupportedVariant } from './helpers.js';
import { countOldMistakes, isOnPage, oldMistakesBoard, refreshOldMistakes, separateBoard, takeOldMistakes } from './oldMistakes.js';
import { endPractice, followPracticeBoard, gameBoard, isPracticeFinished, isPracticeOpen, listenToPractice, oldQuestion, practiceScoresOf, refreshPractice, startPractice } from './practice.js';
import { QUICK, rememberScores, searchLonger, searchMove, searchPosition, searchThreat } from './reviewSearch.js';
import { clearReviews, loadReviews, onReviewsCleared, type SavedReview, saveReview } from './reviewStore.js';
import { momentsToPractice, renderReview, renderReviewNote, showMoveUnderPointer, summarizeMistakes, type ReviewModel } from './reviewView.js';
import { panel } from './state.js';
import { clearMistakes, onMistakesChange, saveAnswer } from '../storage/mistakes.js';
import { announce, deleteInTwoClicks, onMoveJudged, useReviewedThreats } from './view.js';

/** Shorter games have nothing to review. */
const MIN_PLIES = 6;
/** From this loss of win chance on, a move is close enough to an inaccuracy for a second look. */
const SUSPICIOUS_LOSS = 4;
/** The second look at all these moves together takes about this long. With many of them, each one gets less, down to a minimum. */
const FULL_BUDGET_MS = 25_000;
const MIN_SEARCH_MS = 500;
const MAX_SEARCH_MS = 1500;
/** So many moves on the border between two verdicts get a third look, of up to five seconds each. */
const MAX_LONGER = 3;
/** Share of the progress bar for the first look. */
const QUICK_SHARE = 0.7;
const MAX_KEPT_REVIEWS = 12;
const OLD_MISTAKES_LIMIT = 5;
/** With more moves than this after a reviewed game, it is another game. */
const MAX_EXTRA_PLIES = 20;
/** The board answers within this time after a jump. */
const JUMP_TIMEOUT_MS = 2000;

interface Review extends ReviewModel {
  key: string;
  plies: GamePly[];
  controller: AbortController | null;
  /** The user left this game during the review. It goes on when the game is back. */
  isInterrupted: boolean;
  /** The side at the bottom of the board, until the user chooses one. */
  hasChosenSide: boolean;
}

const reviews = new Map<string, Review>();
let saved = new Map<string, SavedReview>();
let shown: Review | null = null;
/** The ply that the user asked for, until the board shows it. */
let jump: { ply: number; explain: boolean } | null = null;
let jumpTimer: ReturnType<typeof setTimeout> | undefined;
/** The game that a practice on separate boards is about. The user can look back at it. */
let home: { review: Review; tab: number | null; isResultHere: boolean } | null = null;

const keyOf = (state: BoardPageState): string => `${state.gameId ?? ''}|${state.initialFen ?? ''}|${(state.moves ?? []).join(' ')}`;

function createReview(key: string, plies: GamePly[]): Review {
  const review: Review = {
    key,
    plies,
    status: 'ready',
    length: plies.length,
    moves: plies.map(() => undefined),
    final: null,
    progress: 0,
    names: { white: 'White', black: 'Black' },
    side: 'white',
    resignedBy: undefined,
    canTryMoves: false,
    isExpanded: true,
    selectedPly: undefined,
    controller: null,
    isInterrupted: false,
    hasChosenSide: false,
    scores: new Map(),
  };
  const known = saved.get(key);
  if (known?.moves.length !== plies.length) return review;
  review.status = 'done';
  review.moves = plies.map((ply, i) => ({ ...ply, ...known.moves[i] }));
  review.final = known.final;
  for (const [ply, scores] of known.scores) {
    review.scores.set(ply, scores);
    rememberScores(plies[ply - 1], scores);
  }
  return review;
}

/** True when the moves are those of a reviewed game with a few more. A lot more moves are another game, or another chapter. */
function isPlayedOn(key: string, game: string): boolean {
  if (!key.startsWith(`${game} `)) return false;
  const [gameId, , moves] = game.split('|');
  const extra = key.slice(game.length + 1).split(' ').length;
  return extra <= MAX_EXTRA_PLIES && (gameId !== '' || extra <= moves.split(' ').length / 2);
}

/** The finished review of a game that goes on for a few moves on this board. */
function findPlayedOn(key: string): Review | null {
  const review = [...reviews.values()].find((r) => r.status === 'done' && isPlayedOn(key, r.key));
  if (review) return review;
  const start = [...saved.keys()].find((saved) => isPlayedOn(key, saved));
  if (!start) return null;
  const [, initialFen, moves] = start.split('|');
  const plies = replayGame(moves.split(' '), initialFen || undefined);
  if (!plies) return null;
  const restored = createReview(start, plies);
  reviews.set(start, restored);
  return restored;
}

/** The review of the game on the page. Null when there is no game to review. */
function reviewOf(state: BoardPageState | null): Review | null {
  if (!state?.isAllowed || isUnsupportedVariant(state.variant) || (state.moves?.length ?? 0) < MIN_PLIES) return null;
  const key = keyOf(state);
  // Moves after the end of the game, on an analysis board, leave the review of the game as it is
  if (shown && shown.status !== 'ready' && isPlayedOn(key, shown.key)) return shown;
  const known = reviews.get(key);
  if (known) return known;
  const played = findPlayedOn(key);
  if (played) return played;
  const plies = replayGame(state.moves!, state.initialFen);
  if (!plies) return null;
  const review = createReview(key, plies);
  reviews.set(key, review);
  if (reviews.size > MAX_KEPT_REVIEWS) reviews.delete(reviews.keys().next().value!);
  return review;
}

/** Names and the side of the board can come after the moves, and the user can turn the board. */
function readPage(review: Review, state: BoardPageState): void {
  review.names = { white: state.whitePlayer || 'White', black: state.blackPlayer || 'Black' };
  review.resignedBy = state.resignedBy;
  review.canTryMoves = state.canTryMoves === true;
  if (!review.hasChosenSide && state.orientation) review.side = state.orientation;
  review.selectedPly = selectedPlyOf(review, panel.currentMoveCtx);
}

/** The ply of the game that the board shows. A move outside the game has none. */
function selectedPlyOf(review: Review, ctx: MoveContext | null): number | undefined {
  if (!ctx) return undefined;
  if (!ctx.moveUci) return ctx.fenBefore === review.plies[0].fenBefore ? 0 : undefined;
  return review.plies.find((p) => p.fenBefore === ctx.fenBefore && p.uci === ctx.moveUci)?.ply;
}

const show = (review: Review) => {
  if (review !== shown) return;
  renderReview(review, isPracticeOpen());
  renderOldMistakes();
};

function stop(review: Review): void {
  if (review.status !== 'running') return;
  review.controller?.abort();
  Object.assign(review, { controller: null, status: 'ready', progress: 0 });
}

/** The game or position that the page showed last. */
let lastPage = '';

/** Follows the page. A locked page hides the review and stops the engine. */
function followPage(): void {
  const state = panel.currentPageState;
  const question = oldQuestion();
  // Moves on the board of an old mistake are tries, not a game
  const next = question && isOnPage(question.moment) ? null : reviewOf(state);
  const previous = shown;
  if (previous && previous !== next) {
    previous.isInterrupted = previous.status === 'running' || previous.status === 'checking';
    stop(previous);
    endJump();
    if (!oldQuestion()) endPractice();
  }
  shown = next;
  const isLookingBack = home !== null && ((next === home.review && (!isPracticeFinished() || home.isResultHere)) || state?.lockReason === VERIFYING_GAME_MESSAGE);
  // While its position opens, a game started, or the user went to another board. The page from before can still report itself.
  const page = state ? keyOf(state) : lastPage;
  const isGameNow = state?.isAllowed === false && state.pageType === 'game' && state.lockReason !== VERIFYING_GAME_MESSAGE;
  const isOtherBoard = page !== lastPage && state?.isAllowed === true && Boolean(state.moves?.length) && !isLookingBack && next !== home?.review;
  if (question && !question.isThere && (isGameNow || isOtherBoard) && !isOnPage(question.moment)) endPractice();
  lastPage = page;
  // The user went to another page, or a game started
  if (question?.isThere && !isOnPage(question.moment) && !isLookingBack) endPractice();
  if (next && state) readPage(next, state);
  renderReview(next, isPracticeOpen());
  if (question) refreshPractice();
  renderOldMistakes();
  if (!next) {
    if (oldQuestion()) followPracticeBoard();
    return;
  }
  if (next !== previous && next.isInterrupted) void startReview();
  if (!question) followPracticeBoard();
  if (jump && next.selectedPly === jump.ply) {
    const { explain } = jump;
    endJump();
    if (explain) explainMoment();
  }
}

/** Each engine takes the next item as soon as it is free. */
async function share<T>(items: T[], engines: StockfishEngine[], work: (item: T, index: number, engine: StockfishEngine) => Promise<boolean>): Promise<boolean> {
  let next = 0;
  let isFine = true;
  await Promise.all(
    engines.map(async (engine) => {
      while (isFine && next < items.length) {
        const index = next++;
        if (!(await work(items[index], index, engine))) isFine = false;
      }
    })
  );
  return isFine;
}

async function reviewGame(review: Review, signal: AbortSignal): Promise<boolean> {
  const helpers = stockfish.createHelpers();
  try {
    return await searchGame(review, signal, helpers.length > 0 ? helpers : [stockfish]);
  } finally {
    for (const helper of helpers) helper.terminate();
  }
}

async function searchGame(review: Review, signal: AbortSignal, engines: StockfishEngine[]): Promise<boolean> {
  const { plies } = review;
  const step = (progress: number) => {
    review.progress = progress;
    show(review);
  };

  const quick: EngineEval[] = [];
  let judged = 0;
  const isSearched = await share([plies[0].fenBefore, ...plies.map((ply) => ply.fenAfter)], engines, async (fen, i, engine) => {
    const scores = await searchPosition(fen, QUICK, signal, engine);
    if (signal.aborted || !scores) return false;
    quick[i] = scores;
    // The graph grows from the left
    for (; quick[judged] && quick[judged + 1]; judged++) review.moves[judged] = judgeMove(plies[judged], quick[judged], quick[judged + 1]);
    step((judged / plies.length) * QUICK_SHARE);
    return true;
  });
  if (!isSearched) return false;
  review.final = quick[plies.length];

  const suspicious = review.moves
    .filter((m): m is ReviewedMove => m !== undefined && momentCost(m) >= SUSPICIOUS_LOSS)
    .sort((a, b) => momentCost(b) - momentCost(a));
  // Two searches for each move: the position before it and after it
  const searchMs = Math.round(Math.max(MIN_SEARCH_MS, Math.min(MAX_SEARCH_MS, (FULL_BUDGET_MS * engines.length) / (2 * suspicious.length))));
  let longerLeft = MAX_LONGER;
  let done = 0;
  const isJudged = await share(suspicious, engines, async (move, _, engine) => {
    const searched = review.scores.get(move.ply) ?? (await searchMove(move, signal, searchMs, engine));
    if (signal.aborted || !searched) return false;
    // Explain can have judged this move already, and the user has seen that
    let scores = review.scores.get(move.ply) ?? searched;
    if (longerLeft > 0 && !review.scores.has(move.ply) && isBorderline(judgeMove(move, scores.before, scores.after))) {
      longerLeft--;
      const longer = await searchLonger(move, scores, signal, engine);
      if (signal.aborted) return false;
      scores = review.scores.get(move.ply) ?? longer ?? scores;
    }
    const threat = scores.threat ?? (await searchThreat(judgeMove(move, scores.before, scores.after), scores, signal, engine));
    if (signal.aborted) return false;
    const latest = review.scores.get(move.ply) ?? scores;
    review.scores.set(move.ply, threat && latest === scores ? { ...scores, threat } : latest);
    step(QUICK_SHARE + (++done / suspicious.length) * (1 - QUICK_SHARE));
    return true;
  });
  if (!isJudged) return false;
  for (const [ply, { before: b, after: a }] of review.scores) review.moves[ply - 1] = judgeMove(plies[ply - 1], b, a);
  return true;
}

function save(review: Review): void {
  if (!review.final) return;
  const entry: SavedReview = {
    key: review.key,
    moves: review.moves.map((m) => {
      const { verdict, tone, chanceBefore, chanceAfter, missesMate } = m!;
      return { verdict, tone, chanceBefore, chanceAfter, missesMate };
    }),
    scores: [...review.scores],
    final: review.final,
  };
  saved.set(entry.key, entry);
  void saveReview(entry);
}

async function startReview(): Promise<void> {
  const review = shown;
  if (!review || review.status === 'running' || review.status === 'checking' || review.status === 'done') return;
  review.isInterrupted = false;
  review.status = 'checking';
  show(review);
  // The lock comes first: the page can be a live game by now
  const isAllowed = await refreshAccess().catch(() => false);
  review.status = 'ready';
  if (!isAllowed || review !== shown) {
    show(review);
    return;
  }
  const controller = new AbortController();
  Object.assign(review, { controller, status: 'running', progress: 0, moves: review.plies.map(() => undefined) });
  const hadFocus = document.activeElement === ui.btnReviewStart || document.activeElement === document.body;
  show(review);
  if (hadFocus) ui.btnReviewStop.focus();
  announce('Reviewing the game.');
  const isDone = await reviewGame(review, controller.signal).catch((err) => {
    console.debug('Game review failed:', err);
    return false;
  });
  if (controller.signal.aborted) return;
  review.controller = null;
  review.status = isDone ? 'done' : 'failed';
  if (isDone) save(review);
  if (review !== shown) return;
  const stopHadFocus = document.activeElement === ui.btnReviewStop;
  show(review);
  if (stopHadFocus) (isDone ? (review.side === 'white' ? ui.btnReviewWhite : ui.btnReviewBlack) : ui.btnReviewStart).focus();
  announce(isDone ? `Review finished. ${summarizeMistakes(shown)}. ${ui.reviewNote.textContent}` : 'The review stopped.');
}

/** Explain also looks at moves that needed no second look. Then the review takes that score, so that both say the same. */
function adoptScores(ctx: MoveContext, before: EngineEval, after: EngineEval): void {
  const review = shown;
  const ply = review && selectedPlyOf(review, ctx);
  // What the finished review shows does not change any more
  if (!review || !ply || (review.status === 'done' && review.scores.has(ply))) return;
  review.scores.set(ply, { before, after });
  if (review.status !== 'done') return;
  const known = review.moves[ply - 1];
  const next = judgeMove(review.plies[ply - 1], before, after);
  if (known?.verdict === next.verdict && known.chanceBefore === next.chanceBefore && known.chanceAfter === next.chanceAfter) return;
  review.moves[ply - 1] = next;
  save(review);
  show(review);
}

/** The engine can have lost these scores to a later search. Then Explain and Practice would name another best move. */
function recallScores(review: Review, ply: number): void {
  const scores = review.scores.get(ply);
  if (scores) rememberScores(review.plies[ply - 1], scores);
}

function endJump(): void {
  clearTimeout(jumpTimer);
  jump = null;
}

/** The text about one move needs the room. */
function foldList(): void {
  if (!shown?.isExpanded) return;
  shown.isExpanded = false;
  show(shown);
}

/** The board shows the move now. */
function explainMoment(): void {
  foldList();
  if (!ui.btnExplainMove.disabled) void runExplanation('short');
}

function jumpTo(ply: number, explain: boolean): void {
  const review = shown;
  if (!review) return;
  endJump();
  if (review.selectedPly === ply) {
    if (explain) explainMoment();
    return;
  }
  recallScores(review, ply);
  jump = { ply, explain };
  jumpTimer = setTimeout(() => {
    jump = null;
    if (review === shown) renderReviewNote(review, 'Could not update the board. Reload the page and try again.');
  }, JUMP_TIMEOUT_MS);
  navigateBoardMove('ply', ply);
}

function plyAt(event: MouseEvent, review: Review): number {
  const { left, width } = ui.reviewGraph.getBoundingClientRect();
  return Math.max(0, Math.min(review.length, Math.round(((event.clientX - left) / width) * review.length)));
}

function showSide(side: Color): void {
  if (!shown) return;
  shown.side = side;
  shown.hasChosenSide = true;
  shown.isExpanded = true;
  show(shown);
}

/** Offers old mistakes when there is no game to review, or nothing to practice in it. */
function renderOldMistakes(): void {
  const state = panel.currentPageState;
  // Also after a game without mistakes, in the place of its own Practice button
  const isFree = shown ? shown.status === 'done' && momentsToPractice(shown).length === 0 : state?.pageType !== 'game';
  const canOffer = state?.isAllowed === true && !isUnsupportedVariant(state.variant) && (isPracticeOpen() ? isPracticeFinished() : isFree);
  const count = Math.min(countOldMistakes(), OLD_MISTAKES_LIMIT);
  const isOffered = canOffer && count > 0;
  ui.btnOldMistakes.style.display = isOffered ? '' : 'none';
  ui.btnOldMistakes.textContent = `Practice past mistakes (${count})`;
  if (state?.isAllowed && (isOffered || oldQuestion())) ui.reviewPanel.style.display = '';
}

/** Undefined when the page shows no names. */
function opponentOf({ names }: Review, color: Color): string | undefined {
  const other = opposite(color);
  return names[other].toLowerCase() === other ? undefined : names[other];
}

const updateOldMistakes = (): void => void refreshOldMistakes().then(renderOldMistakes);

const practiceListeners = {
  explainPly: (ply: number) => jumpTo(ply, true),
  explainBoard: explainMoment,
  explainMistake(move: ReviewedMove | null) {
    showMistake(move && { fenBefore: move.fenBefore, fenAfter: move.fenAfter, moveUci: move.uci, moveSan: move.san });
    if (move) explainMoment();
  },
  onAnswer: (move: ReviewedMove, isSolved: boolean) => void saveAnswer(move, isSolved),
  onFinish: renderOldMistakes,
};

function practiceOldMistakes(): void {
  const moves = takeOldMistakes(OLD_MISTAKES_LIMIT);
  endPractice();
  startPractice(moves, oldMistakesBoard, { ...practiceListeners, onEnd: followPage });
  renderReview(shown, isPracticeOpen());
  renderOldMistakes();
  ui.btnPracticeEnd.focus();
}

function practice(): void {
  const review = shown;
  if (!review) return;
  // The analysis board that asks a question on its own page knows only standard castling
  const isChess960 = panel.currentPageState?.variant === 'chess960';
  if (!review.canTryMoves && isChess960) {
    renderReviewNote(review, 'You cannot move pieces on this page. Open the analysis board to practice.');
    return;
  }
  const { side } = review;
  const moments = momentsToPractice(review);
  for (const { ply } of moments) recallScores(review, ply);
  const isHere = review.canTryMoves;
  const tab = panel.activeTabId;
  startPractice(moments, isHere ? gameBoard : separateBoard, {
    ...practiceListeners,
    onAnswer: (move, isSolved) => {
      if (!isChess960) void saveAnswer(move, isSolved, { scores: review.scores.get(move.ply), opponent: opponentOf(review, move.color) });
    },
    onFinish: () => {
      if (home) home.isResultHere = shown === review;
      renderOldMistakes();
    },
    onEnd: (isLeft) => {
      home = null;
      if (review !== shown) {
        followPage();
        if (isLeft && !isHere && tab !== null) void chrome.tabs.update(tab, { active: true }).catch(() => {});
        return;
      }
      show(review);
      renderOldMistakes();
      if (review.side === side) ui.btnReviewPractice.focus();
    },
  });
  if (!isHere) home = { review, tab, isResultHere: false };
  show(review);
  ui.btnPracticeHint.focus();
}

/** Drops every review from memory. The game on the page can be reviewed again. */
function forgetReviews(): void {
  if (shown) stop(shown);
  endPractice();
  shown = null;
  reviews.clear();
  saved.clear();
  followPage();
}

export function listenToReview(): void {
  reviews.clear();
  saved = new Map();
  shown = null;
  endJump();
  listenToPractice();
  onPageStateChange(followPage);
  updateOldMistakes();
  onMistakesChange(updateOldMistakes);
  ui.btnOldMistakes.addEventListener('click', practiceOldMistakes);
  onReviewsCleared(forgetReviews);
  deleteInTwoClicks(ui.btnDeleteReviews, 'reviews and past mistakes', async () => {
    // A review that still runs would save itself again
    forgetReviews();
    await Promise.all([clearMistakes(), clearReviews()]);
    ui.btnDeleteModel.focus();
    ui.btnDeleteReviews.style.display = 'none';
  });
  onMoveJudged(adoptScores);
  const reviewedScoresOf = (ctx: MoveContext) => {
    const ply = shown && selectedPlyOf(shown, ctx);
    return (ply && shown?.status === 'done' && shown.scores.get(ply)) || practiceScoresOf(ctx);
  };
  useReviewedScores(reviewedScoresOf);
  useReviewedThreats((ctx) => reviewedScoresOf(ctx)?.threat);
  void loadReviews().then((list) => {
    saved = new Map(list.map((r) => [r.key, r]));
    // The page can have been there first
    for (const [key, review] of reviews) if (review.status === 'ready' && saved.has(key)) reviews.delete(key);
    if (shown && !reviews.has(shown.key)) followPage();
  });

  ui.btnReviewStart.addEventListener('click', () => void startReview());
  ui.btnReviewStop.addEventListener('click', () => {
    if (!shown) return;
    stop(shown);
    show(shown);
    ui.btnReviewStart.focus();
  });
  ui.btnReviewWhite.addEventListener('click', () => showSide('white'));
  ui.btnReviewBlack.addEventListener('click', () => showSide('black'));
  ui.btnReviewAll.addEventListener('click', () => {
    if (!shown) return;
    shown.isExpanded = !shown.isExpanded;
    show(shown);
  });
  ui.btnReviewPractice.addEventListener('click', practice);
  ui.btnExplainMove.addEventListener('click', foldList);
  ui.reviewMoments.addEventListener('click', (e) => {
    const ply = Number((e.target as HTMLElement).closest<HTMLElement>('.review-moment')?.dataset.ply);
    if (ply) jumpTo(ply, true);
  });
  ui.reviewGraph.addEventListener('click', (e) => shown && jumpTo(plyAt(e, shown), false));
  ui.reviewGraph.addEventListener('mousemove', (e) => shown && showMoveUnderPointer(shown, plyAt(e, shown)));
}
