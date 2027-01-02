import { beforeEach, describe, expect, it } from 'vitest';
import { BoardMarker, canMark } from '../src/chesscomMarker.js';

const GREEN = 'rgba(52,211,153,0.9)';
const arrow = (move: string, color = GREEN) => ({ from: move.slice(0, 2), to: move.slice(2), color });

/**
 * The marks of chess.com, as a real page gave them back on 2027-01-01. It can keep them with their position, show them
 * at every position, or show them all but list only those drawn at this position.
 */
type Keeps = 'by position' | 'for all' | 'for all, unlisted';
function makeGame(keeps: Keeps = 'by position') {
  const at: Record<string, Record<string, Record<string, any>>> = {};
  const state = { fen: 'first' };
  const none = () => ({ arrow: {}, customItem: {}, effect: {}, square: {} });
  const here = () => (at[keeps === 'by position' ? state.fen : 'all'] ??= none());
  const listed = () => {
    const marks = structuredClone(here());
    if (keeps !== 'for all, unlisted') return marks;
    for (const group of Object.values(marks)) for (const key of Object.keys(group)) if (group[key].fen !== state.fen) delete group[key];
    return marks;
  };
  const groupOf = (type: string) => (type === 'highlight' ? 'square' : type);
  return {
    state,
    getFEN: () => state.fen,
    /** What the user sees. */
    visible: () => Object.entries(here().arrow).map(([key, { color }]) => `${key} ${color}`).sort(),
    getMarkings: listed,
    markings: {
      addOne: ({ type, data }: any) => {
        const key = data.square ?? data.from + data.to;
        here()[groupOf(type)][key] = { markingType: groupOf(type), key, fen: state.fen, ...data };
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

  it.each<Keeps>(['by position', 'for all', 'for all, unlisted'])('shows only the arrows of the move on the board, with marks kept %s', (keeps) => {
    game = makeGame(keeps);
    marker = new BoardMarker(game);
    const moves = ['e2e4', 'e7e5', 'g1f3', 'e2e4', 'b8c6', 'f1b5'];
    // Forwards, back, a jump, and the same position twice
    const plies = [0, 1, 2, 3, 4, 5, 4, 3, 2, 1, 0, 3, 0, 0, 5, 3, 2];
    for (const [step, ply] of plies.entries()) {
      game.state.fen = `ply ${ply}`;
      // The page reports the position, or the new arrows come first
      if (step % 3 !== 0) marker.clearOld();
      if (step % 3 === 1 && ply !== plies[step - 1]) expect(game.visible()).toEqual([]);
      if (step % 4 === 0) marker.clear();
      const wanted = [arrow(moves[ply]), arrow('a2a4', step % 2 ? 'red' : 'gold')];
      for (let times = 0; times < 2; times++) marker.draw({ arrows: wanted, squares: [] });
      expect(game.visible()).toEqual(wanted.map(({ from, to, color }) => `${from}${to} ${color}`).sort());
    }
    marker.clear();
    for (let ply = 0; ply < 6; ply++) {
      game.state.fen = `ply ${ply}`;
      marker.clearOld();
      expect(game.visible()).toEqual([]);
    }
    expect(marker.hasFailed).toBe(false);
  });

  it('keeps an arrow of the user while the moves change', () => {
    game = makeGame('for all');
    marker = new BoardMarker(game);
    game.markings.addOne({ type: 'arrow', data: arrow('h2h4', 'orange') });
    for (const ply of [1, 2, 3, 2, 1]) {
      game.state.fen = `ply ${ply}`;
      marker.draw({ arrows: [arrow('h2h4'), arrow('e2e4')], squares: [] });
      expect(game.visible()).toEqual([`e2e4 ${GREEN}`, 'h2h4 orange']);
    }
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
