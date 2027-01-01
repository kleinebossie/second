/**
 * Live SVG Board Overlay for Second Chrome Extension.
 *
 * Renders crisp, pointer-events-none arrows and square highlights directly
 * over Lichess's Chessground board (`.cg-wrap` / `cg-container`) or chess.com's
 * `<wc-chess-board>`, using a normalized `0 0 8 8` SVG coordinate system. The overlay lies exactly
 * on the squares that `boardFrame.ts` measures, and follows them when the board turns or changes size.
 */

import { type BoardFrame, findBoardHost, measureBoard } from './boardFrame.js';
import type {
  BoardArrow,
  BoardArrowColor,
  BoardHighlightPayload,
  BoardSquareHighlight,
} from './types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const OVERLAY_ELEMENT_ID = 'second-board-overlay';

/** The colors and the transparency of the arrows that people draw on Lichess. They stand out on all of its boards. */
export const BOARD_OVERLAY_COLORS: Record<BoardArrowColor, string> = {
  gold: '#e68f00',
  emerald: '#15781b',
  coral: '#882020',
  slate: '#4a4a4a',
};
const OPACITY = '0.6';

export interface BoardCoords {
  /** Top-left X in 0..7 board units */
  x: number;
  /** Top-left Y in 0..7 board units */
  y: number;
  /** Center X in 0.5..7.5 board units */
  cx: number;
  /** Center Y in 0.5..7.5 board units */
  cy: number;
}

/**
 * Normalizes and validates an algebraic square (e.g. "E4" -> "e4").
 */
export function normalizeSquare(raw: string | undefined): string | null {
  if (!raw) return null;
  if (raw.length === 2) {
    const f = raw.charCodeAt(0);
    const r = raw.charCodeAt(1);
    if (f >= 97 && f <= 104 && r >= 49 && r <= 56) return raw;
    if (f >= 65 && f <= 72 && r >= 49 && r <= 56) {
      return String.fromCharCode(f + 32, r);
    }
    return null;
  }
  const sq = raw.trim().toLowerCase();
  if (sq.length !== 2) return null;
  const f = sq.charCodeAt(0);
  const r = sq.charCodeAt(1);
  return f >= 97 && f <= 104 && r >= 49 && r <= 56 ? sq : null;
}

function normalizedSquareToBoardCoords(sq: string, isFlipped: boolean): BoardCoords {
  const fileIdx = sq.charCodeAt(0) - 97; // 0..7
  const rankIdx = sq.charCodeAt(1) - 49; // 0..7
  const x = isFlipped ? 7 - fileIdx : fileIdx;
  const y = isFlipped ? rankIdx : 7 - rankIdx;
  return { x, y, cx: x + 0.5, cy: y + 0.5 };
}

/**
 * Converts an algebraic square (a1..h8) into `0..8` SVG coordinates,
 * accounting for White vs Black board orientation.
 */
export function squareToBoardCoords(square: string, isFlipped: boolean): BoardCoords | null {
  const sq = normalizeSquare(square);
  if (!sq) return null;
  return normalizedSquareToBoardCoords(sq, isFlipped);
}

/** Lays the overlay exactly on the squares. Percentages keep it there while the board changes size. */
function placeOverlay(svg: SVGSVGElement, frame: BoardFrame): void {
  const { style } = svg;
  const place = (left: string, top: string, width: string, height: string) => Object.assign(style, { left, top, width, height });
  place('0', '0', '100%', '100%');
  const full = svg.getBoundingClientRect();
  if (!(full.width > 0 && full.height > 0 && frame.width > 0 && frame.height > 0)) return;
  const percent = (part: number, whole: number) => `${((part / whole) * 100).toFixed(4)}%`;
  place(
    percent(frame.left - full.left, full.width),
    percent(frame.top - full.top, full.height),
    percent(frame.width, full.width),
    percent(frame.height, full.height)
  );
}

const num = (value: number): string => value.toFixed(3);

function makeGroup(kind: 'arrow' | 'square', color: BoardArrowColor | undefined, data: Record<string, string>): { group: SVGGElement; hex: string } {
  const colorKey: BoardArrowColor = color && color in BOARD_OVERLAY_COLORS ? color : 'gold';
  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('class', `second-overlay-${kind}`);
  group.setAttribute('opacity', OPACITY);
  for (const [name, value] of Object.entries({ ...data, color: colorKey })) group.setAttribute(`data-${name}`, value);
  return { group, hex: BOARD_OVERLAY_COLORS[colorKey] };
}

/** The sizes of the arrows and circles that people draw on Lichess, in squares. */
const LINE = 10 / 64;
const CIRCLE_LINE = 4 / 64;
/** The line stops this far before the center of the square. With more arrows to that square, their heads need more room. */
const MARGIN = 10 / 64;
const SHARED_MARGIN = 20 / 64;
/** Of the head, in widths of the line: from its base to the end of the line, from there to the tip, and half its width. */
const HEAD = { back: 2.05 * LINE, tip: 0.95 * LINE, half: 2 * LINE };

function renderSquare(sq: string, color: BoardArrowColor | undefined, isFlipped: boolean): SVGGElement {
  const { cx, cy } = normalizedSquareToBoardCoords(sq, isFlipped);
  const { group, hex } = makeGroup('square', color, { square: sq });
  const circle = document.createElementNS(SVG_NS, 'circle');
  for (const [name, value] of Object.entries({ cx, cy, r: 0.5 - CIRCLE_LINE / 2, fill: 'none', stroke: hex, 'stroke-width': CIRCLE_LINE })) circle.setAttribute(name, String(value));
  group.appendChild(circle);
  return group;
}

/** One shape for the line and the head: two transparent shapes would show where they overlap. */
function renderArrow(fromSq: string, toSq: string, color: BoardArrowColor | undefined, isFlipped: boolean, isShared: boolean): SVGGElement {
  if (fromSq === toSq) return renderSquare(fromSq, color, isFlipped);
  const from = normalizedSquareToBoardCoords(fromSq, isFlipped);
  const to = normalizedSquareToBoardCoords(toSq, isFlipped);
  const length = Math.hypot(to.cx - from.cx, to.cy - from.cy);
  const [ux, uy] = [(to.cx - from.cx) / length, (to.cy - from.cy) / length];
  const end = length - (isShared ? SHARED_MARGIN : MARGIN);
  /** A point so far along the arrow, and so far to its side. */
  const at = (along: number, side = 0) => [num(from.cx + ux * along - uy * side), num(from.cy + uy * along + ux * side)];
  const [half, neck, tip] = [LINE / 2, end - HEAD.back, end + HEAD.tip];
  const points = [at(0, half), at(neck, half), at(neck, HEAD.half), at(tip), at(neck, -HEAD.half), at(neck, -half), at(0, -half)].map((point) => point.join(' '));

  const { group, hex } = makeGroup('arrow', color, { from: fromSq, to: toSq });
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('class', 'second-overlay-arrow-path');
  path.setAttribute('d', `M ${points.join(' L ')} A ${num(half)} ${num(half)} 0 0 0 ${points[0]} Z`);
  path.setAttribute('fill', hex);
  const [[tailX, tailY], [tipX, tipY]] = [at(0), at(tip)];
  for (const [name, value] of Object.entries({ 'tail-x': tailX, 'tail-y': tailY, 'tip-x': tipX, 'tip-y': tipY })) path.setAttribute(`data-${name}`, value);
  group.appendChild(path);
  return group;
}

function payloadsEqual(
  a: BoardHighlightPayload | null,
  arrows: BoardArrow[],
  squares: BoardSquareHighlight[]
): boolean {
  if (!a) return false;
  const aArrows = a.arrows ?? [];
  const aSquares = a.squares ?? [];
  if (aArrows.length !== arrows.length || aSquares.length !== squares.length) return false;
  for (let i = 0; i < arrows.length; i++) {
    const x = aArrows[i];
    const y = arrows[i];
    if (x.from !== y.from || x.to !== y.to || x.color !== y.color || x.opacity !== y.opacity) {
      return false;
    }
  }
  for (let i = 0; i < squares.length; i++) {
    const x = aSquares[i];
    const y = squares[i];
    if (x.square !== y.square || x.color !== y.color) {
      return false;
    }
  }
  return true;
}

/** Longer than the pieces take to slide to their squares. */
const SETTLE_MS = 350;

class BoardOverlayController {
  private svgEl: SVGSVGElement | null = null;
  private hostEl: HTMLElement | null = null;
  private hostMutatedPosition = false;
  private currentPayload: BoardHighlightPayload | null = null;
  private boardObserver: MutationObserver | null = null;
  private sizeObserver: ResizeObserver | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  private lastFlipped: boolean | null = null;

  private ensureOverlay(host: HTMLElement): SVGSVGElement {
    if (this.svgEl && this.svgEl.isConnected && this.hostEl === host) {
      if (!this.boardObserver) {
        this.attachObservers(host);
      }
      return this.svgEl;
    }

    // Remove any stale overlay attached to a previous board container and restore its position if mutated
    this.detachObservers();
    if (this.svgEl && this.svgEl.parentNode) {
      this.svgEl.parentNode.removeChild(this.svgEl);
    }
    if (this.hostEl && this.hostEl !== host && this.hostMutatedPosition) {
      this.hostEl.style.position = '';
      this.hostMutatedPosition = false;
    }
    const existing = host.querySelector<SVGSVGElement>(`#${OVERLAY_ELEMENT_ID}`);
    if (existing) {
      existing.remove();
    }

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('id', OVERLAY_ELEMENT_ID);
    svg.setAttribute('class', 'second-board-overlay');
    svg.setAttribute('viewBox', '0 0 8 8');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.position = 'absolute';
    svg.style.margin = '0';
    svg.style.pointerEvents = 'none';
    svg.style.zIndex = '5';
    svg.style.overflow = 'visible';

    // Ensure host establishes a positioning context without breaking Chessground
    this.hostMutatedPosition = false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const pos = window.getComputedStyle(host).position;
      if (!pos || pos === 'static') {
        host.style.position = 'relative';
        this.hostMutatedPosition = true;
      }
    }

    host.appendChild(svg);
    this.svgEl = svg;
    this.hostEl = host;
    this.attachObservers(host);
    return svg;
  }

  private attachObservers(host: HTMLElement): void {
    this.detachObservers();

    const wrap = host.closest('.cg-wrap') || host;
    const isChesscom = host.tagName === 'WC-CHESS-BOARD';
    if (typeof MutationObserver === 'undefined') return;
    this.boardObserver = new MutationObserver((changes) => {
      if (changes.every(({ target }) => this.svgEl?.contains(target))) return;
      // Chessground's redrawAll() replaces the container and takes the overlay with it
      const removed = !this.svgEl?.isConnected;
      if (removed && host.isConnected && document.getElementById(OVERLAY_ELEMENT_ID)) {
        // A newer copy of this script (after an extension update) took over the board. Drawing
        // again would remove its arrows, and the two copies would replace each other forever.
        this.clear();
        return;
      }
      if (removed && this.currentPayload) this.render(this.currentPayload);
      else this.follow();
    });
    // On Chess.com the pieces say where the board is, so a change of any of them counts
    this.boardObserver.observe(wrap, { attributes: true, attributeFilter: ['class'], childList: true, subtree: isChesscom });
    if (typeof ResizeObserver === 'undefined') return;
    this.sizeObserver = new ResizeObserver(() => this.follow());
    this.sizeObserver.observe(host);
  }

  private detachObservers(): void {
    this.boardObserver?.disconnect();
    this.boardObserver = null;
    this.sizeObserver?.disconnect();
    this.sizeObserver = null;
    clearTimeout(this.settleTimer);
  }

  /** The board turned, moved or changed size. Pieces can still slide for a moment, so look again after that. */
  public follow(): void {
    this.fit();
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.fit(), SETTLE_MS);
  }

  private fit(): void {
    if (!this.currentPayload || !this.svgEl || !this.hostEl?.isConnected) return;
    const frame = measureBoard(this.hostEl);
    placeOverlay(this.svgEl, frame);
    if (frame.isFlipped !== this.lastFlipped) this.render(this.currentPayload);
  }

  public render(payload: BoardHighlightPayload): boolean {
    if (typeof document === 'undefined') return false;

    const arrows = payload?.arrows ?? [];
    const squares = payload?.squares ?? [];
    if (arrows.length === 0 && squares.length === 0) {
      this.clear();
      return true;
    }

    const host =
      this.hostEl && this.hostEl.isConnected ? this.hostEl : findBoardHost();
    if (!host) return false;

    const svg = this.ensureOverlay(host);
    const frame = measureBoard(host);
    const flipped = frame.isFlipped;
    svg.style.display = 'block';
    placeOverlay(svg, frame);

    // Skip DOM rebuild when identical arrows, squares, and board orientation are already displayed
    if (
      this.lastFlipped === flipped &&
      svg.childNodes.length > 0 &&
      payloadsEqual(this.currentPayload, arrows, squares)
    ) {
      return true;
    }

    this.lastFlipped = flipped;
    this.currentPayload = {
      arrows: arrows.map((a) => ({ ...a })),
      squares: squares.map((s) => ({ ...s })),
    };

    const fragment = document.createDocumentFragment();

    for (const { square, color } of squares) {
      const sq = normalizeSquare(square);
      if (sq) fragment.appendChild(renderSquare(sq, color, flipped));
    }

    const moves = arrows.map((arrow) => ({ ...arrow, from: normalizeSquare(arrow.from), to: normalizeSquare(arrow.to) }));
    const drawn: { el: SVGGElement; from: string; length: number }[] = [];
    for (const { from, to, color } of moves) {
      if (!from || !to) continue;
      const isShared = moves.some((other) => other.to === to && other.from !== from);
      const el = renderArrow(from, to, color, flipped, isShared);
      const [a, b] = [from, to].map((sq) => normalizedSquareToBoardCoords(sq, flipped));
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      // From one square the shorter arrow goes on top: a longer one along the same line would hide it
      const shorter = drawn.find((other) => other.from === from && other.length < length);
      fragment.insertBefore(el, shorter?.el ?? null);
      drawn.push({ el, from, length });
    }

    svg.replaceChildren(fragment);
    return true;
  }

  public clear(): void {
    this.currentPayload = null;
    this.detachObservers();
    if (this.svgEl) {
      if (this.svgEl.childNodes.length > 0) {
        this.svgEl.replaceChildren();
      }
      if (this.svgEl.style.display !== 'none') {
        this.svgEl.style.display = 'none';
      }
    }
  }

  public destroy(): void {
    this.clear();
    if (this.svgEl && this.svgEl.parentNode) {
      this.svgEl.parentNode.removeChild(this.svgEl);
    }
    if (this.hostEl && this.hostMutatedPosition) {
      this.hostEl.style.position = '';
    }
    this.hostMutatedPosition = false;
    this.svgEl = null;
    this.hostEl = null;
    this.lastFlipped = null;
  }

  public hasActiveHighlight(): boolean {
    return this.currentPayload !== null;
  }
}

const defaultOverlayController = new BoardOverlayController();

export function renderBoardHighlight(payload: BoardHighlightPayload): boolean {
  return defaultOverlayController.render(payload);
}

export function clearBoardHighlight(): void {
  defaultOverlayController.clear();
}

/** For a board that turned without a change that the overlay can see itself. */
export function refitBoardHighlight(): void {
  defaultOverlayController.follow();
}

export function destroyBoardOverlay(): void {
  defaultOverlayController.destroy();
}

export function hasActiveBoardHighlight(): boolean {
  return defaultOverlayController.hasActiveHighlight();
}
