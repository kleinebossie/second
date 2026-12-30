// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://lichess.org/" }

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearApiGameCache,
  getPageState,
  handleBridgeMessage,
  initContentScript,
  resetBridgeState,
} from '../src/content.js';
import { LICHESS_EVENT_TYPE } from '../src/bridgeMessages.js';
import { clearGameStatusCache } from '../src/lock.js';
import {
  destroyBoardOverlay,
  hasActiveBoardHighlight,
  OVERLAY_ELEMENT_ID,
} from '../src/boardOverlay.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const BOARD = `
  <main class="analyse variant-standard">
    <div class="main-board"><div class="cg-wrap orientation-white"><cg-container><cg-board></cg-board></cg-container></div></div>
    <div class="analyse__moves"><div class="tview2 tview2-column">
      <move p="aa" class="active"><san>e4</san></move><move p="aabb"><san>e5</san></move><move p="aabbcc"><san>Nf3</san></move>
    </div></div>
  </main>`;

const ARROW = { type: 'HIGHLIGHT_BOARD', payload: { arrows: [{ from: 'e2', to: 'e4' }] } };

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

describe('Content script fair-play lock', () => {
  const origFetch = globalThis.fetch;
  let sendMessage: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let listeners: Array<(msg: any, sender: any, sendResponse: (r: any) => void) => boolean>;

  const ask = (msg: any) => new Promise<any>((resolve) => listeners[0](msg, {}, resolve));
  const states = () => sendMessage.mock.calls.map((c) => c[0].payload);
  const boot = async (path: string, html = BOARD) => {
    window.history.replaceState(null, '', path);
    document.body.innerHTML = html;
    initContentScript();
    await wait(20);
  };

  beforeEach(() => {
    delete (window as any).__secondContentScriptInitialized;
    clearGameStatusCache();
    clearApiGameCache();
    resetBridgeState();
    destroyBoardOverlay();
    listeners = [];
    sendMessage = vi.fn().mockResolvedValue({ ack: true });
    fetchMock = vi.fn(async () => jsonResponse({ status: 'started' }));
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
    document.body.className = '';
  });

  it('locks the panel at once on an unverified game, without waiting for the API', async () => {
    let answer!: (v: unknown) => void;
    fetchMock.mockImplementation(() => new Promise((r) => (answer = r)));

    await boot('/SlowAPI1');
    expect(states()).toHaveLength(1);
    expect(states()[0]).toMatchObject({ isAllowed: false, pageType: 'game', gameId: 'SlowAPI1' });

    answer(jsonResponse({ status: 'mate', moves: 'e4 e5 Nf3' }));
    await wait(20);
    expect(states().at(-1).isAllowed).toBe(true);
  });

  it('still delivers the unlock when a page query and a broadcast verify the same game together', async () => {
    let answer!: (v: unknown) => void;
    fetchMock.mockImplementation(() => new Promise((r) => (answer = r)));
    await boot('/SlowAPI2');

    // The panel drops this reply when a broadcast lands first, so the broadcast must also unlock it.
    const reply = ask({ type: 'GET_PAGE_STATE' });
    answer(jsonResponse({ status: 'mate', moves: 'e4 e5 Nf3' }));
    expect((await reply).isAllowed).toBe(true);
    await wait(20);
    expect(states().at(-1).isAllowed).toBe(true);
  });

  it('locks at once when the panel switches to a tab with a live game', async () => {
    await boot('/LiveTab1');
    clearGameStatusCache(); // the 5s live cache has expired by the time the user comes back
    const before = states().length;
    let answer!: (v: unknown) => void;
    fetchMock.mockImplementation(() => new Promise((r) => (answer = r)));
    const reply = ask({ type: 'GET_PAGE_STATE' });
    await wait(10);
    expect(states().slice(before).map((s) => s.isAllowed)).toEqual([false]);
    answer(jsonResponse({ status: 'started' }));
    expect((await reply).isAllowed).toBe(false);
  });

  it('says that a check failed, stays locked, and opens a finished game on the next try', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    await boot('/Flaky001');
    expect(states().at(-1)).toMatchObject({ isAllowed: false, lockReason: expect.stringContaining('Could not check') });

    fetchMock.mockResolvedValue(jsonResponse({ status: 'mate', moves: 'e4 e5 Nf3' }));
    await wait(3_100);
    expect(states().at(-1).isAllowed).toBe(true);
  });

  it('stays locked when the next try says that the game is live', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    await boot('/Flaky002');
    await wait(3_100);
    expect(states().at(-1)).toMatchObject({ isAllowed: false, lockReason: expect.stringContaining('live games') });
    expect(states().some((s) => s.isAllowed)).toBe(false);
  });

  it('removes arrows when a page query is the first to notice a new page', async () => {
    await boot('/analysis');
    await ask(ARROW);
    window.history.replaceState(null, '', '/storm');
    expect((await ask({ type: 'GET_PAGE_STATE' })).isAllowed).toBe(false);
    expect(hasActiveBoardHighlight()).toBe(false);
  });

  it('answers a page query with a lock when the page cannot be read', async () => {
    await boot('/analysis');
    const spy = vi.spyOn(document, 'querySelector').mockImplementation(() => {
      throw new Error('boom');
    });
    const reply = await ask({ type: 'GET_PAGE_STATE' });
    spy.mockRestore();
    expect(reply).toMatchObject({ isAllowed: false });
  });

  it('makes no Lichess API request on a game page while no panel is listening', async () => {
    sendMessage.mockRejectedValue(new Error('Receiving end does not exist'));
    await boot('/NoPanel1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never reports the old page as allowed when the URL changes during verification', async () => {
    let answer!: (v: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    window.history.replaceState(null, '', '/Finish01');
    document.body.innerHTML = BOARD;

    const pending = getPageState(fetchMock as any);
    window.history.replaceState(null, '', '/training/abcde');
    answer(jsonResponse({ status: 'mate', moves: 'e4 e5 Nf3' }));

    expect(await pending).toMatchObject({ isAllowed: false, pageType: 'puzzle' });
  });

  it('refuses arrows on a game that is not the one that was verified', async () => {
    await boot('/analysis');
    expect(await ask(ARROW)).toEqual({ ok: true });
    await ask({ type: 'CLEAR_BOARD_HIGHLIGHT' });

    window.history.replaceState(null, '', '/LiveGam2'); // pushState: no popstate, no DOM change yet
    expect(await ask(ARROW)).toEqual({ ok: false });
    expect(hasActiveBoardHighlight()).toBe(false);
  });

  it('locks and clears arrows on a pushState navigation with no DOM change', async () => {
    const nav = new EventTarget();
    (window as any).navigation = nav;
    try {
      await boot('/analysis');
      await ask(ARROW);
      expect(hasActiveBoardHighlight()).toBe(true);

      window.history.pushState(null, '', '/training/abcde');
      nav.dispatchEvent(new Event('currententrychange'));
      expect(hasActiveBoardHighlight()).toBe(false);
      await wait(120);
      expect(states().at(-1)).toMatchObject({ isAllowed: false, pageType: 'puzzle' });
    } finally {
      delete (window as any).navigation;
    }
  });

  it.each([
    ['broadcast shown under a study URL', '/study/AbCd1234/EfGh5678', BOARD.replace('analyse ', 'analyse is-relay ')],
    ['round board under an analysis URL', '/analysis', `<div class="round__app variant-standard"></div>${BOARD}`],
    ['puzzle under an analysis URL', '/analysis', `<main class="puzzle"></main>${BOARD}`],
    ['storm under an analysis URL', '/analysis', `<main class="storm"></main>${BOARD}`],
  ])('locks a %s', async (_name, path, html) => {
    window.history.replaceState(null, '', path);
    document.body.innerHTML = html;
    expect((await getPageState(fetchMock as any)).isAllowed).toBe(false);
  });

  it('locks a study that turns into a broadcast while open', async () => {
    await boot('/study/AbCd1234/EfGh5678');
    await ask(ARROW);
    expect(hasActiveBoardHighlight()).toBe(true);
    document.querySelector('main')!.classList.add('is-relay');
    await wait(90);
    expect(states().at(-1).isAllowed).toBe(false);
    expect(hasActiveBoardHighlight()).toBe(false);
  });

  it('verifies again when the page comes back from the back/forward cache', async () => {
    await boot('/analysis');
    const before = states().length;
    window.dispatchEvent(new Event('pagehide'));
    const show = new Event('pageshow');
    Object.defineProperty(show, 'persisted', { value: true });
    window.dispatchEvent(show);
    expect(await ask(ARROW)).toEqual({ ok: false });
    await wait(120);
    expect(states().length).toBe(before + 1);
  });

  it('drops arrows and permission when reading the page throws', async () => {
    await boot('/analysis');
    await ask(ARROW);
    const spy = vi.spyOn(document, 'querySelector').mockImplementation(() => {
      throw new Error('boom');
    });
    document.querySelectorAll('move')[1].setAttribute('p', 'aaxx');
    await wait(90);
    spy.mockRestore();
    expect(hasActiveBoardHighlight()).toBe(false);
    expect(await ask(ARROW)).toEqual({ ok: false });
  });

  it('does not poll the API on every board change of a live game', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await boot('/LiveGam3', `<div class="round__app"><div class="main-board"><div class="cg-wrap"></div></div></div>`);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 3; i++) {
        vi.setSystemTime(Date.now() + 6_000); // past the 5s live cache
        document.querySelector('.round__app')!.appendChild(document.createElement('p'));
        await wait(70);
      }
      expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(2);
      // The slow fallback check still runs, so an unrecognised end screen can unlock.
      vi.setSystemTime(Date.now() + 30_000);
      document.querySelector('.round__app')!.appendChild(document.createElement('p'));
      for (let i = 0; i < 20 && fetchMock.mock.calls.length < 2; i++) await wait(70);
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Content script arrows and URL hash updates', () => {
  let listeners: any[];
  let sendMessage: ReturnType<typeof vi.fn>;
  const ask = (msg: any) => new Promise<any>((resolve) => listeners[0](msg, {}, resolve));

  beforeEach(async () => {
    delete (window as any).__secondContentScriptInitialized;
    resetBridgeState();
    destroyBoardOverlay();
    listeners = [];
    sendMessage = vi.fn().mockResolvedValue({ ack: true });
    (globalThis as any).chrome = {
      runtime: { sendMessage, onMessage: { addListener: (fn: any) => listeners.push(fn) } },
    };
    window.history.replaceState(null, '', '/analysis');
    document.body.innerHTML = BOARD;
    initContentScript();
    await wait(20);
    await ask(ARROW);
  });

  afterEach(() => {
    resetBridgeState();
    destroyBoardOverlay();
    delete (globalThis as any).chrome;
    delete (window as any).__secondContentScriptInitialized;
  });

  it('keeps arrows when Lichess only writes the current ply into the URL hash', async () => {
    window.history.replaceState(null, '', '#1');
    document.body.appendChild(document.createElement('div'));
    await wait(120);
    expect(hasActiveBoardHighlight()).toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('removes arrows as soon as the move changes, even while moves keep changing', async () => {
    const moves = document.querySelectorAll('move');
    for (let i = 0; i < 4; i++) {
      moves[i % 3].classList.remove('active');
      moves[(i + 1) % 3].classList.add('active');
      await wait(20); // faster than the broadcast debounce
      expect(document.getElementById(OVERLAY_ELEMENT_ID)?.childNodes.length ?? 0).toBe(0);
    }
  });

  it('ignores bridge messages from another page when unlocking', async () => {
    window.history.replaceState(null, '', '/training/abcde');
    handleBridgeMessage(
      new MessageEvent('message', {
        source: window,
        origin: window.location.origin,
        data: { type: LICHESS_EVENT_TYPE, url: 'https://lichess.org/analysis', hasLichessApi: true, hasAnalysisApi: true },
      })
    );
    expect((await getPageState(vi.fn() as any)).isAllowed).toBe(false);
  });
});
