import { beforeEach, describe, expect, it } from 'vitest';
import { BoardMarker, canMark } from '../src/chesscomMarker.js';

const GREEN = 'rgba(52,211,153,0.9)';
const arrow = (move: string, color = GREEN) => ({ from: move.slice(0, 2), to: move.slice(2), color });

/** The marks of chess.com, as a real page gave them back on 2027-01-01. */
function makeGame() {
  const at: Record<string, Record<string, Record<string, any>>> = {};
  const state = { fen: 'first' };
  const here = () => (at[state.fen] ??= { arrow: {}, customItem: {}, effect: {}, square: {} });
  const groupOf = (type: string) => (type === 'highlight' ? 'square' : type);
  return {
    state,
    getFEN: () => state.fen,
    getMarkings: () => structuredClone(here()),
    markings: {
      addOne: ({ type, data }: any) => {
        const key = data.square ?? data.from + data.to;
        here()[groupOf(type)][key] = { markingType: groupOf(type), key, ...data };
        return `${type}|${key}`;
      },
      removeOne: (id: string) => {
        const [type, key] = id.split('|');
        if (!here()[groupOf(type)][key]) throw new Error(`no mark ${id}`);
        delete here()[groupOf(type)][key];
      },
    },
  };
}

describe('BoardMarker', () => {
  let game: ReturnType<typeof makeGame>;
  let marker: BoardMarker;
  const arrows = () => Object.keys(game.getMarkings().arrow).sort();
  beforeEach(() => {
    game = makeGame();
    marker = new BoardMarker(game);
  });

  it('replaces its own marks', () => {
    marker.draw({ arrows: [arrow('b1c3'), arrow('f1c4')], squares: [] });
    marker.draw({ arrows: [arrow('f1c4')], squares: [{ square: 'c4', color: GREEN, opacity: 0.5 }] });
    expect(arrows()).toEqual(['f1c4']);
    expect(game.getMarkings().square.c4).toMatchObject({ color: GREEN, opacity: 0.5 });
    marker.draw({ arrows: [arrow('f1c4', 'red')], squares: [] });
    expect(game.getMarkings()).toMatchObject({ arrow: { f1c4: { color: 'red' } }, square: {} });
    marker.clear();
    expect(arrows()).toEqual([]);
    expect(marker.hasFailed).toBe(false);
  });

  it('leaves the marks of the user alone', () => {
    game.markings.addOne({ type: 'arrow', data: arrow('e2e4', 'orange') });
    marker.draw({ arrows: [arrow('e2e4'), arrow('d2d4')], squares: [] });
    expect(game.getMarkings().arrow.e2e4.color).toBe('orange');
    // The user draws another one over it
    game.markings.addOne({ type: 'arrow', data: arrow('d2d4', 'orange') });
    marker.clear();
    expect(arrows()).toEqual(['d2d4', 'e2e4']);
  });

  it('draws again after a click on the board took all marks away', () => {
    marker.draw({ arrows: [arrow('e2e4')], squares: [] });
    game.markings.removeOne('arrow|e2e4');
    marker.draw({ arrows: [arrow('e2e4')], squares: [] });
    expect(arrows()).toEqual(['e2e4']);
  });

  it('takes old marks away when the board is back at their position', () => {
    marker.draw({ arrows: [arrow('e2e4')], squares: [] });
    marker.clearOld();
    expect(arrows()).toEqual(['e2e4']);
    game.state.fen = 'second';
    marker.clearOld();
    marker.clear();
    game.state.fen = 'first';
    expect(arrows()).toEqual(['e2e4']);
    marker.clearOld();
    expect(arrows()).toEqual([]);
  });

  it('gives up when the board does not work like this any more', () => {
    game.markings.addOne = () => {
      throw new Error('changed');
    };
    marker.draw({ arrows: [arrow('e2e4')], squares: [] });
    expect(marker.hasFailed).toBe(true);
    expect(canMark({})).toBe(false);
    expect(canMark({ ...game, getOptions: () => ({ allowMarkings: false }) })).toBe(false);
  });
});
