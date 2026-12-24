// @vitest-environment jsdom

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  squareToBoardCoords,
  normalizeSquare,
  renderBoardHighlight,
  clearBoardHighlight,
  destroyBoardOverlay,
  hasActiveBoardHighlight,
  OVERLAY_ELEMENT_ID,
  BOARD_OVERLAY_COLORS,
} from '../src/boardOverlay.js';

describe('Live SVG Board Overlay', () => {
  beforeEach(() => {
    destroyBoardOverlay();
    document.body.innerHTML = '';
  });

  it('normalizes and converts algebraic squares accurately for white and black orientation', () => {
    expect(normalizeSquare('E4')).toBe('e4');
    expect(normalizeSquare('z9')).toBeNull();
    expect(normalizeSquare('')).toBeNull();

    // White orientation: a1 bottom-left (0, 7), h8 top-right (7, 0)
    expect(squareToBoardCoords('a1', false)).toEqual({ x: 0, y: 7, cx: 0.5, cy: 7.5 });
    expect(squareToBoardCoords('h8', false)).toEqual({ x: 7, y: 0, cx: 7.5, cy: 0.5 });
    expect(squareToBoardCoords('e2', false)).toEqual({ x: 4, y: 6, cx: 4.5, cy: 6.5 });
    expect(squareToBoardCoords('e4', false)).toEqual({ x: 4, y: 4, cx: 4.5, cy: 4.5 });

    // Black orientation: a1 top-right (7, 0), h8 bottom-left (0, 7)
    expect(squareToBoardCoords('a1', true)).toEqual({ x: 7, y: 0, cx: 7.5, cy: 0.5 });
    expect(squareToBoardCoords('h8', true)).toEqual({ x: 0, y: 7, cx: 0.5, cy: 7.5 });
    expect(squareToBoardCoords('e2', true)).toEqual({ x: 3, y: 1, cx: 3.5, cy: 1.5 });
  });

  it('returns false cleanly when no Lichess board container exists', () => {
    expect(renderBoardHighlight({ arrows: [{ from: 'e2', to: 'e4' }] })).toBe(false);
    expect(hasActiveBoardHighlight()).toBe(false);
  });

  it('mounts pointer-events-none SVG overlay with Monograph arrows and square rings', () => {
    document.body.innerHTML = `
      <div class="cg-wrap orientation-white">
        <cg-container><cg-board></cg-board></cg-container>
      </div>
    `;

    const ok = renderBoardHighlight({
      arrows: [
        { from: 'e2', to: 'e4', color: 'emerald' },
        { from: 'd2', to: 'd4', color: 'coral', opacity: 0.7 },
      ],
      squares: [{ square: 'f7', color: 'gold' }],
    });

    expect(ok).toBe(true);
    expect(hasActiveBoardHighlight()).toBe(true);

    const svg = document.getElementById(OVERLAY_ELEMENT_ID) as SVGSVGElement | null;
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('viewBox')).toBe('0 0 8 8');
    expect(svg?.style.pointerEvents).toBe('none');

    const arrows = svg?.querySelectorAll('g.second-overlay-arrow');
    expect(arrows?.length).toBe(2);
    expect(arrows?.[0].getAttribute('data-from')).toBe('e2');
    expect(arrows?.[0].getAttribute('data-to')).toBe('e4');
    expect(arrows?.[0].getAttribute('data-color')).toBe('emerald');

    // Unified single-<path> polygon with paint-order="stroke fill" (no separate halo line or SVG markers)
    expect(svg?.querySelector('marker')).toBeNull();
    expect(arrows?.[0].querySelector('line')).toBeNull();
    const arrowPath = arrows?.[0].querySelector('path.second-overlay-arrow-path');
    expect(arrowPath).not.toBeNull();
    expect(arrowPath?.getAttribute('fill')).toBe(BOARD_OVERLAY_COLORS.emerald);
    expect(arrowPath?.getAttribute('paint-order')).toBe('stroke fill');
    expect(arrowPath?.getAttribute('stroke-linejoin')).toBe('round');
    expect(arrowPath?.getAttribute('d')).toContain('A ');
    expect(arrowPath?.getAttribute('d')?.endsWith('Z')).toBe(true);
    // Tail starts clear of e2 center (4.5, 6.5) and tip lands cleanly near e4 center (4.5, 4.5)
    expect(Number(arrowPath?.getAttribute('data-tail-x'))).toBeCloseTo(4.5, 2);
    expect(Number(arrowPath?.getAttribute('data-tail-y'))).toBeLessThan(6.5);
    expect(Number(arrowPath?.getAttribute('data-tip-x'))).toBeCloseTo(4.5, 2);
    expect(Number(arrowPath?.getAttribute('data-tip-y'))).toBeCloseTo(4.54, 2);

    const squares = svg?.querySelectorAll('g.second-overlay-square');
    expect(squares?.length).toBe(1);
    expect(squares?.[0].getAttribute('data-square')).toBe('f7');
  });

  it('adapts coordinates when the board is oriented for Black and handles same-square fallback', () => {
    document.body.innerHTML = `
      <div class="cg-wrap orientation-black">
        <cg-container><cg-board></cg-board></cg-container>
      </div>
    `;

    renderBoardHighlight({
      arrows: [
        { from: 'e2', to: 'e4', color: 'gold' },
        { from: 'c5', to: 'c5', color: 'slate' },
      ],
    });

    const svg = document.getElementById(OVERLAY_ELEMENT_ID)!;
    const arrowPath = svg.querySelector('g.second-overlay-arrow path.second-overlay-arrow-path')!;
    // Flipped e2 (cx=3.5, cy=1.5) -> e4 (cx=3.5, cy=3.5): y increases downwards
    expect(Number(arrowPath.getAttribute('data-tail-x'))).toBeCloseTo(3.5, 2);
    expect(Number(arrowPath.getAttribute('data-tail-y'))).toBeGreaterThan(1.5);
    expect(Number(arrowPath.getAttribute('data-tip-x'))).toBeCloseTo(3.5, 2);
    expect(Number(arrowPath.getAttribute('data-tip-y'))).toBeCloseTo(3.46, 2);

    // Same-square arrow falls back to a square highlight ring
    const sqEl = svg.querySelector('g.second-overlay-square[data-square="c5"]');
    expect(sqEl).not.toBeNull();
  });

  it('clears and destroys overlay cleanly', () => {
    document.body.innerHTML = `
      <div class="cg-wrap orientation-white">
        <cg-container><cg-board></cg-board></cg-container>
      </div>
    `;

    renderBoardHighlight({ squares: [{ square: 'd4', color: 'gold' }] });
    expect(hasActiveBoardHighlight()).toBe(true);

    clearBoardHighlight();
    expect(hasActiveBoardHighlight()).toBe(false);
    const svg = document.getElementById(OVERLAY_ELEMENT_ID);
    expect(svg?.children.length).toBe(0);
    expect(svg?.style.display).toBe('none');

    // Rendering again after clear re-displays overlay cleanly
    renderBoardHighlight({ squares: [{ square: 'e5', color: 'emerald' }] });
    expect(hasActiveBoardHighlight()).toBe(true);
    expect(svg?.style.display).toBe('block');
    expect(svg?.querySelectorAll('g.second-overlay-square').length).toBe(1);

    destroyBoardOverlay();
    expect(document.getElementById(OVERLAY_ELEMENT_ID)).toBeNull();
  });

  it('staggers converging arrowheads, offsets opposing pairs, and restores host position on board remount', () => {
    document.body.innerHTML = `
      <div class="cg-wrap orientation-white">
        <cg-container><cg-board id="board-1"></cg-board></cg-container>
      </div>
    `;
    const firstBoard = document.getElementById('board-1') as HTMLElement;

    renderBoardHighlight({
      arrows: [
        { from: 'e2', to: 'e4', color: 'emerald' },
        { from: 'd3', to: 'e4', color: 'gold' },
        { from: 'c2', to: 'c4', color: 'gold' },
        { from: 'c4', to: 'c2', color: 'coral' },
      ],
    });

    const svg = document.getElementById(OVERLAY_ELEMENT_ID)!;
    const paths = svg.querySelectorAll('path.second-overlay-arrow-path');
    expect(paths.length).toBe(4);
    expect(paths[0].getAttribute('stroke')).toBe('#0e0f13');
    expect(paths[0].getAttribute('stroke-opacity')).toBe('0.62');

    // Second arrow converging on e4 pulls its tip back cleanly compared to first arrow
    const tip1Y = Number(paths[0].getAttribute('data-tip-y'));
    const tip2Y = Number(paths[1].getAttribute('data-tip-y'));
    expect(tip2Y).toBeGreaterThan(tip1Y);

    // Opposing arrows c2->c4 and c4->c2 separate laterally on opposite sides of the c-file center (2.5)
    const opp1X = Number(paths[2].getAttribute('data-tip-x'));
    const opp2X = Number(paths[3].getAttribute('data-tip-x'));
    expect(opp1X).not.toBeCloseTo(opp2X, 2);

    // Mounting onto a new board container restores static host position cleanly
    document.body.innerHTML = `
      <div class="cg-wrap orientation-white">
        <cg-container><cg-board id="board-2"></cg-board></cg-container>
      </div>
    `;
    renderBoardHighlight({ squares: [{ square: 'a1', color: 'gold' }] });
    expect(firstBoard.style.position).toBe('');
  });

  it('draws the shorter arrow on top, so a longer move along the same line does not hide it', () => {
    document.body.innerHTML = '<div class="cg-wrap orientation-white"><cg-container></cg-container></div>';
    renderBoardHighlight({
      arrows: [
        { from: 'e2', to: 'e3', color: 'emerald' },
        { from: 'e2', to: 'e4', color: 'coral' },
      ],
    });
    const drawn = [...document.querySelectorAll('.second-overlay-arrow')].map((a) => a.getAttribute('data-to'));
    expect(drawn).toEqual(['e4', 'e3']);
  });

  it('draws on the main board, not on a mini board that comes first', () => {
    document.body.innerHTML = `
      <div class="mini-game"><div class="cg-wrap orientation-black"><cg-container></cg-container></div></div>
      <div class="main-board"><div class="cg-wrap orientation-white"><cg-container></cg-container></div></div>`;
    renderBoardHighlight({ arrows: [{ from: 'e2', to: 'e4' }] });
    const overlay = document.getElementById(OVERLAY_ELEMENT_ID)!;
    expect(overlay.closest('.main-board')).not.toBeNull();
  });

  it.each([
    ['same orientation', 'orientation-white', '6.260'],
    ['flipped', 'orientation-black', '1.740'],
  ])('redraws after Chessground rebuilds the board (%s)', async (_n, cls, tailY) => {
    document.body.innerHTML = `<div class="main-board"><div class="cg-wrap orientation-white"><cg-container></cg-container></div></div>`;
    renderBoardHighlight({ arrows: [{ from: 'e2', to: 'e4' }] });

    // chessground.redrawAll(): empties the wrap, sets the orientation class, adds a new container
    const wrap = document.querySelector('.cg-wrap')!;
    wrap.innerHTML = '';
    wrap.className = `cg-wrap ${cls}`;
    wrap.appendChild(document.createElement('cg-container'));
    await new Promise((r) => setTimeout(r, 0));

    const path = document.querySelector(`#${OVERLAY_ELEMENT_ID} path`);
    expect(path?.getAttribute('data-tail-y')).toBe(tailY);
    expect(document.querySelectorAll(`#${OVERLAY_ELEMENT_ID}`)).toHaveLength(1);
  });

  it('gives the board to a newer copy of the script instead of fighting over it', async () => {
    document.body.innerHTML = '<wc-chess-board class="board"></wc-chess-board>';
    vi.resetModules();
    const older = await import('../src/boardOverlay.js');
    vi.resetModules();
    const newer = await import('../src/boardOverlay.js');
    const host = document.querySelector('wc-chess-board')!;
    const append = host.appendChild.bind(host);
    let redraws = 0;
    host.appendChild = ((node: Node) => {
      if (++redraws > 100) throw new Error('endless redraws');
      return append(node);
    }) as typeof host.appendChild;
    older.renderBoardHighlight({ arrows: [{ from: 'e2', to: 'e4' }] });
    await new Promise((r) => setTimeout(r, 5));
    newer.renderBoardHighlight({ arrows: [{ from: 'd2', to: 'd4' }] });
    await new Promise((r) => setTimeout(r, 30));
    expect(redraws).toBe(2);
    expect(document.querySelectorAll('.second-overlay-arrow')).toHaveLength(1);
    newer.clearBoardHighlight();
  });

  it('keeps the arrows of the newer copy when Lichess rebuilds the board', async () => {
    document.body.innerHTML = `<div class="main-board"><div class="cg-wrap orientation-white"><cg-container></cg-container></div></div>`;
    vi.resetModules();
    const older = await import('../src/boardOverlay.js');
    vi.resetModules();
    const newer = await import('../src/boardOverlay.js');
    older.renderBoardHighlight({ arrows: [{ from: 'e2', to: 'e4' }] });
    newer.renderBoardHighlight({ arrows: [{ from: 'd2', to: 'd4' }] });
    document.querySelector('.cg-wrap')!.replaceChildren(document.createElement('cg-container'));
    await new Promise((r) => setTimeout(r, 20));
    const arrows = [...document.querySelectorAll<SVGElement>('.second-overlay-arrow')];
    expect(arrows.map((a) => `${a.dataset.from}${a.dataset.to}`)).toEqual(['d2d4']);
    newer.clearBoardHighlight();
  });

  it('does not bring arrows back after they were cleared', async () => {
    document.body.innerHTML = `<div class="main-board"><div class="cg-wrap orientation-white"><cg-container></cg-container></div></div>`;
    renderBoardHighlight({ arrows: [{ from: 'e2', to: 'e4' }] });
    clearBoardHighlight();
    const wrap = document.querySelector('.cg-wrap')!;
    wrap.innerHTML = '<cg-container></cg-container>';
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelectorAll('.second-overlay-arrow')).toHaveLength(0);
  });
});
