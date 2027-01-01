// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://www.chess.com/" }

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { destroyBoardOverlay, OVERLAY_ELEMENT_ID } from '../src/boardOverlay.js';
import { BRIDGE_MARK_TYPE, BRIDGE_NAV_TYPE, CHESSCOM_EVENT_TYPE } from '../src/bridgeMessages.js';
import type { ChesscomBoardState } from '../src/chesscomBridge.js';
import { handleBridgeMessage, initContentScript, resetBridgeState } from '../src/content.js';
import {
  clearGameStatusCache,
  LOCK_OFF_MESSAGE,
  UNREADABLE_BOARD_MESSAGE,
  UNREADABLE_GAME_MESSAGE,
} from '../src/lock.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const ARROW = { type: 'HIGHLIGHT_BOARD', payload: { arrows: [{ from: 'e2', to: 'e4' }] } };

const board = (change: Partial<ChesscomBoardState> = {}): ChesscomBoardState => ({
  mode: 'observing',
  isGameOver: true,
  variant: 'chess',
  startFen: START,
  fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
  moves: ['e4', 'e5'],
  line: ['e4'],
  isVariation: false,
  ...change,
});

describe('chess.com content script', () => {
  // A change of the page is read a moment later, and by then the test page must still exist
  afterAll(() => wait(100));

  const origFetch = globalThis.fetch;
  let finished: boolean;
  let movesOfGame: string | undefined;
  let typeOfGame: string | undefined;
  let fetchMock: ReturnType<typeof vi.fn>;
  let sendMessage: ReturnType<typeof vi.fn>;
  let listeners: Array<(msg: any, sender: any, reply: (r: any) => void) => boolean>;

  const ask = (msg: any) => new Promise<any>((resolve) => listeners[0](msg, {}, resolve));
  const last = () => sendMessage.mock.calls.at(-1)?.[0].payload;
  const report = async (state: ChesscomBoardState | null, url = window.location.href) => {
    handleBridgeMessage({
      source: window,
      origin: window.location.origin,
      data: { type: CHESSCOM_EVENT_TYPE, url, board: state },
    } as any);
    await wait(60);
  };
  const boot = async (path: string) => {
    window.history.replaceState(null, '', path);
    document.body.innerHTML = '<wc-chess-board class="board"></wc-chess-board>';
    initContentScript();
    await wait(30);
  };

  beforeEach(() => {
    delete (window as any).__secondContentScriptInitialized;
    clearGameStatusCache();
    resetBridgeState();
    destroyBoardOverlay();
    finished = true;
    movesOfGame = 'mC0K';
    typeOfGame = 'chess';
    listeners = [];
    sendMessage = vi.fn().mockResolvedValue({ ack: true });
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        game: {
          id: 5,
          isFinished: finished,
          type: typeOfGame,
          moveList: movesOfGame,
          gameEndReason: 'resigned',
          pgnHeaders: { Result: finished ? '1-0' : '*', White: 'Ann', Black: 'Bob' },
        },
      }),
    }));
    globalThis.fetch = fetchMock as any;
    (globalThis as any).chrome = {
      runtime: { sendMessage, onMessage: { addListener: (fn: any) => listeners.push(fn) } },
    };
  });

  afterEach(() => {
    resetBridgeState();
    destroyBoardOverlay();
    globalThis.fetch = origFetch;
    delete (globalThis as any).chrome;
    delete (window as any).__secondContentScriptInitialized;
  });

  it('opens a finished game at the move on the board', async () => {
    await boot('/game/live/5');
    await report(board());
    expect(last()).toMatchObject({
      pageType: 'game',
      gameId: 'live-5',
      isAllowed: true,
      moves: ['e4', 'e5'],
      activeLine: ['e4'],
      activePly: 1,
      selectedMoveSan: 'e4',
      whitePlayer: 'Ann',
      blackPlayer: 'Bob',
    });
    expect(last().initialFen).toBeUndefined();
    expect(last().variant).toBeUndefined();
  });

  it('still broadcasts a position that it has only given as an answer', async () => {
    await boot('/analysis');
    sendMessage.mockClear();
    window.dispatchEvent(new MessageEvent('message', {
      source: window,
      origin: window.location.origin,
      data: { type: CHESSCOM_EVENT_TYPE, url: window.location.href, board: board({ mode: 'analysis' }) },
    } as any));
    // The panel asks before the broadcast is due, and can drop this answer.
    expect(await ask({ type: 'GET_PAGE_STATE' })).toMatchObject({ activeLine: ['e4'] });
    await wait(60);
    expect(last()).toMatchObject({ activeLine: ['e4'] });
  });

  it('stays silent when it is injected into a page that already runs it', async () => {
    await boot('/game/live/5');
    await report(board());
    sendMessage.mockClear();
    // A real second copy is a new module that has not heard from the bridge.
    vi.resetModules();
    const secondCopy = await import('../src/content.js');
    secondCopy.initContentScript();
    await wait(80);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(listeners).toHaveLength(1);
  });

  it('locks a running game, and unlocks it once chess.com confirms the end', async () => {
    finished = false;
    await boot('/game/live/5');
    await report(board({ mode: 'playing', isGameOver: false }));
    expect(last()).toMatchObject({ pageType: 'game', isAllowed: false });
    // The board says that the game ended. That alone never unlocks.
    await report(board({ mode: 'playing', isGameOver: true, line: ['e4', 'e5'] }));
    await wait(150);
    expect(last().isAllowed).toBe(false);
    finished = true;
    await vi.waitFor(() => expect(last().isAllowed).toBe(true), { timeout: 6000 });
  }, 10_000);

  it.each(['observing', 'playing'] as const)(
    'shows the live-game lock message when chess.com returns 404 for an in-progress %s game',
    async (mode) => {
      let available = false;
      fetchMock.mockImplementation(async () =>
        available
          ? {
              ok: true,
              status: 200,
              json: async () => ({
                game: {
                  id: 5,
                  isFinished: true,
                  type: 'chess',
                  moveList: 'mC0K',
                  gameEndReason: 'resigned',
                  pgnHeaders: { Result: '1-0', White: 'Ann', Black: 'Bob' },
                },
              }),
            }
          : { ok: false, status: 404, headers: new Headers() }
      );
      await boot('/game/live/5');
      await report(board({ mode, isGameOver: false }));
      expect(last()).toMatchObject({
        pageType: 'game',
        isAllowed: false,
        lockReason: LOCK_OFF_MESSAGE,
      });
      const callsWhileLive = fetchMock.mock.calls.length;
      await report(board({ mode, isGameOver: false, line: ['e4', 'e5'] }));
      expect(fetchMock.mock.calls.length).toBe(callsWhileLive);

      available = true;
      await report(board({ mode, isGameOver: true, line: ['e4', 'e5'] }));
      await vi.waitFor(() => expect(last().isAllowed).toBe(true), { timeout: 4000 });
    },
    10_000
  );

  it('locks a game in play even when its first moves are those of the verified game', async () => {
    await boot('/game/live/5');
    await report(board({ mode: 'playing', isGameOver: false }));
    expect(last()).toMatchObject({ isAllowed: false, lockReason: LOCK_OFF_MESSAGE });
  });

  it('calls a finished variant game a variant, not a live game', async () => {
    typeOfGame = 'kingofthehill';
    await boot('/game/live/5');
    await report(board({ mode: 'playing', variant: 'kingofthehill' }));
    expect(last()).toMatchObject({ isAllowed: true, variant: 'kingOfTheHill', moves: [] });
    expect(last().fen).toBeUndefined();
  });

  it('locks when a new game is being played on a page that was verified', async () => {
    await boot('/game/live/5');
    await report(board({ mode: 'playing' }));
    expect(last().isAllowed).toBe(true);
    await report(board({ mode: 'playing', isGameOver: false, moves: ['d4'], line: ['d4'] }));
    expect(last()).toMatchObject({ pageType: 'game', isAllowed: false });
    expect((await ask(ARROW)).ok).toBe(false);
  });

  it('locks an analysis address while the board is in play', async () => {
    await boot('/analysis');
    await report(board({ mode: 'playing', isGameOver: false }));
    expect(last().isAllowed).toBe(false);
  });

  it.each([
    ['an unknown board mode', '/game/live/5', { mode: 'arena' }, UNREADABLE_BOARD_MESSAGE],
    ['a board without a mode', '/analysis', { mode: undefined }, UNREADABLE_BOARD_MESSAGE],
    ['a watched game on an analysis address', '/analysis', { mode: 'observing' }, LOCK_OFF_MESSAGE],
    ['a watched game that still runs', '/game/live/5', { mode: 'observing', isGameOver: false }, LOCK_OFF_MESSAGE],
  ])('locks on %s', async (_name, path, change, lockReason) => {
    await boot(path);
    await report(board(change));
    expect(last()).toMatchObject({ isAllowed: false, lockReason });
    expect(last().moves ?? []).toEqual([]);
  });

  it.each(['chess', 'chess960', undefined])('says so when the moves of a finished game of type %s cannot be read', async (type) => {
    movesOfGame = undefined;
    typeOfGame = type;
    await boot('/game/live/5');
    await report(board({ moves: ['c4', 'c5'], line: ['c4'] }));
    expect(last()).toMatchObject({ isAllowed: false, lockReason: UNREADABLE_GAME_MESSAGE });
    expect(last().fen).toBeUndefined();
    await report(board({ mode: 'playing', isGameOver: false }));
    expect(last()).toMatchObject({ isAllowed: false, lockReason: LOCK_OFF_MESSAGE });
  });

  it('shows no move while the board still holds another game', async () => {
    await boot('/game/live/5');
    await report(board({ moves: ['c4', 'c5'], line: ['c4'] }));
    expect(last()).toMatchObject({ isAllowed: true, moves: [] });
    expect(last().selectedMoveSan).toBeUndefined();
  });

  it('reads variations, custom starts and unsupported variants on the analysis board', async () => {
    const start = '4k3/8/8/8/8/8/4P3/4K2R w K - 0 1';
    await boot('/analysis');
    expect(fetchMock).not.toHaveBeenCalled();
    await report(board({ mode: 'analysis', isGameOver: false, startFen: start, moves: ['Rh8+'], line: ['Kf1'], isVariation: true }));
    expect(last()).toMatchObject({ isAllowed: true, initialFen: start, activeLine: ['Kf1'], activeIsVariation: true });
    await report(board({ mode: 'analysis', variant: 'kingofthehill' }));
    expect(last().variant).toBe('kingOfTheHill');
  });

  it('ignores a board report for another address', async () => {
    await boot('/analysis');
    await report(board({ mode: 'analysis' }), 'https://www.chess.com/game/live/9');
    expect(last().moves).toEqual([]);
  });

  it('draws arrows on the chess.com board and follows a flipped board', async () => {
    await boot('/analysis');
    await report(board({ mode: 'analysis' }));
    expect((await ask(ARROW)).ok).toBe(true);
    const path = () => document.querySelector(`wc-chess-board > #${OVERLAY_ELEMENT_ID} path`)!.getAttribute('d');
    const upright = path();
    document.querySelector('wc-chess-board')!.classList.add('flipped');
    await wait(20);
    expect(path()).not.toBe(upright);
  });

  it('sends board steps to the page bridge', async () => {
    await boot('/analysis');
    await report(board({ mode: 'analysis' }));
    const posted = vi.spyOn(window, 'postMessage');
    expect((await ask({ type: 'NAVIGATE_MOVE', direction: 'ply', ply: 1 })).ok).toBe(true);
    expect(posted).toHaveBeenCalledWith({ type: BRIDGE_NAV_TYPE, direction: 'ply', ply: 1 }, 'https://www.chess.com');
    posted.mockRestore();
  });

  it('explains with E from the board, but not while someone types or when the page uses the key', async () => {
    await boot('/analysis');
    await report(board({ mode: 'analysis' }));
    const count = () => sendMessage.mock.calls.filter(([m]) => m.type === 'COMMAND_EXPLAIN_MOVE').length;
    const press = (target: EventTarget, init: KeyboardEventInit = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true, composed: true, cancelable: true, ...init }));
    press(document.body);
    expect(count()).toBe(1);
    document.body.insertAdjacentHTML('beforeend', '<input id="chat"><div id="note" contenteditable="true"><b>x</b></div>');
    press(document.querySelector('#chat')!);
    press(document.querySelector('#note b')!);
    press(document.body, { ctrlKey: true });
    press(document.body, { repeat: true });
    document.body.addEventListener('keydown', (e) => e.preventDefault(), { once: true });
    press(document.body);
    expect(count()).toBe(1);
  });

  it('lets the board draw the arrows when it can, and else draws them over it', async () => {
    await boot('/analysis');
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const marks = () => post.mock.calls.map(([m]) => m).filter((m) => m.type === BRIDGE_MARK_TYPE).at(-1)?.marks;
    await report(board({ mode: 'analysis', canMark: true }));
    await ask(ARROW);
    expect(marks().arrows).toEqual([{ from: 'e2', to: 'e4', color: 'rgba(229,192,123,0.82)' }]);
    expect(document.querySelector('.second-overlay-arrow')).toBeNull();
    await ask({ type: 'CLEAR_BOARD_HIGHLIGHT' });
    expect(marks()).toEqual({ arrows: [], squares: [] });
    await ask(ARROW);
    await report(board({ mode: 'analysis', canMark: false }));
    expect(document.querySelector('.second-overlay-arrow')).not.toBeNull();
    // One picture without marks: nobody knows where its squares are
    await ask({ type: 'CLEAR_BOARD_HIGHLIGHT' });
    document.querySelector('wc-chess-board')!.prepend(document.createElement('canvas'));
    expect(await ask(ARROW)).toEqual({ ok: false });
    expect(document.querySelector('.second-overlay-arrow')).toBeNull();
    post.mockRestore();
  });

  it('does not explain with E during a live game', async () => {
    await boot('/game/live/1001');
    await report(board({ mode: 'playing', isGameOver: false }), 'https://www.chess.com/game/live/1001');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    expect(sendMessage.mock.calls.some(([m]) => m.type === 'COMMAND_EXPLAIN_MOVE')).toBe(false);
  });
});
