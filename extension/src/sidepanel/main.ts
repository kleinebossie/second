/**
 * Side Panel Main UI Controller for Second Chrome Extension.
 *
 * Implements full interactive lifecycle:
 * - Fail-closed fair-play live game locking with monotonic request sequencing.
 * - Explicit user consent gate before downloading local model weights (~1.2 GB).
 * - Zero-wait Engine Intelligence strip (eval bar, verdict, swing, quick tags,
 *   Multi-PV top-3 lines) powered by Stockfish WASM + Polite Lichess Cloud Eval.
 * - Interactive SVG Chess Mini-Board preview and live Lichess SVG board arrows
 *   on hovering/clicking commentary tokens and engine lines.
 * - Persistent bounded LRU explanation cache with 0ms auto-restore, preserved
 *   vote state, and clickable Reviewed Moves session history strip.
 * - Streaming move & position commentary with pulsing caret and live telemetry.
 * - Smart contextual floating dock, Follow (auto-explain) mode, keyboard
 *   shortcuts, non-standard variant guard, and accessible Settings modal.
 */

import type {
  ModelRunner,
  GenerationMetrics,
  DownloadProgress,
} from '../runtime/modelRunner.js';
import {
  checkHardwareCapabilities,
  probeModelCachedInOpfs,
  removeObsoleteModelFiles,
  type HardwareSupport,
} from '../runtime/modelMetadata.js';
import {
  acquireWakeLockBestEffort,
  checkStorageQuotaForModel,
  formatWindowsFriendlyError,
  isWindowsPlatform,
  PENDING_EXPLAIN_COMMAND_KEY,
  probePartialDownloadBytes,
  requestPersistentStorageBestEffort,
  type PendingExplainCommand,
} from '../runtime/platform.js';
import { StockfishEngine } from '../engine/stockfish.js';
import { CloudEvalClient } from '../engine/cloudEval.js';
import {
  detectPageType,
  evaluatePageAccess,
  getCachedFinishedGameData,
  LOCK_OFF_MESSAGE,
  OTHER_PAGE_MESSAGE,
  PUZZLE_OFF_MESSAGE,
  VERIFYING_GAME_MESSAGE,
} from '../lock.js';
import {
  loadSettings,
  saveSettings,
  DEFAULT_SETTINGS,
  type ExtensionSettings,
} from '../storage/settings.js';
import {
  saveRating,
  deleteRating,
  getRatings,
  exportRatingsAsJsonBlob,
  type UserRating,
} from '../storage/ratings.js';
import {
  makeExplanationCacheKey,
  getCachedExplanation,
  putCachedExplanation,
  updateCachedExplanationVote,
  clearExplanationCache,
  type CachedExplanationEntry,
} from '../storage/explanationCache.js';
import {
  evalToWhiteWinChance,
  formatEngineScore,
  classifyMoveVerdict,
  formatMultiPvLines,
  resolveSanToSquares,
  collectLegalPawnPushes,
  deriveEvalAfterSafe,
  type FormattedPvLine,
  type MoveVerdictResult,
  type VerdictTone,
} from '../core/analysisInsights.js';
import type { Verdict } from '../core/promptBuilder.js';
import { resolveMoveContext, type MoveContext } from '../core/moveResolution.js';
import { fetchLichessGameApi } from '../api/lichessApi.js';
import type {
  LichessGameState,
  EngineEval,
  BoardHighlightPayload,
  BoardArrow,
  NavigateMoveDirection,
  TabBadgeState,
} from '../types.js';
import {
  formatCommentaryHtml,
  formatParagraphInnerHtml,
  formatMoveWithNumber,
  plyFromFen,
  extractSanFromMoveToken,
  escapeHtml,
  type HighlightOptions,
} from './highlighter.js';
import { buildEngineBrief, sideToMoveLabel, type EngineBrief } from './engineBrief.js';

export { formatMoveWithNumber };

type CoachLevel = ExtensionSettings['level'];
type ModelSize = ExtensionSettings['modelSize'];

/** Completed explanations before a good moment (thumbs-up or copy) may show the review prompt. */
const REVIEW_PROMPT_MIN_EXPLANATIONS = 5;
/** If the first prompt was ignored, ask once more after this many further explanations, then never again. */
const REVIEW_PROMPT_REPEAT_AFTER = 50;

// Controller Singletons (ModelRunner and promptBuilder are lazy-loaded to keep initial UI parse fast)
const stockfish = new StockfishEngine();
const cloudEval = new CloudEvalClient();

let modelRunnerModulePromise: Promise<typeof import('../runtime/modelRunner.js')> | null = null;
let modelRunnerInstance: ModelRunner | null = null;
let promptBuilderModulePromise: Promise<typeof import('../core/promptBuilder.js')> | null = null;

function getModelRunnerModule(): Promise<typeof import('../runtime/modelRunner.js')> {
  if (!modelRunnerModulePromise) {
    modelRunnerModulePromise = import('../runtime/modelRunner.js');
  }
  return modelRunnerModulePromise;
}

async function getModelRunner(): Promise<ModelRunner> {
  if (modelRunnerInstance) return modelRunnerInstance;
  const mod = await getModelRunnerModule();
  if (!modelRunnerInstance) {
    modelRunnerInstance = new mod.ModelRunner();
    if (isWindowsPlatform()) {
      configureWindowsModelRunner(modelRunnerInstance);
    }
  }
  return modelRunnerInstance;
}

function isEffectiveWebGpuEnabled(): boolean {
  if (!isWindowsPlatform()) return true;
  if (currentSettings.webGpuEnabled === false) {
    // If auto-disabled for a specific adapter and the user's GPU/driver changed, allow retrying
    const recordedAdapter = currentSettings.webGpuAutoDisabledAdapter;
    const liveAdapter = lastHardwareSupport?.adapterInfo;
    if (
      currentSettings.webGpuAutoDisabledReason &&
      recordedAdapter &&
      liveAdapter &&
      recordedAdapter !== liveAdapter
    ) {
      return true;
    }
    return false;
  }
  return true;
}

function configureWindowsModelRunner(runner: ModelRunner): void {
  runner.setWebGpuEnabled?.(isEffectiveWebGpuEnabled());
  runner.setWebGpuFallbackCallback?.((event) => {
    currentSettings.webGpuEnabled = false;
    currentSettings.webGpuAutoDisabledReason = event.reason;
    currentSettings.webGpuAutoDisabledAdapter = event.adapterInfo;
    void saveSettings({
      webGpuEnabled: false,
      webGpuAutoDisabledReason: event.reason,
      webGpuAutoDisabledAdapter: event.adapterInfo,
    }).catch(() => {});
    syncWindowsWebGpuSettingsRow();
    updateSettingsModelCard(lastKnownModelCached);
  });
}

function getPromptBuilderModule(): Promise<typeof import('../core/promptBuilder.js')> {
  if (!promptBuilderModulePromise) {
    promptBuilderModulePromise = import('../core/promptBuilder.js');
  }
  return promptBuilderModulePromise;
}

let inFlightCacheCheck: Promise<boolean> | null = null;
let inFlightCacheModel: ModelSize | null = null;
let lastKnownModelCached = false;
/** True only after a cache check confirmed that the selected model is not on this device. */
let modelMissing = false;
/** Move key the user asked to explain before the model was downloaded. */
let explainAfterDownloadKey: string | null = null;
let isStartingModel = false;

async function checkModelCachedDedup(targetModel: ModelSize): Promise<boolean> {
  if (modelRunnerInstance?.isModelLoaded() && modelRunnerInstance.getCurrentModel() === targetModel) {
    lastKnownModelCached = true;
    return true;
  }
  if (inFlightCacheCheck && inFlightCacheModel === targetModel) {
    return inFlightCacheCheck;
  }
  inFlightCacheModel = targetModel;
  const p = (async () => {
    const opfsResult = await probeModelCachedInOpfs(targetModel);
    if (opfsResult !== null) {
      lastKnownModelCached = opfsResult;
      return opfsResult;
    }
    const runner = await getModelRunner();
    if (runner.isModelLoaded() && runner.getCurrentModel() === targetModel) {
      lastKnownModelCached = true;
      return true;
    }
    const cached = await runner.isModelCached(targetModel);
    lastKnownModelCached = cached;
    return cached;
  })().finally(() => {
    if (inFlightCacheCheck === p) {
      inFlightCacheCheck = null;
      inFlightCacheModel = null;
    }
  });
  inFlightCacheCheck = p;
  return p;
}

// ============================================================================
// Application State
// ============================================================================
let currentSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
let currentLichessState: LichessGameState | null = null;
let settingsReady = false;
let isGenerating = false;
let isDownloadingModel = false;
let isReloadingRuntime = false;
let isSavingRating = false;
let releaseDownloadWakeLock: (() => void) | null = null;
let lastStateUpdatedAt = 0;
let pendingExplainCommand: PendingExplainCommand | null = null;
let stateEvalSequenceId = 0;
let generationEpoch = 0;
let cacheRestoreEpoch = 0;
let generationAbortController: AbortController | null = null;
let activeTabId: number | null = null;
let currentWindowId: number | null = null;
let activeStreamCancel: (() => void) | null = null;
let lastHardwareSupport: HardwareSupport | null = null;
let hasMoveSelected = false;
let canExplainPosition = false;
let lastResolvedSan: string | undefined = undefined;
let lastResolvedPly: number | undefined = undefined;
let lastResolvedPath: string | undefined = undefined;
let lastResolvedLineKey: string | undefined = undefined;
let lastWarmupError: unknown = null;
let lastBadgeState: TabBadgeState | null = null;
let lastBadgeTabId: number | null = null;

// Engine Intelligence State
let currentMoveCtx: MoveContext | null = null;
let currentEvalBefore: EngineEval | null = null;
let currentVerdictResult: MoveVerdictResult | null = null;
let currentFormattedPvs: FormattedPvLine[] = [];
let currentEngineBrief: EngineBrief | null = null;
let lastHoveredTokenEl: HTMLElement | null = null;

/**
 * Coalesces rapid bursts of Stockfish UCI `info` progress callbacks (50+ lines per search)
 * into at most one DOM update per animation frame, while guaranteeing clean cancellation
 * before the final evaluation renders.
 */
function createProgressCoalescer(
  renderFn: (partial: EngineEval) => void
): { push: (partial: EngineEval) => void; cancel: () => void } {
  let pendingPartial: EngineEval | null = null;
  let rafId: number | null = null;
  let cancelled = false;

  const flush = () => {
    rafId = null;
    if (cancelled || !pendingPartial) return;
    const next = pendingPartial;
    pendingPartial = null;
    renderFn(next);
  };

  return {
    push: (partial: EngineEval) => {
      if (cancelled) return;
      if (typeof requestAnimationFrame !== 'function') {
        renderFn(partial);
        return;
      }
      pendingPartial = partial;
      if (rafId === null) {
        rafId = requestAnimationFrame(flush);
      }
    },
    cancel: () => {
      cancelled = true;
      pendingPartial = null;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
  };
}

// Timers
let autoExplainTimer: ReturnType<typeof setTimeout> | null = null;
let copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
let settingsFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

export interface ExplanationRecord {
  id: string;
  cacheKey: string;
  fen: string;
  move: string;
  prompt: string;
  text: string;
  level: CoachLevel;
  detail: 'short' | 'long';
  model: ModelSize;
}

let lastExplanation: ExplanationRecord | null = null;
let currentVote: 'up' | 'down' | null = null;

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

// ============================================================================
// Speculative Pre-Evaluation & Instant Engine Intelligence
// ============================================================================
let preEvalTimer: ReturnType<typeof setTimeout> | null = null;
let preEvalAbortController: AbortController | null = null;
let preEvalKey: string | null = null;

function makePreEvalKey(moveCtx: Pick<MoveContext, 'fenBefore' | 'moveUci'> | null | undefined): string {
  if (!moveCtx?.fenBefore) return '';
  return `${moveCtx.fenBefore}\0${moveCtx.moveUci ?? ''}`;
}

function cancelLocalPreEval(preserveKey?: string): void {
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

function cancelAutoExplainTimer(): void {
  if (autoExplainTimer !== null) {
    clearTimeout(autoExplainTimer);
    autoExplainTimer = null;
  }
}

function isUnsupportedVariant(variant?: string): boolean {
  if (!variant) return false;
  const norm = variant.trim().toLowerCase();
  return norm !== '' && norm !== 'standard' && norm !== 'fromposition' && norm !== 'chess960';
}

function formatVariantLabel(variant: string): string {
  const clean = variant.trim();
  if (!clean) return 'Non-standard';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Speculatively pre-evaluates the selected position using LOCAL Stockfish ONLY
 * (`priority: 'low'`) so both instant eval/best-line previews AND subsequent
 * Explain Move runs feel immediate. Strictly gated to allowed standard-chess
 * pages, visible sidepanels, and positions that do not already have a restored
 * cached explanation & evaluation.
 */
function scheduleLocalPreEval(moveCtx: MoveContext): void {
  const isHidden =
    typeof document !== 'undefined' && document.visibilityState === 'hidden';

  if (
    !currentLichessState?.isAllowed ||
    isUnsupportedVariant(currentLichessState.variant) ||
    (!hasMoveSelected && !canExplainPosition) ||
    !moveCtx.fenBefore ||
    isHidden ||
    isGenerating ||
    isWarmingModel
  ) {
    cancelLocalPreEval();
    return;
  }

  const targetKey = makePreEvalKey(moveCtx);

  // Never let speculative local Stockfish overwrite a restored cached explanation + eval (e.g. Cloud d42)
  if (
    lastExplanation &&
    currentEvalBefore &&
    makePreEvalKey(currentMoveCtx) === targetKey
  ) {
    cancelLocalPreEval();
    return;
  }

  // If cached evals already exist, display them immediately without waiting!
  const cachedCloudBefore = currentSettings.cloudEval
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
        ? (currentSettings.cloudEval ? cloudEval.getCached?.(moveCtx.fenAfter) : null) ||
          stockfish.getCached?.(moveCtx.fenAfter, { multiPv: 1 })
        : null);
    renderEngineIntelligence(moveCtx, existingBefore, existingAfter);
    if (existingAfter || !moveCtx.moveUci) {
      applyDefaultBoardArrows();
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
  const settleMs = currentSettings.cloudEval ? 450 : 300;
  preEvalTimer = setTimeout(() => {
    preEvalTimer = null;
    if (
      !currentLichessState?.isAllowed ||
      isUnsupportedVariant(currentLichessState.variant) ||
      (!hasMoveSelected && !canExplainPosition) ||
      (typeof document !== 'undefined' && document.visibilityState === 'hidden') ||
      isGenerating ||
      isWarmingModel
    ) {
      return;
    }
    if (lastExplanation && currentEvalBefore && makePreEvalKey(currentMoveCtx) === targetKey) {
      return;
    }
    const latestCtx = resolveStateMoveContext(currentLichessState);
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
          isGenerating ||
          makePreEvalKey(currentMoveCtx) !== targetKey ||
          (lastExplanation && currentEvalBefore)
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
          !currentLichessState?.isAllowed ||
          isGenerating ||
          isWarmingModel ||
          (typeof document !== 'undefined' && document.visibilityState === 'hidden') ||
          makePreEvalKey(currentMoveCtx) !== targetKey ||
          (lastExplanation && currentEvalBefore)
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
          !currentLichessState?.isAllowed ||
          isGenerating ||
          makePreEvalKey(currentMoveCtx) !== targetKey ||
          (lastExplanation && currentEvalBefore)
        ) {
          return;
        }
        renderEngineIntelligence(latestCtx, evalBefore, evalAfter);
        applyDefaultBoardArrows();
      } catch {
        // ignore aborted or failed speculative pre-eval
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

// ============================================================================
// DOM Element References
// ============================================================================
let appShell = document.getElementById('app-shell')!;
let lockBanner = document.getElementById('lock-banner')!;
let lockBannerTitle = document.getElementById('lock-banner-title')!;
let lockBannerText = document.getElementById('lock-banner-text')!;
let lockBannerActions = document.getElementById('lock-banner-actions')!;
let btnOpenLichess = document.getElementById('btn-open-lichess') as HTMLButtonElement;
let variantBanner = document.getElementById('variant-banner')!;
let variantBannerText = document.getElementById('variant-banner-text')!;

let modelBanner = document.getElementById('model-banner')!;
let modelBannerDeviceNote = document.getElementById('model-banner-device-note')!;
let modelBannerDeviceText = document.getElementById('model-banner-device-text')!;
let btnSwitch08b = document.getElementById('btn-switch-08b') as HTMLButtonElement;
let btnDownloadModel = document.getElementById('btn-download-model') as HTMLButtonElement;
let btnCancelDownload = document.getElementById('btn-cancel-download') as HTMLButtonElement;
let downloadProgressTrack = document.getElementById('download-progress-track')!;
let downloadProgressFill = document.getElementById('download-progress-fill')!;
let downloadProgressRow = document.getElementById('download-progress-row')!;
let downloadProgressText = document.getElementById('download-progress-text')!;
let downloadProgressMeta = document.getElementById('download-progress-meta')!;

let readingRoom = document.getElementById('reading-room')!;
let selectedMovePill = document.getElementById('selected-move-pill')!;
let selectedMoveVerdict = document.getElementById('selected-move-verdict')!;
let modelBadge = document.getElementById('model-badge')!;

let engineIntelStrip = document.getElementById('engine-intel-strip')!;
let evalScoreBadge = document.getElementById('eval-score-badge')!;
let evalBarWhite = document.getElementById('eval-bar-white')!;
let bestMoveChip = document.getElementById('best-move-chip') as HTMLButtonElement;
let bestMoveSan = document.getElementById('best-move-san')!;

let btnExplainMove = document.getElementById('btn-explain-move') as HTMLButtonElement;
let btnStopGeneration = document.getElementById('btn-stop-generation') as HTMLButtonElement;

let ratingsBar = document.getElementById('ratings-bar')!;
let btnMoreDetail = document.getElementById('btn-more-detail') as HTMLButtonElement;
let btnRegenerate = document.getElementById('btn-regenerate') as HTMLButtonElement;
let btnCopyCommentary = document.getElementById('btn-copy-commentary') as HTMLButtonElement;
let btnCopyMenu = document.getElementById('btn-copy-menu') as HTMLButtonElement;
let copyFormatMenu = document.getElementById('copy-format-menu')!;
let btnCopyPlain = document.getElementById('btn-copy-plain') as HTMLButtonElement;
let btnCopyLichessStudy = document.getElementById('btn-copy-lichess-study') as HTMLButtonElement;
let btnCopyDiscordCard = document.getElementById('btn-copy-discord-card') as HTMLButtonElement;
let toggleShareAttribution = document.getElementById('toggle-share-attribution') as HTMLInputElement;

let downvotePrompt = document.getElementById('downvote-prompt')!;
let btnReportDownvote = document.getElementById('btn-report-downvote') as HTMLButtonElement;
let btnDismissDownvote = document.getElementById('btn-dismiss-downvote') as HTMLButtonElement;

let reviewPrompt = document.getElementById('review-prompt')!;
let btnReviewLeave = document.getElementById('btn-review-leave') as HTMLButtonElement;
let btnReviewBug = document.getElementById('btn-review-bug') as HTMLButtonElement;
let btnReviewDismiss = document.getElementById('btn-review-dismiss') as HTMLButtonElement;

let statusIndicator = document.getElementById('status-indicator')!;
let proseScrollContainer = document.getElementById('prose-scroll-container')!;
let outputText = document.getElementById('output-text')!;
let srAnnouncer = document.getElementById('sr-announcer')!;

let btnRateUp = document.getElementById('btn-rate-up') as HTMLButtonElement;
let btnRateDown = document.getElementById('btn-rate-down') as HTMLButtonElement;

// Settings Modal Elements
let settingsModal = document.getElementById('settings-modal')!;
let btnSettingsOpen = document.getElementById('btn-settings-open') as HTMLButtonElement;
let btnSettingsClose = document.getElementById('btn-settings-close') as HTMLButtonElement;
let settingsModelName = document.getElementById('settings-model-name')!;
let settingsModelBackend = document.getElementById('settings-model-backend')!;
let settingsModelCacheStatus = document.getElementById('settings-model-cache-status')!;
let settingModel = document.getElementById('setting-model') as HTMLSelectElement;
let settingCloudEval = document.getElementById('setting-cloud-eval') as HTMLInputElement;
let settingBoardArrows = document.getElementById('setting-board-arrows') as HTMLInputElement;
let settingAutoExplain = document.getElementById('setting-auto-explain') as HTMLInputElement;
let settingWebGpuRow = document.getElementById('setting-webgpu-row') as HTMLLabelElement | null;
let settingWebGpu = document.getElementById('setting-webgpu') as HTMLInputElement | null;
let settingWebGpuSub = document.getElementById('setting-webgpu-sub') as HTMLSpanElement | null;
let btnExportRatings = document.getElementById('btn-export-ratings') as HTMLButtonElement;
let btnDeleteModel = document.getElementById('btn-delete-model') as HTMLButtonElement;
let deleteConfirmRow = document.getElementById('delete-confirm-row')!;
let btnConfirmDeleteYes = document.getElementById('btn-confirm-delete-yes') as HTMLButtonElement;
let btnConfirmDeleteNo = document.getElementById('btn-confirm-delete-no') as HTMLButtonElement;
let settingsFeedback = document.getElementById('settings-feedback')!;
let hwStatusInfo = document.getElementById('hw-status-info')!;

let previouslyFocusedElement: HTMLElement | null = null;

// ============================================================================
// Live Board Overlay & Tab Messaging Helpers
// ============================================================================
function sendMessageToActiveTab(message: Record<string, unknown>): void {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage || activeTabId === null) return;
  try {
    chrome.tabs.sendMessage(activeTabId, message, () => {
      // Touch lastError to prevent unchecked runtime.lastError warnings
      void chrome.runtime?.lastError;
    });
  } catch {
    // ignore unreachable tab
  }
}

function highlightBoard(payload: BoardHighlightPayload): void {
  if (
    !currentSettings.showBoardArrows ||
    !currentLichessState?.isAllowed ||
    isUnsupportedVariant(currentLichessState.variant)
  ) {
    return;
  }
  sendMessageToActiveTab({ type: 'HIGHLIGHT_BOARD', payload });
}

function clearBoardHighlight(): void {
  sendMessageToActiveTab({ type: 'CLEAR_BOARD_HIGHLIGHT' });
}

function navigateBoardMove(direction: NavigateMoveDirection, ply?: number): void {
  if (!currentLichessState?.isAllowed) return;
  sendMessageToActiveTab({ type: 'NAVIGATE_MOVE', direction, ply });
}

function notifyTabBadge(state: TabBadgeState): void {
  if (activeTabId === null) return;
  if (state === lastBadgeState && activeTabId === lastBadgeTabId) return;
  lastBadgeState = state;
  lastBadgeTabId = activeTabId;
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    chrome.runtime.sendMessage(
      { type: 'UPDATE_TAB_BADGE', tabId: activeTabId, state },
      () => {
        void chrome.runtime?.lastError;
      }
    );
  } catch {
    // ignore
  }
}

function parseUciToEndpoints(uci?: string): { from: string; to: string } | null {
  if (!uci || uci.length < 4) return null;
  const clean = uci.trim().toLowerCase();
  const from = clean.slice(0, 2);
  const to = clean.slice(2, 4);
  if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) return null;
  return { from, to };
}

function buildDefaultBoardArrows(): BoardArrow[] {
  const arrows: BoardArrow[] = [];
  const bestLine = currentFormattedPvs[0];
  const playedEndpoints = parseUciToEndpoints(currentMoveCtx?.moveUci);

  if (bestLine && bestLine.from && bestLine.to) {
    arrows.push({ from: bestLine.from, to: bestLine.to, color: 'emerald', opacity: 0.9 });
  }

  if (playedEndpoints) {
    const sameAsBest =
      bestLine &&
      bestLine.from === playedEndpoints.from &&
      bestLine.to === playedEndpoints.to;
    if (!sameAsBest) {
      const tone = currentVerdictResult?.tone;
      const color = tone === 'blunder' || tone === 'mistake' ? 'coral' : 'gold';
      arrows.push({
        from: playedEndpoints.from,
        to: playedEndpoints.to,
        color,
        opacity: 0.85,
      });
    }
  }
  return arrows;
}

function applyDefaultBoardArrows(): void {
  if (
    !currentSettings.showBoardArrows ||
    !currentLichessState?.isAllowed ||
    isUnsupportedVariant(currentLichessState.variant)
  ) {
    clearBoardHighlight();
    return;
  }
  const arrows = buildDefaultBoardArrows();
  if (arrows.length > 0) {
    highlightBoard({ arrows });
  } else {
    clearBoardHighlight();
  }
}

// ============================================================================
// UI State Renderers
// ============================================================================
/** Title of the reading area: the move, the position with the side to move, or neither. */
function setMoveTitle(move?: string, positionFen?: string): void {
  selectedMovePill.textContent =
    move ?? (positionFen ? `Position, ${sideToMoveLabel(positionFen)}` : 'No move selected');
  selectedMovePill.classList.toggle('is-position', !move && Boolean(positionFen));
  selectedMovePill.classList.toggle('is-empty', !move && !positionFen);
}

function setHeaderVerdict(verdict?: Verdict | string | null): void {
  if (!verdict) {
    selectedMoveVerdict.style.display = 'none';
    selectedMoveVerdict.textContent = '';
    selectedMoveVerdict.className = 'verdict-label';
    return;
  }

  selectedMoveVerdict.style.display = 'inline-block';
  selectedMoveVerdict.textContent = verdict;
  const slug = verdict.toLowerCase().replace(/\s+/g, '-');
  selectedMoveVerdict.className = `verdict-label verdict-${slug}`;
}

function syncShellBannerClasses(): void {
  const hasLock = lockBanner.style.display !== 'none';
  const hasVariant = variantBanner.style.display !== 'none';
  const hasModel = modelBanner.style.display !== 'none';
  appShell.classList.toggle('is-locked', hasLock);
  appShell.classList.toggle('is-downloading', isDownloadingModel);
  appShell.classList.toggle('has-banner', hasLock || hasVariant || hasModel);
}

function setDockMode(active: boolean): void {
  if (active) {
    ratingsBar.classList.remove('is-idle');
    readingRoom.classList.remove('is-idle');
  } else {
    ratingsBar.classList.add('is-idle');
    readingRoom.classList.add('is-idle');
  }
  btnRegenerate.disabled = !active || isGenerating || !currentLichessState?.isAllowed;
  const copyDisabled = !active || !lastExplanation?.text;
  btnCopyCommentary.disabled = copyDisabled;
  if (btnCopyMenu) btnCopyMenu.disabled = copyDisabled;
  if (copyDisabled) closeCopyFormatMenu();
}

function setRatingVoteState(vote: 'up' | 'down' | null, enabled: boolean): void {
  btnRateUp.disabled = !enabled;
  btnRateDown.disabled = !enabled;

  if (vote === 'up') {
    btnRateUp.className = 'btn-thumb up active-up';
    btnRateUp.setAttribute('aria-pressed', 'true');
    btnRateDown.className = 'btn-thumb down';
    btnRateDown.setAttribute('aria-pressed', 'false');
  } else if (vote === 'down') {
    btnRateDown.className = 'btn-thumb down active-down';
    btnRateDown.setAttribute('aria-pressed', 'true');
    btnRateUp.className = 'btn-thumb up';
    btnRateUp.setAttribute('aria-pressed', 'false');
  } else {
    btnRateUp.className = 'btn-thumb up';
    btnRateUp.setAttribute('aria-pressed', 'false');
    btnRateDown.className = 'btn-thumb down';
    btnRateDown.setAttribute('aria-pressed', 'false');
  }
}

function setLongerButtonState(mode: 'idle' | 'ready' | 'longer-complete'): void {
  if (mode === 'idle') {
    btnMoreDetail.disabled = true;
    btnMoreDetail.textContent = 'Longer';
    btnMoreDetail.title = 'Generate a longer explanation for this move (L)';
    btnMoreDetail.classList.remove('active-mode');
  } else if (mode === 'ready') {
    btnMoreDetail.disabled = isGenerating || isReloadingRuntime || !currentLichessState?.isAllowed;
    btnMoreDetail.textContent = 'Longer';
    btnMoreDetail.title = 'Generate a longer explanation for this move (L)';
    btnMoreDetail.classList.remove('active-mode');
  } else {
    btnMoreDetail.disabled = isGenerating || isReloadingRuntime || !currentLichessState?.isAllowed;
    btnMoreDetail.textContent = 'Shorter';
    btnMoreDetail.title = 'Switch to a shorter explanation for this move (L)';
    btnMoreDetail.classList.remove('active-mode');
  }
}

function setExplainButtonLabel(label: string): void {
  const span = btnExplainMove.querySelector('span');
  if (span) {
    span.textContent = label;
  } else {
    btnExplainMove.textContent = label;
  }
}

function setExportButtonCount(count?: number): void {
  const span = btnExportRatings.querySelector('span');
  const label =
    typeof count === 'number' && count > 0
      ? `Export ratings (${count})`
      : 'Export ratings';
  if (span) {
    span.textContent = label;
  } else {
    btnExportRatings.textContent = label;
  }
}

function showSettingsToast(message: string, isError = false): void {
  if (settingsFeedbackTimer !== null) {
    clearTimeout(settingsFeedbackTimer);
    settingsFeedbackTimer = null;
  }
  settingsFeedback.textContent = message;
  settingsFeedback.classList.toggle('is-error', isError);
  if (!isError && message) {
    settingsFeedbackTimer = setTimeout(() => {
      settingsFeedbackTimer = null;
      if (settingsFeedback.textContent === message) {
        settingsFeedback.textContent = '';
      }
    }, 2400);
  }
}

const BRAND_EMBLEM_SVG = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
  <path fill="#e5c07b" d="M 11.2 2.2 L 12.8 3.9 C 16.8 4.4, 19.2 7.2, 18.8 11.0 C 18.4 13.9, 16.0 15.9, 11.8 17.5 L 6.1 17.5 C 7.0 15.0, 10.4 12.9, 12.9 10.4 C 14.0 9.3, 13.5 7.6, 11.8 7.3 C 10.5 7.1, 9.4 7.9, 8.7 9.2 L 6.3 10.7 C 5.1 11.1, 4.1 10.1, 4.7 8.8 L 7.0 5.8 C 7.8 4.7, 9.0 4.0, 10.4 3.8 Z"/>
  <circle cx="8.5" cy="6.8" r="0.65" fill="#121316"/>
  <rect x="5.7" y="18.8" width="10.1" height="2.2" rx="0.7" fill="#f1ebd9"/>
  <rect x="16.7" y="18.8" width="2.2" height="2.2" rx="0.7" fill="#34d399"/>
</svg>`;

type StatusTone = 'ready' | 'busy' | 'locked' | 'error' | 'idle';

function setStatusIndicator(text: string, tone: StatusTone = 'idle'): void {
  // Busy steps change quickly. They stay visible but are not read out one by one.
  statusIndicator.setAttribute('aria-live', tone === 'busy' ? 'off' : 'polite');
  if (statusIndicator.textContent !== text) statusIndicator.textContent = text;
  statusIndicator.dataset.tone = tone;
}

/** Sends one message to screen readers. The commentary area itself is not a live region. */
function announce(message: string): void {
  srAnnouncer.textContent = message;
}

function isFairPlayLock(pageType?: string): boolean {
  return pageType === 'game' || pageType === 'puzzle';
}

/** Shows the status that matches the current state when no explanation is running. */
function setRestingStatus(): void {
  if (!currentLichessState?.isAllowed) {
    const fairPlay = !currentLichessState || isFairPlayLock(currentLichessState.pageType);
    setStatusIndicator(fairPlay ? 'Locked' : 'Off', fairPlay ? 'locked' : 'idle');
  } else if (isDownloadingModel) {
    setStatusIndicator(isStartingModel ? 'Starting model' : 'Downloading', 'busy');
  } else if (isWarmingModel) {
    setStatusIndicator('Loading model', 'busy');
  } else if (isUnsupportedVariant(currentLichessState.variant)) {
    setStatusIndicator('Unsupported', 'idle');
  } else if (!hasMoveSelected && !canExplainPosition) {
    setStatusIndicator('Select a move', 'idle');
  } else if (modelMissing) {
    setStatusIndicator('No model', 'idle');
  } else {
    setStatusIndicator('Ready', 'ready');
  }
}

function setDownloadButtonText(label: string): void {
  const span = btnDownloadModel.querySelector('span');
  if (span) {
    span.textContent = label;
  } else {
    btnDownloadModel.textContent = label;
  }
}

function formatPlaceholderHtml(message: string): string {
  const match = message.match(/^Explain (.+) \(E\)\.$/);
  if (match) {
    return `Explain <code class="welcome-move-code">${escapeHtml(match[1])}</code> with <kbd class="kbd-hint">E</kbd>`;
  }
  return escapeHtml(message);
}

function renderPlaceholder(
  message: string,
  variant: 'welcome' | 'notice' = 'welcome'
): void {
  outputText.setAttribute('aria-busy', 'false');
  if (variant === 'notice') {
    outputText.innerHTML = `<div class="commentary-notice"><p class="commentary-placeholder">${escapeHtml(message)}</p></div>`;
    return;
  }
  outputText.innerHTML = `<div class="welcome-card">
    <div class="welcome-emblem" aria-hidden="true">${BRAND_EMBLEM_SVG}</div>
    <p class="commentary-placeholder">${formatPlaceholderHtml(message)}</p>
  </div>`;
}

/**
 * Fills the reading area when there is no explanation. Without the model it shows the
 * Stockfish result, so the panel is useful before and during the download.
 */
function renderIdleContent(): void {
  if (lastExplanation || isGenerating) return;
  if (!currentLichessState?.isAllowed) {
    renderPlaceholder(getDefaultPlaceholderText(), currentLichessState ? 'notice' : 'welcome');
    return;
  }
  const needsModel = modelMissing || isDownloadingModel;
  if (!needsModel || !currentEngineBrief) {
    renderPlaceholder(getDefaultPlaceholderText(), 'welcome');
    return;
  }
  const options = getHighlightOptionsForMove(currentMoveCtx);
  const { summary, detail } = currentEngineBrief;
  outputText.setAttribute('aria-busy', 'false');
  outputText.innerHTML = `<div class="engine-brief">
    <p class="engine-brief-source">From Stockfish</p>
    <p class="commentary-para">${formatParagraphInnerHtml(summary, options)}</p>
    ${detail ? `<p class="commentary-para">${formatParagraphInnerHtml(detail, options)}</p>` : ''}
    <p class="engine-brief-next">${escapeHtml(getModelNextStepText())}</p>
  </div>`;
}

function getModelNextStepText(): string {
  const subject = hasMoveSelected ? 'move' : 'position';
  const requested =
    explainAfterDownloadKey !== null && explainAfterDownloadKey === makePreEvalKey(currentMoveCtx);
  if (isDownloadingModel) {
    return requested
      ? `Second will explain this ${subject} when the download finishes.`
      : `You can explain this ${subject} when the download finishes.`;
  }
  return requested
    ? `Download the model above, and Second will explain this ${subject}.`
    : 'Download the model to explain why.';
}

function renderLoadingState(stageText: string): void {
  outputText.setAttribute('aria-busy', 'true');
  outputText.innerHTML = `<div class="commentary-loading"><span class="loading-dot" aria-hidden="true"></span><span>${escapeHtml(stageText)}</span></div>`;
}

function renderErrorState(message: string): void {
  outputText.setAttribute('aria-busy', 'false');
  outputText.innerHTML = `<div class="commentary-error" role="alert">${escapeHtml(message)}</div>`;
}

function getHighlightOptionsForMove(moveCtx?: MoveContext | null): HighlightOptions {
  const ctx = moveCtx ?? currentMoveCtx;
  if (!ctx?.fenBefore) return { interactive: true };
  const pushes = collectLegalPawnPushes(ctx.fenBefore, ctx.fenAfter, ctx.moveSan);
  return {
    legalPawnMoves: pushes.all,
    legalPawnMovesBefore: pushes.before,
    legalPawnMovesAfter: pushes.after,
    interactive: true,
  };
}

function renderCommentary(rawText: string, moveCtx?: MoveContext | null): void {
  lastHoveredTokenEl = null;
  if (!rawText || !rawText.trim()) {
    renderIdleContent();
    return;
  }
  outputText.innerHTML = formatCommentaryHtml(rawText, getHighlightOptionsForMove(moveCtx));
}

// ============================================================================
// Slim Zero-Wait Eval Line Renderer
// ============================================================================
function clearEngineIntelligence(): void {
  currentEvalBefore = null;
  currentVerdictResult = null;
  currentFormattedPvs = [];
  currentEngineBrief = null;
  lastHoveredTokenEl = null;
  engineIntelStrip.style.display = 'none';
  readingRoom.classList.remove('has-engine-intel');
  bestMoveChip.style.display = 'none';
  bestMoveSan.textContent = '--';
}

function renderEngineIntelligence(
  moveCtx: MoveContext,
  evalBefore: EngineEval | null,
  evalAfter: EngineEval | null,
  options: { isPartial?: boolean } = {}
): void {
  if (!currentLichessState?.isAllowed || isUnsupportedVariant(currentLichessState.variant)) {
    clearEngineIntelligence();
    return;
  }

  currentEvalBefore = evalBefore;

  const displayEval = evalAfter || evalBefore;
  const displayFen = evalAfter ? moveCtx.fenAfter || moveCtx.fenBefore : moveCtx.fenBefore;
  if (!displayEval || !Array.isArray(displayEval.pvs) || displayEval.pvs.length === 0) {
    engineIntelStrip.style.display = 'none';
    readingRoom.classList.remove('has-engine-intel');
    return;
  }

  try {
    engineIntelStrip.style.display = 'flex';
    readingRoom.classList.add('has-engine-intel');

    // 1. Score badge & slim Monograph eval bar
    const scoreText = formatEngineScore(displayEval, displayFen);
    const whitePct = Math.max(
      3,
      Math.min(97, Math.round(evalToWhiteWinChance(displayEval, displayFen)))
    );
    evalScoreBadge.textContent = scoreText;
    evalScoreBadge.className =
      'eval-score-badge' +
      (whitePct >= 56 ? ' is-white-adv' : whitePct <= 44 ? ' is-black-adv' : '');
    evalBarWhite.style.width = `${whitePct}%`;

    // Until the played move has its own score, do not show the score from before it.
    const isMate = /#$/.test(moveCtx.moveSan || '');
    const isScorePending = Boolean(moveCtx.moveUci && !evalAfter && !isMate);
    if (isMate && !evalAfter) {
      const moverIsWhite = moveCtx.fenBefore.trim().split(/\s+/)[1] !== 'b';
      evalScoreBadge.textContent = '#';
      evalBarWhite.style.width = moverIsWhite ? '97%' : '3%';
    }
    engineIntelStrip.classList.toggle('is-score-pending', isScorePending);
    if (isScorePending) {
      evalScoreBadge.textContent = '\u2026';
      evalScoreBadge.className = 'eval-score-badge';
    }

    // 2. Verdict (only when both evalBefore and evalAfter exist for a played move)
    if (evalBefore && evalAfter && moveCtx.moveUci && !options.isPartial) {
      const moverColor = moveCtx.fenBefore.trim().split(/\s+/)[1] === 'b' ? 'black' : 'white';
      const verdictRes = classifyMoveVerdict(
        evalBefore,
        evalAfter,
        moverColor,
        moveCtx.moveUci,
        moveCtx.fenAfter
      );
      currentVerdictResult = verdictRes;
      setHeaderVerdict(verdictRes.verdict);
    } else if (!moveCtx.moveUci) {
      currentVerdictResult = null;
    }

    // 3. Best move hint (only shown when a better move exists or in position mode)
    const pvEval = evalBefore || evalAfter;
    const pvFen = evalBefore ? moveCtx.fenBefore : displayFen;
    const lines = pvEval ? formatMultiPvLines(pvFen, pvEval, 1) : [];
    currentFormattedPvs = lines;

    const top = lines[0];
    const playedUci = (moveCtx.moveUci || '').trim().toLowerCase();
    const playedWasBest = Boolean(
      top && playedUci && top.firstUci.toLowerCase() === playedUci
    );
    if (top?.firstSan && !playedWasBest) {
      bestMoveSan.textContent = top.firstSan;
      bestMoveChip.style.display = 'inline-flex';
    } else {
      bestMoveChip.style.display = 'none';
    }

    // 4. Plain-language engine summary, shown while the model is not available
    if (!options.isPartial) {
      currentEngineBrief = buildEngineBrief({
        moveCtx,
        moveLabel: selectedMovePill.textContent || '',
        evalBefore,
        evalAfter,
        verdict: currentVerdictResult,
      });
      if (modelMissing || isDownloadingModel) renderIdleContent();
    }
  } catch (err) {
    console.debug('Failed to render engine intelligence:', err);
  }
}

function verdictToTone(verdict?: string | null): VerdictTone {
  switch ((verdict || '').toLowerCase()) {
    case 'best':
    case 'only move':
    case 'checkmate':
      return 'best';
    case 'good':
      return 'good';
    case 'inaccuracy':
      return 'inaccuracy';
    case 'mistake':
      return 'mistake';
    case 'blunder':
      return 'blunder';
    default:
      return 'neutral';
  }
}

function applyCachedEntryToUi(
  entry: CachedExplanationEntry,
  moveCtx: MoveContext
): void {
  modelBadge.textContent = `Second ${entry.modelKey || currentSettings.modelSize}`;
  if (entry.verdict) {
    setHeaderVerdict(entry.verdict);
  }
  if (entry.evalBefore) {
    // Cancel any pending local Stockfish pre-eval so it cannot overwrite restored Cloud eval/verdict
    cancelLocalPreEval();
    renderEngineIntelligence(moveCtx, entry.evalBefore, entry.evalAfter ?? null);
    applyDefaultBoardArrows();
  }
  renderCommentary(entry.text, moveCtx);
  setRestingStatus();

  lastExplanation = {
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
  currentVote = entry.vote ?? null;
  setDockMode(true);
  setRatingVoteState(currentVote, true);
  setLongerButtonState(lastExplanation.detail === 'long' ? 'longer-complete' : 'ready');
  if (downvotePrompt) {
    downvotePrompt.style.display = currentVote === 'down' ? 'flex' : 'none';
    if (currentVote === 'down' && reviewPrompt) reviewPrompt.style.display = 'none';
  }
}

async function tryAutoRestoreCachedExplanation(moveCtx: MoveContext): Promise<boolean> {
  const restoreId = ++cacheRestoreEpoch;
  if (!moveCtx.fenBefore || !currentLichessState?.isAllowed || isGenerating) {
    return false;
  }

  const targetModel: ModelSize = currentSettings.modelSize;
  const longKey = makeExplanationCacheKey(
    moveCtx.fenBefore,
    moveCtx.moveUci,
    'club',
    'long',
    targetModel,
    currentSettings.cloudEval
  );
  const shortKey = makeExplanationCacheKey(
    moveCtx.fenBefore,
    moveCtx.moveUci,
    'club',
    'short',
    targetModel,
    currentSettings.cloudEval
  );

  try {
    const cached =
      (await getCachedExplanation(longKey)) ?? (await getCachedExplanation(shortKey));
    if (
      restoreId !== cacheRestoreEpoch ||
      isGenerating ||
      !currentLichessState?.isAllowed ||
      currentMoveCtx?.fenBefore !== moveCtx.fenBefore ||
      currentMoveCtx?.moveUci !== moveCtx.moveUci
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

// ============================================================================
// Core Controls & Access Helpers
// ============================================================================
function isLichessUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return hostname === 'lichess.org' || hostname.endsWith('.lichess.org');
  } catch {
    return false;
  }
}

function syncActionControls(): void {
  const unsupported = isUnsupportedVariant(currentLichessState?.variant);
  const allowedAndSupported = Boolean(currentLichessState?.isAllowed && !unsupported);

  if (isGenerating) {
    btnExplainMove.disabled = true;
    btnExplainMove.style.display = 'none';
    btnStopGeneration.style.display = 'inline-flex';
    btnStopGeneration.disabled = false;
  } else {
    btnStopGeneration.style.display = 'none';
    btnExplainMove.style.display = '';
    const canRun = allowedAndSupported && !isDownloadingModel && (hasMoveSelected || canExplainPosition);
    btnExplainMove.disabled = !canRun;
    setExplainButtonLabel(hasMoveSelected ? 'Explain move' : canExplainPosition ? 'Explain position' : 'Explain move');
  }

  const lockModelSettings =
    isGenerating || isDownloadingModel || isReloadingRuntime || isProbingDownload;
  if (isReloadingRuntime) {
    btnExplainMove.disabled = true;
    btnMoreDetail.disabled = true;
  } else if (
    isWindowsPlatform() &&
    lastExplanation &&
    allowedAndSupported &&
    !isGenerating &&
    !isDownloadingModel
  ) {
    btnMoreDetail.disabled = false;
  }
  settingModel.disabled = lockModelSettings;
  if (settingWebGpu) settingWebGpu.disabled = lockModelSettings;
  btnDeleteModel.disabled = lockModelSettings || deleteConfirmRow.style.display !== 'none';
  syncShellBannerClasses();
  btnRegenerate.disabled =
    !lastExplanation || isGenerating || isReloadingRuntime || !allowedAndSupported;
  const copyDisabled = !lastExplanation?.text;
  btnCopyCommentary.disabled = copyDisabled;
  if (btnCopyMenu) btnCopyMenu.disabled = copyDisabled;
  if (copyDisabled) closeCopyFormatMenu();
}

function getDefaultPlaceholderText(): string {
  if (currentLichessState && !currentLichessState.isAllowed) {
    if (currentLichessState.pageType === 'game') {
      return 'Available after the game ends.';
    }
    return 'Open a Lichess analysis board, study, or finished game.';
  }
  if (isUnsupportedVariant(currentLichessState?.variant)) {
    return `${formatVariantLabel(currentLichessState!.variant!)} not supported. Standard chess only.`;
  }
  if (currentLichessState?.isAllowed && !hasMoveSelected) {
    if (canExplainPosition) {
      return 'Select a move, or click Explain position.';
    }
    return 'Select a move to explain.';
  }
  if (currentLichessState?.isAllowed && hasMoveSelected && lastResolvedSan) {
    const move = labelMove(lastResolvedSan, lastResolvedPly, currentMoveCtx);
    if (isDownloadingModel) return `You can explain ${move} when the download finishes.`;
    if (modelMissing) return `Download the model to explain ${move}.`;
    return `Explain ${move} (E).`;
  }
  return 'Select a move, then click Explain move.';
}

function abortActiveGeneration(options: { userStopped?: boolean } = {}): void {
  generationEpoch++;
  cancelLocalPreEval();
  cancelAutoExplainTimer();
  resetCopyButtonIcon();
  if (activeStreamCancel) {
    activeStreamCancel();
    activeStreamCancel = null;
  }
  if (generationAbortController) {
    generationAbortController.abort();
    generationAbortController = null;
  }
  modelRunnerInstance?.stop();
  isGenerating = false;
  outputText.setAttribute('aria-busy', 'false');
  syncActionControls();
  setRestingStatus();
  if (options.userStopped) {
    lastExplanation = null;
    currentVote = null;
    if (downvotePrompt) downvotePrompt.style.display = 'none';
    closeCopyFormatMenu();
    setHeaderVerdict(currentVerdictResult?.verdict ?? null);
    setRatingVoteState(null, false);
    setLongerButtonState('idle');
    setDockMode(false);
    renderPlaceholder('Stopped.', 'notice');
    if (!btnExplainMove.disabled) {
      btnExplainMove.focus();
    }
  }
}

function invalidateCurrentCommentary(): void {
  lastHoveredTokenEl = null;
  lastExplanation = null;
  currentVote = null;
  if (downvotePrompt) downvotePrompt.style.display = 'none';
  if (reviewPrompt) reviewPrompt.style.display = 'none';
  closeCopyFormatMenu();
  setHeaderVerdict(currentVerdictResult?.verdict ?? null);
  setRatingVoteState(null, false);
  setLongerButtonState('idle');
  setDockMode(false);
  modelBadge.textContent = `Second ${currentSettings.modelSize}`;
  renderIdleContent();
}

function isNearBottom(el: HTMLElement, thresholdPx = 42): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= thresholdPx;
}

// ============================================================================
// Download Progress Formatting (MB / MB/s / ETA)
// ============================================================================
function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

function formatEta(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  // Round up so the estimate does not jump on every progress event.
  if (seconds <= 55) return `about ${Math.ceil(seconds / 5) * 5} s left`;
  return `about ${Math.ceil(seconds / 60)} min left`;
}

function updateDownloadProgressUi(
  progress: Pick<DownloadProgress, 'phase' | 'percent' | 'message'> & Partial<DownloadProgress>
): void {
  const { phase, message, loadedBytes = 0, totalBytes = 0 } = progress;
  const hasBytes = phase === 'downloading' && loadedBytes > 0 && totalBytes > 0;
  isStartingModel = phase === 'ready' || (phase === 'loading' && progress.percent >= 95);

  // The runner reserves the last 5% for model start. The panel shows the real download share.
  const rawPercent = isStartingModel ? 100 : hasBytes ? (loadedBytes / totalBytes) * 100 : progress.percent;
  const percent = Math.max(0, Math.min(100, Math.floor(rawPercent)));

  let text = message;
  const details: string[] = [];
  if (isStartingModel) {
    text = 'Download complete. First startup can take a minute.';
  } else if (hasBytes) {
    text = `${percent}% · ${formatBytesMb(loadedBytes)} of ${formatBytesMb(totalBytes)}`;
    if (progress.bytesPerSec) {
      details.push(`${(progress.bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`);
    }
    const eta = formatEta(progress.etaSeconds);
    if (eta) details.push(eta);
  }

  downloadProgressTrack.style.display = 'block';
  downloadProgressTrack.setAttribute('aria-valuenow', String(percent));
  downloadProgressTrack.setAttribute('aria-valuetext', text);
  downloadProgressFill.style.width = `${Math.max(percent, 2)}%`;
  downloadProgressRow.style.display = 'flex';
  downloadProgressText.style.display = 'block';
  downloadProgressText.textContent = text;
  downloadProgressMeta.textContent = details.join(' · ');
  setModelBannerCopy();
  setRestingStatus();
}

function hideDownloadProgress(): void {
  downloadProgressTrack.classList.remove('is-error');
  downloadProgressTrack.style.display = 'none';
  downloadProgressRow.style.display = 'none';
  downloadProgressText.style.display = 'none';
  downloadProgressMeta.textContent = '';
}

/** Title and description of the model card for the current download state. */
function setModelBannerCopy(): void {
  const title = document.getElementById('model-banner-title');
  const desc = document.getElementById('model-banner-desc');
  if (!title || !desc) return;
  if (isDownloadingModel) {
    title.textContent = isStartingModel ? 'Starting model' : 'Downloading model';
    desc.textContent = currentLichessState?.isAllowed
      ? 'Keep this panel open. You can still step through your game.'
      : 'Keep this panel open until the download finishes.';
    return;
  }
  const size = currentSettings.modelSize;
  title.textContent = 'Download the local model';
  desc.textContent = `One-time download of the ${size} model (${size === '0.8B' ? '~508 MB' : '~1.2 GB'}) from Hugging Face. After that it runs on your computer. No account needed, and you can delete it anytime in Settings.`;
}

// ============================================================================
// Startup & Lifecycle
// ============================================================================
async function resolveCurrentWindowId(): Promise<number | null> {
  if (typeof chrome === 'undefined' || !chrome.windows?.getCurrent) {
    return currentWindowId;
  }
  return new Promise<number | null>((resolve) => {
    try {
      chrome.windows.getCurrent((win) => {
        void chrome.runtime?.lastError;
        if (typeof win?.id === 'number') {
          currentWindowId = win.id;
          resolve(win.id);
        } else {
          resolve(currentWindowId);
        }
      });
    } catch {
      resolve(currentWindowId);
    }
  });
}

async function consumePendingExplainCommand(): Promise<void> {
  if (
    !isWindowsPlatform() ||
    typeof chrome === 'undefined' ||
    !chrome.storage?.session?.get
  ) {
    return;
  }
  try {
    const res = await chrome.storage.session.get([PENDING_EXPLAIN_COMMAND_KEY]);
    const pending = res?.[PENDING_EXPLAIN_COMMAND_KEY] as PendingExplainCommand | undefined;
    if (!pending || typeof pending.createdAt !== 'number') return;
    if (Date.now() - pending.createdAt > 10_000) {
      await chrome.storage.session.remove?.([PENDING_EXPLAIN_COMMAND_KEY]).catch(() => {});
      return;
    }
    if (
      currentWindowId !== null &&
      typeof pending.windowId === 'number' &&
      pending.windowId !== currentWindowId
    ) {
      return;
    }
    pendingExplainCommand = pending;
    await chrome.storage.session.remove?.([PENDING_EXPLAIN_COMMAND_KEY]).catch(() => {});
  } catch {
    // ignore unavailable session storage
  }
}

let hardwareProbeSettled = false;
let lastExecutedCommandId: string | null = null;
let isProbingDownload = false;

function maybeRunPendingExplainCommand(): void {
  if (!pendingExplainCommand) return;
  if (Date.now() - pendingExplainCommand.createdAt > 10_000) {
    pendingExplainCommand = null;
    return;
  }
  if (
    pendingExplainCommand.commandId &&
    pendingExplainCommand.commandId === lastExecutedCommandId
  ) {
    pendingExplainCommand = null;
    return;
  }
  // Wait until persisted settings (model size, WebGPU auto-disable) and Windows hardware probe
  // settle so cold-open shortcuts never run against a default model / stale GPU settings.
  if (!settingsReady || (isWindowsPlatform() && !hardwareProbeSettled)) {
    return;
  }
  if (isDownloadingModel || isReloadingRuntime) {
    return;
  }
  if (
    isWindowsPlatform() &&
    currentWindowId !== null &&
    typeof pendingExplainCommand.windowId === 'number' &&
    pendingExplainCommand.windowId !== currentWindowId
  ) {
    pendingExplainCommand = null;
    return;
  }
  if (
    typeof pendingExplainCommand.tabId === 'number' &&
    activeTabId !== null &&
    pendingExplainCommand.tabId !== activeTabId
  ) {
    return;
  }
  if (currentLichessState?.isAllowed && !isGenerating && !btnExplainMove.disabled) {
    const cmdId = pendingExplainCommand.commandId ?? null;
    pendingExplainCommand = null;
    if (cmdId) lastExecutedCommandId = cmdId;
    void runExplanation('short');
  }
}

async function init(): Promise<void> {
  const isWindows = isWindowsPlatform();
  if (typeof document !== 'undefined' && document.documentElement) {
    if (isWindows) {
      document.documentElement.dataset.platform = 'windows';
    } else {
      delete document.documentElement.dataset.platform;
    }
  }

  setupEventListeners();

  // Attach Chrome listeners synchronously BEFORE any async windowId/storage calls so
  // runtime messages arriving during cold panel boot are never missed.
  if (typeof chrome !== 'undefined') {
    if (chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message?.type === 'COMMAND_EXPLAIN_MOVE') {
          const msgCommandId =
            typeof message.commandId === 'string' && message.commandId.length > 0
              ? message.commandId
              : undefined;
          if (msgCommandId && msgCommandId === lastExecutedCommandId) {
            if (typeof sendResponse === 'function') sendResponse({ ack: true });
            return false;
          }
          if (isWindows && currentWindowId === null && typeof message.windowId === 'number') {
            // Still resolving this window's ID during cold boot: queue without sending a premature
            // { ack: false } so another matching panel (or session fallback) is not disrupted.
            pendingExplainCommand = {
              tabId: typeof message.tabId === 'number' ? message.tabId : undefined,
              windowId: message.windowId,
              commandId: msgCommandId,
              createdAt: Date.now(),
            };
            return false;
          }
          if (
            isWindows &&
            currentWindowId !== null &&
            typeof message.windowId === 'number' &&
            message.windowId !== currentWindowId
          ) {
            // Do NOT call sendResponse({ ack: false }): in multi-window Chrome, responding first
            // would resolve sendMessage before the target window's panel can send { ack: true }.
            return false;
          }
          if (
            typeof message.tabId === 'number' &&
            activeTabId !== null &&
            message.tabId !== activeTabId
          ) {
            if (!isWindows && typeof sendResponse === 'function') {
              sendResponse({ ack: false });
            }
            return false;
          }
          if (typeof sendResponse === 'function') sendResponse({ ack: true });
          if (
            isWindows &&
            (!settingsReady || !hardwareProbeSettled || !currentLichessState)
          ) {
            pendingExplainCommand = {
              tabId: typeof message.tabId === 'number' ? message.tabId : undefined,
              windowId: typeof message.windowId === 'number' ? message.windowId : undefined,
              commandId: msgCommandId,
              createdAt: Date.now(),
            };
            return false;
          }
          if (currentLichessState?.isAllowed && !isGenerating && !btnExplainMove.disabled) {
            if (msgCommandId) lastExecutedCommandId = msgCommandId;
            void runExplanation('short');
          }
          return false;
        }

        if (message?.type === 'LICHESS_STATE_UPDATE') {
          if (sender?.tab) {
            if (sender.tab.active === false) {
              if (typeof sendResponse === 'function') sendResponse({ ack: false });
              return false;
            }
            if (
              isWindows &&
              currentWindowId !== null &&
              typeof sender.tab.windowId === 'number' &&
              sender.tab.windowId !== currentWindowId
            ) {
              if (typeof sendResponse === 'function') sendResponse({ ack: false });
              return false;
            }
            if (
              activeTabId !== null &&
              sender.tab.id !== undefined &&
              sender.tab.id !== activeTabId
            ) {
              if (typeof sendResponse === 'function') sendResponse({ ack: false });
              return false;
            }
          }
          if (typeof sendResponse === 'function') {
            sendResponse({ ack: true });
          }
          stateEvalSequenceId++;
          updateLichessState(message.payload);
        }
        return false;
      });
    }

    if (chrome.tabs?.onActivated) {
      chrome.tabs.onActivated.addListener((activeInfo) => {
        // On Windows multi-window / dual-monitor setups, ignore tab switches in other windows
        // so switching tabs on a second monitor never clobbers activeTabId or disables board sync.
        if (
          isWindows &&
          currentWindowId !== null &&
          typeof activeInfo?.windowId === 'number' &&
          activeInfo.windowId !== currentWindowId
        ) {
          return;
        }
        if (typeof activeInfo?.tabId === 'number') {
          activeTabId = activeInfo.tabId;
        }
        queryActiveTab();
      });
    }

    if (chrome.tabs?.onUpdated) {
      chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
        if (tab && tab.active === false) {
          return;
        }
        if (
          isWindows &&
          currentWindowId !== null &&
          typeof tab?.windowId === 'number' &&
          tab.windowId !== currentWindowId
        ) {
          return;
        }
        if (activeTabId !== null && tabId !== activeTabId) {
          return;
        }
        if (changeInfo.url) {
          lockUntilVerified(changeInfo.url);
        }
        if (changeInfo.status === 'complete' || changeInfo.url) {
          queryActiveTab();
        }
      });
    }

    if (isWindows && chrome.windows?.onFocusChanged) {
      chrome.windows.onFocusChanged.addListener((windowId) => {
        if (currentWindowId === null || windowId !== currentWindowId) return;
        // Avoid noisy Alt-Tab re-queries when state for this window is already fresh
        if (activeTabId !== null && currentLichessState && Date.now() - lastStateUpdatedAt < 1500) {
          return;
        }
        queryActiveTab();
      });
    }

    if (isWindows && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'session' || !(PENDING_EXPLAIN_COMMAND_KEY in changes)) return;
        const nextPending = changes[PENDING_EXPLAIN_COMMAND_KEY]?.newValue as
          | PendingExplainCommand
          | undefined;
        if (!nextPending || typeof nextPending.createdAt !== 'number') return;
        if (Date.now() - nextPending.createdAt > 10_000) return;
        if (
          currentWindowId !== null &&
          typeof nextPending.windowId === 'number' &&
          nextPending.windowId !== currentWindowId
        ) {
          return;
        }
        if (nextPending.commandId && nextPending.commandId === lastExecutedCommandId) {
          void chrome.storage?.session?.remove?.([PENDING_EXPLAIN_COMMAND_KEY]).catch(() => {});
          return;
        }
        pendingExplainCommand = nextPending;
        void chrome.storage?.session?.remove?.([PENDING_EXPLAIN_COMMAND_KEY]).catch(() => {});
        maybeRunPendingExplainCommand();
      });
    }
  }

  // Resolve this sidepanel's windowId BEFORE querying tabs on Windows so multi-window
  // tab queries are strictly pinned to this window from the first tick.
  if (isWindows) {
    await resolveCurrentWindowId();
    void consumePendingExplainCommand().then(() => maybeRunPendingExplainCommand());
  }

  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', handleSidepanelTeardown);
    window.addEventListener('pagehide', handleSidepanelTeardown);
  }

  queryActiveTab();

  const settingsPromise = loadSettings()
    .then((loaded) => {
      currentSettings = { ...DEFAULT_SETTINGS, ...loaded };
      applySettingsToUi();
    })
    .catch((err) => {
      console.debug('Failed to load settings:', err);
    })
    .finally(() => {
      settingsReady = true;
    });

  const hardwarePromise = checkHardwareCapabilities()
    .then((hw) => {
      lastHardwareSupport = hw;
      if (
        isWindows &&
        (hw.is32BitWindows || (hw.deviceMemoryGB !== undefined && hw.deviceMemoryGB <= 4))
      ) {
        stockfish.setConstrainedMemory?.(true);
      }
      if (isWindows) {
        modelRunnerInstance?.setWebGpuEnabled?.(isEffectiveWebGpuEnabled());
      }
      refreshHardwareSummaryText();
      const effectiveGpu = hw.webGpuSupported && isEffectiveWebGpuEnabled();
      settingsModelBackend.textContent = effectiveGpu ? 'WebGPU' : 'CPU WASM';
      syncWindowsWebGpuSettingsRow();
      updateModelBannerDeviceNote();
      if (
        !hw.webAssemblySupported ||
        (isWindows && hw.relaxedSimdSupported === false)
      ) {
        modelBanner.style.display = 'flex';
        syncShellBannerClasses();
      }
    })
    .catch((err) => {
      console.debug('Hardware check error:', err);
    })
    .finally(() => {
      hardwareProbeSettled = true;
    });

  const bannerPromise = Promise.all([settingsPromise, hardwarePromise]).then(async () => {
    await reconcileInheritedModelSize();
    const cached = await checkModelBanner();
    updateSettingsModelCard(cached);
    if (cached && currentLichessState?.isAllowed) {
      ensureAllowedRuntimeWarmup(true);
    }
    maybeRunPendingExplainCommand();
  });

  await Promise.all([settingsPromise, hardwarePromise, bannerPromise]);
}

function handleSidepanelTeardown(): void {
  cancelLocalPreEval();
  cancelAutoExplainTimer();
  resetCopyButtonIcon();
  clearBoardHighlight();
  releaseDownloadWakeLock?.();
  releaseDownloadWakeLock = null;
  modelRunnerInstance?.abortLoad?.();
  modelRunnerInstance?.stop?.();
  stockfish.terminate?.();
}

function refreshHardwareSummaryText(): void {
  const hw = lastHardwareSupport;
  if (!hw) return;
  const runtimeInfo = modelRunnerInstance?.getRuntimeInfo?.();
  const effectiveGpu = runtimeInfo?.loaded
    ? runtimeInfo.backend === 'webgpu'
    : hw.webGpuSupported && isEffectiveWebGpuEnabled();
  let hwSummary = effectiveGpu ? 'WebGPU' : 'CPU WASM';
  if (hw.adapterInfo) hwSummary += ` · ${hw.adapterInfo}`;
  if (hw.is32BitWindows) hwSummary += ' · 32-bit';
  else if (hw.isWeakDevice) hwSummary += ' · Low-spec';
  hwStatusInfo.textContent = hwSummary;
}

function ensureAllowedRuntimeWarmup(knownCached?: boolean): void {
  if (!currentLichessState?.isAllowed || isUnsupportedVariant(currentLichessState.variant)) return;
  if (knownCached === true || modelRunnerInstance?.isModelLoaded()) {
    stockfish.init?.().catch((err) => console.debug('Stockfish warm-up failed:', err));
    void getPromptBuilderModule().catch(() => {});
  }
  void warmUpModel(knownCached !== undefined ? { knownCached } : {});
}

let webGpuRowShownInModalSession = false;

function syncWindowsWebGpuSettingsRow(): void {
  if (!settingWebGpuRow || !settingWebGpu) return;
  const isWindows = isWindowsPlatform();
  const hasGpu = Boolean(lastHardwareSupport?.webGpuSupported);
  const wasAutoDisabled = Boolean(currentSettings.webGpuAutoDisabledReason);
  const keepVisible =
    hasGpu ||
    wasAutoDisabled ||
    currentSettings.webGpuEnabled === false ||
    isReloadingRuntime ||
    webGpuRowShownInModalSession;
  if (!isWindows || !keepVisible) {
    settingWebGpuRow.style.display = 'none';
    return;
  }
  settingWebGpuRow.style.display = 'flex';
  if (settingsModal.classList.contains('open')) {
    webGpuRowShownInModalSession = true;
  }
  const effectiveEnabled = isEffectiveWebGpuEnabled();
  settingWebGpu.checked = effectiveEnabled;
  if (settingWebGpuSub) {
    if (!effectiveEnabled && wasAutoDisabled) {
      settingWebGpuSub.textContent = 'Auto-switched to CPU after GPU error';
      settingWebGpuSub.style.display = 'block';
    } else if (!effectiveEnabled) {
      settingWebGpuSub.textContent = 'Using CPU WASM mode';
      settingWebGpuSub.style.display = 'block';
    } else if (!hasGpu) {
      settingWebGpuSub.textContent = 'No compatible WebGPU adapter detected; using CPU WASM.';
      settingWebGpuSub.style.display = 'block';
    } else {
      settingWebGpuSub.textContent = '';
      settingWebGpuSub.style.display = 'none';
    }
  }
}

function applySettingsToUi(): void {
  settingModel.value = currentSettings.modelSize;
  settingCloudEval.checked = currentSettings.cloudEval;
  settingAutoExplain.checked = Boolean(currentSettings.autoExplain);
  settingBoardArrows.checked = currentSettings.showBoardArrows !== false;
  if (toggleShareAttribution) {
    toggleShareAttribution.checked = currentSettings.shareIncludeAttribution !== false;
  }
  if (isWindowsPlatform()) {
    modelRunnerInstance?.setWebGpuEnabled?.(isEffectiveWebGpuEnabled());
    syncWindowsWebGpuSettingsRow();
  }

  if (!lastExplanation) {
    modelBadge.textContent = `Second ${currentSettings.modelSize}`;
  }
  cloudEval.setEnabled(currentSettings.cloudEval);
}

function updateSettingsModelCard(cached: boolean): void {
  const is08b = currentSettings.modelSize === '0.8B';
  const approxSize = is08b ? '~508 MB' : '~1.2 GB';
  if (settingsModelName) {
    settingsModelName.textContent = is08b ? 'Second 0.8B' : 'Second 2B';
  }
  const runtimeInfo = modelRunnerInstance?.getRuntimeInfo?.();
  if (runtimeInfo?.loaded) {
    settingsModelBackend.textContent =
      runtimeInfo.backend === 'webgpu' ? 'WebGPU · Loaded' : `CPU ${runtimeInfo.threads}T · Loaded`;
    settingsModelCacheStatus.textContent = `v1.1 · Cached · ${approxSize}`;
  } else {
    if (lastHardwareSupport) {
      const effectiveGpu = lastHardwareSupport.webGpuSupported && isEffectiveWebGpuEnabled();
      settingsModelBackend.textContent = effectiveGpu ? 'WebGPU' : 'CPU WASM';
    }
    settingsModelCacheStatus.textContent = cached
      ? `v1.1 · Cached · ${approxSize}`
      : `v1.1 · Not downloaded · ${approxSize}`;
  }
}

function updateModelBannerDeviceNote(): void {
  const isWindows = isWindowsPlatform();
  if (lastHardwareSupport && !lastHardwareSupport.webAssemblySupported) {
    modelBannerDeviceNote.style.display = 'flex';
    modelBannerDeviceNote.classList.add('is-error');
    modelBannerDeviceText.textContent = 'WebAssembly is not available in this browser.';
    btnSwitch08b.style.display = 'none';
    btnDownloadModel.disabled = true;
    return;
  }

  if (isWindows && lastHardwareSupport && lastHardwareSupport.relaxedSimdSupported === false) {
    modelBannerDeviceNote.style.display = 'flex';
    modelBannerDeviceNote.classList.add('is-error');
    modelBannerDeviceText.textContent =
      'WebAssembly Relaxed SIMD is disabled. Update Chrome/Edge or turn off Edge "Enhance your security on the web" for extensions.';
    btnSwitch08b.style.display = 'none';
    btnDownloadModel.disabled = true;
    return;
  }

  modelBannerDeviceNote.classList.remove('is-error');
  if (lastHardwareSupport?.is32BitWindows) {
    modelBannerDeviceNote.style.display = 'flex';
    if (currentSettings.modelSize === '2B') {
      modelBannerDeviceText.textContent =
        '32-bit browser detected: 0.8B (~508 MB) recommended to prevent memory crashes.';
      btnSwitch08b.style.display = 'inline-flex';
    } else {
      modelBannerDeviceText.textContent = '32-bit browser detected: using 0.8B (~508 MB).';
      btnSwitch08b.style.display = 'none';
    }
  } else if (isWindows && lastHardwareSupport && lastHardwareSupport.jspiSupported === false) {
    modelBannerDeviceNote.style.display = 'flex';
    if (currentSettings.modelSize === '2B') {
      modelBannerDeviceText.textContent =
        'Older Chrome/Edge detected: 0.8B (~508 MB) recommended for stability.';
      btnSwitch08b.style.display = 'inline-flex';
    } else {
      modelBannerDeviceText.textContent = 'Older Chrome/Edge detected: using 0.8B (~508 MB).';
      btnSwitch08b.style.display = 'none';
    }
  } else if (lastHardwareSupport?.isWeakDevice) {
    modelBannerDeviceNote.style.display = 'flex';
    if (currentSettings.modelSize === '2B') {
      modelBannerDeviceText.textContent = 'Low-spec device: 0.8B (~508 MB) recommended.';
      btnSwitch08b.style.display = 'inline-flex';
    } else {
      modelBannerDeviceText.textContent = 'Low-spec device: using 0.8B (~508 MB).';
      btnSwitch08b.style.display = 'none';
    }
  } else {
    btnSwitch08b.style.display = 'none';
    modelBannerDeviceNote.style.display = 'none';
  }
}

function setModelMissing(missing: boolean): void {
  if (modelMissing === missing) return;
  modelMissing = missing;
  if (isGenerating) return;
  setRestingStatus();
  // Keep notices such as "Stopped." in place. Only the idle content depends on the model.
  if (outputText.querySelector('.welcome-card, .engine-brief')) renderIdleContent();
}

function checkModelBanner(): Promise<boolean> {
  const isWindows = isWindowsPlatform();
  const targetModel = currentSettings.modelSize;
  setModelBannerCopy();

  if (isDownloadingModel) {
    modelBanner.style.display = 'flex';
    btnCancelDownload.style.display = 'inline-flex';
    updateModelBannerDeviceNote();
    syncShellBannerClasses();
    return Promise.resolve(false);
  }

  hideDownloadProgress();
  btnCancelDownload.style.display = 'none';
  btnDownloadModel.style.display = '';
  setDownloadButtonText('Download');
  const wasmBlocked = Boolean(
    lastHardwareSupport &&
      (!lastHardwareSupport.webAssemblySupported ||
        (isWindows && lastHardwareSupport.relaxedSimdSupported === false))
  );
  btnDownloadModel.disabled = wasmBlocked;
  updateModelBannerDeviceNote();

  if (wasmBlocked) {
    modelBanner.style.display = 'flex';
    syncShellBannerClasses();
    return Promise.resolve(false);
  }

  if (
    modelRunnerInstance?.isModelLoaded() &&
    modelRunnerInstance.getCurrentModel() === targetModel
  ) {
    setModelMissing(false);
    modelBanner.style.display = 'none';
    syncShellBannerClasses();
    updateSettingsModelCard(true);
    return Promise.resolve(true);
  }
  return checkModelCachedDedup(targetModel)
    .then(async (cached) => {
      if (targetModel !== currentSettings.modelSize || isDownloadingModel) {
        return false;
      }
      if (
        lastHardwareSupport &&
        (!lastHardwareSupport.webAssemblySupported ||
          (isWindows && lastHardwareSupport.relaxedSimdSupported === false))
      ) {
        return false;
      }
      updateSettingsModelCard(cached);
      if (
        cached ||
        (modelRunnerInstance?.isModelLoaded() &&
          modelRunnerInstance.getCurrentModel() === targetModel)
      ) {
        setModelMissing(false);
        modelBanner.style.display = 'none';
        syncShellBannerClasses();
        return true;
      }
      // Show the card only now, so it does not flash for people who already have the model.
      modelBanner.style.display = 'flex';
      syncShellBannerClasses();
      setModelMissing(true);
      const partial = await probePartialDownloadBytes(targetModel);
      if (
        partial.hasPartial &&
        partial.resumableBytes > 0 &&
        targetModel === currentSettings.modelSize &&
        !isDownloadingModel
      ) {
        setDownloadButtonText('Resume download');
        const savedMb = formatBytesMb(partial.resumableBytes);
        const descEl = document.getElementById('model-banner-desc');
        if (descEl) {
          descEl.textContent = `${savedMb} already downloaded. Resume to pick up where it stopped.`;
        }
      }
      return false;
    })
    .catch(() => false);
}

let warmupPromise: Promise<void> | null = null;
let warmupTargetModel: ModelSize | null = null;
let warmupUnavailable = false;
let isWarmingModel = false;

function warmUpModel(options: { knownCached?: boolean } = {}): Promise<void> {
  if (!settingsReady || isDownloadingModel || isReloadingRuntime) return Promise.resolve();
  if (
    lastHardwareSupport &&
    (!lastHardwareSupport.webAssemblySupported ||
      (isWindowsPlatform() && lastHardwareSupport.relaxedSimdSupported === false))
  ) {
    return Promise.resolve();
  }
  const targetModel = currentSettings.modelSize;
  if (
    modelRunnerInstance?.isModelLoaded() &&
    modelRunnerInstance.getCurrentModel() === targetModel
  ) {
    if (currentLichessState?.isAllowed && (hasMoveSelected || canExplainPosition) && !isGenerating) {
      scheduleLocalPreEval(resolveStateMoveContext(currentLichessState));
    }
    return Promise.resolve();
  }
  if (warmupPromise && warmupTargetModel === targetModel) return warmupPromise;
  if (warmupUnavailable && warmupTargetModel === targetModel) return Promise.resolve();

  warmupTargetModel = targetModel;
  warmupUnavailable = false;
  lastWarmupError = null;

  const currentWarmup = (async () => {
    const cached =
      options.knownCached !== undefined
        ? options.knownCached
        : await checkModelCachedDedup(targetModel);
    if (targetModel !== currentSettings.modelSize || isDownloadingModel) {
      return;
    }
    if (!cached) {
      warmupUnavailable = true;
      if (!isGenerating && !isDownloadingModel) {
        setRestingStatus();
        if (currentLichessState?.isAllowed) {
          if ((hasMoveSelected || canExplainPosition) && currentLichessState) {
            scheduleLocalPreEval(resolveStateMoveContext(currentLichessState));
          }
        }
      }
      return;
    }
    if (!currentLichessState?.isAllowed) {
      return;
    }
    stockfish.init?.().catch((err) => console.debug('Stockfish warm-up failed:', err));
    void getPromptBuilderModule().catch(() => {});

    const runner = await getModelRunner();
    if (runner.isModelLoaded() && runner.getCurrentModel() === targetModel) {
      updateSettingsModelCard(true);
      if (currentLichessState?.isAllowed && (hasMoveSelected || canExplainPosition) && !isGenerating) {
        scheduleLocalPreEval(resolveStateMoveContext(currentLichessState));
      }
      return;
    }

    isWarmingModel = true;
    setStatusIndicator('Loading model', 'busy');
    try {
      await runner.loadModel(
        targetModel,
        undefined,
        isWindowsPlatform() ? { knownCached: true } : false
      );
    } finally {
      isWarmingModel = false;
    }
    if (targetModel !== currentSettings.modelSize || isDownloadingModel) {
      return;
    }
    setModelMissing(false);
    modelBanner.style.display = 'none';
    syncShellBannerClasses();
    updateSettingsModelCard(true);
    if (!isGenerating) {
      setRestingStatus();
      if (currentLichessState?.isAllowed) {
        if (hasMoveSelected || canExplainPosition) {
          const latestCtx = resolveStateMoveContext(currentLichessState);
          if (!lastExplanation) {
            void tryAutoRestoreCachedExplanation(latestCtx).then((restored) => {
              if (!restored && !isGenerating && makePreEvalKey(currentMoveCtx) === makePreEvalKey(latestCtx)) {
                scheduleLocalPreEval(latestCtx);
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
      lastWarmupError = err;
      console.debug('Background model warm-up skipped:', err);
    })
    .finally(() => {
      if (warmupPromise === currentWarmup) {
        warmupPromise = null;
      }
    });

  warmupPromise = currentWarmup;
  return currentWarmup;
}

// ============================================================================
// Accessible Settings Modal
// ============================================================================
function openSettingsModal(): void {
  previouslyFocusedElement = document.activeElement as HTMLElement | null;
  deleteConfirmRow.style.display = 'none';
  btnDeleteModel.setAttribute('aria-expanded', 'false');
  btnDeleteModel.disabled = isGenerating || isDownloadingModel || isReloadingRuntime;
  settingsFeedback.textContent = '';
  settingsFeedback.classList.remove('is-error');
  syncActionControls();
  updateSettingsModelCard(lastKnownModelCached);
  void getRatings()
    .then((list) => setExportButtonCount(list.length))
    .catch(() => setExportButtonCount(0));
  settingsModal.classList.add('open');
  settingsModal.setAttribute('aria-hidden', 'false');
  syncWindowsWebGpuSettingsRow();
  btnSettingsOpen.setAttribute('aria-expanded', 'true');
  appShell.setAttribute('inert', '');
  appShell.setAttribute('aria-hidden', 'true');
  settingCloudEval.focus();
}

function closeSettingsModal(): void {
  if (!settingsModal.classList.contains('open')) return;
  webGpuRowShownInModalSession = false;
  settingsModal.classList.remove('open');
  settingsModal.setAttribute('aria-hidden', 'true');
  btnSettingsOpen.setAttribute('aria-expanded', 'false');
  appShell.removeAttribute('inert');
  appShell.removeAttribute('aria-hidden');
  deleteConfirmRow.style.display = 'none';
  btnDeleteModel.setAttribute('aria-expanded', 'false');
  btnDeleteModel.disabled = isGenerating || isDownloadingModel || isReloadingRuntime;
  if (
    previouslyFocusedElement &&
    document.contains(previouslyFocusedElement) &&
    !(previouslyFocusedElement as HTMLButtonElement).disabled &&
    typeof previouslyFocusedElement.focus === 'function'
  ) {
    previouslyFocusedElement.focus();
  } else {
    btnSettingsOpen.focus();
  }
}

function handleDocumentClick(e: MouseEvent): void {
  if (!copyFormatMenu || copyFormatMenu.style.display === 'none') return;
  const target = e.target as Element | null;
  if (target && !target.closest?.('.copy-menu-wrap')) {
    closeCopyFormatMenu();
  }
}

function handleDocumentKeydown(e: KeyboardEvent): void {
  // 1. Settings modal Escape & Focus Trap
  if (settingsModal.classList.contains('open')) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSettingsModal();
      return;
    }

    if (e.key === 'Tab') {
      const focusables = Array.from(
        settingsModal.querySelectorAll<HTMLElement>(
          'button:not(:disabled), select:not(:disabled):not(.sr-only), input:not(:disabled), [tabindex]:not([tabindex="-1"])'
        )
      )
        .filter((el) => {
          if (el.getAttribute('tabindex') === '-1' || el.classList.contains('sr-only')) return false;
          if (el.closest('[style*="display: none"]')) return false;
          if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            if (window.getComputedStyle(el).display === 'none') return false;
          }
          return el.offsetParent !== null || el === document.activeElement;
        })
        .sort((a, b) =>
          a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
        );

      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    return;
  }

  // 2. Global Panel Keyboard Shortcuts (ignore when composing in IME, modifier pressed, or typing in inputs)
  if (isWindowsPlatform() && (e.isComposing || e.keyCode === 229)) {
    return;
  }
  // Checked before the input filter, because the menu contains a checkbox.
  if (e.key === 'Escape' && copyFormatMenu && copyFormatMenu.style.display !== 'none') {
    e.preventDefault();
    closeCopyFormatMenu();
    btnCopyMenu?.focus();
    return;
  }

  const target = e.target as HTMLElement | null;
  const tagName = target?.tagName?.toUpperCase() || '';
  if (
    tagName === 'INPUT' ||
    tagName === 'SELECT' ||
    tagName === 'TEXTAREA' ||
    target?.isContentEditable
  ) {
    return;
  }

  if (e.key === 'Escape' && isGenerating) {
    e.preventDefault();
    modelRunnerInstance?.abortLoad?.();
    abortActiveGeneration({ userStopped: true });
    return;
  }

  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === 'e' || e.key === 'E') {
    if (!isGenerating && !btnExplainMove.disabled) {
      e.preventDefault();
      void runExplanation('short');
    }
  } else if (e.key === 'l' || e.key === 'L') {
    if (!isGenerating && !btnMoreDetail.disabled) {
      e.preventDefault();
      const nextDetail = lastExplanation?.detail === 'long' ? 'short' : 'long';
      void runExplanation(nextDetail);
    }
  } else if (e.key === 'c' || e.key === 'C') {
    // Only intercept C when no text is actively selected by the user
    const sel = typeof window !== 'undefined' ? window.getSelection?.()?.toString() : '';
    if (!sel && lastExplanation?.text && !btnCopyCommentary.disabled) {
      e.preventDefault();
      void copyCurrentCommentary();
    }
  } else if (e.key === 'ArrowLeft') {
    if (currentLichessState?.isAllowed && !isUnsupportedVariant(currentLichessState.variant)) {
      e.preventDefault();
      navigateBoardMove('prev');
    }
  } else if (e.key === 'ArrowRight') {
    if (currentLichessState?.isAllowed && !isUnsupportedVariant(currentLichessState.variant)) {
      e.preventDefault();
      navigateBoardMove('next');
    }
  }
}

const CWS_ID = 'ddckghabjikodlmagijjaljbdcebeglb';

/** The store this copy came from. Edge can also install from the Chrome Web Store, so the ID decides. */
export function getReviewUrl(extensionId: string | undefined, userAgent: string): string {
  if (extensionId && extensionId !== CWS_ID && /\bEdg\//.test(userAgent)) {
    return `https://microsoftedge.microsoft.com/addons/detail/${extensionId}`;
  }
  return `https://chromewebstore.google.com/detail/second-local-ai-chess-coa/${CWS_ID}/reviews`;
}

const GITHUB_NEW_ISSUE_URL = 'https://github.com/kleinebossie/second/issues/new';

function openExternalUrl(url: string): void {
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    chrome.tabs.create({ url });
  } else if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function formatLichessStudyComment(
  moveLabel: string,
  verdict: string | undefined,
  explanation: string
): string {
  const header = verdict ? `${moveLabel} (${verdict})` : moveLabel;
  const cleanBody = explanation
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\s+/g, ' ')
    .trim();
  const cleanHeader = header.replace(/\{/g, '(').replace(/\}/g, ')').trim();
  return `{ ${cleanHeader}: ${cleanBody} }`;
}

const DEMO_SPACE_DIRECT_URL = 'https://joebos-second-chess-demo.hf.space/';

export function formatDiscordShareCard(params: {
  moveLabel: string;
  verdict?: string;
  fen?: string;
  move?: string;
  explanation: string;
  includeAttribution?: boolean;
}): string {
  const header = params.verdict
    ? `**${params.moveLabel}** · ${params.verdict}`
    : `**${params.moveLabel}**`;
  const lines: string[] = [header];
  const cleanFen = params.fen?.trim();
  if (cleanFen) {
    lines.push(`FEN: \`${cleanFen}\``);
  }
  const quoted = params.explanation
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line.trim()}` : '>'))
    .join('\n');
  lines.push(quoted);
  if (params.includeAttribution !== false) {
    const cleanMove = params.move?.trim();
    const targetUrl = cleanFen
      ? `${DEMO_SPACE_DIRECT_URL}#fen=${encodeURIComponent(cleanFen)}${
          cleanMove && cleanMove !== 'position' ? `&move=${encodeURIComponent(cleanMove)}` : ''
        }`
      : 'https://github.com/kleinebossie/second';
    lines.push(`*Explained locally with [Second](${targetUrl})*`);
  }
  return lines.join('\n');
}

export function buildBadExplanationIssueUrl(
  exp: Pick<ExplanationRecord, 'model' | 'level' | 'fen' | 'move' | 'text'>
): string {
  const modelMap: Record<string, string> = {
    '2B': 'Second-1.1-2B',
    '0.8B': 'Second-1.1-0.8B',
    '4B': 'Second-1.1-4B',
  };
  const params = new URLSearchParams();
  params.set('template', 'bad_explanation.yml');
  params.set('model', modelMap[exp.model] || 'Other');
  params.set('level', exp.level || 'club');
  params.set('fen', (exp.fen || '').slice(0, 120));
  params.set('move', (exp.move || '').slice(0, 32));
  params.set('output', (exp.text || '').slice(0, 700));
  return `${GITHUB_NEW_ISSUE_URL}?${params.toString()}`;
}

function closeCopyFormatMenu(): void {
  if (copyFormatMenu) {
    copyFormatMenu.style.display = 'none';
  }
  if (btnCopyMenu) {
    btnCopyMenu.setAttribute('aria-expanded', 'false');
  }
  readingRoom.classList.remove('has-copy-menu-open');
}

/**
 * Aligns a model size the user never explicitly picked with what is on disk.
 * - Inherited 2B (old default) without cached weights moves to 0.8B.
 * - 0.8B default with only 2B cached stays on 2B, so upgrades never force a second download.
 */
async function reconcileInheritedModelSize(): Promise<void> {
  if (currentSettings.modelSizeExplicit) return;
  const initialSize = currentSettings.modelSize;
  let nextSize: ModelSize;
  try {
    if (initialSize === '0.8B' && (await checkModelCachedDedup('0.8B'))) return;
    nextSize = (await checkModelCachedDedup('2B')) ? '2B' : '0.8B';
  } catch (err) {
    console.debug('Model size reconciliation skipped:', err);
    return;
  }
  // The user may have picked a model or started a download while the cache probe ran.
  if (
    nextSize === initialSize ||
    currentSettings.modelSizeExplicit ||
    currentSettings.modelSize !== initialSize ||
    isDownloadingModel ||
    isProbingDownload
  ) {
    return;
  }
  currentSettings = await saveSettings({ modelSize: nextSize }).catch(() => ({
    ...currentSettings,
    modelSize: nextSize,
  }));
  applySettingsToUi();
  updateModelBannerDeviceNote();
}

async function switchModelSizeSetting(modelSize: ModelSize, explicit = true): Promise<void> {
  cancelLocalPreEval();
  currentSettings = await saveSettings({ modelSize, modelSizeExplicit: explicit });
  settingModel.value = modelSize;
  if (!lastExplanation) {
    modelBadge.textContent = `Second ${currentSettings.modelSize}`;
  }
  warmupUnavailable = false;
  lastWarmupError = null;
  updateModelBannerDeviceNote();
  if (
    isWindowsPlatform() &&
    statusIndicator.textContent === 'Low storage' &&
    !isGenerating &&
    !isDownloadingModel
  ) {
    setRestingStatus();
  }
  const cached = await checkModelBanner();
  updateSettingsModelCard(cached);
  if (cached) {
    void warmUpModel({ knownCached: true });
  }
}

const COPY_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
</svg>`;

const CHECK_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <polyline points="20 6 9 17 4 12"></polyline>
</svg>`;

function resetCopyButtonIcon(): void {
  if (copyFeedbackTimer !== null) {
    clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = null;
  }
  btnCopyCommentary.innerHTML = COPY_ICON_SVG;
  btnCopyCommentary.setAttribute('title', 'Copy explanation (C)');
  btnCopyCommentary.setAttribute('aria-label', 'Copy explanation');
}

/**
 * Asks for a review after a useful moment, never next to an explanation the user rated down.
 * A thumbs-down only offers the bug report. Shows at most twice, and any answer ends it.
 */
function maybeShowReviewPrompt(): void {
  if (!reviewPrompt || currentVote === 'down' || currentSettings.reviewPromptDismissed) return;
  if (reviewPrompt.style.display === 'flex') return;
  const count = currentSettings.completedExplanationsCount ?? 0;
  const shownAt = currentSettings.reviewPromptShownAt ?? [];
  const dueAt =
    shownAt.length === 0
      ? REVIEW_PROMPT_MIN_EXPLANATIONS
      : shownAt.length === 1
        ? shownAt[0] + REVIEW_PROMPT_REPEAT_AFTER
        : Infinity;
  if (count < dueAt) return;
  reviewPrompt.style.display = 'flex';
  const nextShownAt = [...shownAt, count];
  currentSettings.reviewPromptShownAt = nextShownAt;
  void saveSettings({ reviewPromptShownAt: nextShownAt }).catch(() => {});
}

async function copyCurrentCommentary(mode: 'plain' | 'lichess' | 'discord' = 'plain'): Promise<void> {
  if (!lastExplanation?.text) return;
  const moveLabel = selectedMovePill.classList.contains('is-empty')
    ? 'Position'
    : selectedMovePill.textContent || 'Position';
  const verdict =
    selectedMoveVerdict.style.display !== 'none' && selectedMoveVerdict.textContent
      ? selectedMoveVerdict.textContent
      : undefined;

  let payload: string;
  if (mode === 'lichess') {
    payload = formatLichessStudyComment(moveLabel, verdict, lastExplanation.text);
  } else if (mode === 'discord') {
    payload = formatDiscordShareCard({
      moveLabel,
      verdict,
      fen: lastExplanation.fen,
      move: lastExplanation.move,
      explanation: lastExplanation.text,
      includeAttribution: currentSettings.shareIncludeAttribution !== false,
    });
  } else {
    const verdictText = verdict ? ` · ${verdict}` : '';
    payload = `${moveLabel}${verdictText}\n\n${lastExplanation.text}`;
  }

  const menuHadFocus = copyFormatMenu.contains(document.activeElement);
  closeCopyFormatMenu();
  if (menuHadFocus) btnCopyCommentary.focus();

  try {
    let copied = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(payload);
        copied = true;
      } catch (clipErr) {
        if (!isWindowsPlatform()) {
          throw clipErr;
        }
        // Windows Chrome/Edge side panels occasionally reject clipboard.writeText with
        // NotAllowedError when focus was just on the Lichess tab; refocus and fall back cleanly.
        try {
          window.focus?.();
          await navigator.clipboard.writeText(payload);
          copied = true;
        } catch {
          copied = false;
        }
      }
    }
    if (!copied && isWindowsPlatform() && typeof document !== 'undefined' && document.body) {
      const ta = document.createElement('textarea');
      ta.value = payload;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try {
        copied = typeof document.execCommand === 'function' && document.execCommand('copy');
      } finally {
        ta.remove();
      }
      if (!copied) {
        throw new Error('Clipboard write failed');
      }
    }
    btnCopyCommentary.innerHTML = CHECK_ICON_SVG;
    btnCopyCommentary.setAttribute('title', 'Copied');
    btnCopyCommentary.setAttribute('aria-label', 'Copied');
    announce('Copied.');
    maybeShowReviewPrompt();
    if (copyFeedbackTimer !== null) clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = setTimeout(() => {
      copyFeedbackTimer = null;
      btnCopyCommentary.innerHTML = COPY_ICON_SVG;
      btnCopyCommentary.setAttribute('title', 'Copy explanation (C)');
      btnCopyCommentary.setAttribute('aria-label', 'Copy explanation');
    }, 1500);
  } catch {
    setStatusIndicator('Copy failed', 'error');
  }
}

function handleCommentaryTokenHover(target: HTMLElement | null): void {
  if (!target || !currentMoveCtx) return;

  const moveEl = target.closest<HTMLElement>('.tok-move[data-move]');
  if (moveEl) {
    if (moveEl === lastHoveredTokenEl) return;
    lastHoveredTokenEl = moveEl;
    const rawMove = moveEl.dataset.move || '';
    const san = extractSanFromMoveToken(rawMove);
    if (!san) return;
    const preferAfter = moveEl.dataset.movePhase === 'after';
    const resolved = preferAfter
      ? (currentMoveCtx.fenAfter ? resolveSanToSquares(currentMoveCtx.fenAfter, san) : null) ??
        resolveSanToSquares(currentMoveCtx.fenBefore, san)
      : resolveSanToSquares(currentMoveCtx.fenBefore, san) ??
        (currentMoveCtx.fenAfter ? resolveSanToSquares(currentMoveCtx.fenAfter, san) : null);
    if (resolved) {
      moveEl.classList.add('is-hovered');
      highlightBoard({
        arrows: [{ from: resolved.from, to: resolved.to, color: 'gold', opacity: 0.92 }],
        squares: [{ square: resolved.to, color: 'gold' }],
      });
    }
    return;
  }

  const sqEl = target.closest<HTMLElement>('.tok-square[data-square]');
  if (sqEl) {
    if (sqEl === lastHoveredTokenEl) return;
    lastHoveredTokenEl = sqEl;
    const sq = (sqEl.dataset.square || '').trim().toLowerCase();
    if (/^[a-h][1-8]$/.test(sq)) {
      sqEl.classList.add('is-hovered');
      highlightBoard({ squares: [{ square: sq, color: 'gold' }] });
    }
  }
}

function handleCommentaryTokenLeave(target: HTMLElement | null): void {
  if (!target) return;
  const tokenEl = target.closest<HTMLElement>('.tok-move, .tok-square');
  if (!tokenEl) return;
  if (lastHoveredTokenEl === tokenEl) {
    lastHoveredTokenEl = null;
  }
  tokenEl.classList.remove('is-hovered');
  applyDefaultBoardArrows();
}

function setupEventListeners(): void {
  // Settings modal accessibility
  btnSettingsOpen.addEventListener('click', openSettingsModal);
  btnSettingsClose.addEventListener('click', closeSettingsModal);
  settingsModal.addEventListener('click', (e) => {
    if (e.target === settingsModal) closeSettingsModal();
  });
  document.removeEventListener('keydown', handleDocumentKeydown);
  document.addEventListener('keydown', handleDocumentKeydown);

  btnOpenLichess.addEventListener('click', () => {
    const targetUrl = 'https://lichess.org/analysis';
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      chrome.tabs.create({ url: targetUrl });
    } else if (typeof window !== 'undefined') {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    }
  });

  // Settings form listeners with save feedback
  settingModel.addEventListener('change', async () => {
    if (isDownloadingModel || isGenerating || isReloadingRuntime) {
      settingModel.value = currentSettings.modelSize;
      return;
    }
    try {
      const modelSize: ModelSize = settingModel.value === '0.8B' ? '0.8B' : '2B';
      await switchModelSizeSetting(modelSize, true);
      showSettingsToast(`Model: ${modelSize}`);
    } catch {
      showSettingsToast('Could not save model.', true);
    }
  });

  settingCloudEval.addEventListener('change', async () => {
    try {
      currentSettings = await saveSettings({ cloudEval: settingCloudEval.checked });
      cloudEval.setEnabled(currentSettings.cloudEval);
      showSettingsToast(
        currentSettings.cloudEval ? 'Cloud Eval on.' : 'Stockfish only.'
      );
    } catch {
      showSettingsToast('Save failed.', true);
    }
  });

  settingBoardArrows.addEventListener('change', async () => {
    try {
      currentSettings = await saveSettings({ showBoardArrows: settingBoardArrows.checked });
      applyDefaultBoardArrows();
      showSettingsToast(
        currentSettings.showBoardArrows ? 'Arrows on.' : 'Arrows off.'
      );
    } catch {
      showSettingsToast('Save failed.', true);
    }
  });

  settingAutoExplain.addEventListener('change', async () => {
    try {
      currentSettings = await saveSettings({ autoExplain: settingAutoExplain.checked });
      applySettingsToUi();
      if (!currentSettings.autoExplain) cancelAutoExplainTimer();
      showSettingsToast(
        currentSettings.autoExplain ? 'Auto-explain on.' : 'Auto-explain off.'
      );
    } catch {
      showSettingsToast('Save failed.', true);
    }
  });

  settingWebGpu?.addEventListener('change', async () => {
    const toggleEl = settingWebGpu;
    if (!toggleEl) return;
    if (isDownloadingModel || isGenerating || isReloadingRuntime) {
      toggleEl.checked = isEffectiveWebGpuEnabled();
      return;
    }
    const nextEnabled = toggleEl.checked;
    try {
      currentSettings = await saveSettings({
        webGpuEnabled: nextEnabled,
        webGpuAutoDisabledReason: '',
        webGpuAutoDisabledAdapter: '',
      });
    } catch {
      toggleEl.checked = isEffectiveWebGpuEnabled();
      showSettingsToast('Save failed.', true);
      return;
    }

    modelRunnerInstance?.setWebGpuEnabled?.(nextEnabled);
    syncWindowsWebGpuSettingsRow();
    updateSettingsModelCard(lastKnownModelCached);
    refreshHardwareSummaryText();

    const shouldReload = Boolean(modelRunnerInstance?.isModelLoaded() || isWarmingModel);
    if (!shouldReload) {
      showSettingsToast(nextEnabled ? 'WebGPU enabled.' : 'Switched to CPU WASM mode.');
      return;
    }

    isReloadingRuntime = true;
    syncActionControls();
    showSettingsToast('Reloading runtime...');
    try {
      if (warmupPromise) {
        modelRunnerInstance?.abortLoad?.();
        await warmupPromise.catch(() => {});
      }
      const runner = modelRunnerInstance ?? (await getModelRunner());
      const activeModel = currentSettings.modelSize;
      await runner.loadModel(activeModel, undefined, { forceReload: true, knownCached: true });
      const actualBackend = runner.getRuntimeInfo?.()?.backend;
      const refreshedHw = await checkHardwareCapabilities().catch(() => lastHardwareSupport);
      if (refreshedHw) {
        lastHardwareSupport =
          actualBackend === 'webgpu' && !refreshedHw.webGpuSupported
            ? { ...refreshedHw, webGpuSupported: true }
            : refreshedHw;
      }
      syncWindowsWebGpuSettingsRow();
      updateSettingsModelCard(true);
      refreshHardwareSummaryText();
      if (nextEnabled && actualBackend === 'cpu') {
        showSettingsToast('WebGPU unavailable on this GPU; using CPU WASM.');
      } else {
        showSettingsToast(nextEnabled ? 'WebGPU enabled.' : 'Switched to CPU WASM mode.');
      }
    } catch (err: any) {
      const friendly = formatWindowsFriendlyError(String(err?.message || err), 'load');
      showSettingsToast(`Saved, but reload failed: ${friendly.message}`, true);
    } finally {
      isReloadingRuntime = false;
      syncActionControls();
      refreshHardwareSummaryText();
      if (!isGenerating && !isDownloadingModel && !isWarmingModel) {
        setRestingStatus();
      }
    }
  });

  btnSwitch08b.addEventListener('click', async () => {
    if (isDownloadingModel || isGenerating || isReloadingRuntime) return;
    try {
      await switchModelSizeSetting('0.8B', true);
    } catch {
      // ignore
    }
  });

  // Explicit Consent Model Download + Cancel
  btnDownloadModel.addEventListener('click', async () => {
    if (isDownloadingModel || isProbingDownload || isReloadingRuntime) return;
    const isWindows = isWindowsPlatform();
    if (
      lastHardwareSupport &&
      (!lastHardwareSupport.webAssemblySupported ||
        (isWindows && lastHardwareSupport.relaxedSimdSupported === false))
    ) {
      return;
    }
    const targetModel = currentSettings.modelSize;
    const approxSizeMB = targetModel === '0.8B' ? 508 : 1205;
    // Read before the Windows storage check, which disables the button and drops its focus.
    const hadFocus = document.activeElement === btnDownloadModel;

    // On Windows, verify browser storage quota before spending minutes downloading 508 MB - 1.2 GB,
    // subtracting resumable OPFS bytes and accounting for non-contiguous partial bytes reclaimed on truncate.
    if (isWindows) {
      isProbingDownload = true;
      btnDownloadModel.disabled = true;
      syncActionControls();
      let quotaCheck: Awaited<ReturnType<typeof checkStorageQuotaForModel>> = {
        ok: true,
        requiredMB: Math.ceil(approxSizeMB * 1.15),
        isLikelyPrivateMode: false,
      };
      try {
        // Files from older versions must not count against the free space for this download
        await removeObsoleteModelFiles();
        const partialInfo = await probePartialDownloadBytes(targetModel);
        const reclaimableBytes = Math.max(0, partialInfo.physicalBytes - partialInfo.resumableBytes);
        quotaCheck = await checkStorageQuotaForModel(
          approxSizeMB,
          undefined,
          partialInfo.resumableBytes,
          reclaimableBytes
        );
      } catch {
        // Proceed with download if quota probe unexpectedly threw
      } finally {
        isProbingDownload = false;
        syncActionControls();
      }
      if (targetModel !== currentSettings.modelSize) {
        btnDownloadModel.disabled = false;
        return;
      }
      if (!quotaCheck.ok) {
        btnDownloadModel.disabled = false;
        const availText =
          quotaCheck.availableMB !== undefined ? `~${quotaCheck.availableMB} MB free` : 'insufficient space';
        const privateHint = quotaCheck.isLikelyPrivateMode
          ? ' (storage may be capped by disk space or InPrivate/Incognito mode)'
          : '';
        modelBannerDeviceNote.style.display = 'flex';
        modelBannerDeviceNote.classList.add('is-error');
        if (
          targetModel === '2B' &&
          quotaCheck.availableMB !== undefined &&
          quotaCheck.availableMB >= Math.ceil(508 * 1.15)
        ) {
          modelBannerDeviceText.textContent = `Low storage (${availText}, need ~${quotaCheck.requiredMB} MB for 2B)${privateHint}. Switch to 0.8B (~508 MB) instead.`;
          btnSwitch08b.style.display = 'inline-flex';
        } else {
          modelBannerDeviceText.textContent = `Not enough browser storage (${availText}, need ~${quotaCheck.requiredMB} MB)${privateHint}. Free disk space and retry.`;
          btnSwitch08b.style.display = targetModel === '2B' ? 'inline-flex' : 'none';
        }
        setStatusIndicator('Low storage', 'error');
        return;
      }
      // Clear any previous Low storage error note before starting a fresh download attempt
      updateModelBannerDeviceNote();
    }

    isStartingModel = false;
    isDownloadingModel = true;
    let downloadSucceeded = false;
    let downloadFailed = false;
    btnDownloadModel.disabled = true;
    setDownloadButtonText('Downloading...');
    btnCancelDownload.style.display = 'inline-flex';
    btnCancelDownload.disabled = false;
    btnSwitch08b.disabled = true;
    downloadProgressTrack.classList.remove('is-error');
    downloadProgressRow.removeAttribute('role');
    syncActionControls();
    updateDownloadProgressUi({ phase: 'downloading', percent: 0, message: 'Connecting to Hugging Face...' });
    // The Download button is hidden during the download, so keep focus next to it.
    // Focus the card, not Cancel, so a repeated Enter press cannot stop the download.
    if (hadFocus) modelBanner.focus({ preventScroll: true });
    renderIdleContent();
    announce('Downloading the model.');
    if (currentLichessState?.isAllowed && (hasMoveSelected || canExplainPosition)) {
      scheduleLocalPreEval(resolveStateMoveContext(currentLichessState));
    }

    if (isWindows) {
      releaseDownloadWakeLock?.();
      releaseDownloadWakeLock = await acquireWakeLockBestEffort();
    }

    try {
      const runner = await getModelRunner();
      await runner.loadModel(
        targetModel,
        (p) => {
          updateDownloadProgressUi(p);
        },
        { forceReload: true }
      );
      if (isWindows) {
        void requestPersistentStorageBestEffort();
      }
      downloadSucceeded = true;
      lastKnownModelCached = true;
      modelMissing = false;
      updateSettingsModelCard(true);
      if (targetModel === currentSettings.modelSize) {
        modelBanner.style.display = 'none';
        syncShellBannerClasses();
      }
      btnDownloadModel.disabled = false;
      setDownloadButtonText('Download');
      btnCancelDownload.style.display = 'none';
      hideDownloadProgress();
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      const wasCancelled = /abort|cancel/i.test(msg);
      downloadProgressTrack.classList.toggle('is-error', !wasCancelled);
      downloadProgressRow.style.display = 'flex';
      downloadProgressText.style.display = 'block';
      if (!wasCancelled) downloadProgressRow.setAttribute('role', 'alert');
      if (wasCancelled) {
        explainAfterDownloadKey = null;
        downloadProgressTrack.style.display = 'none';
        downloadProgressText.textContent = 'Download cancelled.';
      } else if (isWindows) {
        const friendly = formatWindowsFriendlyError(msg, 'download');
        downloadProgressText.textContent = friendly.message;
        if (friendly.suggest08B && targetModel === '2B') {
          modelBannerDeviceNote.style.display = 'flex';
          modelBannerDeviceNote.classList.add('is-error');
          modelBannerDeviceText.textContent = 'Try the lighter 0.8B model (~508 MB) for this device.';
          btnSwitch08b.style.display = 'inline-flex';
        }
      } else {
        downloadProgressText.textContent = /Failed to fetch|NetworkError|network error/i.test(msg)
          ? 'Could not reach Hugging Face. Check your internet connection, then retry.'
          : /quota|no space|disk is full/i.test(msg)
            ? `Not enough free disk space. The model needs about ${approxSizeMB} MB. Free some space, then retry.`
            : msg;
      }
      downloadProgressMeta.textContent = '';
      downloadFailed = !wasCancelled;
      setDownloadButtonText(wasCancelled ? 'Download' : 'Retry');
      btnDownloadModel.disabled = false;
    } finally {
      releaseDownloadWakeLock?.();
      releaseDownloadWakeLock = null;
      isDownloadingModel = false;
      isStartingModel = false;
      const cardHadFocus = modelBanner.contains(document.activeElement);
      setModelBannerCopy();
      btnCancelDownload.style.display = 'none';
      btnSwitch08b.disabled = isGenerating;
      syncActionControls();
      setRestingStatus();
      if (downloadFailed) {
        const modelTitle = document.getElementById('model-banner-title');
        if (modelTitle) modelTitle.textContent = 'Download failed';
        const modelDesc = document.getElementById('model-banner-desc');
        if (modelDesc) modelDesc.textContent = '';
        if (currentLichessState?.isAllowed) setStatusIndicator('Download error', 'error');
      }
      renderIdleContent();
      if (cardHadFocus) {
        (downloadSucceeded && !btnExplainMove.disabled ? btnExplainMove : btnDownloadModel).focus();
      }
      if (downloadSucceeded) {
        announce('The model is ready.');
        const requestedKey = explainAfterDownloadKey;
        explainAfterDownloadKey = null;
        if (
          requestedKey !== null &&
          requestedKey === makePreEvalKey(currentMoveCtx) &&
          !btnExplainMove.disabled &&
          !lastExplanation
        ) {
          void runExplanation('short');
        }
      }
      if (targetModel !== currentSettings.modelSize) {
        void checkModelBanner();
      } else if (!downloadSucceeded) {
        void probePartialDownloadBytes(targetModel).then((partial) => {
          if (
            partial.hasPartial &&
            partial.resumableBytes > 0 &&
            targetModel === currentSettings.modelSize &&
            !isDownloadingModel
          ) {
            setDownloadButtonText(downloadFailed ? 'Retry' : 'Resume download');
            const descEl = document.getElementById('model-banner-desc');
            if (descEl) {
              descEl.textContent = downloadFailed
                ? `${formatBytesMb(partial.resumableBytes)} already saved. Retry will pick up from there.`
                : `${formatBytesMb(partial.resumableBytes)} already downloaded. Resume to pick up where it stopped.`;
            }
          }
        });
      }
    }
  });

  btnCancelDownload.addEventListener('click', () => {
    if (!isDownloadingModel) return;
    btnCancelDownload.disabled = true;
    modelRunnerInstance?.cancelDownload?.();
    modelRunnerInstance?.abortLoad?.();
  });

  // Inline Delete Model Confirmation
  btnDeleteModel.addEventListener('click', () => {
    if (isGenerating || isDownloadingModel || isReloadingRuntime) return;
    deleteConfirmRow.style.display = 'flex';
    btnDeleteModel.setAttribute('aria-expanded', 'true');
    btnDeleteModel.disabled = true;
    btnConfirmDeleteNo.focus();
  });

  btnConfirmDeleteNo.addEventListener('click', () => {
    deleteConfirmRow.style.display = 'none';
    btnDeleteModel.setAttribute('aria-expanded', 'false');
    btnDeleteModel.disabled = isGenerating || isDownloadingModel || isReloadingRuntime;
    btnDeleteModel.focus();
  });

  btnConfirmDeleteYes.addEventListener('click', async () => {
    if (isGenerating || isDownloadingModel || isReloadingRuntime) return;
    btnConfirmDeleteYes.disabled = true;
    btnConfirmDeleteNo.disabled = true;
    try {
      const runner = await getModelRunner();
      runner.abortLoad?.();
      await runner.deleteModelCache();
      lastKnownModelCached = false;
      updateSettingsModelCard(false);
      deleteConfirmRow.style.display = 'none';
      btnDeleteModel.setAttribute('aria-expanded', 'false');
      btnDeleteModel.disabled = isGenerating || isDownloadingModel || isReloadingRuntime;
      warmupUnavailable = true;
      lastWarmupError = null;
      cancelLocalPreEval();
      await clearExplanationCache();
      invalidateCurrentCommentary();
      void checkModelBanner();
      setStatusIndicator('Model deleted', 'idle');
      closeSettingsModal();
    } catch (err: any) {
      const rawErr = String(err?.message || err);
      const displayErr = isWindowsPlatform()
        ? formatWindowsFriendlyError(rawErr, 'delete').message
        : `Could not delete model: ${rawErr}`;
      showSettingsToast(displayErr, true);
      if (isWindowsPlatform()) {
        // Re-sync cache status in case some shards were removed before a lock error
        lastKnownModelCached = false;
        void checkModelBanner();
      }
    } finally {
      btnConfirmDeleteYes.disabled = false;
      btnConfirmDeleteNo.disabled = false;
    }
  });

  // Export ratings
  btnExportRatings.addEventListener('click', async () => {
    settingsFeedback.textContent = '';
    settingsFeedback.classList.remove('is-error');
    try {
      const blob = await exportRatingsAsJsonBlob();
      let countLabel = '';
      if (typeof blob.text === 'function') {
        try {
          const parsed = JSON.parse(await blob.text());
          const count = Array.isArray(parsed)
            ? parsed.length
            : Array.isArray(parsed?.ratings)
              ? parsed.ratings.length
              : 0;
          if (count === 0) {
            showSettingsToast('No ratings saved yet.', true);
            return;
          }
          countLabel = ` (${count})`;
        } catch {
          // proceed with download if blob is non-JSON mock
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `second_ratings_${new Date().toISOString().slice(0, 10)}.json`;
      const isWindows = isWindowsPlatform();
      if (isWindows && document.body) {
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        a.click();
      }
      // On Windows with "Ask where to save each file", revoking the Blob URL at 1s cancels
      // the download before the user confirms the Save As dialog.
      setTimeout(() => URL.revokeObjectURL(url), isWindows ? 60_000 : 1000);
      showSettingsToast(`Ratings exported${countLabel}.`);
    } catch (err: any) {
      showSettingsToast(`Export failed: ${err?.message || err}`, true);
    }
  });

  // Best-Move Chip Hover Highlight on Lichess Board
  const highlightBestMoveOnBoard = () => {
    const top = currentFormattedPvs[0];
    if (top?.from && top?.to) {
      highlightBoard({
        arrows: [{ from: top.from, to: top.to, color: 'emerald', opacity: 0.95 }],
        squares: [{ square: top.to, color: 'emerald' }],
      });
    }
  };
  bestMoveChip.addEventListener('mouseenter', highlightBestMoveOnBoard);
  bestMoveChip.addEventListener('focus', highlightBestMoveOnBoard);
  bestMoveChip.addEventListener('click', highlightBestMoveOnBoard);
  bestMoveChip.addEventListener('mouseleave', () => applyDefaultBoardArrows());
  bestMoveChip.addEventListener('blur', () => applyDefaultBoardArrows());

  // Interactive Commentary Tokens (Hover & Focus -> Live Lichess Board Arrows)
  outputText.addEventListener('mouseover', (e) => {
    handleCommentaryTokenHover(e.target as HTMLElement | null);
  });
  outputText.addEventListener('mouseout', (e) => {
    handleCommentaryTokenLeave(e.target as HTMLElement | null);
  });
  outputText.addEventListener('focusin', (e) => {
    handleCommentaryTokenHover(e.target as HTMLElement | null);
  });
  outputText.addEventListener('focusout', (e) => {
    handleCommentaryTokenLeave(e.target as HTMLElement | null);
  });

  // Actions
  btnExplainMove.addEventListener('click', () => void runExplanation('short'));
  btnStopGeneration.addEventListener('click', () => {
    modelRunnerInstance?.abortLoad?.();
    abortActiveGeneration({ userStopped: true });
  });
  btnMoreDetail.addEventListener('click', () => {
    if (isReloadingRuntime) return;
    const nextDetail = lastExplanation?.detail === 'long' ? 'short' : 'long';
    void runExplanation(nextDetail);
  });
  btnRegenerate.addEventListener('click', () => {
    if (isReloadingRuntime) return;
    void runExplanation(lastExplanation?.detail ?? 'short', { bypassCache: true });
  });
  btnCopyCommentary.addEventListener('click', () => void copyCurrentCommentary('plain'));
  btnCopyMenu?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!copyFormatMenu || btnCopyMenu.disabled) return;
    const nextOpen = copyFormatMenu.style.display === 'none';
    if (nextOpen) {
      const wrap = btnCopyMenu.closest<HTMLElement>('.copy-menu-wrap');
      if (wrap && ratingsBar && ratingsBar.clientWidth > 0) {
        const menuWidth = 216;
        const clampedLeft = Math.max(
          0,
          Math.min(wrap.offsetLeft, Math.max(0, ratingsBar.clientWidth - menuWidth))
        );
        copyFormatMenu.style.setProperty('--menu-left', `${clampedLeft}px`);
      }
    }
    copyFormatMenu.style.display = nextOpen ? 'flex' : 'none';
    btnCopyMenu.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    readingRoom.classList.toggle('has-copy-menu-open', nextOpen);
    if (nextOpen) btnCopyPlain.focus();
  });
  btnCopyPlain?.addEventListener('click', () => void copyCurrentCommentary('plain'));
  btnCopyLichessStudy?.addEventListener('click', () => void copyCurrentCommentary('lichess'));
  btnCopyDiscordCard?.addEventListener('click', () => void copyCurrentCommentary('discord'));
  toggleShareAttribution?.addEventListener('change', () => {
    currentSettings.shareIncludeAttribution = toggleShareAttribution.checked;
    void saveSettings({
      shareIncludeAttribution: toggleShareAttribution.checked,
    }).catch(() => {});
  });
  document.removeEventListener('click', handleDocumentClick);
  document.addEventListener('click', handleDocumentClick);

  // Inline downvote & review prompts
  btnReportDownvote?.addEventListener('click', () => {
    if (!lastExplanation) return;
    openExternalUrl(buildBadExplanationIssueUrl(lastExplanation));
  });
  btnDismissDownvote?.addEventListener('click', () => {
    if (downvotePrompt) downvotePrompt.style.display = 'none';
  });
  btnReviewLeave?.addEventListener('click', () => {
    openExternalUrl(getReviewUrl(chrome.runtime?.id, navigator.userAgent));
    if (reviewPrompt) reviewPrompt.style.display = 'none';
    currentSettings.reviewPromptDismissed = true;
    void saveSettings({ reviewPromptDismissed: true }).catch(() => {});
  });
  btnReviewBug?.addEventListener('click', () => {
    openExternalUrl(GITHUB_NEW_ISSUE_URL);
    if (reviewPrompt) reviewPrompt.style.display = 'none';
    currentSettings.reviewPromptDismissed = true;
    void saveSettings({ reviewPromptDismissed: true }).catch(() => {});
  });
  btnReviewDismiss?.addEventListener('click', () => {
    if (reviewPrompt) reviewPrompt.style.display = 'none';
    currentSettings.reviewPromptDismissed = true;
    void saveSettings({ reviewPromptDismissed: true }).catch(() => {});
  });

  // Ratings
  btnRateUp.addEventListener('click', () => void recordRating('up'));
  btnRateDown.addEventListener('click', () => void recordRating('down'));
}

// ============================================================================
// Tab Query & Revalidation (Prioritizing currentWindow to stop multi-window hijacking)
// ============================================================================
/**
 * Locks as soon as the tab leaves the verified page, before the new page has loaded.
 * Analysis boards, studies and the game that was already verified stay open.
 */
function lockUntilVerified(url: string): void {
  if (!currentLichessState?.isAllowed) return;
  const page = detectPageType(url);
  if (page.pageType === 'game') {
    if (page.gameId && page.gameId === currentLichessState.gameId) return;
  } else if (page.isAllowedType) {
    return;
  }
  updateLichessState({
    url,
    pageType: page.pageType,
    isAllowed: false,
    lockReason:
      page.pageType === 'game'
        ? VERIFYING_GAME_MESSAGE
        : page.pageType === 'puzzle'
          ? PUZZLE_OFF_MESSAGE
          : OTHER_PAGE_MESSAGE,
    timestamp: Date.now(),
  });
}

function queryActiveTab(): void {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
  const seq = ++stateEvalSequenceId;

  const tryQuery = (queryInfo: chrome.tabs.QueryInfo, fallback?: () => void) => {
    chrome.tabs.query(queryInfo, (tabs) => {
      if (seq !== stateEvalSequenceId) return;
      const tab = tabs?.find((t) => isLichessUrl(t.url)) || tabs?.[0];
      if (tab?.id) {
        activeTabId = tab.id;
        if (!tab.url || !isLichessUrl(tab.url)) {
          void evaluateCurrentUrl(tab.url || '', undefined, seq);
          return;
        }
        chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_STATE' }, (response) => {
          if (seq !== stateEvalSequenceId) return;
          if (chrome.runtime.lastError || !response) {
            void evaluateCurrentUrl(tab.url || '', tab.id, seq);
            return;
          }
          updateLichessState(response);
        });
      } else if (fallback) {
        fallback();
      } else {
        activeTabId = null;
        updateLichessState({
          url: '',
          pageType: 'other',
          isAllowed: false,
          lockReason: 'No active Lichess tab found.',
          timestamp: Date.now(),
        });
      }
    });
  };

  if (isWindowsPlatform() && currentWindowId !== null) {
    tryQuery({ active: true, windowId: currentWindowId });
    return;
  }

  tryQuery({ active: true, currentWindow: true }, () => {
    tryQuery({ active: true, lastFocusedWindow: true }, () => {
      tryQuery({ active: true });
    });
  });
}

async function evaluateCurrentUrl(url: string, tabId?: number, seq?: number): Promise<void> {
  const activeSeq = seq ?? ++stateEvalSequenceId;
  // Lichess can take seconds to answer. Do not keep the previous position open until then.
  lockUntilVerified(url);
  const evalResult = await evaluatePageAccess(url);
  if (activeSeq !== stateEvalSequenceId) return;

  if (!evalResult.allowed) {
    updateLichessState({
      url,
      pageType: evalResult.pageType,
      gameId: evalResult.pageType === 'game' ? evalResult.gameId : undefined,
      isAllowed: false,
      lockReason: evalResult.reason,
      timestamp: Date.now(),
    });
    return;
  }

  const evalGameId = evalResult.pageType === 'game' ? evalResult.gameId : undefined;

  let appliedInitialState = false;
  const applyApiDataState = (apiData: Awaited<ReturnType<typeof fetchLichessGameApi>>) => {
    if (!apiData || activeSeq !== stateEvalSequenceId) return;
    const moves = apiData.moves || [];
    let activePly = moves.length;
    try {
      const parsedUrl = new URL(url);
      const hashMatch = parsedUrl.hash.match(/^#(\d+)$/);
      if (hashMatch) {
        const hashPly = parseInt(hashMatch[1], 10);
        if (hashPly >= 0 && hashPly <= moves.length) {
          activePly = hashPly;
        }
      }
    } catch {
      // ignore invalid URL
    }
    const state: LichessGameState = {
      url,
      pageType: evalResult.pageType,
      gameId: evalGameId,
      isAllowed: true,
      moves,
      selectedMoveSan: activePly > 0 ? moves[activePly - 1] : undefined,
      activePly,
      whitePlayer: apiData.whitePlayer,
      blackPlayer: apiData.blackPlayer,
      opening: apiData.opening,
      initialFen: apiData.initialFen,
      variant: apiData.variant,
      timestamp: Date.now(),
    };
    updateLichessState(state);
    appliedInitialState = true;
  };

  const cachedApiData = evalGameId ? getCachedFinishedGameData(evalGameId) : undefined;
  if (cachedApiData) {
    applyApiDataState(cachedApiData);
  }

  let gotScriptState = false;

  const apiTask =
    evalGameId && !cachedApiData
      ? fetchLichessGameApi(evalGameId)
          .then((apiData) => {
            if (gotScriptState || activeSeq !== stateEvalSequenceId) return;
            applyApiDataState(apiData);
          })
          .catch((err) => {
            console.debug('Failed to fetch game details from API:', err);
          })
      : Promise.resolve();

  const scriptTask =
    tabId && typeof chrome !== 'undefined' && chrome.scripting?.executeScript
      ? Promise.all([
          chrome.scripting.executeScript({
            target: { tabId },
            files: ['content.js'],
          }),
          chrome.scripting
            .executeScript({
              target: { tabId },
              files: ['lichessBridge.js'],
              world: 'MAIN',
            })
            .catch(() => undefined),
        ])
          .then(() => {
            if (activeSeq !== stateEvalSequenceId) return false;
            return new Promise<boolean>((resolve) => {
              chrome.tabs.sendMessage(tabId, { type: 'GET_PAGE_STATE' }, (resp) => {
                if (activeSeq !== stateEvalSequenceId) {
                  resolve(true);
                  return;
                }
                if (!chrome.runtime.lastError && resp) {
                  gotScriptState = true;
                  updateLichessState(resp);
                  resolve(true);
                } else {
                  resolve(false);
                }
              });
            });
          })
          .catch(() => false)
      : Promise.resolve(false);

  await Promise.all([apiTask, scriptTask]);
  if (activeSeq !== stateEvalSequenceId) return;

  if (!gotScriptState && !appliedInitialState) {
    updateLichessState({
      url,
      pageType: evalResult.pageType,
      gameId: evalGameId,
      isAllowed: true,
      moves: [],
      timestamp: Date.now(),
    });
  }
}

async function findActiveLichessTab(): Promise<chrome.tabs.Tab | undefined> {
  if (isWindowsPlatform() && currentWindowId !== null) {
    const pinnedTabs = await chrome.tabs.query({ active: true, windowId: currentWindowId });
    if (pinnedTabs && pinnedTabs.length > 0) {
      return pinnedTabs.find((t) => isLichessUrl(t.url)) || pinnedTabs[0];
    }
    return undefined;
  }

  const queries: chrome.tabs.QueryInfo[] = [
    { active: true, currentWindow: true },
    { active: true, lastFocusedWindow: true },
    { active: true },
  ];

  for (const queryInfo of queries) {
    const tabs = await chrome.tabs.query(queryInfo);
    if (tabs && tabs.length > 0) {
      return tabs.find((t) => isLichessUrl(t.url)) || tabs[0];
    }
  }
  return undefined;
}

async function revalidateFreshTabState(): Promise<LichessGameState | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    return currentLichessState;
  }

  try {
    const tab = await findActiveLichessTab();
    if (!tab || !tab.url) {
      activeTabId = null;
      return {
        url: '',
        pageType: 'other',
        isAllowed: false,
        lockReason: tab
          ? 'Open a finished Lichess game, analysis board, or study to use Second.'
          : 'No active Lichess tab found.',
        timestamp: Date.now(),
      };
    }

    if (typeof tab.id === 'number') {
      activeTabId = tab.id;
    }

    if (tab.id && chrome.tabs.sendMessage) {
      try {
        const response: LichessGameState | undefined = await chrome.tabs.sendMessage(tab.id, {
          type: 'GET_PAGE_STATE',
        });
        if (response) {
          return response;
        }
      } catch {
        // Content script unreachable; evaluate access directly below
      }
    }

    const evalResult = await evaluatePageAccess(tab.url || '');
    if (!evalResult.allowed) {
      return {
        url: tab.url || '',
        pageType: evalResult.pageType,
        gameId: evalResult.pageType === 'game' ? evalResult.gameId : undefined,
        isAllowed: false,
        lockReason: evalResult.reason,
        timestamp: Date.now(),
      };
    }

    if (tab.id && chrome.scripting?.executeScript && chrome.tabs.sendMessage) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js'],
        });
        const retryResp: LichessGameState | undefined = await chrome.tabs.sendMessage(tab.id, {
          type: 'GET_PAGE_STATE',
        });
        if (retryResp) {
          return retryResp;
        }
      } catch {
        // Fall through to API / empty allowed state below
      }
    }

    if (evalResult.pageType === 'game') {
      try {
        const apiData =
          getCachedFinishedGameData(evalResult.gameId) ??
          (await fetchLichessGameApi(evalResult.gameId));
        if (apiData) {
          const moves = apiData.moves || [];
          let activePly = moves.length;
          try {
            const parsedUrl = new URL(tab.url);
            const hashMatch = parsedUrl.hash.match(/^#(\d+)$/);
            if (hashMatch) {
              const hashPly = parseInt(hashMatch[1], 10);
              if (hashPly >= 0 && hashPly <= moves.length) {
                activePly = hashPly;
              }
            }
          } catch {
            // ignore
          }
          return {
            url: tab.url,
            pageType: evalResult.pageType,
            gameId: evalResult.gameId,
            isAllowed: true,
            moves,
            selectedMoveSan: activePly > 0 ? moves[activePly - 1] : undefined,
            activePly,
            whitePlayer: apiData.whitePlayer,
            blackPlayer: apiData.blackPlayer,
            opening: apiData.opening,
            initialFen: apiData.initialFen,
            variant: apiData.variant,
            timestamp: Date.now(),
          };
        }
      } catch {
        // ignore API fallback error
      }
    }

    return {
      url: tab.url,
      pageType: evalResult.pageType,
      gameId: evalResult.pageType === 'game' ? evalResult.gameId : undefined,
      isAllowed: true,
      moves: [],
      timestamp: Date.now(),
    };
  } catch {
    return {
      url: '',
      pageType: 'other',
      isAllowed: false,
      lockReason: 'Could not inspect active tab.',
      timestamp: Date.now(),
    };
  }
}

/** Numbers a move by its ply. Custom start positions count from their own move number instead. */
function labelMove(san?: string, ply?: number, ctx?: MoveContext | null): string {
  const customPly =
    currentLichessState?.initialFen && ctx?.moveUci ? plyFromFen(ctx.fenBefore) : undefined;
  return formatMoveWithNumber(san, customPly ?? ply);
}

function resolveStateMoveContext(state: LichessGameState): MoveContext {
  const line =
    state.activeLine && state.activeLine.length > 0 ? state.activeLine : undefined;
  const moves = line ?? state.moves ?? [];
  const activePly = line ? line.length : state.activePly;
  return resolveMoveContext(
    moves,
    activePly,
    state.selectedMoveSan,
    state.fen,
    state.initialFen
  );
}

function scheduleAutoExplain(): void {
  cancelAutoExplainTimer();
  if (
    !currentSettings.autoExplain ||
    !currentLichessState?.isAllowed ||
    isUnsupportedVariant(currentLichessState.variant) ||
    isGenerating ||
    isDownloadingModel ||
    isReloadingRuntime ||
    (!hasMoveSelected && !canExplainPosition)
  ) {
    return;
  }
  if (!modelRunnerInstance?.isModelLoaded() && !lastKnownModelCached) {
    return;
  }
  const targetFen = currentMoveCtx?.fenBefore;
  const targetUci = currentMoveCtx?.moveUci;
  autoExplainTimer = setTimeout(() => {
    autoExplainTimer = null;
    if (
      !currentSettings.autoExplain ||
      !currentLichessState?.isAllowed ||
      isUnsupportedVariant(currentLichessState.variant) ||
      isGenerating ||
      isDownloadingModel ||
      isReloadingRuntime ||
      currentMoveCtx?.fenBefore !== targetFen ||
      currentMoveCtx?.moveUci !== targetUci ||
      lastExplanation !== null
    ) {
      return;
    }
    void runExplanation('short');
  }, 650);
}

function updateLichessState(
  state: LichessGameState,
  options: { abortInFlight?: boolean } = {}
): void {
  const abortInFlight = options.abortInFlight ?? true;
  const prevState = currentLichessState;
  const prevAllowed = prevState?.isAllowed;
  const prevGameId = prevState?.gameId;
  const prevFen = prevState?.fen;

  currentLichessState = state;
  lastStateUpdatedAt = Date.now();

  if (!state.isAllowed) {
    cancelLocalPreEval();
    cancelAutoExplainTimer();
    clearBoardHighlight();
    clearEngineIntelligence();
    variantBanner.style.display = 'none';
    if (!isDownloadingModel) {
      modelRunnerInstance?.abortLoad?.();
    }
    hasMoveSelected = false;
    canExplainPosition = false;
    currentMoveCtx = null;
    lastResolvedSan = undefined;
    lastResolvedPly = undefined;
    lastResolvedPath = undefined;
    lastResolvedLineKey = undefined;
    setMoveTitle();
    applyAccessResult(false, state.lockReason, state.pageType);
    if (abortInFlight && isGenerating) {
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
    if (abortInFlight && isGenerating) {
      abortActiveGeneration();
    }
    variantBannerText.textContent = `${formatVariantLabel(state.variant!)} not supported. Standard chess only.`;
    variantBanner.style.display = 'flex';
    hasMoveSelected = false;
    canExplainPosition = false;
    currentMoveCtx = null;
    setMoveTitle();
    applyAccessResult(true, state.lockReason, state.pageType);
    invalidateCurrentCommentary();
    syncActionControls();
    setStatusIndicator('Unsupported', 'idle');
    return;
  }
  variantBanner.style.display = 'none';

  ensureAllowedRuntimeWarmup();

  const moveCtx = resolveStateMoveContext(state);
  currentMoveCtx = moveCtx;

  const activePly =
    state.activeLine && state.activeLine.length > 0
      ? state.activeLine.length
      : state.activePly;
  const isStartPlyZero = activePly === 0 && !state.selectedMoveSan;
  const rawSan = isStartPlyZero ? undefined : moveCtx.moveSan || state.selectedMoveSan;
  hasMoveSelected = Boolean(rawSan);

  // Explain Position Mode: when no move is selected (e.g. ply 0 or custom FEN), allow explaining the position if a real FEN exists
  const hasExplicitBoardContext = Boolean(
    state.fen || state.initialFen || (state.moves && state.moves.length > 0)
  );
  canExplainPosition = Boolean(!hasMoveSelected && moveCtx.fenBefore && hasExplicitBoardContext);

  setMoveTitle(
    rawSan ? labelMove(rawSan, activePly, moveCtx) : undefined,
    canExplainPosition ? moveCtx.fenBefore : undefined
  );

  applyAccessResult(true, state.lockReason, state.pageType);

  const nextPath = state.activePath || undefined;
  const nextLineKey =
    state.activeLine && state.activeLine.length > 0 ? state.activeLine.join(',') : undefined;

  const fenChanged =
    prevFen !== undefined && state.fen !== undefined && state.fen !== prevFen;
  const pathChanged =
    lastResolvedPath !== undefined && nextPath !== undefined && nextPath !== lastResolvedPath;
  const lineChanged =
    lastResolvedLineKey !== undefined &&
    nextLineKey !== undefined &&
    nextLineKey !== lastResolvedLineKey;
  const stateChanged =
    rawSan !== lastResolvedSan ||
    activePly !== lastResolvedPly ||
    state.isAllowed !== prevAllowed ||
    state.gameId !== prevGameId ||
    fenChanged ||
    pathChanged ||
    lineChanged;

  lastResolvedSan = rawSan;
  lastResolvedPly = activePly;
  lastResolvedPath = nextPath ?? (stateChanged ? undefined : lastResolvedPath);
  lastResolvedLineKey = nextLineKey ?? (stateChanged ? undefined : lastResolvedLineKey);

  if (stateChanged) {
    if (abortInFlight && isGenerating) {
      abortActiveGeneration();
    }
    clearEngineIntelligence();
    invalidateCurrentCommentary();
  }

  syncActionControls();
  maybeRunPendingExplainCommand();

  if (!isGenerating && !isWarmingModel) {
    setRestingStatus();
    if (stateChanged && (hasMoveSelected || canExplainPosition)) {
      const expectedKey = makePreEvalKey(moveCtx);
      void tryAutoRestoreCachedExplanation(moveCtx).then((restored) => {
        if (!restored && !isGenerating && makePreEvalKey(currentMoveCtx) === expectedKey) {
          scheduleLocalPreEval(moveCtx);
          scheduleAutoExplain();
        }
      });
    } else if (hasMoveSelected || canExplainPosition) {
      scheduleLocalPreEval(moveCtx);
    }
  }
}

function applyAccessResult(allowed: boolean, reason?: string, pageType?: string): void {
  if (allowed) {
    lockBanner.style.display = 'none';
    lockBannerActions.style.display = 'none';
    notifyTabBadge('ready');
    syncActionControls();
    if (lastExplanation) {
      setLongerButtonState(lastExplanation.detail === 'long' ? 'longer-complete' : 'ready');
    }
    if (!isGenerating && ['Locked', 'Off'].includes(statusIndicator.textContent || '')) {
      setRestingStatus();
    }
  } else {
    cancelLocalPreEval();
    lockBanner.style.display = 'flex';
    const isLiveOrPuzzle = isFairPlayLock(pageType);
    lockBanner.classList.toggle('is-neutral', !isLiveOrPuzzle);
    lockBannerTitle.textContent = isLiveOrPuzzle
      ? 'Fair-Play Lock'
      : 'Open a game to review';
    lockBannerText.textContent = reason || LOCK_OFF_MESSAGE;
    lockBannerActions.style.display = isLiveOrPuzzle ? 'none' : 'block';
    notifyTabBadge(isLiveOrPuzzle ? 'locked' : 'off');
    setRestingStatus();
    syncActionControls();
    setLongerButtonState('idle');
    setRatingVoteState(null, false);
    setDockMode(false);
  }
}

// ============================================================================
// Engine Evaluation Racing (Cloud Eval + Local Stockfish)
// ============================================================================
async function getPositionEvaluation(
  fen: string,
  signal?: AbortSignal,
  options: {
    multiPv?: number;
    useAuxWorker?: boolean;
    skipCloudEval?: boolean;
    priority?: 'high' | 'low';
    onCloudMiss?: () => void;
    onSfAttached?: () => void;
    onProgress?: (partial: EngineEval) => void;
  } = {}
): Promise<EngineEval> {
  if (signal?.aborted) {
    throw new Error('Evaluation aborted');
  }
  const multiPv = options.multiPv ?? 3;
  const priority = options.priority ?? 'high';
  const useCloud = currentSettings.cloudEval && !options.skipCloudEval;
  const runLocalSf = (sfSignal?: AbortSignal) => {
    const p =
      options.useAuxWorker && typeof stockfish.evaluateAux === 'function'
        ? stockfish.evaluateAux(fen, { signal: sfSignal, multiPv, priority })
        : stockfish.evaluate(fen, {
            signal: sfSignal,
            multiPv,
            priority,
            onProgress: options.onProgress,
          });
    options.onSfAttached?.();
    return p;
  };

  if (useCloud) {
    const cachedCloud = cloudEval.getCached?.(fen);
    if (cachedCloud) {
      options.onSfAttached?.();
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
      options.onSfAttached?.();
      return cachedSf;
    }
    setStatusIndicator('Stockfish...', 'busy');
    options.onCloudMiss?.();
    return await runLocalSf(signal);
  }

  if (cachedSf) {
    options.onSfAttached?.();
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

async function evaluateMovePair(
  moveCtx: MoveContext,
  signal: AbortSignal,
  thisEpoch: number
): Promise<{ evalBefore: EngineEval; evalAfter: EngineEval | null }> {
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

  if (canUseParallelAux && currentSettings.cloudEval && moveCtx.fenAfter && moveCtx.moveUci) {
    graceTimer = setTimeout(() => {
      graceTimer = null;
      startParallelAfter();
    }, 250);
  }

  const progressCoalescer = createProgressCoalescer((partial) => {
    if (thisEpoch === generationEpoch && !signal.aborted) {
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
      onSfAttached: () => cancelLocalPreEval(),
      onProgress: progressCoalescer.push,
    });
    progressCoalescer.cancel();
    clearGraceTimer();
    if (thisEpoch !== generationEpoch || signal.aborted) {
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

    if (parallelAfter.promise) {
      const evalAfter = await parallelAfter.promise;
      return { evalBefore, evalAfter };
    }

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

// ============================================================================
// Move & Position Explanation Pipeline
// ============================================================================
async function runExplanation(
  detail: 'short' | 'long',
  options: { bypassCache?: boolean } = {}
): Promise<void> {
  if (isGenerating) return;
  cancelAutoExplainTimer();
  isGenerating = true;
  syncActionControls();
  btnMoreDetail.disabled = true;

  const thisEpoch = ++generationEpoch;
  const abortController = new AbortController();
  generationAbortController = abortController;
  const capturedLevel: CoachLevel = 'club';
  let needsDownload = false;

  const runnerPromise = getModelRunner();
  const promptBuilderPromise = getPromptBuilderModule();
  const claimGuardPromise = import('../core/claimGuard.js');

  try {
    // 1. Revalidate active tab state immediately (Fail-Closed)
    const fresh = await revalidateFreshTabState();
    if (thisEpoch !== generationEpoch) return;
    if (fresh) {
      updateLichessState(fresh, { abortInFlight: false });
      syncActionControls();
      btnMoreDetail.disabled = true;
    }

    if (!currentLichessState || !currentLichessState.isAllowed) {
      applyAccessResult(
        false,
        currentLichessState?.lockReason || LOCK_OFF_MESSAGE,
        currentLichessState?.pageType
      );
      renderPlaceholder(getDefaultPlaceholderText(), 'notice');
      return;
    }

    if (isUnsupportedVariant(currentLichessState.variant)) {
      renderPlaceholder(getDefaultPlaceholderText(), 'notice');
      return;
    }

    const moveCtx = resolveStateMoveContext(currentLichessState);
    currentMoveCtx = moveCtx;
    const isPositionMode = !moveCtx.moveSan || !moveCtx.fenAfter;

    if (isPositionMode && !moveCtx.fenBefore) {
      hasMoveSelected = false;
      canExplainPosition = false;
      setStatusIndicator('Select a move', 'idle');
      renderPlaceholder('Select a move to explain.', 'welcome');
      return;
    }

    if (
      lastHardwareSupport &&
      (!lastHardwareSupport.webAssemblySupported ||
        (isWindowsPlatform() && lastHardwareSupport.relaxedSimdSupported === false))
    ) {
      checkModelBanner();
      const isRelaxedSimdBlock =
        isWindowsPlatform() &&
        lastHardwareSupport.webAssemblySupported &&
        lastHardwareSupport.relaxedSimdSupported === false;
      setStatusIndicator(isRelaxedSimdBlock ? 'WASM blocked' : 'WASM unavailable', 'error');
      renderErrorState(
        isRelaxedSimdBlock
          ? 'WebAssembly Relaxed SIMD is disabled (common in Edge "Enhance your security on the web"). Update Chrome/Edge or allow standard WASM for extensions.'
          : 'WebAssembly is disabled or unsupported in this browser. Local AI inference cannot run.'
      );
      return;
    }

    // 2. Check persistent explanation cache (after fail-closed revalidation!)
    const targetModel: ModelSize = currentSettings.modelSize;
    const cacheKey = makeExplanationCacheKey(
      moveCtx.fenBefore,
      isPositionMode ? undefined : moveCtx.moveUci,
      capturedLevel,
      detail,
      targetModel,
      currentSettings.cloudEval
    );

    if (!options.bypassCache) {
      const cachedExplanation = await getCachedExplanation(cacheKey);
      if (thisEpoch !== generationEpoch) return;
      if (cachedExplanation) {
        cancelLocalPreEval();
        applyCachedEntryToUi(cachedExplanation, moveCtx);
        announce(`${selectedMovePill.textContent}. ${cachedExplanation.text}`);
        return;
      }
    }

    // 3. Enforce Explicit Model Download Consent Gate
    if (isDownloadingModel) {
      if (detail === 'short' || !lastExplanation) {
        renderPlaceholder(`Downloading Second ${targetModel}...`, 'notice');
      }
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      modelBanner.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
      return;
    }

    const runner = await runnerPromise;
    if (thisEpoch !== generationEpoch) return;

    const isTargetLoaded =
      runner.isModelLoaded() && runner.getCurrentModel() === targetModel;

    if (!isTargetLoaded) {
      const isCached = await checkModelCachedDedup(targetModel);
      if (thisEpoch !== generationEpoch) return;

      if (!isCached) {
        explainAfterDownloadKey = makePreEvalKey(moveCtx);
        await checkModelBanner();
        if (thisEpoch !== generationEpoch) return;
        needsDownload = true;
        const prefersReducedMotion =
          typeof window !== 'undefined' &&
          window.matchMedia &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        modelBanner.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
        return;
      }
    }

    setModelMissing(false);
    cancelLocalPreEval(makePreEvalKey(moveCtx));

    // 4. Clear previous explanation & rating state immediately before evaluation/loading starts
    lastExplanation = null;
    currentVote = null;
    setRatingVoteState(null, false);
    setDockMode(false);
    if (!currentVerdictResult) {
      setHeaderVerdict(null);
    }
    modelBadge.textContent = `Second ${targetModel}`;
    announce(isPositionMode ? 'Explaining the position.' : 'Explaining the move.');
    renderLoadingState(isTargetLoaded ? 'Analyzing...' : `Loading ${targetModel}...`);
    setStatusIndicator(isTargetLoaded ? 'Evaluating...' : 'Loading...', 'busy');

    const loadModelTask = (async () => {
      if (isTargetLoaded) return;
      try {
        const hadInFlightWarmup = Boolean(warmupPromise && warmupTargetModel === targetModel);
        if (hadInFlightWarmup) {
          await warmupPromise;
          if (thisEpoch !== generationEpoch) return;
        }

        if (!runner.isModelLoaded() || runner.getCurrentModel() !== targetModel) {
          if (hadInFlightWarmup && lastWarmupError) {
            throw lastWarmupError;
          }
          await runner.loadModel(targetModel, (p) => {
            if (thisEpoch !== generationEpoch) return;
            if (p.phase === 'downloading' || p.phase === 'loading') {
              const pct = Math.max(0, Math.min(100, Math.round(p.percent)));
              renderLoadingState(`Loading ${targetModel} (${pct}%)...`);
              setStatusIndicator(`Loading ${pct}%`, 'busy');
            }
          });
        }
        if (thisEpoch !== generationEpoch) return;
        modelBanner.style.display = 'none';
        lastKnownModelCached = true;
        updateSettingsModelCard(true);
      } catch (err) {
        abortController.abort();
        throw err;
      }
    })();

    // Render instant eval bar, verdict, Multi-PV, and arrows the millisecond evalTask resolves — NEVER blocked on loadModelTask!
    const evalTask = evaluateMovePair(moveCtx, abortController.signal, thisEpoch).then((res) => {
      if (thisEpoch === generationEpoch && !abortController.signal.aborted) {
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
    if (thisEpoch !== generationEpoch) return;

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
      currentVerdictResult = verdictInfo;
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
    outputText.setAttribute('aria-busy', 'true');
    let streamedCommentary = '';
    let lastRenderedTrimmed = '';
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
    activeStreamCancel = cancelPendingRaf;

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
        outputText.innerHTML = '';
        streamInitialized = true;
        finalizedSourceOffset = 0;
      }

      // If final text diverged in length from streamed prefix, reset cleanly
      if (finalizedSourceOffset > trimmedLeading.length) {
        outputText.innerHTML = '';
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
            outputText.appendChild(pEl);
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
          outputText.appendChild(activeEl);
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
      if (streamFinished || thisEpoch !== generationEpoch) return;

      const hasCommentaryUpdate = commentaryDirty && streamedCommentary.trim().length > 0;
      if (!hasCommentaryUpdate) return;

      const shouldStickCommentary = isNearBottom(proseScrollContainer);

      commentaryDirty = false;
      updateIncrementalCommentary(
        claimGuard ? claimGuard.check(streamedCommentary, false).text : streamedCommentary,
        true
      );

      if (shouldStickCommentary) {
        proseScrollContainer.scrollTop = proseScrollContainer.scrollHeight;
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
        if (thisEpoch !== generationEpoch) return;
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
    if (activeStreamCancel === cancelPendingRaf) {
      activeStreamCancel = null;
    }

    if (thisEpoch !== generationEpoch) return;

    const rawCommentary = (result.text || streamedCommentary).trim();
    const finalCommentary = claimGuard ? claimGuard.check(rawCommentary, true).text : rawCommentary;
    outputText.setAttribute('aria-busy', 'false');

    if (!finalCommentary) {
      renderPlaceholder(getDefaultPlaceholderText(), 'welcome');
      lastExplanation = null;
      currentVote = null;
      setRatingVoteState(null, false);
      setLongerButtonState('idle');
      setDockMode(false);
      setRestingStatus();
      return;
    }

    // Flush final tokens cleanly WITHOUT the streaming caret, preserving finalized <p> nodes
    const shouldStickEnd = isNearBottom(proseScrollContainer);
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
      proseScrollContainer.scrollTop = proseScrollContainer.scrollHeight;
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
      ply: lastResolvedPly,
      gameId: currentLichessState.gameId,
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

    setStatusIndicator('Ready', 'ready');

    lastExplanation = {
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
    currentVote = null;

    setDockMode(true);
    setRatingVoteState(null, true);
    setLongerButtonState(detail === 'long' ? 'longer-complete' : 'ready');
    if (downvotePrompt) downvotePrompt.style.display = 'none';
    announce(`${selectedMovePill.textContent}. ${finalCommentary}`);

    const nextCount = (currentSettings.completedExplanationsCount ?? 0) + 1;
    currentSettings.completedExplanationsCount = nextCount;
    void saveSettings({ completedExplanationsCount: nextCount }).catch(() => {});
  } catch (err: any) {
    if (thisEpoch !== generationEpoch) return;
    setStatusIndicator('Error', 'error');
    lastExplanation = null;
    currentVote = null;
    setRatingVoteState(null, false);
    setLongerButtonState('idle');
    setDockMode(false);
    const rawMsg = String(err?.message || err);
    if (isWindowsPlatform()) {
      const friendly = formatWindowsFriendlyError(rawMsg, 'generate');
      renderErrorState(`Could not finish explanation: ${friendly.message}`);
      if (friendly.suggest08B && currentSettings.modelSize === '2B') {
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
        btnDownloadModel.style.display = 'none';
        modelBanner.style.display = 'flex';
        modelBannerDeviceNote.style.display = 'flex';
        modelBannerDeviceNote.classList.add('is-error');
        modelBannerDeviceText.textContent = isQuotaErr
          ? 'Storage limit reached on 2B. Switch to 0.8B (~508 MB) instead.'
          : 'Memory limit reached on 2B. Switch to 0.8B (~508 MB) instead.';
        btnSwitch08b.style.display = 'inline-flex';
        syncShellBannerClasses();
      }
    } else {
      renderErrorState(`Could not finish explanation: ${rawMsg}`);
    }
  } finally {
    if (thisEpoch === generationEpoch) {
      activeStreamCancel?.();
      activeStreamCancel = null;
      if (generationAbortController === abortController) {
        generationAbortController = null;
      }
      isGenerating = false;
      outputText.setAttribute('aria-busy', 'false');
      syncActionControls();
      if (needsDownload && currentLichessState?.isAllowed) {
        // Keep the engine result on screen and move the user to the download button.
        setRestingStatus();
        renderIdleContent();
        btnDownloadModel.focus({ preventScroll: true });
        announce(getModelNextStepText());
        scheduleLocalPreEval(resolveStateMoveContext(currentLichessState));
      }
      if (currentLichessState?.isAllowed && lastExplanation) {
        setLongerButtonState(
          lastExplanation.detail === 'long' ? 'longer-complete' : 'ready'
        );
      }
    }
  }
}

// ============================================================================
// Ratings Persistence (Synchronized with Explanation Cache)
// ============================================================================
async function recordRating(type: 'up' | 'down'): Promise<void> {
  if (!lastExplanation || isGenerating || isSavingRating) return;
  const targetExplanation = lastExplanation;
  isSavingRating = true;

  try {
    if (currentVote === type) {
      await deleteRating(targetExplanation.id);
      await updateCachedExplanationVote(targetExplanation.cacheKey, null);
      if (lastExplanation?.id !== targetExplanation.id) return;
      currentVote = null;
      setRatingVoteState(null, true);
      if (downvotePrompt) downvotePrompt.style.display = 'none';
      setStatusIndicator('Ready', 'ready');
      return;
    }

    const ratingObj: UserRating = {
      id: targetExplanation.id,
      timestamp: Date.now(),
      fen: targetExplanation.fen,
      move: targetExplanation.move,
      rating: type,
      prompt: targetExplanation.prompt,
      output: targetExplanation.text,
      level: targetExplanation.level,
      detail: targetExplanation.detail,
      model: targetExplanation.model,
    };

    await saveRating(ratingObj);
    await updateCachedExplanationVote(targetExplanation.cacheKey, type);
    if (lastExplanation?.id !== targetExplanation.id) return;
    currentVote = type;
    setRatingVoteState(type, true);
    if (downvotePrompt) {
      downvotePrompt.style.display = type === 'down' ? 'flex' : 'none';
    }
    if (type === 'up') {
      maybeShowReviewPrompt();
    } else if (reviewPrompt) {
      reviewPrompt.style.display = 'none';
    }
    setStatusIndicator('Rating saved', 'ready');
  } catch {
    if (lastExplanation?.id === targetExplanation.id) {
      setStatusIndicator('Save error', 'error');
    }
  } finally {
    isSavingRating = false;
  }
}

// ============================================================================
// Testable Re-Init Entrypoint
// ============================================================================
export async function initSidepanel(): Promise<void> {
  appShell = document.getElementById('app-shell')!;
  lockBanner = document.getElementById('lock-banner')!;
  lockBannerTitle = document.getElementById('lock-banner-title')!;
  lockBannerText = document.getElementById('lock-banner-text')!;
  lockBannerActions = document.getElementById('lock-banner-actions')!;
  btnOpenLichess = document.getElementById('btn-open-lichess') as HTMLButtonElement;
  variantBanner = document.getElementById('variant-banner')!;
  variantBannerText = document.getElementById('variant-banner-text')!;

  modelBanner = document.getElementById('model-banner')!;
  modelBannerDeviceNote = document.getElementById('model-banner-device-note')!;
  modelBannerDeviceText = document.getElementById('model-banner-device-text')!;
  btnSwitch08b = document.getElementById('btn-switch-08b') as HTMLButtonElement;
  btnDownloadModel = document.getElementById('btn-download-model') as HTMLButtonElement;
  btnCancelDownload = document.getElementById('btn-cancel-download') as HTMLButtonElement;
  downloadProgressTrack = document.getElementById('download-progress-track')!;
  downloadProgressFill = document.getElementById('download-progress-fill')!;
  downloadProgressRow = document.getElementById('download-progress-row')!;
  downloadProgressText = document.getElementById('download-progress-text')!;
  downloadProgressMeta = document.getElementById('download-progress-meta')!;

  readingRoom = document.getElementById('reading-room')!;
  selectedMovePill = document.getElementById('selected-move-pill')!;
  selectedMoveVerdict = document.getElementById('selected-move-verdict')!;
  modelBadge = document.getElementById('model-badge')!;

  engineIntelStrip = document.getElementById('engine-intel-strip')!;
  evalScoreBadge = document.getElementById('eval-score-badge')!;
  evalBarWhite = document.getElementById('eval-bar-white')!;
  bestMoveChip = document.getElementById('best-move-chip') as HTMLButtonElement;
  bestMoveSan = document.getElementById('best-move-san')!;

  btnExplainMove = document.getElementById('btn-explain-move') as HTMLButtonElement;
  btnStopGeneration = document.getElementById('btn-stop-generation') as HTMLButtonElement;

  ratingsBar = document.getElementById('ratings-bar')!;
  btnMoreDetail = document.getElementById('btn-more-detail') as HTMLButtonElement;
  btnRegenerate = document.getElementById('btn-regenerate') as HTMLButtonElement;
  btnCopyCommentary = document.getElementById('btn-copy-commentary') as HTMLButtonElement;
  btnCopyMenu = document.getElementById('btn-copy-menu') as HTMLButtonElement;
  copyFormatMenu = document.getElementById('copy-format-menu')!;
  btnCopyPlain = document.getElementById('btn-copy-plain') as HTMLButtonElement;
  btnCopyLichessStudy = document.getElementById('btn-copy-lichess-study') as HTMLButtonElement;
  btnCopyDiscordCard = document.getElementById('btn-copy-discord-card') as HTMLButtonElement;
  toggleShareAttribution = document.getElementById('toggle-share-attribution') as HTMLInputElement;

  downvotePrompt = document.getElementById('downvote-prompt')!;
  btnReportDownvote = document.getElementById('btn-report-downvote') as HTMLButtonElement;
  btnDismissDownvote = document.getElementById('btn-dismiss-downvote') as HTMLButtonElement;

  reviewPrompt = document.getElementById('review-prompt')!;
  btnReviewLeave = document.getElementById('btn-review-leave') as HTMLButtonElement;
  btnReviewBug = document.getElementById('btn-review-bug') as HTMLButtonElement;
  btnReviewDismiss = document.getElementById('btn-review-dismiss') as HTMLButtonElement;

  statusIndicator = document.getElementById('status-indicator')!;
  proseScrollContainer = document.getElementById('prose-scroll-container')!;
  outputText = document.getElementById('output-text')!;
  srAnnouncer = document.getElementById('sr-announcer')!;

  btnRateUp = document.getElementById('btn-rate-up') as HTMLButtonElement;
  btnRateDown = document.getElementById('btn-rate-down') as HTMLButtonElement;

  settingsModal = document.getElementById('settings-modal')!;
  btnSettingsOpen = document.getElementById('btn-settings-open') as HTMLButtonElement;
  btnSettingsClose = document.getElementById('btn-settings-close') as HTMLButtonElement;
  settingsModelName = document.getElementById('settings-model-name')!;
  settingsModelBackend = document.getElementById('settings-model-backend')!;
  settingsModelCacheStatus = document.getElementById('settings-model-cache-status')!;
  settingModel = document.getElementById('setting-model') as HTMLSelectElement;
  settingCloudEval = document.getElementById('setting-cloud-eval') as HTMLInputElement;
  settingBoardArrows = document.getElementById('setting-board-arrows') as HTMLInputElement;
  settingAutoExplain = document.getElementById('setting-auto-explain') as HTMLInputElement;
  settingWebGpuRow = document.getElementById('setting-webgpu-row') as HTMLLabelElement | null;
  settingWebGpu = document.getElementById('setting-webgpu') as HTMLInputElement | null;
  settingWebGpuSub = document.getElementById('setting-webgpu-sub') as HTMLSpanElement | null;
  btnExportRatings = document.getElementById('btn-export-ratings') as HTMLButtonElement;
  btnDeleteModel = document.getElementById('btn-delete-model') as HTMLButtonElement;
  deleteConfirmRow = document.getElementById('delete-confirm-row')!;
  btnConfirmDeleteYes = document.getElementById('btn-confirm-delete-yes') as HTMLButtonElement;
  btnConfirmDeleteNo = document.getElementById('btn-confirm-delete-no') as HTMLButtonElement;
  settingsFeedback = document.getElementById('settings-feedback')!;
  hwStatusInfo = document.getElementById('hw-status-info')!;

  currentSettings = { ...DEFAULT_SETTINGS };
  currentLichessState = null;
  settingsReady = false;
  hardwareProbeSettled = false;
  webGpuRowShownInModalSession = false;
  lastExecutedCommandId = null;
  isProbingDownload = false;
  isGenerating = false;
  isDownloadingModel = false;
  isReloadingRuntime = false;
  isSavingRating = false;
  releaseDownloadWakeLock?.();
  releaseDownloadWakeLock = null;
  lastStateUpdatedAt = 0;
  pendingExplainCommand = null;
  generationAbortController = null;
  activeTabId = null;
  currentWindowId = null;
  activeStreamCancel = null;
  lastHardwareSupport = null;
  hasMoveSelected = false;
  canExplainPosition = false;
  lastResolvedSan = undefined;
  lastResolvedPly = undefined;
  lastResolvedPath = undefined;
  lastResolvedLineKey = undefined;
  lastWarmupError = null;
  lastKnownModelCached = false;
  modelMissing = false;
  explainAfterDownloadKey = null;
  isStartingModel = false;
  currentEngineBrief = null;
  lastBadgeState = null;
  lastBadgeTabId = null;
  lastExplanation = null;
  currentVote = null;
  currentMoveCtx = null;
  currentEvalBefore = null;
  currentVerdictResult = null;
  currentFormattedPvs = [];
  lastHoveredTokenEl = null;
  warmupPromise = null;
  warmupTargetModel = null;
  warmupUnavailable = false;
  isWarmingModel = false;
  modelRunnerModulePromise = null;
  modelRunnerInstance = null;
  promptBuilderModulePromise = null;
  inFlightCacheCheck = null;
  inFlightCacheModel = null;
  cancelLocalPreEval();
  cancelAutoExplainTimer();
  resetCopyButtonIcon();
  if (typeof process !== 'undefined' && process.env?.VITEST) {
    await clearExplanationCache();
  }

  await init();
}

// Auto-start in browser extension environment
if (typeof process === 'undefined' || !process.env?.VITEST) {
  void initSidepanel();
}
