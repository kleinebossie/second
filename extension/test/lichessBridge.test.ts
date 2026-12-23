// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BRIDGE_NAV_TYPE, BRIDGE_PING_TYPE, LICHESS_EVENT_TYPE } from '../src/bridgeMessages.js';
import { initLichessBridge } from '../src/lichessBridge.js';

describe('Lichess Public JS API Bridge (MAIN world)', () => {
  let cleanup: (() => void) | null = null;

  beforeEach(() => {
    window.history.replaceState(null, '', '/analysis');
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    delete (window as any).lichess;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('subscribes to analysis.change and ply events and posts sanitized bridge snapshots', () => {
    const handlers: Record<string, (...args: any[]) => void> = {};
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});

    (window as any).lichess = {
      events: {
        on: vi.fn((name: string, cb: (...args: any[]) => void) => {
          handlers[name] = cb;
        }),
        off: vi.fn(),
      },
      analysis: {
        navigate: {
          prev: vi.fn(),
          next: vi.fn(),
          first: vi.fn(),
          last: vi.fn(),
        },
      },
    };

    cleanup = initLichessBridge(window);

    expect((window as any).lichess.events.on).toHaveBeenCalledWith(
      'analysis.change',
      expect.any(Function)
    );
    expect((window as any).lichess.events.on).toHaveBeenCalledWith('ply', expect.any(Function));

    // Initial snapshot emitted on attach
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LICHESS_EVENT_TYPE,
        hasLichessApi: true,
        hasAnalysisApi: true,
      }),
      window.location.origin
    );

    postSpy.mockClear();
    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    handlers['analysis.change'](fen, '01');
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LICHESS_EVENT_TYPE,
        hasLichessApi: true,
        hasAnalysisApi: true,
        fen,
        path: '01',
      }),
      window.location.origin
    );

    handlers['ply'](1, true);
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LICHESS_EVENT_TYPE,
        ply: 1,
      }),
      window.location.origin
    );
  });

  it('attaches cleanly when window.lichess initializes asynchronously after document_idle', () => {
    vi.useFakeTimers();
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const onSpy = vi.fn();

    cleanup = initLichessBridge(window);
    expect(postSpy).not.toHaveBeenCalled();

    (window as any).lichess = {
      events: { on: onSpy, off: vi.fn() },
      analysis: { navigate: { next: vi.fn() } },
    };

    vi.advanceTimersByTime(300);

    expect(onSpy).toHaveBeenCalledWith('analysis.change', expect.any(Function));
    expect(onSpy).toHaveBeenCalledWith('ply', expect.any(Function));
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LICHESS_EVENT_TYPE,
        hasLichessApi: true,
        hasAnalysisApi: true,
      }),
      window.location.origin
    );
  });

  it('executes allowed analysis.navigate calls and rejects invalid directions or foreign origins', () => {
    const nav = {
      prev: vi.fn(),
      next: vi.fn(),
      first: vi.fn(),
      last: vi.fn(),
      playUci: vi.fn(),
    };
    (window as any).lichess = {
      events: { on: vi.fn(), off: vi.fn() },
      analysis: { navigate: nav },
    };

    cleanup = initLichessBridge(window);

    // Valid same-origin navigation message
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        origin: window.location.origin,
        data: { type: BRIDGE_NAV_TYPE, direction: 'next' },
      })
    );
    expect(nav.next).toHaveBeenCalledTimes(1);

    // Foreign-origin message must be ignored
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        origin: 'https://evil.example',
        data: { type: BRIDGE_NAV_TYPE, direction: 'prev' },
      })
    );
    expect(nav.prev).not.toHaveBeenCalled();

    // Unsupported direction / method name must be ignored
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        origin: window.location.origin,
        data: { type: BRIDGE_NAV_TYPE, direction: 'playUci' },
      })
    );
    expect(nav.playUci).not.toHaveBeenCalled();
  });

  it('responds to BRIDGE_PING and reports hasAnalysisApi=false when analysis API is absent (e.g. live/forecast)', () => {
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    (window as any).lichess = {
      events: { on: vi.fn(), off: vi.fn() },
    };

    cleanup = initLichessBridge(window);
    postSpy.mockClear();

    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        origin: window.location.origin,
        data: { type: BRIDGE_PING_TYPE },
      })
    );

    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LICHESS_EVENT_TYPE,
        hasLichessApi: true,
        hasAnalysisApi: false,
      }),
      window.location.origin
    );
  });

  it('reports the start position and variant of the loaded game, and survives a throwing API', () => {
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const initialFen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
    const analysis: any = {
      navigate: {},
      data: () => ({ game: { id: 'synthetic', initialFen, variant: { key: 'fromPosition' } } }),
    };
    (window as any).lichess = { events: { on: vi.fn(), off: vi.fn() }, analysis };
    cleanup = initLichessBridge(window);
    expect(postSpy.mock.calls.at(-1)![0]).toMatchObject({
      hasGameData: true,
      initialFen,
      variant: 'fromPosition',
    });

    analysis.data = () => {
      throw new Error('changed API');
    };
    window.dispatchEvent(
      new MessageEvent('message', { source: window, origin: window.location.origin, data: { type: BRIDGE_PING_TYPE } })
    );
    expect(postSpy.mock.calls.at(-1)![0]).toMatchObject({ hasGameData: false });
  });

  it('reports the start position once the analysis API appears after the events API', () => {
    vi.useFakeTimers();
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const lichess: any = { events: { on: vi.fn(), off: vi.fn() } };
    (window as any).lichess = lichess;
    cleanup = initLichessBridge(window);
    expect(postSpy).toHaveBeenCalledTimes(1);

    const initialFen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
    lichess.analysis = { navigate: {}, data: () => ({ game: { initialFen } }) };
    vi.advanceTimersByTime(300);
    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(postSpy.mock.calls[1][0]).toMatchObject({ hasGameData: true, initialFen });

    vi.advanceTimersByTime(10_000);
    expect(postSpy).toHaveBeenCalledTimes(2);
  });
});
