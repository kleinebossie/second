/** Lets the user find a better move for each mistake, on the board of the page. Stockfish judges every try. */

import { formatEngineScore, formatMultiPvLines, formatShortLine } from '../core/analysisInsights.js';
import { chanceLoss, formatLine, judgeMove, MOMENT_GLYPHS, type ReviewedMove } from '../core/gameReview.js';
import type { MoveContext } from '../core/moveResolution.js';
import { findMoveReason, mateFor, type MoveReason } from '../core/moveReason.js';
import type { BoardHighlightPayload, EngineEval } from '../types.js';
import { clearBoardHighlight, highlightBoard, navigateBoardMove } from './board.js';
import { ui } from './elements.js';
import type { MoveScores } from './evaluation.js';
import { samePosition } from './helpers.js';
import { escapeHtml, formatMoveWithNumber, plyFromFen } from './highlighter.js';
import { formatLineHtml, listenToLine } from './linePreview.js';
import { searchAgain, searchMove, searchReviewed, searchThreat } from './reviewSearch.js';
import { panel } from './state.js';
import { announce, syncActionControls } from './view.js';

const PIECES: Record<string, string> = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
const LINE_PLIES = 4;
const WINNING_CHANCE = 75;
/** Nobody sees a longer mate, so it is no hint. */
const LONG_MATE = 5;
/** A page that takes longer to open is not coming. */
const OPENING_TIMEOUT_MS = 12_000;

/**
 * opening: the position is on its way to the board. lost: it did not get there. asking: the user looks for a move. checking: Stockfish judges it. missed: it was no better.
 * answered: the answer is there. explaining: the rest of the panel tells about the mistake.
 */
type Stage = 'opening' | 'lost' | 'asking' | 'checking' | 'missed' | 'answered' | 'explaining' | 'finished';

/** Where the questions are: in the game on the page, or on boards of their own. */
export interface PracticeBoard {
  isOld: boolean;
  /** Brings the position before the mistake to the board. False when that page has to open first. */
  showQuestion: (moment: ReviewedMove) => boolean;
  isThere: (moment: ReviewedMove) => boolean;
  /** Where the mistake comes from, such as " (vs Bob)". */
  describe: (moment: ReviewedMove) => string;
  /** Leaves the board on the move of the game. */
  showGame: (moment: ReviewedMove) => void;
}

export const gameBoard: PracticeBoard = {
  isOld: false,
  showQuestion(moment) {
    navigateBoardMove('ply', moment.ply - 1);
    return true;
  },
  isThere: () => true,
  describe: () => '',
  showGame: (moment) => navigateBoardMove('ply', moment.ply),
};

interface Practice {
  board: PracticeBoard;
  moments: ReviewedMove[];
  index: number;
  /** Moments that the user solved without the answer. */
  solved: Set<ReviewedMove>;
  /** Moments with a wrong try or a look at the answer. */
  missed: Set<ReviewedMove>;
  stage: Stage;
  message: string;
  /** Moves that lead on from the message, such as the best line. */
  lines: string[];
  /** Belongs to one position. It comes back each time the board shows that position. */
  mark: { fen: string; payload: BoardHighlightPayload } | null;
  /** The move that was judged last, until the board is back at the question. */
  tried: string;
  /** The scores that decided about a try. Explain takes them, so that it agrees. */
  judged: { move: ReviewedMove; scores: MoveScores } | null;
  /** The board of the question opens again, for a hint or the answer. */
  isAway: boolean;
  /** The position after that move. */
  triedFen: string | undefined;
  /** The answer on screen is a move that the user found. */
  foundMove: boolean;
  /** Hints that the user saw for this question: first the theme, then the piece. */
  hints: number;
  controller: AbortController;
}

interface PracticeCallbacks {
  /** isLeft: the user closed it. Otherwise another page did. */
  onEnd: (isLeft: boolean) => void;
  explainPly: (ply: number) => void;
  /** Explains a mistake whose board shows only the position before it. Null when that is over. */
  explainMistake: (moment: ReviewedMove | null) => void;
  /** Explains the move that the board shows. */
  explainBoard: () => void;
  /** The user found a move, or asked for the answer. */
  onAnswer: (moment: ReviewedMove, isSolved: boolean) => void;
  onFinish: () => void;
}

let practice: Practice | null = null;
let callbacks: PracticeCallbacks = { onEnd() {}, explainPly() {}, explainMistake() {}, explainBoard() {}, onAnswer() {}, onFinish() {} };
let openingTimer: ReturnType<typeof setTimeout> | undefined;

const isWaiting = (stage: Stage): boolean => stage === 'opening' || stage === 'lost';

export const isPracticeOpen = (): boolean => practice !== null;
export const isPracticeFinished = (): boolean => practice?.stage === 'finished';
/** The question of a practice with old mistakes, and whether its position has been on the board. A new tab that still loads is no reason to stop, a game is. */
export const oldQuestion = (): { moment: ReviewedMove; isThere: boolean } | null =>
  practice?.board.isOld ? { moment: practice.moments[practice.index], isThere: !isWaiting(practice.stage) && !(practice.isAway && panel.currentPageState?.pageType !== 'game') } : null;

export function practiceScoresOf({ fenBefore, moveUci }: MoveContext): MoveScores | null {
  const { move, scores } = practice?.judged ?? {};
  return move && scores && move.uci === moveUci && samePosition(move.fenBefore, fenBefore) ? scores : null;
}

const labelOf = (m: Pick<ReviewedMove, 'san' | 'fenBefore'>): string => formatMoveWithNumber(m.san, plyFromFen(m.fenBefore));

function lineOf(fen: string, scores: EngineEval): string {
  const line = formatShortLine(fen, scores, LINE_PLIES);
  return line ? formatLine(fen, line.pvSans) : '';
}

export function startPractice(moments: ReviewedMove[], board: PracticeBoard, listeners: PracticeCallbacks): void {
  if (moments.length === 0) return;
  callbacks = listeners;
  begin(moments, board);
}

function begin(moments: ReviewedMove[], board: PracticeBoard): void {
  practice = { board, moments, index: 0, solved: new Set(), missed: new Set(), stage: 'asking', message: '', lines: [], mark: null, tried: '', isAway: false, triedFen: undefined, judged: null, foundMove: false, hints: 0, controller: new AbortController() };
  ask(0);
}

export function endPractice(isLeft = false): void {
  if (!practice) return;
  practice.controller.abort();
  clearTimeout(openingTimer);
  practice = null;
  setQuestionOpen(false);
  render();
  callbacks.explainMistake(null);
  callbacks.onEnd(isLeft);
}

/** During a question and its answer, the panel hides its own score, best move and arrows. */
function setQuestionOpen(isOpen: boolean): void {
  if (panel.isPracticing === isOpen) return;
  panel.isPracticing = isOpen;
  ui.appShell.classList.toggle('is-practicing', isOpen);
  if (isOpen) clearBoardHighlight();
  syncActionControls();
}

function show(stage: Stage, message: string, lines: string[] = []): void {
  if (!practice) return;
  Object.assign(practice, { stage, message, lines: lines.filter(Boolean) });
  render();
}

/** The site draws only on the position that it shows, and it needs a moment to get there. */
function drawMark(): void {
  const { mark } = practice ?? {};
  const ctx = panel.currentMoveCtx;
  const fen = ctx?.moveUci ? ctx.fenAfter : ctx?.fenBefore;
  if (mark && mark.fen === fen) highlightBoard(mark.payload);
  else clearBoardHighlight();
}

function setMark(fen: string, payload: BoardHighlightPayload): void {
  if (!practice) return;
  practice.mark = { fen, payload };
  drawMark();
}

function goToQuestion(): boolean {
  if (!practice) return false;
  practice.mark = null;
  clearBoardHighlight();
  clearTimeout(openingTimer);
  practice.isAway = !practice.board.showQuestion(practice.moments[practice.index]);
  if (practice.isAway) {
    openingTimer = setTimeout(() => {
      if (practice) practice.isAway = false;
    }, OPENING_TIMEOUT_MS);
  }
  return !practice.isAway;
}

/** Asks as soon as the board shows the position. */
function openQuestion(): void {
  if (goToQuestion()) {
    show('asking', '');
    return;
  }
  clearTimeout(openingTimer);
  show('opening', 'Opening the position...');
  openingTimer = setTimeout(() => {
    if (practice?.stage !== 'opening') return;
    if (panel.currentPageState?.isAllowed) show('lost', 'Could not open the position.');
    else endPractice();
  }, OPENING_TIMEOUT_MS);
}

/** Leaves the board on a move of the game, not on a try. */
function goToGame(): void {
  practice?.board.showGame(practice.moments[practice.index]);
}

function ask(index: number): void {
  if (!practice) return;
  practice.controller.abort();
  practice.controller = new AbortController();
  practice.index = index;
  callbacks.explainMistake(null);
  setQuestionOpen(true);
  practice.foundMove = false;
  practice.hints = 0;
  practice.tried = '';
  openQuestion();
  announce(ui.practiceQuestion.textContent ?? '');
}

function next(): void {
  if (!practice) return;
  if (practice.index + 1 < practice.moments.length) {
    ask(practice.index + 1);
    return;
  }
  practice.mark = null;
  callbacks.explainMistake(null);
  goToGame();
  const { solved, missed, moments } = practice;
  const atOnce = [...solved].filter((m) => !missed.has(m)).length;
  // The explanation of the last mistake is over too
  setQuestionOpen(true);
  show('finished', `You found a better move in ${solved.size} of ${moments.length} position${moments.length === 1 ? '' : 's'}${atOnce < solved.size ? `, ${atOnce} on the first try` : ''}.`);
  callbacks.onFinish();
}

/** Follows the board: a new move from the position of the question is a try. */
export function followPracticeBoard(): void {
  if (!practice || !panel.isPracticing) return;
  const ctx = panel.currentMoveCtx;
  const moment = practice.moments[practice.index];
  if (practice.board.isThere(moment)) practice.isAway = false;
  // Every step on the board can bring the arrows of the page state back
  drawMark();
  if (practice.stage === 'answered') return;
  if (practice.stage === 'finished') {
    // The rest of the panel comes back when the user looks at another move
    if (ctx?.moveUci && !samePosition(ctx.fenBefore, moment.fenBefore)) setQuestionOpen(false);
    return;
  }
  if (isWaiting(practice.stage)) {
    if (!ctx || ctx.moveUci || !practice.board.isThere(moment)) return;
    clearTimeout(openingTimer);
    show('asking', '');
  }
  if (!ctx?.moveUci || !ctx.fenAfter || !samePosition(ctx.fenBefore, moment.fenBefore)) {
    practice.tried = '';
    return;
  }
  if (practice.tried === ctx.moveUci) return;
  practice.tried = ctx.moveUci;
  practice.triedFen = ctx.fenAfter;
  void checkTry(moment, ctx);
}

async function checkTry(moment: ReviewedMove, ctx: MoveContext): Promise<void> {
  if (!practice) return;
  practice.controller.abort();
  const controller = new AbortController();
  practice.controller = controller;
  practice.mark = null;
  const tried = { ...moment, san: ctx.moveSan ?? '', uci: ctx.moveUci!, fenAfter: ctx.fenAfter! };
  const label = labelOf(tried);
  if (tried.uci === moment.uci) {
    show('missed', `${label} was the game move. Try another.`);
    return;
  }
  show('checking', `Checking ${label}...`);
  const scores = await searchMove(tried, controller.signal);
  if (controller.signal.aborted || !practice) return;
  if (!scores) {
    show('missed', 'Stockfish could not check this move. Try again.');
    return;
  }
  const result = judgeMove(tried, scores.before, scores.after);
  const isFirstChoice = formatMultiPvLines(moment.fenBefore, scores.before, 1)[0]?.firstUci === tried.uci;
  const deciding = isFirstChoice || isGoodEnough(moment, result) ? scores : await findBetterScores(moment, result, scores, controller.signal);
  const isGood = deciding !== null;
  const reason = isGood ? null : await findRefutation(result, scores, controller.signal);
  if (controller.signal.aborted || !practice) return;
  practice.judged = { move: tried, scores: deciding ?? scores };
  const best = formatShortLine(moment.fenBefore, practice.judged.scores.before, LINE_PLIES);
  if (isGood && best?.firstUci === tried.uci) {
    solve(moment);
    show('answered', `${label} is the best move.`, [formatLine(moment.fenBefore, best.pvSans)]);
  } else if (isGood) {
    solve(moment);
    show('answered', `${label} is ${MOMENT_GLYPHS[result.tone] ? 'good enough' : 'a good move'}. Stockfish prefers:`, [best ? formatLine(moment.fenBefore, best.pvSans) : '']);
  } else {
    practice.missed.add(moment);
    const line = reason ? reason.line : lineOf(tried.fenAfter, scores.after);
    const verdict = reason ? reason.text : result.chanceAfter > moment.chanceAfter + 5 ? 'is better, but not good enough' : 'is no better';
    const answer = !reason && line ? ` ${moment.color === 'white' ? 'Black' : 'White'} replies:` : '';
    show('missed', `${label} ${verdict}.${answer}`, [line]);
    const reply = formatMultiPvLines(tried.fenAfter, scores.after, 1)[0];
    if (reply) setMark(tried.fenAfter, { arrows: [{ from: reply.from, to: reply.to, color: 'coral', opacity: 0.9 }] });
  }
}

function solve(moment: ReviewedMove): void {
  if (!practice) return;
  practice.solved.add(moment);
  practice.foundMove = true;
  // A second guess proves little, so the mistake comes back another day
  callbacks.onAnswer(moment, !practice.missed.has(moment));
}

/** A move does not have to be perfect: it can also win back most of what the mistake lost and keep the game won or close to it. */
function isGoodEnough(moment: ReviewedMove, tried: ReviewedMove): boolean {
  if (tried.missesMate) return false;
  if (MOMENT_GLYPHS[tried.tone] === undefined) return true;
  const isHalfBack = tried.chanceAfter - moment.chanceAfter >= (tried.chanceBefore - moment.chanceAfter) / 2;
  return isHalfBack && (tried.tone === 'inaccuracy' || (tried.tone === 'mistake' && tried.chanceAfter >= WINNING_CHANCE));
}

/** From this loss of win chance on, a longer search will not change the answer. */
const CLEAR_LOSS = 25;

/** The search of the review was short. A longer one can show that a move comes close after all: then it gets the benefit of the doubt. */
async function findBetterScores(moment: ReviewedMove, tried: ReviewedMove, scores: MoveScores, signal: AbortSignal): Promise<MoveScores | null> {
  if (tried.missesMate || chanceLoss(tried) >= CLEAR_LOSS) return null;
  const again = await searchAgain(tried, scores, signal);
  if (!again) return null;
  const result = judgeMove(tried, again.before, again.after);
  const isBetter = result.chanceAfter - moment.chanceAfter >= (result.chanceBefore - moment.chanceAfter) / 3;
  const isClose = result.tone === 'inaccuracy' && !result.missesMate && isBetter;
  return isClose || isGoodEnough(moment, result) ? again : null;
}

const findReason = async (move: ReviewedMove, scores: MoveScores, signal: AbortSignal): Promise<MoveReason | null> =>
  findMoveReason(move, scores.before, scores.after) ?? (await searchThreat(move, scores, signal));

/** Why a try is bad. "Misses a rook" would give away what the user looks for, so then only what the try itself loses counts. */
async function findRefutation(tried: ReviewedMove, scores: MoveScores, signal: AbortSignal): Promise<MoveReason | null> {
  const reason = await findReason(tried, scores, signal);
  if (!reason || !['misses', 'misses mate', 'better'].includes(reason.kind)) return reason;
  return findMoveReason(tried, { ...scores.before, pvs: [] }, scores.after);
}

async function revealAnswer(): Promise<void> {
  if (!practice) return;
  const moment = practice.moments[practice.index];
  practice.controller.abort();
  const controller = new AbortController();
  practice.controller = controller;
  practice.foundMove = false;
  show('checking', 'Finding the best move...');
  const scores = await searchReviewed(moment, controller.signal);
  if (controller.signal.aborted || !practice) return;
  const best = scores && formatShortLine(moment.fenBefore, scores.before, LINE_PLIES);
  if (!best) {
    show('missed', 'Stockfish could not find the best move. Try again.');
    return;
  }
  goToQuestion();
  practice.missed.add(moment);
  callbacks.onAnswer(moment, false);
  const answer = formatLine(moment.fenBefore, best.pvSans);
  show('answered', 'Best move:', [answer]);
  setMark(moment.fenBefore, { arrows: [{ from: best.from, to: best.to, color: 'emerald', opacity: 0.95 }] });
  const reason = await findReason(moment, scores, controller.signal);
  if (controller.signal.aborted || practice?.stage !== 'answered') return;
  if (!reason) {
    const score = (scores: EngineEval) => formatEngineScore(scores, scores.fen || moment.fenBefore);
    show('answered', 'Best move:', [answer, `${labelOf(moment)} takes the score from ${score(scores.before)} to ${score(scores.after)}.`]);
    return;
  }
  // After "misses", the line starts with the answer again. What it threatens is new.
  const isRepeat = ['misses', 'misses mate', 'better'].includes(reason.kind) && !reason.line.includes(', then ');
  const proof = isRepeat || !reason.line ? '.' : `: ${reason.line}`;
  show('answered', 'Best move:', [answer, `${labelOf(moment)} ${reason.text}${proof}`]);
}

/** What the position is about, without the piece that has to move. Null when the lines show nothing concrete. */
function describeTheme(moment: ReviewedMove, { before, after }: MoveScores): string | null {
  const reason = findMoveReason(moment, before, after);
  if (!reason || (reason.kind === 'allows mate' && Math.abs(mateFor(after, moment.color)) > LONG_MATE)) return null;
  const isWhite = moment.color === 'white';
  const mate = mateFor(before, moment.color);
  if (mate > 0) return `${isWhite ? 'White' : 'Black'} has mate in ${mate}`;
  if (reason.kind === 'misses') return reason.text.includes('perpetual') ? 'there is a draw by perpetual check' : `${isWhite ? 'White' : 'Black'} can win material`;
  return `${labelOf(moment)} ${reason.text}`;
}

async function giveHint(): Promise<void> {
  if (!practice) return;
  const moment = practice.moments[practice.index];
  const { controller } = practice;
  const scores = await searchReviewed(moment, controller.signal);
  const best = scores && formatMultiPvLines(moment.fenBefore, scores.before, 1)[0];
  if (!best || controller.signal.aborted || !practice) return;
  const isCastling = best.firstSan.startsWith('O-O');
  goToQuestion();
  // First what it is about, then where to look
  const theme = practice.hints === 0 ? describeTheme(moment, scores) : null;
  practice.hints = theme ? 1 : 2;
  if (theme) {
    show('asking', `Hint: ${theme}.`);
    return;
  }
  show('asking', isCastling ? 'Hint: get your king to safety.' : `Hint: move the ${PIECES[best.firstSan[0]] ?? 'pawn'} on ${best.from}.`);
  if (!isCastling) setMark(moment.fenBefore, { squares: [{ square: best.from, color: 'gold' }] });
}

const unsolved = (): ReviewedMove[] => practice?.moments.filter((m) => !practice!.solved.has(m)) ?? [];

/** Draws the question again, for a page where other buttons make sense. */
export const refreshPractice = (): void => render();

function render(): void {
  const hadFocus = ui.reviewPractice.contains(document.activeElement);
  ui.reviewPractice.style.display = practice ? '' : 'none';
  if (!practice) return;
  const { stage, moments, index, message, lines } = practice;
  const moment = moments[index];
  const isOpen = isWaiting(stage) || stage === 'asking' || stage === 'checking' || stage === 'missed';
  ui.practiceStep.textContent = stage === 'finished' ? 'Practice finished' : `Mistake ${index + 1} of ${moments.length}${practice.board.describe(moment)}`;
  ui.practiceQuestion.style.display = isOpen ? '' : 'none';
  ui.practiceQuestion.innerHTML = `Play a better move than <b>${escapeHtml(labelOf(moment))}<span class="is-${moment.tone}">${MOMENT_GLYPHS[moment.tone]}</span></b>`;
  ui.practiceMessage.textContent = message;
  ui.practiceMessage.dataset.stage = stage;
  ui.practiceLines.innerHTML = lines.map((line) => `<p>${formatLineHtml(line, [moment.fenBefore, practice?.triedFen])}</p>`).join('');
  const shown = new Map<HTMLElement, boolean>([
    [ui.btnPracticeRetry, stage === 'missed' || stage === 'lost' || (stage === 'finished' && unsolved().length > 0)],
    [ui.btnPracticeNext, stage === 'answered' || stage === 'explaining' || stage === 'lost'],
    // A board of its own can show another position by now
    [ui.btnPracticeExplain, stage === 'answered' && (!practice.board.isOld || practice.board.isThere(moment))],
    [ui.btnPracticeHint, stage === 'asking' && (!message || practice.hints === 1)],
    [ui.btnPracticeAnswer, isOpen && !isWaiting(stage)],
  ]);
  const isNewRetry = ui.btnPracticeRetry.style.display === 'none' && shown.get(ui.btnPracticeRetry) === true;
  for (const [button, isShown] of shown) button.style.display = isShown ? '' : 'none';
  ui.btnPracticeRetry.textContent = stage === 'finished' ? 'Retry missed moves' : 'Try again';
  ui.btnPracticeNext.textContent = index + 1 < moments.length ? 'Next' : 'Finish';
  // A button that hides itself would take the keyboard focus with it. After a bad try, the next step is another one, not the answer.
  if (hadFocus && (isNewRetry || shown.get(document.activeElement as HTMLElement) === false)) {
    ([...shown].find(([, isShown]) => isShown)?.[0] ?? ui.btnPracticeEnd).focus();
  }
}

export function listenToPractice(): void {
  practice = null;
  listenToLine(ui.practiceLines);
  listenToLine(ui.moveReason);
  ui.btnPracticeRetry.addEventListener('click', () => {
    if (practice?.stage === 'finished') {
      begin(unsolved(), practice.board);
      return;
    }
    openQuestion();
  });
  ui.btnPracticeHint.addEventListener('click', () => void giveHint());
  ui.btnPracticeAnswer.addEventListener('click', () => void revealAnswer());
  ui.btnPracticeNext.addEventListener('click', next);
  ui.btnPracticeExplain.addEventListener('click', () => {
    if (!practice) return;
    setQuestionOpen(false);
    show('explaining', '');
    // After a good try, that is the move to learn about. After the answer, it is the mistake.
    const moment = practice.moments[practice.index];
    const isOnTry = practice.foundMove && (practice.board.isOld || (panel.currentMoveCtx?.moveUci === practice.tried && samePosition(panel.currentMoveCtx.fenBefore, moment.fenBefore)));
    if (isOnTry) callbacks.explainBoard();
    else if (practice.board.isOld) callbacks.explainMistake(moment);
    else callbacks.explainPly(moment.ply);
  });
  ui.btnPracticeEnd.addEventListener('click', () => {
    goToGame();
    endPractice(true);
  });
}
