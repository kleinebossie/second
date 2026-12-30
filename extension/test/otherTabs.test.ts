// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPlayingInOtherTab, isPlayingOnThisPage } from '../src/sidepanel/otherTabs.js';
import { panel, resetSession } from '../src/sidepanel/state.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = '';
  document.body.className = '';
});

describe('isPlayingOnThisPage on Chess.com', () => {
  const open = (pathname: string, mode = 'playing', isOver = false) => {
    vi.stubGlobal('location', { hostname: 'www.chess.com', pathname });
    document.body.innerHTML = '<wc-chess-board></wc-chess-board>';
    Object.assign(document.querySelector('wc-chess-board')!, {
      game: { getMode: () => ({ name: mode }), isGameOver: () => isOver },
    });
    return isPlayingOnThisPage();
  };

  it.each([
    '/game/live/190092509566',
    '/game/daily/300000000',
    '/game/190092509566',
    '/play/online',
    '/play/online/new',
    '/live',
    '/live/game/190092509566',
    '/daily/game/300000000',
    '/variants/crazyhouse/game/12345',
    '/fr/game/live/190092509566',
    '/pt-BR/game/daily/300000000',
    '/de/play/online',
  ])('sees the running game on %s', (path) => expect(open(path)).toBe(true));

  it.each(['/play/computer', '/play/computer/maria', '/fr/play/computer', '/game/computer/12', '/play/coach', '/analysis', '/lessons/x'])(
    'does not count the board on %s',
    (path) => expect(open(path)).toBe(false)
  );

  it('does not count a watched game, a finished game or a page without a board', () => {
    expect(open('/game/live/5', 'observing')).toBe(false);
    expect(open('/game/live/5', 'playing', true)).toBe(false);
    document.body.innerHTML = '';
    expect(isPlayingOnThisPage()).toBe(false);
  });
});

describe('isPlayingOnThisPage on Lichess', () => {
  it('knows when the user plays, watches, or has finished a game', () => {
    vi.stubGlobal('location', { hostname: 'lichess.org', pathname: '/AbCd1234efgh' });
    document.body.innerHTML = '<main class="round"><div class="round__app"></div></main>';
    expect(isPlayingOnThisPage()).toBe(false);
    document.body.classList.add('playing');
    expect(isPlayingOnThisPage()).toBe(true);
    document.querySelector('.round__app')!.innerHTML = '<div class="result-wrap"><p class="status">Checkmate</p></div>';
    expect(isPlayingOnThisPage()).toBe(false);
  });
});

describe('isPlayingInOtherTab', () => {
  type Answer = 'yes' | 'no' | 'hangs' | 'fails';
  let asked: number[];
  const openTabs = (answers: Record<number, Answer>, extra: Record<number, object> = {}) => {
    asked = [];
    vi.stubGlobal('chrome', {
      tabs: { query: async () => Object.keys(answers).map((id) => ({ id: Number(id), ...extra[Number(id)] })) },
      scripting: {
        executeScript: ({ target, world, func }: any) => {
          asked.push(target.tabId);
          expect(world).toBe('MAIN');
          expect(func).toBe(isPlayingOnThisPage);
          const answer = answers[target.tabId];
          if (answer === 'hangs') return new Promise(() => {});
          if (answer === 'fails') return Promise.reject(new Error('Cannot access this page'));
          return Promise.resolve([{ result: answer === 'yes' }]);
        },
      },
    });
  };

  beforeEach(() => {
    resetSession();
    panel.activeTabId = 1;
  });

  it('asks every tab except the open one and the ones that cannot run a game', async () => {
    openTabs({ 1: 'yes', 2: 'no', 3: 'yes', 4: 'yes', 5: 'fails' }, { 3: { discarded: true }, 4: { frozen: true } });
    expect(await isPlayingInOtherTab()).toBe(false);
    expect(asked).toEqual([2, 5]);
    openTabs({ 1: 'no', 2: 'fails', 3: 'yes' });
    expect(await isPlayingInOtherTab()).toBe(true);
    openTabs({ 1: 'no' });
    expect(await isPlayingInOtherTab()).toBe(false);
  });

  it('does not wait for a tab that hangs when another one says yes', async () => {
    openTabs({ 2: 'hangs', 3: 'yes' });
    expect(await isPlayingInOtherTab()).toBe(true);
  });

  it('waits three seconds for a tab that never answered, and one second after that', async () => {
    vi.useFakeTimers();
    openTabs({ 12: 'hangs', 3: 'no' });
    const done = vi.fn();
    void isPlayingInOtherTab().then(done);
    await vi.advanceTimersByTimeAsync(2900);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toHaveBeenCalledWith(false);
    const again = isPlayingInOtherTab();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await again).toBe(false);
  });

  it('hears a late yes, and keeps it until the tab says no', async () => {
    vi.useFakeTimers();
    let isPlaying = true;
    let delay = 1500;
    openTabs({ 2: 'no' });
    (chrome.scripting as any).executeScript = () => new Promise((resolve) => setTimeout(() => resolve([{ result: isPlaying }]), delay));
    const onLateYes = vi.fn();
    const ask = async () => {
      const answer = isPlayingInOtherTab(onLateYes);
      await vi.advanceTimersByTimeAsync(2000);
      return answer;
    };
    expect(await ask()).toBe(false);
    expect(onLateYes).toHaveBeenCalledTimes(1);
    expect(await ask()).toBe(true);
    isPlaying = false;
    expect(await ask()).toBe(true);
    expect(await ask()).toBe(false);
    delay = 5;
    isPlaying = true;
    expect(await ask()).toBe(true);
    expect(onLateYes).toHaveBeenCalledTimes(2);
  });
});
