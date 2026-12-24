/** Follows the selected move, and writes its explanation. */

import type { GenerationMetrics } from '../runtime/modelRunner.js';
import { formatFriendlyError, hasPanelPerWindow, isWindowsPlatform, relaxedSimdMessage } from '../runtime/platform.js';
import { LOCK_OFF_MESSAGE } from '../lock.js';
import { saveSettings } from '../storage/settings.js';
import {
  type CachedExplanationEntry,
  getCachedExplanation,
  makeExplanationCacheKey,
  putCachedExplanation,
} from '../storage/explanationCache.js';
import { classifyMoveVerdict, type VerdictTone } from '../core/analysisInsights.js';
import type { Verdict } from '../core/promptBuilder.js';
import type { MoveContext } from '../core/moveResolution.js';
import type { BoardPageState, EngineEval } from '../types.js';
import { formatParagraphInnerHtml } from './highlighter.js';
import { ui } from './elements.js';
import { type CoachLevel, type ModelSize, panel } from './state.js';
import { applyDefaultBoardArrows, clearBoardHighlight } from './board.js';
import {
  cancelLocalPreEval,
  evaluateMovePair,
  resolveStateMoveContext,
  scheduleLocalPreEval,
  stockfish,
} from './evaluation.js';
import { formatVariantLabel, isNearBottom, isUnsupportedVariant, makePreEvalKey, verdictToTone } from './helpers.js';
import {
  checkModelCachedDedup,
  getModelRunner,
  getPromptBuilderModule,
  updateSettingsModelCard,
} from './modelAccess.js';
import { checkModelBanner, setModelMissing } from './modelBanner.js';
import { applyAccessResult, revalidateFreshTabState } from './pageAccess.js';
import { resetCopyButtonIcon } from './sharing.js';
import {
  announce,
  clearEngineIntelligence,
  closeCopyFormatMenu,
  getDefaultPlaceholderText,
  getHighlightOptionsForMove,
  getModelNextStepText,
  labelMove,
  renderCommentary,
  renderEngineIntelligence,
  renderErrorState,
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

function applyCachedEntryToUi(
  entry: CachedExplanationEntry,
  moveCtx: MoveContext
): void {
  ui.modelBadge.textContent = `Second ${entry.modelKey || panel.currentSettings.modelSize}`;
  if (entry.verdict) {
    setHeaderVerdict(entry.verdict);
  }
  if (entry.evalBefore) {
    // Cancel any pending local Stockfish pre-eval so it cannot overwrite restored Cloud eval/verdict
    cancelLocalPreEval();
    renderEngineIntelligence(moveCtx, entry.evalBefore, entry.evalAfter ?? null);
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
    level: 'club',
    detail: (entry.detail === 'long' ? 'long' : 'short') as 'short' | 'long',
    model: (entry.modelKey === '0.8B' ? '0.8B' : '2B') as ModelSize,
  };
  panel.currentVote = entry.vote ?? null;
  setDockMode(true);
  setRatingVoteState(panel.currentVote, true);
  setLongerButtonState(panel.lastExplanation.detail === 'long' ? 'longer-complete' : 'ready');
  if (ui.downvotePrompt) {
    ui.downvotePrompt.style.display = panel.currentVote === 'down' ? 'flex' : 'none';
    if (panel.currentVote === 'down' && ui.reviewPrompt) ui.reviewPrompt.style.display = 'none';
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
    'club',
    'long',
    targetModel,
    panel.currentSettings.cloudEval
  );
  const shortKey = makeExplanationCacheKey(
    moveCtx.fenBefore,
    moveCtx.moveUci,
    'club',
    'short',
    targetModel,
    panel.currentSettings.cloudEval
  );

  try {
    const cached =
      (await getCachedExplanation(longKey)) ?? (await getCachedExplanation(shortKey));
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
  ui.modelBadge.textContent = `Second ${panel.currentSettings.modelSize}`;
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
  if (!panel.settingsReady || (hasPanelPerWindow() && !panel.hardwareProbeSettled)) {
    return;
  }
  if (panel.isDownloadingModel || panel.isReloadingRuntime) {
    return;
  }
  if (
    hasPanelPerWindow() &&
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
  if (
    panel.lastHardwareSupport &&
    (!panel.lastHardwareSupport.webAssemblySupported ||
      (isWindowsPlatform() && panel.lastHardwareSupport.relaxedSimdSupported === false))
  ) {
    return Promise.resolve();
  }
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
      if (panel.warmupTargetModel === targetModel && !/abort/i.test(String(err?.message || err))) {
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

export function updatePageState(
  state: BoardPageState,
  options: { abortInFlight?: boolean } = {}
): void {
  const abortInFlight = options.abortInFlight ?? true;
  const prevState = panel.currentPageState;
  const prevAllowed = prevState?.isAllowed;
  const prevGameId = prevState?.gameId;
  const prevFen = prevState?.fen;

  panel.currentPageState = state;
  panel.lastStateUpdatedAt = Date.now();

  if (!state.isAllowed) {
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
  panel.currentMoveCtx = moveCtx;

  const activePly =
    state.activeLine && state.activeLine.length > 0
      ? state.activeLine.length
      : state.activePly;
  const isStartPlyZero = activePly === 0 && !state.selectedMoveSan;
  const rawSan = isStartPlyZero ? undefined : moveCtx.moveSan || state.selectedMoveSan;
  panel.hasMoveSelected = Boolean(rawSan);

  // Explain Position Mode: when no move is selected (e.g. ply 0 or custom FEN), allow explaining the position if a real FEN exists
  const hasExplicitBoardContext = Boolean(
    state.fen || state.initialFen || (state.moves && state.moves.length > 0)
  );
  panel.canExplainPosition = Boolean(!panel.hasMoveSelected && moveCtx.fenBefore && hasExplicitBoardContext);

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

  const thisEpoch = ++panel.generationEpoch;
  const abortController = new AbortController();
  panel.generationAbortController = abortController;
  const capturedLevel: CoachLevel = 'club';
  let needsDownload = false;

  const runnerPromise = getModelRunner();
  const promptBuilderPromise = getPromptBuilderModule();
  const claimGuardPromise = import('../core/claimGuard.js');

  try {
    // 1. Revalidate active tab state immediately (Fail-Closed)
    const fresh = await revalidateFreshTabState();
    if (thisEpoch !== panel.generationEpoch) return;
    if (fresh) {
      updatePageState(fresh, { abortInFlight: false });
      syncActionControls();
      ui.btnMoreDetail.disabled = true;
    }

    if (!panel.currentPageState || !panel.currentPageState.isAllowed) {
      applyAccessResult(
        false,
        panel.currentPageState?.lockReason || LOCK_OFF_MESSAGE,
        panel.currentPageState?.pageType
      );
      renderPlaceholder(getDefaultPlaceholderText(), 'notice');
      return;
    }

    if (isUnsupportedVariant(panel.currentPageState.variant)) {
      renderPlaceholder(getDefaultPlaceholderText(), 'notice');
      return;
    }

    const moveCtx = resolveStateMoveContext(panel.currentPageState);
    panel.currentMoveCtx = moveCtx;
    const isPositionMode = !moveCtx.moveSan || !moveCtx.fenAfter;

    if (isPositionMode && !moveCtx.fenBefore) {
      panel.hasMoveSelected = false;
      panel.canExplainPosition = false;
      setStatusIndicator('Select a move', 'idle');
      renderPlaceholder('Select a move to explain.', 'welcome');
      return;
    }

    if (
      panel.lastHardwareSupport &&
      (!panel.lastHardwareSupport.webAssemblySupported ||
        (isWindowsPlatform() && panel.lastHardwareSupport.relaxedSimdSupported === false))
    ) {
      checkModelBanner();
      const isRelaxedSimdBlock =
        isWindowsPlatform() &&
        panel.lastHardwareSupport.webAssemblySupported &&
        panel.lastHardwareSupport.relaxedSimdSupported === false;
      setStatusIndicator(isRelaxedSimdBlock ? 'WASM blocked' : 'WASM unavailable', 'error');
      renderErrorState(
        isRelaxedSimdBlock
          ? relaxedSimdMessage()
          : 'WebAssembly is disabled or unsupported in this browser. Local AI inference cannot run.'
      );
      return;
    }

    // 2. Check persistent explanation cache (after fail-closed revalidation!)
    const targetModel: ModelSize = panel.currentSettings.modelSize;
    const cacheKey = makeExplanationCacheKey(
      moveCtx.fenBefore,
      isPositionMode ? undefined : moveCtx.moveUci,
      capturedLevel,
      detail,
      targetModel,
      panel.currentSettings.cloudEval
    );

    if (!options.bypassCache) {
      const cachedExplanation = await getCachedExplanation(cacheKey);
      if (thisEpoch !== panel.generationEpoch) return;
      if (cachedExplanation) {
        cancelLocalPreEval();
        applyCachedEntryToUi(cachedExplanation, moveCtx);
        announce(`${ui.selectedMovePill.textContent}. ${cachedExplanation.text}`);
        return;
      }
    }

    // 3. Enforce Explicit Model Download Consent Gate
    if (panel.isDownloadingModel) {
      if (!panel.lastExplanation) {
        renderPlaceholder(`Downloading Second ${targetModel}...`, 'notice');
      }
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      ui.modelBanner.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
      return;
    }

    const runner = await runnerPromise;
    if (thisEpoch !== panel.generationEpoch) return;

    const isTargetLoaded =
      runner.isModelLoaded() && runner.getCurrentModel() === targetModel;

    if (!isTargetLoaded) {
      const isCached = await checkModelCachedDedup(targetModel);
      if (thisEpoch !== panel.generationEpoch) return;

      if (!isCached) {
        panel.explainAfterDownloadKey = makePreEvalKey(moveCtx);
        await checkModelBanner();
        if (thisEpoch !== panel.generationEpoch) return;
        needsDownload = true;
        const prefersReducedMotion =
          typeof window !== 'undefined' &&
          window.matchMedia &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        ui.modelBanner.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
        return;
      }
    }

    setModelMissing(false);
    cancelLocalPreEval(makePreEvalKey(moveCtx));

    // 4. Clear previous explanation & rating state immediately before evaluation/loading starts
    panel.lastExplanation = null;
    panel.currentVote = null;
    setRatingVoteState(null, false);
    setDockMode(false);
    ui.downvotePrompt.style.display = 'none';
    ui.reviewPrompt.style.display = 'none';
    if (!panel.currentVerdictResult) {
      setHeaderVerdict(null);
    }
    ui.modelBadge.textContent = `Second ${targetModel}`;
    announce(isPositionMode ? 'Explaining the position.' : 'Explaining the move.');
    renderLoadingState(isTargetLoaded ? 'Analyzing...' : `Loading ${targetModel}...`);
    setStatusIndicator(isTargetLoaded ? 'Evaluating...' : 'Loading...', 'busy');

    const loadModelTask = (async () => {
      if (isTargetLoaded) return;
      try {
        const hadInFlightWarmup = Boolean(panel.warmupPromise && panel.warmupTargetModel === targetModel);
        if (hadInFlightWarmup) {
          await panel.warmupPromise;
          if (thisEpoch !== panel.generationEpoch) return;
        }

        if (!runner.isModelLoaded() || runner.getCurrentModel() !== targetModel) {
          if (hadInFlightWarmup && panel.lastWarmupError) {
            throw panel.lastWarmupError;
          }
          await runner.loadModel(targetModel, (p) => {
            if (thisEpoch !== panel.generationEpoch) return;
            if (p.phase === 'downloading' || p.phase === 'loading') {
              const pct = Math.max(0, Math.min(100, Math.round(p.percent)));
              renderLoadingState(`Loading ${targetModel} (${pct}%)...`);
              setStatusIndicator(`Loading ${pct}%`, 'busy');
            }
          });
        }
        if (thisEpoch !== panel.generationEpoch) return;
        ui.modelBanner.style.display = 'none';
        panel.lastKnownModelCached = true;
        updateSettingsModelCard(true);
      } catch (err) {
        abortController.abort();
        throw err;
      }
    })();

    // Render instant eval bar, verdict, Multi-PV, and arrows the millisecond evalTask resolves — NEVER blocked on loadModelTask!
    const evalTask = evaluateMovePair(moveCtx, abortController.signal, thisEpoch).then((res) => {
      if (thisEpoch === panel.generationEpoch && !abortController.signal.aborted) {
        renderEngineIntelligence(moveCtx, res.evalBefore, res.evalAfter);
        applyDefaultBoardArrows();
      }
      return res;
    });

    const [, evalResult, promptBuilderMod, claimGuardMod] = await Promise.all([
      loadModelTask,
      evalTask,
      promptBuilderPromise,
      claimGuardPromise,
    ]);
    if (thisEpoch !== panel.generationEpoch) return;

    const { evalBefore, evalAfter } = evalResult;

    // Determine final verdict (checkmate-safe via classifyMoveVerdict, falling back cleanly)
    let computedVerdict: Verdict | string | null = null;
    let computedVerdictTone: VerdictTone = 'neutral';
    let scoreBeforeText: string | undefined;
    let scoreAfterText: string | undefined;

    if (!isPositionMode && evalAfter && moveCtx.moveUci) {
      const moverColor = moveCtx.fenBefore.trim().split(/\s+/)[1] === 'b' ? 'black' : 'white';
      const verdictInfo = classifyMoveVerdict(
        evalBefore,
        evalAfter,
        moverColor,
        moveCtx.moveUci,
        moveCtx.fenAfter
      );
      panel.currentVerdictResult = verdictInfo;
      computedVerdict = verdictInfo.verdict;
      computedVerdictTone = verdictInfo.tone;
      scoreBeforeText = verdictInfo.scoreBeforeText;
      scoreAfterText = verdictInfo.scoreAfterText;
      // Preserve compatibility if promptBuilderMod.classifyVerdict is mocked in unit tests and not checkmate
      if (computedVerdict !== 'Checkmate' && typeof promptBuilderMod.classifyVerdict === 'function') {
        const pbVerdict = promptBuilderMod.classifyVerdict(evalBefore, evalAfter, moveCtx.moveUci);
        if (pbVerdict) {
          computedVerdict = pbVerdict;
          computedVerdictTone = verdictToTone(pbVerdict);
        }
      }
      setHeaderVerdict(computedVerdict);
    } else {
      setHeaderVerdict(null);
    }

    const inferenceReq = promptBuilderMod.buildPromptForInference({
      task: isPositionMode ? 'explain_position' : 'explain_move',
      fen: moveCtx.fenBefore,
      moveUci: isPositionMode ? undefined : moveCtx.moveUci,
      evalBefore,
      evalAfter: isPositionMode ? null : evalAfter,
      level: capturedLevel,
      detail,
    });

    // Sentences that the board proves false never reach the screen
    const claimGuard = claimGuardMod.createClaimGuard({
      fen: moveCtx.fenBefore,
      moveUci: isPositionMode ? undefined : moveCtx.moveUci,
      evalBefore,
      evalAfter: isPositionMode ? null : evalAfter,
      facts: (inferenceReq.userMessage ?? '')
        .split('\n')
        .filter((line) => line.startsWith('- '))
        .map((line) => line.slice(2)),
      verdict: computedVerdict,
    });

    setStatusIndicator('Streaming...', 'busy');
    renderLoadingState('Explaining...');
    ui.outputText.setAttribute('aria-busy', 'true');
    let streamedCommentary = '';
    let lastRenderedTrimmed = '';
    let lastVisibleText = '';
    let commentaryDirty = false;
    let rafPending = false;
    let rafId: number | null = null;
    let streamFinished = false;
    let streamInitialized = false;
    let finalizedParaCount = 0;
    let finalizedSourceOffset = 0;
    let activeCaretEl: HTMLSpanElement | null = null;
    const streamParaEls: HTMLParagraphElement[] = [];

    const cancelPendingRaf = () => {
      streamFinished = true;
      rafPending = false;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    panel.activeStreamCancel = cancelPendingRaf;

    const highlightOptions = getHighlightOptionsForMove(moveCtx);

    const removeTrackedCaret = () => {
      if (activeCaretEl) {
        activeCaretEl.remove();
        activeCaretEl = null;
      }
    };

    const appendTrackedCaret = (parent: HTMLElement) => {
      const caret = document.createElement('span');
      caret.className = 'streaming-caret';
      caret.setAttribute('aria-hidden', 'true');
      parent.appendChild(caret);
      activeCaretEl = caret;
    };

    const PARA_BREAK_RE = /\n{2,}/g;

    const updateIncrementalCommentary = (raw: string, showCaret: boolean): void => {
      const normalized = raw.includes('\r') ? raw.replace(/\r\n/g, '\n') : raw;
      const trimmedLeading = normalized.trimStart();
      if (!trimmedLeading) return;

      if (!streamInitialized) {
        ui.outputText.innerHTML = '';
        streamInitialized = true;
        finalizedSourceOffset = 0;
      }

      // If final text diverged in length from streamed prefix, reset cleanly
      if (finalizedSourceOffset > trimmedLeading.length) {
        ui.outputText.innerHTML = '';
        streamParaEls.length = 0;
        finalizedParaCount = 0;
        finalizedSourceOffset = 0;
      }

      // Remove prior tracked caret in O(1) instead of scanning the DOM
      removeTrackedCaret();

      const tail =
        finalizedSourceOffset === 0
          ? trimmedLeading
          : trimmedLeading.slice(finalizedSourceOffset);
      PARA_BREAK_RE.lastIndex = 0;
      let cursor = 0;
      let breakMatch = PARA_BREAK_RE.exec(tail);

      while (breakMatch !== null) {
        const completedPart = tail.slice(cursor, breakMatch.index).trim();
        if (completedPart.length > 0) {
          let pEl = streamParaEls[finalizedParaCount];
          if (!pEl) {
            pEl = document.createElement('p');
            pEl.className = 'commentary-para';
            streamParaEls[finalizedParaCount] = pEl;
            ui.outputText.appendChild(pEl);
          }
          pEl.innerHTML = formatParagraphInnerHtml(completedPart, highlightOptions);
          finalizedParaCount++;
        }
        cursor = breakMatch.index + breakMatch[0].length;
        breakMatch = PARA_BREAK_RE.exec(tail);
      }

      if (cursor > 0) {
        finalizedSourceOffset += cursor;
      }

      const activePart = tail.slice(cursor).trim();

      if (activePart.length > 0) {
        let activeEl = streamParaEls[finalizedParaCount];
        if (!activeEl) {
          activeEl = document.createElement('p');
          activeEl.className = 'commentary-para';
          streamParaEls[finalizedParaCount] = activeEl;
          ui.outputText.appendChild(activeEl);
        }
        activeEl.innerHTML = formatParagraphInnerHtml(activePart, highlightOptions);
        if (showCaret) {
          appendTrackedCaret(activeEl);
        }
      } else {
        while (streamParaEls.length > finalizedParaCount) {
          streamParaEls.pop()?.remove();
        }
        if (showCaret && streamParaEls.length > 0) {
          appendTrackedCaret(streamParaEls[streamParaEls.length - 1]);
        }
      }
      lastRenderedTrimmed = trimmedLeading.trimEnd();
    };

    const flushStreamToDom = () => {
      rafPending = false;
      rafId = null;
      if (streamFinished || thisEpoch !== panel.generationEpoch) return;

      const hasCommentaryUpdate = commentaryDirty && streamedCommentary.trim().length > 0;
      if (!hasCommentaryUpdate) return;

      commentaryDirty = false;
      const visibleText = claimGuard ? claimGuard.check(streamedCommentary, false).text : streamedCommentary;
      // The claim check releases whole sentences, so most tokens change nothing on screen
      if (visibleText === lastVisibleText) return;
      lastVisibleText = visibleText;

      const shouldStickCommentary = isNearBottom(ui.proseScrollContainer);
      updateIncrementalCommentary(visibleText, true);

      if (shouldStickCommentary) {
        ui.proseScrollContainer.scrollTop = ui.proseScrollContainer.scrollHeight;
      }
    };

    const scheduleFlush = () => {
      if (!rafPending && !streamFinished) {
        rafPending = true;
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(flushStreamToDom);
        } else {
          flushStreamToDom();
        }
      }
    };

    const maxTokens = detail === 'long' ? 450 : 256;

    const result = await runner.generate(
      inferenceReq.prompt,
      (token) => {
        if (thisEpoch !== panel.generationEpoch) return;
        streamedCommentary += token;
        commentaryDirty = true;
        scheduleFlush();
      },
      {
        maxTokens,
        userMessage: inferenceReq.userMessage,
        systemMessage: inferenceReq.systemMessage,
      }
    );

    cancelPendingRaf();
    if (panel.activeStreamCancel === cancelPendingRaf) {
      panel.activeStreamCancel = null;
    }

    if (thisEpoch !== panel.generationEpoch) return;

    const rawCommentary = (result.text || streamedCommentary).trim();
    const finalCommentary = claimGuard ? claimGuard.check(rawCommentary, true).text : rawCommentary;
    ui.outputText.setAttribute('aria-busy', 'false');

    if (!finalCommentary) {
      renderPlaceholder(getDefaultPlaceholderText(), 'welcome');
      panel.lastExplanation = null;
      panel.currentVote = null;
      setRatingVoteState(null, false);
      setLongerButtonState('idle');
      setDockMode(false);
      setRestingStatus();
      return;
    }

    // Flush final tokens cleanly WITHOUT the streaming caret, preserving finalized <p> nodes
    const shouldStickEnd = isNearBottom(ui.proseScrollContainer);
    if (streamInitialized) {
      if (finalCommentary !== lastRenderedTrimmed) {
        updateIncrementalCommentary(finalCommentary, false);
      } else {
        removeTrackedCaret();
      }
      // Guarantee zero orphaned carets remain anywhere in outputText
      removeTrackedCaret();
    } else {
      renderCommentary(finalCommentary, moveCtx);
    }
    if (shouldStickEnd) {
      ui.proseScrollContainer.scrollTop = ui.proseScrollContainer.scrollHeight;
    }

    const finalMetrics = (result as { text: string; metrics?: GenerationMetrics }).metrics;

    const isCacheableEval = (ev?: EngineEval | null): ev is EngineEval =>
      Boolean(
        ev &&
          Array.isArray(ev.pvs) &&
          ev.pvs.every((pv) => pv && Array.isArray(pv.moves) && pv.score && typeof pv.score === 'object')
      );

    const explanationId = `exp_${Date.now()}`;
    const cacheEntry: CachedExplanationEntry = {
      key: cacheKey,
      fenBefore: moveCtx.fenBefore,
      fenAfter: moveCtx.fenAfter,
      moveUci: isPositionMode ? undefined : moveCtx.moveUci,
      moveSan: isPositionMode ? undefined : moveCtx.moveSan,
      ply: panel.lastResolvedPly,
      gameId: panel.currentPageState.gameId,
      level: capturedLevel,
      detail,
      modelKey: targetModel,
      prompt: inferenceReq.prompt,
      text: finalCommentary,
      verdict: computedVerdict ?? undefined,
      verdictTone: computedVerdictTone,
      scoreBeforeText,
      scoreAfterText,
      evalBefore: isCacheableEval(evalBefore) ? evalBefore : undefined,
      evalAfter: isCacheableEval(evalAfter) ? evalAfter : undefined,
      explanationId,
      vote: null,
      metrics: finalMetrics,
      timestamp: Date.now(),
    };
    await putCachedExplanation(cacheEntry).catch(() => {});
    if (thisEpoch !== panel.generationEpoch) return;

    setStatusIndicator('Ready', 'ready');

    panel.lastExplanation = {
      id: explanationId,
      cacheKey,
      fen: moveCtx.fenBefore,
      move: isPositionMode ? 'position' : moveCtx.moveSan || 'position',
      prompt: inferenceReq.prompt,
      text: finalCommentary,
      level: capturedLevel,
      detail,
      model: targetModel,
    };
    panel.currentVote = null;

    // The dock makes the reading area shorter. Keep the last lines in view for a reader who followed the text.
    const prose = ui.proseScrollContainer;
    const followsText = prose.scrollTop > 0 && isNearBottom(prose);
    setDockMode(true);
    if (followsText) prose.scrollTop = prose.scrollHeight;
    setRatingVoteState(null, true);
    setLongerButtonState(detail === 'long' ? 'longer-complete' : 'ready');
    if (ui.downvotePrompt) ui.downvotePrompt.style.display = 'none';
    announce(`${ui.selectedMovePill.textContent}. ${finalCommentary}`);

    const nextCount = (panel.currentSettings.completedExplanationsCount ?? 0) + 1;
    panel.currentSettings.completedExplanationsCount = nextCount;
    void saveSettings({ completedExplanationsCount: nextCount }).catch(() => {});
  } catch (err: any) {
    if (thisEpoch !== panel.generationEpoch) return;
    if (!panel.currentEvalBefore) clearEngineIntelligence();
    setStatusIndicator('Error', 'error');
    panel.lastExplanation = null;
    panel.currentVote = null;
    setRatingVoteState(null, false);
    setLongerButtonState('idle');
    setDockMode(false);
    const rawMsg = String(err?.message || err);
    if (isWindowsPlatform()) {
      const friendly = formatFriendlyError(rawMsg, 'generate');
      renderErrorState(`Could not finish explanation: ${friendly.message}`);
      if (friendly.suggest08B && panel.currentSettings.modelSize === '2B') {
        const isQuotaErr = /QuotaExceededError|storage is full|Cannot write past|not enough space/i.test(
          rawMsg
        );
        const modelTitle = document.getElementById('model-banner-title');
        if (modelTitle) modelTitle.textContent = 'Switch to 0.8B recommended';
        const modelDesc = document.getElementById('model-banner-desc');
        if (modelDesc) {
          modelDesc.textContent = isQuotaErr
            ? 'Second 2B ran into a browser storage limit on this drive. Switch to the lighter 0.8B model (~508 MB).'
            : 'Second 2B hit a browser memory limit on this device. Switch to the lighter 0.8B model (~508 MB).';
        }
        ui.btnDownloadModel.style.display = 'none';
        ui.modelBanner.style.display = 'flex';
        ui.modelBannerDeviceNote.style.display = 'flex';
        ui.modelBannerDeviceNote.classList.add('is-error');
        ui.modelBannerDeviceText.textContent = isQuotaErr
          ? 'Storage limit reached on 2B. Switch to 0.8B (~508 MB) instead.'
          : 'Memory limit reached on 2B. Switch to 0.8B (~508 MB) instead.';
        ui.btnSwitch08b.style.display = 'inline-flex';
        syncShellBannerClasses();
      }
    } else {
      renderErrorState(`Could not finish explanation: ${rawMsg}`);
    }
  } finally {
    if (thisEpoch === panel.generationEpoch) {
      panel.activeStreamCancel?.();
      panel.activeStreamCancel = null;
      if (panel.generationAbortController === abortController) {
        panel.generationAbortController = null;
      }
      panel.isGenerating = false;
      ui.outputText.setAttribute('aria-busy', 'false');
      syncActionControls();
      if (needsDownload && panel.currentPageState?.isAllowed) {
        // Keep the engine result on screen and move the user to the download button.
        setRestingStatus();
        renderIdleContent();
        ui.btnDownloadModel.focus({ preventScroll: true });
        announce(getModelNextStepText());
        scheduleLocalPreEval(resolveStateMoveContext(panel.currentPageState));
      } else if (!panel.lastExplanation && panel.currentMoveCtx) {
        // The run failed, so its engine search was stopped too
        scheduleLocalPreEval(panel.currentMoveCtx);
      }
      if (panel.currentPageState?.isAllowed && panel.lastExplanation) {
        setLongerButtonState(
          panel.lastExplanation.detail === 'long' ? 'longer-complete' : 'ready'
        );
      }
      // The browser drops focus when the pressed button is hidden or disabled during the run.
      if (document.activeElement === document.body && document.hasFocus()) {
        trigger?.focus({ preventScroll: true });
      }
    }
  }
}
