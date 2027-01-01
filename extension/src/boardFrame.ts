/** Finds the main board on the page, and where its 8 by 8 squares really are. */

/** The squares in pixels from the top left corner of the window. */
export interface BoardFrame {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Black is at the bottom. */
  isFlipped: boolean;
}

/** Chess.com writes the square in the class of each piece and of each marked square: `square-65` is f5. */
const SQUARE_CLASS = /(?:^|\s)square-([1-8])([1-8])(?:\s|$)/;
/** Two marks agree when their boards are less than this part of a square apart. */
const TOLERANCE = 0.1;

export function findBoardHost(root: ParentNode = document): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return (
    // The main board first: mini boards elsewhere on the page can come earlier in the document
    root.querySelector<HTMLElement>('.main-board .cg-wrap cg-container') ||
    root.querySelector<HTMLElement>('.main-board .cg-wrap') ||
    root.querySelector<HTMLElement>('.cg-wrap cg-container') ||
    root.querySelector<HTMLElement>('.cg-wrap') ||
    root.querySelector<HTMLElement>('cg-container') ||
    root.querySelector<HTMLElement>('cg-board') ||
    root.querySelector<HTMLElement>('wc-chess-board')
  );
}

interface Mark {
  file: number;
  rank: number;
  box: DOMRect;
}

function readMarks(host: HTMLElement): Mark[] {
  const marks: Mark[] = [];
  for (const el of (host.shadowRoot ?? host).querySelectorAll('.piece[class*="square-"], .highlight[class*="square-"]')) {
    const [, file, rank] = SQUARE_CLASS.exec(el.getAttribute('class') ?? '') ?? [];
    const box = el.getBoundingClientRect();
    if (file && box.width > 0 && box.height > 0) marks.push({ file: Number(file) - 1, rank: Number(rank) - 1, box });
  }
  return marks;
}

/**
 * Works out the board from its pieces. The element of the board can also hold the coordinates next to it, and the class that
 * says which side is at the bottom can change, but a piece is always on its square. Every piece votes for a board, so one
 * that is still moving or being dragged does not count. Null without a clear answer.
 */
function measureMarks(marks: Mark[]): BoardFrame | null {
  let best: { frame: BoardFrame; votes: number } | null = null;
  let isTie = false;
  for (const isFlipped of [false, true]) {
    const boards = marks.map(({ file, rank, box }) => ({
      left: box.left - (isFlipped ? 7 - file : file) * box.width,
      top: box.top - (isFlipped ? rank : 7 - rank) * box.height,
      size: box.width,
    }));
    for (const a of boards) {
      const near = (x: number, y: number) => Math.abs(x - y) < TOLERANCE * a.size;
      const votes = boards.filter((b) => near(a.left, b.left) && near(a.top, b.top) && near(a.size * 8, b.size * 8)).length;
      if (votes > (best?.votes ?? 0)) {
        const { box } = marks[boards.indexOf(a)];
        best = { votes, frame: { left: a.left, top: a.top, width: box.width * 8, height: box.height * 8, isFlipped } };
        isTie = false;
      } else if (votes === best?.votes && isFlipped !== best.frame.isFlipped) isTie = true;
    }
  }
  return best && !isTie && best.votes >= 2 && best.votes * 2 >= marks.length ? best.frame : null;
}

/** What the page itself says about its board, for a moment without readable pieces. */
let reportedFlip: boolean | undefined;

export function reportFlip(isFlipped: boolean | undefined): void {
  reportedFlip = isFlipped;
}

function readFlip(host: HTMLElement): boolean {
  if (host.tagName === 'WC-CHESS-BOARD') return reportedFlip ?? host.classList.contains('flipped');
  return Boolean((host.closest('.cg-wrap') ?? document.querySelector('.cg-wrap'))?.classList.contains('orientation-black'));
}

/**
 * Chess.com can also draw the whole board in one canvas, without an element for a piece. The canvas then holds the squares and
 * nothing else. The element of the board around it can be larger, or start further to the left to leave room for the coordinates.
 */
export function findBoardCanvas(host: HTMLElement): HTMLCanvasElement | null {
  const canvases = [...(host.shadowRoot ?? host).querySelectorAll('canvas')];
  const areaOf = (canvas: HTMLCanvasElement) => {
    const { width, height } = canvas.getBoundingClientRect();
    return Math.abs(width - height) < TOLERANCE * width ? width * height : 0;
  };
  return canvases.sort((a, b) => areaOf(b) - areaOf(a)).find((canvas) => areaOf(canvas) > 0) ?? null;
}

export function measureBoard(host: HTMLElement): BoardFrame {
  const isChesscom = host.tagName === 'WC-CHESS-BOARD';
  const measured = isChesscom ? measureMarks(readMarks(host)) : null;
  if (measured) return measured;
  const { left, top, width, height } = ((isChesscom && findBoardCanvas(host)) || host).getBoundingClientRect();
  return { left, top, width, height, isFlipped: readFlip(host) };
}

/** The side at the bottom of the main board. */
export function readOrientation(): 'white' | 'black' {
  const host = findBoardHost();
  return host && measureBoard(host).isFlipped ? 'black' : 'white';
}
