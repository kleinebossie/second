/** Follows the selected move, and writes its explanation. */

import { INITIAL_FEN } from 'chessops/fen';
import { isLoadStopped, isModelBlocked, isWindowsPlatform } from '../runtime/platform.js';
import { LOCK_OFF_MESSAGE, OTHER_TAB_GAME_MESSAGE } from '../lock.js';
import { getCachedExplanation, makeExplanationCacheKey } from '../storage/explanationCache.js';
import type { ModelRunner } from '../runtime/modelRunner.js';
import type { MoveContext } from '../core/moveResolution.js';
import type { BoardPageState } from '../types.js';
import { ui } from './elements.js';
import { type ModelSize, panel } from './state.js';
import { applyDefaultBoardArrows, clearBoardHighlight } from './board.js';
import {
  cancelLocalPreEval,
  evaluateMovePair,
  resolveStateMoveContext,
  scheduleLocalPreEval,
  stockfish,
} from './evaluation.js';
import {
  formatVariantLabel,
  isUnsupportedVariant,
  makePreEvalKey,
  samePosition,
} from './helpers.js';
import {
  checkModelCachedDedup,
  getModelRunner,
  getPromptBuilderModule,
  updateSettingsModelCard,
} from './modelAccess.js';
import { checkModelBanner, setModelMissing } from './modelBanner.js';
import {
  applyCachedEntryToUi,
  findCodeText,
  fitsReview,
  EXPLANATION_LEVEL,
  type ExplanationRun,
  isCurrentRun,
  loadModelForRun,
  prepareText,
  resetExplanation,
  saveAndShowExplanation,
  scrollToModelBanner,
  joinCodeText,
  showShortText,
  showExplanationError,
  showNoUsableText,
  showWasmBlocked,
  proveWalks,
  writeWithModel,
} from './explanationRun.js';
import { writeCoachNext, writeCoachText } from './coachText.js';
import { joinWalks } from '../core/walkthrough.js';
import { isPlayingInOtherTab } from './otherTabs.js';
import { applyAccessResult, revalidateFreshTabState } from './pageAccess.js';
import { resetCopyButtonIcon } from './sharing.js';
import {
  announce,
  clearEngineIntelligence,
  closeCopyFormatMenu,
  getDefaultPlaceholderText,
  getModelNextStepText,
  labelMove,
  renderCommentary,
  renderEngineIntelligence,
  renderIdleContent,
  renderLoadingState,
  renderPlaceholder,
  setDockMode,
  setHeaderVerdict,
  setLongerButtonState,
  setMoveTitle,
  setRatingVoteState,
  setRestingStatus,
  setStatusIndicator,
  showPendingEngineStrip,
  syncActionControls,
  syncShellBannerClasses,
} from './view.js';

export function cancelAutoExplainTimer(): void {
  if (panel.autoExplainTimer !== null) {
    clearTimeout(panel.autoExplainTimer);
    panel.autoExplainTimer = null;
  }
}

async function tryAutoRestoreCachedExplanation(moveCtx: MoveContext): Promise<boolean> {
  const restoreId = ++panel.cacheRestoreEpoch;
  if (!moveCtx.fenBefore || !panel.currentPageState?.isAllowed || panel.isGenerating) {
    return false;
  }

  const targetModel: ModelSize = panel.currentSettings.modelSize;
  const longKey = makeExplanationCacheKey(
    moveCtx.fenBefore,
    moveCtx.moveUci,
    EXPLANATION_LEVEL,
    'long',
    targetModel,
    panel.currentSettings.cloudEval
  );
  const shortKey = makeExplanationCacheKey(
    moveCtx.fenBefore,
    moveCtx.moveUci,
    EXPLANATION_LEVEL,
    'short',
    targetModel,
    panel.currentSettings.cloudEval
  );

  try {
    const fitting = async (key: string) => {
      const entry = await getCachedExplanation(key);
      return entry && fitsReview(entry, moveCtx) ? entry : null;
    };
    const cached = (await fitting(longKey)) ?? (await fitting(shortKey));
    if (
      restoreId !== panel.cacheRestoreEpoch ||
      panel.isGenerating ||
      !panel.currentPageState?.isAllowed ||
      panel.currentMoveCtx?.fenBefore !== moveCtx.fenBefore ||
      panel.currentMoveCtx?.moveUci !== moveCtx.moveUci
    ) {
      return false;
    }
    if (!cached) {
      return false;
    }
    applyCachedEntryToUi(cached, moveCtx);
    return true;
  } catch {
    return false;
  }
}

/** Stops a model load. A stopped load can take seconds to end, so the next one must not join it. */
export function abortModelLoad(): void {
  panel.modelRunnerInstance?.abortLoad?.();
  panel.warmupPromise = null;
}

export function abortActiveGeneration(options: { userStopped?: boolean } = {}): void {
  panel.generationEpoch++;
  cancelLocalPreEval();
  cancelAutoExplainTimer();
  resetCopyButtonIcon();
  if (panel.activeStreamCancel) {
    panel.activeStreamCancel();
    panel.activeStreamCancel = null;
  }
  if (panel.generationAbortController) {
    panel.generationAbortController.abort();
    panel.generationAbortController = null;
  }
  panel.modelRunnerInstance?.stop();
  panel.isGenerating = false;
  ui.outputText.setAttribute('aria-busy', 'false');
  syncActionControls();
  setRestingStatus();
  if (options.userStopped) {
    panel.lastExplanation = null;
    panel.currentVote = null;
    if (ui.downvotePrompt) ui.downvotePrompt.style.display = 'none';
    closeCopyFormatMenu();
    setHeaderVerdict(panel.currentVerdictResult?.verdict ?? null);
    setRatingVoteState(null, false);
    setLongerButtonState('idle');
    setDockMode(false);
    renderPlaceholder('Stopped.', 'notice');
    // After a stopped Longer or Regenerate, the explanation from before it is still saved.
    const stoppedCtx = panel.currentMoveCtx;
    if (stoppedCtx) {
      void tryAutoRestoreCachedExplanation(stoppedCtx).then((restored) => {
        if (!restored && makePreEvalKey(panel.currentMoveCtx) === makePreEvalKey(stoppedCtx)) {
          scheduleLocalPreEval(stoppedCtx);
        }
      });
    }
    if (!ui.btnExplainMove.disabled) {
      ui.btnExplainMove.focus();
    }
  }
}

export function invalidateCurrentCommentary(): void {
  panel.lastHoveredTokenEl = null;
  panel.lastExplanation = null;
  panel.currentVote = null;
  if (ui.downvotePrompt) ui.downvotePrompt.style.display = 'none';
  if (ui.reviewPrompt) ui.reviewPrompt.style.display = 'none';
  closeCopyFormatMenu();
  setHeaderVerdict(panel.currentVerdictResult?.verdict ?? null);
  setRatingVoteState(null, false);
  setLongerButtonState('idle');
  setDockMode(false);
  renderIdleContent();
}

export function maybeRunPendingExplainCommand(): void {
  if (!panel.pendingExplainCommand) return;
  if (Date.now() - panel.pendingExplainCommand.createdAt > 10_000) {
    panel.pendingExplainCommand = null;
    return;
  }
  if (
    panel.pendingExplainCommand.commandId &&
    panel.pendingExplainCommand.commandId === panel.lastExecutedCommandId
  ) {
    panel.pendingExplainCommand = null;
    return;
  }
  // Wait until persisted settings (model size, WebGPU auto-disable) and Windows hardware probe
  // settle so cold-open shortcuts never run against a default model / stale GPU settings.
  if (!panel.settingsReady || !panel.hardwareProbeSettled) {
    return;
  }
  if (panel.isDownloadingModel || panel.isReloadingRuntime) {
    return;
  }
  if (
    panel.currentWindowId !== null &&
    typeof panel.pendingExplainCommand.windowId === 'number' &&
    panel.pendingExplainCommand.windowId !== panel.currentWindowId
  ) {
    panel.pendingExplainCommand = null;
    return;
  }
  if (
    typeof panel.pendingExplainCommand.tabId === 'number' &&
    panel.activeTabId !== null &&
    panel.pendingExplainCommand.tabId !== panel.activeTabId
  ) {
    return;
  }
  if (panel.currentPageState?.isAllowed && !panel.isGenerating && !ui.btnExplainMove.disabled) {
    const cmdId = panel.pendingExplainCommand.commandId ?? null;
    panel.pendingExplainCommand = null;
    if (cmdId) panel.lastExecutedCommandId = cmdId;
    void runExplanation('short');
  }
}

export function ensureAllowedRuntimeWarmup(knownCached?: boolean): void {
  if (!panel.currentPageState?.isAllowed || isUnsupportedVariant(panel.currentPageState.variant)) return;
  if (knownCached === true || panel.modelRunnerInstance?.isModelLoaded()) {
    stockfish.init?.().catch((err) => console.debug('Stockfish warm-up failed:', err));
    void getPromptBuilderModule().catch(() => {});
  }
  void warmUpModel(knownCached !== undefined ? { knownCached } : {});
}

/** The background load that `panel.isWarmingModel` belongs to. */
let latestWarmupLoad: symbol | null = null;

export function warmUpModel(options: { knownCached?: boolean } = {}): Promise<void> {
  if (!panel.settingsReady || panel.isDownloadingModel || panel.isReloadingRuntime) return Promise.resolve();
  if (isModelBlocked(panel.lastHardwareSupport)) return Promise.resolve();
  const targetModel = panel.currentSettings.modelSize;
  if (
    panel.modelRunnerInstance?.isModelLoaded() &&
    panel.modelRunnerInstance.getCurrentModel() === targetModel
  ) {
    if (panel.currentPageState?.isAllowed && (panel.hasMoveSelected || panel.canExplainPosition) && !panel.isGenerating) {
      scheduleLocalPreEval(resolveStateMoveContext(panel.currentPageState));
    }
    return Promise.resolve();
  }
  if (panel.warmupPromise && panel.warmupTargetModel === targetModel) return panel.warmupPromise;
  if (panel.warmupUnavailable && panel.warmupTargetModel === targetModel) return Promise.resolve();

  panel.warmupTargetModel = targetModel;
  panel.warmupUnavailable = false;
  panel.lastWarmupError = null;

  const currentWarmup = (async () => {
    const cached =
      options.knownCached !== undefined
        ? options.knownCached
        : await checkModelCachedDedup(targetModel);
    if (targetModel !== panel.currentSettings.modelSize || panel.isDownloadingModel) {
      return;
    }
    if (!cached) {
      panel.warmupUnavailable = true;
      if (!panel.isGenerating && !panel.isDownloadingModel) {
        setRestingStatus();
        if (panel.currentPageState?.isAllowed) {
          if ((panel.hasMoveSelected || panel.canExplainPosition) && panel.currentPageState) {
            scheduleLocalPreEval(resolveStateMoveContext(panel.currentPageState));
          }
        }
      }
      return;
    }
    if (!panel.currentPageState?.isAllowed) {
      return;
    }
    stockfish.init?.().catch((err) => console.debug('Stockfish warm-up failed:', err));
    void getPromptBuilderModule().catch(() => {});

    const runner = await getModelRunner();
    if (runner.isModelLoaded() && runner.getCurrentModel() === targetModel) {
      updateSettingsModelCard(true);
      if (panel.currentPageState?.isAllowed && (panel.hasMoveSelected || panel.canExplainPosition) && !panel.isGenerating) {
        scheduleLocalPreEval(resolveStateMoveContext(panel.currentPageState));
      }
      return;
    }

    const thisLoad = Symbol('model load');
    latestWarmupLoad = thisLoad;
    panel.isWarmingModel = true;
    setStatusIndicator('Loading model', 'busy');
    try {
      await runner.loadModel(
        targetModel,
        undefined,
        isWindowsPlatform() ? { knownCached: true } : false
      );
    } finally {
      // A stopped load can end after the next one has started
      if (latestWarmupLoad === thisLoad) panel.isWarmingModel = false;
      if (!panel.isGenerating) setRestingStatus();
    }
    if (targetModel !== panel.currentSettings.modelSize || panel.isDownloadingModel) {
      return;
    }
    setModelMissing(false);
    ui.modelBanner.style.display = 'none';
    syncShellBannerClasses();
    updateSettingsModelCard(true);
    if (!panel.isGenerating) {
      setRestingStatus();
      if (panel.currentPageState?.isAllowed) {
        if (panel.hasMoveSelected || panel.canExplainPosition) {
          const latestCtx = resolveStateMoveContext(panel.currentPageState);
          if (!panel.lastExplanation) {
            void tryAutoRestoreCachedExplanation(latestCtx).then((restored) => {
              if (!restored && !panel.isGenerating && makePreEvalKey(panel.currentMoveCtx) === makePreEvalKey(latestCtx)) {
                scheduleLocalPreEval(latestCtx);
                scheduleAutoExplain();
              }
            });
          } else {
            scheduleLocalPreEval(latestCtx);
          }
        }
      }
    }
  })()
    .catch((err) => {
      panel.lastWarmupError = err;
      // Loading a model that does not fit again on every move only slows the device down. Explain still tries.
      if (panel.warmupTargetModel === targetModel && !isLoadStopped(err)) {
        panel.warmupUnavailable = true;
      }
      console.debug('Background model warm-up skipped:', err);
      // The evaluation waits for the model load, so it must also start when the load fails.
      if (panel.currentPageState?.isAllowed && !panel.isGenerating) {
        scheduleLocalPreEval(resolveStateMoveContext(panel.currentPageState));
      }
    })
    .finally(() => {
      if (panel.warmupPromise === currentWarmup) {
        panel.warmupPromise = null;
      }
    });

  panel.warmupPromise = currentWarmup;
  return currentWarmup;
}

function scheduleAutoExplain(): void {
  cancelAutoExplainTimer();
  if (
    panel.isPracticing ||
    !panel.currentSettings.autoExplain ||
    !panel.currentPageState?.isAllowed ||
    isUnsupportedVariant(panel.currentPageState.variant) ||
    panel.isGenerating ||
    panel.isDownloadingModel ||
    panel.isReloadingRuntime ||
    (!panel.hasMoveSelected && !panel.canExplainPosition)
  ) {
    return;
  }
  if (!panel.modelRunnerInstance?.isModelLoaded() && !panel.lastKnownModelCached) {
    return;
  }
  const targetFen = panel.currentMoveCtx?.fenBefore;
  const targetUci = panel.currentMoveCtx?.moveUci;
  panel.autoExplainTimer = setTimeout(() => {
    panel.autoExplainTimer = null;
    if (
      !panel.currentSettings.autoExplain ||
      !panel.currentPageState?.isAllowed ||
      isUnsupportedVariant(panel.currentPageState.variant) ||
      panel.isGenerating ||
      panel.isDownloadingModel ||
      panel.isReloadingRuntime ||
      panel.currentMoveCtx?.fenBefore !== targetFen ||
      panel.currentMoveCtx?.moveUci !== targetUci ||
      panel.lastExplanation !== null
    ) {
      return;
    }
    void runExplanation('short');
  }, 650);
}

const OTHER_GAME_RECHECK_MS = 3000;
let otherGameTimer: ReturnType<typeof setTimeout> | undefined;
/** The newest check. Only that one may open the panel. */
let otherTabsCheck: Promise<void> = Promise.resolve();

/**
 * Locks the panel while the user plays in another tab, and opens it again after that game. Repeats
 * until the open page itself is locked, because a game can start at any moment.
 */
function checkOtherTabs(state: BoardPageState): void {
  clearTimeout(otherGameTimer);
  otherGameTimer = setTimeout(() => {
    const current = panel.heldPageState ?? panel.currentPageState;
    if (current?.isAllowed) checkOtherTabs(current);
  }, OTHER_GAME_RECHECK_MS);

  const tabId = panel.activeTabId;
  // Also when the board moved on while the tabs answered
  const lock = () => {
    const current = panel.heldPageState ?? panel.currentPageState;
    if (current?.isAllowed && tabId === panel.activeTabId) lockForOtherGame(current);
  };
  const check = isPlayingInOtherTab(lock).then((isPlaying) => {
    const current = panel.heldPageState ?? panel.currentPageState;
    if (isPlaying) {
      if (current?.isAllowed) lockForOtherGame(current);
    } else if (panel.heldPageState && state === current && check === otherTabsCheck && tabId === panel.activeTabId) {
      panel.heldPageState = null;
      updatePageState(state, { areOtherTabsChecked: true });
    }
  });
  otherTabsCheck = check;
}

function lockForOtherGame(state: BoardPageState): void {
  const isGameLocked = panel.currentPageState?.isAllowed === false && panel.currentPageState.pageType === 'game';
  if (!isGameLocked) {
    updatePageState({ url: state.url, pageType: 'game', isAllowed: false, lockReason: OTHER_TAB_GAME_MESSAGE, timestamp: Date.now() });
  }
  panel.heldPageState = state;
}

/** A locked panel keeps the model this long. After that it frees the 0.5 to 1.2 GB for the game. */
const MODEL_RELEASE_MS = 120_000;
/** Repeats, because a download that ends on a locked page loads the model again. */
let modelReleaseTimer: ReturnType<typeof setInterval> | undefined;

let pageStateListener: () => void = () => {};
let pageStateChanges = 0;

/** Calls the listener after every change of the page state, also when the panel locks. */
export function onPageStateChange(listener: () => void): void {
  pageStateListener = listener;
}

/**
 * Reads the tab again, so that nothing starts on a page that is a live game by now. An answer that comes after the
 * user went to another tab or page says nothing about that one, so it is dropped.
 */
export async function refreshAccess(): Promise<boolean> {
  const { activeTabId } = panel;
  const change = pageStateChanges;
  const fresh = await revalidateFreshTabState();
  if (activeTabId !== null && activeTabId !== panel.activeTabId) return false;
  if (fresh && change === pageStateChanges) updatePageState(fresh);
  await otherTabsCheck;
  return panel.currentPageState?.isAllowed === true;
}

interface PageStateOptions {
  abortInFlight?: boolean;
  areOtherTabsChecked?: boolean;
}

/** Practice names a mistake that is not on the board, or null when the board counts again. */
export function showMistake(ctx: MoveContext | null): void {
  if (panel.shownMistake === ctx) return;
  panel.shownMistake = ctx;
  if (panel.currentPageState?.isAllowed) updatePageState(panel.currentPageState);
}

export function updatePageState(state: BoardPageState, options: PageStateOptions = {}): void {
  pageStateChanges++;
  applyPageState(state, options);
  pageStateListener();
}

function applyPageState(state: BoardPageState, options: PageStateOptions): void {
  const isOpen = panel.currentPageState?.isAllowed === true;
  if (state.isAllowed && !options.areOtherTabsChecked && (panel.heldPageState || !isOpen)) {
    // The user can play in another tab: a closed panel stays closed until the other tabs answer
    panel.heldPageState = state;
    checkOtherTabs(state);
    return;
  }
  panel.heldPageState = null;
  const abortInFlight = options.abortInFlight ?? true;
  const prevState = panel.currentPageState;
  const prevAllowed = prevState?.isAllowed;
  const prevGameId = prevState?.gameId;
  const prevFen = prevState?.fen;

  panel.currentPageState = state;
  panel.lastStateUpdatedAt = Date.now();

  if (state.isAllowed) {
    clearInterval(modelReleaseTimer);
    modelReleaseTimer = undefined;
    if (!options.areOtherTabsChecked) checkOtherTabs(state);
  } else {
    modelReleaseTimer ??= setInterval(() => void panel.modelRunnerInstance?.unloadModel?.(), MODEL_RELEASE_MS);
    cancelLocalPreEval();
    cancelAutoExplainTimer();
    clearBoardHighlight();
    clearEngineIntelligence();
    ui.variantBanner.style.display = 'none';
    if (!panel.isDownloadingModel) {
      abortModelLoad();
    }
    panel.hasMoveSelected = false;
    panel.canExplainPosition = false;
    panel.currentMoveCtx = null;
    panel.lastResolvedSan = undefined;
    panel.lastResolvedPly = undefined;
    panel.lastResolvedPath = undefined;
    panel.lastResolvedLineKey = undefined;
    setMoveTitle();
    applyAccessResult(false, state.lockReason, state.pageType);
    if (abortInFlight && panel.isGenerating) {
      abortActiveGeneration();
    }
    invalidateCurrentCommentary();
    syncActionControls();
    return;
  }

  // Non-standard variant guard
  if (isUnsupportedVariant(state.variant)) {
    cancelLocalPreEval();
    cancelAutoExplainTimer();
    clearBoardHighlight();
    clearEngineIntelligence();
    if (abortInFlight && panel.isGenerating) {
      abortActiveGeneration();
    }
    ui.variantBannerText.textContent = `${formatVariantLabel(state.variant!)} not supported. Standard chess and Chess960 only.`;
    ui.variantBanner.style.display = 'flex';
    panel.hasMoveSelected = false;
    panel.canExplainPosition = false;
    panel.currentMoveCtx = null;
    panel.lastResolvedSan = undefined;
    panel.lastResolvedPly = undefined;
    panel.lastResolvedPath = undefined;
    panel.lastResolvedLineKey = undefined;
    setMoveTitle();
    applyAccessResult(true, state.lockReason, state.pageType);
    invalidateCurrentCommentary();
    syncActionControls();
    setStatusIndicator('Unsupported', 'idle');
    return;
  }
  ui.variantBanner.style.display = 'none';

  const moveCtx = resolveStateMoveContext(state);
  // Two study chapters can start with the same move from different positions
  const positionChanged = panel.currentMoveCtx !== null && makePreEvalKey(panel.currentMoveCtx) !== makePreEvalKey(moveCtx);
  panel.currentMoveCtx = moveCtx;

  const activePly =
    state.activeLine && state.activeLine.length > 0
      ? state.activeLine.length
      : state.activePly;
  const isStartPlyZero = activePly === 0 && !state.selectedMoveSan && moveCtx !== panel.shownMistake;
  const rawSan = isStartPlyZero ? undefined : moveCtx.moveSan || state.selectedMoveSan;
  panel.hasMoveSelected = Boolean(rawSan);

  // Explain Position Mode: when no move is selected (e.g. ply 0 or custom FEN), allow explaining the position if a real FEN exists
  const hasExplicitBoardContext = Boolean(
    state.fen || state.initialFen || (state.moves && state.moves.length > 0)
  );
  // About the start of every game there is nothing to say
  const isGameStart = samePosition(moveCtx.fenBefore, INITIAL_FEN);
  panel.canExplainPosition = Boolean(!panel.hasMoveSelected && moveCtx.fenBefore && hasExplicitBoardContext && !isGameStart);

  setMoveTitle(
    rawSan ? labelMove(rawSan, activePly, moveCtx) : undefined,
    panel.canExplainPosition ? moveCtx.fenBefore : undefined
  );

  applyAccessResult(true, state.lockReason, state.pageType);

  const nextPath = state.activePath || undefined;
  const nextLineKey =
    state.activeLine && state.activeLine.length > 0 ? state.activeLine.join(',') : undefined;

  const fenChanged =
    prevFen !== undefined && state.fen !== undefined && state.fen !== prevFen;
  const pathChanged =
    panel.lastResolvedPath !== undefined && nextPath !== undefined && nextPath !== panel.lastResolvedPath;
  const lineChanged =
    panel.lastResolvedLineKey !== undefined &&
    nextLineKey !== undefined &&
    nextLineKey !== panel.lastResolvedLineKey;
  const stateChanged =
    rawSan !== panel.lastResolvedSan ||
    activePly !== panel.lastResolvedPly ||
    state.isAllowed !== prevAllowed ||
    state.gameId !== prevGameId ||
    positionChanged ||
    fenChanged ||
    pathChanged ||
    lineChanged;

  panel.lastResolvedSan = rawSan;
  panel.lastResolvedPly = activePly;
  panel.lastResolvedPath = nextPath ?? (stateChanged ? undefined : panel.lastResolvedPath);
  panel.lastResolvedLineKey = nextLineKey ?? (stateChanged ? undefined : panel.lastResolvedLineKey);

  if (stateChanged) {
    if (abortInFlight && panel.isGenerating) {
      abortActiveGeneration();
    }
    const hadEngineStrip = ui.engineIntelStrip.style.display !== 'none';
    clearEngineIntelligence();
    if (hadEngineStrip && (panel.hasMoveSelected || panel.canExplainPosition)) showPendingEngineStrip();
    invalidateCurrentCommentary();
    // Stepping with the arrow keys in the panel is otherwise silent. The board announces its own moves.
    if (document.hasFocus()) announce(ui.selectedMovePill.textContent || '');
  }

  // This can draw arrows at once, so the move above must be the new one
  ensureAllowedRuntimeWarmup();
  syncActionControls();
  maybeRunPendingExplainCommand();

  if (!panel.isGenerating) {
    setRestingStatus();
    if (stateChanged && (panel.hasMoveSelected || panel.canExplainPosition)) {
      const expectedKey = makePreEvalKey(moveCtx);
      void tryAutoRestoreCachedExplanation(moveCtx).then((restored) => {
        // During a model load, the end of the load starts both
        if (
          !restored &&
          !panel.isGenerating &&
          !panel.isWarmingModel &&
          makePreEvalKey(panel.currentMoveCtx) === expectedKey
        ) {
          scheduleLocalPreEval(moveCtx);
          scheduleAutoExplain();
        }
      });
    } else if (panel.hasMoveSelected || panel.canExplainPosition) {
      scheduleLocalPreEval(moveCtx);
    }
  }
}

/** Enough for other words. The model learned with 0.9, and the claim check still reads every sentence. */
const REGENERATE_TEMPERATURE = 0.7;

/** The checks and the cache before a run. Returns null when there is nothing to write. */
async function prepareRun(
  epoch: number,
  abortController: AbortController,
  detail: 'short' | 'long',
  bypassCache: boolean
): Promise<ExplanationRun | null> {
  // The lock comes first: read the tab again, and stay locked without a clear answer
  const fresh = await revalidateFreshTabState();
  if (epoch !== panel.generationEpoch) return null;
  if (fresh) {
    updatePageState(fresh, { abortInFlight: false });
    await otherTabsCheck; // a game in another tab stops this run
    if (epoch !== panel.generationEpoch) return null;
    syncActionControls();
    ui.btnMoreDetail.disabled = true;
  }
  const page = panel.currentPageState;
  if (!page?.isAllowed) {
    applyAccessResult(false, page?.lockReason || LOCK_OFF_MESSAGE, page?.pageType);
    renderPlaceholder(getDefaultPlaceholderText(), 'notice');
    return null;
  }
  if (isUnsupportedVariant(page.variant)) {
    renderPlaceholder(getDefaultPlaceholderText(), 'notice');
    return null;
  }

  const moveCtx = resolveStateMoveContext(page);
  panel.currentMoveCtx = moveCtx;
  const isPositionMode = !moveCtx.moveSan || !moveCtx.fenAfter;
  if (isPositionMode && !moveCtx.fenBefore) {
    panel.hasMoveSelected = false;
    panel.canExplainPosition = false;
    setStatusIndicator('Select a move', 'idle');
    renderPlaceholder('Select a move to explain.', 'welcome');
    return null;
  }
  if (showWasmBlocked()) return null;

  const run: ExplanationRun = {
    epoch,
    detail,
    moveCtx,
    isPositionMode,
    model: panel.currentSettings.modelSize,
    cacheKey: makeExplanationCacheKey(
      moveCtx.fenBefore,
      isPositionMode ? undefined : moveCtx.moveUci,
      EXPLANATION_LEVEL,
      detail,
      panel.currentSettings.modelSize,
      panel.currentSettings.cloudEval
    ),
    abortController,
    temperature: bypassCache ? REGENERATE_TEMPERATURE : 0,
    waitsForModel: false,
    isStandIn: false,
  };
  if (bypassCache) return run;

  const cached = await getCachedExplanation(run.cacheKey);
  if (!isCurrentRun(run)) return null;
  if (!cached || !fitsReview(cached, moveCtx)) return run;
  cancelLocalPreEval();
  applyCachedEntryToUi(cached, moveCtx);
  announce(`${ui.selectedMovePill.textContent}. ${cached.text}`);
  return null;
}

/** Shows the download button instead of a text. The engine result stays on screen. */
function askForDownload(page: BoardPageState): void {
  setRestingStatus();
  renderIdleContent();
  ui.btnDownloadModel.focus({ preventScroll: true });
  announce(getModelNextStepText());
  scheduleLocalPreEval(resolveStateMoveContext(page));
}

/** Clears the panel for a new text, just before the evaluation and the model load start. */
function showRunStarted(run: ExplanationRun, isModelLoaded: boolean): void {
  setModelMissing(false);
  cancelLocalPreEval(makePreEvalKey(run.moveCtx));
  resetExplanation();
  ui.downvotePrompt.style.display = 'none';
  ui.reviewPrompt.style.display = 'none';
  if (!panel.currentVerdictResult) setHeaderVerdict(null);
  announce(run.isPositionMode ? 'Explaining the position.' : 'Explaining the move.');
  renderLoadingState(isModelLoaded ? 'Analyzing...' : `Loading ${run.model}...`);
  setStatusIndicator(isModelLoaded ? 'Evaluating...' : 'Loading...', 'busy');
}

/** The score, the verdict and the arrows do not wait for the model. */
async function evaluateForRun(run: ExplanationRun): ReturnType<typeof evaluateMovePair> {
  const evals = await evaluateMovePair(run.moveCtx, run.abortController.signal, run.epoch);
  if (isCurrentRun(run) && !run.abortController.signal.aborted) {
    renderEngineIntelligence(run.moveCtx, evals.evalBefore, evals.evalAfter);
    applyDefaultBoardArrows();
  }
  return evals;
}

/** Loads the model next to the evaluation. The promise never rejects by itself, because the text from code needs no model. */
function startModelLoad(run: ExplanationRun, runner: ModelRunner): Promise<unknown> {
  return loadModelForRun(run, runner).then(
    () => {
      // A text from code can be finished before the model is
      if (isCurrentRun(run) && !panel.isGenerating) setRestingStatus();
      return null;
    },
    (err) => err ?? new Error('The model could not be loaded.')
  );
}

/** A reader should not wait long for a model that still starts. A new text needs it, so that one waits and shows the error. */
async function isLoadedInTime(loading: Promise<unknown> | null, isNeeded: boolean): Promise<boolean> {
  if (isNeeded) {
    const loadError = await loading;
    if (loadError) throw loadError;
    return true;
  }
  const late = new Promise((resolve) => setTimeout(() => resolve('late'), MODEL_START_LIMIT_MS));
  return loading !== null && (await Promise.race([loading, late])) === null;
}

/** The saved short text about the same move. */
async function findShortText({ moveCtx, isPositionMode, model }: ExplanationRun): Promise<string | null> {
  const uci = isPositionMode ? undefined : moveCtx.moveUci;
  const entry = await getCachedExplanation(makeExplanationCacheKey(moveCtx.fenBefore, uci, EXPLANATION_LEVEL, 'short', model, panel.currentSettings.cloudEval));
  return entry && fitsReview(entry, moveCtx) ? entry.text : null;
}

const MODEL_START_LIMIT_MS = 5000;

/** Writes an explanation of the selected move, or shows the saved one. */
export async function runExplanation(
  detail: 'short' | 'long',
  options: { bypassCache?: boolean } = {}
): Promise<void> {
  if (panel.isGenerating) return;
  cancelAutoExplainTimer();
  const trigger = document.activeElement as HTMLElement | null;
  panel.isGenerating = true;
  syncActionControls();
  ui.btnMoreDetail.disabled = true;

  const epoch = ++panel.generationEpoch;
  const abortController = new AbortController();
  panel.generationAbortController = abortController;
  let needsDownload = false;

  const runnerPromise = getModelRunner();
  const promptBuilderPromise = getPromptBuilderModule();
  const claimGuardPromise = import('../core/claimGuard.js');

  try {
    const run = await prepareRun(epoch, abortController, detail, options.bypassCache === true);
    if (!run) return;

    const runner = await runnerPromise;
    if (!isCurrentRun(run)) return;
    const isModelLoaded = runner.isModelLoaded() && runner.getCurrentModel() === run.model;
    const isDownloaded = !panel.isDownloadingModel && (isModelLoaded || (await checkModelCachedDedup(run.model)));
    if (!isCurrentRun(run)) return;

    /** Never download without a click on the download button. */
    const askForModel = async (): Promise<void> => {
      if (panel.isDownloadingModel) {
        if (!panel.lastExplanation) renderPlaceholder(`Downloading Second ${run.model}...`, 'notice');
      } else {
        panel.explainAfterDownloadKey = options.bypassCache ? null : makePreEvalKey(run.moveCtx);
        await checkModelBanner();
        if (!isCurrentRun(run)) return;
        needsDownload = !panel.lastExplanation;
      }
      scrollToModelBanner();
    };
    // Code writes the short texts, and only the other ones always need the model
    const mayNeedNoModel = detail === 'short' && !options.bypassCache;
    if (!isDownloaded && !mayNeedNoModel) return await askForModel();

    showRunStarted(run, isModelLoaded || mayNeedNoModel);
    run.waitsForModel = !mayNeedNoModel;
    const loading = isDownloaded && !isModelLoaded ? startModelLoad(run, runner) : null;
    const [evals, promptBuilder] = await Promise.all([evaluateForRun(run), promptBuilderPromise]);
    if (!isCurrentRun(run)) return;

    const basis = prepareText(run, evals, promptBuilder);
    const code = await findCodeText(run, evals, basis);
    if (!isCurrentRun(run)) return;
    // The longer text starts with the short one that the reader already knows
    const known = detail === 'long' && !options.bypassCache ? await findShortText(run) : null;
    const isReady = code !== null && isDownloaded && (isModelLoaded || (await isLoadedInTime(loading, options.bypassCache === true)));
    if (!isCurrentRun(run)) return;
    run.isStandIn = code !== null && !isReady;
    const bestUci = isReady ? evals.evalBefore?.pvs[0]?.moves[0] : undefined;
    const coach = isReady && !known ? await writeCoachText(run, runner, basis, bestUci, code) : null;
    if (!isCurrentRun(run)) return;
    const shown = code && showShortText(run, known ?? coach?.text ?? joinCodeText(code), basis, coach);
    if (shown && detail === 'short' && (mayNeedNoModel || coach)) return await saveAndShowExplanation(run, shown, evals);
    const walks = shown && (!options.bypassCache || coach) ? await proveWalks(run, evals, shown.text, shown.verdict?.verdict) : [];
    if (shown && walks.length > 0) {
      const next = isReady ? await writeCoachNext(run, runner, basis, bestUci, shown.text, walks) : null;
      if (!isCurrentRun(run)) return;
      const longer = `${shown.text}\n\n${next ?? joinWalks(walks)}`;
      renderCommentary(longer, run.moveCtx);
      return await saveAndShowExplanation(run, { ...shown, text: longer }, evals);
    }
    if (!isDownloaded) return await askForModel();

    run.waitsForModel = !code;
    const loadError = await loading;
    if (loadError) throw loadError;
    if (!isCurrentRun(run)) return;
    const written = await writeWithModel(run, runner, evals, basis, code, await claimGuardPromise);
    if (!written) return;
    if (written.text) await saveAndShowExplanation(run, written, evals);
    else showNoUsableText();
  } catch (err) {
    if (epoch !== panel.generationEpoch) return;
    abortController.abort();
    if (!panel.currentEvalBefore) clearEngineIntelligence();
    setStatusIndicator('Error', 'error');
    resetExplanation();
    showExplanationError(err);
  } finally {
    if (epoch === panel.generationEpoch) finishRun(abortController, needsDownload, trigger);
  }
}

/** Runs after every explanation that was not replaced by a newer one, also after an error. */
function finishRun(abortController: AbortController, needsDownload: boolean, trigger: HTMLElement | null): void {
  panel.activeStreamCancel?.();
  panel.activeStreamCancel = null;
  if (panel.generationAbortController === abortController) panel.generationAbortController = null;
  panel.isGenerating = false;
  ui.outputText.setAttribute('aria-busy', 'false');
  syncActionControls();
  if (needsDownload && panel.currentPageState?.isAllowed) {
    askForDownload(panel.currentPageState);
  } else if (!panel.lastExplanation && panel.currentMoveCtx) {
    // The run failed, so its engine search was stopped too
    scheduleLocalPreEval(panel.currentMoveCtx);
  }
  if (panel.currentPageState?.isAllowed && panel.lastExplanation) {
    setLongerButtonState(panel.lastExplanation.detail === 'long' ? 'longer-complete' : 'ready');
  }
  // The browser drops focus when the pressed button is hidden or disabled during the run.
  if (document.activeElement === document.body && document.hasFocus()) trigger?.focus({ preventScroll: true });
}
