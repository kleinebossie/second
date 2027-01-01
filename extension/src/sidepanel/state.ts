/** The state that the modules of the side panel share. */

import type { MoveVerdictResult, FormattedPvLine } from '../core/analysisInsights.js';
import type { MoveContext } from '../core/moveResolution.js';
import type { ChessSite } from '../lock.js';
import type { HardwareSupport } from '../runtime/modelMetadata.js';
import type { ModelRunner } from '../runtime/modelRunner.js';
import type { PendingExplainCommand } from '../runtime/platform.js';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../storage/settings.js';
import type { BoardPageState, EngineEval, TabBadgeState } from '../types.js';

export type CoachLevel = ExtensionSettings['level'];

export interface ExplanationRecord {
  id: string;
  cacheKey: string;
  fen: string;
  move: string;
  prompt: string;
  text: string;
  level: CoachLevel;
  detail: 'short' | 'long';
  /** Code wrote it because the model was not ready or failed. */
  isStandIn?: boolean;
}

interface SessionState {
  modelRunnerModulePromise: Promise<typeof import('../runtime/modelRunner.js')> | null;
  modelRunnerInstance: ModelRunner | null;
  promptBuilderModulePromise: Promise<typeof import('../core/promptBuilder.js')> | null;
  inFlightCacheCheck: Promise<boolean> | null;
  lastKnownModelCached: boolean;
  /** True only after a cache check confirmed that the model is not on this device. */
  modelMissing: boolean;
  /** Without more to tell, there is no button for a longer text. */
  hasLongerText: boolean;
  /** A model of an older version is still on disk, so the card offers an update instead of a first download. */
  hasOldModel: boolean;
  /** The last thing the panel said about a problem with the model. It says it once, until the model writes again. */
  lastModelAdvice: string;
  isStartingModel: boolean;
  currentSettings: ExtensionSettings;
  currentPageState: BoardPageState | null;
  /** The state of this tab, while a game in another tab keeps the panel locked. */
  heldPageState: BoardPageState | null;
  settingsReady: boolean;
  isGenerating: boolean;
  /** The user looks for a better move, so nothing may show it. */
  isPracticing: boolean;
  /** The reader will probably ask for a text, so the model may write one before the click. */
  expectsClick: boolean;
  isDownloadingModel: boolean;
  isReloadingRuntime: boolean;
  isSavingRating: boolean;
  releaseDownloadWakeLock: (() => void) | null;
  lastStateUpdatedAt: number;
  pendingExplainCommand: PendingExplainCommand | null;
  generationAbortController: AbortController | null;
  activeTabId: number | null;
  currentWindowId: number | null;
  lastHardwareSupport: HardwareSupport | null;
  hasMoveSelected: boolean;
  canExplainPosition: boolean;
  lastResolvedSan: string | undefined;
  lastResolvedPly: number | undefined;
  lastResolvedPath: string | undefined;
  lastResolvedLineKey: string | undefined;
  lastWarmupError: unknown;
  lastBadgeState: TabBadgeState | null;
  lastBadgeTabId: number | null;
  currentMoveCtx: MoveContext | null;
  /** The mistake that Practice explains while its board shows the position before it. */
  shownMistake: MoveContext | null;
  currentEvalBefore: EngineEval | null;
  currentEvalAfter: EngineEval | null;
  currentVerdictResult: MoveVerdictResult | null;
  currentFormattedPvs: FormattedPvLine[];
  lastHoveredTokenEl: HTMLElement | null;
  lastExplanation: ExplanationRecord | null;
  currentVote: 'up' | 'down' | null;
  hardwareProbeSettled: boolean;
  lastExecutedCommandId: string | null;
  isProbingDownload: boolean;
  webGpuRowShownInModalSession: boolean;
  warmupPromise: Promise<void> | null;
  warmupUnavailable: boolean;
  isWarmingModel: boolean;
}

/** Not cleared by resetSession: a late answer compares its number with generationEpoch. */
interface RunState {
  blockedSites: ChessSite[];
  generationEpoch: number;
  cacheRestoreEpoch: number;
  autoExplainTimer: ReturnType<typeof setTimeout> | null;
}

const freshSession = (): SessionState => ({
  modelRunnerModulePromise: null,
  modelRunnerInstance: null,
  promptBuilderModulePromise: null,
  inFlightCacheCheck: null,
  lastKnownModelCached: false,
  modelMissing: false,
  hasLongerText: true,
  hasOldModel: false,
  lastModelAdvice: '',
  isStartingModel: false,
  currentSettings: { ...DEFAULT_SETTINGS },
  currentPageState: null,
  heldPageState: null,
  settingsReady: false,
  isGenerating: false,
  isPracticing: false,
  expectsClick: false,
  isDownloadingModel: false,
  isReloadingRuntime: false,
  isSavingRating: false,
  releaseDownloadWakeLock: null,
  lastStateUpdatedAt: 0,
  pendingExplainCommand: null,
  generationAbortController: null,
  activeTabId: null,
  currentWindowId: null,
  lastHardwareSupport: null,
  hasMoveSelected: false,
  canExplainPosition: false,
  lastResolvedSan: undefined,
  lastResolvedPly: undefined,
  lastResolvedPath: undefined,
  lastResolvedLineKey: undefined,
  lastWarmupError: null,
  lastBadgeState: null,
  lastBadgeTabId: null,
  currentMoveCtx: null,
  shownMistake: null,
  currentEvalBefore: null,
  currentEvalAfter: null,
  currentVerdictResult: null,
  currentFormattedPvs: [],
  lastHoveredTokenEl: null,
  lastExplanation: null,
  currentVote: null,
  hardwareProbeSettled: false,
  lastExecutedCommandId: null,
  isProbingDownload: false,
  webGpuRowShownInModalSession: false,
  warmupPromise: null,
  warmupUnavailable: false,
  isWarmingModel: false,
});

export const panel: SessionState & RunState = {
  ...freshSession(),
  blockedSites: [],
  generationEpoch: 0,
  cacheRestoreEpoch: 0,
  autoExplainTimer: null,
};

export function resetSession(): void {
  Object.assign(panel, freshSession());
}
