/** A small box at the pointer: the position after a move in a line of Stockfish or in a text, or what a chess term means. */

import { parseBoardFen } from 'chessops/fen';
import { parseSquare, squareFile, squareRank } from 'chessops/util';
import { meaningOf } from '../core/glossary.js';
import { readLineMoves } from '../core/lineMoves.js';
import { escapeHtml } from './highlighter.js';
import { panel } from './state.js';

const GAP = 8;
let box: HTMLElement | null = null;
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
  current?.removeAttribute('aria-describedby');
  current = null;
  if (box) box.hidden = true;
}

/** Shows the box above the element, or below it when there is no room. */
function showBox(element: HTMLElement, className: string, html: string): HTMLElement | null {
  if (element === current) return null;
  hidePreview();
  if (!box?.isConnected) {
    box = document.createElement('div');
    box.id = 'preview-box';
    document.body.append(box);
  }
  current = element;
  element.classList.add('is-shown');
  box.className = className;
  box.innerHTML = html;
  box.hidden = false;
  const at = element.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = box;
  // The text to read is below the line
  const hasRoomAbove = at.top - GAP - height >= 0;
  box.style.left = `${Math.max(GAP, Math.min(window.innerWidth - width - GAP, at.left + at.width / 2 - width / 2))}px`;
  box.style.top = `${hasRoomAbove ? at.top - GAP - height : at.bottom + GAP}px`;
  return box;
}

/** Shows the position in `data-fen`, with the squares in `data-squares` marked. */
export function showPreview(move: HTMLElement): void {
  const shown = showBox(move, 'line-board', drawBoard(move.dataset.fen ?? '', (move.dataset.squares ?? '').split(' ')));
  shown?.removeAttribute('role');
  shown?.setAttribute('aria-hidden', 'true');
}

/** Shows what the chess term in `data-term` means. */
export function showTerm(term: HTMLElement): void {
  const shown = showBox(term, 'term-box', escapeHtml(meaningOf(term.dataset.term ?? '') ?? ''));
  if (!shown) return;
  shown.removeAttribute('aria-hidden');
  shown.setAttribute('role', 'tooltip');
  term.setAttribute('aria-describedby', shown.id);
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
