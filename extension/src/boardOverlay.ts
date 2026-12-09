/**
 * Live SVG Board Overlay for Second Chrome Extension.
 *
 * Renders crisp, pointer-events-none arrows and square highlights directly
 * over Lichess's Chessground board (`.cg-wrap` / `cg-container`) using a
 * normalized `0 0 8 8` SVG coordinate system that automatically adapts to
 * board orientation (`orientation-white` / `orientation-black`) and resizes.
 */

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

const SQUARE_RE = /^[a-h][1-8]$/;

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
  const sq = raw.trim().toLowerCase();
  return SQUARE_RE.test(sq) ? sq : null;
}

/**
 * Converts an algebraic square (a1..h8) into `0..8` SVG coordinates,
 * accounting for White vs Black board orientation.
 */
export function squareToBoardCoords(square: string, isFlipped: boolean): BoardCoords | null {
  const sq = normalizeSquare(square);
  if (!sq) return null;

  const fileIdx = sq.charCodeAt(0) - 'a'.charCodeAt(0); // 0..7
  const rankIdx = sq.charCodeAt(1) - '1'.charCodeAt(0); // 0..7

  const x = isFlipped ? 7 - fileIdx : fileIdx;
  const y = isFlipped ? rankIdx : 7 - rankIdx;

  return {
    x,
    y,
    cx: x + 0.5,
    cy: y + 0.5,
  };
}

/**
 * Finds the Lichess board container element suitable for hosting the SVG overlay.
 */
export function findBoardHost(root: ParentNode = document): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return (
    root.querySelector<HTMLElement>('.cg-wrap cg-container') ||
    root.querySelector<HTMLElement>('.cg-wrap') ||
    root.querySelector<HTMLElement>('cg-container') ||
    root.querySelector<HTMLElement>('cg-board')
  );
}

/**
 * Returns true when the Lichess board is oriented with Black at the bottom.
 */
export function isBoardFlipped(host?: HTMLElement | null, root: ParentNode = document): boolean {
  if (host) {
    const wrap = host.closest('.cg-wrap');
    if (wrap) {
      return wrap.classList.contains('orientation-black');
    }
    if (host.classList.contains('orientation-black')) {
      return true;
    }
  }
  return Boolean(root.querySelector('.cg-wrap.orientation-black'));
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {}
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function renderSquareHighlightEl(
  highlight: BoardSquareHighlight,
  isFlipped: boolean,
  opacityOverride?: number
): SVGGElement | null {
  const coords = squareToBoardCoords(highlight.square, isFlipped);
  if (!coords) return null;

  const colorKey: BoardArrowColor =
    highlight.color && highlight.color in BOARD_OVERLAY_COLORS ? highlight.color : 'gold';
  const hex = BOARD_OVERLAY_COLORS[colorKey];
  const opacity =
    typeof opacityOverride === 'number' && Number.isFinite(opacityOverride)
      ? Math.max(0.15, Math.min(1, opacityOverride))
      : 0.92;

  const group = createSvgEl('g', {
    class: 'second-overlay-square',
    'data-square': normalizeSquare(highlight.square) || '',
    'data-color': colorKey,
    opacity: opacity.toFixed(2),
  });

  // Perimeter-hugging square frame with dark contrast halo; solid ringRect prevents dark-halo color bleed
  const fillRect = createSvgEl('rect', {
    x: (coords.x + 0.035).toFixed(3),
    y: (coords.y + 0.035).toFixed(3),
    width: '0.93',
    height: '0.93',
    rx: '0.11',
    fill: hex,
    'fill-opacity': '0.11',
    stroke: 'none',
  });

  const haloRect = createSvgEl('rect', {
    x: (coords.x + 0.055).toFixed(3),
    y: (coords.y + 0.055).toFixed(3),
    width: '0.89',
    height: '0.89',
    rx: '0.095',
    fill: 'none',
    stroke: '#0e0f13',
    'stroke-opacity': '0.5',
    'stroke-width': '0.088',
  });

  const ringRect = createSvgEl('rect', {
    x: (coords.x + 0.055).toFixed(3),
    y: (coords.y + 0.055).toFixed(3),
    width: '0.89',
    height: '0.89',
    rx: '0.095',
    fill: 'none',
    stroke: hex,
    'stroke-width': '0.052',
    'stroke-opacity': '1',
  });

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

  const fmt = (n: number) => n.toFixed(3);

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
  const d = [
    `M ${fmt(tailNegX)} ${fmt(tailNegY)}`,
    `A ${fmt(shaftHalf)} ${fmt(shaftHalf)} 0 0 0 ${fmt(tailPosX)} ${fmt(tailPosY)}`,
    `L ${fmt(neckPosX)} ${fmt(neckPosY)}`,
    `L ${fmt(wingPosX)} ${fmt(wingPosY)}`,
    `L ${fmt(tipX)} ${fmt(tipY)}`,
    `L ${fmt(wingNegX)} ${fmt(wingNegY)}`,
    `L ${fmt(neckNegX)} ${fmt(neckNegY)}`,
    'Z',
  ].join(' ');

  return { d, tipX, tipY, tailX, tailY };
}

function renderArrowEl(
  arrow: BoardArrow,
  isFlipped: boolean,
  options: ArrowLayoutOptions = {}
): SVGGElement | null {
  const fromCoords = squareToBoardCoords(arrow.from, isFlipped);
  const toCoords = squareToBoardCoords(arrow.to, isFlipped);
  if (!fromCoords || !toCoords) return null;

  const colorKey: BoardArrowColor =
    arrow.color && arrow.color in BOARD_OVERLAY_COLORS ? arrow.color : 'gold';
  const hex = BOARD_OVERLAY_COLORS[colorKey];

  // Same-square fallback renders as a square highlight (preserving custom opacity if provided)
  if (fromCoords.x === toCoords.x && fromCoords.y === toCoords.y) {
    return renderSquareHighlightEl({ square: arrow.from, color: colorKey }, isFlipped, arrow.opacity);
  }

  const geometry = buildUnifiedArrowPath(fromCoords, toCoords, options);
  if (!geometry) return null;

  const opacity =
    typeof arrow.opacity === 'number' && Number.isFinite(arrow.opacity)
      ? Math.max(0.15, Math.min(1, arrow.opacity))
      : 0.82;

  const group = createSvgEl('g', {
    class: 'second-overlay-arrow',
    'data-from': normalizeSquare(arrow.from) || '',
    'data-to': normalizeSquare(arrow.to) || '',
    'data-color': colorKey,
    opacity: opacity.toFixed(2),
  });

  // Single unified polygon with paint-order="stroke fill" eliminates any seam or protruding halo cap
  const arrowPath = createSvgEl('path', {
    class: 'second-overlay-arrow-path',
    d: geometry.d,
    fill: hex,
    stroke: '#0e0f13',
    'stroke-opacity': '0.62',
    'stroke-width': '0.072',
    'stroke-linejoin': 'round',
    'paint-order': 'stroke fill',
    'data-tail-x': geometry.tailX.toFixed(3),
    'data-tail-y': geometry.tailY.toFixed(3),
    'data-tip-x': geometry.tipX.toFixed(3),
    'data-tip-y': geometry.tipY.toFixed(3),
  });

  group.appendChild(arrowPath);
  return group;
}

class BoardOverlayController {
  private svgEl: SVGSVGElement | null = null;
  private hostEl: HTMLElement | null = null;
  private hostMutatedPosition = false;
  private currentPayload: BoardHighlightPayload | null = null;
  private orientationObserver: MutationObserver | null = null;
  private lastFlipped: boolean | null = null;

  private ensureOverlay(host: HTMLElement): SVGSVGElement {
    if (this.svgEl && this.svgEl.isConnected && this.hostEl === host) {
      if (!this.orientationObserver) {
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

    const svg = createSvgEl('svg', {
      id: OVERLAY_ELEMENT_ID,
      class: 'second-board-overlay',
      viewBox: '0 0 8 8',
      preserveAspectRatio: 'xMidYMid meet',
      'aria-hidden': 'true',
    });
    svg.style.position = 'absolute';
    svg.style.inset = '0';
    svg.style.width = '100%';
    svg.style.height = '100%';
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
    if (typeof MutationObserver !== 'undefined' && wrap) {
      try {
        this.orientationObserver = new MutationObserver(() => {
          const flipped = isBoardFlipped(host);
          if (this.currentPayload && flipped !== this.lastFlipped) {
            this.render(this.currentPayload);
          }
        });
        this.orientationObserver.observe(wrap, {
          attributes: true,
          attributeFilter: ['class'],
        });
      } catch {
        this.orientationObserver = null;
      }
    }
  }

  private detachObservers(): void {
    if (this.orientationObserver) {
      this.orientationObserver.disconnect();
      this.orientationObserver = null;
    }
  }

  public render(payload: BoardHighlightPayload): boolean {
    if (typeof document === 'undefined') return false;

    const arrows = payload?.arrows ?? [];
    const squares = payload?.squares ?? [];
    if (arrows.length === 0 && squares.length === 0) {
      this.clear();
      return true;
    }

    const host = findBoardHost();
    if (!host) return false;

    const svg = this.ensureOverlay(host);
    const flipped = isBoardFlipped(host);
    this.lastFlipped = flipped;
    this.currentPayload = {
      arrows: [...arrows],
      squares: [...squares],
    };

    const fragment = document.createDocumentFragment();

    for (const sq of squares) {
      const sqEl = renderSquareHighlightEl(sq, flipped);
      if (sqEl) fragment.appendChild(sqEl);
    }

    // Pre-scan arrow pairs to separate opposing arrows and stagger converging arrowheads cleanly
    const destCounts = new Map<string, number>();
    const directedEdges = new Set<string>();
    for (const arrow of arrows) {
      const fromSq = normalizeSquare(arrow.from);
      const toSq = normalizeSquare(arrow.to);
      if (fromSq && toSq && fromSq !== toSq) {
        destCounts.set(toSq, (destCounts.get(toSq) ?? 0) + 1);
        directedEdges.add(`${fromSq}->${toSq}`);
      }
    }

    const destSeen = new Map<string, number>();
    for (const arrow of arrows) {
      const fromSq = normalizeSquare(arrow.from);
      const toSq = normalizeSquare(arrow.to);
      let options: ArrowLayoutOptions = {};
      if (fromSq && toSq && fromSq !== toSq) {
        const destTotal = destCounts.get(toSq) ?? 1;
        const destIdx = destSeen.get(toSq) ?? 0;
        destSeen.set(toSq, destIdx + 1);
        const hasOpposite = directedEdges.has(`${toSq}->${fromSq}`);
        options = {
          extraEndInset: destTotal > 1 && destIdx > 0 ? Math.min(0.22, 0.15 + (destIdx - 1) * 0.06) : 0,
          lateralOffset: hasOpposite ? 0.125 : 0,
        };
      }
      const arrowEl = renderArrowEl(arrow, flipped, options);
      if (arrowEl) fragment.appendChild(arrowEl);
    }

    svg.replaceChildren(fragment);
    svg.style.display = 'block';
    return true;
  }

  public clear(): void {
    this.currentPayload = null;
    this.detachObservers();
    if (this.svgEl) {
      this.svgEl.replaceChildren();
      this.svgEl.style.display = 'none';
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

export function destroyBoardOverlay(): void {
  defaultOverlayController.destroy();
}

export function hasActiveBoardHighlight(): boolean {
  return defaultOverlayController.hasActiveHighlight();
}
