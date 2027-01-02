/** The steps of one explanation: load the model, write the text, check it, save it and show it. */

import type { ModelRunner } from '../runtime/modelRunner.js';
import { MODEL_NAME } from '../runtime/modelShards.js';
import { describeError, formatFriendlyError, isModelBlocked, relaxedSimdMessage } from '../runtime/platform.js';
import type { GenerationMetrics } from '../runtime/tokenStream.js';
import { saveSettings } from '../storage/settings.js';
import { type CachedExplanationEntry, putCachedExplanation } from '../storage/explanationCache.js';
import { classifyMoveVerdict } from '../core/analysisInsights.js';
import type { MoveContext } from '../core/moveResolution.js';
import { describeGameEnd } from '../core/moveReason.js';
import { type CodeText, type Search, writeCodeText } from '../core/openingSentence.js';
import { addFrame, dropFrame, type Frame, frameOf } from '../core/plans.js';
import { writePositionText } from '../core/positionText.js';
import { proveMove, provePosition, type Walk, type WalkInput, walkMove, walkPosition } from '../core/walkthrough.js';
import type { EngineEval } from '../types.js';
import { applyDefaultBoardArrows } from './board.js';
import { ui } from './elements.js';
import { cancelLocalPreEval, reviewedScoresOf, stockfish } from './evaluation.js';
import { isNearBottom } from './helpers.js';
import { getPromptBuilderModule, updateSettingsModelCard } from './modelAccess.js';
import { checkModelBanner } from './modelBanner.js';
import { type CoachLevel, panel } from './state.js';
import {
  announce,
  clearEngineIntelligence,
  renderCommentary,
  renderEngineIntelligence,
  renderErrorState,
  renderLoadingState,
  renderPlaceholder,
  setDockMode,
  setHeaderVerdict,
  setLongerButtonState,
  setRatingVoteState,
  setRestingStatus,
  setStatusIndicator,
  showModelAdvice,
} from './view.js';

export const EXPLANATION_LEVEL: CoachLevel = 'club';

/** Everything that is fixed when the user asks for an explanation. */
export interface ExplanationRun {
  /** A newer run or a stop makes `panel.generationEpoch` higher. */
  epoch: number;
  abortController: AbortController;
  moveCtx: MoveContext;
  /** No move is selected, so the text is about the position. */
  isPositionMode: boolean;
  detail: 'short' | 'long';
  cacheKey: string;
  temperature: number;
  /** Code writes the same text every time, so only the model can write a new one. */
  needsModel: boolean;
  /** Code wrote this text because the model was not ready or failed. The model writes it later. */
  isStandIn: boolean;
  /** Nobody clicked yet, so nothing may show and every other search goes first. */
  isAhead?: boolean;
  /** Why the model could not start or write. */
  modelError: unknown;
}

/** The explanation, from the model or from code. */
export interface WrittenExplanation {
  text: string;
  /** What the reader sees around the text. The model and the checks only know the text. */
  frame: Frame;
  prompt: string;
  metrics?: GenerationMetrics;
  verdict: ReturnType<typeof classifyMoveVerdict> | null;
}

interface MoveEvals {
  evalBefore: EngineEval;
  evalAfter: EngineEval | null;
}

/** False when the user stopped this run or chose another move. */
export const isCurrentRun = (run: ExplanationRun): boolean => run.epoch === panel.generationEpoch && !run.abortController.signal.aborted;

/** Removes the text, the rating and the buttons that belong to an explanation. */
export function resetExplanation(): void {
  panel.lastExplanation = null;
  panel.currentVote = null;
  setRatingVoteState(null, false);
  setLongerButtonState('idle');
  setDockMode(false);
}

/** A saved text can be about another best move or verdict than the review shows. Then it needs a new one. */
export function fitsReview(entry: CachedExplanationEntry, moveCtx: MoveContext): boolean {
  const reviewed = reviewedScoresOf(moveCtx);
  if (!reviewed) return true;
  const bestOf = (scores?: EngineEval | null) => scores?.pvs[0]?.moves[0];
  return entry.verdict === readVerdict(moveCtx, reviewed.before, reviewed.after)?.verdict && bestOf(entry.evalBefore) === bestOf(reviewed.before);
}

export function applyCachedEntryToUi(
  entry: CachedExplanationEntry,
  moveCtx: MoveContext
): void {
  if (entry.verdict) {
    setHeaderVerdict(entry.verdict);
  }
  if (entry.evalBefore) {
    // Cancel any pending local Stockfish pre-eval so it cannot overwrite restored Cloud eval/verdict
    cancelLocalPreEval();
    const reviewed = reviewedScoresOf(moveCtx);
    renderEngineIntelligence(moveCtx, reviewed?.before ?? entry.evalBefore, reviewed?.after ?? entry.evalAfter ?? null);
    applyDefaultBoardArrows();
  } else if (!panel.currentEvalBefore) {
    clearEngineIntelligence();
  }
  renderCommentary(entry.text, moveCtx);
  ui.proseScrollContainer.scrollTop = 0;
  setRestingStatus();

  panel.lastExplanation = {
    id: entry.explanationId,
    cacheKey: entry.key,
    fen: entry.fenBefore,
    move: entry.moveSan || moveCtx.moveSan || 'position',
    prompt: entry.prompt || '',
    text: entry.text,
    level: EXPLANATION_LEVEL,
    detail: (entry.detail === 'long' ? 'long' : 'short') as 'short' | 'long',
  };
  panel.currentVote = entry.vote ?? null;
  panel.hasLongerText = panel.lastExplanation.detail === 'long' || walkOn(moveCtx, entry, dropFrame(entry.text, entry.frame), entry.verdict).length > 0;
  setDockMode(true);
  setRatingVoteState(panel.currentVote, true);
  setLongerButtonState(panel.lastExplanation.detail === 'long' ? 'longer-complete' : 'ready');
  if (ui.downvotePrompt) {
    ui.downvotePrompt.style.display = panel.currentVote === 'down' ? 'flex' : 'none';
    if (panel.currentVote === 'down' && ui.reviewPrompt) ui.reviewPrompt.style.display = 'none';
  }
}

/** Shows why the explanation failed. */
export function showExplanationError(err: unknown): void {
  renderErrorState(`Could not finish explanation: ${formatFriendlyError(describeError(err), 'generate')}`);
}

/** What the reader can do about a problem with the model. Empty when there is nothing to do, or when the panel said it already. */
export function takeModelAdvice(err: unknown): string {
  const raw = describeError(err).trim();
  const advice = formatFriendlyError(raw, 'generate');
  if (!raw || advice === raw || advice === panel.lastModelAdvice) return '';
  panel.lastModelAdvice = advice;
  return advice;
}

/** Shows an error when this browser cannot write the text. Without Relaxed SIMD only the model does not work. */
export function showWasmBlocked(needsModel: boolean): boolean {
  if (!isModelBlocked(panel.lastHardwareSupport)) return false;
  const isRelaxedSimdBlock = panel.lastHardwareSupport!.webAssemblySupported;
  if (isRelaxedSimdBlock && !needsModel) return false;
  void checkModelBanner();
  resetExplanation();
  setStatusIndicator(isRelaxedSimdBlock ? 'WASM blocked' : 'WASM unavailable', 'error');
  renderErrorState(
    isRelaxedSimdBlock
      ? relaxedSimdMessage()
      : 'WebAssembly is disabled or unsupported in this browser. Local AI inference cannot run.'
  );
  return true;
}

export function scrollToModelBanner(): void {
  const isReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  ui.modelBanner.scrollIntoView({ behavior: isReduced ? 'auto' : 'smooth' });
}

/** The one verdict for the badge and the text. Only the panel knows checkmate. */
function readVerdict(
  moveCtx: MoveContext,
  evalBefore: EngineEval,
  evalAfter: EngineEval | null | undefined
): ReturnType<typeof classifyMoveVerdict> | null {
  if (!evalAfter || !moveCtx.moveUci) return null;
  const mover = moveCtx.fenBefore.trim().split(/\s+/)[1] === 'b' ? 'black' : 'white';
  return classifyMoveVerdict(evalBefore, evalAfter, mover, moveCtx.moveUci, moveCtx.fenAfter);
}

/** Loads the model for this run. */
export async function loadModelForRun(run: ExplanationRun, runner: ModelRunner): Promise<void> {
  const hadWarmup = Boolean(panel.warmupPromise);
  if (hadWarmup) {
    await panel.warmupPromise;
    if (!isCurrentRun(run)) return;
  }
  if (!runner.isModelLoaded()) {
    if (hadWarmup && panel.lastWarmupError) throw panel.lastWarmupError;
    await runner.loadModel((progress) => {
      // The evaluation can fail while the model still loads: keep that error on screen
      if (!isCurrentRun(run) || run.abortController.signal.aborted) return;
      if (progress.phase !== 'downloading' && progress.phase !== 'loading') return;
      const percent = Math.max(0, Math.min(100, Math.round(progress.percent)));
      if (run.needsModel) renderLoadingState(`Loading the model (${percent}%)...`);
      setStatusIndicator(`Loading ${percent}%`, 'busy');
    });
  }
  if (!isCurrentRun(run)) return;
  ui.modelBanner.style.display = 'none';
  panel.lastKnownModelCached = true;
  updateSettingsModelCard(true);
}

/** What every text about this position starts from. */
export interface TextBasis {
  verdict: ReturnType<typeof classifyMoveVerdict> | null;
  request: ReturnType<Awaited<ReturnType<typeof getPromptBuilderModule>>['buildPromptForInference']>;
  /** The facts in the prompt, one sentence each. */
  facts: string[];
}

/** Judges the move and collects the facts about it. */
export function prepareText(run: ExplanationRun, { evalBefore, evalAfter }: MoveEvals, promptBuilder: Awaited<ReturnType<typeof getPromptBuilderModule>>): TextBasis {
  const { moveCtx, isPositionMode, detail } = run;
  const verdict = isPositionMode ? null : readVerdict(moveCtx, evalBefore, evalAfter);
  const request = promptBuilder.buildPromptForInference({
    task: isPositionMode ? 'explain_position' : 'explain_move',
    fen: moveCtx.fenBefore,
    ...judgedMove(run, { evalBefore, evalAfter }),
    level: EXPLANATION_LEVEL,
    detail,
    verdict: verdict && verdict.verdict !== 'Checkmate' ? verdict.verdict : undefined,
  });
  const lines = (request.userMessage ?? '').split('\n').filter((line) => line.startsWith('- '));
  return { verdict, request, facts: lines.map((line) => line.slice(2)) };
}

export function showVerdict({ verdict }: TextBasis): void {
  if (verdict) panel.currentVerdictResult = verdict;
  setHeaderVerdict(verdict?.verdict ?? null);
}

const judgedMove = ({ isPositionMode, moveCtx }: ExplanationRun, { evalBefore, evalAfter }: MoveEvals) => ({
  moveUci: isPositionMode ? undefined : moveCtx.moveUci,
  evalBefore,
  evalAfter: isPositionMode ? null : evalAfter,
});

const CODE_SEARCH = { depth: 12, timeMs: 150, multiPv: 1 } as const;
/** Much longer than the searches take. */
const CODE_LIMIT_MS = 3000;

const searchFor = ({ abortController: { signal }, isAhead }: ExplanationRun) => (fen: string) =>
  stockfish.evaluate(fen, { ...CODE_SEARCH, priority: isAhead ? 'low' : 'high', signal }).catch(() => null);

const inTime = <T>(text: Promise<T | null>): Promise<T | null> =>
  Promise.race([text, new Promise<null>((resolve) => setTimeout(resolve, CODE_LIMIT_MS, null))]).catch((err) => {
    console.debug('No text from code:', err);
    return null;
  });

/** On a slow computer the short searches take too long. Then the text only tells what is known without them. */
async function writeInTime<T>(run: ExplanationRun, write: (search: Search) => Promise<T | null>): Promise<T | null> {
  return (await inTime(write(searchFor(run)))) ?? inTime(write(async () => null));
}

/** The explanation that needs no language model. Null when the position or the move cannot be read. */
export async function findCodeText(run: ExplanationRun, { evalBefore, evalAfter }: MoveEvals, { facts, verdict }: TextBasis): Promise<CodeText | null> {
  const { fenBefore, fenAfter, moveSan: san, moveUci: uci } = run.moveCtx;
  if (run.isPositionMode) {
    const text = await writeInTime(run, (search) => writePositionText({ fen: fenBefore, scores: evalBefore, facts }, search));
    return text ? { opening: text, closing: '' } : null;
  }
  if (!verdict || !evalAfter || !san || !fenAfter || !uci) return null;
  const ending = describeGameEnd(san, fenAfter);
  if (ending) return { opening: ending, closing: '' };
  const input = { san, verdict: verdict.verdict, move: { fenBefore, fenAfter, uci }, before: evalBefore, after: evalAfter, facts };
  return writeInTime(run, (search) => writeCodeText(input, search));
}

export const joinCodeText = ({ opening, closing }: CodeText): string => [opening, closing].filter(Boolean).join(' ');

/** What this game has told already, and at which ply. */
let told = { gameId: '', plies: new Map<string, number | null>() };

/** The name of the opening or the plan. Every game tells each of them at one move only. */
export function findFrame({ moveCtx, isPositionMode }: ExplanationRun, { evalBefore, evalAfter }: MoveEvals, { verdict }: TextBasis, source: string): Frame {
  const { fenBefore, fenAfter, moveUci } = moveCtx;
  const uci = isPositionMode ? evalBefore.pvs[0]?.moves[0] : moveUci;
  if (!uci || (!isPositionMode && !fenAfter)) return {};
  const gameId = panel.currentPageState?.gameId ?? '';
  if (told.gameId !== gameId) told = { gameId, plies: new Map() };
  const ply = panel.lastResolvedPly ?? null;
  const elsewhere = new Set([...told.plies].filter(([, at]) => at !== ply).map(([topic]) => topic));
  const frame = frameOf({ isPosition: isPositionMode, move: { fenBefore, fenAfter: fenAfter ?? fenBefore, uci }, verdict: verdict?.verdict ?? '', before: evalBefore, after: evalAfter, source, told: elsewhere });
  if (frame.topic) told.plies.set(frame.topic, ply);
  return frame;
}

/** Shows the short text from code or from the model. A long one goes on after it. */
export function showShortText(run: ExplanationRun, { text, frame }: Pick<WrittenExplanation, 'text' | 'frame'>, { request, verdict }: TextBasis, coach: Pick<WrittenExplanation, 'prompt' | 'metrics'> | null): WrittenExplanation {
  renderCommentary(addFrame(text, frame), run.moveCtx);
  return { text, frame, prompt: coach?.prompt ?? request.prompt, metrics: coach?.metrics, verdict };
}

type Scores = Pick<CachedExplanationEntry, 'evalBefore' | 'evalAfter'> | MoveEvals;

const readWalk = ({ fenBefore, fenAfter, moveUci }: MoveContext, { evalBefore, evalAfter }: Scores, shown: string, verdict?: string): WalkInput | null =>
  fenAfter && moveUci && evalBefore && evalAfter && verdict ? { move: { fenBefore, fenAfter, uci: moveUci }, verdict, before: evalBefore, after: evalAfter, shown } : null;

/** The moves that Stockfish expects next, in words. Empty when there is nothing to add to the short text. */
function walkOn(context: MoveContext, evals: Scores, shown: string, verdict?: string): Walk[] {
  if (!context.moveUci) return evals.evalBefore ? walkPosition(context.fenBefore, evals.evalBefore, shown) : [];
  const input = readWalk(context, evals, shown, verdict);
  return input ? walkMove(input) : [];
}

/** The same with short searches, which show what the quiet moves are for. */
export async function proveWalks(run: ExplanationRun, evals: Scores, shown: string, verdict?: string): Promise<Walk[]> {
  const { moveCtx } = run;
  const input = readWalk(moveCtx, evals, shown, verdict);
  const proven = !moveCtx.moveUci && evals.evalBefore ? provePosition(moveCtx.fenBefore, evals.evalBefore, shown, searchFor(run)) : input && proveMove(input, searchFor(run));
  return (proven && (await inTime(proven))) ?? walkOn(moveCtx, evals, shown, verdict);
}

/** The position or the move cannot be read. */
export function showNoText(): void {
  const notice = 'There is nothing to explain here. Use the Stockfish result above.';
  renderPlaceholder(notice, 'notice');
  announce(notice);
  resetExplanation();
  setRestingStatus();
}

/** An evaluation in another shape would break the panel when it comes back from the cache. */
const cacheableEval = (ev: EngineEval | null): EngineEval | undefined =>
  ev &&
  Array.isArray(ev.pvs) &&
  ev.pvs.every((pv) => pv && Array.isArray(pv.moves) && pv.score && typeof pv.score === 'object')
    ? ev
    : undefined;

/** Saves the finished text, and turns on the buttons that work with it. */
export async function saveAndShowExplanation(
  run: ExplanationRun,
  written: WrittenExplanation,
  { evalBefore, evalAfter }: MoveEvals
): Promise<void> {
  const { moveCtx, isPositionMode, detail, cacheKey } = run;
  const { text: bare, frame, prompt, verdict } = written;
  const text = addFrame(bare, frame);
  const id = `exp_${Date.now()}`;
  // A saved text would keep the model from writing this one later
  if (!run.isStandIn) await putCachedExplanation({
    key: cacheKey,
    fenBefore: moveCtx.fenBefore,
    fenAfter: moveCtx.fenAfter,
    moveUci: isPositionMode ? undefined : moveCtx.moveUci,
    moveSan: isPositionMode ? undefined : moveCtx.moveSan,
    ply: panel.lastResolvedPly,
    gameId: panel.currentPageState?.gameId,
    level: EXPLANATION_LEVEL,
    detail,
    modelKey: MODEL_NAME,
    prompt,
    text,
    frame,
    verdict: verdict?.verdict,
    verdictTone: verdict?.tone ?? 'neutral',
    scoreBeforeText: verdict?.scoreBeforeText,
    scoreAfterText: verdict?.scoreAfterText,
    evalBefore: cacheableEval(evalBefore),
    evalAfter: cacheableEval(evalAfter),
    explanationId: id,
    vote: null,
    metrics: written.metrics,
    timestamp: Date.now(),
  }).catch(() => {});
  if (!isCurrentRun(run)) return;

  setRestingStatus();
  panel.lastExplanation = {
    id,
    cacheKey,
    fen: moveCtx.fenBefore,
    move: isPositionMode ? 'position' : moveCtx.moveSan || 'position',
    prompt,
    text,
    level: EXPLANATION_LEVEL,
    detail,
    isStandIn: run.isStandIn,
  };
  panel.currentVote = null;

  // The dock makes the reading area shorter. Keep the last lines in view for a reader who followed the text.
  const prose = ui.proseScrollContainer;
  const followsText = prose.scrollTop > 0 && isNearBottom(prose);
  panel.hasLongerText = detail === 'long' || walkOn(moveCtx, { evalBefore, evalAfter }, bare, verdict?.verdict).length > 0;
  setDockMode(true);
  const advice = run.modelError ? takeModelAdvice(run.modelError) : '';
  showModelAdvice(advice);
  if (!run.isStandIn) panel.lastModelAdvice = '';
  if (followsText) prose.scrollTop = prose.scrollHeight;
  setRatingVoteState(null, true);
  setLongerButtonState(detail === 'long' ? 'longer-complete' : 'ready');
  if (ui.downvotePrompt) ui.downvotePrompt.style.display = 'none';
  announce(`${ui.selectedMovePill.textContent}. ${text} ${advice}`.trim());

  const completed = (panel.currentSettings.completedExplanationsCount ?? 0) + 1;
  panel.currentSettings.completedExplanationsCount = completed;
  void saveSettings({ completedExplanationsCount: completed }).catch(() => {});
}
