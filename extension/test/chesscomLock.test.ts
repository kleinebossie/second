import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkGameStatus,
  clearGameStatusCache,
  detectPageType,
  evaluatePageAccess,
  getCachedFinishedGameData,
  siteFromUrl,
} from '../src/lock.js';

const CC = 'https://www.chess.com';
const page = (path: string) => detectPageType(CC + path);

const answer = (id: number, isFinished: boolean) => ({
  ok: true,
  status: 200,
  json: async () => ({
    game: {
      id,
      isFinished,
      type: 'chess',
      moveList: 'mC0K',
      gameEndReason: isFinished ? 'resigned' : '',
      pgnHeaders: { Result: isFinished ? '1-0' : '*', White: 'A', Black: 'B' },
    },
  }),
});
const status = (code: number, headers = new Headers()) => ({ ok: false, status: code, headers });

/** Answers by the end of the URL, for example `live/game/5`. */
const site = (routes: Record<string, unknown>) =>
  vi.fn(async (url: string) => {
    const hit = Object.entries(routes).find(([end]) => url.endsWith(`/callback/${end}`));
    return hit ? hit[1] : status(404);
  }) as any;

beforeEach(() => clearGameStatusCache());

describe('chess.com fair-play lock: page types', () => {
  it.each([
    ['/game/live/190092509566', 'live-190092509566'],
    ['/game/live/190092509566?move=6', 'live-190092509566'],
    ['/game/daily/300000000', 'daily-300000000'],
    ['/live/game/190092509566', 'live-190092509566'],
    ['/daily/game/300000000', 'daily-300000000'],
    ['/game/190092509566', 'any-190092509566'],
    ['/fr/game/live/5', 'live-5'],
    ['/pt-BR/game/daily/5', 'daily-5'],
    // The analysis board of a game can open while the game is running
    ['/analysis/game/live/190092509566', 'live-190092509566'],
    ['/analysis/game/daily/300000000/review', 'daily-300000000'],
  ])('checks %s as a game', (path, gameId) => {
    expect(page(path)).toEqual({ pageType: 'game', gameId, isAllowedType: true });
  });

  it.each(['/analysis', '/analysis/', '/analysis?fen=8/8', '/fr/analysis', '/analysis/game/pgn/abc/analysis', '/analysis/game/computer/12'])(
    'allows %s as an analysis board',
    (path) => {
      expect(page(path)).toEqual({ pageType: 'analysis', isAllowedType: true });
    }
  );

  it.each(['/puzzles', '/puzzles/rush', '/puzzles/problem/123', '/daily-chess-puzzle', '/de/puzzles/battle'])(
    'locks the puzzle page %s',
    (path) => {
      expect(page(path)).toEqual({ pageType: 'puzzle', isAllowedType: false });
    }
  );

  it.each([
    '/', '/home', '/play/online', '/play/computer', '/game/computer/5', '/events/2026-cup/01', '/watch',
    '/analysis/game/live/3ea2667b-fb4d-11f1-b336-fcf43801000f', '/analysis/game/other/5', '/analysis/library',
    '/game/live/', '/game/live/12x', '/analysisx',
  ])('keeps Second off on %s', (path) => {
    expect(page(path).isAllowedType).toBe(false);
  });

  it('trusts only the exact site', () => {
    expect(siteFromUrl(`${CC}/analysis`)).toBe('chesscom');
    expect(siteFromUrl('https://lichess.org/analysis')).toBe('lichess');
    for (const url of [
      'http://www.chess.com/analysis', 'https://www.chess.com:8443/analysis', 'https://evil.chess.com/analysis',
      'https://www.chess.com.evil.org/analysis', 'https://chess.com.evil.org/analysis', '', undefined, 'nonsense',
    ]) {
      expect(siteFromUrl(url)).toBeNull();
    }
  });
});

describe('chess.com fair-play lock: game check', () => {
  it('unlocks a finished game and keeps its data', async () => {
    const access = await evaluatePageAccess(`${CC}/game/live/5`, site({ 'live/game/5': answer(5, true) }));
    expect(access).toMatchObject({ allowed: true, gameId: 'live-5', status: 'resigned' });
    expect(getCachedFinishedGameData('live-5')?.chesscomGame).toMatchObject({ id: 5, moveList: 'mC0K' });
  });

  it.each([
    ['a missing flag', { isFinished: undefined }],
    ['a truthy flag that is not true', { isFinished: 'yes' }],
    ['a finished flag without a result', { pgnHeaders: { Result: '*' } }],
    ['a finished flag without headers', { pgnHeaders: undefined }],
    ['a result while the flag says it is running', { isFinished: false }],
  ])('does not count %s as finished', async (_name, change) => {
    const { game } = await answer(5, true).json();
    const changed = { ok: true, status: 200, json: async () => ({ game: { ...game, ...change } }) };
    expect((await checkGameStatus('live-5', site({ 'live/game/5': changed }))).isFinished).toBe(false);
  });

  it('locks a running game', async () => {
    const access = await evaluatePageAccess(`${CC}/game/daily/5`, site({ 'daily/game/5': answer(5, false) }));
    expect(access).toMatchObject({ allowed: false, status: 'started' });
  });

  it('never lets a finished live game unlock a running daily game with the same number', async () => {
    const both = site({ 'live/game/5': answer(5, true), 'daily/game/5': answer(5, false) });
    expect((await evaluatePageAccess(`${CC}/game/live/5`, both)).allowed).toBe(true);
    expect((await evaluatePageAccess(`${CC}/game/daily/5`, both)).allowed).toBe(false);
    expect((await evaluatePageAccess(`${CC}/game/5`, both)).allowed).toBe(false);
  });

  it('accepts a number without a kind when every game with it has ended', async () => {
    expect((await checkGameStatus('any-5', site({ 'live/game/5': answer(5, true) }))).isFinished).toBe(true);
    expect((await checkGameStatus('any-6', site({}))).isFinished).toBe(false);
    const half = site({ 'live/game/7': answer(7, true), 'daily/game/7': status(500) });
    expect((await checkGameStatus('any-7', half)).isFinished).toBe(false);
  });

  it('rejects an answer about another game', async () => {
    expect((await checkGameStatus('live-5', site({ 'live/game/5': answer(6, true) }))).isFinished).toBe(false);
  });

  it('fails closed on answers that are no game at all', async () => {
    await fc.assert(
      fc.asyncProperty(fc.jsonValue(), async (json) => {
        clearGameStatusCache();
        const fetchFn = vi.fn(async () => ({ ok: true, status: 200, json: async () => json })) as any;
        expect((await checkGameStatus('live-5', fetchFn)).isFinished).toBe(false);
      }),
      { numRuns: 200 }
    );
  });

  it('unlocks only when the ID, the finished flag and the result all agree', async () => {
    // Mostly valid values, so that a run always holds many finished games
    const field = <T>(usual: fc.Arbitrary<T>) =>
      fc.oneof({ weight: 6, arbitrary: usual }, { weight: 1, arbitrary: fc.jsonValue() }, { weight: 1, arbitrary: fc.constant(undefined) });
    const nearlyValid = fc.record({
      id: field(fc.constantFrom<unknown>(5, 5, '5', 6)),
      isFinished: field(fc.constantFrom<unknown>(true, true, false, 'true', 1)),
      gameEndReason: field(fc.constantFrom('resigned', '')),
      pgnHeaders: field(fc.record({ Result: field(fc.constantFrom('1-0', '0-1', '1/2-1/2', '*', '')) })),
    });
    let unlocked = 0;
    await fc.assert(
      fc.asyncProperty(nearlyValid, async (game: any) => {
        clearGameStatusCache();
        const fetchFn = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ game }) })) as any;
        const ended =
          (game.id === 5 || game.id === '5') && game.isFinished === true && ['1-0', '0-1', '1/2-1/2'].includes(game.pgnHeaders?.Result);
        if (ended) unlocked++;
        const { isFinished } = await checkGameStatus('live-5', fetchFn);
        // A strange end reason, such as an object that has no text, may keep the lock closed but never opens it
        if (isFinished || typeof game.gameEndReason !== 'object') expect(isFinished).toBe(ended);
      }),
      { numRuns: 1000 }
    );
    expect(unlocked).toBeGreaterThan(20);
  });

  it('keeps the rate-limit pause of one site away from the other', async () => {
    const limited = vi.fn(async () => status(429, new Headers({ 'Retry-After': '30' }))) as any;
    await checkGameStatus('live-5', limited);
    await checkGameStatus('live-6', limited);
    expect(limited).toHaveBeenCalledTimes(1);
    const lichess = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ status: 'mate' }) })) as any;
    expect((await checkGameStatus('AbCd1234', lichess)).isFinished).toBe(true);
  });
});
