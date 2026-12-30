// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://www.chess.com/" }

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { destroyBoardOverlay, hasActiveBoardHighlight } from '../src/boardOverlay.js';
import { CHESSCOM_EVENT_TYPE } from '../src/bridgeMessages.js';
import type { ChesscomBoardState } from '../src/chesscomBridge.js';
import { handleBridgeMessage, initContentScript, resetBridgeState } from '../src/content.js';
import { clearGameStatusCache } from '../src/lock.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const ARROW = { type: 'HIGHLIGHT_BOARD', payload: { arrows: [{ from: 'e2', to: 'e4' }] } };

const board = (change: Partial<ChesscomBoardState> = {}): ChesscomBoardState => ({
  mode: 'playing',
  isGameOver: true,
  variant: 'chess',
  startFen: START,
  fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
  moves: ['e4', 'e5'],
  line: ['e4'],
  isVariation: false,
  ...change,
});

describe('chess.com page lock', () => {
  const origFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;
  let sendMessage: ReturnType<typeof vi.fn>;
  let listeners: Array<(msg: any, sender: any, reply: (r: any) => void) => boolean>;

  const ask = (msg: any) => new Promise<any>((resolve) => listeners[0](msg, {}, resolve));

  beforeEach(() => {
    delete (window as any).__secondContentScriptInitialized;
    clearGameStatusCache();
    resetBridgeState();
    destroyBoardOverlay();
    listeners = [];
    sendMessage = vi.fn().mockResolvedValue({ ack: true });
    fetchMock = vi.fn(async () => ({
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
    }));
    globalThis.fetch = fetchMock as any;
    (globalThis as any).chrome = {
      runtime: { sendMessage, onMessage: { addListener: (fn: any) => listeners.push(fn) } },
    };
  });

  // The page sends its state a moment later. That needs a document that is still there.
  afterAll(() => wait(100));

  afterEach(() => {
    resetBridgeState();
    destroyBoardOverlay();
    globalThis.fetch = origFetch;
    delete (globalThis as any).chrome;
    delete (window as any).__secondContentScriptInitialized;
    document.body.innerHTML = '';
  });

  it('refuses arrows at once when a rematch starts on the same address', async () => {
    window.history.replaceState(null, '', '/game/live/5');
    document.body.innerHTML = '<wc-chess-board class="board"></wc-chess-board>';
    initContentScript();
    await wait(30);

    // Finished game verified and unlocked
    handleBridgeMessage({
      source: window,
      origin: window.location.origin,
      data: { type: CHESSCOM_EVENT_TYPE, url: window.location.href, board: board({ mode: 'playing', isGameOver: true }) },
    } as any);
    await wait(60);
    expect(sendMessage.mock.calls.at(-1)?.[0].payload.isAllowed).toBe(true);

    // Rematch starts on the same URL: bridge reports mode: 'playing', isGameOver: false
    handleBridgeMessage({
      source: window,
      origin: window.location.origin,
      data: {
        type: CHESSCOM_EVENT_TYPE,
        url: window.location.href,
        board: board({ mode: 'playing', isGameOver: false, moves: ['d4'], line: ['d4'] }),
      },
    } as any);

    // Immediately (within the 25ms debounce window), side panel sends HIGHLIGHT_BOARD
    const res = await ask(ARROW);
    expect(res.ok).toBe(false);
    expect(hasActiveBoardHighlight()).toBe(false);
  });

  it('ignores a malformed board message', async () => {
    window.history.replaceState(null, '', '/analysis');
    document.body.innerHTML = '<wc-chess-board class="board"></wc-chess-board>';
    initContentScript();
    await wait(30);

    handleBridgeMessage({
      source: window,
      origin: window.location.origin,
      data: { type: CHESSCOM_EVENT_TYPE, url: window.location.href, board: board({ mode: 'analysis' }) },
    } as any);
    await wait(60);
    expect((await ask(ARROW)).ok).toBe(true);
    expect(hasActiveBoardHighlight()).toBe(true);

    // Untrusted/malformed page message missing `line` and `moves` arrays
    expect(() =>
      handleBridgeMessage({
        source: window,
        origin: window.location.origin,
        data: { type: CHESSCOM_EVENT_TYPE, url: window.location.href, board: { mode: 'analysis' } },
      } as any)
    ).not.toThrow();
  });

});
