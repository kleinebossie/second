// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://lichess.org/" }

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearApiGameCache,
  extractMovesFromDom,
  getLichessGameState,
  handleBridgeMessage,
  isLikelyFen,
  initContentScript,
  resetBridgeState,
} from '../src/content.js';
import { BRIDGE_EVENT_TYPE } from '../src/lichessBridge.js';
import { clearGameStatusCache } from '../src/lock.js';
import { resolveMoveContext } from '../src/core/moveResolution.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const STUDY = '/study/AbCd1234/EfGh5678';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Two-character node ids, like Lichess tree paths. */
const pathOf = (n: number, tag = 'm') =>
  Array.from({ length: n }, (_, i) => tag + String.fromCharCode(48 + i)).join('');

function move(p: string, san: string, cls = '', extra = ''): string {
  return `<move p="${p}" class="${cls}"><san>${san}</san>${extra}</move>`;
}

function page(moves: string, opts: { variant?: string; view?: 'column' | 'inline' } = {}): void {
  document.body.innerHTML = `
    <main class="analyse variant-${opts.variant ?? 'standard'}">
      <div class="main-board"><div class="cg-wrap orientation-white"></div></div>
      <div class="analyse__moves"><div class="tview2 tview2-${opts.view ?? 'column'}">${moves}</div></div>
    </main>`;
}

function bridge(data: Record<string, unknown>): void {
  handleBridgeMessage(
    new MessageEvent('message', {
      source: window,
      origin: window.location.origin,
      data: {
        type: BRIDGE_EVENT_TYPE,
        url: window.location.href,
        hasLichessApi: true,
        hasAnalysisApi: true,
        ...data,
      },
    })
  );
}

const gameApi = (body: Record<string, unknown>) =>
  vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ status: 'mate', ...body }) })) as any;

const goto = (path: string) => window.history.replaceState(null, '', path);

beforeEach(() => {
  document.body.innerHTML = '';
  clearGameStatusCache();
  clearApiGameCache();
  resetBridgeState();
});

describe('Move reading: Lichess notation', () => {
  it('reads castling, promotion, check, mate and glyphs exactly', () => {
    const sans = ['O-O', 'O-O-O+', 'exd8=Q+', 'a1=N', 'Qxf7#', 'R1xe2', 'Nbd7'];
    page(
      sans
        .map((s, i) =>
          move(pathOf(i + 1), s, i === 4 ? 'active blunder' : '', '<glyph title="Blunder">??</glyph><eval>−3.2</eval>')
        )
        .join('') + '<interrupt><comment>Best was <san>Qh5</san></comment></interrupt>'
    );
    const res = extractMovesFromDom();
    expect(res.moves).toEqual(sans);
    expect(res.selectedMoveSan).toBe('Qxf7#');
    expect(res.activePly).toBe(5);
  });

  it('treats the root of a tree with a marked .current move as the start position', () => {
    page(move(pathOf(1), 'e4') + move(pathOf(2), 'e5', 'current'));
    expect(extractMovesFromDom()).toMatchObject({ activePly: 0, activeLine: [], selectedMoveSan: undefined });
  });

  it('trusts the board over a stale URL hash at the start position', () => {
    page(move(pathOf(1), 'e4') + move(pathOf(2), 'e5'));
    goto('/analysis#2');
    expect(extractMovesFromDom()).toMatchObject({ activePly: 0, selectedMoveSan: undefined });
  });

  it('re-reads every move when Lichess patches the list in place', async () => {
    delete (window as any).__secondContentScriptInitialized;
    const sendMessage = vi.fn().mockResolvedValue({ ack: true });
    (globalThis as any).chrome = { runtime: { sendMessage, onMessage: { addListener: vi.fn() } } };
    goto(STUDY);
    page(move('aa', 'e4') + move('aabb', 'e5', 'active') + move('aabbcc', 'Nf3'));
    try {
      initContentScript();
      await wait(20);
      const els = document.querySelectorAll('move');
      els[1].classList.remove('active'); // relevant record first, then the content change
      els[0].classList.add('active');
      els[2].querySelector('san')!.firstChild!.nodeValue = 'Bc4';
      await wait(90);
      expect(sendMessage.mock.calls.at(-1)![0].payload.moves).toEqual(['e4', 'e5', 'Bc4']);
    } finally {
      resetBridgeState();
      delete (globalThis as any).chrome;
      delete (window as any).__secondContentScriptInitialized;
    }
  });
});

describe('Move reading: variations on finished games', () => {
  const GAME = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'Nc3'];

  it('never swaps a user line for a later game move with the same name', async () => {
    goto('/VarGame1');
    // The user promoted 2. Nc3 above the game move 2. Nf3; Nc3 also occurs once later in the game.
    page(
      move(pathOf(1), 'e4') + move(pathOf(2), 'e5') + move(pathOf(2) + 'x1', 'Nc3', 'active') +
        `<interrupt><lines><line>${move(pathOf(3), 'Nf3')}</line></lines></interrupt>`
    );
    const state = await getLichessGameState(gameApi({ moves: GAME.join(' ') }));
    expect(state.activeLine).toEqual(['e4', 'e5', 'Nc3']);
    expect(state.activePly).toBe(3);
  });

  it('keeps the user line even when the game has the same move at the same ply', async () => {
    goto('/VarGame3');
    page(
      move(pathOf(1), 'e4') + move(pathOf(2), 'e5') + move(pathOf(2) + 'x1', 'Bc4') +
        move(pathOf(2) + 'x1x2', 'Nc6', 'active')
    );
    const state = await getLichessGameState(gameApi({ moves: GAME.join(' ') }));
    expect(state.activeLine).toEqual(['e4', 'e5', 'Bc4', 'Nc6']);
  });

  it('explains the position, not a same-named game move, when a variation cannot be rebuilt', async () => {
    const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR b KQkq - 1 2';
    goto('/VarGame2');
    page(
      GAME.map((s, i) => move(pathOf(i + 1), s)).join('') +
        `<interrupt><lines><line>${move('zz' + 'x1', 'Nc3', 'active')}</line></lines></interrupt>`
    );
    bridge({ fen, path: 'zzx1' });
    const state = await getLichessGameState(gameApi({ moves: GAME.join(' ') }));
    const ctx = resolveMoveContext(state.activeLine ?? state.moves, state.activePly, state.selectedMoveSan, state.fen, state.initialFen);
    expect(ctx.moveUci).toBeUndefined();
    expect(ctx.fenBefore).toBe(fen);
  });
});

describe('Move reading: start position and variant', () => {
  const custom = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';

  it('uses the start position Lichess reports for a study chapter', async () => {
    goto(STUDY);
    page(move('aa', 'e4', 'active'));
    bridge({ hasGameData: true, initialFen: custom, variant: 'fromPosition' });
    const state = await getLichessGameState(vi.fn() as any);
    expect(state.initialFen).toBe(custom);
    expect(resolveMoveContext(state.activeLine, 1, 'e4', state.fen, state.initialFen).fenBefore).toBe(custom);
  });

  it('drops a stale FEN in the URL after a PGN import replaced the game', async () => {
    goto(`/analysis/standard/${custom.replace(/ /g, '_')}`);
    page(move('aa', 'e4', 'active'));
    bridge({ hasGameData: true, variant: 'standard' });
    expect((await getLichessGameState(vi.fn() as any)).initialFen).toBeUndefined();
  });

  it.each([
    ['/analysis/crazyhouse', 'crazyhouse'],
    ['/analysis/atomic', 'atomic'],
    [STUDY, 'kingOfTheHill'],
  ])('reports the variant shown on %s', async (path, variant) => {
    goto(path);
    page(move('aa', 'e4', 'active'), { variant });
    expect((await getLichessGameState(vi.fn() as any)).variant).toBe(variant);
  });

  it('accepts Chess960 castling fields', () => {
    expect(isLikelyFen('nrkbbqrn/pppppppp/8/8/8/8/PPPPPPPP/NRKBBQRN w GBgb - 0 1')).toBe(true);
  });
});

describe('Move reading: board FEN', () => {
  const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

  it('ignores a FEN that Lichess reported for an earlier move', async () => {
    goto(STUDY);
    page(move('aa', 'e4') + move('aabb', 'e5', 'active'));
    bridge({ fen: afterE4, path: 'aa' }); // analysis.change is throttled, so the DOM can be ahead
    expect((await getLichessGameState(vi.fn() as any)).fen).toBeUndefined();
    page(move('aa', 'e4', 'active') + move('aabb', 'e5'));
    expect((await getLichessGameState(vi.fn() as any)).fen).toBe(afterE4);
  });

  it('prefers the board FEN over text typed into the FEN box', async () => {
    goto('/analysis');
    page(move('aa', 'e4', 'active'));
    document.body.insertAdjacentHTML('beforeend', `<input class="copyable" value="${START}">`);
    bridge({ fen: afterE4, path: 'aa' });
    expect((await getLichessGameState(vi.fn() as any)).fen).toBe(afterE4);
  });

  it('does not keep an old FEN for a new path when the new FEN is unusable', async () => {
    goto(STUDY);
    page(move('aa', 'e4') + move('aabb', 'e5', 'active'));
    bridge({ fen: afterE4, path: 'aa' });
    bridge({ fen: 'garbage', path: 'aabb' });
    expect((await getLichessGameState(vi.fn() as any)).fen).toBeUndefined();
  });
});

describe('Move reading: round page after the game ends', () => {
  const ROUND = '<div class="round__app variant-standard"><DV2X><aux8>e4</aux8><aux8 class="bfCf">e5</aux8></DV2X></div>';

  it('follows the ply Lichess reports instead of always showing the last move', async () => {
    goto('/RoundEnd');
    document.body.innerHTML = ROUND;
    bridge({ ply: 2 });
    const state = await getLichessGameState(gameApi({ moves: 'e4 e5 Nf3 Nc6' }));
    expect(state).toMatchObject({ activePly: 2, selectedMoveSan: 'e5', activeLine: ['e4', 'e5'] });
  });

  it('counts plies from a custom start position', async () => {
    goto('/RoundBlk');
    document.body.innerHTML = ROUND;
    bridge({ ply: 12 });
    const state = await getLichessGameState(
      gameApi({ moves: 'Ke7 e4 Kd7', initialFen: '4k3/8/8/8/8/8/4P3/4K3 b - - 0 6', variant: 'fromPosition' })
    );
    expect(state).toMatchObject({ activePly: 1, selectedMoveSan: 'Ke7' });
  });
});

describe('Move reading: long games', () => {
  it('reads the right move and line at ply 320', () => {
    const cycle = ['Nf3', 'Nf6', 'Ng1', 'Ng8'];
    page(
      Array.from({ length: 320 }, (_, i) => move(pathOf(i + 1), cycle[i % 4], i === 317 ? 'active' : '')).join('')
    );
    const res = extractMovesFromDom();
    expect(res.moves).toHaveLength(320);
    expect(res).toMatchObject({ activePly: 318, selectedMoveSan: 'Nf6' });
    expect(res.activeLine).toHaveLength(318);
  });
});
