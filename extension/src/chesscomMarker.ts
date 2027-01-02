/** Draws arrows and squares with the marks of the chess.com board itself, so that they fit in every layout. Runs in the page. */

import type { BoardMarks } from './bridgeMessages.js';

type Marking = { type: 'arrow' | 'highlight'; data: BoardMarks['arrows'][number] | BoardMarks['squares'][number] };
type Shown = Record<string, Record<string, { color?: unknown } | undefined> | undefined>;

export interface MarkableGame {
  getFEN?: () => string;
  /** The marks on the board: `{ arrow: { e2e4: {...} }, square: { e4: {...} } }`. */
  getMarkings?: () => Shown | undefined;
  getOptions?: () => { allowMarkings?: unknown; flipped?: unknown } | undefined;
  /** `addOne` returns the key for `removeOne`, such as `arrow|e2e4`. */
  markings?: { addOne?: (marking: Marking) => unknown; removeOne?: (key: string) => void };
}

export const canMark = (game: MarkableGame): boolean =>
  typeof game.markings?.addOne === 'function' && typeof game.markings.removeOne === 'function' && typeof game.getMarkings === 'function' && game.getOptions?.()?.allowMarkings !== false;

const NOTHING: BoardMarks = { arrows: [], squares: [] };

interface OwnMark {
  /** Such as `arrow e2e4`. */
  id: string;
  key: string;
  color: string;
  fen: string;
  /** Tried to remove it from another position, where the board did not list it. */
  isLeft?: boolean;
}

/**
 * Takes away only the marks that it drew itself: the user can have some too. Chess.com can keep a mark with its
 * position or show it at every position, so a mark counts as gone only after it was seen and removed.
 */
export class BoardMarker {
  private own: OwnMark[] = [];
  private drawnAt = '';
  /** Chess.com changed its marks, and this code does not fit any more. */
  public hasFailed = false;

  constructor(private readonly game: MarkableGame) {}

  public draw(marks: BoardMarks): void {
    if (this.hasFailed) return;
    try {
      this.change(marks);
    } catch (err) {
      this.hasFailed = true;
      console.debug('Second could not draw on the chess.com board:', err);
    }
  }

  private change({ arrows, squares }: BoardMarks): void {
    const { markings } = this.game;
    const fen = this.game.getFEN?.() ?? '';
    // Set first: the calls below raise board events
    this.drawnAt = fen;
    const shown = this.game.getMarkings?.() ?? {};
    const colors = new Map<string, unknown>();
    for (const group of ['arrow', 'square']) for (const [name, mark] of Object.entries(shown[group] ?? {})) colors.set(`${group} ${name}`, mark?.color);
    const wanted = new Map<string, Marking>();
    for (const data of squares) wanted.set(`square ${data.square}`, { type: 'highlight', data });
    for (const data of arrows) wanted.set(`arrow ${data.from}${data.to}`, { type: 'arrow', data });

    const kept: OwnMark[] = [];
    // The mark of this position first: the same one of another position can still be there
    for (const mark of [...this.own].sort((a, b) => Number(b.fen === fen) - Number(a.fen === fen))) {
      const { id, key, color } = mark;
      if (colors.get(id) === color) {
        if (wanted.get(id)?.data.color === color) kept.push(mark);
        else {
          markings?.removeOne?.(key);
          colors.delete(id);
        }
      } else if (mark.fen !== fen) {
        if (!mark.isLeft && !colors.has(id)) {
          mark.isLeft = true;
          // The board can still show it. Where it keeps marks with their position, this does nothing or throws
          try {
            markings?.removeOne?.(key);
          } catch {}
        }
        kept.push(mark);
      }
      // Else a click took it away, or the user drew another one over it
    }
    this.own = kept;
    for (const [id, marking] of wanted) {
      if (colors.has(id)) continue;
      const key = markings?.addOne?.(marking);
      if (typeof key === 'string') this.own.push({ id, key, color: marking.data.color, fen });
    }
  }

  public clear(): void {
    this.draw(NOTHING);
  }

  /** Another position on the board: the marks of the last one go, and those from an earlier visit. */
  public clearOld(): void {
    if (this.own.length > 0 && (this.game.getFEN?.() ?? '') !== this.drawnAt) this.clear();
  }
}
