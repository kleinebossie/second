/**
 * Live SVG Board Overlay for Second Chrome Extension.
 *
 * Renders crisp, pointer-events-none arrows and square highlights directly
 * over Lichess's Chessground board (`.cg-wrap` / `cg-container`) or chess.com's
 * `<wc-chess-board>`, using a normalized `0 0 8 8` SVG coordinate system. The overlay lies exactly
 * on the squares that `boardFrame.ts` measures, and follows them when the board turns or changes size.
 */

import { type BoardFrame, findBoardCanvas, findBoardHost, measureBoard } from './boardFrame.js';
import type {
  BoardArrow,
  BoardArrowColor,
  BoardHighlightPayload,
  BoardSquareHighlight,
} from './types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const OVERLAY_ELEMENT_ID = 'second-board-overlay';

export const BOARD_OVERLAY_COLORS: Record<BoardArrowColor, string> = {
  gold: '#e5c07b',
  emerald: '#34d399',
  coral: '#f87171',
  slate: '#a2a3ab',
};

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

function renderSquareHighlightNormalized(
  sq: string,
  color: BoardArrowColor | undefined,
  isFlipped: boolean,
  opacityOverride?: number
): SVGGElement {
  const coords = normalizedSquareToBoardCoords(sq, isFlipped);
  const colorKey: BoardArrowColor =
    color && color in BOARD_OVERLAY_COLORS ? color : 'gold';
  const hex = BOARD_OVERLAY_COLORS[colorKey];
  const opacity =
    typeof opacityOverride === 'number' && Number.isFinite(opacityOverride)
      ? Math.max(0.15, Math.min(1, opacityOverride))
      : 0.92;

  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('class', 'second-overlay-square');
  group.setAttribute('data-square', sq);
  group.setAttribute('data-color', colorKey);
  group.setAttribute('opacity', opacity.toFixed(2));

  const xFill = (coords.x + 0.035).toFixed(3);
  const yFill = (coords.y + 0.035).toFixed(3);
  const xRing = (coords.x + 0.055).toFixed(3);
  const yRing = (coords.y + 0.055).toFixed(3);

  // Perimeter-hugging square frame with dark contrast halo; solid ringRect prevents dark-halo color bleed
  const fillRect = document.createElementNS(SVG_NS, 'rect');
  fillRect.setAttribute('x', xFill);
  fillRect.setAttribute('y', yFill);
  fillRect.setAttribute('width', '0.93');
  fillRect.setAttribute('height', '0.93');
  fillRect.setAttribute('rx', '0.11');
  fillRect.setAttribute('fill', hex);
  fillRect.setAttribute('fill-opacity', '0.11');
  fillRect.setAttribute('stroke', 'none');

  const haloRect = document.createElementNS(SVG_NS, 'rect');
  haloRect.setAttribute('x', xRing);
  haloRect.setAttribute('y', yRing);
  haloRect.setAttribute('width', '0.89');
  haloRect.setAttribute('height', '0.89');
  haloRect.setAttribute('rx', '0.095');
  haloRect.setAttribute('fill', 'none');
  haloRect.setAttribute('stroke', '#0e0f13');
  haloRect.setAttribute('stroke-opacity', '0.5');
  haloRect.setAttribute('stroke-width', '0.088');

  const ringRect = document.createElementNS(SVG_NS, 'rect');
  ringRect.setAttribute('x', xRing);
  ringRect.setAttribute('y', yRing);
  ringRect.setAttribute('width', '0.89');
  ringRect.setAttribute('height', '0.89');
  ringRect.setAttribute('rx', '0.095');
  ringRect.setAttribute('fill', 'none');
  ringRect.setAttribute('stroke', hex);
  ringRect.setAttribute('stroke-width', '0.052');
  ringRect.setAttribute('stroke-opacity', '1');

  group.appendChild(fillRect);
  group.appendChild(haloRect);
  group.appendChild(ringRect);
  return group;
}

interface ArrowLayoutOptions {
  extraEndInset?: number;
  lateralOffset?: number;
}

function buildUnifiedArrowPath(
  from: BoardCoords,
  to: BoardCoords,
  options: ArrowLayoutOptions = {}
): { d: string; tipX: number; tipY: number; tailX: number; tailY: number } | null {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.01) return null;

  const ux = dx / dist;
  const uy = dy / dist;
  // Unit perpendicular vector (90° clockwise in screen coordinates: y-down)
  const px = -uy;
  const py = ux;

  // Tail starts cleanly clear of origin piece center; tip lands cleanly at destination center
  // (or slightly pulled back when multiple arrows converge on the same square).
  const startOffset = Math.min(0.24, dist * 0.24);
  const baseEndInset = Math.min(0.04, dist * 0.06);
  const endInset = Math.min(dist * 0.3, baseEndInset + (options.extraEndInset ?? 0));
  const lateral = options.lateralOffset ?? 0;

  const tailX = from.cx + ux * startOffset + px * lateral;
  const tailY = from.cy + uy * startOffset + py * lateral;
  const tipX = to.cx - ux * endInset + px * lateral;
  const tipY = to.cy - uy * endInset + py * lateral;

  const visibleLen = Math.hypot(tipX - tailX, tipY - tailY);
  if (visibleLen < 0.05) return null;

  const shaftHalf = 0.075;
  const headLen = Math.min(0.38, Math.max(0.26, visibleLen * 0.42));
  const headHalf = lateral > 0 ? Math.min(0.18, headLen * 0.56) : Math.min(0.225, headLen * 0.62);

  const neckX = tipX - ux * headLen;
  const neckY = tipY - uy * headLen;

  const tailNegX = tailX - px * shaftHalf;
  const tailNegY = tailY - py * shaftHalf;
  const tailPosX = tailX + px * shaftHalf;
  const tailPosY = tailY + py * shaftHalf;

  const neckPosX = neckX + px * shaftHalf;
  const neckPosY = neckY + py * shaftHalf;
  const wingPosX = neckX + px * headHalf;
  const wingPosY = neckY + py * headHalf;

  const wingNegX = neckX - px * headHalf;
  const wingNegY = neckY - py * headHalf;
  const neckNegX = neckX - px * shaftHalf;
  const neckNegY = neckY - py * shaftHalf;

  // Single unified closed arrow polygon: semicircular rounded tail + shaft + flared triangular head
  const d =
    `M ${tailNegX.toFixed(3)} ${tailNegY.toFixed(3)} ` +
    `A 0.075 0.075 0 0 0 ${tailPosX.toFixed(3)} ${tailPosY.toFixed(3)} ` +
    `L ${neckPosX.toFixed(3)} ${neckPosY.toFixed(3)} ` +
    `L ${wingPosX.toFixed(3)} ${wingPosY.toFixed(3)} ` +
    `L ${tipX.toFixed(3)} ${tipY.toFixed(3)} ` +
    `L ${wingNegX.toFixed(3)} ${wingNegY.toFixed(3)} ` +
    `L ${neckNegX.toFixed(3)} ${neckNegY.toFixed(3)} Z`;

  return { d, tipX, tipY, tailX, tailY };
}

function renderArrowNormalized(
  fromSq: string,
  toSq: string,
  color: BoardArrowColor | undefined,
  arrowOpacity: number | undefined,
  isFlipped: boolean,
  options: ArrowLayoutOptions
): SVGGElement | null {
  const colorKey: BoardArrowColor =
    color && color in BOARD_OVERLAY_COLORS ? color : 'gold';

  // Same-square fallback renders as a square highlight (preserving custom opacity if provided)
  if (fromSq === toSq) {
    return renderSquareHighlightNormalized(fromSq, colorKey, isFlipped, arrowOpacity);
  }

  const fromCoords = normalizedSquareToBoardCoords(fromSq, isFlipped);
  const toCoords = normalizedSquareToBoardCoords(toSq, isFlipped);
  const geometry = buildUnifiedArrowPath(fromCoords, toCoords, options);
  if (!geometry) return null;

  const hex = BOARD_OVERLAY_COLORS[colorKey];
  const opacity =
    typeof arrowOpacity === 'number' && Number.isFinite(arrowOpacity)
      ? Math.max(0.15, Math.min(1, arrowOpacity))
      : 0.82;

  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('class', 'second-overlay-arrow');
  group.setAttribute('data-from', fromSq);
  group.setAttribute('data-to', toSq);
  group.setAttribute('data-color', colorKey);
  group.setAttribute('opacity', opacity.toFixed(2));

  // Single unified polygon with paint-order="stroke fill" eliminates any seam or protruding halo cap
  const arrowPath = document.createElementNS(SVG_NS, 'path');
  arrowPath.setAttribute('class', 'second-overlay-arrow-path');
  arrowPath.setAttribute('d', geometry.d);
  arrowPath.setAttribute('fill', hex);
  arrowPath.setAttribute('stroke', '#0e0f13');
  arrowPath.setAttribute('stroke-opacity', '0.62');
  arrowPath.setAttribute('stroke-width', '0.072');
  arrowPath.setAttribute('stroke-linejoin', 'round');
  arrowPath.setAttribute('paint-order', 'stroke fill');
  arrowPath.setAttribute('data-tail-x', geometry.tailX.toFixed(3));
  arrowPath.setAttribute('data-tail-y', geometry.tailY.toFixed(3));
  arrowPath.setAttribute('data-tip-x', geometry.tipX.toFixed(3));
  arrowPath.setAttribute('data-tip-y', geometry.tipY.toFixed(3));

  group.appendChild(arrowPath);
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
  private canvasEl: HTMLCanvasElement | null = null;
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
    this.followCanvas(host);
  }

  /** Chess.com gives its canvas a new size a moment after the board around it, and can put another one in its place. */
  private followCanvas(host: HTMLElement): void {
    const canvas = host.tagName === 'WC-CHESS-BOARD' ? findBoardCanvas(host) : null;
    if (canvas === this.canvasEl || !this.sizeObserver) return;
    if (this.canvasEl) this.sizeObserver.unobserve(this.canvasEl);
    this.canvasEl = canvas;
    if (canvas) this.sizeObserver.observe(canvas);
  }

  private detachObservers(): void {
    this.canvasEl = null;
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
    this.followCanvas(this.hostEl);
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

    for (let i = 0; i < squares.length; i++) {
      const sq = squares[i];
      const normSq = normalizeSquare(sq.square);
      if (normSq) {
        fragment.appendChild(renderSquareHighlightNormalized(normSq, sq.color, flipped));
      }
    }

    if (arrows.length === 1) {
      const arrow = arrows[0];
      const fromSq = normalizeSquare(arrow.from);
      const toSq = normalizeSquare(arrow.to);
      if (fromSq && toSq) {
        const arrowEl = renderArrowNormalized(fromSq, toSq, arrow.color, arrow.opacity, flipped, {});
        if (arrowEl) fragment.appendChild(arrowEl);
      }
    } else if (arrows.length > 1) {
      // Pre-scan arrow pairs once to normalize squares, separate opposing arrows, and stagger converging arrowheads
      const normalizedArrows: Array<{
        fromSq: string;
        toSq: string;
        color?: BoardArrowColor;
        opacity?: number;
      }> = [];
      const destCounts = new Map<string, number>();
      const directedEdges = new Set<string>();

      for (let i = 0; i < arrows.length; i++) {
        const arrow = arrows[i];
        const fromSq = normalizeSquare(arrow.from);
        const toSq = normalizeSquare(arrow.to);
        if (!fromSq || !toSq) continue;
        normalizedArrows.push({ fromSq, toSq, color: arrow.color, opacity: arrow.opacity });
        if (fromSq !== toSq) {
          destCounts.set(toSq, (destCounts.get(toSq) ?? 0) + 1);
          directedEdges.add(`${fromSq}->${toSq}`);
        }
      }

      const destSeen = new Map<string, number>();
      const arrowEls: Array<{ el: SVGGElement; fromSq: string; length: number }> = [];
      for (let i = 0; i < normalizedArrows.length; i++) {
        const arrow = normalizedArrows[i];
        let options: ArrowLayoutOptions = {};
        if (arrow.fromSq !== arrow.toSq) {
          const destTotal = destCounts.get(arrow.toSq) ?? 1;
          const destIdx = destSeen.get(arrow.toSq) ?? 0;
          destSeen.set(arrow.toSq, destIdx + 1);
          const hasOpposite = directedEdges.has(`${arrow.toSq}->${arrow.fromSq}`);
          if ((destTotal > 1 && destIdx > 0) || hasOpposite) {
            options = {
              extraEndInset:
                destTotal > 1 && destIdx > 0 ? Math.min(0.22, 0.15 + (destIdx - 1) * 0.06) : 0,
              lateralOffset: hasOpposite ? 0.125 : 0,
            };
          }
        }
        const arrowEl = renderArrowNormalized(
          arrow.fromSq,
          arrow.toSq,
          arrow.color,
          arrow.opacity,
          flipped,
          options
        );
        if (arrowEl) {
          const from = normalizedSquareToBoardCoords(arrow.fromSq, flipped);
          const to = normalizedSquareToBoardCoords(arrow.toSq, flipped);
          const length = Math.hypot(to.x - from.x, to.y - from.y);
          // From one square the shorter arrow goes on top: a longer one along the same line would hide it
          const shorter = arrowEls.find((a) => a.fromSq === arrow.fromSq && a.length < length);
          fragment.insertBefore(arrowEl, shorter?.el ?? null);
          arrowEls.push({ el: arrowEl, fromSq: arrow.fromSq, length });
        }
      }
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
