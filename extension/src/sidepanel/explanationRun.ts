/** The steps of one explanation: load the model, write the text, check it, save it and show it. */

import type { ModelRunner } from '../runtime/modelRunner.js';
import { SMALL_MODEL_TEXT } from '../runtime/modelShards.js';
import { describeError, formatFriendlyError, isModelBlocked, relaxedSimdMessage } from '../runtime/platform.js';
import type { GenerationMetrics } from '../runtime/tokenStream.js';
import { saveSettings } from '../storage/settings.js';
import { type CachedExplanationEntry, putCachedExplanation } from '../storage/explanationCache.js';
import { classifyMoveVerdict } from '../core/analysisInsights.js';
import type { MoveContext } from '../core/moveResolution.js';
import type { ClaimGuard } from '../core/claimGuard.js';
import { SENTENCE_RE } from '../core/claimPatterns.js';
import { createExtendedDraft, createModelDraft } from '../core/explanationDraft.js';
import { describeGameEnd } from '../core/moveReason.js';
import { type CodeText, writeCodeText } from '../core/openingSentence.js';
import { writePositionText } from '../core/positionText.js';
import { proveMove, provePosition, type Walk, type WalkInput, walkMove, walkPosition } from '../core/walkthrough.js';
import type { EngineEval } from '../types.js';
import { applyDefaultBoardArrows } from './board.js';
import { ui } from './elements.js';
import { cancelLocalPreEval, reviewedScoresOf, stockfish } from './evaluation.js';
import { isNearBottom } from './helpers.js';
import { getPromptBuilderModule, updateSettingsModelCard } from './modelAccess.js';
import { checkModelBanner } from './modelBanner.js';
import { type CoachLevel, type ModelSize, panel } from './state.js';
import { createStreamView } from './streamView.js';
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
  syncShellBannerClasses,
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
  model: ModelSize;
  cacheKey: string;
  temperature: number;
  /** Nothing can be shown before the model is ready, so the reading area tells how far it is. */
  waitsForModel: boolean;
  /** Code wrote this text because the model was not ready. The model writes it when it is. */
  isStandIn: boolean;
}

/** The model reads its long instructions once. That can take 20 seconds on a slow computer, and later texts skip it. */
const FIRST_TEXT_NOTE_MS = 6000;
let hasWritten = false;

/** What the model wrote, after the claim check. */
export interface WrittenExplanation {
  text: string;
  prompt: string;
  metrics?: GenerationMetrics;
  verdict: ReturnType<typeof classifyMoveVerdict> | null;
}

interface MoveEvals {
  evalBefore: EngineEval;
  evalAfter: EngineEval | null;
}

/** False when the user stopped this run or chose another move. */
export const isCurrentRun = (run: ExplanationRun): boolean => run.epoch === panel.generationEpoch;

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
    model: (entry.modelKey === '0.8B' ? '0.8B' : '2B') as ModelSize,
  };
  panel.currentVote = entry.vote ?? null;
  panel.hasLongerText = panel.lastExplanation.detail === 'long' || walkOn(moveCtx, entry, entry.text, entry.verdict).length > 0;
  setDockMode(true);
  setRatingVoteState(panel.currentVote, true);
  setLongerButtonState(panel.lastExplanation.detail === 'long' ? 'longer-complete' : 'ready');
  if (ui.downvotePrompt) {
    ui.downvotePrompt.style.display = panel.currentVote === 'down' ? 'flex' : 'none';
    if (panel.currentVote === 'down' && ui.reviewPrompt) ui.reviewPrompt.style.display = 'none';
  }
}

/** Shows why the explanation failed, and offers 0.8B when the 2B model does not fit. */
export function showExplanationError(err: unknown): void {
  const rawMsg = describeError(err);
  const friendly = formatFriendlyError(rawMsg, 'generate');
  renderErrorState(`Could not finish explanation: ${friendly.message}`);
  if (!friendly.suggest08B || panel.currentSettings.modelSize !== '2B') return;
  const isQuotaErr = /QuotaExceededError|storage is full|Cannot write past|not enough space|no space|disk is full/i.test(
    rawMsg
  );
  const modelTitle = document.getElementById('model-banner-title');
  if (modelTitle) modelTitle.textContent = 'Switch to 0.8B recommended';
  const modelDesc = document.getElementById('model-banner-desc');
  if (modelDesc) {
    modelDesc.textContent = isQuotaErr
      ? `Second 2B ran into a browser storage limit on this drive. Switch to the lighter model ${SMALL_MODEL_TEXT}.`
      : `Second 2B hit a browser memory limit on this device. Switch to the lighter model ${SMALL_MODEL_TEXT}.`;
  }
  ui.btnDownloadModel.style.display = 'none';
  ui.modelBanner.style.display = 'flex';
  ui.modelBannerDeviceNote.style.display = 'flex';
  ui.modelBannerDeviceNote.classList.add('is-error');
  ui.modelBannerDeviceText.textContent = isQuotaErr
    ? `Storage limit reached on 2B. Switch to ${SMALL_MODEL_TEXT} instead.`
    : `Memory limit reached on 2B. Switch to ${SMALL_MODEL_TEXT} instead.`;
  ui.btnSwitch08b.style.display = 'inline-flex';
  syncShellBannerClasses();
}

/** Shows an error when this browser cannot run the model at all. Returns false when it can. */
export function showWasmBlocked(): boolean {
  if (!isModelBlocked(panel.lastHardwareSupport)) return false;
  const isRelaxedSimdBlock = panel.lastHardwareSupport!.webAssemblySupported;
  void checkModelBanner();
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

/** The one verdict for the badge, the prompt and the claim check. Only the panel knows checkmate. */
function readVerdict(
  moveCtx: MoveContext,
  evalBefore: EngineEval,
  evalAfter: EngineEval | null | undefined
): ReturnType<typeof classifyMoveVerdict> | null {
  if (!evalAfter || !moveCtx.moveUci) return null;
  const mover = moveCtx.fenBefore.trim().split(/\s+/)[1] === 'b' ? 'black' : 'white';
  return classifyMoveVerdict(evalBefore, evalAfter, mover, moveCtx.moveUci, moveCtx.fenAfter);
}

/** Loads the model of this run. */
export async function loadModelForRun(run: ExplanationRun, runner: ModelRunner): Promise<void> {
  const isLoaded = () => runner.isModelLoaded() && runner.getCurrentModel() === run.model;
  const hadWarmup = Boolean(panel.warmupPromise && panel.warmupTargetModel === run.model);
  if (hadWarmup) {
    await panel.warmupPromise;
    if (!isCurrentRun(run)) return;
  }
  if (!isLoaded()) {
    if (hadWarmup && panel.lastWarmupError) throw panel.lastWarmupError;
    await runner.loadModel(run.model, (progress) => {
      // The evaluation can fail while the model still loads: keep that error on screen
      if (!isCurrentRun(run) || run.abortController.signal.aborted) return;
      if (progress.phase !== 'downloading' && progress.phase !== 'loading') return;
      const percent = Math.max(0, Math.min(100, Math.round(progress.percent)));
      if (run.waitsForModel) renderLoadingState(`Loading ${run.model} (${percent}%)...`);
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
  if (verdict) panel.currentVerdictResult = verdict;
  setHeaderVerdict(verdict?.verdict ?? null);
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

const judgedMove = ({ isPositionMode, moveCtx }: ExplanationRun, { evalBefore, evalAfter }: MoveEvals) => ({
  moveUci: isPositionMode ? undefined : moveCtx.moveUci,
  evalBefore,
  evalAfter: isPositionMode ? null : evalAfter,
});

const CODE_SEARCH = { depth: 12, timeMs: 150, multiPv: 1, priority: 'high' } as const;
/** Much longer than the searches take. The language model can write without the text from code. */
const CODE_LIMIT_MS = 3000;

const searchFor = ({ abortController: { signal } }: ExplanationRun) => (fen: string) => stockfish.evaluate(fen, { ...CODE_SEARCH, signal }).catch(() => null);

const inTime = <T>(text: Promise<T | null>): Promise<T | null> =>
  Promise.race([text, new Promise<null>((resolve) => setTimeout(resolve, CODE_LIMIT_MS, null))]).catch((err) => {
    console.debug('No text from code:', err);
    return null;
  });

/** The explanation that needs no language model. Null when code finds nothing concrete to say. */
export async function findCodeText(run: ExplanationRun, { evalBefore, evalAfter }: MoveEvals, { facts, verdict }: TextBasis): Promise<CodeText | null> {
  const { fenBefore, fenAfter, moveSan: san, moveUci: uci } = run.moveCtx;
  const search = searchFor(run);
  if (run.isPositionMode) {
    const text = await inTime(writePositionText({ fen: fenBefore, scores: evalBefore, facts }, search));
    return text ? { opening: text, closing: '' } : null;
  }
  if (!verdict || !evalAfter || !san || !fenAfter || !uci) return null;
  const ending = describeGameEnd(san, fenAfter);
  if (ending) return { opening: ending, closing: '' };
  const input = { san, verdict: verdict.verdict, move: { fenBefore, fenAfter, uci }, before: evalBefore, after: evalAfter, facts };
  return inTime(writeCodeText(input, search));
}

export const joinCodeText = ({ opening, closing }: CodeText): string => [opening, closing].filter(Boolean).join(' ');

/** Shows the short text from code or from the model. A long one can still wait for the model. */
export function showShortText(run: ExplanationRun, text: string, { request, verdict }: TextBasis, coach: Pick<WrittenExplanation, 'prompt' | 'metrics'> | null): WrittenExplanation {
  run.waitsForModel = false;
  ui.outputText.setAttribute('aria-busy', 'false');
  renderCommentary(text, run.moveCtx);
  return { text, prompt: coach?.prompt ?? request.prompt, metrics: coach?.metrics, verdict };
}

type Scores = Pick<CachedExplanationEntry, 'evalBefore' | 'evalAfter'> | MoveEvals;

const readWalk = ({ fenBefore, fenAfter, moveUci }: MoveContext, { evalBefore, evalAfter }: Scores, shown: string, verdict?: string): WalkInput | null =>
  fenAfter && moveUci && evalBefore && evalAfter && verdict ? { move: { fenBefore, fenAfter, uci: moveUci }, verdict, before: evalBefore, after: evalAfter, shown } : null;

/** The moves that Stockfish expects next, in words. Empty when there is nothing to add to the short text. */
export function walkOn(context: MoveContext, evals: Scores, shown: string, verdict?: string): Walk[] {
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

/** For a position or a move that cannot be read. No sentence can be checked then, so none is shown. */
const NOTHING: ClaimGuard = { check: () => ({ text: '', dropped: [], reasons: [] }) };

/** Lets the model write the text, or add to the one from code. Returns null when the run was stopped. */
export async function writeWithModel(
  run: ExplanationRun,
  runner: ModelRunner,
  evals: MoveEvals,
  { facts, request, verdict }: TextBasis,
  code: CodeText | null,
  { createClaimGuard }: typeof import('../core/claimGuard.js')
): Promise<WrittenExplanation | null> {
  const { moveCtx, detail } = run;
  // Sentences that the board proves false never reach the screen
  const guard =
    createClaimGuard({
      fen: moveCtx.fenBefore,
      ...judgedMove(run, evals),
      facts: [...facts, ...(code?.opening.match(SENTENCE_RE) ?? [])],
      verdict: verdict?.verdict ?? null,
    }) ?? NOTHING;
  const bestSan = /^Best move: (\S+)\.$/m.exec(request.userMessage ?? '')?.[1] ?? null;
  const draft = code ? createExtendedDraft({ code, bestSan, detail, guard }) : createModelDraft(guard);

  setStatusIndicator('Streaming...', 'busy');
  ui.outputText.setAttribute('aria-busy', 'true');
  // The claim check releases whole sentences, so most tokens change nothing on screen
  const stream = createStreamView(moveCtx, { read: () => draft.read(false), isCurrent: () => isCurrentRun(run) });
  panel.activeStreamCancel = stream.stop;
  if (code) stream.update();
  else renderLoadingState('Explaining...');

  const noteTimer = setTimeout(() => {
    if (!hasWritten && isCurrentRun(run) && ui.outputText.querySelector('.commentary-loading')) renderLoadingState('Explaining... The first text takes the longest.');
  }, FIRST_TEXT_NOTE_MS);
  let metrics: GenerationMetrics | undefined;
  let isFull = false;
  const result = await runner
    .generate(
      // The model continues what code wrote
      code ? `${request.prompt}${code.opening}` : request.prompt,
      (token, logProb) => {
        if (!isCurrentRun(run) || isFull) return;
        draft.add(token, logProb);
        stream.update();
        isFull = draft.isFull();
        if (isFull) runner.stop();
      },
      {
        maxTokens: detail === 'long' ? 450 : 256,
        temperature: run.temperature,
        userMessage: request.userMessage,
        systemMessage: request.systemMessage,
        onMetrics: (latest) => {
          metrics = latest;
        },
      }
    )
    .catch((err) => {
      if (!isFull) throw err;
      return null;
    })
    .finally(() => clearTimeout(noteTimer));
  hasWritten = true;

  stream.stop();
  if (panel.activeStreamCancel === stream.stop) panel.activeStreamCancel = null;
  if (!isCurrentRun(run)) return null;

  if (result && draft.isEmpty()) draft.add(result.text);
  const text = draft.read(true);
  ui.outputText.setAttribute('aria-busy', 'false');
  if (text) stream.finish(text);
  return { text, prompt: request.prompt, metrics, verdict };
}

/** Every sentence was false or the model wrote nothing. */
export function showNoUsableText(): void {
  const notice = 'The model gave no usable text here. Use the Stockfish result above.';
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
  const { moveCtx, isPositionMode, detail, model, cacheKey } = run;
  const { text, prompt, verdict } = written;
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
    modelKey: model,
    prompt,
    text,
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

  setStatusIndicator('Ready', 'ready');
  panel.lastExplanation = {
    id,
    cacheKey,
    fen: moveCtx.fenBefore,
    move: isPositionMode ? 'position' : moveCtx.moveSan || 'position',
    prompt,
    text,
    level: EXPLANATION_LEVEL,
    detail,
    model,
    isStandIn: run.isStandIn,
  };
  panel.currentVote = null;

  // The dock makes the reading area shorter. Keep the last lines in view for a reader who followed the text.
  const prose = ui.proseScrollContainer;
  const followsText = prose.scrollTop > 0 && isNearBottom(prose);
  panel.hasLongerText = detail === 'long' || walkOn(moveCtx, { evalBefore, evalAfter }, text, verdict?.verdict).length > 0;
  setDockMode(true);
  if (followsText) prose.scrollTop = prose.scrollHeight;
  setRatingVoteState(null, true);
  setLongerButtonState(detail === 'long' ? 'longer-complete' : 'ready');
  if (ui.downvotePrompt) ui.downvotePrompt.style.display = 'none';
  announce(`${ui.selectedMovePill.textContent}. ${text}`);

  const completed = (panel.currentSettings.completedExplanationsCount ?? 0) + 1;
  panel.currentSettings.completedExplanationsCount = completed;
  void saveSettings({ completedExplanationsCount: completed }).catch(() => {});
}
