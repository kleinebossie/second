/** Talks to the chess page: arrows, highlights, moves and the toolbar badge. */

import { findMoveInText, type TextMove } from '../core/moveInText.js';
import type { BoardArrow, BoardHighlightPayload, EngineEval, NavigateMoveDirection, TabBadgeState } from '../types.js';
import { extractSanFromMoveToken } from './highlighter.js';
import { ui } from './elements.js';
import { hidePreview, hidePreviewWithText, showPreview, showTerm } from './linePreview.js';
import { panel } from './state.js';
import { isUnsupportedVariant, parseUciToEndpoints } from './helpers.js';

// Settings Modal Elements
function sendMessageToActiveTab(message: Record<string, unknown>): void {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage || panel.activeTabId === null) return;
  try {
    chrome.tabs.sendMessage(panel.activeTabId, message, () => {
      // Touch lastError to prevent unchecked runtime.lastError warnings
      void chrome.runtime?.lastError;
    });
  } catch {
    // ignore unreachable tab
  }
}

export function highlightBoard(payload: BoardHighlightPayload): void {
  if (
    !panel.currentSettings.showBoardArrows ||
    !panel.currentPageState?.isAllowed ||
    isUnsupportedVariant(panel.currentPageState.variant)
  ) {
    return;
  }
  sendMessageToActiveTab({ type: 'HIGHLIGHT_BOARD', payload });
}

export function clearBoardHighlight(): void {
  sendMessageToActiveTab({ type: 'CLEAR_BOARD_HIGHLIGHT' });
}

/** Follows another tab, and first removes the arrows from the board in the tab that it leaves. */
export function followTab(tabId: number | null): void {
  if (panel.activeTabId !== null && tabId !== panel.activeTabId) clearBoardHighlight();
  panel.activeTabId = tabId;
}

export function navigateBoardMove(direction: NavigateMoveDirection, ply?: number): void {
  if (!panel.currentPageState?.isAllowed) return;
  sendMessageToActiveTab({ type: 'NAVIGATE_MOVE', direction, ply });
}

export function notifyTabBadge(state: TabBadgeState): void {
  if (panel.activeTabId === null) return;
  if (state === panel.lastBadgeState && panel.activeTabId === panel.lastBadgeTabId) return;
  panel.lastBadgeState = state;
  panel.lastBadgeTabId = panel.activeTabId;
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    chrome.runtime.sendMessage(
      { type: 'UPDATE_TAB_BADGE', tabId: panel.activeTabId, state },
      () => {
        void chrome.runtime?.lastError;
      }
    );
  } catch {
    // ignore
  }
}

function buildDefaultBoardArrows(): BoardArrow[] {
  const arrows: BoardArrow[] = [];
  const bestLine = panel.currentFormattedPvs[0];
  const playedEndpoints = parseUciToEndpoints(panel.currentMoveCtx?.moveUci);

  if (bestLine && bestLine.from && bestLine.to) {
    arrows.push({ from: bestLine.from, to: bestLine.to, color: 'emerald', opacity: 0.9 });
  }

  if (playedEndpoints) {
    const sameAsBest =
      bestLine &&
      bestLine.from === playedEndpoints.from &&
      bestLine.to === playedEndpoints.to;
    if (!sameAsBest) {
      const tone = panel.currentVerdictResult?.tone;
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

export function applyDefaultBoardArrows(): void {
  if (panel.isPracticing) return;
  if (
    !panel.currentSettings.showBoardArrows ||
    !panel.currentPageState?.isAllowed ||
    isUnsupportedVariant(panel.currentPageState.variant)
  ) {
    clearBoardHighlight();
    return;
  }
  // Stockfish keeps searching while someone points at a move in the text. That arrow stays until they leave the move
  if (panel.lastHoveredTokenEl?.isConnected && panel.lastHoveredTokenEl.classList.contains('is-hovered')) return;
  const arrows = buildDefaultBoardArrows();
  if (arrows.length > 0) {
    highlightBoard({ arrows });
  } else {
    clearBoardHighlight();
  }
}

function findMove(moveEl: HTMLElement, san: string): TextMove | null {
  const { currentMoveCtx: moveCtx, currentEvalBefore: before, currentEvalAfter: after } = panel;
  if (!moveCtx) return null;
  const range = document.createRange();
  range.setStart(moveEl.parentElement!, 0);
  range.setEndBefore(moveEl);
  const linesOf = (scores: EngineEval | null) => (scores?.pvs ?? []).map(({ moves }) => moves);
  return findMoveInText({ ...moveCtx, linesBefore: linesOf(before), linesAfter: linesOf(after) }, san, range.toString(), moveEl.dataset.movePhase === 'after');
}

function handleCommentaryTokenHover(target: HTMLElement | null): void {
  const termEl = target?.closest<HTMLElement>('.tok-term');
  if (termEl) {
    showTerm(termEl);
    return;
  }
  if (!target || !panel.currentMoveCtx) return;

  const moveEl = target.closest<HTMLElement>('.tok-move[data-move]');
  if (moveEl) {
    if (moveEl === panel.lastHoveredTokenEl) return;
    panel.lastHoveredTokenEl = moveEl;
    const san = extractSanFromMoveToken(moveEl.dataset.move || '');
    const found = san ? findMove(moveEl, san) : null;
    if (!found) return;
    moveEl.classList.add('is-hovered');
    if (found.fen) {
      moveEl.dataset.fen = found.fen;
      moveEl.dataset.squares = `${found.from} ${found.to}`;
      showPreview(moveEl);
      return;
    }
    highlightBoard({
      arrows: [{ from: found.from, to: found.to, color: 'gold', opacity: 0.92 }],
      squares: [{ square: found.to, color: 'gold' }],
    });
    return;
  }

  const sqEl = target.closest<HTMLElement>('.tok-square[data-square]');
  if (sqEl) {
    if (sqEl === panel.lastHoveredTokenEl) return;
    panel.lastHoveredTokenEl = sqEl;
    const sq = (sqEl.dataset.square || '').trim().toLowerCase();
    if (/^[a-h][1-8]$/.test(sq)) {
      sqEl.classList.add('is-hovered');
      highlightBoard({ squares: [{ square: sq, color: 'gold' }] });
    }
  }
}

function handleCommentaryTokenLeave(target: HTMLElement | null): void {
  if (!target) return;
  if (target.closest('.tok-term')) {
    hidePreview();
    return;
  }
  const tokenEl = target.closest<HTMLElement>('.tok-move, .tok-square');
  if (!tokenEl) return;
  if (panel.lastHoveredTokenEl === tokenEl) {
    panel.lastHoveredTokenEl = null;
  }
  tokenEl.classList.remove('is-hovered');
  hidePreview();
  applyDefaultBoardArrows();
}

export function listenToBoardHighlights(): void {
  // Best-Move Chip Hover Highlight on Lichess Board
  const highlightBestMoveOnBoard = () => {
    const top = panel.currentFormattedPvs[0];
    if (top?.from && top?.to) {
      highlightBoard({
        arrows: [{ from: top.from, to: top.to, color: 'emerald', opacity: 0.95 }],
        squares: [{ square: top.to, color: 'emerald' }],
      });
    }
  };
  ui.bestMoveChip.addEventListener('mouseenter', highlightBestMoveOnBoard);
  ui.bestMoveChip.addEventListener('focus', highlightBestMoveOnBoard);
  ui.bestMoveChip.addEventListener('click', highlightBestMoveOnBoard);
  ui.bestMoveChip.addEventListener('mouseleave', () => applyDefaultBoardArrows());
  ui.bestMoveChip.addEventListener('blur', () => applyDefaultBoardArrows());

  // Interactive Commentary Tokens (Hover & Focus -> Live Lichess Board Arrows)
  hidePreviewWithText(ui.outputText);
  ui.outputText.addEventListener('mouseover', (e) => {
    handleCommentaryTokenHover(e.target as HTMLElement | null);
  });
  ui.outputText.addEventListener('mouseout', (e) => {
    handleCommentaryTokenLeave(e.target as HTMLElement | null);
  });
  ui.outputText.addEventListener('focusin', (e) => {
    handleCommentaryTokenHover(e.target as HTMLElement | null);
  });
  ui.outputText.addEventListener('focusout', (e) => {
    handleCommentaryTokenLeave(e.target as HTMLElement | null);
  });
  ui.outputText.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hidePreview();
  });
}
