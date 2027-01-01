/** Prepares the text while the reader looks at a move, so that less is left to do at the click on Explain. */

import type { MoveContext } from '../core/moveResolution.js';
import { completeScores, onScores, type ScorePair } from './evaluation.js';
import { type ExplanationRun, findCodeText, isCurrentRun, prepareText } from './explanationRun.js';
import { makePreEvalKey } from './helpers.js';
import { getPromptBuilderModule } from './modelAccess.js';
import { panel } from './state.js';

let current: { key: string; abortController: AbortController } | null = null;

/** Another move, a locked page or a hidden window: nothing may go on for the move before. */
export function stopAhead(): void {
  current?.abortController.abort();
  current = null;
}

/** Finds the text from code. Stockfish keeps its answers, so after a click the same work takes no time. */
async function prepare(moveCtx: MoveContext, scores: ScorePair): Promise<void> {
  const key = makePreEvalKey(moveCtx);
  if (current?.key === key) return;
  stopAhead();
  const abortController = new AbortController();
  current = { key, abortController };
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
  if (isCurrentRun(run)) await findCodeText(run, evals, prepareText(run, evals, promptBuilder));
}

onScores((moveCtx, scores) => void prepare(moveCtx, scores).catch((err) => console.debug('Nothing was prepared:', err)));
