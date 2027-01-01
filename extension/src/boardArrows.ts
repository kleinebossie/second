/** Shows arrows and squares on the board of the page: with the board's own marks where it has them, or else with an overlay. */

import { findBoardHost } from './boardFrame.js';
import { clearBoardHighlight as clearOverlay, destroyBoardOverlay, normalizeSquare, refitBoardHighlight, renderBoardHighlight as renderOverlay } from './boardOverlay.js';
import { type BoardMarks, BRIDGE_MARK_TYPE, targetOrigin } from './bridgeMessages.js';
import type { BoardArrowColor, BoardHighlightPayload } from './types.js';

/** On chess.com, as in the panel. */
const MARK_COLORS: Record<BoardArrowColor, string> = { gold: '#e5c07b', emerald: '#34d399', coral: '#f87171', slate: '#a2a3ab' };
const SQUARE_OPACITY = 0.55;
const ARROW_OPACITY = 0.82;

let payload: BoardHighlightPayload | null = null;
/** Undefined until the page reported its board. */
let canMark: boolean | undefined;
let hasMarks = false;

const colorOf = (color: BoardArrowColor | undefined): string => MARK_COLORS[color ?? 'gold'] ?? MARK_COLORS.gold;
const withOpacity = (hex: string, opacity: number): string => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')},${opacity})`;

function toMarks({ arrows = [], squares = [] }: BoardHighlightPayload): BoardMarks {
  const marks: BoardMarks = { arrows: [], squares: [] };
  for (const arrow of arrows) {
    const [from, to] = [normalizeSquare(arrow.from), normalizeSquare(arrow.to)];
    if (from && to && from !== to) marks.arrows.push({ from, to, color: withOpacity(colorOf(arrow.color), arrow.opacity ?? ARROW_OPACITY) });
  }
  for (const { square, color } of squares) {
    const name = normalizeSquare(square);
    if (name) marks.squares.push({ square: name, color: withOpacity(colorOf(color), 1), opacity: SQUARE_OPACITY });
  }
  return marks;
}

function sendMarks(marks: BoardMarks): void {
  hasMarks = marks.arrows.length + marks.squares.length > 0;
  window.postMessage({ type: BRIDGE_MARK_TYPE, marks }, targetOrigin(window));
}

function show(): boolean {
  if (!payload) return true;
  if (canMark) {
    clearOverlay();
    sendMarks(toMarks(payload));
    return true;
  }
  // In a board that is one picture, nothing tells where its squares are. No arrow is better than one on another square
  if (findBoardHost()?.querySelector(':scope > canvas')) return false;
  return renderOverlay(payload);
}

export function renderBoardHighlight(next: BoardHighlightPayload): boolean {
  if (!next?.arrows?.length && !next?.squares?.length) {
    clearBoardHighlight();
    return true;
  }
  payload = next;
  return show();
}

export function clearBoardHighlight(): void {
  payload = null;
  clearOverlay();
  if (hasMarks) sendMarks({ arrows: [], squares: [] });
}

export const hasActiveBoardHighlight = (): boolean => payload !== null;

/** The page reported its board: it turned, or only now says that it can draw marks. */
export function updateBoard(next: { canMark: boolean | undefined; hasTurned: boolean }): void {
  const hasChanged = canMark !== next.canMark;
  canMark = next.canMark;
  if (hasChanged) show();
  else if (next.hasTurned && !canMark) refitBoardHighlight();
}

export function destroyBoardArrows(): void {
  clearBoardHighlight();
  destroyBoardOverlay();
}
