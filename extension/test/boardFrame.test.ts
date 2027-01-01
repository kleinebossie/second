// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';
import { measureBoard, readOrientation, reportFlip } from '../src/boardFrame.js';

const SIZE = 102.5;
const rect = (left: number, top: number, width: number, height = width) => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;

/** A board of Chess.com whose element is larger than its squares and starts more to the left. */
function mount(pieces: string[], { isTurned = true, left = 213, top = 227 } = {}): HTMLElement {
  document.body.innerHTML = '<wc-chess-board class="board"></wc-chess-board>';
  const host = document.querySelector<HTMLElement>('wc-chess-board')!;
  host.getBoundingClientRect = () => rect(183, 227, 830);
  for (const square of pieces) {
    const [file, rank] = [square.charCodeAt(0) - 96, Number(square[1])];
    const el = host.appendChild(document.createElement('div'));
    el.className = `piece wp square-${file}${rank}`;
    el.getBoundingClientRect = () => rect(left + (isTurned ? 8 - file : file - 1) * SIZE, top + (isTurned ? rank - 1 : 8 - rank) * SIZE, SIZE);
  }
  return host;
}

describe('boardFrame', () => {
  beforeEach(() => reportFlip(undefined));

  it('reads the side and the exact place from the pieces, without a class and with room for the coordinates', () => {
    expect(measureBoard(mount(['e1', 'e8', 'f6', 'c3']))).toEqual({ left: 213, top: 227, width: 820, height: 820, isFlipped: true });
    expect(readOrientation()).toBe('black');
    expect(measureBoard(mount(['e1', 'e8', 'f6', 'c3'], { isTurned: false }))).toEqual({ left: 213, top: 227, width: 820, height: 820, isFlipped: false });
  });

  it('needs only the two kings, on any two squares', () => {
    for (const isTurned of [false, true])
      for (const pair of [['a1', 'h8'], ['d4', 'e5'], ['e1', 'e8'], ['a5', 'h4'], ['g2', 'g4']]) expect(measureBoard(mount(pair, { isTurned })).isFlipped).toBe(isTurned);
  });

  it('ignores a piece that is being dragged, and small marks on a square', () => {
    const host = mount(['e1', 'e8', 'f6', 'c3', 'a2']);
    host.children[2].getBoundingClientRect = () => rect(20, 900, SIZE);
    host.insertAdjacentHTML('beforeend', '<div class="effect square-44"></div><div class="highlight square-44"></div>');
    host.lastElementChild!.getBoundingClientRect = () => rect(600, 500, 30);
    expect(measureBoard(host)).toMatchObject({ left: 213, top: 227, width: 820, isFlipped: true });
  });

  it('measures the canvas of a board that is drawn in one picture', () => {
    const host = mount([]);
    host.innerHTML = '<canvas></canvas><canvas></canvas>';
    (host.children[0] as HTMLElement).getBoundingClientRect = () => rect(0, 0, 300, 20);
    (host.children[1] as HTMLElement).getBoundingClientRect = () => rect(213, 227, 820);
    reportFlip(true);
    expect(measureBoard(host)).toEqual({ left: 213, top: 227, width: 820, height: 820, isFlipped: true });
  });

  it('believes the page while the pieces do not agree', () => {
    const host = mount([]);
    expect(measureBoard(host)).toMatchObject({ left: 183, width: 830, isFlipped: false });
    reportFlip(true);
    expect(measureBoard(host).isFlipped).toBe(true);
    reportFlip(undefined);
    host.classList.add('flipped');
    expect(measureBoard(host).isFlipped).toBe(true);
  });
});
