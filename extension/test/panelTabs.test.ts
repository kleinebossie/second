// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const {
  mockIsModelLoaded,
  mockIsModelCached,
  mockLoadModel,
  mockGenerate,
  mockCheckHardware,
  mockLoadSettings,
  mockSaveSettings,
  mockEvaluatePageAccess,
  mockStockfishEvaluate,
  mockGetCachedExplanation,
  mockPutCachedExplanation,
} = vi.hoisted(() => ({
  mockIsModelLoaded: vi.fn(() => true),
  mockIsModelCached: vi.fn(async () => true),
  mockLoadModel: vi.fn(async () => {}),
  mockGenerate: vi.fn(async () => ({
    text: 'Chapter 1 explanation text for initial position.',
    metrics: { tokens: 8, tokensPerSec: 20, ttftMs: 50, totalMs: 200, backend: 'cpu' as const },
  })),
  mockCheckHardware: vi.fn(async () => ({
    webAssemblySupported: true,
    webGpuSupported: false,
    adapterInfo: 'CPU',
    isWeakDevice: false,
  })),
  mockLoadSettings: vi.fn(async () => ({
    level: 'club' as const,
    cloudEval: false,
    autoExplain: false,
    showBoardArrows: true,
  })),
  mockSaveSettings: vi.fn(async (p: any) => ({
    level: 'club' as const,
    cloudEval: false,
    autoExplain: false,
    showBoardArrows: true,
    ...p,
  })),
  mockEvaluatePageAccess: vi.fn(),
  mockStockfishEvaluate: vi.fn(async (fen: string) => ({
    fen,
    depth: 14,
    pvs: [{ moves: ['e2e4'], score: { type: 'cp', value: 35 } }],
  })),
  mockGetCachedExplanation: vi.fn(async () => null),
  mockPutCachedExplanation: vi.fn(async () => {}),
}));

// These tests are about the panel, so the texts are fixed
vi.mock('../src/core/openingSentence.js', async (load) => (await import('./helpers/plainTexts.js')).plainOpening(await load()));
vi.mock('../src/core/positionText.js', async (load) => (await import('./helpers/plainTexts.js')).plainPosition(await load()));
vi.mock('../src/core/plans.js', async (load) => (await import('./helpers/plainTexts.js')).plainFrame(await load()));
vi.mock('../src/core/walkthrough.js', async (load) => (await import('./helpers/plainTexts.js')).plainWalks(await load()));
vi.mock('../src/core/coachNotes.js', async (load) => (await import('./helpers/plainTexts.js')).plainNotes(await load()));
vi.mock('../src/core/coachCheck.js', async (load) => (await import('./helpers/plainTexts.js')).plainCheck(await load()));

vi.mock('../src/runtime/modelMetadata.js', () => ({
  checkHardwareCapabilities: mockCheckHardware,
  probeModelCachedInOpfs: vi.fn(async () => true),
  hasObsoleteModelFiles: vi.fn(async () => false),
  removeObsoleteModelFiles: vi.fn(async () => {}),
}));

vi.mock('../src/runtime/modelRunner.js', () => ({
  ModelRunner: class {
    isModelLoaded = mockIsModelLoaded;
    isModelCached = mockIsModelCached;
    loadModel = mockLoadModel;
    abortLoad = vi.fn();
    cancelDownload = vi.fn();
    setWebGpuEnabled = vi.fn();
    setWebGpuFallbackCallback = vi.fn();
    getRuntimeInfo = vi.fn(() => ({ backend: 'cpu', threads: 2, loaded: true }));
    generate = mockGenerate;
    stop = vi.fn();
    deleteModelCache = vi.fn(async () => {});
    static checkHardware = mockCheckHardware;
  },
}));

vi.mock('../src/lock.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lock.js')>()),
  evaluatePageAccess: (...args: any[]) => mockEvaluatePageAccess(...args),
  getCachedFinishedGameData: vi.fn(() => undefined),
}));

vi.mock('../src/api/lichessApi.js', () => ({
  fetchLichessGameApi: vi.fn(async () => null),
  clearApiGameCache: vi.fn(),
}));

vi.mock('../src/engine/stockfish.js', () => ({
  StockfishEngine: class {
    init = vi.fn(async () => {});
    evaluate = mockStockfishEvaluate;
    evaluateAux = mockStockfishEvaluate;
    getCached = vi.fn(() => null);
    seedCache = vi.fn();
    isUsingMultiThread = () => false;
    terminate = vi.fn();
  },
}));

vi.mock('../src/engine/cloudEval.js', () => ({
  CloudEvalClient: class {
    setEnabled = vi.fn();
    getEvaluation = vi.fn(async () => null);
    getCached = vi.fn(() => null);
    isInCooldown = vi.fn(() => false);
    isPositionNegativeCached = vi.fn(() => false);
  },
}));

vi.mock('../src/storage/settings.js', () => ({
  onSettingsSaved: vi.fn(),
  DEFAULT_SETTINGS: {
    level: 'club',
    cloudEval: false,
    autoExplain: false,
    showBoardArrows: true,
  },
  loadSettings: () => mockLoadSettings(),
  saveSettings: (p: any) => mockSaveSettings(p),
}));

vi.mock('../src/storage/explanationCache.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/storage/explanationCache.js')>()),
  getCachedExplanation: mockGetCachedExplanation,
  putCachedExplanation: mockPutCachedExplanation,
  clearExplanationCache: vi.fn(async () => {}),
}));

vi.mock('../src/storage/ratings.js', () => ({
  saveRating: vi.fn(async () => {}),
  deleteRating: vi.fn(async () => {}),
  getRatings: vi.fn(async () => []),
  exportRatingsAsJsonBlob: vi.fn(async () => new Blob(['[]'])),
}));

vi.mock('../src/core/promptBuilder.js', () => ({
  buildPromptForInference: vi.fn(() => ({
    prompt: 'prompt',
    userMessage: 'Best move: Kd2.',
    systemMessage: 'sys',
  })),
  classifyVerdict: vi.fn(() => 'Good'),
}));

import { initSidepanel } from '../src/sidepanel/main.js';
import { panel } from '../src/sidepanel/state.js';
import { ui } from '../src/sidepanel/elements.js';
import { runExplanation } from '../src/sidepanel/explain.js';
import { revalidateFreshTabState } from '../src/sidepanel/pageAccess.js';
import { CHECK_FAILED_MESSAGE, LOCK_OFF_MESSAGE, OTHER_TAB_GAME_MESSAGE } from '../src/lock.js';

const sidepanelHtml = fs.readFileSync(path.resolve(__dirname, '../sidepanel.html'), 'utf-8');
const LINUX_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

describe('Panel per window and tab', () => {
  let onActivatedListeners: Array<(info: any) => void> = [];
  let onUpdatedListeners: Array<(tabId: number, changeInfo: any, tab: any) => void> = [];
  let messageListeners: Array<(msg: any, sender?: any, sendResponse?: any) => void> = [];
  let origUaDesc: PropertyDescriptor | undefined;

  const setupChrome = (overrides: Record<string, any> = {}) => {
    onActivatedListeners = [];
    onUpdatedListeners = [];
    messageListeners = [];
    (globalThis as any).chrome = {
      runtime: {
        lastError: undefined,
        sendMessage: vi.fn((_msg, cb) => cb?.()),
        onMessage: { addListener: (fn: any) => messageListeners.push(fn) },
      },
      tabs: {
        query: vi.fn((_info, cb) => cb?.([])),
        sendMessage: vi.fn((_tabId, _msg, cb) => cb?.(undefined)),
        onActivated: { addListener: (fn: any) => onActivatedListeners.push(fn) },
        onUpdated: { addListener: (fn: any) => onUpdatedListeners.push(fn) },
        create: vi.fn(),
      },
      windows: {
        getCurrent: vi.fn((cb) => cb?.({ id: 1 })),
        onFocusChanged: { addListener: vi.fn() },
      },
      permissions: {
        contains: vi.fn(async () => true),
        request: vi.fn(async () => true),
        onAdded: { addListener: vi.fn() },
        onRemoved: { addListener: vi.fn() },
      },
      scripting: {
        executeScript: vi.fn(async () => []),
      },
      ...overrides,
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    document.documentElement.innerHTML = sidepanelHtml;
    origUaDesc = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
    Object.defineProperty(navigator, 'userAgent', { value: LINUX_CHROME_UA, configurable: true });
    mockEvaluatePageAccess.mockResolvedValue({
      allowed: false,
      reason: LOCK_OFF_MESSAGE,
      pageType: 'game',
      gameId: 'Live1234',
    });
  });

  afterEach(() => {
    if (origUaDesc) Object.defineProperty(navigator, 'userAgent', origUaDesc);
    delete (globalThis as any).chrome;
  });

  it('is not unlocked by an analysis board in another window', async () => {
    let pendingWin1QueryCb: ((tabs: any[]) => void) | null = null;
    const win1LiveTab = { id: 10, windowId: 1, active: true, url: 'https://lichess.org/Live1234' };
    let queryCount = 0;

    setupChrome({
      tabs: {
        query: vi.fn((_info, cb) => {
          queryCount++;
          if (queryCount === 1) {
            cb?.([win1LiveTab]);
          } else {
            // Delay Window 1's query so Window 2's PAGE_STATE_UPDATE arrives in flight
            pendingWin1QueryCb = cb;
          }
        }),
        sendMessage: vi.fn((tabId, msg, cb) => {
          if (tabId === 10 && msg.type === 'GET_PAGE_STATE') {
            cb?.({
              url: 'https://lichess.org/Live1234',
              pageType: 'game',
              gameId: 'Live1234',
              isAllowed: false,
              lockReason: LOCK_OFF_MESSAGE,
              timestamp: Date.now(),
            });
          }
        }),
        onActivated: { addListener: (fn: any) => onActivatedListeners.push(fn) },
        onUpdated: { addListener: (fn: any) => onUpdatedListeners.push(fn) },
      },
    });

    await initSidepanel();
    // Window 1 panel is correctly locked on Window 1's live game
    expect(panel.currentPageState?.isAllowed).toBe(false);
    expect(panel.activeTabId).toBe(10);

    // User switches to Tab 20 (analysis board) in Window 2
    for (const fn of onActivatedListeners) fn({ tabId: 20, windowId: 2 });

    // Tab 20 in Window 2 sends PAGE_STATE_UPDATE (unlocked analysis board)
    const ackFn = vi.fn();
    for (const fn of messageListeners) {
      fn(
        {
          type: 'PAGE_STATE_UPDATE',
          payload: {
            url: 'https://lichess.org/analysis',
            pageType: 'analysis',
            isAllowed: true,
            moves: ['e4'],
            activePly: 1,
            selectedMoveSan: 'e4',
            timestamp: Date.now(),
          },
        },
        { tab: { id: 20, windowId: 2, active: true, url: 'https://lichess.org/analysis' } },
        ackFn
      );
    }

    // Window 1's delayed query completes now, but its sequence ID was invalidated by Window 2's message!
    (pendingWin1QueryCb as any)?.([win1LiveTab]);

    expect(panel.currentPageState?.isAllowed).toBe(false);
  });

  it('is not unlocked by a late message about the previous page', async () => {
    let pendingQueryCb: ((tabs: any[]) => void) | null = null;
    let queryCount = 0;

    setupChrome({
      tabs: {
        query: vi.fn((_info, cb) => {
          queryCount++;
          if (queryCount === 1) {
            cb?.([{ id: 10, windowId: 1, active: true, url: 'https://lichess.org/analysis' }]);
          } else {
            pendingQueryCb = cb;
          }
        }),
        sendMessage: vi.fn((_tabId, msg, cb) => {
          if (msg.type === 'GET_PAGE_STATE') {
            cb?.({
              url: 'https://lichess.org/analysis',
              pageType: 'analysis',
              isAllowed: true,
              moves: ['e4'],
              activePly: 1,
              selectedMoveSan: 'e4',
              timestamp: Date.now(),
            });
          }
        }),
        onActivated: { addListener: (fn: any) => onActivatedListeners.push(fn) },
        onUpdated: { addListener: (fn: any) => onUpdatedListeners.push(fn) },
      },
    });

    await initSidepanel();
    expect(panel.currentPageState?.isAllowed).toBe(true);

    // Tab 10 navigates to a Lichess puzzle
    for (const fn of onUpdatedListeners) {
      fn(
        10,
        { url: 'https://lichess.org/training/12345' },
        { id: 10, windowId: 1, active: true, url: 'https://lichess.org/training/12345' }
      );
    }
    expect(panel.currentPageState?.isAllowed).toBe(false);

    // Stale in-flight PAGE_STATE_UPDATE from /analysis arrives while sender.tab.url is already /training/12345
    for (const fn of messageListeners) {
      fn(
        {
          type: 'PAGE_STATE_UPDATE',
          payload: {
            url: 'https://lichess.org/analysis',
            pageType: 'analysis',
            isAllowed: true,
            moves: ['e4'],
            activePly: 1,
            selectedMoveSan: 'e4',
            timestamp: Date.now(),
          },
        },
        { tab: { id: 10, windowId: 1, active: true, url: 'https://lichess.org/training/12345' } },
        vi.fn()
      );
    }

    // queryActiveTab's query now finishes, but stateEvalSequenceId was incremented by the stale message!
    (pendingQueryCb as any)?.([{ id: 10, windowId: 1, active: true, url: 'https://lichess.org/training/12345' }]);

    expect(panel.currentPageState?.isAllowed).toBe(false);
  });

  it('puts the page script back in a locked game after an update', async () => {
    const executeScript = vi.fn(async () => []);
    mockEvaluatePageAccess.mockResolvedValue({
      allowed: false,
      reason: CHECK_FAILED_MESSAGE,
      pageType: 'game',
      gameId: 'RateLim1',
    });

    setupChrome({
      tabs: {
        query: vi.fn((_info, cb) =>
          cb?.([{ id: 10, windowId: 1, active: true, url: 'https://lichess.org/RateLim1' }])
        ),
        sendMessage: vi.fn((_tabId, _msg, cb) => {
          // Simulate dead/missing content script after extension update
          (globalThis as any).chrome.runtime.lastError = { message: 'Could not establish connection.' };
          cb?.(undefined);
          (globalThis as any).chrome.runtime.lastError = undefined;
        }),
        onActivated: { addListener: (fn: any) => onActivatedListeners.push(fn) },
        onUpdated: { addListener: (fn: any) => onUpdatedListeners.push(fn) },
      },
      scripting: { executeScript },
    });

    await initSidepanel();
    // Wait for evaluateCurrentUrl async completion
    await new Promise((r) => setTimeout(r, 20));

    expect(panel.currentPageState?.lockReason).toBe(CHECK_FAILED_MESSAGE);
    expect(executeScript).toHaveBeenCalled();
  });

  it('drops the explanation of the previous study chapter', async () => {
    const chapter1Fen = '4k3/8/8/8/8/8/4P3/4K2R w K - 0 1';
    const chapter2Fen = '6k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1';

    let currentTabState: any = {
      url: 'https://lichess.org/study/Study123/Chap0001',
      pageType: 'study',
      isAllowed: true,
      initialFen: chapter1Fen,
      moves: [],
      activePly: 0,
      timestamp: Date.now(),
    };

    setupChrome({
      tabs: {
        query: vi.fn((_info, cb) => {
          const tabs = [{ id: 10, windowId: 1, active: true, url: currentTabState.url }];
          cb?.(tabs);
          return Promise.resolve(tabs);
        }),
        sendMessage: vi.fn((_tabId, msg, cb) => {
          const res = msg.type === 'GET_PAGE_STATE' ? currentTabState : { ok: true };
          cb?.(res);
          return Promise.resolve(res);
        }),
        onActivated: { addListener: (fn: any) => onActivatedListeners.push(fn) },
        onUpdated: { addListener: (fn: any) => onUpdatedListeners.push(fn) },
      },
    });

    await initSidepanel();
    await runExplanation('short');
    expect(panel.lastExplanation?.text).toContain('Chapter 1 explanation');
    expect(ui.outputText.textContent).toContain('Chapter 1 explanation');

    // User switches to Chapter 2 (Share tab closed -> state.fen is undefined, initialFen changed, ply 0)
    currentTabState = {
      url: 'https://lichess.org/study/Study123/Chap0002',
      pageType: 'study',
      isAllowed: true,
      initialFen: chapter2Fen,
      moves: [],
      activePly: 0,
      timestamp: Date.now(),
    };

    for (const fn of messageListeners) {
      fn(
        { type: 'PAGE_STATE_UPDATE', payload: currentTabState },
        { tab: { id: 10, windowId: 1, active: true, url: currentTabState.url } },
        vi.fn()
      );
    }

    expect(panel.lastExplanation).toBeNull();
    expect(ui.outputText.textContent).not.toContain('Chapter 1 explanation');
  });

  describe('fair play across tabs', () => {
    interface FakeTab { id: number; url: string; active?: boolean; state?: any; isPlaying?: boolean; hangs?: boolean }

    const analysis = (moves: string[] = ['e4']) => ({
      url: 'https://lichess.org/analysis',
      pageType: 'analysis',
      isAllowed: true,
      moves,
      activePly: moves.length,
      selectedMoveSan: moves.at(-1),
      timestamp: Date.now(),
    });
    const board: FakeTab = { id: 10, url: 'https://lichess.org/analysis', active: true };
    const isOpen = () => panel.currentPageState?.isAllowed;

    /** A browser window with these tabs. The test changes a tab to change what it answers. */
    const openTabs = (tabs: FakeTab[]) => {
      const answer = (value: any, cb?: any) => (cb?.(value), Promise.resolve(value));
      setupChrome({
        tabs: {
          query: vi.fn((info: any, cb?: any) =>
            answer(tabs.filter((tab) => info?.url || tab.active).map((tab) => ({ windowId: 1, ...tab })), cb)
          ),
          sendMessage: vi.fn((tabId: number, message: any, cb?: any) => {
            const tab = tabs.find(({ id }) => id === tabId)!;
            if (tab.hangs) return new Promise(() => {});
            return answer(message.type === 'GET_PAGE_STATE' ? (tab.state ?? analysis()) : { ok: true }, cb);
          }),
          onActivated: { addListener: (fn: any) => onActivatedListeners.push(fn) },
          onUpdated: { addListener: (fn: any) => onUpdatedListeners.push(fn) },
        },
        scripting: {
          executeScript: vi.fn(async ({ target }: any) => [{ result: tabs.find(({ id }) => id === target.tabId)!.isPlaying === true }]),
        },
      });
    };
    const goTo = (tabs: FakeTab[], id: number) => {
      for (const tab of tabs) tab.active = tab.id === id;
      for (const listener of onActivatedListeners) listener({ tabId: id, windowId: 1 });
    };

    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => {
      panel.currentPageState = null; // ends the repeated check
      panel.heldPageState = null;
      vi.useRealTimers();
    });

    it('locks and drops the text when a game starts elsewhere during a run', async () => {
      const game: FakeTab = { id: 20, url: 'https://www.chess.com/game/live/1' };
      openTabs([{ ...board }, game]);
      await initSidepanel();
      let finish!: (value: any) => void;
      mockGenerate.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
      const run = runExplanation('long', { bypassCache: true });
      await vi.advanceTimersByTimeAsync(500);
      expect(mockGenerate).toHaveBeenCalled();

      game.isPlaying = true;
      await vi.advanceTimersByTimeAsync(3000);
      expect(isOpen()).toBe(false);
      finish({ text: 'This takes the center.', metrics: { tokens: 5, tokensPerSec: 20, ttftMs: 50, totalMs: 200, backend: 'cpu' } });
      await run;
      expect(ui.outputText.textContent).not.toContain('takes the center');

      game.isPlaying = false;
      await vi.advanceTimersByTimeAsync(3100);
      expect(isOpen()).toBe(true);
    });

    it('does not open the page of another tab after a late answer', async () => {
      const game: FakeTab = { id: 20, url: 'https://lichess.org/Live1234' };
      const puzzle: FakeTab = {
        id: 30,
        url: 'https://lichess.org/training/9',
        state: { url: 'https://lichess.org/training/9', pageType: 'puzzle', isAllowed: false, lockReason: 'x', timestamp: 0 },
      };
      const tabs = [{ ...board }, game, puzzle];
      openTabs(tabs);
      await initSidepanel();
      const late: Array<(value: any) => void> = [];
      const { executeScript } = chrome.scripting;
      (chrome.scripting as any).executeScript = () => new Promise((resolve) => late.push(resolve));
      const run = runExplanation('short');
      await vi.advanceTimersByTimeAsync(100);
      goTo(tabs, 30);
      await vi.advanceTimersByTimeAsync(0);
      for (const resolve of late) resolve([{ result: true }]);
      await run;
      chrome.scripting.executeScript = executeScript;
      await vi.advanceTimersByTimeAsync(7000);
      expect(isOpen()).toBe(false);
      expect(panel.currentPageState?.pageType).toBe('puzzle');
    });

    it('locks at once in a game tab that does not answer, also behind the lock for another tab', async () => {
      const game: FakeTab = { id: 20, url: 'https://lichess.org/Live1234', hangs: true };
      const tabs = [{ ...board }, game];
      openTabs(tabs);
      await initSidepanel();
      await vi.advanceTimersByTimeAsync(50);
      expect(isOpen()).toBe(true);
      goTo(tabs, 20);
      expect(isOpen()).toBe(false);

      goTo(tabs, 10);
      game.isPlaying = true;
      await vi.advanceTimersByTimeAsync(4000);
      expect(panel.heldPageState).not.toBeNull();
      goTo(tabs, 20);
      game.isPlaying = false;
      await vi.advanceTimersByTimeAsync(7000);
      expect(isOpen()).toBe(false);
    });

    it('stays locked before a run when the page hangs or answers for the previous page', async () => {
      const tab: FakeTab = { ...board };
      openTabs([tab]);
      await initSidepanel();
      tab.hangs = true;
      const run = runExplanation('short');
      await vi.advanceTimersByTimeAsync(12_000);
      await run;
      expect(panel.isGenerating).toBe(false);
      expect(panel.currentPageState?.lockReason).toBe(CHECK_FAILED_MESSAGE);

      tab.hangs = false;
      tab.url = 'https://lichess.org/Live1234';
      expect((await revalidateFreshTabState())?.isAllowed).toBe(false);
    });

    const liveGame = {
      url: 'https://lichess.org/Live1234',
      pageType: 'game',
      gameId: 'Live1234',
      isAllowed: false,
      lockReason: LOCK_OFF_MESSAGE,
      timestamp: 0,
    };

    it('shows nothing of the analysis board, not even for a moment, when the user leaves a running game', async () => {
      const game: FakeTab = { id: 20, url: liveGame.url, state: liveGame, isPlaying: true, active: true };
      const tabs = [{ ...board, active: false }, game];
      openTabs(tabs);
      await initSidepanel();
      const states: unknown[] = [];
      const { executeScript } = chrome.scripting;
      (chrome.scripting as any).executeScript = (script: any) => (states.push(isOpen()), (executeScript as any)(script));
      goTo(tabs, 10);
      states.push(isOpen());
      await vi.advanceTimersByTimeAsync(10);
      expect(states).toEqual([false, false]);
      expect(isOpen()).toBe(false);

      game.isPlaying = false;
      await vi.advanceTimersByTimeAsync(3100);
      expect(isOpen()).toBe(true);
    });

    it.each(['the panel just opened', 'the user comes from a tab without chess'])('shows nothing for a moment either when %s', async (start) => {
      const isFresh = start === 'the panel just opened';
      const game: FakeTab = { id: 20, url: liveGame.url, state: liveGame, isPlaying: true, active: !isFresh };
      const tabs = [{ ...board, active: isFresh }, game, { id: 30, url: 'https://mail.example.com/' }];
      openTabs(tabs);
      const states: unknown[] = [];
      const { executeScript } = chrome.scripting;
      (chrome.scripting as any).executeScript = (script: any) => (states.push(isOpen() === true), (executeScript as any)(script));
      await initSidepanel();
      if (!isFresh) {
        goTo(tabs, 30);
        await vi.advanceTimersByTimeAsync(100);
        goTo(tabs, 10);
      }
      await vi.advanceTimersByTimeAsync(100);
      expect(states.length).toBeGreaterThan(0);
      expect(states).not.toContain(true);
      expect(isOpen()).toBe(false);
      expect(panel.currentPageState?.lockReason).toBe(OTHER_TAB_GAME_MESSAGE);
    });

    it('locks when a slow tab says yes too late', async () => {
      const game: FakeTab = { id: 20, url: liveGame.url, state: liveGame, isPlaying: true };
      openTabs([{ ...board }, game]);
      const { executeScript } = chrome.scripting;
      (chrome.scripting as any).executeScript = async (script: any) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return (executeScript as any)(script);
      };
      await initSidepanel();
      await vi.advanceTimersByTimeAsync(1600);
      for (let i = 0; i < 20; i++) {
        expect(isOpen()).toBe(false);
        await vi.advanceTimersByTimeAsync(500);
      }
    });

    it('does not open the held board in the game tab when the user returns to it during a check', async () => {
      const game: FakeTab = { id: 20, url: liveGame.url, state: liveGame, isPlaying: true };
      const tabs = [{ ...board }, game];
      openTabs(tabs);
      await initSidepanel();
      await vi.advanceTimersByTimeAsync(10);
      expect(panel.heldPageState).not.toBeNull();
      let answer!: (value: any) => void;
      (chrome.scripting as any).executeScript = () => new Promise((resolve) => (answer = resolve));
      await vi.advanceTimersByTimeAsync(3000);
      (chrome.tabs as any).query = vi.fn(() => new Promise(() => {})); // the browser is slow to name the open tab
      goTo(tabs, 20);
      answer([{ result: false }]);
      await vi.advanceTimersByTimeAsync(10);
      expect(isOpen()).not.toBe(true);
    });

    it.each([liveGame.url, 'https://www.chess.com/game/live/1'])(
      'does not take the board of the previous page for %s after a new start of the page script',
      async (url) => {
        openTabs([{ id: 10, url, active: true, state: analysis() }]);
        await initSidepanel();
        await vi.advanceTimersByTimeAsync(100);
        expect(isOpen()).toBe(false);
        expect((await revalidateFreshTabState())?.isAllowed).toBe(false);
      }
    );

    describe('the start of a game review', () => {
      const GAME = 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6'.split(' ');
      const start = () => document.getElementById('btn-review-start')!.click();

      it('stays locked when the answer of the old tab comes after a switch to a live game', async () => {
        const tabs: FakeTab[] = [{ ...board, state: analysis(GAME) }, { id: 20, url: liveGame.url, state: liveGame }];
        openTabs(tabs);
        await initSidepanel();
        await vi.advanceTimersByTimeAsync(100);
        expect(isOpen()).toBe(true);

        const send = chrome.tabs.sendMessage as any;
        let answerLate!: () => void;
        (chrome.tabs as any).sendMessage = vi.fn((tabId: number, message: any, cb?: any) =>
          tabId === 10 && message.type === 'GET_PAGE_STATE' && !cb
            ? new Promise((resolve) => (answerLate = () => resolve(analysis(GAME))))
            : send(tabId, message, cb)
        );
        start();
        await vi.advanceTimersByTimeAsync(20);
        tabs[1].isPlaying = true;
        goTo(tabs, 20);
        await vi.advanceTimersByTimeAsync(50);
        mockStockfishEvaluate.mockClear();
        answerLate();
        await vi.advanceTimersByTimeAsync(200);
        expect(isOpen()).toBe(false);
        expect(document.getElementById('review-panel')!.style.display).toBe('none');
        expect(mockStockfishEvaluate).not.toHaveBeenCalled();
      });

      it('stops a running explanation when the page turns out to be a live game', async () => {
        const tab: FakeTab = { ...board, state: analysis(GAME) };
        openTabs([tab]);
        await initSidepanel();
        await vi.advanceTimersByTimeAsync(100);
        let finish!: (value: any) => void;
        mockGenerate.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
        const run = runExplanation('short');
        await vi.waitFor(() => expect(mockGenerate).toHaveBeenCalled(), 5000);

        Object.assign(tab, { url: liveGame.url, state: liveGame });
        start();
        await vi.advanceTimersByTimeAsync(100);
        expect(isOpen()).toBe(false);
        expect(panel.isGenerating).toBe(false);
        finish({ text: 'This takes the center.', metrics: { tokens: 5, tokensPerSec: 20, ttftMs: 50, totalMs: 200, backend: 'cpu' } });
        await run;
        expect(panel.lastExplanation).toBeNull();
      });
    });

    it('follows the tab that reports before the first question to the browser is answered', async () => {
      openTabs([{ ...board }]);
      const { query } = chrome.tabs;
      (chrome.tabs as any).query = vi.fn((info: any) => (info?.url ? Promise.resolve([]) : undefined));
      await initSidepanel();
      expect(panel.activeTabId).toBeNull();
      for (const listener of messageListeners) {
        listener({ type: 'PAGE_STATE_UPDATE', payload: analysis() }, { tab: { windowId: 1, ...board } }, vi.fn());
      }
      expect(panel.activeTabId).toBe(10);
      chrome.tabs.query = query;
    });
  });
});
