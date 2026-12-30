// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://lichess.org/" }

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearGameStatusCache,
  evaluatePageAccess,
  LOCK_OFF_MESSAGE,
} from '../src/lock.js';
import {
  clearApiGameCache,
  getPageState,
  handleBridgeMessage,
  initContentScript,
  resetBridgeState,
} from '../src/content.js';
import {
  LICHESS_EVENT_TYPE,
} from '../src/bridgeMessages.js';
import {
  destroyBoardOverlay,
  hasActiveBoardHighlight,
} from '../src/boardOverlay.js';
import { stateFromLichessApi } from '../src/sidepanel/pageAccess.js';
import { resolveMoveContext } from '../src/core/moveResolution.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Page lock and position', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    delete (window as any).__secondContentScriptInitialized;
    clearGameStatusCache();
    clearApiGameCache();
    resetBridgeState();
    destroyBoardOverlay();
  });

  afterEach(() => {
    resetBridgeState();
    destroyBoardOverlay();
    globalThis.fetch = origFetch;
    delete (globalThis as any).chrome;
    delete (window as any).__secondContentScriptInitialized;
    document.body.innerHTML = '';
  });

  // First: the page scripts of later tests keep listening in this window
  it('keeps the selected move after popstate on the same page', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ack: true });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'RoundPly',
        status: 'mate',
        moves: 'e4 e5 Nf3 Nc6 Bb5 a6',
      }),
    }));
    globalThis.fetch = fetchMock as any;
    (globalThis as any).chrome = {
      runtime: { sendMessage, onMessage: { addListener: vi.fn() } },
    };

    window.history.replaceState(null, '', '/RoundPly');
    // Round page with scrambled move list (no <move> nodes), relying on bridge.ply
    document.body.innerHTML = `<div class="round__app"><div class="main-board"><div class="cg-wrap"></div></div></div>`;

    initContentScript();
    await wait(30);

    // Bridge reports user stepped to ply 2 (1... e5)
    handleBridgeMessage({
      source: window,
      origin: window.location.origin,
      data: {
        type: LICHESS_EVENT_TYPE,
        url: window.location.href,
        hasLichessApi: true,
        hasAnalysisApi: false,
        ply: 2,
      },
    } as any);
    await wait(60);
    expect(sendMessage.mock.calls.at(-1)?.[0].payload).toMatchObject({
      activePly: 2,
      selectedMoveSan: 'e5',
    });

    // Browser fires popstate on same page (no URL path change, no hash)
    window.dispatchEvent(new PopStateEvent('popstate'));
    await wait(120);

    expect(sendMessage.mock.calls.at(-1)?.[0].payload).toMatchObject({
      activePly: 2,
      selectedMoveSan: 'e5',
    });
  });

  it('stays locked when a live game with the number of a finished daily game can be running', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith('/callback/live/game/42')) {
        // Chess.com returns 404 while a live game is in progress
        return { ok: false, status: 404, headers: new Headers() };
      }
      if (url.endsWith('/callback/daily/game/42')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            game: {
              id: 42,
              isFinished: true,
              type: 'chess',
              moveList: 'mC0K',
              gameEndReason: 'resigned',
              pgnHeaders: { Result: '1-0', White: 'DailyW', Black: 'DailyB' },
            },
          }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    }) as any;

    const access = await evaluatePageAccess('https://www.chess.com/game/42', fetchFn);
    expect(access.allowed).toBe(false);
  });

  it('unlocks a game that already showed its end while the site still said it runs', async () => {
    vi.useFakeTimers();
    try {
      let apiCaughtUp = false;
      const sendMessage = vi.fn().mockResolvedValue({ ack: true });
      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'EndGame1',
          status: apiCaughtUp ? 'mate' : 'started',
          moves: 'e4 e5 Nf3',
        }),
      }));
      globalThis.fetch = fetchMock as any;
      (globalThis as any).chrome = {
        runtime: { sendMessage, onMessage: { addListener: vi.fn() } },
      };

      window.history.replaceState(null, '', '/EndGame1');
      // Game JUST ended: DOM already has .result-wrap .result, but Lichess export API still says 'started' briefly
      document.body.innerHTML = `
        <div class="round__app">
          <div class="result-wrap"><p class="result">1-0</p><p class="status">Checkmate</p></div>
        </div>`;

      initContentScript();
      await vi.advanceTimersByTimeAsync(100);
      expect(sendMessage.mock.calls.at(-1)?.[0].payload).toMatchObject({
        isAllowed: false,
        lockReason: LOCK_OFF_MESSAGE,
      });

      // API catches up 500ms later; no further DOM mutations happen because game already ended
      apiCaughtUp = true;
      await vi.advanceTimersByTimeAsync(15_000);

      expect(sendMessage.mock.calls.at(-1)?.[0].payload.isAllowed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts the move in the address from the start position', () => {
    const customFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 20';
    // startPlyOf(customFen) === (20 - 1) * 2 = 38. Hash #40 means 2nd half-move (moves[1] = 'd6')
    const moves = ['O-O', 'd6', 'c3', 'O-O', 'd4', 'Bb6'];
    const state = stateFromLichessApi('https://lichess.org/AbCd1234#40', 'AbCd1234', {
      moves,
      initialFen: customFen,
    });
    expect(state.activePly).toBe(2);
    expect(state.selectedMoveSan).toBe('d6');
  });

  it('does not play a move of the other side on the position after the move', () => {
    // Position AFTER White just played 5. O-O (now Black to move, and Black can also play O-O!)
    const fenAfterWhiteCastles = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 5 5';
    // Suppose replay breaks (e.g. custom start position missing initialFen, or variation mismatch)
    const ctx = resolveMoveContext(['Qh5', 'O-O'], 2, 'O-O', fenAfterWhiteCastles);
    expect(ctx.moveUci).not.toBe('e8g8');
  });

  it('removes arrows when another position without moves is loaded', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ack: true });
    let onMsgListener: any;
    (globalThis as any).chrome = {
      runtime: { sendMessage, onMessage: { addListener: (fn: any) => (onMsgListener = fn) } },
    };

    window.history.replaceState(null, '', '/analysis');
    document.body.innerHTML = `
      <main class="analyse variant-standard">
        <div class="main-board"><div class="cg-wrap orientation-white"><cg-container><cg-board></cg-board></cg-container></div></div>
        <div class="analyse__fen"><input value="4k3/8/8/8/8/8/4P3/4K2R w K - 0 1" /></div>
      </main>`;

    initContentScript();
    await wait(30);

    // Draw arrow for FEN 1
    await new Promise((resolve) =>
      onMsgListener({ type: 'HIGHLIGHT_BOARD', payload: { arrows: [{ from: 'h1', to: 'h8' }] } }, {}, resolve)
    );
    expect(hasActiveBoardHighlight()).toBe(true);

    // User loads FEN 2 (still ply 0, no moves) via bridge event
    handleBridgeMessage({
      source: window,
      origin: window.location.origin,
      data: {
        type: LICHESS_EVENT_TYPE,
        url: window.location.href,
        hasLichessApi: true,
        hasAnalysisApi: true,
        fen: '6k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1',
        path: '',
      },
    } as any);
    await wait(80);

    expect(hasActiveBoardHighlight()).toBe(false);
  });

  it('offers nothing for a variation that cannot be read', async () => {
    const customStart = '4k3/8/8/8/8/8/4P3/4K2R w K - 0 1';
    window.history.replaceState(null, '', '/study/AbCd1234/EfGh5678');
    // Study has a custom start FEN (from PGN textarea) and Share tab closed (no fen input),
    // and the active move is inside a variation whose parent path "aa" is collapsed/missing.
    document.body.innerHTML = `
      <main class="analyse variant-standard">
        <textarea class="pgn">[FEN "${customStart}"]\n1. O-O</textarea>
        <div class="analyse__moves"><div class="tview2 tview2-inline">
          <move class="mainline" p="bb"><san>O-O</san></move>
          <interrupt><line><move class="active" p="aacc"><san>Kf1</san></move></line></interrupt>
        </div></div>
      </main>`;

    const state = await getPageState(vi.fn() as any);
    expect(state.activeIsVariation).toBe(true);
    expect(state.fen).toBeUndefined();
    expect(state.moves).toEqual([]);
    expect(state.initialFen).toBeUndefined();
  });
});
