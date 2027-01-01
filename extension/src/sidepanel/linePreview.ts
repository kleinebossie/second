/** Shows a small board with the position after a move, when the pointer is on that move in a line of Stockfish or in a text. */

import { parseBoardFen } from 'chessops/fen';
import { parseSquare, squareFile, squareRank } from 'chessops/util';
import { readLineMoves } from '../core/lineMoves.js';
import { escapeHtml } from './highlighter.js';
import { panel } from './state.js';

const GAP = 8;
let board: HTMLElement | null = null;
let current: HTMLElement | null = null;

/** The line as HTML. `fens` are the positions where it can start. */
export function formatLineHtml(text: string, fens: (string | undefined)[]): string {
  const parts = readLineMoves(fens.filter((fen) => fen !== undefined), text);
  return parts
    .map(({ text, move }) => (move ? `<span class="line-move" data-fen="${escapeHtml(move.fen)}" data-squares="${move.from} ${move.to}">${escapeHtml(text)}</span>` : escapeHtml(text)))
    .join('');
}

function drawBoard(fen: string, squares: string[]): string {
  const isFlipped = panel.currentPageState?.orientation === 'black';
  const placeOf = (square: number) => {
    const [x, y] = [squareFile(square), 7 - squareRank(square)];
    return `transform:translate(${(isFlipped ? 7 - x : x) * 100}%,${(isFlipped ? 7 - y : y) * 100}%)`;
  };
  const pieces = parseBoardFen(fen.split(' ')[0]).unwrap((b) => [...b], () => []);
  const marks = squares.map((name) => `<i style="${placeOf(parseSquare(name)!)}"></i>`);
  const images = pieces.map(([square, { color, role }]) => {
    const name = `${color[0]}${role === 'knight' ? 'N' : role[0].toUpperCase()}`;
    return `<img src="/pieces/${name}.svg" alt="" style="${placeOf(square)}">`;
  });
  return [...marks, ...images].join('');
}

export function hidePreview(): void {
  current?.classList.remove('is-shown');
  current = null;
  if (board) board.hidden = true;
}

/** Shows the position in `data-fen`, with the squares in `data-squares` marked. */
export function showPreview(move: HTMLElement): void {
  if (move === current) return;
  hidePreview();
  if (!board?.isConnected) {
    board = document.createElement('div');
    board.className = 'line-board';
    board.setAttribute('aria-hidden', 'true');
    document.body.append(board);
  }
  current = move;
  move.classList.add('is-shown');
  board.innerHTML = drawBoard(move.dataset.fen ?? '', (move.dataset.squares ?? '').split(' '));
  board.hidden = false;
  const at = move.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = board;
  // The text to read is below the line
  const hasRoomAbove = at.top - GAP - height >= 0;
  board.style.left = `${Math.max(GAP, Math.min(window.innerWidth - width - GAP, at.left + at.width / 2 - width / 2))}px`;
  board.style.top = `${hasRoomAbove ? at.top - GAP - height : at.bottom + GAP}px`;
}

/** A new text takes the move away from under the pointer. */
export function hidePreviewWithText(text: HTMLElement): void {
  new MutationObserver(() => {
    if (current && !current.isConnected) hidePreview();
  }).observe(text, { childList: true, subtree: true });
}

const moveAt = (event: Event): HTMLElement | null => (event.target as HTMLElement).closest('.line-move');

/** The pointer shows a move, and so do the arrow keys when the line has the focus. */
export function listenToLine(line: HTMLElement): void {
  line.addEventListener('mouseover', (e) => {
    const move = moveAt(e);
    if (move) showPreview(move);
    else hidePreview();
  });
  line.addEventListener('mouseleave', hidePreview);
  line.addEventListener('blur', hidePreview);
  line.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && current) {
      hidePreview();
      e.stopPropagation();
      return;
    }
    // After a click on the text, the keys still belong to the board of the page
    if (!line.matches(':focus-visible')) return;
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const moves = [...line.querySelectorAll<HTMLElement>('.line-move')];
    const next = moves[(current ? moves.indexOf(current) : step > 0 ? -1 : moves.length) + step];
    if (next) showPreview(next);
    e.preventDefault();
    // The panel uses the arrow keys for the board of the page
    e.stopPropagation();
  });
  hidePreviewWithText(line);
}
