/** Engine scores: Cloud Eval and Stockfish, before and after the selected move. */

import { INITIAL_FEN } from 'chessops/fen';
import type { MoveReason } from '../core/moveReason.js';
import { StockfishEngine } from '../engine/stockfish.js';
import { CloudEvalClient } from '../engine/cloudEval.js';
import { classifyMoveVerdict, deriveEvalAfterSafe } from '../core/analysisInsights.js';
import { completeLine } from '../core/lineCompletion.js';
import { type MoveContext, resolveMoveContext } from '../core/moveResolution.js';
import type { BoardPageState, EngineEval } from '../types.js';
import { panel } from './state.js';
import { applyDefaultBoardArrows } from './board.js';
import { createProgressCoalescer, isUnsupportedVariant, makePreEvalKey, samePosition } from './helpers.js';
import { clearEngineIntelligence, renderEngineIntelligence, setStatusIndicator } from './view.js';

const SETTLE_MS = 300;

let preEvalTimer: ReturnType<typeof setTimeout> | null = null;
let preEvalAbortController: AbortController | null = null;
let preEvalKey: string | null = null;

// Controller Singletons (ModelRunner and promptBuilder are lazy-loaded to keep initial UI parse fast)
export const stockfish = new StockfishEngine();

export const cloudEval = new CloudEvalClient();

/**
 * Derives `evalAfter` directly from `evalBefore.pvs` when the played move matches
 * one of the evaluated top-N PVs with enough continuation depth (or terminal mate).
 */
export function deriveEvalAfterFromPv(
  evalBefore: EngineEval,
  moveUci: string | undefined,
  fenAfter: string | undefined
): EngineEval | null {
  return deriveEvalAfterSafe(evalBefore?.fen || '', moveUci, evalBefore, fenAfter);
}

export interface MoveScores {
  before: EngineEval;
  after: EngineEval;
  /** The threat behind the mistake, when the scores alone show no reason. */
  threat?: MoveReason;
}
type ReviewedScores = (moveCtx: MoveContext) => MoveScores | null;
let reviewedScores: ReviewedScores = () => null;

/** The review searched these moves already. Every other part of the panel takes its scores, so that the best move never changes. */
export function useReviewedScores(source: ReviewedScores): void {
  reviewedScores = source;
}

let scoresListener: (moveCtx: MoveContext, scores: ScorePair) => void = () => {};

/** Calls the listener when the reader stays on a move and its scores are there, before any click. */
export function onScores(listener: typeof scoresListener): void {
  scoresListener = listener;
}

/** The same for scores that were there at once. A reader who steps through the moves must not start anything. */
function tellWhenSettled(moveCtx: MoveContext, scores: ScorePair): void {
  preEvalTimer = setTimeout(() => {
    preEvalTimer = null;
    if (document.visibilityState !== 'hidden' && !panel.isGenerating) scoresListener(moveCtx, scores);
  }, SETTLE_MS);
}

export const reviewedScoresOf = (moveCtx: MoveContext): MoveScores | null => reviewedScores(moveCtx);

export function cancelLocalPreEval(preserveKey?: string): void {
  if (preEvalTimer !== null) {
    clearTimeout(preEvalTimer);
    preEvalTimer = null;
  }
  if (preserveKey && preEvalKey === preserveKey) {
    return;
  }
  if (preEvalAbortController) {
    preEvalAbortController.abort();
    preEvalAbortController = null;
  }
  preEvalKey = null;
}

/**
 * Speculatively pre-evaluates the selected position using LOCAL Stockfish ONLY
 * (`priority: 'low'`) so both instant eval/best-line previews AND subsequent
 * Explain Move runs feel immediate. Strictly gated to allowed standard-chess
 * pages, visible sidepanels, and positions that do not already have a restored
 * cached explanation & evaluation.
 */
export function scheduleLocalPreEval(moveCtx: MoveContext): void {
  const isHidden =
    typeof document !== 'undefined' && document.visibilityState === 'hidden';

  if (
    !panel.currentPageState?.isAllowed ||
    isUnsupportedVariant(panel.currentPageState.variant) ||
    (!panel.hasMoveSelected && !panel.canExplainPosition) ||
    !moveCtx.fenBefore ||
    isHidden ||
    panel.isGenerating ||
    panel.isWarmingModel
  ) {
    cancelLocalPreEval();
    return;
  }

  const targetKey = makePreEvalKey(moveCtx);

  // Never let speculative local Stockfish overwrite a restored cached explanation + eval (e.g. Cloud d42)
  if (
    panel.lastExplanation &&
    panel.currentEvalBefore &&
    makePreEvalKey(panel.currentMoveCtx) === targetKey
  ) {
    cancelLocalPreEval();
    return;
  }

  const reviewed = reviewedScores(moveCtx);
  if (reviewed) {
    cancelLocalPreEval();
    renderEngineIntelligence(moveCtx, reviewed.before, reviewed.after);
    applyDefaultBoardArrows();
    tellWhenSettled(moveCtx, { evalBefore: reviewed.before, evalAfter: reviewed.after });
    return;
  }

  // If cached evals already exist, display them immediately without waiting!
  const cachedCloudBefore = panel.currentSettings.cloudEval
    ? cloudEval.getCached?.(moveCtx.fenBefore)
    : null;
  const cachedSfBefore = stockfish.getCached?.(moveCtx.fenBefore, { multiPv: 3 });
  const existingBefore = cachedCloudBefore || cachedSfBefore;
  if (existingBefore) {
    const derivedAfter = moveCtx.fenAfter
      ? deriveEvalAfterFromPv(existingBefore, moveCtx.moveUci, moveCtx.fenAfter)
      : null;
    const existingAfter =
      derivedAfter ||
      (moveCtx.fenAfter
        ? (panel.currentSettings.cloudEval ? cloudEval.getCached?.(moveCtx.fenAfter) : null) ||
          stockfish.getCached?.(moveCtx.fenAfter, { multiPv: 1 })
        : null);
    renderEngineIntelligence(moveCtx, existingBefore, existingAfter);
    if (existingAfter || !moveCtx.moveUci) {
      applyDefaultBoardArrows();
      cancelLocalPreEval();
      tellWhenSettled(moveCtx, { evalBefore: existingBefore, evalAfter: existingAfter });
      return;
    }
  }

  if (
    preEvalKey === targetKey &&
    preEvalAbortController &&
    !preEvalAbortController.signal.aborted
  ) {
    return;
  }

  cancelLocalPreEval();

  const targetFen = moveCtx.fenBefore;
  const targetFenAfter = moveCtx.fenAfter;
  const targetMoveUci = moveCtx.moveUci;
  const settleMs = panel.currentSettings.cloudEval ? 450 : SETTLE_MS;
  preEvalTimer = setTimeout(() => {
    preEvalTimer = null;
    if (
      !panel.currentPageState?.isAllowed ||
      isUnsupportedVariant(panel.currentPageState.variant) ||
      (!panel.hasMoveSelected && !panel.canExplainPosition) ||
      (typeof document !== 'undefined' && document.visibilityState === 'hidden') ||
      panel.isGenerating ||
      panel.isWarmingModel
    ) {
      return;
    }
    if (panel.lastExplanation && panel.currentEvalBefore && makePreEvalKey(panel.currentMoveCtx) === targetKey) {
      return;
    }
    const latestCtx = resolveStateMoveContext(panel.currentPageState);
    if (makePreEvalKey(latestCtx) !== targetKey) {
      return;
    }
    const ctrl = new AbortController();
    preEvalAbortController = ctrl;
    preEvalKey = targetKey;
    void (async () => {
      const progressCoalescer = createProgressCoalescer((partial) => {
        if (
          ctrl.signal.aborted ||
          panel.isGenerating ||
          makePreEvalKey(panel.currentMoveCtx) !== targetKey ||
          (panel.lastExplanation && panel.currentEvalBefore)
        ) {
          return;
        }
        renderEngineIntelligence(latestCtx, partial, null, { isPartial: true });
      });
      try {
        const evalBefore =
          stockfish.getCached?.(targetFen, { multiPv: 3 }) ??
          (await stockfish.evaluate(targetFen, {
            multiPv: 3,
            priority: 'low',
            signal: ctrl.signal,
            onProgress: progressCoalescer.push,
          }));
        progressCoalescer.cancel();
        if (
          ctrl.signal.aborted ||
          !panel.currentPageState?.isAllowed ||
          panel.isGenerating ||
          panel.isWarmingModel ||
          (typeof document !== 'undefined' && document.visibilityState === 'hidden') ||
          makePreEvalKey(panel.currentMoveCtx) !== targetKey ||
          (panel.lastExplanation && panel.currentEvalBefore)
        ) {
          return;
        }

        let evalAfter: EngineEval | null = null;
        if (targetFenAfter && targetMoveUci) {
          evalAfter =
            deriveEvalAfterFromPv(evalBefore, targetMoveUci, targetFenAfter) ??
            stockfish.getCached?.(targetFenAfter, { multiPv: 1 }) ??
            null;
          if (!evalAfter) {
            renderEngineIntelligence(latestCtx, evalBefore, null, { isPartial: true });
            evalAfter = await stockfish.evaluate(targetFenAfter, {
              multiPv: 1,
              priority: 'low',
              signal: ctrl.signal,
            });
          }
        }
        if (
          ctrl.signal.aborted ||
          !panel.currentPageState?.isAllowed ||
          panel.isGenerating ||
          makePreEvalKey(panel.currentMoveCtx) !== targetKey ||
          (panel.lastExplanation && panel.currentEvalBefore)
        ) {
          return;
        }
        const late = reviewedPair(latestCtx);
        renderEngineIntelligence(latestCtx, late?.evalBefore ?? evalBefore, late?.evalAfter ?? evalAfter);
        applyDefaultBoardArrows();
        scoresListener(latestCtx, late ?? { evalBefore, evalAfter });
      } catch {
        // The row waits for a score that will not come
        const isCurrent = makePreEvalKey(panel.currentMoveCtx) === targetKey;
        if (isCurrent && !ctrl.signal.aborted && !panel.isGenerating) clearEngineIntelligence();
      } finally {
        progressCoalescer.cancel();
        if (preEvalAbortController === ctrl) {
          preEvalAbortController = null;
          preEvalKey = null;
        }
      }
    })();
  }, settleMs);
}

export function resolveStateMoveContext(state: BoardPageState): MoveContext {
  const line =
    state.activeLine && state.activeLine.length > 0 ? state.activeLine : undefined;
  const moves = line ?? state.moves ?? [];
  const activePly = line ? line.length : state.activePly;
  if (panel.shownMistake && !activePly && !state.selectedMoveSan && samePosition(state.initialFen ?? INITIAL_FEN, panel.shownMistake.fenBefore)) return panel.shownMistake;
  return resolveMoveContext(
    moves,
    activePly,
    state.selectedMoveSan,
    state.fen,
    state.initialFen
  );
}

async function getPositionEvaluation(
  fen: string,
  signal?: AbortSignal,
  options: {
    multiPv?: number;
    useAuxWorker?: boolean;
    skipCloudEval?: boolean;
    priority?: 'high' | 'low';
    onCloudMiss?: () => void;
    onProgress?: (partial: EngineEval) => void;
  } = {}
): Promise<EngineEval> {
  if (signal?.aborted) {
    throw new Error('Evaluation aborted');
  }
  const multiPv = options.multiPv ?? 3;
  const priority = options.priority ?? 'high';
  const useCloud = panel.currentSettings.cloudEval && !options.skipCloudEval;
  const runLocalSf = (sfSignal?: AbortSignal) => {
    return options.useAuxWorker && typeof stockfish.evaluateAux === 'function'
      ? stockfish.evaluateAux(fen, { signal: sfSignal, multiPv, priority })
      : stockfish.evaluate(fen, {
          signal: sfSignal,
          multiPv,
          priority,
          onProgress: options.onProgress,
        });
  };

  if (useCloud) {
    const cachedCloud = cloudEval.getCached?.(fen);
    if (cachedCloud) {
      return { ...cachedCloud, fen };
    }
  }

  const cachedSf = stockfish.getCached?.(fen, { multiPv });
  const cloudUnavailable =
    !useCloud ||
    Boolean(cloudEval.isInCooldown?.()) ||
    Boolean(cloudEval.isPositionNegativeCached?.(fen));

  if (cloudUnavailable) {
    if (cachedSf) {
      return cachedSf;
    }
    setStatusIndicator('Stockfish...', 'busy');
    options.onCloudMiss?.();
    return await runLocalSf(signal);
  }

  if (cachedSf) {
    setStatusIndicator('Evaluating...', 'busy');
    const cloudController = new AbortController();
    const onParentAbort = () => cloudController.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });
    let capTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const cloudRes = await Promise.race<EngineEval | null>([
        cloudEval.getEvaluation(fen, { signal: cloudController.signal }).catch(() => null),
        new Promise<null>((resolve) => {
          capTimer = setTimeout(() => {
            capTimer = null;
            cloudController.abort();
            resolve(null);
          }, 300);
        }),
      ]);
      if (signal?.aborted) {
        throw new Error('Evaluation aborted');
      }
      if (cloudRes) {
        return cloudRes;
      }
      options.onCloudMiss?.();
      return cachedSf;
    } finally {
      if (capTimer !== null) clearTimeout(capTimer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  setStatusIndicator('Evaluating...', 'busy');
  const cloudController = new AbortController();
  const sfController = new AbortController();
  const onParentAbort = () => {
    cloudController.abort();
    sfController.abort();
  };
  signal?.addEventListener('abort', onParentAbort, { once: true });

  let cloudMissNotified = false;
  const notifyCloudMissOnce = () => {
    if (!cloudMissNotified && !cloudController.signal.aborted) {
      cloudMissNotified = true;
      options.onCloudMiss?.();
    }
  };

  const cloudPromise = cloudEval
    .getEvaluation(fen, { signal: cloudController.signal })
    .then((res) => {
      if (!res) notifyCloudMissOnce();
      return res;
    })
    .catch(() => {
      notifyCloudMissOnce();
      return null;
    });
  const sfPromise = runLocalSf(sfController.signal);
  void sfPromise.catch(() => {});

  try {
    type RaceOutcome =
      | { source: 'cloud'; res: EngineEval | null }
      | { source: 'sf'; res: EngineEval }
      | { source: 'sf_err'; err: unknown };

    const winner = await Promise.race<RaceOutcome>([
      cloudPromise.then((res) => ({ source: 'cloud' as const, res })),
      sfPromise.then(
        (res) => ({ source: 'sf' as const, res }),
        (err) => ({ source: 'sf_err' as const, err })
      ),
    ]);

    if (winner.source === 'cloud') {
      if (winner.res) {
        sfController.abort();
        return winner.res;
      }
      return await sfPromise;
    }
    if (winner.source === 'sf') {
      cloudController.abort();
      return winner.res;
    }

    const fallbackCloud = await cloudPromise;
    if (fallbackCloud) {
      return fallbackCloud;
    }
    throw winner.err;
  } catch (err) {
    cloudController.abort();
    sfController.abort();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export interface ScorePair {
  evalBefore: EngineEval;
  evalAfter: EngineEval | null;
}

function reviewedPair(moveCtx: MoveContext): ScorePair | null {
  const reviewed = reviewedScores(moveCtx);
  return reviewed && { evalBefore: reviewed.before, evalAfter: reviewed.after };
}

/** The same scores as the early evaluation finds, for a move that is not on the board yet. */
export async function searchAhead(moveCtx: MoveContext, signal: AbortSignal): Promise<ScorePair> {
  const known = reviewedPair(moveCtx);
  if (known) return known;
  const search = (fen: string, multiPv: number) =>
    (panel.currentSettings.cloudEval && cloudEval.getCached(fen)) || stockfish.evaluate(fen, { multiPv, priority: 'low', signal });
  const evalBefore = await search(moveCtx.fenBefore, 3);
  const evalAfter = deriveEvalAfterFromPv(evalBefore, moveCtx.moveUci, moveCtx.fenAfter) ?? (moveCtx.fenAfter ? await search(moveCtx.fenAfter, 1) : null);
  return { evalBefore, evalAfter };
}

/** The scores before and after a move: those of the review, or else new ones. */
export async function evaluateMovePair(moveCtx: MoveContext, signal: AbortSignal, thisEpoch: number): Promise<ScorePair> {
  const known = reviewedPair(moveCtx);
  if (known) {
    cancelLocalPreEval();
    return known;
  }
  const pair = await searchMovePair(moveCtx, signal, thisEpoch);
  return completeScores(moveCtx, pair, 'high', signal);
}

/** The scores with lines that are long enough for the reason of a mistake. */
export async function completeScores(moveCtx: MoveContext, pair: ScorePair, priority: 'high' | 'low', signal: AbortSignal): Promise<ScorePair> {
  const full = pair.evalAfter ? await completeMistake(moveCtx, pair.evalBefore, pair.evalAfter, priority, signal) : pair;
  // The review can have finished during the search
  return reviewedPair(moveCtx) ?? full;
}

/** The reason of a mistake is read from the lines, so they must be as long as in a review. Then every screen gives the same reason. */
async function completeMistake(moveCtx: MoveContext, evalBefore: EngineEval, evalAfter: EngineEval, priority: 'high' | 'low', signal: AbortSignal): Promise<ScorePair & { evalAfter: EngineEval }> {
  const { fenBefore, fenAfter, moveUci } = moveCtx;
  if (!fenAfter || !moveUci) return { evalBefore, evalAfter };
  const { tone } = classifyMoveVerdict(evalBefore, evalAfter, fenBefore.split(' ')[1] === 'b' ? 'black' : 'white', moveUci, fenAfter);
  if (!['inaccuracy', 'mistake', 'blunder'].includes(tone)) return { evalBefore, evalAfter };
  const search = (fen: string) => stockfish.evaluate(fen, { depth: 12, timeMs: 150, multiPv: 1, priority, signal }).catch(() => null);
  return { evalBefore: await completeLine(fenBefore, evalBefore, search), evalAfter: await completeLine(fenAfter, evalAfter, search) };
}

/** A search that already runs for the same move goes on. Only the end of this one stops the early evaluation. */
async function searchMovePair(moveCtx: MoveContext, signal: AbortSignal, thisEpoch: number): Promise<ScorePair> {
  const afterController = new AbortController();
  const onParentAbort = () => afterController.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });

  const parallelAfter: { promise: Promise<EngineEval> | null } = { promise: null };
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  const clearGraceTimer = () => {
    if (graceTimer !== null) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
  };

  const canUseParallelAux =
    !stockfish.isUsingMultiThread?.() && typeof stockfish.evaluateAux === 'function';
  let beforeMissedCloud = false;

  const startParallelAfter = () => {
    clearGraceTimer();
    if (
      parallelAfter.promise ||
      !moveCtx.fenAfter ||
      !moveCtx.moveUci ||
      signal.aborted ||
      !canUseParallelAux
    ) {
      return;
    }
    const p = stockfish.evaluateAux(moveCtx.fenAfter, {
      multiPv: 1,
      priority: 'high',
      signal: afterController.signal,
    });
    void p.catch(() => {});
    parallelAfter.promise = p;
  };

  if (canUseParallelAux && panel.currentSettings.cloudEval && moveCtx.fenAfter && moveCtx.moveUci) {
    graceTimer = setTimeout(() => {
      graceTimer = null;
      startParallelAfter();
    }, 250);
  }

  const progressCoalescer = createProgressCoalescer((partial) => {
    if (thisEpoch === panel.generationEpoch && !signal.aborted) {
      renderEngineIntelligence(moveCtx, partial, null, { isPartial: true });
    }
  });

  try {
    const evalBefore = await getPositionEvaluation(moveCtx.fenBefore, signal, {
      multiPv: 3,
      priority: 'high',
      onCloudMiss: () => {
        beforeMissedCloud = true;
        startParallelAfter();
      },
      onProgress: progressCoalescer.push,
    });
    progressCoalescer.cancel();
    clearGraceTimer();
    if (thisEpoch !== panel.generationEpoch || signal.aborted) {
      afterController.abort();
      return { evalBefore, evalAfter: null };
    }

    if (!moveCtx.fenAfter || !moveCtx.moveUci) {
      afterController.abort();
      return { evalBefore, evalAfter: null };
    }

    const derivedAfter = deriveEvalAfterFromPv(evalBefore, moveCtx.moveUci, moveCtx.fenAfter);
    if (derivedAfter) {
      afterController.abort();
      return { evalBefore, evalAfter: derivedAfter };
    }

    // When the second worker fails, the first one does this search too
    const parallelResult = await parallelAfter.promise?.catch(() => null);
    if (parallelResult) return { evalBefore, evalAfter: parallelResult };

    const evalAfter = await getPositionEvaluation(moveCtx.fenAfter, signal, {
      multiPv: 1,
      priority: 'high',
      useAuxWorker: false,
      skipCloudEval: beforeMissedCloud,
    });
    return { evalBefore, evalAfter };
  } catch (err) {
    progressCoalescer.cancel();
    clearGraceTimer();
    afterController.abort();
    throw err;
  } finally {
    progressCoalescer.cancel();
    clearGraceTimer();
    cancelLocalPreEval();
    signal.removeEventListener('abort', onParentAbort);
  }
}
