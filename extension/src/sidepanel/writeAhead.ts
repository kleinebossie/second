/**
 * Prepares the text while the reader looks at a move, so that less is left to do at the click on Explain.
 *
 * Code does its part for every move, because that is little work. The model is a lot of work, so it only starts after a
 * sign that this reader wants a text, and every sign pays for one text. So at most one of them is written for nothing.
 */

import type { MoveContext } from '../core/moveResolution.js';
import { dropTextAhead, writeCoachText } from './coachText.js';
import { completeScores, onScores, type ScorePair } from './evaluation.js';
import { type ExplanationRun, findCodeText, isCurrentRun, prepareText } from './explanationRun.js';
import { makePreEvalKey } from './helpers.js';
import { getPromptBuilderModule } from './modelAccess.js';
import { panel } from './state.js';

interface Preparation {
  key: string;
  abortController: AbortController;
  /** Starts the model, once the notes are there. */
  startModel?: () => void;
}

let current: Preparation | null = null;

/** A sign that a click is near: the reader just got a text, or moves the pointer into the panel. */
export function expectClick(): void {
  panel.expectsClick = true;
  current?.startModel?.();
}

/** Another move, a locked page or a hidden window: nothing may go on for the move before. */
export function stopAhead(): void {
  current?.abortController.abort();
  current = null;
  dropTextAhead(panel.modelRunnerInstance);
}

/** Finds the text from code. Stockfish keeps its answers, so after a click the same work takes no time. Then it lets the model start. */
async function prepare(moveCtx: MoveContext, scores: ScorePair): Promise<void> {
  const key = makePreEvalKey(moveCtx);
  if (current?.key === key) {
    // The model can be there by now
    current.startModel?.();
    return;
  }
  stopAhead();
  const abortController = new AbortController();
  const own: Preparation = { key, abortController };
  current = own;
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
  const [evals, promptBuilder] = await Promise.all([completeScores(moveCtx, scores, 'low', abortController.signal), getPromptBuilderModule()]);
  if (!isCurrentRun(run)) return;
  const basis = prepareText(run, evals, promptBuilder);
  const code = await findCodeText(run, evals, basis);
  if (!code) return;
  own.startModel = () => {
    const runner = panel.modelRunnerInstance;
    if (!panel.expectsClick || !isCurrentRun(run) || !runner?.isModelLoaded() || panel.isGenerating || panel.isReloadingRuntime) return;
    panel.expectsClick = false;
    own.startModel = undefined;
    void writeCoachText(run, runner, basis, evals.evalBefore.pvs[0]?.moves[0], code);
  };
  own.startModel();
}

onScores((moveCtx, scores) => void prepare(moveCtx, scores).catch((err) => console.debug('Nothing was prepared:', err)));
