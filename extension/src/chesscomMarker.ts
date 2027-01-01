/** Draws arrows and squares with the marks of the chess.com board itself, so that they fit in every layout. Runs in the page. */

import type { BoardMarks } from './bridgeMessages.js';

type Marking = { type: 'arrow' | 'highlight'; data: BoardMarks['arrows'][number] | BoardMarks['squares'][number] };
type Shown = Record<string, Record<string, { color?: unknown } | undefined> | undefined>;

export interface MarkableGame {
  getFEN?: () => string;
  /** The marks at the position on the board: `{ arrow: { e2e4: {...} }, square: { e4: {...} } }`. */
  getMarkings?: () => Shown | undefined;
  getOptions?: () => { allowMarkings?: unknown; flipped?: unknown } | undefined;
  /** `addOne` returns the key for `removeOne`, such as `arrow|e2e4`. */
  markings?: { addOne?: (marking: Marking) => unknown; removeOne?: (key: string) => void };
}

export const canMark = (game: MarkableGame): boolean =>
  typeof game.markings?.addOne === 'function' && typeof game.markings.removeOne === 'function' && typeof game.getMarkings === 'function' && game.getOptions?.()?.allowMarkings !== false;

const NOTHING: BoardMarks = { arrows: [], squares: [] };

/** Takes away only the marks that it drew itself: the user can have some too. */
export class BoardMarker {
  /** Chess.com keeps marks with their position, so each position has its own. */
  private readonly ownAt = new Map<string, Map<string, { key: string; color: string }>>();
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
    const own = this.ownAt.get(fen) ?? new Map<string, { key: string; color: string }>();
    const shown = this.game.getMarkings?.() ?? {};
    const colorOf = (id: string): unknown => {
      const [group, name] = id.split(' ');
      return shown[group]?.[name]?.color;
    };
    const wanted = new Map<string, Marking>();
    for (const data of squares) wanted.set(`square ${data.square}`, { type: 'highlight', data });
    for (const data of arrows) wanted.set(`arrow ${data.from}${data.to}`, { type: 'arrow', data });

    const isFree = new Set([...wanted.keys()].filter((id) => colorOf(id) === undefined));
    for (const [id, { key, color }] of own) {
      // A mark of another color is one that the user drew over it
      const isThere = colorOf(id) === color;
      if (isThere && wanted.get(id)?.data.color === color) continue;
      own.delete(id);
      if (!isThere) continue;
      markings?.removeOne?.(key);
      isFree.add(id);
    }
    for (const [id, marking] of wanted) {
      if (!isFree.has(id)) continue;
      const key = markings?.addOne?.(marking);
      if (typeof key === 'string') own.set(id, { key, color: marking.data.color });
    }
    if (own.size > 0) this.ownAt.set(fen, own);
    else this.ownAt.delete(fen);
    this.drawnAt = fen;
  }

  public clear(): void {
    this.draw(NOTHING);
  }

  /** Back at a position with marks from an earlier visit. */
  public clearOld(): void {
    const fen = this.game.getFEN?.() ?? '';
    if (fen !== this.drawnAt && this.ownAt.has(fen)) this.clear();
    this.drawnAt = fen;
  }
}
