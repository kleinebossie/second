/** Draws the parts of the panel: banners, buttons, status, engine strip and commentary. */

import {
  classifyMoveVerdict,
  collectLegalPawnPushes,
  evalToWhiteWinChance,
  formatEngineScore,
  formatMultiPvLines,
  formatShortLine,
  wasLostAnyway,
} from '../core/analysisInsights.js';
import { formatLine } from '../core/gameReview.js';
import { findMoveReason, type MoveReason, wasOnlyBestGood } from '../core/moveReason.js';
import type { Verdict } from '../core/promptBuilder.js';
import type { MoveContext } from '../core/moveResolution.js';
import type { EngineEval } from '../types.js';
import {
  escapeHtml,
  formatCommentaryHtml,
  formatMoveWithNumber,
  formatParagraphInnerHtml,
  type HighlightOptions,
  plyFromFen,
} from './highlighter.js';
import { ui } from './elements.js';
import { formatLineHtml } from './linePreview.js';
import { panel } from './state.js';
import { buildEngineBrief, sideToMoveLabel } from './engineBrief.js';
import { formatVariantLabel, isFairPlayLock, isUnsupportedVariant, makePreEvalKey } from './helpers.js';

let settingsFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

/** Title of the reading area: the move, or the position with the side to move. Without one, the text below says what to do. */
export function setMoveTitle(move?: string, positionFen?: string): void {
  ui.selectedMovePill.textContent = move ?? (positionFen ? `Position, ${sideToMoveLabel(positionFen)}` : '');
  ui.selectedMovePill.classList.toggle('is-position', !move && Boolean(positionFen));
  ui.selectedMovePill.classList.toggle('is-empty', !move && !positionFen);
}

export function setHeaderVerdict(verdict?: Verdict | string | null): void {
  if (!verdict) {
    ui.selectedMoveVerdict.style.display = 'none';
    ui.selectedMoveVerdict.textContent = '';
    ui.selectedMoveVerdict.className = 'verdict-label';
    return;
  }

  // Nothing is "Good" about a move in a position that no move can save
  const known = panel.currentVerdictResult;
  const label = verdict === 'Good' && known?.verdict === 'Good' && wasLostAnyway(known.winChanceBefore, known.winChanceAfter) ? 'Lost position' : verdict;
  ui.selectedMoveVerdict.style.display = 'inline-block';
  ui.selectedMoveVerdict.textContent = label;
  const slug = label.toLowerCase().replace(/\s+/g, '-');
  ui.selectedMoveVerdict.className = `verdict-label verdict-${slug}`;
}

export function syncShellBannerClasses(): void {
  const hasLock = ui.lockBanner.style.display !== 'none';
  const hasVariant = ui.variantBanner.style.display !== 'none';
  const hasModel = ui.modelBanner.style.display !== 'none';
  ui.appShell.classList.toggle('is-locked', hasLock);
  ui.appShell.classList.toggle('is-unsupported', hasVariant);
  ui.appShell.classList.toggle('is-downloading', panel.isDownloadingModel);
  ui.appShell.classList.toggle('has-banner', hasLock || hasVariant || hasModel);
}

export function setDockMode(active: boolean): void {
  if (active) {
    ui.ratingsBar.classList.remove('is-idle');
    ui.readingRoom.classList.remove('is-idle');
  } else {
    ui.ratingsBar.classList.add('is-idle');
    ui.readingRoom.classList.add('is-idle');
  }
  ui.btnRegenerate.disabled = !active || panel.isGenerating || !panel.currentPageState?.isAllowed;
  const copyDisabled = !active || !panel.lastExplanation?.text;
  ui.btnCopyCommentary.disabled = copyDisabled;
  if (ui.btnCopyMenu) ui.btnCopyMenu.disabled = copyDisabled;
  if (copyDisabled) closeCopyFormatMenu();
}

export function setRatingVoteState(vote: 'up' | 'down' | null, enabled: boolean): void {
  ui.btnRateUp.disabled = !enabled;
  ui.btnRateDown.disabled = !enabled;

  if (vote === 'up') {
    ui.btnRateUp.className = 'btn-thumb up active-up';
    ui.btnRateUp.setAttribute('aria-pressed', 'true');
    ui.btnRateDown.className = 'btn-thumb down';
    ui.btnRateDown.setAttribute('aria-pressed', 'false');
  } else if (vote === 'down') {
    ui.btnRateDown.className = 'btn-thumb down active-down';
    ui.btnRateDown.setAttribute('aria-pressed', 'true');
    ui.btnRateUp.className = 'btn-thumb up';
    ui.btnRateUp.setAttribute('aria-pressed', 'false');
  } else {
    ui.btnRateUp.className = 'btn-thumb up';
    ui.btnRateUp.setAttribute('aria-pressed', 'false');
    ui.btnRateDown.className = 'btn-thumb down';
    ui.btnRateDown.setAttribute('aria-pressed', 'false');
  }
}

/** Adds the key to a tooltip, unless the user turned the shortcuts off. */
export const withShortcut = (title: string, key: string): string =>
  panel.currentSettings.singleKeyShortcuts === false ? title : `${title} (${key})`;

export function setLongerButtonState(mode: 'idle' | 'ready' | 'longer-complete'): void {
  ui.btnMoreDetail.style.display = mode === 'ready' && !panel.hasLongerText ? 'none' : '';
  if (mode === 'idle') {
    ui.btnMoreDetail.disabled = true;
    ui.btnMoreDetail.textContent = 'Longer';
    ui.btnMoreDetail.title = withShortcut('Generate a longer explanation for this move', 'L');
    ui.btnMoreDetail.classList.remove('active-mode');
  } else if (mode === 'ready') {
    ui.btnMoreDetail.disabled = panel.isGenerating || panel.isReloadingRuntime || !panel.currentPageState?.isAllowed;
    ui.btnMoreDetail.textContent = 'Longer';
    ui.btnMoreDetail.title = withShortcut('Generate a longer explanation for this move', 'L');
    ui.btnMoreDetail.classList.remove('active-mode');
  } else {
    ui.btnMoreDetail.disabled = panel.isGenerating || panel.isReloadingRuntime || !panel.currentPageState?.isAllowed;
    ui.btnMoreDetail.textContent = 'Shorter';
    ui.btnMoreDetail.title = withShortcut('Switch to a shorter explanation for this move', 'L');
    ui.btnMoreDetail.classList.remove('active-mode');
  }
}

function setExplainButtonLabel(label: string): void {
  const span = ui.btnExplainMove.querySelector('span');
  if (span) {
    span.textContent = label;
  } else {
    ui.btnExplainMove.textContent = label;
  }
}

export function setExportButtonCount(count?: number): void {
  const span = ui.btnExportRatings.querySelector('span');
  const label =
    typeof count === 'number' && count > 0
      ? `Export ratings (${count})`
      : 'Export ratings';
  if (span) {
    span.textContent = label;
  } else {
    ui.btnExportRatings.textContent = label;
  }
  ui.btnDeleteRatings.style.display = count ? '' : 'none';
  ui.btnDeleteRatings.querySelector('span')!.textContent = 'Delete ratings';
}

/** The first click asks, the second one deletes. */
export function deleteInTwoClicks(button: HTMLButtonElement, what: string, remove: () => Promise<void>): void {
  const label = button.querySelector('span')!;
  const confirm = 'Delete them? Click again';
  button.addEventListener('click', async () => {
    if (label.textContent !== confirm) {
      label.textContent = confirm;
      // Not every browser does this on a click, and leaving the button takes the question back
      button.focus();
      return;
    }
    try {
      await remove();
      showSettingsToast(`${what[0].toUpperCase()}${what.slice(1)} deleted.`);
    } catch {
      showSettingsToast(`Could not delete the ${what}.`, true);
    }
  });
  button.addEventListener('blur', () => {
    label.textContent = `Delete ${what}`;
  });
}

export function showSettingsToast(message: string, isError = false): void {
  if (settingsFeedbackTimer !== null) {
    clearTimeout(settingsFeedbackTimer);
    settingsFeedbackTimer = null;
  }
  ui.settingsFeedback.textContent = message;
  ui.settingsFeedback.classList.toggle('is-error', isError);
  if (!isError && message) {
    settingsFeedbackTimer = setTimeout(() => {
      settingsFeedbackTimer = null;
      if (ui.settingsFeedback.textContent === message) {
        ui.settingsFeedback.textContent = '';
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

export function setStatusIndicator(text: string, tone: StatusTone = 'idle'): void {
  // Busy steps change quickly. They stay visible but are not read out one by one.
  ui.statusIndicator.setAttribute('aria-live', tone === 'busy' ? 'off' : 'polite');
  if (ui.statusIndicator.textContent !== text) ui.statusIndicator.textContent = text;
  ui.statusIndicator.dataset.tone = tone;
}

/** Sends one message to screen readers. The commentary area itself is not a live region. */
export function announce(message: string): void {
  ui.srAnnouncer.textContent = message;
}

/** Shows the status that matches the current state when no explanation is running. */
export function setRestingStatus(): void {
  if (!panel.currentPageState?.isAllowed) {
    const fairPlay = !panel.currentPageState || isFairPlayLock(panel.currentPageState.pageType);
    setStatusIndicator(fairPlay ? 'Locked' : 'Off', fairPlay ? 'locked' : 'idle');
  } else if (panel.isDownloadingModel) {
    setStatusIndicator(panel.isStartingModel ? 'Starting model' : 'Downloading', 'busy');
  } else if (panel.isWarmingModel) {
    setStatusIndicator('Loading model', 'busy');
  } else if (isUnsupportedVariant(panel.currentPageState.variant)) {
    setStatusIndicator('Unsupported', 'idle');
  } else if (!panel.hasMoveSelected && !panel.canExplainPosition) {
    setStatusIndicator('Select a move', 'idle');
  } else if (isWaitingForDownload()) {
    setStatusIndicator('No model', 'idle');
  } else {
    setStatusIndicator('Ready', 'ready');
  }
}

/** For people who are new here. The download card repeats it. */
export const CLOUD_NOTE = 'Second also looks up position scores in Lichess Cloud Eval. A switch in Settings turns that off.';

function formatPlaceholderHtml(message: string): string {
  const match = message.match(/^Explain (.+) \(E\)\.$/);
  if (match) {
    return `Explain <code class="welcome-move-code">${escapeHtml(match[1])}</code> with <kbd class="kbd-hint">E</kbd>`;
  }
  return escapeHtml(message);
}

export function renderPlaceholder(
  message: string,
  variant: 'welcome' | 'notice' = 'welcome'
): void {
  ui.outputText.setAttribute('aria-busy', 'false');
  if (variant === 'notice') {
    ui.outputText.innerHTML = `<div class="commentary-notice"><p class="commentary-placeholder">${escapeHtml(message)}</p></div>`;
    return;
  }
  ui.outputText.innerHTML = `<div class="welcome-card">
    <div class="welcome-emblem" aria-hidden="true">${BRAND_EMBLEM_SVG}</div>
    <p class="commentary-placeholder">${formatPlaceholderHtml(message)}</p>
    ${panel.modelMissing && !panel.wantsModel ? `<p class="welcome-note">${CLOUD_NOTE}</p>` : ''}
  </div>`;
}

/** The user asked for this text, but only the model can write it, and it is not here yet. */
const isWaitingForDownload = (): boolean =>
  (panel.modelMissing || panel.isDownloadingModel) &&
  panel.explainAfterDownloadKey !== null &&
  panel.explainAfterDownloadKey === makePreEvalKey(panel.currentMoveCtx);

/** Fills the reading area when there is no explanation. A text that waits for the download shows the Stockfish result. */
export function renderIdleContent(): void {
  if (panel.lastExplanation || panel.isGenerating) return;
  if (!panel.currentPageState?.isAllowed) {
    renderPlaceholder(getDefaultPlaceholderText(), panel.currentPageState ? 'notice' : 'welcome');
    return;
  }
  if (!isWaitingForDownload() || !panel.currentEngineBrief) {
    renderPlaceholder(getDefaultPlaceholderText(), 'welcome');
    return;
  }
  const options = getHighlightOptionsForMove(panel.currentMoveCtx);
  const next = `<p class="engine-brief-next">${escapeHtml(getModelNextStepText())}</p>`;
  const { summary, detail } = panel.currentEngineBrief;
  ui.outputText.setAttribute('aria-busy', 'false');
  // The reason of a mistake stands above the text, and the badge, score and best move above that
  if (!ui.moveReason.hidden) {
    ui.outputText.innerHTML = `<div class="engine-brief">${next}</div>`;
    return;
  }
  ui.outputText.innerHTML = `<div class="engine-brief">
    <p class="engine-brief-source">From Stockfish</p>
    <p class="commentary-para">${formatParagraphInnerHtml(summary, options)}</p>
    ${detail ? `<p class="commentary-para">${formatParagraphInnerHtml(detail, options)}</p>` : ''}
    ${next}
  </div>`;
}

export function getModelNextStepText(): string {
  const subject = panel.hasMoveSelected ? 'move' : 'position';
  return panel.isDownloadingModel
    ? `Second will explain this ${subject} when the download finishes.`
    : `Download the model above, and Second will explain this ${subject}.`;
}

export function renderLoadingState(stageText: string): void {
  ui.outputText.setAttribute('aria-busy', 'true');
  ui.outputText.innerHTML = `<div class="commentary-loading"><span class="loading-dot" aria-hidden="true"></span><span>${escapeHtml(stageText)}</span></div>`;
}

export function renderErrorState(message: string): void {
  ui.outputText.setAttribute('aria-busy', 'false');
  ui.outputText.innerHTML = `<div class="commentary-error" role="alert">${escapeHtml(message)}</div>`;
}

export function getHighlightOptionsForMove(moveCtx?: MoveContext | null): HighlightOptions {
  const ctx = moveCtx ?? panel.currentMoveCtx;
  if (!ctx?.fenBefore) return { interactive: true };
  const pushes = collectLegalPawnPushes(ctx.fenBefore, ctx.fenAfter, ctx.moveSan);
  return {
    legalPawnMoves: pushes.all,
    legalPawnMovesBefore: pushes.before,
    legalPawnMovesAfter: pushes.after,
    interactive: true,
  };
}

export function renderCommentary(rawText: string, moveCtx?: MoveContext | null): void {
  panel.lastHoveredTokenEl = null;
  if (!rawText || !rawText.trim()) {
    renderIdleContent();
    return;
  }
  ui.outputText.innerHTML = formatCommentaryHtml(rawText, getHighlightOptionsForMove(moveCtx));
}

export function clearEngineIntelligence(): void {
  panel.currentEvalBefore = null;
  panel.currentVerdictResult = null;
  panel.currentFormattedPvs = [];
  panel.currentEngineBrief = null;
  panel.lastHoveredTokenEl = null;
  ui.engineIntelStrip.style.display = 'none';
  ui.readingRoom.classList.remove('has-engine-intel');
  ui.bestMoveChip.style.display = 'none';
  ui.bestMoveSan.textContent = '--';
  ui.moveReason.hidden = true;
}

/** Keeps the evaluation row in place between two moves, so the text below it does not jump. */
export function showPendingEngineStrip(): void {
  ui.engineIntelStrip.style.display = 'flex';
  ui.engineIntelStrip.classList.add('is-score-pending');
  ui.readingRoom.classList.add('has-engine-intel');
  ui.evalScoreBadge.textContent = '\u2026';
  ui.evalScoreBadge.className = 'eval-score-badge';
}

const LINE_PLIES = 3;
/** Also tells a new user what Second does. */
const FIRST_STEP = 'Select a move, then click Explain move to understand it in plain English.';

let reviewedThreat: (moveCtx: MoveContext) => MoveReason | undefined = () => undefined;

/** The review looks for threats. That takes too long while the user waits for a single move. */
export function useReviewedThreats(source: typeof reviewedThreat): void {
  reviewedThreat = source;
}

/** A check or a capture tells more than the better move, which the panel names already. Taking back says nothing, and neither does a reply that the better move allows too. */
function strongReply({ fenBefore, fenAfter, moveUci }: MoveContext, before: EngineEval, after: EngineEval): { text: string; line: string } | null {
  if (!moveUci || !fenAfter) return null;
  const reply = formatShortLine(fenAfter, after, LINE_PLIES);
  const isStrong = reply && (reply.firstSan.endsWith('+') || (reply.firstSan.includes('x') && reply.to !== moveUci.slice(2, 4)));
  if (!isStrong || before.pvs[0]?.moves[1] === reply.firstUci || wasOnlyBestGood(moveUci, before, after, fenBefore.split(' ')[1] === 'w' ? 'white' : 'black')) return null;
  return { text: 'allows', line: formatLine(fenAfter, reply.pvSans) };
}

/** What a mistake costs, with the moves that prove it, or else the line that was better. */
function renderMoveReason(moveCtx: MoveContext, before: EngineEval, after: EngineEval): void {
  const { fenBefore, fenAfter, moveUci: uci } = moveCtx;
  const tone = panel.currentVerdictResult?.tone ?? '';
  const isMistake = ['inaccuracy', 'mistake', 'blunder'].includes(tone);
  const found = isMistake && fenAfter && uci ? (findMoveReason({ fenBefore, fenAfter, uci }, before, after) ?? reviewedThreat(moveCtx)) : null;
  const better = isMistake ? formatShortLine(fenBefore, before, LINE_PLIES) : undefined;
  // A second search can also dislike the move that the first one chose
  const isPlayed = better?.firstUci.toLowerCase() === uci?.toLowerCase();
  const reason = found ?? strongReply(moveCtx, before, after) ?? (better && !isPlayed && { text: 'better', line: formatLine(fenBefore, better.pvSans) });
  ui.moveReason.hidden = !reason;
  if (!reason) return;
  const text = reason.text[0].toUpperCase() + reason.text.slice(1);
  ui.moveReason.innerHTML = reason.line ? `${escapeHtml(text)}: <span>${formatLineHtml(reason.line, [fenBefore, fenAfter])}</span>` : `${escapeHtml(text)}.`;
}

type JudgedMoveListener = (moveCtx: MoveContext, before: EngineEval, after: EngineEval) => void;
let judgedMoveListener: JudgedMoveListener = () => {};

/** Calls the listener with the final scores of each move that the panel judges. */
export function onMoveJudged(listener: JudgedMoveListener): void {
  judgedMoveListener = listener;
}

export function renderEngineIntelligence(
  moveCtx: MoveContext,
  evalBefore: EngineEval | null,
  evalAfter: EngineEval | null,
  options: { isPartial?: boolean } = {}
): void {
  if (!panel.currentPageState?.isAllowed || isUnsupportedVariant(panel.currentPageState.variant)) {
    clearEngineIntelligence();
    return;
  }

  panel.currentEvalBefore = evalBefore;

  const displayEval = evalAfter || evalBefore;
  const displayFen = evalAfter ? moveCtx.fenAfter || moveCtx.fenBefore : moveCtx.fenBefore;
  if (!displayEval || !Array.isArray(displayEval.pvs) || displayEval.pvs.length === 0) {
    ui.engineIntelStrip.style.display = 'none';
    ui.readingRoom.classList.remove('has-engine-intel');
    return;
  }

  try {
    ui.engineIntelStrip.style.display = 'flex';
    ui.readingRoom.classList.add('has-engine-intel');

    // 1. Score badge & slim Monograph eval bar
    const scoreText = formatEngineScore(displayEval, displayFen);
    const whitePct = Math.max(
      3,
      Math.min(97, Math.round(evalToWhiteWinChance(displayEval, displayFen)))
    );
    ui.evalScoreBadge.textContent = scoreText;
    ui.evalScoreBadge.className =
      'eval-score-badge' +
      (whitePct >= 56 ? ' is-white-adv' : whitePct <= 44 ? ' is-black-adv' : '');
    ui.evalBarWhite.style.width = `${whitePct}%`;

    // Until the played move has its own score, do not show the score from before it.
    const isMate = /#$/.test(moveCtx.moveSan || '');
    const isScorePending = Boolean(moveCtx.moveUci && !evalAfter && !isMate);
    if (isMate && !evalAfter) {
      const moverIsWhite = moveCtx.fenBefore.trim().split(/\s+/)[1] !== 'b';
      ui.evalScoreBadge.textContent = '#';
      ui.evalBarWhite.style.width = moverIsWhite ? '97%' : '3%';
    }
    ui.engineIntelStrip.classList.toggle('is-score-pending', isScorePending);
    if (isScorePending) {
      ui.evalScoreBadge.textContent = '\u2026';
      ui.evalScoreBadge.className = 'eval-score-badge';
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
      panel.currentVerdictResult = verdictRes;
      setHeaderVerdict(verdictRes.verdict);
      renderMoveReason(moveCtx, evalBefore, evalAfter);
      judgedMoveListener(moveCtx, evalBefore, evalAfter);
    } else if (!moveCtx.moveUci) {
      panel.currentVerdictResult = null;
    }

    // 3. Best move hint (only shown when a better move exists or in position mode)
    const pvEval = evalBefore || evalAfter;
    const pvFen = evalBefore ? moveCtx.fenBefore : displayFen;
    const lines = pvEval ? formatMultiPvLines(pvFen, pvEval, 1) : [];
    panel.currentFormattedPvs = lines;

    const top = lines[0];
    const playedUci = (moveCtx.moveUci || '').trim().toLowerCase();
    const playedWasBest = Boolean(
      top && playedUci && top.firstUci.toLowerCase() === playedUci
    );
    if (top?.firstSan && !playedWasBest) {
      ui.bestMoveSan.textContent = top.firstSan;
      ui.bestMoveChip.style.display = 'inline-flex';
    } else {
      ui.bestMoveChip.style.display = 'none';
    }

    // 4. Plain-language engine summary, shown while the model is not available
    if (!options.isPartial) {
      panel.currentEngineBrief = buildEngineBrief({
        moveCtx,
        moveLabel: ui.selectedMovePill.textContent || '',
        evalBefore,
        evalAfter,
        verdict: panel.currentVerdictResult,
      });
      if (isWaitingForDownload()) renderIdleContent();
    }
  } catch (err) {
    console.debug('Failed to render engine intelligence:', err);
  }
}

export function syncActionControls(): void {
  const unsupported = isUnsupportedVariant(panel.currentPageState?.variant);
  const allowedAndSupported = Boolean(panel.currentPageState?.isAllowed && !unsupported);

  if (panel.isGenerating) {
    ui.btnExplainMove.disabled = true;
    ui.btnExplainMove.style.display = 'none';
    ui.btnStopGeneration.style.display = 'inline-flex';
    ui.btnStopGeneration.disabled = false;
  } else {
    ui.btnStopGeneration.style.display = 'none';
    ui.btnExplainMove.style.display = '';
    const canRun = allowedAndSupported && !panel.isPracticing && !panel.isDownloadingModel && (panel.hasMoveSelected || panel.canExplainPosition);
    ui.btnExplainMove.disabled = !canRun;
    const explainsPosition = !panel.hasMoveSelected && panel.canExplainPosition;
    setExplainButtonLabel(explainsPosition ? 'Explain position' : 'Explain move');
    ui.btnExplainMove.title = explainsPosition
      ? withShortcut('Explain the position on the board', 'E')
      : withShortcut('Explain the selected move on the board', 'E');
  }

  const lockModelSettings =
    panel.isGenerating || panel.isDownloadingModel || panel.isReloadingRuntime || panel.isProbingDownload;
  if (panel.isReloadingRuntime) {
    ui.btnExplainMove.disabled = true;
    ui.btnMoreDetail.disabled = true;
  } else if (
    panel.lastExplanation &&
    allowedAndSupported &&
    !panel.isGenerating &&
    !panel.isDownloadingModel
  ) {
    ui.btnMoreDetail.disabled = false;
  }
  ui.settingModel.disabled = lockModelSettings;
  if (ui.settingWebGpu) ui.settingWebGpu.disabled = lockModelSettings;
  ui.btnDeleteModel.disabled = lockModelSettings || ui.deleteConfirmRow.style.display !== 'none';
  syncShellBannerClasses();
  ui.btnRegenerate.disabled =
    !panel.lastExplanation || panel.isGenerating || panel.isReloadingRuntime || !allowedAndSupported;
  const copyDisabled = !panel.lastExplanation?.text;
  ui.btnCopyCommentary.disabled = copyDisabled;
  if (ui.btnCopyMenu) ui.btnCopyMenu.disabled = copyDisabled;
  if (copyDisabled) closeCopyFormatMenu();
}

export function getDefaultPlaceholderText(): string {
  if (panel.currentPageState && !panel.currentPageState.isAllowed) {
    if (panel.currentPageState.pageType === 'game') {
      return 'Available after the game ends.';
    }
    return 'Open an analysis board, study, or finished game.';
  }
  if (isUnsupportedVariant(panel.currentPageState?.variant)) {
    return `${formatVariantLabel(panel.currentPageState!.variant!)} not supported. Standard chess and Chess960 only.`;
  }
  if (panel.currentPageState?.isAllowed && !panel.hasMoveSelected) {
    if (panel.canExplainPosition) {
      return 'Select a move, or click Explain position.';
    }
    return panel.modelMissing ? FIRST_STEP : 'Select a move to explain.';
  }
  if (panel.currentPageState?.isAllowed && panel.hasMoveSelected && panel.lastResolvedSan) {
    const move = labelMove(panel.lastResolvedSan, panel.lastResolvedPly, panel.currentMoveCtx);
    return `Explain ${move} (E).`;
  }
  return FIRST_STEP;
}

export function closeCopyFormatMenu(): void {
  if (ui.copyFormatMenu) {
    ui.copyFormatMenu.style.display = 'none';
  }
  if (ui.btnCopyMenu) {
    ui.btnCopyMenu.setAttribute('aria-expanded', 'false');
  }
  ui.readingRoom.classList.remove('has-copy-menu-open');
}

/** Numbers a move by its ply. Custom start positions count from their own move number instead. */
export function labelMove(san?: string, ply?: number, ctx?: MoveContext | null): string {
  const customPly =
    (panel.currentPageState?.initialFen || (ctx && ctx === panel.shownMistake)) && ctx?.moveUci ? plyFromFen(ctx.fenBefore) : undefined;
  return formatMoveWithNumber(san, customPly ?? ply);
}
