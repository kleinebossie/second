// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://www.chess.com/analysis" }

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRIDGE_NAV_TYPE, BRIDGE_PING_TYPE, CHESSCOM_EVENT_TYPE, LICHESS_EVENT_TYPE } from '../src/bridgeMessages.js';
import { initChesscomBridge } from '../src/chesscomBridge.js';
import { fakeChesscomGame } from './helpers/chesscomBoard.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('chess.com page bridge', () => {
  let stop: () => void;
  let posted: ReturnType<typeof vi.spyOn>;
  const boards = () =>
    posted.mock.calls.map((c: any) => c[0]).filter((m: any) => m?.type === CHESSCOM_EVENT_TYPE).map((m: any) => m.board);
  const say = async (data: unknown) => {
    window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin, source: window }));
    await wait(40);
  };
  const mount = (game: unknown) => {
    const el = document.createElement('wc-chess-board');
    (el as any).game = game;
    document.body.replaceChildren(el);
  };

  beforeEach(() => {
    document.body.replaceChildren();
    posted = vi.spyOn(window, 'postMessage');
  });
  afterEach(() => {
    stop?.();
    posted.mockRestore();
  });

  it('reports the main line, the line on the board and the start position', async () => {
    mount(fakeChesscomGame(['e4', 'e5', 'Nf3'], { ply: 2 }));
    stop = initChesscomBridge(window);
    await wait(40);
    expect(boards().at(-1)).toMatchObject({
      mode: 'analysis',
      moves: ['e4', 'e5', 'Nf3'],
      line: ['e4', 'e5'],
      isVariation: false,
      startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      whitePlayer: undefined,
    });
  });

  it('reports the board mode and whether the game is over', async () => {
    mount(fakeChesscomGame(['e4'], { ply: 1, mode: 'playing', over: true }));
    stop = initChesscomBridge(window);
    await wait(40);
    expect(boards().at(-1)).toMatchObject({ mode: 'playing', isGameOver: true });
    mount(fakeChesscomGame(['e4'], { ply: 1, mode: 'playing' }));
    await wait(500);
    expect(boards().at(-1)).toMatchObject({ mode: 'playing', isGameOver: false });
  });

  it('reports a board that it cannot read without a mode, so the panel locks', async () => {
    const game = fakeChesscomGame(['e4'], { ply: 1 });
    game.getRawLines = () => { throw new Error('changed'); };
    mount(game);
    stop = initChesscomBridge(window);
    await wait(40);
    expect(boards().at(-1)).toMatchObject({ moves: [], isGameOver: false });
    expect(boards().at(-1).mode).toBeUndefined();
  });

  it('keeps the message names that the bridge of an older version still listens to', () => {
    expect([BRIDGE_NAV_TYPE, BRIDGE_PING_TYPE, LICHESS_EVENT_TYPE]).toEqual([
      'SECOND_LICHESS_BRIDGE_NAV',
      'SECOND_LICHESS_BRIDGE_PING',
      'SECOND_LICHESS_BRIDGE_EVENT',
    ]);
  });

  it.each([
    ['last', undefined, 0],
    ['next', undefined, 2],
    ['ply', 3, 0],
  ])('returns to the last move when the page jumps to the start after "%s"', async (direction, ply, from) => {
    const game = fakeChesscomGame(['e4', 'e5', 'Nf3'], { ply: from });
    mount(game);
    stop = initChesscomBridge(window);
    await say({ type: BRIDGE_NAV_TYPE, direction, ply });
    game.selectLineStart();
    await wait(60);
    expect(game.getCurrentFullLine()).toHaveLength(3);
    // Only once, and never against a step of the user
    game.selectLineStart();
    await wait(100);
    expect(game.getCurrentFullLine()).toHaveLength(0);
    await say({ type: BRIDGE_NAV_TYPE, direction: 'last' });
    await say({ type: BRIDGE_NAV_TYPE, direction: 'first' });
    await wait(100);
    expect(game.getCurrentFullLine()).toHaveLength(0);
  });

  it('reports a new address and late moves that raise no board event', async () => {
    const game = fakeChesscomGame(['e4', 'e5'], { ply: 0 });
    const nodes = game.getRawLines()[0].splice(0);
    mount(game);
    stop = initChesscomBridge(window);
    await wait(40);
    expect(boards().at(-1).moves).toEqual([]);

    game.getRawLines()[0].push(...nodes);
    window.history.replaceState(null, '', '/analysis/game/live/1/analysis');
    await wait(500);
    const last = posted.mock.calls.map((c: any) => c[0]).at(-1);
    expect(last.url).toBe('https://www.chess.com/analysis/game/live/1/analysis');
    expect(last.board.moves).toEqual(['e4', 'e5']);
    window.history.replaceState(null, '', '/analysis');
  });

  it('stays quiet when the board raises events without a new position', async () => {
    const game = fakeChesscomGame(['e4'], { ply: 1 });
    mount(game);
    stop = initChesscomBridge(window);
    await wait(40);
    const before = boards().length;
    game.emit();
    game.emit();
    await wait(40);
    expect(boards().length).toBe(before);
    game.moveBackward();
    await wait(40);
    expect(boards().at(-1).line).toEqual([]);
  });

  it('follows a replaced board element, and says so when the board is gone', async () => {
    mount(fakeChesscomGame(['e4'], { ply: 1 }));
    stop = initChesscomBridge(window);
    await wait(40);
    mount(fakeChesscomGame(['d4'], { ply: 1 }));
    await say({ type: BRIDGE_PING_TYPE });
    expect(boards().at(-1).moves).toEqual(['d4']);
    document.body.replaceChildren();
    await say({ type: BRIDGE_PING_TYPE });
    expect(boards().at(-1)).toBeNull();
  });

  it('steps through existing moves and never plays one', async () => {
    const game = fakeChesscomGame(['e4', 'e5', 'Nf3', 'Nc6'], { ply: 4 });
    mount(game);
    stop = initChesscomBridge(window);
    const go = async (direction: string, ply?: number) => {
      await say({ type: BRIDGE_NAV_TYPE, direction, ply });
      return game.getCurrentFullLine().length;
    };
    expect(await go('prev')).toBe(3);
    expect(await go('first')).toBe(0);
    expect(await go('next')).toBe(1);
    expect(await go('last')).toBe(4);
    expect(await go('ply', 2)).toBe(2);
    expect(await go('ply', 0)).toBe(0);
    expect(await go('ply', 99)).toBe(0);
    expect(await go('resign')).toBe(0);
    expect(game.move).not.toHaveBeenCalled();
  });
});
