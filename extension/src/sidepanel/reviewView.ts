/** Draws the game review: the sides, the win chance graph and the moves worth another look. */

import type { Color } from 'chessops/types';
import { formatMultiPvLines } from '../core/analysisInsights.js';
import {
  formatLine,
  inGameOrder,
  isSerious,
  keyMoments,
  MOMENT_GLYPHS,
  type ReviewedMove,
  reviewSides,
  startChance,
  whiteChanceAfter,
} from '../core/gameReview.js';
import { findMoveReason } from '../core/moveReason.js';
import type { EngineEval } from '../types.js';
import { ui } from './elements.js';
import { escapeHtml, formatMoveWithNumber, plyFromFen } from './highlighter.js';
import type { MoveScores } from './evaluation.js';

/** What the panel shows about one game. */
export interface ReviewModel {
  status: 'ready' | 'checking' | 'running' | 'done' | 'failed';
  /** Number of moves of both sides together. */
  length: number;
  /** One entry per ply. Undefined until the engine has judged it. */
  moves: (ReviewedMove | undefined)[];
  /** The scores of the last position. */
  final: EngineEval | null;
  /** 0 to 1 while the review runs. */
  progress: number;
  names: Record<Color, string>;
  side: Color;
  resignedBy: Color | undefined;
  canTryMoves: boolean;
  /** The list tells what each mistake cost. It folds when a move is explained. */
  isExpanded: boolean;
  /** The scores behind the verdicts of the second look, and of moves that Explain judged. */
  scores: Map<number, MoveScores>;
  /** The ply on the board, 0 for the start position, undefined for a move outside the game. */
  selectedPly: number | undefined;
}

/** The folded list shares a row with the buttons. One button shows the rest. */
const MOMENT_LIMIT = 2;
/** With this many mistakes and blunders, nobody has time for the inaccuracies too. */
const ENOUGH_SERIOUS = 3;
const PRACTICE_LIMIT = 5;
/** From this win chance on, giving up was a mistake too. */
const WINNING_CHANCE = 70;

const sideName = (color: Color): string => (color === 'white' ? 'White' : 'Black');
const labelPly = (m: ReviewedMove): string => formatMoveWithNumber(m.san, plyFromFen(m.fenBefore));
const judged = (model: ReviewModel): ReviewedMove[] => model.moves.filter((m) => m !== undefined);
const percent = (x: number): string => `${Math.round(x)}%`;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const describeMove = (m: ReviewedMove): string =>
  `${labelPly(m)}: ${sideName(m.color)}'s win chance ${percent(m.chanceBefore)} → ${percent(m.chanceAfter)}`;

const drawn = new WeakMap<HTMLElement, string>();
/** Writes only what changed. A button that is replaced between press and release loses the click, and also its focus. */
function setHtml(el: HTMLElement, html: string): void {
  if (drawn.get(el) === html) return;
  drawn.set(el, html);
  el.innerHTML = html;
}

function drawGraph(model: ReviewModel): void {
  const moves = judged(model);
  const width = model.length;
  const first = model.moves[0];
  const points = moves.map((m) => [m.ply, 100 - whiteChanceAfter(m)] as const);
  if (first) points.unshift([0, 100 - startChance(first)]);
  const path = points.length > 1 ? `M0,100 ${points.map(([x, y]) => `L${x},${y.toFixed(1)}`).join(' ')} L${points[points.length - 1][0]},100 Z` : '';
  ui.reviewGraphSvg.setAttribute('viewBox', `0 0 ${width} 100`);
  ui.reviewGraphArea.setAttribute('d', path);
  ui.reviewGraph.setAttribute('aria-valuemax', String(width));
  const dots = (model.status === 'done' ? keyMoments(moves, model.side) : [])
    .filter(isSerious)
    .map((m) => `<span class="review-dot is-${m.tone}" style="left:${((m.ply / width) * 100).toFixed(2)}%;top:${(100 - whiteChanceAfter(m)).toFixed(1)}%"></span>`);
  setHtml(ui.reviewGraphDots, dots.join(''));
}

function drawSelection(model: ReviewModel): void {
  const { selectedPly: ply } = model;
  ui.reviewGraphCursor.style.display = ply === undefined ? 'none' : '';
  ui.reviewGraphCursor.style.left = `${((ply ?? 0) / model.length) * 100}%`;
  const move = ply ? model.moves[ply - 1] : undefined;
  ui.reviewGraph.setAttribute('aria-valuenow', String(ply ?? 0));
  ui.reviewGraph.setAttribute('aria-valuetext', move ? describeMove(move) : ply === 0 ? 'Start of the game' : 'A move outside the game');
  for (const button of ui.reviewMoments.querySelectorAll<HTMLElement>('.review-moment')) {
    button.setAttribute('aria-current', String(Number(button.dataset.ply) === ply));
  }
}

function drawSides(model: ReviewModel): void {
  const sides = reviewSides(judged(model));
  for (const color of ['white', 'black'] as const) {
    const button = color === 'white' ? ui.btnReviewWhite : ui.btnReviewBlack;
    const { accuracy } = sides[color];
    button.setAttribute('aria-pressed', String(model.side === color));
    const accuracyText = accuracy === null || model.status !== 'done' ? '&nbsp;' : `${percent(accuracy)} accuracy`;
    setHtml(
      button,
      `<span class="review-side-name"><span class="review-side-dot is-${color}" aria-hidden="true"></span><span class="review-side-text">${escapeHtml(model.names[color])}</span></span><span class="review-side-accuracy">${accuracyText}</span>`
    );
  }
}

export function showMoveUnderPointer(model: ReviewModel, ply: number): void {
  const move = ply ? model.moves[ply - 1] : undefined;
  ui.reviewGraph.title = move ? describeMove(move) : '';
}

/** For screen readers. The marks on the moves say the same. */
export function summarizeMistakes(model: ReviewModel): string {
  const moments = keyMoments(judged(model), model.side);
  const [blunders, mistakes, inaccuracies] = ['blunder', 'mistake', 'inaccuracy'].map((tone) => moments.filter((m) => m.tone === tone).length);
  return `${plural(blunders, 'blunder')}, ${plural(mistakes, 'mistake')}, ${plural(inaccuracies, 'inaccuracy', 'inaccuracies')}`;
}

/** Someone who resigns in a winning position learns more from that than from any mistake before it. */
function describeResignation({ resignedBy, final, moves }: ReviewModel): string {
  const last = moves[moves.length - 1];
  if (!resignedBy || !final || !last) return '';
  const chance = last.color === resignedBy ? last.chanceAfter : 100 - last.chanceAfter;
  if (chance < WINNING_CHANCE) return '';
  const name = sideName(resignedBy);
  const best = last.color === resignedBy ? undefined : formatMultiPvLines(last.fenAfter, final, 1)[0];
  return `${name} resigned while winning (${percent(chance)} win chance).${best ? ` Best move: ${formatLine(last.fenAfter, [best.firstSan])}.` : ''}`;
}

/** The moves in the list, the most expensive one first. */
function listedMoments(model: ReviewModel): ReviewedMove[] {
  const all = keyMoments(judged(model), model.side);
  const serious = all.filter(isSerious);
  return serious.length >= ENOUGH_SERIOUS ? serious : all;
}

const reasons = new WeakMap<MoveScores, string>();
/** What the mistake cost, in a few words. */
function describeCost(model: ReviewModel, m: ReviewedMove): string {
  const chances = `win chance ${percent(m.chanceBefore)} → ${percent(m.chanceAfter)}`;
  const scores = model.scores.get(m.ply);
  if (!scores) return chances;
  let cost = reasons.get(scores);
  if (cost === undefined) {
    cost = (findMoveReason(m, scores.before, scores.after) ?? scores.threat)?.text ?? chances;
    reasons.set(scores, cost);
  }
  return cost;
}

/** The folded list keeps the move that is being explained, and the one that comes next. */
function foldMoments(all: ReviewedMove[], selectedPly: number | undefined): ReviewedMove[] {
  const inOrder = inGameOrder(all);
  const index = inOrder.findIndex((m) => m.ply === selectedPly);
  if (index < 0) return inGameOrder(all.slice(0, MOMENT_LIMIT));
  const start = Math.min(index, inOrder.length - MOMENT_LIMIT);
  return inOrder.slice(start, start + MOMENT_LIMIT);
}

function drawMoments(model: ReviewModel): void {
  const isDone = model.status === 'done';
  // The first look can blame a move that the second one clears
  const all = isDone ? listedMoments(model) : [];
  // A button for one more move would take the place of that move
  const hidden = all.length > MOMENT_LIMIT + 1 ? all.length - MOMENT_LIMIT : 0;
  const moments = model.isExpanded || !hidden ? inGameOrder(all) : foldMoments(all, model.selectedPly);
  ui.reviewMoments.classList.toggle('is-list', model.isExpanded && moments.length > 0);
  const chips = moments.map((m) => {
    const cost = model.isExpanded ? `<span class="review-cost">${escapeHtml(describeCost(model, m))}</span>` : '';
    return `<button type="button" class="review-moment is-${m.tone}" data-ply="${m.ply}" title="${escapeHtml(describeMove(m))}" aria-label="${escapeHtml(`${labelPly(m)}, ${m.verdict}, ${describeCost(model, m).replace(' → ', ' to ')}`)}"><span>${escapeHtml(labelPly(m))}</span><b>${MOMENT_GLYPHS[m.tone]}</b>${cost}</button>`;
  });
  const focusedPly = (document.activeElement as HTMLElement | null)?.dataset.ply;
  setHtml(ui.reviewMoments, chips.join('') || (isDone ? `<p class="review-empty">No costly mistakes by ${sideName(model.side)}.</p>` : ''));

  if (focusedPly && !document.activeElement?.closest('.review-moment')) {
    (ui.reviewMoments.querySelector<HTMLElement>(`[data-ply="${focusedPly}"]`) ?? ui.reviewGraph).focus();
  }

  ui.btnReviewAll.style.display = hidden ? '' : 'none';
  ui.btnReviewAll.textContent = model.isExpanded ? 'Fewer' : `+${hidden} more`;
  ui.btnReviewAll.title = model.isExpanded ? '' : `Show ${hidden} more moves`;
  ui.btnReviewAll.setAttribute('aria-label', model.isExpanded ? 'Show fewer moves' : `Show ${hidden} more`);
  ui.btnReviewAll.setAttribute('aria-expanded', String(model.isExpanded));
  ui.btnReviewPractice.style.display = isDone && momentsToPractice(model).length > 0 ? '' : 'none';
  ui.btnReviewPractice.title = model.canTryMoves ? '' : 'Opens each position on lichess.org';
}

/** The mistakes that cost the most, in the order of the game. */
export function momentsToPractice(model: ReviewModel): ReviewedMove[] {
  // Without a second look, the move can turn out to be the best one
  const moments = keyMoments(judged(model), model.side).filter((m) => model.scores.has(m.ply));
  const serious = moments.filter(isSerious);
  return inGameOrder((serious.length > 0 ? serious : moments).slice(0, PRACTICE_LIMIT));
}

/** Shows the review, or only the button that starts it. Null hides both. */
export function renderReview(model: ReviewModel | null, isPracticing = false): void {
  ui.reviewPanel.style.display = model ? '' : 'none';
  ui.appShell.classList.toggle('has-review', model?.status === 'running' || model?.status === 'done');
  if (!model) {
    // The panel can still offer old mistakes
    for (const el of [ui.btnReviewStart, ui.reviewProgress, ui.reviewBody]) el.style.display = 'none';
    return;
  }
  const { status } = model;
  const isRunning = status === 'running';
  const isDone = status === 'done';
  ui.btnReviewStart.style.display = isRunning || isDone ? 'none' : '';
  ui.btnReviewStart.disabled = status === 'checking';
  ui.reviewStartNote.textContent =
    status === 'failed' ? 'Stockfish stopped. Try again.' : status === 'checking' ? 'Checking the page...' : '';
  ui.reviewProgress.style.display = isRunning ? '' : 'none';
  ui.reviewProgressFill.style.width = percent(model.progress * 100);
  ui.reviewProgressTrack.setAttribute('aria-valuenow', String(Math.round(model.progress * 100)));
  const hasBody = (isRunning && model.moves[0] !== undefined) || isDone;
  ui.reviewBody.style.display = hasBody && !isPracticing ? '' : 'none';
  if (!hasBody) return;
  drawSides(model);
  drawGraph(model);
  drawMoments(model);
  drawSelection(model);
  renderReviewNote(model);
}

/** A message, or what was special about the end of the game. */
export function renderReviewNote(model: ReviewModel, message?: string): void {
  const text = message ?? (model.status === 'done' ? describeResignation(model) : '');
  if (ui.reviewNote.textContent !== text) ui.reviewNote.textContent = text;
}
