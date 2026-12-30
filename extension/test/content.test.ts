// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://lichess.org/" }

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fetchLichessGameApi, clearApiGameCache, navigateLichessMove, getPageState, broadcastState, initContentScript, handleBridgeMessage, resetBridgeState } from '../src/content.js';
import { extractMovesFromDom, extractFenFromDom, extractInitialFenFromUrlAndDom, isLikelyFen, hasLichessGameEndCueInDom } from '../src/lichessPage.js';
import { BRIDGE_NAV_TYPE, LICHESS_EVENT_TYPE } from '../src/bridgeMessages.js';
import { clearGameStatusCache } from '../src/lock.js';
import { OVERLAY_ELEMENT_ID, destroyBoardOverlay } from '../src/boardOverlay.js';

describe('Content Script: Lichess API & Move Extraction', () => {
  beforeEach(() => {
    clearApiGameCache();
    clearGameStatusCache();
    resetBridgeState();
  });

  it('fetches and parses official game moves and metadata from Lichess API', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'AbCd1234',
        moves: 'e4 e5 Nf3 Nc6 Bb5 a6',
        players: {
          white: { user: { name: 'PlayerOne' } },
          black: { user: { name: 'PlayerTwo' } },
        },
        opening: { name: 'Ruy Lopez, Morphy Defense' },
      }),
    });

    const data = await fetchLichessGameApi('AbCd1234', mockFetch as any);

    expect(data).not.toBeNull();
    expect(data?.moves).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6']);
    expect(data?.whitePlayer).toBe('PlayerOne');
    expect(data?.blackPlayer).toBe('PlayerTwo');
    expect(data?.opening).toBe('Ruy Lopez, Morphy Defense');
  });

  it('caches API game data and avoids redundant fetches', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        moves: 'd4 d5 c4',
      }),
    });

    const d1 = await fetchLichessGameApi('Game1234', mockFetch as any);
    const d2 = await fetchLichessGameApi('Game1234', mockFetch as any);

    expect(d1?.moves).toEqual(['d4', 'd5', 'c4']);
    expect(d2?.moves).toEqual(['d4', 'd5', 'c4']);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('handles API errors gracefully by returning null', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
    });

    const data = await fetchLichessGameApi('NotFound1', mockFetch as any);
    expect(data).toBeNull();
  });

  it('extracts initialFen and variant from Chess960 / From-Position API responses', async () => {
    const customFen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        moves: 'Nf3 Nc6',
        initialFen: customFen,
        variant: { key: 'fromPosition' },
      }),
    });

    const data = await fetchLichessGameApi('PosGame1', mockFetch as any);
    expect(data?.initialFen).toBe(customFen);
    expect(data?.variant).toBe('fromPosition');
  });

  it('extracts initialFen from PGN FEN header when initialFen field is absent', async () => {
    const customFen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        moves: 'e4',
        pgn: `[Event "Rated"]\n[FEN "${customFen}"]\n\n1. e4`,
      }),
    });

    const data = await fetchLichessGameApi('PgnGame1', mockFetch as any);
    expect(data?.initialFen).toBe(customFen);
  });

  it('enforces HTTP 429 cooldown in fetchLichessGameApi', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      headers: { get: () => '30' },
    });

    const d1 = await fetchLichessGameApi('RateApi1', mockFetch as any);
    const d2 = await fetchLichessGameApi('RateApi2', mockFetch as any);
    expect(d1).toBeNull();
    expect(d2).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('Content Script: Lichess move-list extraction', () => {
  const mainline: Array<{ path: string; san: string; ply: number }> = (() => {
    const sans = [
      'e4', 'c6', 'd3', 'd5', 'exd5', 'cxd5', 'Nc3', 'e5', 'Nf3', 'Nc6',
      'd4', 'exd4', 'Nxd4', 'Nf6', 'Nxc6', 'bxc6', 'Bg5', 'Bb4', 'Bxf6',
      'Qxf6', 'Qd2', 'd4', 'Qe2+', 'Qe6', 'Qxe6+', 'Bxe6', 'Kd2', 'dxc3+',
      'bxc3', 'Bc5', 'f3',
    ];
    const ids = [
      '00', '01', '02', '03', '04', '05', '06', '07', '08', '0a', '0b',
      '0c', '0d', '0e', '0f', '10', '11', '12', '13', '14', '15', '16',
      '17', '18', '19', '1a', '1b', '1c', '1d', '1e', '1f',
    ];
    let path = '';
    return sans.map((san, i) => {
      path += ids[i];
      return { path, san, ply: i + 1 };
    });
  })();

  function moveMarkup(
    path: string,
    san: string,
    opts: { mainline?: boolean; active?: boolean; current?: boolean; evalText?: string } = {}
  ): string {
    const classes = [
      opts.mainline ? 'mainline' : '',
      opts.active ? 'active' : '',
      opts.current ? 'current' : '',
      san.endsWith('?!') ? 'inaccuracy' : '',
    ]
      .filter(Boolean)
      .join(' ');
    return `<move p="${path}" class="${classes}"><index>${Math.ceil((path.length / 2 + 1) / 2)}.</index><san>${san.replace(/[?!]+$/, '')}</san><glyph>${san.match(/[?!]+$/)?.[0] || ''}</glyph><eval>${opts.evalText || '+0.1'}</eval></move>`;
  }

  function buildMoveList(activePath?: string, currentPath?: string): void {
    const prefix = mainline.slice(0, 8); // e4 ... e5
    const variationPrefix = prefix[prefix.length - 1].path + '09';
    const variationMoves = [
      { path: variationPrefix, san: 'd4' },
      { path: variationPrefix + '0a', san: 'e4' },
      { path: variationPrefix + '0a0b', san: 'f3' },
      { path: variationPrefix + '0a0b0c', san: 'Nf6' },
      { path: variationPrefix + '0a0b0c0d', san: 'fxe4' },
      { path: variationPrefix + '0a0b0c0d0e', san: 'Nxe4' },
    ];

    const parts: string[] = ['<div class="analyse__moves"><div class="tview2 tview2-inline">'];
    for (const move of mainline.slice(0, 9)) {
      parts.push(
        moveMarkup(move.path, move.san + (move.san === 'Nf3' ? '?!' : ''), {
          mainline: true,
          active: move.path === activePath,
          current: move.path === currentPath,
        })
      );
    }
    parts.push('<comment>Inaccuracy. d4 was best.</comment>');
    parts.push('<interrupt><lines><line>');
    for (const move of variationMoves) {
      parts.push(
        moveMarkup(move.path, move.san, {
          active: move.path === activePath,
          current: move.path === currentPath,
        })
      );
    }
    parts.push('</line></lines></interrupt>');
    for (const move of mainline.slice(9)) {
      parts.push(
        moveMarkup(move.path, move.san, {
          mainline: true,
          active: move.path === activePath,
          current: move.path === currentPath,
        })
      );
    }
    parts.push('</div></div>');
    document.body.innerHTML = parts.join('');
  }

  it('extracts only mainline moves and ignores variation lines', () => {
    buildMoveList();

    const result = extractMovesFromDom();
    expect(result.moves[0]).toBe('e4');
    expect(result.moves[9]).toBe('Nc6');
    expect(result.moves[23]).toBe('Qe6');
    expect(result.moves).toHaveLength(mainline.length);
    // Variation moves must not leak into the game move list.
    expect(result.moves).not.toContain('Nxe4');
  });

  it('resolves an active mainline move by its tree path, not by counting DOM nodes', () => {
    const active = mainline[9]; // 5...Nc6
    buildMoveList(active.path);

    const result = extractMovesFromDom();
    expect(result.selectedMoveSan).toBe('Nc6');
    expect(result.activePly).toBe(10);
    expect(result.activeIsVariation).toBe(false);
    expect(result.activeLine).toHaveLength(10);
    expect(result.activeLine?.[9]).toBe('Nc6');
  });

  it('rebuilds the exact variation line when a variation move is active', () => {
    const variationPrefix = mainline[7].path + '09';
    const activePath = variationPrefix + '0a0b'; // 5.d4 e4 6.f3
    buildMoveList(activePath);

    const result = extractMovesFromDom();
    expect(result.selectedMoveSan).toBe('f3');
    expect(result.activeIsVariation).toBe(true);
    expect(result.activeLine).toEqual([
      'e4', 'c6', 'd3', 'd5', 'exd5', 'cxd5', 'Nc3', 'e5', 'd4', 'e4', 'f3',
    ]);
    expect(result.activePly).toBe(11);
  });

  it('keeps the API mainline authoritative and uses the selected SAN to fix a stale ply', async () => {
    const active = mainline[9]; // 5...Nc6
    buildMoveList(active.path);

    const mockFetch = vi.fn((url: string) => {
      if (url.includes('/game/export/')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            status: 'resign',
            moves: mainline.map((m) => m.san).join(' '),
            players: { white: { user: { name: 'LaKdarma' } }, black: { user: { name: 'joebossie' } } },
            opening: { name: 'Caro-Kann Defense: Breyer Variation' },
          }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });

    // Point the jsdom URL at the real game URL from the report.
    window.history.replaceState(null, '', '/GGRmK9Q0?pov=joebossie#10');
    const state = await getPageState(mockFetch as any);

    expect(state.moves?.[9]).toBe('Nc6');
    expect(state.selectedMoveSan).toBe('Nc6');
    expect(state.activePly).toBe(10);
    expect(state.activeLine).toEqual(mainline.slice(0, 10).map((m) => m.san));
  });

  it('rejects Lichess share URLs in input.copyable and extracts valid FENs from DOM', () => {
    expect(isLikelyFen('https://lichess.org/AbCd1234')).toBe(false);
    expect(isLikelyFen('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1')).toBe(true);

    document.body.innerHTML = `
      <input class="copyable" value="https://lichess.org/AbCd1234" />
      <div class="analyse__fen">
        <input class="copyable" value="r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3" />
      </div>
    `;
    expect(extractFenFromDom()).toBe(
      'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3'
    );

    // Returns undefined when only a share URL exists (prevents corrupting custom-FEN studies)
    document.body.innerHTML = `<input class="copyable" value="https://lichess.org/AbCd1234" />`;
    expect(extractFenFromDom()).toBeUndefined();
  });

  it('extracts initialFen from /analysis/fromPosition/, /analysis/standard/<FEN>, and direct /analysis/<FEN> URLs', () => {
    document.body.innerHTML = '';
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const encoded = fen.replace(/ /g, '_');

    expect(extractInitialFenFromUrlAndDom(`https://lichess.org/analysis/fromPosition/${encoded}`)).toBe(fen);
    expect(extractInitialFenFromUrlAndDom(`https://lichess.org/analysis/standard/${encoded}`)).toBe(fen);
    expect(extractInitialFenFromUrlAndDom(`https://lichess.org/analysis/${encoded}`)).toBe(fen);
    expect(extractInitialFenFromUrlAndDom('https://lichess.org/analysis/standard')).toBeUndefined();
  });

  it('extracts selected move from standard round l4x/rm6 move list without tview2', () => {
    document.body.innerHTML = `
      <div class="rm6">
        <l4x>
          <i5z>1</i5z><kwdb>e4</kwdb><kwdb>e5</kwdb>
          <i5z>2</i5z><kwdb class="a1t">Nf3</kwdb><kwdb>Nc6</kwdb>
        </l4x>
      </div>
    `;
    const result = extractMovesFromDom();
    expect(result.moves).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
    expect(result.selectedMoveSan).toBe('Nf3');
    expect(result.activePly).toBe(3);
    expect(result.activeLine).toEqual(['e4', 'e5', 'Nf3']);
  });

  it('emits activePly 0 and undefined selectedMoveSan at start position instead of jumping to last move', async () => {
    buildMoveList(); // No active or current move
    window.history.replaceState(null, '', '/analysis#0');

    const domRes = extractMovesFromDom();
    expect(domRes.activePly).toBe(0);
    expect(domRes.selectedMoveSan).toBeUndefined();
    expect(domRes.activeLine).toEqual([]);

    const state = await getPageState();
    expect(state.activePly).toBe(0);
    expect(state.selectedMoveSan).toBeUndefined();
    expect(state.activeLine).toEqual([]);
  });

  it('maps ruser-top and ruser-bottom according to board orientation', async () => {
    document.body.innerHTML = `
      <div class="cg-wrap orientation-white"></div>
      <div class="ruser-top"><a class="user-link">BlackPlayer</a></div>
      <div class="ruser-bottom"><a class="user-link">WhitePlayer</a></div>
    `;
    window.history.replaceState(null, '', '/analysis');
    const whiteBottom = await getPageState();
    expect(whiteBottom.whitePlayer).toBe('WhitePlayer');
    expect(whiteBottom.blackPlayer).toBe('BlackPlayer');

    document.body.innerHTML = `
      <div class="cg-wrap orientation-black"></div>
      <div class="ruser-top"><a class="user-link">WhiteFlipped</a></div>
      <div class="ruser-bottom"><a class="user-link">BlackFlipped</a></div>
    `;
    const blackBottom = await getPageState();
    expect(blackBottom.whitePlayer).toBe('WhiteFlipped');
    expect(blackBottom.blackPlayer).toBe('BlackFlipped');
  });

  it('drops stale out-of-order broadcastState responses', async () => {
    buildMoveList(mainline[0].path);
    window.history.replaceState(null, '', '/SlowGam1');

    let resolveSlow!: (val: any) => void;
    const slowPromise = new Promise((r) => {
      resolveSlow = r;
    });

    const sendMessage = vi.fn().mockResolvedValue(undefined);
    (globalThis as any).chrome = { runtime: { sendMessage } };

    // Mock fetch: first game hangs on status check, second game resolves immediately via /analysis
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(() => slowPromise as any);

    try {
      const p1 = broadcastState();
      window.history.replaceState(null, '', '/analysis');
      const p2 = broadcastState();
      await p2;

      resolveSlow({ ok: true, status: 200, json: async () => ({ status: 'started' }) });
      await p1;

      // The first game page only ever sent its provisional lock, never its late API result.
      expect(sendMessage.mock.calls.map((c: any[]) => [c[0].payload.pageType, c[0].payload.isAllowed])).toEqual([
        ['game', false],
        ['analysis', true],
      ]);
    } finally {
      globalThis.fetch = origFetch;
      delete (globalThis as any).chrome;
    }
  });

  it('ignores non-move .active elements inside move container and recovers when a move element is replaced in-place with same count', () => {
    document.body.innerHTML = `
      <div class="tview2">
        <span class="active">Non-move tab badge</span>
        <i5z>1</i5z>
        <move class="mainline" p="a1">e4</move>
        <move class="mainline active" p="a1b2">e5</move>
        <move class="mainline" p="a1b2c3">Nf3</move>
      </div>
    `;

    // First call populates lastParsedMoveCache; non-move <span class="active"> must NOT hijack selection
    const first = extractMovesFromDom();
    expect(first.selectedMoveSan).toBe('e5');
    expect(first.activePly).toBe(2);

    // Second call hits fast path while non-move <span class="active"> is still first in document order
    const second = extractMovesFromDom();
    expect(second.selectedMoveSan).toBe('e5');
    expect(second.activePly).toBe(2);

    // Replace the middle <move> element in-place (preserving exact count, firstEl, and lastEl)
    const scope = document.querySelector('.tview2')!;
    const oldMid = scope.querySelectorAll('move')[1];
    const replacement = document.createElement('move');
    replacement.className = 'mainline active';
    replacement.setAttribute('p', 'a1b3');
    replacement.textContent = 'c5';
    oldMid.replaceWith(replacement);

    const third = extractMovesFromDom();
    expect(third.moves).toEqual(['e4', 'c5', 'Nf3']);
    expect(third.selectedMoveSan).toBe('c5');
    expect(third.activePly).toBe(2);

    // Replace a NON-ACTIVE middle element in-place (activeEl stays on ply 3) -> must re-parse accurately
    const movesNow = scope.querySelectorAll('move');
    movesNow[1].classList.remove('active');
    movesNow[2].classList.add('active');
    expect(extractMovesFromDom().activePly).toBe(3);

    const newNonActive = document.createElement('move');
    newNonActive.className = 'mainline';
    newNonActive.setAttribute('p', 'a1b4');
    newNonActive.textContent = 'e6';
    movesNow[1].replaceWith(newNonActive);
    const fourth = extractMovesFromDom();
    expect(fourth.moves).toEqual(['e4', 'e6', 'Nf3']);

    // Snabbdom in-place textContent + p attribute mutation on the SAME active <move> element
    const activeEl = scope.querySelector('move.active')!;
    activeEl.textContent = 'd4';
    activeEl.setAttribute('p', 'a1b4d5');
    const fifth = extractMovesFromDom();
    expect(fifth.selectedMoveSan).toBe('d4');
    expect(fifth.activePath).toBe('a1b4d5');
  });

  it('pauses MutationObserver broadcasts when sidepanel does not ack and reconnects cleanly on GET_PAGE_STATE', async () => {
    delete (window as any).__secondContentScriptInitialized;
    window.history.replaceState(null, '', '/analysis');
    document.body.innerHTML = `
      <div class="tview2">
        <move class="mainline active" p="a1">e4</move>
        <move class="mainline" p="a1b2">e5</move>
      </div>
    `;

    const msgListeners: Array<(msg: any, sender: any, sendResponse: (r: any) => void) => boolean> = [];
    const sendMessage = vi.fn().mockResolvedValue(undefined); // No { ack: true } -> sidepanel closed
    (globalThis as any).chrome = {
      runtime: {
        sendMessage,
        onMessage: { addListener: (fn: any) => msgListeners.push(fn) },
      },
    };

    try {
      initContentScript();
      await new Promise((r) => setTimeout(r, 20));
      expect(sendMessage).toHaveBeenCalledTimes(1);

      // Mutate move selection while sidepanel is closed -> observer suppresses background broadcast
      const moves = document.querySelectorAll('move');
      moves[0].classList.remove('active');
      moves[1].classList.add('active');
      await new Promise((r) => setTimeout(r, 90));
      expect(sendMessage).toHaveBeenCalledTimes(1);

      // Reopen sidepanel -> GET_PAGE_STATE invalidates cache & re-enables live broadcasts
      sendMessage.mockResolvedValue({ ack: true });
      const stateResp = await new Promise<any>((resolve) => {
        msgListeners[0]({ type: 'GET_PAGE_STATE' }, {}, resolve);
      });
      expect(stateResp.selectedMoveSan).toBe('e5');

      // Now move selection broadcasts immediately again
      moves[1].classList.remove('active');
      moves[0].classList.add('active');
      await new Promise((r) => setTimeout(r, 90));
      expect(sendMessage).toHaveBeenCalledTimes(2);
    } finally {
      delete (globalThis as any).chrome;
      delete (window as any).__secondContentScriptInitialized;
    }
  });

  it('does not trigger API calls or broadcasts on URL/popstate/hashchange while sidepanel is closed', async () => {
    delete (window as any).__secondContentScriptInitialized;
    window.history.replaceState(null, '', '/analysis');
    document.body.innerHTML = `<div class="tview2"><move class="mainline active" p="a1">e4</move></div>`;

    const sendMessage = vi.fn().mockResolvedValue(undefined); // No ack -> sidepanel closed
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: 'started' }),
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = mockFetch as any;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage,
        onMessage: { addListener: vi.fn() },
      },
    };

    try {
      initContentScript();
      await new Promise((r) => setTimeout(r, 25));
      expect(sendMessage).toHaveBeenCalledTimes(1);

      // Navigate via SPA URL mutation, popstate, and hashchange while closed
      window.history.replaceState(null, '', '/LiveGam1');
      document.body.appendChild(document.createElement('div'));
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await new Promise((r) => setTimeout(r, 120));

      expect(mockFetch).not.toHaveBeenCalled();
      expect(sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = origFetch;
      delete (globalThis as any).chrome;
      delete (window as any).__secondContentScriptInitialized;
    }
  });

  it('auto-unlocks a locked live game when game-end DOM cues appear and API confirms termination', async () => {
    delete (window as any).__secondContentScriptInitialized;
    window.history.replaceState(null, '', '/AutoUnl1');
    document.body.innerHTML = `
      <div class="round__app">
        <div class="rm6"><l4x><kwdb class="a1t">e4</kwdb></l4x></div>
      </div>
    `;

    let gameFinished = false;
    const mockFetch = vi.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () =>
        gameFinished
          ? { status: 'mate', moves: 'e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#' }
          : { status: 'started' },
    }));
    const sendMessage = vi.fn().mockResolvedValue({ ack: true });
    const origFetch = globalThis.fetch;
    globalThis.fetch = mockFetch as any;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage,
        onMessage: { addListener: vi.fn() },
      },
    };

    try {
      initContentScript();
      await new Promise((r) => setTimeout(r, 30));

      // Locked before the API answers, and still locked once it says the game is live
      expect(sendMessage.mock.calls.map((c: any[]) => c[0].payload.isAllowed)).toEqual([false, false]);
      expect(hasLichessGameEndCueInDom()).toBe(false);

      // Game ends in-place within the 5s live-cache window: Lichess inserts .result-wrap
      gameFinished = true;
      const resultWrap = document.createElement('div');
      resultWrap.className = 'result-wrap';
      resultWrap.innerHTML = '<p class="result">1-0</p><p class="status">White is victorious • Checkmate</p>';
      document.querySelector('.round__app')!.appendChild(resultWrap);
      expect(hasLichessGameEndCueInDom()).toBe(true);

      await new Promise((r) => setTimeout(r, 220));

      // Bypassed stale live cache and verified termination via API -> unlocked automatically!
      expect(sendMessage).toHaveBeenCalledTimes(3);
      expect(sendMessage.mock.calls[2][0].payload.isAllowed).toBe(true);
      expect(sendMessage.mock.calls[2][0].payload.moves).toContain('Qxf7#');
    } finally {
      globalThis.fetch = origFetch;
      delete (globalThis as any).chrome;
      delete (window as any).__secondContentScriptInitialized;
    }
  });

  it('handles HIGHLIGHT_BOARD, CLEAR_BOARD_HIGHLIGHT, and NAVIGATE_MOVE messages', async () => {
    delete (window as any).__secondContentScriptInitialized;
    destroyBoardOverlay();
    window.history.replaceState(null, '', '/analysis');

    const prevClick = vi.fn();
    const nextClick = vi.fn();
    const ply2Click = vi.fn();

    document.body.innerHTML = `
      <div class="cg-wrap orientation-white"><cg-container><cg-board></cg-board></cg-container></div>
      <div class="analyse__controls">
        <button data-act="prev"></button>
        <button data-act="next"></button>
      </div>
      <div class="tview2">
        <move class="mainline active" p="a1">e4</move>
        <move class="mainline" p="a1b2">e5</move>
      </div>
    `;
    document.querySelector('button[data-act="prev"]')!.addEventListener('click', prevClick);
    document.querySelector('button[data-act="next"]')!.addEventListener('click', nextClick);
    document.querySelectorAll('move')[1].addEventListener('pointerup', ply2Click);

    const msgListeners: Array<(msg: any, sender: any, sendResponse: (r: any) => void) => boolean> = [];
    const sendMessage = vi.fn().mockResolvedValue({ ack: true });
    (globalThis as any).chrome = {
      runtime: {
        sendMessage,
        onMessage: { addListener: (fn: any) => msgListeners.push(fn) },
      },
    };

    try {
      initContentScript();
      await new Promise((r) => setTimeout(r, 20));

      // Highlight board via message
      const hlResp = await new Promise<any>((resolve) => {
        msgListeners[0](
          { type: 'HIGHLIGHT_BOARD', payload: { arrows: [{ from: 'e2', to: 'e4', color: 'emerald' }] } },
          {},
          resolve
        );
      });
      expect(hlResp).toEqual({ ok: true });
      expect(document.getElementById(OVERLAY_ELEMENT_ID)?.querySelectorAll('g.second-overlay-arrow').length).toBe(1);

      // Clear board highlight via message
      const clearResp = await new Promise<any>((resolve) => {
        msgListeners[0]({ type: 'CLEAR_BOARD_HIGHLIGHT' }, {}, resolve);
      });
      expect(clearResp).toEqual({ ok: true });
      expect(document.getElementById(OVERLAY_ELEMENT_ID)?.children.length).toBe(0);

      // Navigate moves via buttons and specific ply
      expect(navigateLichessMove('prev')).toBe(true);
      expect(prevClick).toHaveBeenCalledTimes(1);

      const navResp = await new Promise<any>((resolve) => {
        msgListeners[0]({ type: 'NAVIGATE_MOVE', direction: 'next' }, {}, resolve);
      });
      expect(navResp).toEqual({ ok: true });
      expect(nextClick).toHaveBeenCalledTimes(1);

      const plyResp = await new Promise<any>((resolve) => {
        msgListeners[0]({ type: 'NAVIGATE_MOVE', direction: 'ply', ply: 2 }, {}, resolve);
      });
      expect(plyResp).toEqual({ ok: true });
      expect(ply2Click).toHaveBeenCalledTimes(1);
    } finally {
      destroyBoardOverlay();
      delete (globalThis as any).chrome;
      delete (window as any).__secondContentScriptInitialized;
    }
  });

  it('jumps to a move on the page of a finished game with the arrow keys of Lichess', async () => {
    window.history.replaceState(null, '', '/EndedGm1');
    document.body.innerHTML = '<div class="round__app"><DV2X><aux8>e4</aux8><aux8 class="bfCf">e5</aux8></DV2X></div>';
    const keys: string[] = [];
    const onKey = (e: KeyboardEvent) => keys.push(e.key);
    window.addEventListener('keydown', onKey);
    try {
      expect(navigateLichessMove('ply', 1)).toBe(false);
      const game = { id: 'EndedGm1', status: 'mate', winner: 'white', variant: 'standard', moves: 'e4 e5 Nf3 Nc6' };
      await getPageState(vi.fn(async () => new Response(JSON.stringify(game), { status: 200 })) as any);
      expect(navigateLichessMove('ply', 2)).toBe(true);
      expect(keys).toEqual(['ArrowDown', 'ArrowLeft', 'ArrowLeft']);
      expect(navigateLichessMove('ply', 5)).toBe(false);
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });

  it('fails closed on HIGHLIGHT_BOARD and NAVIGATE_MOVE during live games, puzzles, and SPA transitions', async () => {
    delete (window as any).__secondContentScriptInitialized;
    destroyBoardOverlay();
    window.history.replaceState(null, '', '/training/12345');

    const nextClick = vi.fn();
    document.body.innerHTML = `
      <div class="cg-wrap orientation-white"><cg-container><cg-board></cg-board></cg-container></div>
      <div class="analyse__controls"><button data-act="next"></button></div>
    `;
    document.querySelector('button[data-act="next"]')!.addEventListener('click', nextClick);

    const msgListeners: Array<(msg: any, sender: any, sendResponse: (r: any) => void) => boolean> = [];
    const sendMessage = vi.fn().mockResolvedValue({ ack: true });
    (globalThis as any).chrome = {
      runtime: {
        sendMessage,
        onMessage: { addListener: (fn: any) => msgListeners.push(fn) },
      },
    };

    try {
      initContentScript();
      await new Promise((r) => setTimeout(r, 20));

      // Puzzle page must reject HIGHLIGHT_BOARD and NAVIGATE_MOVE
      const hlPuzzle = await new Promise<any>((resolve) => {
        msgListeners[0](
          { type: 'HIGHLIGHT_BOARD', payload: { arrows: [{ from: 'e2', to: 'e4', color: 'gold' }] } },
          {},
          resolve
        );
      });
      expect(hlPuzzle).toEqual({ ok: false });
      expect(document.getElementById(OVERLAY_ELEMENT_ID)).toBeNull();

      const navPuzzle = await new Promise<any>((resolve) => {
        msgListeners[0]({ type: 'NAVIGATE_MOVE', direction: 'next' }, {}, resolve);
      });
      expect(navPuzzle).toEqual({ ok: false });
      expect(nextClick).not.toHaveBeenCalled();

      // Switch to allowed /analysis, confirm allowed, then simulate SPA popstate to a live game
      window.history.replaceState(null, '', '/analysis');
      await new Promise<any>((resolve) => {
        msgListeners[0]({ type: 'GET_PAGE_STATE' }, {}, resolve);
      });

      const hlAllowed = await new Promise<any>((resolve) => {
        msgListeners[0](
          { type: 'HIGHLIGHT_BOARD', payload: { arrows: [{ from: 'e2', to: 'e4', color: 'emerald' }] } },
          {},
          resolve
        );
      });
      expect(hlAllowed).toEqual({ ok: true });
      expect(document.getElementById(OVERLAY_ELEMENT_ID)?.querySelectorAll('g.second-overlay-arrow').length).toBe(1);

      // Immediately after SPA popstate to an unverified game URL, fail closed & clear overlay
      window.history.replaceState(null, '', '/LiveRace1');
      window.dispatchEvent(new PopStateEvent('popstate'));

      const hlRace = await new Promise<any>((resolve) => {
        msgListeners[0](
          { type: 'HIGHLIGHT_BOARD', payload: { arrows: [{ from: 'd2', to: 'd4', color: 'gold' }] } },
          {},
          resolve
        );
      });
      expect(hlRace).toEqual({ ok: false });
      expect(document.getElementById(OVERLAY_ELEMENT_ID)?.children.length ?? 0).toBe(0);
    } finally {
      resetBridgeState();
      destroyBoardOverlay();
      delete (globalThis as any).chrome;
      delete (window as any).__secondContentScriptInitialized;
    }
  });

  it('uses Lichess JS bridge FEN fallback when study Share tab is closed and navigates via official bridge API', async () => {
    resetBridgeState();
    window.history.replaceState(null, '', '/study/AbCd1234/EfGh5678');
    document.body.innerHTML = `<div class="analyse__moves"></div>`;

    const bridgeFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    handleBridgeMessage(
      new MessageEvent('message', {
        source: window,
        origin: window.location.origin,
        data: {
          type: LICHESS_EVENT_TYPE,
          url: window.location.href,
          hasLichessApi: true,
          hasAnalysisApi: true,
          fen: bridgeFen,
          path: '04',
          ply: 4,
        },
      })
    );

    const state = await getPageState(vi.fn() as any);
    expect(state.isAllowed).toBe(true);
    expect(state.fen).toBe(bridgeFen);

    // Bridge FEN from a stale/different URL is ignored
    window.history.replaceState(null, '', '/study/Other123/Chap4567');
    const otherState = await getPageState(vi.fn() as any);
    expect(otherState.fen).toBeUndefined();

    // Navigation dispatches BRIDGE_NAV_TYPE when bridge reports hasAnalysisApi=true
    window.history.replaceState(null, '', '/study/AbCd1234/EfGh5678');
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    try {
      expect(navigateLichessMove('next')).toBe(true);
      expect(postSpy).toHaveBeenCalledWith(
        { type: BRIDGE_NAV_TYPE, direction: 'next' },
        window.location.origin
      );
    } finally {
      postSpy.mockRestore();
    }
  });
});
