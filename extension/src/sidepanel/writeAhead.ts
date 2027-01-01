/**
 * Prepares the text while the reader looks at a move, so that less is left to do at the click on Explain.
 *
 * Code does its part for every move, because that is little work. The model is a lot of work, so it only starts after a
 * sign that this reader wants a text, and every sign pays for one text. So at most one of them is written for nothing.
 *
 * A reader who goes through the moves, or through those of one side, will ask about the next one. That one is prepared
 * while they read. Someone who jumps to other moves pays nothing for this.
 */

import type { MoveContext } from '../core/moveResolution.js';
import { dropTextAhead, writeCoachText } from './coachText.js';
import { getCachedExplanation, makeExplanationCacheKey } from '../storage/explanationCache.js';
import { completeScores, onScores, resolveStateMoveContext, type ScorePair, searchAhead } from './evaluation.js';
import { EXPLANATION_LEVEL, type ExplanationRun, findCodeText, isCurrentRun, prepareText } from './explanationRun.js';
import { makePreEvalKey } from './helpers.js';
import { getPromptBuilderModule } from './modelAccess.js';
import { panel } from './state.js';

/** Someone who stays this long after a text is reading it. */
const READING_MS = 1000;

interface Preparation {
  key: string;
  run: ExplanationRun;
  /** Starts the model, once the notes are there. */
  startModel?: () => void;
}

let current: Preparation | null = null;
/** The half move of the last text. */
let lastPly = 0;

/** A sign that a click is near: the reader just got a text, or moves the pointer into the panel. */
export function expectClick(): void {
  panel.expectsClick = true;
  current?.startModel?.();
}

/** Another move, a locked page or a hidden window: nothing may go on for the move before. */
export function stopAhead(): void {
  current?.run.abortController.abort();
  current = null;
  dropTextAhead(panel.modelRunnerInstance);
}

/** The reader goes to another move. Only what was prepared for that move goes on. */
export function followReader(moveCtx: MoveContext): void {
  if (current?.key !== makePreEvalKey(moveCtx)) stopAhead();
}

/**
 * Finds the text from code. Stockfish keeps its answers, so after a click the same work takes no time. Then it lets the
 * model start. Without scores, the move is the next one and the reader still reads the text about the move before it.
 */
async function prepare(moveCtx: MoveContext, scores?: ScorePair): Promise<void> {
  const key = makePreEvalKey(moveCtx);
  if (current?.key === key && isCurrentRun(current.run)) {
    // The model can be there by now
    current.startModel?.();
    return;
  }
  stopAhead();
  const abortController = new AbortController();
  // A click makes the epoch higher, and from then on the run of that click does the work
  const run: ExplanationRun = {
    epoch: panel.generationEpoch,
    abortController,
    moveCtx,
    isPositionMode: !moveCtx.moveSan || !moveCtx.fenAfter,
    detail: 'short',
    cacheKey: '',
    temperature: 0,
    needsModel: false,
    isStandIn: false,
    isAhead: true,
    modelError: null,
  };
  const own: Preparation = { key, run };
  current = own;
  if (!scores) {
    await new Promise((resolve) => setTimeout(resolve, READING_MS));
    const known = await getCachedExplanation(makeExplanationCacheKey(moveCtx.fenBefore, moveCtx.moveUci, EXPLANATION_LEVEL, 'short', panel.currentSettings.cloudEval));
    if (known || !isCurrentRun(run)) return;
  }
  const pair = scores ?? (await searchAhead(moveCtx, abortController.signal));
  if (!isCurrentRun(run)) return;
  const [evals, promptBuilder] = await Promise.all([completeScores(moveCtx, pair, 'low', abortController.signal), getPromptBuilderModule()]);
  if (!isCurrentRun(run)) return;
  const basis = prepareText(run, evals, promptBuilder);
  const code = await findCodeText(run, evals, basis);
  if (!code) return;
  own.startModel = () => {
    const runner = panel.modelRunnerInstance;
    if (!isCurrentRun(run) || !runner?.isModelLoaded() || panel.isGenerating || panel.isReloadingRuntime) return;
    // The text that the reader has read pays for the next one
    if (scores) {
      if (!panel.expectsClick) return;
      panel.expectsClick = false;
    }
    own.startModel = undefined;
    writeCoachText(run, runner, basis, evals.evalBefore.pvs[0]?.moves[0], code).catch(logFailure);
  };
  own.startModel();
}

const logFailure = (err: unknown) => console.debug('Nothing was prepared:', err);

/** After two texts in a row that are one or two half moves apart, prepares the move that comes next in that way. */
export function prepareNext(): void {
  const state = panel.currentPageState;
  const moves = state?.moves ?? [];
  const ply = state?.activeLine?.length || state?.activePly || 0;
  const step = ply - lastPly;
  const next = ply + step;
  lastPly = ply;
  if (step !== 1 && step !== 2) return;
  const isInGame = ply > 0 && next <= moves.length && (state?.activeLine ?? []).every((san, i) => san === moves[i]);
  if (!state?.isAllowed || !isInGame || panel.isPracticing) return;
  prepare(resolveStateMoveContext({ ...state, activeLine: undefined, activePly: next, selectedMoveSan: moves[next - 1], fen: undefined })).catch(logFailure);
}

onScores((moveCtx, scores) => void prepare(moveCtx, scores).catch(logFailure));
