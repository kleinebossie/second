// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  BOTH_SITES_ACCESS_MESSAGE,
  CHECK_FAILED_MESSAGE,
  CHESSCOM_ACCESS_MESSAGE,
  OTHER_PAGE_MESSAGE,
  SITE_ACCESS_MESSAGE,
} from '../src/lock.js';

const {
  mockIsModelLoaded,
  mockIsModelCached,
  mockLoadModel,
  mockAbortLoad,
  mockCancelDownload,
  mockGetRuntimeInfo,
  mockGenerate,
  mockStop,
  mockDeleteModelCache,
  mockUnloadModel,
  mockCheckHardware,
  mockStockfishInit,
  mockStockfishEvaluate,
  mockStockfishEvaluateAux,
  mockCloudGetEvaluation,
} = vi.hoisted(() => {
  const sfEval = vi.fn(async (fen: string) => ({
    fen,
    depth: 14,
    pvs: [{ moves: ['b8c6'], score: { type: 'cp', value: 150 } }],
  }));
  return {
    mockIsModelLoaded: vi.fn(() => false),
    mockIsModelCached: vi.fn(async () => false),
    mockLoadModel: vi.fn(async (_onProgress?: any, _opts?: any) => {}),
    mockAbortLoad: vi.fn(),
    mockCancelDownload: vi.fn(),
    mockGetRuntimeInfo: vi.fn(() => ({
      backend: 'webgpu' as const,
      threads: 4,
      loaded: false,
    })),
    mockGenerate: vi.fn(
      async (
        _prompt?: string,
        _onToken?: (t: string) => void,
        _opts?: any
      ): Promise<{
        text: string;
        metrics?: {
          tokens: number;
          tokensPerSec: number;
          ttftMs: number;
          totalMs: number;
          backend: 'webgpu' | 'cpu';
        };
      }> => ({
        text: 'Moving the knight to 24... Nd4 exposes f7.',
        metrics: {
          tokens: 12,
          tokensPerSec: 36.5,
          ttftMs: 120,
          totalMs: 450,
          backend: 'webgpu',
        },
      })
    ),
    mockStop: vi.fn(),
    mockDeleteModelCache: vi.fn(async () => {}),
    mockUnloadModel: vi.fn(async () => {}),
    mockCheckHardware: vi.fn(async () => ({
      webAssemblySupported: true,
      webGpuSupported: true,
      adapterInfo: 'Mock GPU',
      isWeakDevice: false,
    })),
    mockStockfishInit: vi.fn(async () => {}),
    mockStockfishEvaluate: sfEval,
    mockStockfishEvaluateAux: vi.fn((fen: string, opts?: any) => (sfEval as any)(fen, opts)),
    mockCloudGetEvaluation: vi.fn(async (_fen?: string, _opts?: any) => null),
  };
});

const usualSearch = mockStockfishEvaluate.getMockImplementation()!;

vi.mock('../src/runtime/modelMetadata.js', () => ({
  checkHardwareCapabilities: mockCheckHardware,
  probeModelCachedInOpfs: vi.fn(async () => null),
  hasObsoleteModelFiles: vi.fn(async () => false),
  removeObsoleteModelFiles: vi.fn(async () => {}),
}));

vi.mock('../src/runtime/modelRunner.js', () => {
  return {
    ModelRunner: class {
      isModelLoaded = mockIsModelLoaded;
      isModelCached = mockIsModelCached;
      loadModel = mockLoadModel;
      abortLoad = mockAbortLoad;
      cancelDownload = mockCancelDownload;
      getRuntimeInfo = mockGetRuntimeInfo;
      generate = mockGenerate;
      stop = mockStop;
      deleteModelCache = mockDeleteModelCache;
      unloadModel = mockUnloadModel;
      static checkHardware = mockCheckHardware;
    },
  };
});

vi.mock('../src/lock.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lock.js')>()),
  LOCK_OFF_MESSAGE: 'Second is off during live games. Open the game after it ends.',
  getCachedFinishedGameData: vi.fn(() => undefined),
  evaluatePageAccess: vi.fn(async (url: string) => {
    if (!url) return { allowed: false, reason: OTHER_PAGE_MESSAGE, pageType: 'other' };
    if (url.includes('analysis') || url.includes('study')) {
      return { allowed: true, reason: 'Analysis board is open for study.', pageType: 'analysis' };
    }
    return {
      allowed: false,
      reason: 'Second is off during live games. Open the game after it ends.',
      pageType: 'game',
      gameId: 'abcdefgh',
    };
  }),
}));

vi.mock('../src/api/lichessApi.js', () => ({
  fetchLichessGameApi: vi.fn(async () => null),
  clearApiGameCache: vi.fn(),
}));

const mockSfCache = new Map<string, any>();

vi.mock('../src/engine/stockfish.js', () => ({
  StockfishEngine: class {
    init = mockStockfishInit;
    evaluate = mockStockfishEvaluate;
    evaluateAux = mockStockfishEvaluateAux;
    getCached = (fen: string) => mockSfCache.get(fen) ?? null;
    seedCache = (fen: string, res: any) => mockSfCache.set(fen, res);
    isUsingMultiThread = () => false;
    terminate = vi.fn();
  },
}));

vi.mock('../src/engine/cloudEval.js', () => ({
  CloudEvalClient: class {
    setEnabled = vi.fn();
    getEvaluation = mockCloudGetEvaluation;
    getCached = vi.fn(() => null);
    isInCooldown = vi.fn(() => false);
    isPositionNegativeCached = vi.fn(() => false);
  },
}));

vi.mock('../src/core/promptBuilder.js', () => ({
  buildPromptForInference: vi.fn(() => ({
    prompt: '<|im_start|>user\nMock prompt<|im_end|>',
    userMessage: 'Mock user message',
    systemMessage: 'Mock system message',
  })),
  classifyVerdict: vi.fn(() => 'Blunder'),
}));

vi.mock('../src/core/moveResolution.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/moveResolution.js')>()),
  resolveMoveContext: vi.fn((moves: string[], activePly?: number, selectedSan?: string) => ({
    fenBefore: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
    fenAfter: 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
    moveSan: selectedSan || (activePly && moves[activePly - 1]) || 'Nc6',
    moveUci: 'b8c6',
  })),
}));

const mockSaveRating = vi.fn(async (_rating: any) => {});
const mockDeleteRating = vi.fn(async (_id: string) => {});
const mockGetRatings = vi.fn(async (): Promise<any[]> => []);
const mockClearRatings = vi.fn(async () => {});
vi.mock('../src/storage/ratings.js', () => ({
  saveRating: (rating: any) => mockSaveRating(rating),
  deleteRating: (id: string) => mockDeleteRating(id),
  getRatings: () => mockGetRatings(),
  clearRatings: () => mockClearRatings(),
  exportRatingsAsJsonBlob: vi.fn(async () => new Blob(['[]'], { type: 'application/json' })),
}));

const mockLoadSettings = vi.fn(async (): Promise<any> => ({
  level: 'club',
  cloudEval: true,
  autoExplain: false,
  showBoardArrows: true,
}));
const mockSaveSettings = vi.fn(async (partial: any) => ({
  level: 'club',
  cloudEval: true,
  autoExplain: false,
  showBoardArrows: true,
  ...partial,
}));

const mockOnSettingsSaved = vi.fn();
vi.mock('../src/storage/settings.js', () => ({
  onSettingsSaved: (listener: any) => mockOnSettingsSaved(listener),
  DEFAULT_SETTINGS: {
    level: 'club',
    cloudEval: true,
    autoExplain: false,
    showBoardArrows: true,
  },
  loadSettings: () => mockLoadSettings(),
  saveSettings: (p: any) => mockSaveSettings(p),
}));

// These tests are about the panel, so the texts are fixed
vi.mock('../src/core/openingSentence.js', async (load) => (await import('./helpers/plainTexts.js')).plainOpening(await load()));
vi.mock('../src/core/positionText.js', async (load) => (await import('./helpers/plainTexts.js')).plainPosition(await load()));
vi.mock('../src/core/plans.js', async (load) => (await import('./helpers/plainTexts.js')).plainFrame(await load()));
vi.mock('../src/core/walkthrough.js', async (load) => (await import('./helpers/plainTexts.js')).plainWalks(await load()));
vi.mock('../src/core/coachNotes.js', async (load) => (await import('./helpers/plainTexts.js')).plainNotes(await load()));
vi.mock('../src/core/coachCheck.js', async (load) => (await import('./helpers/plainTexts.js')).plainCheck(await load()));

import { initSidepanel } from '../src/sidepanel/main.js';
import { clearExplanationCache } from '../src/storage/explanationCache.js';
import {
  buildBadExplanationIssueUrl,
  formatDiscordShareCard,
  formatLichessStudyComment,
  getReviewUrl,
} from '../src/sidepanel/sharing.js';

import { runExplanation } from '../src/sidepanel/explain.js';
import { panel } from '../src/sidepanel/state.js';
import { resolveMoveContext } from '../src/core/moveResolution.js';
import { CODE_NEXT, CODE_TEXT, plainTexts } from './helpers/plainTexts.js';

const sidepanelHtml = fs.readFileSync(
  path.resolve(__dirname, '../sidepanel.html'),
  'utf-8'
);

describe('Sidepanel UI Controller & State Integrity', () => {
  let messageListeners: Array<(msg: any, sender?: any) => void> = [];
  let onActivatedListeners: Array<(info: any) => void> = [];
  let tabResponse: any = null;

  beforeEach(async () => {
    await clearExplanationCache();
    vi.clearAllMocks();
    mockStockfishEvaluate.mockImplementation(usualSearch);
    mockSfCache.clear();
    mockCheckHardware.mockResolvedValue({
      webAssemblySupported: true,
      webGpuSupported: true,
      adapterInfo: 'Mock GPU',
      isWeakDevice: false,
    });
    mockIsModelLoaded.mockReturnValue(false);
    mockIsModelCached.mockResolvedValue(false);
    messageListeners = [];
    onActivatedListeners = [];
    Object.assign(panel, { hasOldModel: false });
    vi.mocked((await import('../src/runtime/modelMetadata.js')).hasObsoleteModelFiles).mockResolvedValue(false);
    tabResponse = {
      url: 'https://lichess.org/analysis',
      pageType: 'analysis',
      isAllowed: true,
      moves: ['e4', 'e5', 'Nf3', 'Nc6'],
      selectedMoveSan: 'Nc6',
      activePly: 4,
      timestamp: Date.now(),
    };

    document.documentElement.innerHTML = sidepanelHtml;
    Element.prototype.scrollIntoView = vi.fn();

    (globalThis as any).chrome = {
      runtime: {
        onMessage: {
          // A message from a content script always names its tab
          addListener: (fn: (msg: any, sender: any, sendResponse?: any) => void) =>
            messageListeners.push((msg: any, sender: any = { tab: {} }, sendResponse?: any) =>
              fn(msg, sender, sendResponse)
            ),
        },
        lastError: null,
      },
      scripting: {
        executeScript: vi.fn(async () => []),
      },
      tabs: {
        query: vi.fn((_q: any, cb?: (tabs: any[]) => void) => {
          const tabs = [{ id: 1, url: tabResponse?.url || 'https://lichess.org/analysis' }];
          if (cb) cb(tabs);
          return Promise.resolve(tabs);
        }),
        sendMessage: vi.fn((_tabId: number, _msg: any, cb?: (resp: any) => void) => {
          if (cb) cb(tabResponse);
          return Promise.resolve(tabResponse);
        }),
        onActivated: {
          addListener: (fn: (info: any) => void) => onActivatedListeners.push(fn),
        },
        onUpdated: { addListener: vi.fn() },
      },
    };

    await initSidepanel();
    await new Promise((r) => setTimeout(r, 20));
  });

  it('renders Variation 6A header with formatted move number and keeps dock controls gated initially', () => {
    const movePill = document.getElementById('selected-move-pill')!;
    const btnLonger = document.getElementById('btn-more-detail') as HTMLButtonElement;
    const btnUp = document.getElementById('btn-rate-up') as HTMLButtonElement;
    const btnDown = document.getElementById('btn-rate-down') as HTMLButtonElement;

    expect(movePill.textContent).toBe('2... Nc6');
    expect(btnLonger.disabled).toBe(true);
    expect(btnUp.disabled).toBe(true);
    expect(btnDown.disabled).toBe(true);
    expect(btnUp.getAttribute('aria-pressed')).toBe('false');
    expect(btnDown.getAttribute('aria-pressed')).toBe('false');
  });

  it('enforces explicit download consent gate when model is neither loaded nor cached', async () => {
    mockIsModelLoaded.mockReturnValue(false);
    mockIsModelCached.mockResolvedValue(false);

    const output = document.getElementById('output-text')!;
    document.getElementById('btn-explain-move')!.click();
    await vi.waitFor(() => expect(output.textContent).toBe(CODE_TEXT));
    expect(document.activeElement?.id).not.toBe('btn-download-model');

    // Only a new text needs the model. The one on screen stays.
    document.getElementById('btn-regenerate')!.click();
    await vi.waitFor(() => expect(document.activeElement?.id).toBe('btn-download-model'));

    // Must NOT call loadModel without user clicking Download Model
    expect(mockLoadModel).not.toHaveBeenCalled();
    expect(output.textContent).toBe(CODE_TEXT);
    expect(document.getElementById('status-indicator')!.textContent).toBe('Ready');
    expect(document.getElementById('model-banner-desc')!.textContent).toContain('~510 MB download');
    expect(document.getElementById('sr-announcer')!.textContent).toBe('Download the model above to get a new text.');
  });

  it('offers an update instead of a first download when a model of an older version is on disk', async () => {
    const { hasObsoleteModelFiles } = await import('../src/runtime/modelMetadata.js');
    vi.mocked(hasObsoleteModelFiles).mockResolvedValue(true);
    mockIsModelLoaded.mockReturnValue(false);
    mockIsModelCached.mockResolvedValue(false);
    try {
      document.getElementById('btn-explain-move')!.click();
      await vi.waitFor(() => expect((document.getElementById('btn-regenerate') as HTMLButtonElement).disabled).toBe(false));
      document.getElementById('btn-regenerate')!.click();
      await vi.waitFor(() =>
        expect(document.getElementById('model-banner-title')!.textContent).toBe('Update the AI model')
      );
      expect(document.getElementById('model-banner-desc')!.textContent).toContain('~510 MB download');
      expect(mockLoadModel).not.toHaveBeenCalled();
    } finally {
      vi.mocked(hasObsoleteModelFiles).mockResolvedValue(false);
    }
  });

  it('fails closed immediately if active tab switched to a live game before Explain Move', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    // Simulate user switching to a live game right before clicking Explain Move
    tabResponse = {
      url: 'https://lichess.org/abcdefgh',
      pageType: 'game',
      gameId: 'abcdefgh',
      isAllowed: false,
      lockReason: 'Second is off during live games. Open the game after it ends.',
      timestamp: Date.now(),
    };

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 30));

    expect(mockGenerate).not.toHaveBeenCalled();
    expect(document.getElementById('lock-banner')!.style.display).toBe('flex');
    expect(btnExplain.disabled).toBe(true);
    expect(document.getElementById('status-indicator')!.textContent).toBe('Locked');
  });

  it('shows highlighted commentary, sets verdict, enables ratings with generating model, and invalidates on move change', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 40));

    const outputText = document.getElementById('output-text')!;
    expect(outputText.innerHTML).toContain('tok-piece');
    expect(outputText.innerHTML).toContain('tok-move');
    expect(outputText.innerHTML).toContain('tok-square');

    const verdictEl = document.getElementById('selected-move-verdict')!;
    expect(verdictEl.style.display).toBe('inline-block');
    expect(verdictEl.textContent).toBeTruthy();

    const btnUp = document.getElementById('btn-rate-up') as HTMLButtonElement;
    const btnLonger = document.getElementById('btn-more-detail') as HTMLButtonElement;
    expect(btnUp.disabled).toBe(false);
    expect(btnLonger.disabled).toBe(false);

    // Navigating to a new move resets rating state and the buttons
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: {
          ...tabResponse,
          moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'],
          selectedMoveSan: 'Bb5',
          activePly: 5,
        },
      });
    }

    expect(document.getElementById('selected-move-pill')!.textContent).toBe('3. Bb5');
    expect(verdictEl.style.display).toBe('none');
    expect(btnUp.disabled).toBe(true);
    expect(btnUp.getAttribute('aria-pressed')).toBe('false');
  });

  it('manages settings modal keyboard focus, Escape key, and inert background', () => {
    const btnOpen = document.getElementById('btn-settings-open') as HTMLButtonElement;
    const modal = document.getElementById('settings-modal')!;
    const appShell = document.getElementById('app-shell')!;
    const settingCloudEval = document.getElementById('setting-cloud-eval')!;

    expect(document.getElementById('setting-level')).toBeNull();

    btnOpen.focus();
    btnOpen.click();

    expect(modal.classList.contains('open')).toBe(true);
    expect(modal.getAttribute('aria-hidden')).toBe('false');
    expect(appShell.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(settingCloudEval);

    // Pressing Escape closes modal and restores focus to trigger
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(modal.classList.contains('open')).toBe(false);
    expect(modal.getAttribute('aria-hidden')).toBe('true');
    expect(appShell.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(btnOpen);
  });

  it('shows the text from code when the model gives no text', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);
    for (let i = 0; i < 4; i++) mockGenerate.mockResolvedValueOnce({ text: '' });
    document.getElementById('btn-explain-move')!.click();
    const text = () => document.getElementById('output-text')!.textContent;
    await vi.waitFor(() => expect(text()).toBe(CODE_TEXT));
    expect(document.getElementById('status-indicator')!.textContent).toBe('Ready');
  });

  it('aborts in-flight generation when user navigates to a new move and discards stale commentary', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    let resolveSlowGen: (v: any) => void = () => {};
    mockGenerate.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSlowGen = resolve;
    }));

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 20));

    expect(document.getElementById('status-indicator')!.textContent).toBe('Writing...');

    // User navigates away while generation is in flight
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: {
          ...tabResponse,
          moves: ['e4', 'e5', 'Nf3', 'Nc6', 'd4'],
          selectedMoveSan: 'd4',
          activePly: 5,
        },
      });
    }

    expect(document.getElementById('selected-move-pill')!.textContent).toBe('3. d4');

    // Late resolving in-flight promise must be discarded due to generationEpoch mismatch
    resolveSlowGen({ text: 'Stale commentary for Nc6' });
    await new Promise((r) => setTimeout(r, 20));

    expect(document.getElementById('output-text')!.textContent).not.toContain('Stale commentary for Nc6');
    expect(document.getElementById('btn-rate-up')!.getAttribute('aria-pressed')).toBe('false');

    // Critically: Explain Move must be re-enabled and ready to explain the new move immediately
    expect(btnExplain.disabled).toBe(false);
    expect(document.getElementById('status-indicator')!.textContent).toBe('Ready');

    tabResponse = {
      ...tabResponse,
      moves: ['e4', 'e5', 'Nf3', 'Nc6', 'd4'],
      selectedMoveSan: 'd4',
      activePly: 5,
    };
    mockGenerate.mockResolvedValueOnce({ text: 'Playing 3. d4 opens the center.' });
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 30));

    expect(document.getElementById('output-text')!.textContent).toContain('Playing 3. d4 opens the center.');
    expect(btnExplain.disabled).toBe(false);
  });

  it('does not self-abort when revalidateFreshTabState returns a newer move clicked just before Explain Move', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    // Content script has a newer move than what sidepanel last received
    tabResponse = {
      ...tabResponse,
      moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'],
      selectedMoveSan: 'Bb5',
      activePly: 5,
    };
    mockGenerate.mockResolvedValueOnce({ text: '3. Bb5 pins the knight.' });

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(document.getElementById('selected-move-pill')!.textContent).toBe('3. Bb5');
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(document.getElementById('output-text')!.textContent).toContain('3. Bb5 pins the knight.');
    expect(btnExplain.disabled).toBe(false);
  });

  it('supports Longer commentary flow and rating toggle-off', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    mockGenerate.mockImplementationOnce(async (_prompt?: string, onToken?: (t: string) => void) => {
      onToken?.('2... Nc6 develops normally.');
      return { text: '2... Nc6 develops normally.' };
    });

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 40));

    // Click Longer button to generate detailed commentary, then toggle back to Shorter instantaneously
    const btnLonger = document.getElementById('btn-more-detail') as HTMLButtonElement;
    expect(btnLonger.disabled).toBe(false);
    expect(btnLonger.textContent).toBe('Longer');
    mockGenerate.mockResolvedValueOnce({ text: 'Extended analysis of 2... Nc6.' });
    btnLonger.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(btnLonger.disabled).toBe(false);
    expect(btnLonger.textContent).toBe('Shorter');
    expect(btnLonger.title).toContain('shorter explanation');
    expect(document.getElementById('output-text')!.textContent).toContain('Extended analysis of 2... Nc6.');

    // Switching back to Shorter restores the cached short commentary without re-running inference
    btnLonger.click();
    await new Promise((r) => setTimeout(r, 40));
    expect(btnLonger.disabled).toBe(false);
    expect(btnLonger.textContent).toBe('Longer');
    expect(document.getElementById('output-text')!.textContent).toContain('2... Nc6 develops normally.');
    expect(mockGenerate).toHaveBeenCalledTimes(2);

    // Vote up, then click again to toggle off
    const btnUp = document.getElementById('btn-rate-up') as HTMLButtonElement;
    btnUp.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(btnUp.getAttribute('aria-pressed')).toBe('true');
    expect(mockSaveRating).toHaveBeenCalledTimes(1);

    btnUp.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(btnUp.getAttribute('aria-pressed')).toBe('false');
    expect(mockDeleteRating).toHaveBeenCalledTimes(1);
  });

  it('handles explicit model download progress, mid-download Explain Move protection, and download failure', async () => {
    mockIsModelLoaded.mockReturnValue(false);
    mockIsModelCached.mockResolvedValue(false);

    let rejectDownload: (err: Error) => void = () => {};
    mockLoadModel.mockImplementationOnce(
      (onProgress: any) =>
        new Promise((_resolve, reject) => {
          onProgress({ phase: 'downloading', percent: 43, loadedBytes: 45 * 1048576, totalBytes: 100 * 1048576, message: '45% downloaded' });
          rejectDownload = reject;
        })
    );

    const btnDownload = document.getElementById('btn-download-model') as HTMLButtonElement;
    const progressTrack = document.getElementById('download-progress-track')!;
    const progressText = document.getElementById('download-progress-text')!;
    btnDownload.click();
    await new Promise((r) => setTimeout(r, 20));

    expect(btnDownload.disabled).toBe(true);
    expect(progressTrack.style.display).toBe('block');
    expect(progressTrack.getAttribute('aria-valuenow')).toBe('45');
    expect(progressText.textContent).toBe('45% · 45.0 MB of 100 MB');

    // Clicking Explain Move mid-download must NOT wipe the progress bar
    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(progressTrack.style.display).toBe('block');
    expect(btnDownload.disabled).toBe(true);

    // Simulate download failure -> error shown and download button re-enabled
    rejectDownload(new Error('Network offline'));
    await new Promise((r) => setTimeout(r, 20));
    expect(progressText.textContent).toBe('Network offline');
    expect(document.getElementById('model-banner-title')!.textContent).toBe('Download failed');
    expect(document.getElementById('download-progress-row')!.getAttribute('role')).toBe('alert');
    expect(btnDownload.disabled).toBe(false);
    expect(document.getElementById('status-indicator')!.textContent).toBe('Download error');

    // Retry succeeds -> banner hides
    mockLoadModel.mockResolvedValueOnce(undefined);
    btnDownload.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('model-banner')!.style.display).toBe('none');
    expect(document.getElementById('status-indicator')!.textContent).toBe('Ready');
  });

  it('supports inline delete-weights confirmation and modal Tab/Shift+Tab focus trapping', async () => {
    const btnOpen = document.getElementById('btn-settings-open') as HTMLButtonElement;
    const modal = document.getElementById('settings-modal')!;
    const btnDelete = document.getElementById('btn-delete-model') as HTMLButtonElement;
    const confirmRow = document.getElementById('delete-confirm-row')!;
    const btnNo = document.getElementById('btn-confirm-delete-no') as HTMLButtonElement;
    const btnYes = document.getElementById('btn-confirm-delete-yes') as HTMLButtonElement;

    btnOpen.click();
    expect(modal.classList.contains('open')).toBe(true);

    // Force layout-visible offsetParent in jsdom for focusables check
    const modalButtons = Array.from(
      modal.querySelectorAll<HTMLElement>('button, select, input')
    );
    for (const el of modalButtons) {
      Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => modal });
    }

    const btnSettingsClose = document.getElementById('btn-settings-close') as HTMLButtonElement;

    // Shift+Tab from first focusable (close button) wraps to last visible focusable (delete button)
    btnSettingsClose.focus();
    const shiftTabEvt = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true });
    document.dispatchEvent(shiftTabEvt);
    expect(shiftTabEvt.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(btnDelete);

    // Tab from last visible focusable wraps back to first
    const tabEvt = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, cancelable: true });
    document.dispatchEvent(tabEvt);
    expect(tabEvt.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(btnSettingsClose);

    // Inline delete confirmation: Cancel preserves cache
    btnDelete.click();
    expect(confirmRow.style.display).toBe('flex');
    expect(document.activeElement).toBe(btnNo);

    btnNo.click();
    expect(confirmRow.style.display).toBe('none');
    expect(mockDeleteModelCache).not.toHaveBeenCalled();

    // Confirm deletes cache and closes modal
    btnDelete.click();
    btnYes.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockDeleteModelCache).toHaveBeenCalledTimes(1);
    expect(modal.classList.contains('open')).toBe(false);
    expect(document.getElementById('model-banner')!.style.display).toBe('flex');
  });

  it('falls back across currentWindow when lastFocusedWindow returns no tabs during revalidation', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    (globalThis as any).chrome.tabs.query = vi.fn((q: any, cb?: (tabs: any[]) => void) => {
      const tabs = q.lastFocusedWindow
        ? []
        : [{ id: 1, url: 'https://lichess.org/analysis' }];
      if (cb) cb(tabs);
      return Promise.resolve(tabs);
    });

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(document.getElementById('lock-banner')!.style.display).toBe('none');
  });

  it('fails closed when tab query returns no active tab', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    // Simulate query returning empty tabs array
    (globalThis as any).chrome.tabs.query = vi.fn(() => Promise.resolve([]));

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 20));

    expect(mockGenerate).not.toHaveBeenCalled();
    expect(document.getElementById('lock-banner')!.style.display).toBe('flex');
    expect(document.getElementById('lock-banner-text')!.textContent).toContain('Open a chess tab to use Second');
  });

  it('ignores PAGE_STATE_UPDATE messages from background or non-active tabs', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 40));
    expect(document.getElementById('output-text')!.textContent).toContain('Nd4');

    // Inactive background tab or different window active tab emits update
    for (const listener of messageListeners) {
      listener(
        {
          type: 'PAGE_STATE_UPDATE',
          payload: {
            ...tabResponse,
            isAllowed: false,
            lockReason: 'Second is off during live games.',
            pageType: 'game',
          },
        },
        { tab: { id: 99, active: false } }
      );
      listener(
        {
          type: 'PAGE_STATE_UPDATE',
          payload: {
            ...tabResponse,
            moves: ['d4'],
            selectedMoveSan: 'd4',
            activePly: 1,
          },
        },
        { tab: { id: 99, active: true } }
      );
    }

    expect(document.getElementById('selected-move-pill')!.textContent).toBe('2... Nc6');
    expect(document.getElementById('output-text')!.textContent).toContain('Nd4');
    expect(document.getElementById('lock-banner')!.style.display).toBe('none');
  });

  it('removes the arrows from the board in the tab that the user leaves', async () => {
    const [{ id: oldTab }] = await chrome.tabs.query({});
    const sent = vi.mocked(chrome.tabs.sendMessage as any);
    sent.mockClear();
    for (const fn of onActivatedListeners) fn({ tabId: 999 });
    expect(sent.mock.calls[0].slice(0, 2)).toEqual([oldTab, { type: 'CLEAR_BOARD_HIGHLIGHT' }]);
  });

  it('fails closed in queryActiveTab() when chrome.tabs.query returns no tabs on activation', async () => {
    (globalThis as any).chrome.tabs.query = vi.fn((_q: any, cb?: (tabs: any[]) => void) => {
      if (cb) cb([]);
      return Promise.resolve([]);
    });

    for (const fn of onActivatedListeners) {
      fn({ tabId: 999 });
    }
    await new Promise((r) => setTimeout(r, 20));

    expect(document.getElementById('lock-banner')!.style.display).toBe('flex');
    expect(document.getElementById('lock-banner-text')!.textContent).toContain('Open a chess tab to use Second');
    expect((document.getElementById('btn-explain-move') as HTMLButtonElement).disabled).toBe(true);
  });

  it('recovers freshly navigated allowed page during revalidation by injecting the content scripts without locking', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    let injected = false;
    (globalThis as any).chrome.scripting.executeScript = vi.fn(async () => {
      injected = true;
      return [];
    });
    (globalThis as any).chrome.tabs.sendMessage = vi.fn(async () => {
      if (!injected) throw new Error('Receiving end does not exist');
      return {
        ...tabResponse,
        url: 'https://lichess.org/analysis#4',
      };
    });

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 40));

    const files = (chrome.scripting.executeScript as any).mock.calls.map((c: any) => c[0].files[0]);
    expect(files).toEqual(['content.js', 'lichessBridge.js']);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(document.getElementById('lock-banner')!.style.display).toBe('none');
  });

  it('restores modal close focus to btnSettingsOpen if trigger was disabled while modal was open', () => {
    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    const btnSettingsOpen = document.getElementById('btn-settings-open') as HTMLButtonElement;

    btnExplain.focus();
    btnSettingsOpen.click();

    // Simulate page locking and disabling btnExplain while modal is open
    btnExplain.disabled = true;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(document.activeElement).toBe(btnSettingsOpen);
  });

  it('does not invalidate commentary when FEN hydrates from undefined to defined for the same move', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    const baseWithoutFen = { ...tabResponse };
    delete baseWithoutFen.fen;

    for (const listener of messageListeners) {
      listener({ type: 'PAGE_STATE_UPDATE', payload: baseWithoutFen });
    }

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 40));
    expect(document.getElementById('output-text')!.textContent).toContain('Nd4');

    // DOM content script subsequently hydrates FEN for the identical move/ply
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: {
          ...baseWithoutFen,
          fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
        },
      });
    }

    expect(document.getElementById('output-text')!.textContent).toContain('Nd4');
  });

  it('passes maxTokens budgets for short and Longer commentary', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    // 1. Short -> 100
    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(mockGenerate).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(Function),
      expect.objectContaining({ maxTokens: 100 })
    );

    // 2. The part after it -> 140
    const btnLonger = document.getElementById('btn-more-detail') as HTMLButtonElement;
    btnLonger.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(mockGenerate).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(Function),
      expect.objectContaining({ maxTokens: 140 })
    );
  });

  it('shows Stop button during generation, aborts evaluation/model on click, and discards late tokens', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    let resolveSlowGen: (v: any) => void = () => {};
    mockGenerate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlowGen = resolve;
        })
    );

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    const btnStop = document.getElementById('btn-stop-generation') as HTMLButtonElement;

    btnExplain.click();
    await new Promise((r) => setTimeout(r, 20));

    expect(btnExplain.style.display).toBe('none');
    expect(btnStop.style.display).toBe('inline-flex');
    expect(mockCloudGetEvaluation).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );

    btnStop.click();
    expect(mockStop).toHaveBeenCalled();
    expect(mockAbortLoad).toHaveBeenCalled();
    expect(btnStop.style.display).toBe('none');
    expect(btnExplain.disabled).toBe(false);
    expect(document.getElementById('output-text')!.textContent).toContain('Stopped.');

    resolveSlowGen({ text: 'Late stopped output' });
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('output-text')!.textContent).not.toContain('Late stopped output');
  });

  it('stays quiet at the start of a game', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    for (const listener of messageListeners) {
      vi.mocked(resolveMoveContext).mockReturnValueOnce({ fenBefore: fen });
      listener({ type: 'PAGE_STATE_UPDATE', payload: { ...tabResponse, moves: ['e4', 'e5'], fen, initialFen: undefined, selectedMoveSan: undefined, activePly: 0 } });
    }
    expect(document.getElementById('selected-move-pill')!.textContent).toBe('');
    expect((document.getElementById('btn-explain-move') as HTMLButtonElement).disabled).toBe(true);
    expect(document.getElementById('engine-intel-strip')!.style.display).toBe('none');
  });

  it('handles activePly === 0 cleanly with Explain Position mode and disables button when no position exists', () => {
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: {
          ...tabResponse,
          moves: ['e4', 'e5', 'Nf3', 'Nc6'],
          selectedMoveSan: undefined,
          activePly: 0,
        },
      });
    }

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    expect(document.getElementById('selected-move-pill')!.textContent).toBe('Position, White to move');
    expect(btnExplain.disabled).toBe(false);
    expect(btnExplain.textContent).toContain('Explain position');
    expect(document.getElementById('status-indicator')!.textContent).toBe('Ready');
    expect(document.getElementById('output-text')!.textContent).toContain('Explain position');

    // Selecting a move switches back to Explain Move
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: {
          ...tabResponse,
          moves: ['e4', 'e5', 'Nf3', 'Nc6'],
          selectedMoveSan: 'e4',
          activePly: 1,
        },
      });
    }

    expect(document.getElementById('selected-move-pill')!.textContent).toBe('1. e4');
    expect(btnExplain.disabled).toBe(false);
    expect(btnExplain.textContent).toContain('Explain move');

    // Empty board with no moves and no FEN disables Explain Move
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: {
          ...tabResponse,
          moves: [],
          fen: undefined,
          initialFen: undefined,
          selectedMoveSan: undefined,
          activePly: 0,
        },
      });
    }
    expect(btnExplain.disabled).toBe(true);
    expect(document.getElementById('selected-move-pill')!.textContent).toBe('');
    expect(document.getElementById('status-indicator')!.textContent).toBe('Select a move');
  });

  it('invalidates stale commentary when switching between variations with identical ply and SAN', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: {
          ...tabResponse,
          activeLine: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6'],
          activePath: 'pathA',
          selectedMoveSan: 'Nf6',
          activePly: 6,
          fen: undefined,
        },
      });
    }

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(document.getElementById('output-text')!.textContent).toContain('Nd4');

    // Switch to another variation of equal length ending on Nf6
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: {
          ...tabResponse,
          activeLine: ['e4', 'e5', 'Bc4', 'Nc6', 'Nf3', 'Nf6'],
          activePath: 'pathB',
          selectedMoveSan: 'Nf6',
          activePly: 6,
          fen: undefined,
        },
      });
    }

    expect(document.getElementById('output-text')!.textContent).not.toContain('Nd4');
    expect((document.getElementById('btn-rate-up') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says nothing about a weak device, and disables the download when WebAssembly is unsupported', async () => {
    mockCheckHardware.mockResolvedValueOnce({
      webAssemblySupported: true,
      webGpuSupported: false,
      adapterInfo: '',
      isWeakDevice: true,
    });

    document.documentElement.innerHTML = sidepanelHtml;
    await initSidepanel();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('model-banner-device-note')!.style.display).toBe('none');
    expect((document.getElementById('btn-download-model') as HTMLButtonElement).disabled).toBe(false);

    // Unsupported WebAssembly disables download and shows error note
    mockCheckHardware.mockResolvedValueOnce({
      webAssemblySupported: false,
      webGpuSupported: false,
      adapterInfo: '',
      isWeakDevice: true,
    });

    document.documentElement.innerHTML = sidepanelHtml;
    await initSidepanel();
    await new Promise((r) => setTimeout(r, 20));

    const wasmNote = document.getElementById('model-banner-device-note')!;
    const btnDownload = document.getElementById('btn-download-model') as HTMLButtonElement;
    expect(wasmNote.classList.contains('is-error')).toBe(true);
    expect(wasmNote.textContent).toContain('WebAssembly is not available in this browser.');
    expect(btnDownload.disabled).toBe(true);
  });

  it.each(['2B', '0.8B'])('starts with the settings and the old %s file of version 1.2, and offers the new model', async (modelSize) => {
    const { hasObsoleteModelFiles } = await import('../src/runtime/modelMetadata.js');
    vi.mocked(hasObsoleteModelFiles).mockResolvedValue(true);
    mockIsModelLoaded.mockReturnValue(false);
    mockIsModelCached.mockResolvedValue(false);
    mockSaveSettings.mockClear();
    mockLoadSettings.mockResolvedValueOnce({
      level: 'beginner',
      modelSize,
      modelSizeExplicit: true,
      cloudEval: true,
      autoExplain: false,
      showBoardArrows: true,
    } as any);
    try {
      document.documentElement.innerHTML = sidepanelHtml;
      await initSidepanel();
      await vi.waitFor(() =>
        expect(document.getElementById('model-banner-title')!.textContent).toBe('Update the AI model')
      );
      expect(document.getElementById('model-banner')!.style.display).toBe('flex');
      expect(document.getElementById('setting-model')).toBeNull();
      expect(mockSaveSettings).not.toHaveBeenCalled();
    } finally {
      vi.mocked(hasObsoleteModelFiles).mockResolvedValue(false);
    }
  });

  it('shows the HTTP error of a failed download, not a connection hint', async () => {
    mockIsModelLoaded.mockReturnValue(false);
    mockIsModelCached.mockResolvedValue(false);
    document.documentElement.innerHTML = sidepanelHtml;
    await initSidepanel();
    mockLoadModel.mockRejectedValueOnce(new Error('Failed to fetch https://huggingface.co/x.gguf: HTTP 503'));
    document.getElementById('btn-download-model')!.click();
    await vi.waitFor(() => expect(document.getElementById('btn-download-model')!.textContent).toBe('Retry'));
    const shown = document.getElementById('download-progress-text')!.textContent;
    expect(shown).toContain('HTTP 503');
    expect(shown).not.toContain('Check your internet connection');
  });

  it('sets Retry state on failure, handles empty ratings export, and locks when tab URL is undefined', async () => {
    mockIsModelLoaded.mockReturnValue(false);
    mockIsModelCached.mockResolvedValue(false);
    mockLoadModel.mockRejectedValueOnce(new Error('CDN unreachable'));

    const btnDownload = document.getElementById('btn-download-model') as HTMLButtonElement;
    const progressTrack = document.getElementById('download-progress-track')!;
    btnDownload.click();
    await new Promise((r) => setTimeout(r, 20));

    expect(progressTrack.classList.contains('is-error')).toBe(true);
    expect(btnDownload.textContent).toBe('Retry');

    // Empty ratings export reports status without crashing
    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    const btnExport = document.getElementById('btn-export-ratings') as HTMLButtonElement;
    btnExport.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('settings-feedback')!.textContent).toBe('No ratings saved yet.');

    // Non-Lichess tab with undefined URL (after removing "tabs" permission) fails closed without script injection
    (globalThis as any).chrome.tabs.query = vi.fn((_q: any, cb?: (tabs: any[]) => void) => {
      const tabs = [{ id: 42, active: true }];
      if (cb) cb(tabs);
      return Promise.resolve(tabs);
    });
    for (const fn of onActivatedListeners) {
      fn({ tabId: 42 });
    }
    await new Promise((r) => setTimeout(r, 20));

    expect(document.getElementById('lock-banner')!.style.display).toBe('flex');
    expect(btnExplain.disabled).toBe(true);
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('renders Monograph inline brand mark, welcome card, semantic status tone, and keeps button icons on label updates', async () => {
    const brandSvg = document.querySelector('.app-header .brand svg.brand-icon');
    expect(brandSvg).not.toBeNull();
    expect(brandSvg!.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(document.querySelector('.brand-title')?.textContent).toBe('Second');

    tabResponse = {
      url: 'https://lichess.org/analysis',
      pageType: 'analysis',
      isAllowed: true,
      moves: [],
      activePly: 0,
      selectedMoveSan: '',
      timestamp: Date.now(),
    };
    await initSidepanel();
    await new Promise((r) => setTimeout(r, 20));

    const status = document.getElementById('status-indicator')!;
    const movePill = document.getElementById('selected-move-pill')!;
    const outputText = document.getElementById('output-text')!;

    expect(status.textContent).toBe('Select a move');
    expect(status.dataset.tone).toBe('idle');
    expect(movePill.classList.contains('is-empty')).toBe(true);
    expect(outputText.querySelector('.welcome-card')).not.toBeNull();
    expect(outputText.textContent).toMatch(/Select a move(?: to explain\.|, then click Explain move)/);

    mockLoadModel.mockRejectedValueOnce(new Error('Offline'));
    const btnDownload = document.getElementById('btn-download-model') as HTMLButtonElement;
    btnDownload.click();
    await new Promise((r) => setTimeout(r, 20));

    expect(status.dataset.tone).toBe('error');
    expect(btnDownload.querySelector('svg')).not.toBeNull();
    expect(btnDownload.textContent).toBe('Retry');
  });

  it('loads cached model in parallel with Stockfish (multiPv: 1)', async () => {
    mockIsModelLoaded.mockReturnValue(false);
    mockIsModelCached.mockResolvedValue(true);

    let resolveLoad!: () => void;
    let resolveSf!: (val: any) => void;
    const events: string[] = [];

    mockLoadModel.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          events.push('load_started');
          resolveLoad = resolve;
        })
    );
    mockStockfishEvaluate.mockImplementation(
      () =>
        new Promise((resolve) => {
          events.push('sf_started');
          resolveSf = resolve;
        })
    );
    mockCloudGetEvaluation.mockImplementation(
      (_fen?: string, opts?: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          opts?.signal?.addEventListener('abort', () => {
            events.push('cloud_aborted');
            resolve(null);
          });
        })
    );

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 15));

    // Model load and Stockfish evaluation must both start concurrently before either finishes
    expect(events).toContain('load_started');
    expect(events).toContain('sf_started');
    expect(mockStockfishEvaluate).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ multiPv: 3 })
    );

    // Stockfish winning the race aborts pending Cloud Eval
    resolveSf({ depth: 18, multipv: 3, pvs: [{ moves: ['f1b5'], score: { type: 'cp', value: 35 } }] });
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toContain('cloud_aborted');

    // Finish model load and let second eval resolve
    resolveLoad();
    await new Promise((r) => setTimeout(r, 10));
    expect(mockStockfishEvaluate).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ multiPv: 1 })
    );
    resolveSf({ depth: 18, multipv: 1, pvs: [{ moves: ['a7a6'], score: { type: 'cp', value: 30 } }] });
    await new Promise((r) => setTimeout(r, 80));

    await vi.waitFor(() => expect(document.getElementById('status-indicator')!.textContent).toBe('Ready'));
    expect(document.getElementById('output-text')!.textContent).toContain('exposes f7');
  });

  it('prevents slower apiTask fallback from overwriting DOM-selected move in evaluateCurrentUrl', async () => {
    const { evaluatePageAccess } = await import('../src/lock.js');
    const { fetchLichessGameApi } = await import('../src/api/lichessApi.js');

    let resolveSlowApi!: (val: any) => void;
    vi.mocked(evaluatePageAccess).mockResolvedValueOnce({
      allowed: true,
      reason: 'Finished game.',
      pageType: 'game',
      gameId: 'race1234',
      status: 'resign',
    });
    vi.mocked(fetchLichessGameApi).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlowApi = resolve;
        })
    );

    tabResponse = {
      url: 'https://lichess.org/race1234',
      pageType: 'game',
      gameId: 'race1234',
      isAllowed: true,
      moves: ['e4', 'e5', 'Nf3', 'Nc6'],
      selectedMoveSan: 'e4',
      activePly: 1,
      timestamp: Date.now(),
    };

    // Trigger evaluateCurrentUrl by failing initial GET_PAGE_STATE, then succeeding after executeScript
    let sendCount = 0;
    (globalThis as any).chrome.scripting = {
      executeScript: vi.fn(async () => []),
    };
    (globalThis as any).chrome.tabs.sendMessage = vi.fn(
      (_tabId: number, _msg: any, cb?: (resp: any) => void) => {
        sendCount++;
        const resp = sendCount === 1 ? undefined : tabResponse;
        if (cb) cb(resp);
        return Promise.resolve(resp);
      }
    );

    await initSidepanel();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('selected-move-pill')!.textContent).toBe('1. e4');

    // Slow API finishes after scriptTask already delivered activePly=1; must not overwrite to 2... Nc6
    resolveSlowApi({
      moves: ['e4', 'e5', 'Nf3', 'Nc6'],
      whitePlayer: 'Alice',
      blackPlayer: 'Bob',
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(document.getElementById('selected-move-pill')!.textContent).toBe('1. e4');
  });

  it('derives evalAfter in 0ms from evalBefore PVs when played move matches a deep PV and skips second engine call', async () => {
    const { deriveEvalAfterFromPv } = await import('../src/sidepanel/evaluation.js');
    const evalBefore = {
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      pvs: [
        { moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6'], score: { type: 'cp' as const, value: 32 } },
        { moves: ['d2d4', 'd7d5'], score: { type: 'cp' as const, value: 28 } },
      ],
    };
    const fenAfterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const derived = deriveEvalAfterFromPv(evalBefore, 'e2e4', fenAfterE4);
    expect(derived).toMatchObject({
      fen: fenAfterE4,
      pvs: [{ moves: ['e7e5', 'g1f3', 'b8c6'], score: { type: 'cp', value: 32 } }],
    });
    // Short PV (<4 plies, non-terminal) returns null so Stockfish runs full continuation
    expect(deriveEvalAfterFromPv(evalBefore, 'd2d4', fenAfterE4)).toBeNull();
    // Terminal mate-in-1 PV with 1 move IS derived immediately and decrements to mate 0 (checkmate delivered)
    const mateBefore = {
      fen: evalBefore.fen,
      pvs: [{ moves: ['f7f8q'], score: { type: 'mate' as const, value: 1 } }],
    };
    expect(deriveEvalAfterFromPv(mateBefore, 'f7f8q', fenAfterE4)).toMatchObject({
      fen: fenAfterE4,
      pvs: [{ moves: [], score: { type: 'mate', value: 0 } }],
    });

    // Forced mate-in-2 (3-ply PV) is derived immediately and decrements to mate-in-1
    const mate2White = {
      fen: '6k1/5ppp/8/8/8/8/5PPP/3QR1K1 w - - 0 1',
      pvs: [{ moves: ['d1d8', 'e8d8', 'e1e8'], score: { type: 'mate' as const, value: 2 } }],
    };
    expect(deriveEvalAfterFromPv(mate2White, 'd1d8', fenAfterE4)).toMatchObject({
      fen: fenAfterE4,
      pvs: [{ moves: ['e8d8', 'e1e8'], score: { type: 'mate', value: 1 } }],
    });

    // Forced mate-in-3 by White decrements to mate-in-2 after White's move
    const mate3White = {
      fen: '6k1/5ppp/8/8/8/8/5PPP/3QR1K1 w - - 0 1',
      pvs: [{ moves: ['d1d8', 'e8d8', 'e1e8', 'g8h7', 'e8d8'], score: { type: 'mate' as const, value: 3 } }],
    };
    expect(deriveEvalAfterFromPv(mate3White, 'd1d8', fenAfterE4)).toMatchObject({
      fen: fenAfterE4,
      pvs: [{ moves: ['e8d8', 'e1e8', 'g8h7', 'e8d8'], score: { type: 'mate', value: 2 } }],
    });

    // Forced mate-in-3 by Black decrements to mate-in-2 after Black's move,
    // while White being mated in 3 stays mate -3 after White's move
    const mate3BlackMoving = {
      fen: '6k1/5ppp/8/8/8/8/5PPP/3QR1K1 b - - 0 1',
      pvs: [{ moves: ['g8h8', 'd1d8', 'h8h7', 'd8h8'], score: { type: 'mate' as const, value: -3 } }],
    };
    expect(deriveEvalAfterFromPv(mate3BlackMoving, 'g8h8', fenAfterE4)?.pvs[0].score).toEqual({
      type: 'mate',
      value: -2,
    });
    const whiteGettingMated = {
      fen: '6k1/5ppp/8/8/8/8/5PPP/3QR1K1 w - - 0 1',
      pvs: [{ moves: ['g1h1', 'a1e1', 'd1e1', 'g8h8'], score: { type: 'mate' as const, value: -3 } }],
    };
    expect(deriveEvalAfterFromPv(whiteGettingMated, 'g1h1', fenAfterE4)?.pvs[0].score).toEqual({
      type: 'mate',
      value: -3,
    });

    // Castling UCI normalization: king-takes-friendly-rook e1h1 matches standard e1g1 when K right exists
    const castleBefore = {
      fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
      pvs: [{ moves: ['e1h1', 'e8g8', 'd2d3', 'd7d6'], score: { type: 'cp' as const, value: 25 } }],
    };
    expect(deriveEvalAfterFromPv(castleBefore, 'e1g1', fenAfterE4)?.pvs[0].moves).toEqual([
      'e8g8',
      'd2d3',
      'd7d6',
    ]);
  });

  it('does not warm up local model weights or Stockfish when opened on a locked/disallowed page', async () => {
    mockLoadModel.mockClear();
    mockStockfishInit.mockClear();
    mockIsModelCached.mockResolvedValue(true);
    mockIsModelLoaded.mockReturnValue(false);
    tabResponse = {
      url: 'https://lichess.org/LiveGam1',
      pageType: 'game',
      gameId: 'LiveGam1',
      isAllowed: false,
      lockReason: 'Live game in progress.',
      timestamp: Date.now(),
    };

    await initSidepanel();
    await new Promise((r) => setTimeout(r, 30));

    expect(mockLoadModel).not.toHaveBeenCalled();
    expect(mockStockfishInit).not.toHaveBeenCalled();
    expect(document.getElementById('status-indicator')!.textContent).toBe('Locked');
  });

  it('never shows the score from before a move as the score of that move', async () => {
    mockIsModelCached.mockResolvedValue(true);
    mockIsModelLoaded.mockReturnValue(true);
    mockLoadSettings.mockResolvedValueOnce({ level: 'club', cloudEval: false });
    const finish: Array<() => void> = [];
    mockStockfishEvaluate.mockImplementation((fen: string) => {
      const value = fen.split(' ')[1] === 'w' ? 40 : 810; // the side to move tells the two positions apart
      const res = { fen, depth: 18, pvs: [{ moves: [value === 40 ? 'd2d4' : 'b8c6'], score: { type: 'cp', value } }] };
      if (value === 40) return Promise.resolve(res);
      return new Promise((ok) => finish.push(() => ok(res)));
    });
    await initSidepanel();
    const badge = () => document.getElementById('eval-score-badge')!.textContent;
    const strip = document.getElementById('engine-intel-strip')!;
    await vi.waitFor(() => expect(finish.length).toBeGreaterThan(0), { timeout: 3000 });
    await vi.waitFor(() => expect(badge()).toBe('\u2026'));
    expect(strip.classList.contains('is-score-pending')).toBe(true);
    for (const f of finish) f();
    await vi.waitFor(() => expect(badge()).toBe('+8.1'));
    expect(strip.classList.contains('is-score-pending')).toBe(false);
  });

  it('speculatively pre-evaluates while idle, preserves Cloud Eval within 300ms window, keeps Cloud vs local caches isolated, and aborts warmup on lock', async () => {
    mockIsModelCached.mockResolvedValue(true);
    mockIsModelLoaded.mockReturnValue(true);

    const sfSignals: AbortSignal[] = [];
    mockStockfishEvaluate.mockImplementation((fen: string, opts?: any) => {
      if (opts?.signal) sfSignals.push(opts.signal);
      // Resolve pre-eval immediately into mockSfCache to verify bounded Cloud Eval window still runs!
      const res = {
        fen,
        depth: 18,
        pvs: [{ moves: ['b8c6', 'f1b5', 'a7a6', 'b5a4'], score: { type: 'cp', value: 18 } }],
      };
      mockSfCache.set(fen, res);
      return Promise.resolve(res);
    });
    mockCloudGetEvaluation.mockResolvedValue({
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      pvs: [{ moves: ['b8c6', 'f1b5', 'a7a6', 'b5a4'], score: { type: 'cp', value: 25 } }],
    } as any);
    mockGenerate.mockImplementation(async (_p?: string, onTok?: (t: string) => void) => {
      onTok?.('Solid developing move.');
      return { text: 'Solid developing move.' };
    });

    await initSidepanel();
    // Wait for local pre-eval settle window (450ms when cloudEval=true)
    await new Promise((r) => setTimeout(r, 510));
    expect(sfSignals.length).toBe(1);
    expect(mockSfCache.size).toBe(1);

    // Click Explain Move -> even though local cache is warm, Cloud Eval STILL gets its bounded window!
    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 50));
    expect(mockCloudGetEvaluation).toHaveBeenCalledTimes(1);

    // Switching to a locked live game cancels in-flight pre-eval AND any in-flight model warm-up load
    mockSfCache.clear();
    sfSignals.length = 0;
    mockStockfishEvaluate.mockImplementation((_fen: string, opts?: any) => {
      if (opts?.signal) sfSignals.push(opts.signal);
      return new Promise(() => {});
    });
    mockLoadSettings.mockResolvedValueOnce({ level: 'club', cloudEval: false });
    await initSidepanel();
    await new Promise((r) => setTimeout(r, 360));
    expect(sfSignals.length).toBe(1);
    expect(sfSignals[0].aborted).toBe(false);

    mockAbortLoad.mockClear();
    const ackResponses: any[] = [];
    messageListeners.forEach((fn) => {
      (fn as any)(
        {
          type: 'PAGE_STATE_UPDATE',
          payload: {
            url: 'https://lichess.org/LiveGam2',
            pageType: 'game',
            gameId: 'LiveGam2',
            isAllowed: false,
            lockReason: 'Live game in progress.',
            timestamp: Date.now(),
          },
        },
        { tab: { id: 1 } },
        (resp: any) => ackResponses.push(resp)
      );
    });
    expect(ackResponses.length).toBeGreaterThan(0);
    expect(ackResponses.every((r) => r?.ack === true)).toBe(true);
    expect(sfSignals[0].aborted).toBe(true);
    expect(mockAbortLoad).toHaveBeenCalled();
  });

  it('goes on with the search after the move that already runs at the click', async () => {
    const before = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const signals: AbortSignal[] = [];
    mockStockfishEvaluate.mockImplementation((fen: string, opts?: any) => {
      // The best move is another one than the move that was played, so the position after it needs its own search
      const scores = { fen, depth: 18, pvs: [{ moves: ['f1b5'], score: { type: 'cp', value: 18 } }] };
      if (fen === before) {
        mockSfCache.set(fen, scores);
        return Promise.resolve(scores);
      }
      signals.push(opts.signal);
      return new Promise(() => {});
    });
    mockLoadSettings.mockResolvedValueOnce({ level: 'club', cloudEval: false });
    await initSidepanel();
    await new Promise((r) => setTimeout(r, 360));
    expect(signals).toHaveLength(1);

    document.getElementById('btn-explain-move')!.click();
    await new Promise((r) => setTimeout(r, 40));
    expect(signals).toHaveLength(2);
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false]);
    document.getElementById('btn-stop-generation')!.click();
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  });

  it('survives a fast Stockfish failure in getPositionEvaluation when Cloud Eval succeeds', async () => {
    mockIsModelCached.mockResolvedValue(true);
    mockIsModelLoaded.mockReturnValue(true);

    mockStockfishEvaluate.mockRejectedValueOnce(new Error('Transient worker crash'));
    mockCloudGetEvaluation.mockImplementationOnce(
      async () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
                pvs: [{ moves: ['b8c6', 'f1b5', 'a7a6', 'b5a4'], score: { type: 'cp', value: 22 } }],
              } as any),
            20
          )
        )
    );
    mockGenerate.mockImplementationOnce(async (_p?: string, onTok?: (t: string) => void) => {
      onTok?.('Cloud survived Stockfish failure.');
      return { text: 'Cloud survived Stockfish failure.' };
    });

    await initSidepanel();
    await new Promise((r) => setTimeout(r, 20));
    (document.getElementById('btn-explain-move') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 80));

    expect(document.getElementById('output-text')!.textContent).toContain(
      'Cloud survived Stockfish failure.'
    );
  });

  it('serves revisited move explanations instantaneously from session explanationCache without re-running inference', async () => {
    mockIsModelCached.mockResolvedValue(true);
    // Cloud Eval is faster than Stockfish here
    mockStockfishEvaluate.mockImplementation((_fen: string, opts?: any) => (opts?.multiPv === 1 ? Promise.resolve(null) : new Promise(() => {})) as any);
    mockIsModelLoaded.mockReturnValue(true);
    mockCloudGetEvaluation.mockResolvedValue({
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      pvs: [
        { moves: ['b8c6', 'f1b5', 'a7a6', 'b5a4'], score: { type: 'cp', value: 30 } },
      ],
    } as any);
    mockGenerate.mockImplementation(async (_prompt?: string, onToken?: (tok: string) => void) => {
      onToken?.('2... Nc6 defends the e5 pawn.');
      return { text: '2... Nc6 defends the e5 pawn.' };
    });

    await initSidepanel();
    await new Promise((r) => setTimeout(r, 20));

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 40));
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    // Because b8c6 was in evalBefore's 4-ply PV, cloud eval was only called ONCE (evalAfter derived in 0ms)
    expect(mockCloudGetEvaluation).toHaveBeenCalledTimes(1);

    // Click Explain again for the same move -> instant cache hit, zero extra inference or eval calls
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(mockCloudGetEvaluation).toHaveBeenCalledTimes(1);
    expect(document.getElementById('output-text')!.textContent).toContain('defends the e5 pawn');
  });

  it('launches parallel aux Stockfish on cloud miss and uses warm primary worker (not aux) after cloud hit on a blunder', async () => {
    mockIsModelCached.mockResolvedValue(true);
    mockIsModelLoaded.mockReturnValue(true);

    // Case 1: Cloud Eval hits for fenBefore, played move (b8c6) is NOT in top-3 PVs (blunder)
    // -> evalAfter must run on warm primary worker, NEVER cold-spawning evaluateAux
    mockCloudGetEvaluation
      .mockResolvedValueOnce({
        fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
        pvs: [{ moves: ['f1b5', 'a7a6', 'b5a4', 'g8f6'], score: { type: 'cp', value: 30 } }],
      } as any)
      .mockResolvedValueOnce(null); // cloud miss for fenAfter -> local Stockfish
    mockStockfishEvaluate.mockResolvedValue({
      fen: 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
      depth: 18,
      pvs: [{ moves: ['a7a6'], score: { type: 'cp', value: 25 } }],
    });
    mockGenerate.mockImplementation(async (_p?: string, onTok?: (t: string) => void) => {
      onTok?.('Blunder explanation.');
      return { text: 'Blunder explanation.' };
    });

    await initSidepanel();
    await new Promise((r) => setTimeout(r, 20));
    (document.getElementById('btn-explain-move') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 60));

    expect(mockStockfishEvaluateAux).not.toHaveBeenCalled();
    expect(mockGenerate).toHaveBeenCalledTimes(1);

    // Case 2: Cloud Eval misses for fenBefore on a new run (cloudEval disabled) -> evaluateAux runs in parallel
    mockStockfishEvaluateAux.mockClear();
    mockCloudGetEvaluation.mockResolvedValue(null);
    const cloudToggle = document.getElementById('setting-cloud-eval') as HTMLInputElement;
    cloudToggle.checked = false;
    cloudToggle.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 15));

    (document.getElementById('btn-explain-move') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 60));
    expect(mockStockfishEvaluateAux).toHaveBeenCalledTimes(1);
    expect(mockGenerate).toHaveBeenCalledTimes(2);
  });

  it('renders zero-wait Engine Intelligence strip, Multi-PV drawer, inline Mini-Board, and interactive board hover arrows', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    const fenBefore = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const fenAfter = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
    const { resolveMoveContext } = await import('../src/core/moveResolution.js');
    vi.mocked(resolveMoveContext).mockReturnValue({
      fenBefore,
      fenAfter,
      moveSan: 'Bc4',
      moveUci: 'f1c4',
    });

    mockStockfishEvaluate.mockResolvedValue({
      fen: fenBefore,
      depth: 18,
      pvs: [
        { moves: ['f1b5', 'a7a6', 'b5a4', 'g8f6'], score: { type: 'cp', value: 45 } },
        { moves: ['d2d4', 'e5d4', 'f3d4', 'g8f6'], score: { type: 'cp', value: 25 } },
      ],
    });
    mockCloudGetEvaluation.mockResolvedValue({
      fen: fenBefore,
      depth: 42,
      source: 'cloud',
      pvs: [
        { moves: ['f1b5', 'a7a6', 'b5a4', 'g8f6'], score: { type: 'cp', value: 45 } },
        { moves: ['d2d4', 'e5d4', 'f3d4', 'g8f6'], score: { type: 'cp', value: 25 } },
      ],
    } as any);
    mockGenerate.mockResolvedValueOnce({
      text: 'Playing 3. Bb5 develops the bishop and targets c6.',
      metrics: { tokens: 10, tokensPerSec: 42.3, ttftMs: 90, totalMs: 310, backend: 'webgpu' },
    });

    const sentMessages: any[] = [];
    (globalThis as any).chrome.tabs.sendMessage = vi.fn(
      (_tabId: number, msg: any, cb?: (resp: any) => void) => {
        sentMessages.push(msg);
        if (msg?.type === 'GET_PAGE_STATE') {
          if (cb) cb(tabResponse);
          return Promise.resolve(tabResponse);
        }
        if (cb) cb({ ok: true });
        return Promise.resolve({ ok: true });
      }
    );

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 50));

    // Slim Engine Intelligence Strip visible with eval bar, score, and hoverable Best move chip
    expect(document.getElementById('engine-intel-strip')!.style.display).toBe('flex');
    expect(document.getElementById('eval-score-badge')!.textContent).toBe('+0.5');
    expect(document.getElementById('best-move-chip')!.style.display).toBe('inline-flex');
    expect(document.getElementById('best-move-san')!.textContent).toBe('Bb5');

    // Hovering Best move chip sends HIGHLIGHT_BOARD for emerald arrow
    sentMessages.length = 0;
    const bestChip = document.getElementById('best-move-chip') as HTMLButtonElement;
    bestChip.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    expect(
      sentMessages.some(
        (m) => m.type === 'HIGHLIGHT_BOARD' && m.payload?.arrows?.[0]?.color === 'emerald'
      )
    ).toBe(true);

    // Hovering a highlighted square token in commentary sends HIGHLIGHT_BOARD for c6
    sentMessages.length = 0;
    const sqTok = document.querySelector<HTMLElement>('.tok-square[data-square="c6"]')!;
    expect(sqTok).not.toBeNull();
    sqTok.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(
      sentMessages.some(
        (m) => m.type === 'HIGHLIGHT_BOARD' && m.payload?.squares?.[0]?.square === 'c6'
      )
    ).toBe(true);
  });

  it('auto-restores cached explanation with preserved vote state and supports Regenerate and Copy', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    mockGenerate.mockResolvedValue({
      text: 'Nc6 defends e5 cleanly.',
      metrics: { tokens: 6, tokensPerSec: 30, ttftMs: 80, totalMs: 220, backend: 'cpu' },
    });

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 50));

    // Active dock is visible (not idle)
    const ratingsBar = document.getElementById('ratings-bar')!;
    expect(ratingsBar.classList.contains('is-idle')).toBe(false);

    // Upvote the explanation
    const btnUp = document.getElementById('btn-rate-up') as HTMLButtonElement;
    btnUp.click();
    await new Promise((r) => setTimeout(r, 25));
    expect(btnUp.getAttribute('aria-pressed')).toBe('true');

    // Copy commentary
    const btnCopy = document.getElementById('btn-copy-commentary') as HTMLButtonElement;
    btnCopy.click();
    await new Promise((r) => setTimeout(r, 15));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Nc6 defends e5 cleanly.'));

    // Regenerate bypasses cache and invokes model again
    const btnRegen = document.getElementById('btn-regenerate') as HTMLButtonElement;
    btnRegen.click();
    await new Promise((r) => setTimeout(r, 50));
    expect(mockGenerate).toHaveBeenCalledTimes(2);
  });

  it('ignores the last page state of a closing tab, which Firefox sends without a tab', async () => {
    const listener = messageListeners[messageListeners.length - 1];
    const update = (gameId: string, isAllowed: boolean) => ({
      type: 'PAGE_STATE_UPDATE',
      payload: {
        url: `https://lichess.org/${gameId}`,
        pageType: 'game',
        gameId,
        isAllowed,
        lockReason: isAllowed ? undefined : 'Active live game in progress.',
        fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        moves: ['e4'],
        activePly: 1,
        timestamp: Date.now(),
      },
    });
    const status = () => document.getElementById('status-indicator')?.textContent;

    listener(update('live0001', false));
    expect(status()).toBe('Locked');
    listener(update('done0001', true), {});
    expect(status()).toBe('Locked');
  });

  it('supports keyboard shortcuts, non-standard variant guard, non-Lichess CTA, and active-tab ack: false guard', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    const sentMessages: any[] = [];
    (globalThis as any).chrome.tabs.sendMessage = vi.fn(
      (_tabId: number, msg: any, cb?: (resp: any) => void) => {
        sentMessages.push(msg);
        if (msg?.type === 'GET_PAGE_STATE') {
          if (cb) cb(tabResponse);
          return Promise.resolve(tabResponse);
        }
        if (cb) cb({ ok: true });
        return Promise.resolve({ ok: true });
      }
    );

    // ArrowRight keyboard shortcut sends NAVIGATE_MOVE next
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(
      sentMessages.some((m) => m.type === 'NAVIGATE_MOVE' && m.direction === 'next')
    ).toBe(true);

    // Background inactive tab update gets ack: false
    const acks: any[] = [];
    for (const listener of messageListeners) {
      (listener as any)(
        { type: 'PAGE_STATE_UPDATE', payload: { ...tabResponse, isAllowed: false } },
        { tab: { id: 99, active: false } },
        (resp: any) => acks.push(resp)
      );
    }
    expect(acks).toEqual([{ ack: false }]);

    // Non-standard variant shows warning banner and disables Explain Move
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: { ...tabResponse, variant: 'crazyhouse' },
      });
    }
    expect(document.getElementById('variant-banner')!.style.display).toBe('flex');
    expect(document.getElementById('variant-banner-text')!.textContent).toContain('Crazyhouse');
    expect((document.getElementById('btn-explain-move') as HTMLButtonElement).disabled).toBe(true);

    // Non-Lichess tab shows "Open Lichess Analysis Board" CTA
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: {
          url: 'https://example.com',
          pageType: 'other',
          isAllowed: false,
          lockReason: 'Open a Lichess game or analysis board.',
          timestamp: Date.now(),
        },
      });
    }
    expect(document.getElementById('lock-banner-actions')!.style.display).toBe('flex');
  });

  it('gates highlightBoard on showBoardArrows, scopes COMMAND_EXPLAIN_MOVE by tabId, and tailors welcome copy for selected move', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    // Tailored welcome copy mentions the currently selected move when idle
    expect(document.getElementById('output-text')!.textContent).toMatch(/Explain 2\.\.\. \S+ with E/);

    const sentMessages: any[] = [];
    (globalThis as any).chrome.tabs.sendMessage = vi.fn(
      (_tabId: number, msg: any, cb?: (resp: any) => void) => {
        sentMessages.push(msg);
        if (msg?.type === 'GET_PAGE_STATE') {
          if (cb) cb(tabResponse);
          return Promise.resolve(tabResponse);
        }
        if (cb) cb({ ok: true });
        return Promise.resolve({ ok: true });
      }
    );

    // Disabling showBoardArrows prevents hover HIGHLIGHT_BOARD messages
    const arrowToggle = document.getElementById('setting-board-arrows') as HTMLInputElement;
    arrowToggle.checked = false;
    arrowToggle.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 15));

    mockGenerate.mockResolvedValueOnce({
      text: 'Target c6 with the bishop.',
    });
    (document.getElementById('btn-explain-move') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 40));

    sentMessages.length = 0;
    const sqTok = document.querySelector<HTMLElement>('.tok-square[data-square="c6"]');
    sqTok?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(sentMessages.some((m) => m.type === 'HIGHLIGHT_BOARD')).toBe(false);

    // COMMAND_EXPLAIN_MOVE for a different tabId is ignored
    const prevGenCount = mockGenerate.mock.calls.length;
    const acks: any[] = [];
    for (const listener of messageListeners) {
      (listener as any)(
        { type: 'COMMAND_EXPLAIN_MOVE', tabId: 999 },
        {},
        (resp: any) => acks.push(resp)
      );
    }
    expect(acks).toEqual([]) // the panel of another window can still answer;
    expect(mockGenerate.mock.calls.length).toBe(prevGenCount);
  });

  it('prevents speculative local pre-eval from overwriting restored cached Cloud eval or leaking across sibling moves', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    const fenBefore = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const fenAfterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const { resolveMoveContext } = await import('../src/core/moveResolution.js');
    vi.mocked(resolveMoveContext).mockImplementation((_moves, activePly, selectedSan) => ({
      fenBefore,
      fenAfter: activePly === 0 ? undefined : fenAfterE4,
      moveSan: activePly === 0 ? undefined : selectedSan || 'e4',
      moveUci: activePly === 0 ? undefined : selectedSan === 'd4' ? 'd2d4' : 'e2e4',
    }));

    mockCloudGetEvaluation.mockResolvedValue({
      fen: fenBefore,
      depth: 45,
      source: 'cloud',
      pvs: [{ moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6'], score: { type: 'cp', value: 30 } }],
    } as any);
    mockStockfishEvaluate.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                fen: fenBefore,
                depth: 16,
                pvs: [{ moves: ['d2d4', 'd7d5', 'c2c4', 'e7e6'], score: { type: 'cp', value: 220 } }],
              }),
            20
          )
        )
    );
    mockGenerate.mockResolvedValue({
      text: '1. e4 claims central space immediately.',
    });

    // Explain 1. e4 with Cloud d45
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: { ...tabResponse, moves: ['e4'], selectedMoveSan: 'e4', activePly: 1 },
      });
    }
    (document.getElementById('btn-explain-move') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 50));
    expect(document.getElementById('eval-score-badge')!.textContent).toBe('+0.3');

    // Step away to ply 0, then step back to 1. e4 -> restores cached Cloud d45 and does NOT get overwritten by local SF (+2.2)
    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: { ...tabResponse, moves: ['e4'], selectedMoveSan: undefined, activePly: 0 },
      });
    }
    await new Promise((r) => setTimeout(r, 20));

    for (const listener of messageListeners) {
      listener({
        type: 'PAGE_STATE_UPDATE',
        payload: { ...tabResponse, moves: ['e4'], selectedMoveSan: 'e4', activePly: 1 },
      });
    }
    // Wait past pre-eval settle window (450ms) to prove local SF did NOT overwrite Cloud +0.3
    await new Promise((r) => setTimeout(r, 520));
    expect(document.getElementById('output-text')!.textContent).toContain('claims central space');
    expect(document.getElementById('eval-score-badge')!.textContent).toBe('+0.3');
  });

  it('swaps Copy icon to checkmark without green class, and resolves bare pawn move hover arrows', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);

    // Position before 6. d4 (White pawn on d2, Black pawn on e5, White knight on f3, e4 is empty so Black's reply e5->e4 is legal!)
    const fenBefore = 'r1bqkb1r/ppp2ppp/2n2n2/4p3/8/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 5';
    const fenAfter = 'r1bqkb1r/ppp2ppp/2n2n2/4p3/3P4/5N2/PPP2PPP/RNBQKB1R b KQkq - 0 5';
    const { resolveMoveContext } = await import('../src/core/moveResolution.js');
    vi.mocked(resolveMoveContext).mockReturnValue({
      fenBefore,
      fenAfter,
      moveSan: 'd4',
      moveUci: 'd2d4',
    });

    mockGenerate.mockResolvedValueOnce({
      text: 'The move d4 challenges the center. Placing a pawn on d4 invites the reply e4. While Be2 is calm, d4 is a solid alternative.',
    });

    const sentMessages: any[] = [];
    (globalThis as any).chrome.tabs.sendMessage = vi.fn(
      (_tabId: number, msg: any, cb?: (resp: any) => void) => {
        sentMessages.push(msg);
        if (msg?.type === 'GET_PAGE_STATE') {
          if (cb) cb(tabResponse);
          return Promise.resolve(tabResponse);
        }
        if (cb) cb({ ok: true });
        return Promise.resolve({ ok: true });
      }
    );

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    (document.getElementById('btn-explain-move') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 80));

    // Bare pawn move tokens resolved accurately: "The move d4" -> arrow d2->d4, "reply e4" -> arrow e5->e4, "on d4" -> square ring only
    const d4Move = document.querySelector<HTMLElement>('#output-text .tok-move[data-move="d4"]')!;
    const e4Move = document.querySelector<HTMLElement>('#output-text .tok-move[data-move="e4"]')!;
    const d4Square = document.querySelector<HTMLElement>('#output-text .tok-square[data-square="d4"]')!;
    expect(d4Move).not.toBeNull();
    expect(e4Move).not.toBeNull();
    expect(d4Square).not.toBeNull();

    sentMessages.length = 0;
    d4Move.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(
      sentMessages.some(
        (m) => m.type === 'HIGHLIGHT_BOARD' && m.payload?.arrows?.[0]?.from === 'd2' && m.payload?.arrows?.[0]?.to === 'd4'
      )
    ).toBe(true);

    sentMessages.length = 0;
    e4Move.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(
      sentMessages.some(
        (m) => m.type === 'HIGHLIGHT_BOARD' && m.payload?.arrows?.[0]?.from === 'e5' && m.payload?.arrows?.[0]?.to === 'e4'
      )
    ).toBe(true);

    sentMessages.length = 0;
    d4Square.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(
      sentMessages.some(
        (m) => m.type === 'HIGHLIGHT_BOARD' && !m.payload?.arrows && m.payload?.squares?.[0]?.square === 'd4'
      )
    ).toBe(true);

    // Copy button swaps to checkmark SVG without green class or hijacking status indicator
    const btnCopy = document.getElementById('btn-copy-commentary') as HTMLButtonElement;
    btnCopy.click();
    await new Promise((r) => setTimeout(r, 15));
    expect(btnCopy.classList.contains('is-copied')).toBe(false);
    expect(btnCopy.innerHTML).toContain('polyline points="20 6 9 17 4 12"');
    expect(document.getElementById('status-indicator')!.textContent).toBe('Ready');
  });

  it('supports Lichess Study and Discord Share Card copy formats, inline downvote prompt, and neutral 10th-explanation review prompt', async () => {
    expect(formatLichessStudyComment('6... exd4', 'Inaccuracy', 'Releases {tension} early.')).toBe(
      '{ 6... exd4 (Inaccuracy): Releases (tension) early. }'
    );
    const cardWithLink = formatDiscordShareCard({
      moveLabel: '6... exd4',
      verdict: 'Inaccuracy',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      move: 'exd4',
      explanation: 'Releases tension too early.',
      includeAttribution: true,
    });
    expect(cardWithLink).toContain('**6... exd4** · Inaccuracy');
    expect(cardWithLink).toContain('FEN: `');
    expect(cardWithLink).toContain('> Releases tension too early.');
    expect(cardWithLink).toContain(
      'Explained locally with [Second](https://joebos-second-chess-demo.static.hf.space/#fen='
    );
    expect(cardWithLink).toContain('&move=exd4)');

    const cardNoLink = formatDiscordShareCard({
      moveLabel: '6... exd4',
      explanation: 'Releases tension too early.',
      includeAttribution: false,
    });
    expect(cardNoLink).not.toContain('Explained locally with');

    const issueUrl = buildBadExplanationIssueUrl({
      level: 'club',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      move: 'e5',
      text: 'Wrong move claim.',
    });
    expect(issueUrl).toContain('template=bad_explanation.yml');
    expect(issueUrl).toContain('model=Second-1.3-0.8B');

    mockIsModelLoaded.mockReturnValue(true);
    mockIsModelCached.mockResolvedValue(true);
    mockLoadSettings.mockResolvedValueOnce({
      level: 'club',
      cloudEval: true,
      autoExplain: false,
      showBoardArrows: true,
      completedExplanationsCount: 4,
      reviewPromptDismissed: false,
      shareIncludeAttribution: true,
    });

    document.documentElement.innerHTML = sidepanelHtml;
    await clearExplanationCache();
    await initSidepanel();
    await new Promise((r) => setTimeout(r, 20));

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const createdTabs: string[] = [];
    (globalThis as any).chrome.tabs.create = vi.fn((opts: { url: string }) => {
      createdTabs.push(opts.url);
    });

    mockGenerate.mockResolvedValueOnce({
      text: 'Playing Nc6 develops toward the center.',
      metrics: { tokens: 7, tokensPerSec: 25, ttftMs: 50, totalMs: 250, backend: 'cpu' },
    });

    (document.getElementById('btn-explain-move') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 50));

    // Finishing an explanation is not a reason to ask, and a thumbs-down only offers the bug report
    let reviewPrompt = document.getElementById('review-prompt')!;
    expect(reviewPrompt.style.display).toBe('none');
    (document.getElementById('btn-rate-down') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 25));
    expect(document.getElementById('downvote-prompt')!.style.display).toBe('flex');
    (document.getElementById('btn-copy-commentary') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 15));
    expect(writeText).toHaveBeenCalled();
    expect(reviewPrompt.style.display).toBe('none');

    // A thumbs-up after 5 explanations shows it, and a later thumbs-down removes it
    (document.getElementById('btn-rate-up') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 25));
    expect(reviewPrompt.style.display).toBe('flex');
    (document.getElementById('btn-rate-down') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 25));
    expect(reviewPrompt.style.display).toBe('none');
    expect(mockSaveSettings).toHaveBeenCalledWith({ reviewPromptShownAt: [5] });

    // It does not come back on the next good moment, only once more after 50 further explanations
    const rateUp = document.getElementById('btn-rate-up') as HTMLButtonElement;
    rateUp.click();
    await new Promise((r) => setTimeout(r, 25));
    expect(reviewPrompt.style.display).toBe('none');
    const boot = async (count: number, shownAt: number[]) => {
      mockLoadSettings.mockResolvedValueOnce({
        level: 'club',
        cloudEval: true,
        autoExplain: false,
        showBoardArrows: true,
        completedExplanationsCount: count - 1,
        reviewPromptShownAt: shownAt,
      } as any);
      document.documentElement.innerHTML = sidepanelHtml;
      await clearExplanationCache();
      await initSidepanel();
      await new Promise((r) => setTimeout(r, 20));
      mockGenerate.mockResolvedValueOnce({
        text: 'Playing Nc6 develops toward the center.',
        metrics: { tokens: 7, tokensPerSec: 25, ttftMs: 50, totalMs: 250, backend: 'cpu' },
      });
      (document.getElementById('btn-explain-move') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 50));
      (document.getElementById('btn-rate-up') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 25));
      return document.getElementById('review-prompt')!;
    };
    expect((await boot(54, [5])).style.display).toBe('none');
    expect((await boot(500, [5, 55])).style.display).toBe('none');
    reviewPrompt = await boot(55, [5]);
    expect(reviewPrompt.style.display).toBe('flex');
    // One open question, no satisfaction gate, and every route is offered at once
    expect(reviewPrompt.querySelector('.review-prompt-text')!.textContent).toBe('Feedback on Second?');
    expect(Array.from(reviewPrompt.querySelectorAll('button')).map((b) => b.textContent)).toEqual([
      'Write a review',
      'Report a bug',
      'No thanks',
    ]);

    // Dismissing review prompt persists reviewPromptDismissed: true
    (document.getElementById('btn-review-dismiss') as HTMLButtonElement).click();
    expect(reviewPrompt.style.display).toBe('none');
    expect(mockSaveSettings).toHaveBeenCalledWith({ reviewPromptDismissed: true });

    // Copy menu formats (Lichess Study + Discord Share Card)
    (document.getElementById('btn-copy-menu') as HTMLButtonElement).click();
    expect(document.getElementById('copy-format-menu')!.style.display).toBe('flex');
    expect(document.activeElement?.id).toBe('btn-copy-plain');

    // Escape closes the menu, also from the checkbox inside it, and returns focus to its trigger
    const toggle = document.getElementById('toggle-share-attribution')!;
    toggle.focus();
    toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('copy-format-menu')!.style.display).toBe('none');
    expect(document.activeElement?.id).toBe('btn-copy-menu');
    (document.getElementById('btn-copy-menu') as HTMLButtonElement).click();
    (document.getElementById('btn-copy-lichess-study') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 15));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^\{ .*Playing Nc6 develops toward the center\. \}$/));

    (document.getElementById('btn-copy-menu') as HTMLButtonElement).click();
    (document.getElementById('btn-copy-discord-card') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 15));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('Explained locally with [Second]'));

    // Clicking thumbs-down shows inline prompt with GitHub issue button; toggling off hides it
    const btnDown = document.getElementById('btn-rate-down') as HTMLButtonElement;
    const downvotePrompt = document.getElementById('downvote-prompt')!;
    btnDown.click();
    await new Promise((r) => setTimeout(r, 25));
    expect(downvotePrompt.style.display).toBe('flex');

    (document.getElementById('btn-report-downvote') as HTMLButtonElement).click();
    expect(createdTabs[0]).toContain('template=bad_explanation.yml');

    btnDown.click();
    await new Promise((r) => setTimeout(r, 25));
    expect(downvotePrompt.style.display).toBe('none');
  });

  describe('chess.com', () => {
    const allow = (granted: boolean) => {
      const changed: Array<() => void> = [];
      (globalThis as any).chrome.permissions = {
        contains: vi.fn(async ({ origins }: any) => granted || origins[0].includes('lichess')),
        request: vi.fn(async () => true),
        onAdded: { addListener: (fn: () => void) => changed.push(fn) },
        onRemoved: { addListener: vi.fn() },
      };
      return { grant: () => { granted = true; for (const fn of changed) fn(); } };
    };

    it('offers chess.com while it is not allowed, and opens the board once it is', async () => {
      const access = allow(false);
      const hidden = [{ id: 101, active: true }];
      (globalThis as any).chrome.tabs.query = vi.fn((_q: any, cb?: any) => (cb ? cb(hidden) : Promise.resolve(hidden)));
      await initSidepanel();
      const button = document.getElementById('btn-allow-sites') as HTMLButtonElement;
      await vi.waitFor(() => expect(button.style.display).toBe(''));
      // Chrome hides the address of a site that is not allowed, so the tab has no url here
      const lockText = document.getElementById('lock-banner-text')!;
      for (const fn of onActivatedListeners) fn({ tabId: 101, windowId: 1 });
      await vi.waitFor(() => expect(lockText.textContent).toBe(CHESSCOM_ACCESS_MESSAGE));
      expect(document.getElementById('lock-banner-actions')!.style.display).toBe('flex');
      expect(button.textContent!.trim()).toBe('Use Second on Chess.com');
      button.click();
      expect(chrome.permissions.request).toHaveBeenCalledWith({ origins: ['https://www.chess.com/*'] });
      access.grant();
      await vi.waitFor(() => expect(button.style.display).toBe('none'));
    });

    it.each([
      [['lichess'], SITE_ACCESS_MESSAGE],
      [['lichess', 'chess.com'], BOTH_SITES_ACCESS_MESSAGE],
      [[], OTHER_PAGE_MESSAGE],
    ])('names the sites it has no access to: %s', async (blocked, message) => {
      allow(true);
      (globalThis as any).chrome.permissions.contains = vi.fn(
        async ({ origins }: any) => !blocked.some((site) => origins[0].includes(site))
      );
      const hidden = [{ id: 101, active: true }];
      (globalThis as any).chrome.tabs.query = vi.fn((_q: any, cb?: any) => (cb ? cb(hidden) : Promise.resolve(hidden)));
      await initSidepanel();
      for (const fn of onActivatedListeners) fn({ tabId: 101, windowId: 1 });
      await vi.waitFor(() => expect(document.getElementById('lock-banner-text')!.textContent).toBe(message));
    });

    const game = { id: 101, active: true, url: 'https://www.chess.com/game/live/5' };
    const state = { url: game.url, pageType: 'game', gameId: 'live-5', isAllowed: true, moves: ['d4'], activeLine: ['d4'], activePly: 1, selectedMoveSan: 'd4', timestamp: 1 };
    /** Opens the game tab. The content script answers after an injection that works. */
    const openGame = (canInject: boolean) => {
      const c = (globalThis as any).chrome;
      let injected = false;
      c.tabs.query = vi.fn((_q: any, cb?: any) => (cb ? cb([game]) : Promise.resolve([game])));
      c.scripting.executeScript = vi.fn(async () => {
        if (!canInject) throw new Error('Cannot access contents of the page');
        injected = true;
        return [];
      });
      c.tabs.sendMessage = vi.fn((_id: number, _m: any, cb?: any) => {
        if (cb) return cb(injected ? state : undefined);
        return injected ? Promise.resolve(state) : Promise.reject(new Error('Receiving end does not exist'));
      });
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      for (const fn of onActivatedListeners) fn({ tabId: 101, windowId: 1 });
      return {
        files: () => c.scripting.executeScript.mock.calls.map((call: any) => call[0].files[0]),
        askedChesscom: () => fetchSpy.mock.calls.some(([url]) => String(url).includes('chess.com')),
        stopAnswering: () => { injected = false; canInject = false; },
      };
    };

    it('lets the content script check the game, because chess.com does not answer the panel', async () => {
      allow(true);
      const tab = openGame(true);
      await vi.waitFor(() => expect(document.body.textContent).toContain('1. d4'));
      expect(tab.files()).toEqual(['content.js', 'chesscomBridge.js']);
      expect(tab.askedChesscom()).toBe(false);
    });

    it.each([
      [true, CHECK_FAILED_MESSAGE, 'none'],
      [false, CHESSCOM_ACCESS_MESSAGE, 'flex'],
    ])('stays locked and never asks chess.com itself when the scripts cannot run (site allowed: %s)', async (granted, message, buttons) => {
      allow(granted);
      const tab = openGame(false);
      await vi.waitFor(() => expect(document.getElementById('lock-banner-text')!.textContent).toBe(message));
      expect((document.getElementById('btn-explain-move') as HTMLButtonElement).disabled).toBe(true);
      expect(document.getElementById('lock-banner-actions')!.style.display).toBe(buttons);
      expect(tab.files()).not.toContain('lichessBridge.js');
      expect(tab.askedChesscom()).toBe(false);
    });

    it('locks at Explain when the page stopped answering', async () => {
      allow(true);
      const tab = openGame(true);
      await vi.waitFor(() => expect(document.body.textContent).toContain('1. d4'));
      tab.stopAnswering();
      (document.getElementById('btn-explain-move') as HTMLButtonElement).click();
      await vi.waitFor(() => expect(document.getElementById('lock-banner-text')!.textContent).toBe(CHECK_FAILED_MESSAGE));
      expect(tab.files()).not.toContain('lichessBridge.js');
      expect(tab.askedChesscom()).toBe(false);
    });
  });

  it('sends reviews to the store that the extension was installed from', () => {
    const cws = 'ddckghabjikodlmagijjaljbdcebeglb';
    const chromeUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Safari/537.36';
    const edgeUa = `${chromeUa} Edg/159.0.0.0`;
    expect(getReviewUrl('edgestoreid', edgeUa)).toBe(
      'https://microsoftedge.microsoft.com/addons/detail/edgestoreid'
    );
    expect(getReviewUrl(cws, edgeUa)).toContain(`chromewebstore.google.com/detail/second-local-ai-chess-coa/${cws}`);
    expect(getReviewUrl(cws, chromeUa)).toContain('chromewebstore.google.com');
    expect(getReviewUrl(undefined, chromeUa)).toContain('chromewebstore.google.com');
    expect(getReviewUrl('second@kleinebossie.github.io', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0')).toBe(
      'https://addons.mozilla.org/firefox/addon/second@kleinebossie.github.io/'
    );
  });

  it('locks as soon as the tab URL changes to an unverified page', async () => {
    const onUpdated = (globalThis as any).chrome.tabs.onUpdated.addListener.mock.calls[0][0];
    const status = () => document.getElementById('lock-banner')!.style.display;
    const go = (url: string) => {
      // The new page has not loaded yet, so it cannot answer
      (globalThis as any).chrome.tabs.sendMessage = vi.fn();
      onUpdated(1, { url, status: 'loading' }, { id: 1, active: true, url });
    };
    expect(status()).toBe('none');
    go('https://lichess.org/analysis/standard');
    expect(status()).toBe('none');
    go('https://lichess.org/abcd1234');
    expect(status()).toBe('flex');
    expect((document.getElementById('btn-explain-move') as HTMLButtonElement).disabled).toBe(true);
  });

  describe('recovery from failures, repeats, and position changes (v1.1.3)', () => {
    const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const FEN_AFTER = 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
    const el = (id: string) => document.getElementById(id)!;
    const text = (id: string) => el(id).textContent!.trim();
    const click = (id: string, detail = 1) =>
      el(id).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    const key = (k: string, target: EventTarget = document) =>
      target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
    const push = (payload: any) => {
      for (const fn of messageListeners) fn({ type: 'PAGE_STATE_UPDATE', payload });
    };
    const settings = (partial: any = {}) => ({
      level: 'club',
      cloudEval: true,
      autoExplain: false,
      showBoardArrows: true,
      ...partial,
    });
    const nextMove = () => ({
      ...tabResponse,
      moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'],
      selectedMoveSan: 'Bb5',
      activePly: 5,
    });
    const reopen = async () => {
      messageListeners = [];
      document.documentElement.innerHTML = sidepanelHtml;
      await initSidepanel();
      await settle();
    };
    /** The next model load stays pending until the returned function settles it. */
    const holdModelLoad = () => {
      mockIsModelCached.mockResolvedValue(true);
      panel.warmupUnavailable = false; // a download does this
      const ctl = { resolve: () => {}, reject: (_e: Error) => {} };
      mockLoadModel.mockImplementationOnce(
        () =>
          new Promise<void>((resolve, reject) => {
            ctl.resolve = () => {
              mockIsModelLoaded.mockReturnValue(true);
              resolve();
            };
            ctl.reject = reject;
          })
      );
      return ctl;
    };

    beforeEach(() => {
      vi.mocked(resolveMoveContext).mockImplementation((_moves, _ply, san) => ({
        fenBefore: FEN,
        fenAfter: FEN_AFTER,
        moveSan: san || 'Nc6',
        moveUci: san === 'Bb5' ? 'f1b5' : 'b8c6',
      }));
      mockIsModelLoaded.mockReturnValue(true);
      mockIsModelCached.mockResolvedValue(true);
      mockGenerate.mockReset();
      mockGenerate.mockResolvedValue({ text: 'Moving the knight develops a piece.' });
    });

    it('does not stop the explanation when the second click of a double click lands on Stop', async () => {
      mockGenerate.mockImplementationOnce(() => new Promise(() => {}));
      click('btn-explain-move', 1);
      await settle();
      click('btn-stop-generation', 2);
      expect(text('output-text')).not.toContain('Stopped.');
      click('btn-stop-generation', 1);
      expect(text('output-text')).toContain('Stopped.');
      click('btn-explain-move', 2);
      await settle();
      expect(mockGenerate).toHaveBeenCalledTimes(1);
    });

    it('returns to the explanation on screen before when a longer one is stopped', async () => {
      click('btn-explain-move');
      await settle(40);
      mockGenerate.mockImplementationOnce(() => new Promise(() => {}));
      click('btn-more-detail');
      await settle();
      // The short text is on screen while the model writes the rest
      expect(text('output-text')).toBe('Moving the knight develops a piece.');
      expect(text('status-indicator')).toBe('Writing...');
      expect(el('output-text').getAttribute('aria-busy')).toBe('true');
      click('btn-stop-generation');
      await settle();
      expect(text('output-text')).toContain('Moving the knight develops a piece.');
      expect(el('ratings-bar').classList.contains('is-idle')).toBe(false);
    });

    it('leaves "Loading model" and evaluates the move when the model fails to load', async () => {
      mockIsModelLoaded.mockReturnValue(false);
      const load = holdModelLoad();
      await reopen();
      expect(text('status-indicator')).toBe('Loading model');
      load.reject(new Error('out of memory'));
      await settle(700);
      expect(text('status-indicator')).toBe('Ready');
      expect(el('engine-intel-strip').style.display).toBe('flex');
    });

    it('auto-explains the move that was selected while the model was loading', async () => {
      mockLoadSettings.mockResolvedValueOnce(settings({ autoExplain: true }));
      mockIsModelLoaded.mockReturnValue(false);
      const load = holdModelLoad();
      await reopen();
      tabResponse = nextMove();
      push(tabResponse);
      await settle(800);
      expect(mockGenerate).not.toHaveBeenCalled();
      load.resolve();
      await settle(800);
      expect(mockGenerate).toHaveBeenCalledTimes(1);
      expect(text('selected-move-pill')).toBe('3. Bb5');
    });

    it('auto-explains without a model, also the move that is open at the start', async () => {
      mockLoadSettings.mockResolvedValueOnce(settings({ autoExplain: true }));
      mockIsModelLoaded.mockReturnValue(false);
      mockIsModelCached.mockResolvedValue(false);
      panel.warmupUnavailable = false;
      await reopen();
      await settle(900);
      expect(text('output-text')).toBe(CODE_TEXT);
      push(nextMove());
      expect(text('output-text')).not.toBe(CODE_TEXT);
      await settle(900);
      expect(text('output-text')).toBe(CODE_TEXT);
      expect(mockGenerate).not.toHaveBeenCalled();
      expect(mockLoadModel).not.toHaveBeenCalled();
    });

    it('puts a switch back when the setting could not be saved', async () => {
      mockSaveSettings.mockRejectedValue(new Error('quota'));
      try {
        for (const id of ['setting-cloud-eval', 'setting-board-arrows', 'setting-auto-explain']) {
          const toggle = el(id) as HTMLInputElement;
          const saved = toggle.checked;
          toggle.click();
          await settle();
          expect(text('settings-feedback')).toBe('Save failed.');
          expect(toggle.checked, id).toBe(saved);
        }
      } finally {
        mockSaveSettings.mockImplementation(async (partial: any) => settings(partial));
      }
    });

    it('drops the variant notice when the board returns to the same standard position', () => {
      const start = { url: 'https://lichess.org/analysis', pageType: 'analysis', isAllowed: true, fen: FEN, moves: [], activePly: 0, timestamp: 1 };
      push(start);
      push({ ...start, variant: 'atomic' });
      expect(text('output-text')).toContain('Atomic not supported');
      expect(el('app-shell').classList.contains('is-unsupported')).toBe(true);
      push(start);
      expect(text('output-text')).not.toContain('Atomic');
      expect(el('app-shell').classList.contains('is-unsupported')).toBe(false);
    });

    it('clears "Copy failed" after a copy that works', async () => {
      const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      click('btn-explain-move');
      await settle(40);
      click('btn-copy-commentary');
      await settle();
      expect(text('status-indicator')).toBe('Copy failed');
      click('btn-copy-commentary');
      await settle();
      expect(text('status-indicator')).toBe('Ready');
    });

    it('removes the prompts of the previous explanation when a new one starts', async () => {
      click('btn-explain-move');
      await settle(40);
      click('btn-rate-down');
      await settle();
      expect(el('downvote-prompt').style.display).toBe('flex');
      mockGenerate.mockImplementationOnce(() => new Promise(() => {}));
      click('btn-regenerate');
      await settle();
      expect(el('downvote-prompt').style.display).toBe('none');
    });

    it('asks for other words with Regenerate, and for the best guess with Explain', async () => {
      click('btn-explain-move');
      await settle(40);
      el('btn-regenerate').focus();
      click('btn-regenerate');
      // The menu around the button is closed
      expect(document.activeElement?.id).toBe('btn-copy-menu');
      await settle(40);
      const temperatures = mockGenerate.mock.calls.map((call: any[]) => call[2].temperature);
      expect(temperatures).toEqual([0, 0.7]);
    });

    it('takes over a setting that another window saved', async () => {
      const saved = mockOnSettingsSaved.mock.lastCall![0];
      expect((el('setting-cloud-eval') as HTMLInputElement).checked).toBe(true);
      saved({ level: 'club', cloudEval: false, autoExplain: false, showBoardArrows: true });
      expect((el('setting-cloud-eval') as HTMLInputElement).checked).toBe(false);
      mockCloudGetEvaluation.mockClear();
      click('btn-explain-move');
      await settle(40);
      expect(mockGenerate).toHaveBeenCalled();
      expect(mockCloudGetEvaluation).not.toHaveBeenCalled();
    });

    it('uses the first Stockfish worker when the second one fails', async () => {
      await withEngine(async () => {
        const saved = mockOnSettingsSaved.mock.lastCall![0];
        saved({ level: 'club', cloudEval: false, autoExplain: false, showBoardArrows: true });
        mockStockfishEvaluateAux.mockRejectedValueOnce(new Error('worker failed'));
        click('btn-explain-move');
        await settle(60);
        expect(mockStockfishEvaluateAux).toHaveBeenCalled();
        expect(text('output-text')).toContain('Moving the knight develops a piece.');
      });
    });

    it('frees the model after two minutes on a locked page, and not before', async () => {
      const lock = { url: 'https://lichess.org/abcdefgh', pageType: 'game', isAllowed: false, lockReason: 'x', timestamp: 1 };
      vi.useFakeTimers();
      try {
        push(lock);
        await vi.advanceTimersByTimeAsync(119_000);
        push(nextMove());
        await vi.advanceTimersByTimeAsync(60_000);
        expect(mockUnloadModel).not.toHaveBeenCalled();
        push(lock);
        await vi.advanceTimersByTimeAsync(60_000);
        push({ ...lock, timestamp: 2 });
        await vi.advanceTimersByTimeAsync(61_000);
        expect(mockUnloadModel).toHaveBeenCalledTimes(1);
      } finally {
        push(nextMove());
        vi.useRealTimers();
      }
    });

    it('frees the model after a download that ends on a locked page', async () => {
      const lock = { url: 'https://lichess.org/abcdefgh', pageType: 'game', isAllowed: false, lockReason: 'x', timestamp: 1 };
      vi.useFakeTimers();
      try {
        push(lock);
        await vi.advanceTimersByTimeAsync(361_000);
        expect(mockUnloadModel).toHaveBeenCalledTimes(3);
      } finally {
        push(nextMove());
        vi.useRealTimers();
      }
    });

    describe('text from code', () => {
      /** The code puts the name of the opening in front of every text about 3. Bb5. */
      const NAMED = 'This is the Ruy Lopez. ';
      const say = (words: string) => async (_p?: string, onTok?: (t: string) => void) => {
        onTok?.(words);
        return { text: words } as any;
      };

      beforeEach(async () => {
        plainTexts.isOff = true;
        const line = ['f1b5', 'a7a6', 'b5a4', 'g8f6'];
        mockStockfishEvaluate.mockImplementation((async (fen: string) => ({ fen, depth: 18, pvs: [{ moves: fen === FEN ? line : line.slice(1), score: { type: 'cp', value: 30 } }] })) as any);
        tabResponse = nextMove();
        push(tabResponse);
        await settle();
        return () => {
          plainTexts.isOff = false;
        };
      });

      it('explains a move without the model, and lets the model write it once it is there', async () => {
        mockIsModelLoaded.mockReturnValue(false);
        mockIsModelCached.mockResolvedValue(false);
        click('btn-explain-move', 1);
        await settle(60);
        expect(text('output-text')).toMatch(/^This is the Ruy Lopez\. Bb5 .*\.$/);
        expect(mockGenerate).not.toHaveBeenCalled();

        const words = 'White simply develops the bishop with Bb5.';
        mockGenerate.mockImplementation(say(words));
        mockLoadModel.mockResolvedValueOnce(undefined);
        click('btn-download-model', 1);
        mockIsModelLoaded.mockReturnValue(true);
        mockIsModelCached.mockResolvedValue(true);
        await settle(120);
        expect(text('output-text')).toBe(`${NAMED}${words}`);
      });

      it('waits for a model that still starts, but not longer than five seconds', async () => {
        mockIsModelLoaded.mockReturnValue(false);
        const words = 'White simply develops the bishop with Bb5.';
        mockGenerate.mockImplementation(say(words));
        vi.useFakeTimers();
        try {
          let start: () => void = () => {};
          mockLoadModel.mockImplementation(() => new Promise<void>((resolve) => (start = resolve)));
          click('btn-explain-move', 1);
          await vi.advanceTimersByTimeAsync(4000);
          expect(text('output-text')).not.toContain('develops');
          await vi.advanceTimersByTimeAsync(2000);
          expect(text('output-text')).toMatch(/^This is the Ruy Lopez\. Bb5 develops the bishop\./);
          expect(mockGenerate).not.toHaveBeenCalled();
          start();
          mockIsModelLoaded.mockReturnValue(true);
          await vi.advanceTimersByTimeAsync(100);
          // The text from code was not saved, so the same move now gets the words of the model
          click('btn-explain-move', 1);
          await vi.advanceTimersByTimeAsync(500);
          expect(text('output-text')).toBe(`${NAMED}${words}`);
        } finally {
          mockLoadModel.mockReset();
          vi.useRealTimers();
        }
      });

      it('writes short and longer texts before a model is downloaded, and lets the model write them later', async () => {
        mockIsModelLoaded.mockReturnValue(false);
        mockIsModelCached.mockResolvedValue(false);
        click('btn-explain-move', 1);
        await settle(60);
        const short = text('output-text');
        expect(short).toMatch(/^This is the Ruy Lopez\. Bb5 .*\.$/);
        click('btn-more-detail', 1);
        await settle(60);
        expect(text('output-text').startsWith(short)).toBe(true);
        expect(text('output-text').slice(short.length)).toMatch(/White .* with \S+\./);
        expect(text('btn-more-detail')).toBe('Shorter');
        expect(text('status-indicator')).toBe('Ready');
        expect(mockLoadModel).not.toHaveBeenCalled();
        expect(mockGenerate).not.toHaveBeenCalled();

        // Neither text was saved
        mockIsModelLoaded.mockReturnValue(true);
        mockIsModelCached.mockResolvedValue(true);
        const words = 'White simply develops the bishop with Bb5.';
        mockGenerate.mockImplementation(say(words));
        click('btn-more-detail', 1);
        await settle(60);
        expect(text('output-text')).toBe(`${NAMED}${words}`);
      });

      it('does the short searches before the click, and stops them when the page locks', async () => {
        const usual = mockStockfishEvaluate.getMockImplementation() as any;
        const short: any[] = [];
        mockStockfishEvaluate.mockImplementation(((fen: string, opts: any) => {
          if (opts?.timeMs !== 150) return usual(fen, opts);
          short.push(opts);
          return new Promise(() => {});
        }) as any);
        await settle(700);
        expect(short.length).toBeGreaterThan(0);
        expect(short.every(({ priority, signal }) => priority === 'low' && !signal.aborted)).toBe(true);
        expect(text('output-text')).not.toContain('develops');
        expect(mockGenerate).not.toHaveBeenCalled();

        push({ url: 'https://lichess.org/LiveGam2', pageType: 'game', gameId: 'LiveGam2', isAllowed: false, lockReason: 'Live game.', timestamp: Date.now() });
        expect(short.every(({ signal }) => signal.aborted)).toBe(true);
      });

      describe('a text that is written before the click', () => {
        const words = 'White simply develops the bishop with Bb5.';
        const isWriting = () => mockGenerate.mock.calls.length > 0;
        /** The pointer comes into the panel: a click is near. */
        const enter = () => document.documentElement.dispatchEvent(new Event('pointerenter'));
        /** The model does not answer until the returned function is called. */
        const holdModel = () => {
          let answer: (text: string) => void = () => {};
          mockGenerate.mockImplementationOnce(() => new Promise((resolve) => (answer = (text) => resolve({ text } as any))));
          return (text: string) => answer(text);
        };
        /** A reader who stays on the move long enough for the scores and the notes. */
        const look = () => settle(700);

        it('waits for a sign that the reader wants one, and is then there at the click', async () => {
          await look();
          expect(isWriting()).toBe(false);
          const answer = holdModel();
          enter();
          expect(mockGenerate).toHaveBeenCalledTimes(1);
          answer(words);
          await settle();
          expect(text('output-text')).not.toBe(`${NAMED}${words}`);

          click('btn-explain-move', 1);
          await settle(60);
          expect(text('output-text')).toBe(`${NAMED}${words}`);
          expect(mockGenerate).toHaveBeenCalledTimes(1);
        });

        it('goes on after the click when it was not finished, also after a false text', async () => {
          await look();
          const answer = holdModel();
          enter();
          click('btn-explain-move', 1);
          await settle(60);
          expect(text('status-indicator')).toBe('Writing...');
          mockGenerate.mockImplementationOnce(say(words));
          answer('White pins the queen with Bb5 and wins a rook.');
          await settle();
          expect(text('output-text')).toBe(`${NAMED}${words}`);
          expect(mockGenerate).toHaveBeenCalledTimes(2);
        });

        it('keeps a text that is ready between the click and the notes', async () => {
          await look();
          const answer = holdModel();
          enter();
          click('btn-explain-move', 1);
          answer(words);
          await settle(60);
          expect(text('output-text')).toBe(`${NAMED}${words}`);
          expect(mockGenerate).toHaveBeenCalledTimes(1);
        });

        it('stops when the reader goes on or the page locks, and writes only one text for each sign', async () => {
          holdModel();
          enter();
          await look();
          expect(mockGenerate).toHaveBeenCalledTimes(1);
          mockStop.mockClear();
          push({ ...nextMove(), moves: ['e4', 'e5', 'Nf3', 'Nc6'], selectedMoveSan: 'Nc6', activePly: 4 });
          expect(mockStop).toHaveBeenCalled();
          await look();
          expect(mockGenerate).toHaveBeenCalledTimes(1);

          holdModel();
          enter();
          expect(mockGenerate).toHaveBeenCalledTimes(2);
          mockStop.mockClear();
          push({ url: 'https://lichess.org/LiveGam2', pageType: 'game', gameId: 'LiveGam2', isAllowed: false, lockReason: 'Live game.', timestamp: Date.now() });
          expect(mockStop).toHaveBeenCalled();
          enter();
          await look();
          expect(mockGenerate).toHaveBeenCalledTimes(2);
        });

        it('starts after an explanation of another move, and not after Stop', async () => {
          mockGenerate.mockImplementation(say(words));
          click('btn-explain-move', 1);
          await settle(60);
          mockGenerate.mockClear();
          holdModel();
          push({ ...nextMove(), moves: ['e4', 'e5', 'Nf3', 'Nc6'], selectedMoveSan: 'Nc6', activePly: 4 });
          await look();
          expect(mockGenerate).toHaveBeenCalledTimes(1);

          mockGenerate.mockReset();
          holdModel();
          click('btn-explain-move', 1);
          click('btn-stop-generation', 1);
          mockGenerate.mockClear();
          await look();
          expect(isWriting()).toBe(false);
        });

        describe('the next move, while the reader reads', () => {
          // No saved text may stand in for another move
          const UCI: Record<string, string> = { e4: 'd2d3', e5: 'a7a6', Nf3: 'a2a3', Nc6: 'b8c6', Bb5: 'f1b5' };
          beforeEach(() => {
            vi.mocked(resolveMoveContext).mockImplementation((_moves, _ply, san) => ({ fenBefore: FEN, fenAfter: FEN_AFTER, moveSan: san, moveUci: UCI[san!] }));
          });
          const move4 = () => ({ ...nextMove(), selectedMoveSan: 'Nc6', activePly: 4, activeLine: ['e4', 'e5', 'Nf3', 'Nc6'] });
          const go = (page: any) => {
            tabResponse = page;
            push(page);
          };
          const explain = async (page: any) => {
            go(page);
            await settle(60);
            click('btn-explain-move', 1);
            await settle(60);
          };
          /** Explains the two moves before Bb5 and reads the last text for a while. */
          const read = async (ms = 1200, page = {}, first: any = { selectedMoveSan: 'Nf3', activePly: 3 }) => {
            await explain({ ...nextMove(), ...first });
            await explain({ ...move4(), ...page });
            mockGenerate.mockClear();
            const answer = holdModel();
            await settle(ms);
            return answer;
          };
          const searches = () => mockStockfishEvaluate.mock.calls.length;

          it('has its text ready after the step', async () => {
            const answer = await read();
            expect(mockGenerate).toHaveBeenCalledTimes(1);
            go(nextMove());
            answer(words);
            await settle(60);
            expect(text('output-text')).not.toBe(`${NAMED}${words}`);
            click('btn-explain-move', 1);
            await settle(60);
            expect(text('output-text')).toBe(words);
            expect(mockGenerate).toHaveBeenCalledTimes(1);
          });

          it('follows a reader who only looks at the moves of one side', async () => {
            await read(1200, { selectedMoveSan: 'Nf3', activePly: 3, activeLine: undefined }, { selectedMoveSan: 'e4', activePly: 1 });
            expect(mockGenerate).toHaveBeenCalledTimes(1);
            expect(mockGenerate.mock.calls[0][0]).toContain('Bb5');
          });

          it('leaves the next move alone for a reader who jumps to other moves', async () => {
            await read(1200, {}, { selectedMoveSan: 'e4', activePly: 1 });
            expect(mockGenerate).not.toHaveBeenCalled();
          });

          it('leaves a line that is not in the game alone', async () => {
            const isOwnLine = { activeLine: ['e4', 'e5', 'Bc4', 'Nc6'] };
            await read(1200, isOwnLine);
            expect(mockGenerate).not.toHaveBeenCalled();
          });

          it('waits until the reader reads, and never starts when the page locks', async () => {
            await read(300);
            const before = searches();
            push({ url: 'https://lichess.org/LiveGam2', pageType: 'game', gameId: 'LiveGam2', isAllowed: false, lockReason: 'Live game.', timestamp: Date.now() });
            await settle(1000);
            expect(searches()).toBe(before);
            expect(mockGenerate).not.toHaveBeenCalled();
          });

          it.each([
            ['another move', () => go({ ...nextMove(), selectedMoveSan: 'e5', activePly: 2 })],
            ['a longer text', () => click('btn-more-detail')],
            ['a locked page', () => push({ url: 'https://lichess.org/LiveGam2', pageType: 'game', gameId: 'LiveGam2', isAllowed: false, lockReason: 'Live game.', timestamp: Date.now() })],
          ])('stops the model for %s', async (_name, leave) => {
            await read();
            expect(mockGenerate).toHaveBeenCalledTimes(1);
            mockStop.mockClear();
            leave();
            await settle(60);
            expect(mockStop).toHaveBeenCalled();
          });
        });

        it('asks the model again at the click when it failed before', async () => {
          await look();
          mockGenerate.mockRejectedValueOnce(new Error('WebGPU device lost'));
          enter();
          await settle();
          mockGenerate.mockImplementationOnce(say(words));
          click('btn-explain-move', 1);
          await settle(60);
          expect(text('output-text')).toBe(`${NAMED}${words}`);
        });
      });

      it('stops a text at the end of a false sentence, and not at one that can still come right', async () => {
        mockGenerate.mockImplementationOnce((async (_prompt: string, onToken: (token: string) => void) => {
          onToken('White develops');
          onToken('.');
          expect(mockStop).not.toHaveBeenCalled();
          onToken(' White pins the queen with Bb5+.');
          expect(mockStop).toHaveBeenCalledTimes(1);
          throw new Error('Generation aborted');
        }) as any);
        mockGenerate.mockImplementationOnce(say('White simply develops the bishop with Bb5.'));
        mockStop.mockClear();
        click('btn-explain-move', 1);
        await settle();
        expect(text('output-text')).toBe(`${NAMED}White simply develops the bishop with Bb5.`);
        expect(mockGenerate).toHaveBeenCalledTimes(2);
      });

      it('writes without the short searches when they take too long', async () => {
        const usual = mockStockfishEvaluate.getMockImplementation() as any;
        const isShort = (opts: any) => opts?.timeMs === 150;
        mockStockfishEvaluate.mockImplementation(((fen: string, opts: any) => (isShort(opts) ? new Promise(() => {}) : usual(fen, opts))) as any);
        mockIsModelLoaded.mockReturnValue(false);
        mockIsModelCached.mockResolvedValue(false);
        vi.useFakeTimers();
        try {
          click('btn-explain-move', 1);
          await vi.advanceTimersByTimeAsync(2500);
          expect(mockStockfishEvaluate.mock.calls.some(([, opts]: any) => isShort(opts))).toBe(true);
          expect(text('output-text')).toBe('Analyzing...');
          await vi.advanceTimersByTimeAsync(1000);
          expect(text('output-text')).toMatch(/^This is the Ruy Lopez\. Bb5 .*\.$/);
        } finally {
          vi.useRealTimers();
        }
      });

      it('does not wait for a model that hangs after eight seconds', async () => {
        mockGenerate.mockImplementation(() => new Promise(() => {}));
        vi.useFakeTimers();
        try {
          click('btn-explain-move', 1);
          await vi.advanceTimersByTimeAsync(8500);
          expect(mockStop).toHaveBeenCalled();
          expect(text('output-text')).toMatch(/^This is the Ruy Lopez\. Bb5 develops the bishop\./);
        } finally {
          vi.useRealTimers();
        }
      });

      it('adds the next moves in a longer text, also when the words of the model do not fit', async () => {
        mockGenerate.mockImplementation(say('White pins the queen with Bb5 and wins a rook.'));
        click('btn-explain-move', 1);
        await settle(60);
        const short = text('output-text');
        click('btn-more-detail', 1);
        await settle(60);
        expect(text('output-text').startsWith(short)).toBe(true);
        expect(text('output-text').slice(short.length)).toMatch(/White .* with \S+\./);
        expect(text('btn-more-detail')).toBe('Shorter');
        expect(mockGenerate).toHaveBeenCalledTimes(8);
      });

      it('shows the words of the model when they match the notes, and keeps them in the longer text', async () => {
        const words = 'White simply develops the bishop with Bb5.';
        mockGenerate.mockImplementationOnce(say(words));
        click('btn-explain-move', 1);
        await settle(60);
        expect(mockGenerate.mock.calls[0][0]).toContain('MAIN POINT: Bb5 develops the bishop.');
        expect(text('output-text')).toBe(`${NAMED}${words}`);
        const next = 'Black then hits the bishop on b5 with a6, and White moves it out of danger with Ba4.';
        mockGenerate.mockImplementation(say(next));
        click('btn-more-detail', 1);
        await settle(60);
        const [, prompt] = mockGenerate.mock.calls.map((call: any[]) => call[0]);
        expect(prompt).toContain(`task: go_on\nWhite played Bb5, the best move.\nALREADY SAID: ${words}\nWHAT COMES NEXT: `);
        expect(text('output-text')).toBe(`${NAMED}${words}${next}`);
      });

      it('tries four times after false texts, and then shows the text from code', async () => {
        mockGenerate.mockImplementation(say('White pins the queen with Bb5 and wins a rook.'));
        click('btn-explain-move', 1);
        await settle(60);
        expect(mockGenerate.mock.calls.map((call: any[]) => call[2].temperature)).toEqual([0, 0.7, 0.7, 0.7]);
        expect(text('output-text')).toMatch(/^This is the Ruy Lopez\. Bb5 develops the bishop\./);
      });

      it('shows the text from code when the model needs more than eight seconds', async () => {
        vi.useFakeTimers();
        try {
          let end: (err: Error) => void = () => {};
          mockGenerate.mockImplementationOnce(() => new Promise((_resolve, reject) => (end = reject)));
          mockStop.mockImplementation(() => end(new Error('Generation aborted')));
          click('btn-explain-move', 1);
          await vi.advanceTimersByTimeAsync(7000);
          expect(mockGenerate).toHaveBeenCalledTimes(1);
          expect(text('output-text')).not.toContain('develops');
          await vi.advanceTimersByTimeAsync(2000);
          expect(text('output-text')).toMatch(/^This is the Ruy Lopez\. Bb5 develops the bishop\./);
        } finally {
          mockStop.mockReset();
          vi.useRealTimers();
        }
      });

      it('lets a text that has begun finish after eight seconds', async () => {
        vi.useFakeTimers();
        try {
          const words = 'White simply develops the bishop with Bb5.';
          mockGenerate.mockImplementationOnce(async (_p?: string, onTok?: (t: string) => void) => {
            await new Promise((resolve) => setTimeout(resolve, 6000));
            onTok?.('White');
            await new Promise((resolve) => setTimeout(resolve, 4000));
            return { text: words } as any;
          });
          click('btn-explain-move', 1);
          await vi.advanceTimersByTimeAsync(9000);
          expect(text('status-indicator')).toBe('Writing...');
          await vi.advanceTimersByTimeAsync(2000);
          expect(text('output-text')).toBe(`${NAMED}${words}`);
        } finally {
          vi.useRealTimers();
        }
      });

      it('shows the text from code at once after the model was too late twice, until Regenerate works', async () => {
        vi.useFakeTimers();
        try {
          const late = () => new Promise<any>(() => {});
          const words = 'White simply develops the bishop with Bb5.';
          const explainAgain = async (ms: number) => {
            await clearExplanationCache();
            push({ ...nextMove(), moves: ['e4', 'e5', 'Nf3', 'Nc6'], selectedMoveSan: 'Nc6', activePly: 4 });
            push(nextMove());
            await vi.advanceTimersByTimeAsync(50);
            mockGenerate.mockClear();
            click('btn-explain-move', 1);
            await vi.advanceTimersByTimeAsync(ms);
          };
          mockGenerate.mockImplementationOnce(say(words)); // starts the count at zero
          await explainAgain(200);
          for (let i = 0; i < 2; i++) {
            mockGenerate.mockImplementationOnce(late);
            await explainAgain(9000);
            expect(mockGenerate).toHaveBeenCalledTimes(1);
          }
          await explainAgain(200);
          expect(mockGenerate).not.toHaveBeenCalled();
          expect(text('output-text')).toMatch(/^This is the Ruy Lopez\. Bb5 develops the bishop\./);

          mockGenerate.mockImplementationOnce(say(words));
          click('btn-regenerate', 1);
          await vi.advanceTimersByTimeAsync(200);
          expect(text('output-text')).toBe(`${NAMED}${words}`);
          mockGenerate.mockImplementationOnce(say(words));
          await explainAgain(200);
          expect(mockGenerate).toHaveBeenCalledTimes(1);
        } finally {
          vi.useRealTimers();
        }
      });

      it('does not try again on a slow computer', async () => {
        vi.useFakeTimers();
        try {
          const slow = say('White pins the queen with Bb5 and wins a rook.');
          mockGenerate.mockImplementation((...args: any[]) => new Promise((resolve) => setTimeout(() => resolve((slow as any)(...args)), 4500)));
          click('btn-explain-move', 1);
          await vi.advanceTimersByTimeAsync(6000);
          expect(mockGenerate).toHaveBeenCalledTimes(1);
          expect(text('output-text')).toMatch(/^This is the Ruy Lopez\. Bb5 develops the bishop\./);
        } finally {
          vi.useRealTimers();
        }
      });

      it('finds other words after Regenerate', async () => {
        mockGenerate.mockImplementationOnce(say('White simply develops the bishop with Bb5.'));
        click('btn-explain-move', 1);
        await settle(60);
        mockGenerate.mockImplementationOnce(say('With Bb5, White develops the bishop.'));
        click('btn-regenerate', 1);
        await settle(60);
        expect(text('output-text')).toBe(`${NAMED}With Bb5, White develops the bishop.`);
      });

      it('keeps the text when Regenerate finds no better words', async () => {
        mockGenerate.mockImplementationOnce(say('White simply develops the bishop with Bb5.'));
        click('btn-explain-move', 1);
        await settle(60);
        mockGenerate.mockImplementation(say('White pins the queen with Bb5 and wins a rook.'));
        click('btn-regenerate', 1);
        await settle(60);
        expect(mockGenerate).toHaveBeenCalledTimes(5);
        expect(text('output-text')).toBe(`${NAMED}White simply develops the bishop with Bb5.`);
        expect((el('btn-regenerate') as HTMLButtonElement).disabled).toBe(false);
      });

      it('says what a term means while the pointer is on it', async () => {
        el('output-text').innerHTML = '<p><span class="tok-term" data-term="outpost" tabindex="0">outpost</span></p>';
        const term = el('output-text').querySelector<HTMLElement>('.tok-term')!;
        const point = (type: string) => term.dispatchEvent(new MouseEvent(type, { bubbles: true }));
        const box = () => document.querySelector<HTMLElement>('.term-box');
        point('mouseover');
        expect(box()).toMatchObject({ hidden: false, textContent: expect.stringMatching(/^A square no enemy pawn/) });
        expect(term.getAttribute('aria-describedby')).toBe(box()!.id);
        point('mouseout');
        expect(box()!.hidden).toBe(true);
        point('mouseover');
        term.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(box()!.hidden).toBe(true);
      });

      it('explains a position without the model', async () => {
        mockIsModelLoaded.mockReturnValue(false);
        vi.mocked(resolveMoveContext).mockImplementation(() => ({ fenBefore: FEN }) as any);
        tabResponse = { ...nextMove(), selectedMoveSan: undefined, activePly: 0 };
        push(tabResponse);
        await settle(30);
        click('btn-explain-move', 1);
        await settle(60);
        expect(text('output-text')).toMatch(/^This is the King's Knight Opening\. The position is about equal\. The best /);
        expect(mockGenerate).not.toHaveBeenCalled();
      });
    });

    it('says so when the move cannot be read', async () => {
      plainTexts.isOff = true; // White is to move here, and the move is one of Black
      try {
        click('btn-explain-move', 1);
        await vi.waitFor(() => expect(text('output-text')).toBe('There is nothing to explain here. Use the Stockfish result above.'));
        expect(mockGenerate).not.toHaveBeenCalled();
        expect(text('status-indicator')).toBe('Ready');
        expect((el('btn-regenerate') as HTMLButtonElement).disabled).toBe(true);
      } finally {
        plainTexts.isOff = false;
      }
    });

    describe('when the model fails', () => {
      const GPU_ADVICE = 'The GPU driver stopped responding. Switched to CPU mode; click Explain move to retry.';
      const parts = () => Array.from(el('output-text').children, (part) => part.textContent);

      it('says what the reader can do, below the text from code', async () => {
        mockGenerate.mockRejectedValueOnce(new Error('WebGPU error during generation (device lost). Switched to CPU mode.'));
        click('btn-explain-move');
        await settle(40);
        expect(parts()).toEqual([CODE_TEXT, GPU_ADVICE]);
        expect(panel.lastExplanation?.text).toBe(CODE_TEXT);
        click('btn-explain-move');
        await settle(40);
        expect(parts()).toEqual(['Moving the knight develops a piece.']);
      });

      it('stays quiet about a problem that the reader cannot solve, except after Regenerate', async () => {
        mockGenerate.mockRejectedValue(new Error('llama_decode failed'));
        click('btn-explain-move');
        await settle(40);
        expect(parts()).toEqual([CODE_TEXT]);
        click('btn-regenerate');
        await settle(40);
        expect(text('output-text')).toBe('Could not finish explanation: llama_decode failed');
        expect(text('status-indicator')).toBe('Error');
      });

      it('finishes a longer text with code, and does not ask a broken model again', async () => {
        click('btn-explain-move');
        await settle(40);
        mockGenerate.mockRejectedValueOnce(new Error('device lost'));
        click('btn-more-detail');
        await settle(40);
        expect(parts()).toEqual(['Moving the knight develops a piece.', CODE_NEXT, GPU_ADVICE]);

        push(nextMove());
        tabResponse = nextMove();
        await settle();
        mockGenerate.mockClear();
        mockGenerate.mockRejectedValueOnce(new Error('llama_decode failed'));
        await runExplanation('long');
        expect(mockGenerate).toHaveBeenCalledTimes(1);
        expect(parts()).toEqual([CODE_TEXT, CODE_NEXT]);
      });

      it('tells about a model load that fails after the text is there', async () => {
        mockIsModelLoaded.mockReturnValue(false);
        vi.useFakeTimers();
        try {
          let fail: (err: Error) => void = () => {};
          mockLoadModel.mockImplementationOnce((onProgress: any) => {
            onProgress({ phase: 'loading', percent: 40 });
            return new Promise((_resolve, reject) => (fail = reject));
          });
          click('btn-explain-move');
          await vi.advanceTimersByTimeAsync(5500);
          expect(parts()).toEqual([CODE_TEXT]);
          fail(new Error('Aborted(OOM): Out of memory'));
          await vi.advanceTimersByTimeAsync(10);
          expect(parts()[1]).toContain('ran out of memory for the model');
          expect(text('status-indicator')).toBe('Ready');
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe('Stop and a new move', () => {
      const never = () => new Promise<any>(() => {});
      const hangSearches = (isHanging: (opts: any) => boolean) => {
        mockStockfishEvaluate.mockImplementation(((fen: string, opts: any) => (isHanging(opts) ? never() : usualSearch(fen))) as any);
      };
      const stages: [string, string, () => void][] = [
        ['the evaluation', 'btn-explain-move', () => hangSearches(() => true)],
        ['the short searches', 'btn-explain-move', () => {
          plainTexts.isOff = true;
          hangSearches((opts) => opts?.timeMs === 150);
        }],
        ['the model load', 'btn-regenerate', () => {
          mockIsModelLoaded.mockReturnValue(false);
          mockLoadModel.mockImplementationOnce(never);
        }],
        ['the model', 'btn-regenerate', () => mockGenerate.mockImplementationOnce(never)],
      ];

      beforeEach(async () => {
        mockCloudGetEvaluation.mockResolvedValue(null);
        tabResponse = nextMove();
        push(tabResponse);
        // Regenerate needs a text on screen
        click('btn-explain-move');
        await settle(40);
        return () => {
          plainTexts.isOff = false;
        };
      });

      it.each(stages)('end a run during %s', async (_stage, button, hang) => {
        for (const end of [() => click('btn-stop-generation'), () => push({ ...nextMove(), selectedMoveSan: 'd4' })]) {
          await clearExplanationCache();
          hang();
          click(button);
          await settle(40);
          expect(el('output-text').querySelector('.commentary-loading')).not.toBeNull();
          expect(el('btn-stop-generation').style.display).toBe('inline-flex');
          end();
          expect(el('output-text').querySelector('.commentary-loading')).toBeNull();
          expect((el('btn-explain-move') as HTMLButtonElement).disabled).toBe(false);

          plainTexts.isOff = false;
          mockStockfishEvaluate.mockImplementation(usualSearch);
          mockIsModelLoaded.mockReturnValue(true);
          push(tabResponse);
          click('btn-explain-move');
          await settle(40);
          expect(text('output-text')).toBe('Moving the knight develops a piece.');
        }
      });
    });

    it('locks while the user plays in another tab, and opens again after that game', async () => {
      let isPlaying = true;
      const { query } = chrome.tabs;
      const { executeScript } = chrome.scripting;
      const [{ id }] = await chrome.tabs.query({});
      (chrome.tabs as any).query = vi.fn((q: any, cb?: any) =>
        q?.url ? Promise.resolve([{ id }, { id: 99 }, { id: 100 }]) : (query as any)(q, cb)
      );
      (chrome.scripting as any).executeScript = vi.fn((script: any) => {
        if (!script.func) return (executeScript as any)(script);
        // Tab 100 never answers
        return script.target.tabId === 100 ? new Promise(() => {}) : Promise.resolve([{ result: isPlaying }]);
      });
      vi.useFakeTimers();
      try {
        push(nextMove());
        await vi.advanceTimersByTimeAsync(400);
        expect(text('lock-banner-text')).toContain('playing in another tab');
        expect((document.getElementById('btn-explain-move') as HTMLButtonElement).disabled).toBe(true);

        // Stepping through the moves here does not open it
        push(nextMove());
        await vi.advanceTimersByTimeAsync(400);
        expect(document.getElementById('lock-banner')!.style.display).toBe('flex');

        isPlaying = false;
        await vi.advanceTimersByTimeAsync(4100);
        expect(document.getElementById('lock-banner')!.style.display).toBe('none');
        expect((document.getElementById('btn-explain-move') as HTMLButtonElement).disabled).toBe(false);

        // A game that started since then stops a click on Explain
        isPlaying = true;
        click('btn-explain-move', 1);
        await vi.advanceTimersByTimeAsync(400);
        expect(mockGenerate).not.toHaveBeenCalled();
        expect(text('lock-banner-text')).toContain('playing in another tab');
      } finally {
        chrome.tabs.query = query;
        chrome.scripting.executeScript = executeScript;
        push({ ...nextMove(), isAllowed: false, lockReason: 'x' });
        vi.useRealTimers();
      }
    });

    it('ignores E, L and C after the user turns single-key shortcuts off', async () => {
      const button = document.getElementById('btn-explain-move')!;
      const toggle = document.getElementById('setting-shortcuts') as HTMLInputElement;
      const press = (key: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      expect(button.title).toContain('(E)');

      toggle.click();
      await settle();
      press('e');
      await settle();
      expect(mockGenerate).not.toHaveBeenCalled();
      expect(button.title).not.toContain('(E)');
      expect(button.hasAttribute('aria-keyshortcuts')).toBe(false);

      toggle.click();
      await settle();
      press('e');
      await settle();
      expect(mockGenerate).toHaveBeenCalledTimes(1);
      expect(button.title).toContain('(E)');
    });

    it('deletes the saved ratings after a second click', async () => {
      mockGetRatings.mockResolvedValueOnce([{}, {}]);
      click('btn-settings-open');
      await settle();
      expect(el('btn-delete-ratings').style.display).toBe('');
      click('btn-delete-ratings');
      expect(mockClearRatings).not.toHaveBeenCalled();
      expect(text('btn-delete-ratings')).toContain('Click again');
      click('btn-delete-ratings');
      await settle();
      expect(mockClearRatings).toHaveBeenCalledTimes(1);
      expect(el('btn-delete-ratings').style.display).toBe('none');
    });

    it('keeps the explanation when Regenerate is pressed during a model download', async () => {
      click('btn-explain-move');
      await settle(40);
      mockIsModelLoaded.mockReturnValue(false);
      mockIsModelCached.mockResolvedValue(false);
      mockLoadModel.mockImplementationOnce(() => new Promise<void>(() => {}));
      click('btn-download-model');
      await settle();
      click('btn-regenerate');
      await settle();
      expect(text('output-text')).toContain('Moving the knight develops a piece.');
    });

    it('keeps the last lines in view when the action bar appears', async () => {
      const prose = el('prose-scroll-container');
      const dockShown = () => !el('ratings-bar').classList.contains('is-idle');
      let top = 0;
      Object.defineProperties(prose, {
        scrollHeight: { configurable: true, get: () => 815 },
        clientHeight: { configurable: true, get: () => (dockShown() ? 484 : 546) },
        scrollTop: { configurable: true, get: () => top, set: (v: number) => { top = Math.min(v, 815 - (dockShown() ? 484 : 546)); } },
      });
      top = 269;
      click('btn-explain-move');
      await settle(40);
      expect(dockShown()).toBe(true);
      expect(prose.scrollTop).toBe(815 - 484);
    });

    const FB = { fen: FEN, depth: 18, pvs: [{ moves: ['a2a3'], score: { type: 'cp', value: 40 } }] };
    /** Runs `body` with only the local engine, which scores every position +1.5. */
    const withEngine = async (body: (hold: () => () => void) => Promise<void>) => {
      const usual = mockStockfishEvaluate.getMockImplementation()!;
      const usualCloud = mockCloudGetEvaluation.getMockImplementation()!;
      const quick = async (fen: string) => ({ ...FB, fen, pvs: [{ moves: ['b8c6'], score: { type: 'cp', value: 150 } }] });
      mockCloudGetEvaluation.mockResolvedValue(null as any);
      mockStockfishEvaluate.mockImplementation(quick as any);
      /** Searches report one line and then run until they are stopped, up to the returned call. */
      const hold = () => {
        mockStockfishEvaluate.mockImplementation(((_fen: string, o: any) => {
          setTimeout(() => o?.onProgress?.(FB), 5);
          return new Promise((_r, reject) => o?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
        }) as any);
        return () => void mockStockfishEvaluate.mockImplementation(quick as any);
      };
      try {
        await body(hold);
      } finally {
        mockStockfishEvaluate.mockImplementation(usual);
        mockCloudGetEvaluation.mockImplementation(usualCloud);
      }
    };
    const abortSettlesLate = (load: { reject: (e: Error) => void }) =>
      mockAbortLoad.mockImplementationOnce(() => {
        setTimeout(() => load.reject(new Error('Model loading aborted')), 100);
      });

    it('explains after Stop, also while the stopped model load is still ending', async () => {
      mockIsModelLoaded.mockReturnValue(false);
      const load = holdModelLoad();
      await reopen();
      click('btn-explain-move');
      await settle();
      abortSettlesLate(load);
      click('btn-stop-generation');
      await settle();
      click('btn-explain-move');
      await settle(300);
      expect(text('output-text')).toContain('Moving the knight develops a piece.');
    });

    it('loads the model again when the user leaves for a live game and returns', async () => {
      mockIsModelLoaded.mockReturnValue(false);
      const load = holdModelLoad();
      await reopen();
      mockLoadModel.mockClear();
      const next = holdModelLoad();
      abortSettlesLate(load);
      push({ url: 'https://lichess.org/abcdefgh', pageType: 'game', isAllowed: false, lockReason: 'x', timestamp: 1 });
      await settle();
      push(nextMove());
      await settle(200);
      expect(mockLoadModel).toHaveBeenCalledTimes(1);
      expect(text('status-indicator')).toBe('Loading model');
      next.resolve();
      await settle();
      expect(text('status-indicator')).toBe('Ready');
    });

    it('does not stay on "Loading model" when the stopped load is not followed by a new one', async () => {
      mockIsModelLoaded.mockReturnValue(false);
      const load = holdModelLoad();
      await reopen();
      abortSettlesLate(load);
      push({ url: 'https://lichess.org/abcdefgh', pageType: 'game', isAllowed: false, lockReason: 'x', timestamp: 1 });
      // The next warm-up is still asking for the cached files when the stopped load ends, and finds none
      mockIsModelCached.mockImplementation(async () => {
        await settle(150);
        return false;
      });
      push(nextMove());
      await settle(400);
      expect(text('status-indicator')).not.toBe('Loading model');
    });

    it('tries a model that cannot load once, not on every move', async () => {
      mockIsModelLoaded.mockReturnValue(false);
      mockLoadModel.mockClear();
      mockLoadModel.mockImplementation(async () => {
        throw new Error('out of memory');
      });
      try {
        await reopen();
        for (let i = 0; i < 6; i++) {
          push(i % 2 ? tabResponse : nextMove());
          await settle(15);
        }
        expect(mockLoadModel).toHaveBeenCalledTimes(1);
        // Explain still tries
        click('btn-explain-move');
        await settle(60);
        expect(mockLoadModel).toHaveBeenCalledTimes(2);
        expect(text('output-text')).toContain('out of memory');
      } finally {
        mockLoadModel.mockImplementation(async () => {});
      }
    });

    it('does not attach an explanation to the next move when the move changes while it is saved', async () => {
      const store: any = {};
      (globalThis as any).chrome.storage = {
        local: {
          get: (_k: any, cb: any) => setTimeout(() => cb(structuredClone(store)), 1),
          set: (o: any, cb: any) =>
            setTimeout(() => {
              Object.assign(store, structuredClone(o));
              cb();
            }, 30),
          remove: (_k: any, cb: any) => setTimeout(cb, 1),
        },
      };
      mockGenerate.mockResolvedValue({ text: 'The old move develops a piece.' });
      click('btn-explain-move');
      await vi.waitFor(() => expect(text('output-text')).toContain('The old move'), { interval: 1 });
      push(nextMove());
      await settle(200);
      expect(text('selected-move-pill')).toBe('3. Bb5');
      expect(el('ratings-bar').classList.contains('is-idle')).toBe(true);
      expect((el('btn-copy-commentary') as HTMLButtonElement).disabled).toBe(true);
      expect(text('sr-announcer')).not.toContain('The old move');
    });

    it('still shows the evaluation after Stop', () =>
      withEngine(async (hold) => {
        const release = hold();
        click('btn-explain-move');
        await settle(80);
        expect(text('eval-score-badge')).toBe('\u2026');
        release();
        click('btn-stop-generation');
        await settle(700);
        expect(text('output-text')).toContain('Stopped.');
        expect(text('eval-score-badge')).toBe('+1.5');
      }));

    it('still shows the evaluation and a text when the model fails to load, and the error after Regenerate', () =>
      withEngine(async () => {
        mockIsModelLoaded.mockReturnValue(false);
        const failToLoad = async () => {
          await settle(60);
          throw new Error('out of memory');
        };
        mockLoadModel.mockImplementationOnce(failToLoad).mockImplementationOnce(failToLoad);
        click('btn-explain-move');
        await vi.waitFor(() => expect(text('output-text')).toContain('ran out of memory'), { timeout: 4000 });
        expect(text('output-text')).toContain(CODE_TEXT);
        expect(text('status-indicator')).toBe('Ready');
        expect(text('eval-score-badge')).toBe('+1.5');
        click('btn-regenerate');
        await vi.waitFor(() => expect(text('output-text')).toContain('Could not finish explanation: The browser ran out of memory'));
        expect(text('status-indicator')).toBe('Error');
        expect(text('eval-score-badge')).toBe('+1.5');
      }));

    it('evaluates the move when a hidden window is shown again', () =>
      withEngine(async () => {
        await settle(500);
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
        try {
          push(nextMove());
          await settle();
          visibility.mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
          await settle(600);
          expect(text('eval-score-badge')).toBe('\u2026');
          visibility.mockReturnValue('visible');
          document.dispatchEvent(new Event('visibilitychange'));
          await settle(600);
          expect(text('eval-score-badge')).toBe('+1.5');
        } finally {
          visibility.mockRestore();
        }
      }));

    it('shows a saved explanation while the model is loading', async () => {
      click('btn-explain-move');
      await settle(60);
      mockIsModelLoaded.mockReturnValue(false);
      const load = holdModelLoad();
      push(nextMove());
      await settle();
      expect(text('status-indicator')).toBe('Loading model');
      push(tabResponse);
      await settle(60);
      expect(text('output-text')).toContain('Moving the knight develops a piece.');
      expect(text('status-indicator')).toBe('Loading model');
      load.resolve();
      await settle();
      expect(text('output-text')).toContain('Moving the knight develops a piece.');
    });

    it('never draws the arrow of the previous move after a step', async () => {
      await settle(500);
      mockSfCache.set(FEN, { ...FB, pvs: [{ moves: ['f1b5'], score: { type: 'cp', value: 40 } }] });
      mockSfCache.set(FEN_AFTER, { fen: FEN_AFTER, depth: 18, pvs: [{ moves: ['a7a6'], score: { type: 'cp', value: -40 } }] });
      const send = vi.mocked(chrome.tabs.sendMessage as any);
      send.mockClear();
      push(nextMove());
      await settle(50);
      const drawn = send.mock.calls.filter((c: any) => c[1].type === 'HIGHLIGHT_BOARD').map((c: any) => JSON.stringify(c[1].payload.arrows));
      expect(drawn.length).toBeGreaterThan(0);
      for (const arrows of drawn) expect(arrows).not.toContain('b8');
    });

    it('lets the panel of the other window answer an update from its page', () => {
      const answer = vi.fn();
      for (const fn of messageListeners as any[]) {
        fn({ type: 'PAGE_STATE_UPDATE', payload: nextMove() }, { tab: { id: 99, active: true } }, answer);
      }
      expect(answer).not.toHaveBeenCalled();
      expect(text('selected-move-pill')).toBe('2... Nc6');
    });

    it('names the position in the Explain tooltip when no move is selected', () => {
      expect(el('btn-explain-move').title).toBe('Explain the selected move on the board (E)');
      vi.mocked(resolveMoveContext).mockImplementation(() => ({ fenBefore: FEN }) as any);
      push({ url: 'https://lichess.org/analysis', pageType: 'analysis', isAllowed: true, fen: FEN, moves: [], activePly: 0, timestamp: 1 });
      expect(text('btn-explain-move')).toBe('Explain position');
      expect(el('btn-explain-move').title).toBe('Explain the position on the board (E)');
    });

    it('starts at the top when a saved explanation is shown', async () => {
      click('btn-explain-move');
      await settle(40);
      push(nextMove());
      el('prose-scroll-container').scrollTop = 120;
      push(tabResponse);
      await settle();
      expect(text('output-text')).toContain('Moving the knight');
      expect(el('prose-scroll-container').scrollTop).toBe(0);
    });

    it('keeps the evaluation row in place while the next move is evaluated', async () => {
      await settle(600);
      const strip = el('engine-intel-strip');
      expect(strip.style.display).toBe('flex');
      let failEval: (e: Error) => void = () => {};
      mockStockfishEvaluate.mockImplementationOnce(() => new Promise((_r, reject) => (failEval = reject)));
      push(nextMove());
      expect(strip.style.display).toBe('flex');
      expect(text('eval-score-badge')).toBe('\u2026');
      expect(el('best-move-chip').style.display).toBe('none');
      // Without a result the row must not wait forever
      await settle(600);
      failEval(new Error('engine crashed'));
      await settle();
      expect(strip.style.display).toBe('none');
    });

    it('does not wait forever when only the search after the move fails', async () => {
      await settle(600);
      const before = { fen: FEN, depth: 18, pvs: [{ moves: ['a2a3'], score: { type: 'cp', value: 40 } }] };
      mockStockfishEvaluate.mockResolvedValueOnce(before).mockRejectedValueOnce(new Error('engine crashed'));
      push(nextMove());
      expect(text('eval-score-badge')).toBe('\u2026');
      await settle(700);
      expect(el('engine-intel-strip').style.display).toBe('none');
    });

    it('shows why Explain failed, and can try again', async () => {
      await settle(600);
      const usual = mockStockfishEvaluate.getMockImplementation()!;
      mockStockfishEvaluate.mockRejectedValue(new Error('Stockfish stopped responding.'));
      const usualCloud = mockCloudGetEvaluation.getMockImplementation()!;
      mockCloudGetEvaluation.mockResolvedValue(null as any);
      click('btn-explain-move');
      await settle(100);
      mockStockfishEvaluate.mockImplementation(usual);
      mockCloudGetEvaluation.mockImplementation(usualCloud);
      expect(text('output-text')).toBe('Could not finish explanation: Stockfish stopped responding.');
      click('btn-explain-move');
      await settle(100);
      expect(text('output-text')).toContain('Moving the knight develops a piece.');
    });

    it('gives focus back to the button that started the explanation', async () => {
      let finish: (v: any) => void = () => {};
      mockGenerate.mockClear();
      mockGenerate.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
      const button = el('btn-explain-move') as HTMLButtonElement;
      button.focus();
      click('btn-explain-move');
      await vi.waitFor(() => expect(mockGenerate).toHaveBeenCalled());
      // Chrome drops focus from a button that is hidden or disabled. jsdom does not, and cannot blur a disabled one.
      button.disabled = false;
      button.blur();
      button.disabled = true;
      expect(document.activeElement).toBe(document.body);
      const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      finish({ text: 'Moving the knight develops a piece.' });
      await vi.waitFor(() => expect(document.activeElement?.id).toBe('btn-explain-move'));
      focus.mockRestore();
    });

    it('closes the copy menu when focus leaves it, and keeps panel shortcuts out of it', async () => {
      click('btn-explain-move');
      await settle(40);
      click('btn-copy-menu');
      const send = vi.mocked(chrome.tabs.sendMessage);
      send.mockClear();
      key('ArrowRight', el('btn-copy-plain'));
      expect(send).not.toHaveBeenCalled();
      expect(el('copy-format-menu').style.display).toBe('flex');
      el('btn-rate-up').focus();
      expect(el('copy-format-menu').style.display).toBe('none');
    });

    it('cancels the delete question with Escape before it closes the settings', () => {
      click('btn-settings-open');
      click('btn-delete-model');
      key('Escape');
      expect(el('delete-confirm-row').style.display).toBe('none');
      expect(document.activeElement?.id).toBe('btn-delete-model');
      expect(el('settings-modal').classList.contains('open')).toBe(true);
      key('Escape');
      expect(el('settings-modal').classList.contains('open')).toBe(false);
    });

    it('still closes the settings with Escape while a model is being deleted', async () => {
      let finish = () => {};
      mockDeleteModelCache.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)));
      click('btn-settings-open');
      click('btn-delete-model');
      click('btn-confirm-delete-yes');
      await settle(10);
      key('Escape');
      expect(el('settings-modal').classList.contains('open')).toBe(false);
      finish();
      await settle(10);
    });

    it('tells screen readers which move is selected when the user steps from the panel', () => {
      const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      el('sr-announcer').textContent = '';
      push(nextMove());
      expect(text('sr-announcer')).toBe('');
      focus.mockReturnValue(true);
      push(tabResponse);
      expect(text('sr-announcer')).toBe('2... Nc6');
      focus.mockRestore();
      // The settings dialog makes the rest of the panel inert, so the announcer must be outside it
      expect(el('sr-announcer').closest('#app-shell')).toBeNull();
    });
  });

  describe('first run without a model (v1.1.2)', () => {
    beforeEach(() => {
      const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
      const FEN_AFTER = 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
      vi.mocked(resolveMoveContext).mockImplementation((_moves, _ply, san) => ({
        fenBefore: FEN,
        fenAfter: FEN_AFTER,
        moveSan: san || 'Nc6',
        moveUci: san === 'Bb5' ? 'f1b5' : 'b8c6',
      }));
      mockGenerate.mockResolvedValue({ text: 'Moving the knight develops a piece.' });
      push({ ...tabResponse });
    });

    const text = (id: string) => document.getElementById(id)!.textContent!.trim();
    const click = (id: string) => (document.getElementById(id) as HTMLButtonElement).click();
    const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const push = (payload: any) => {
      for (const fn of messageListeners) fn({ type: 'PAGE_STATE_UPDATE', payload });
    };
    const liveGame = () => ({
      url: 'https://lichess.org/abcdefgh',
      pageType: 'game',
      gameId: 'abcdefgh',
      isAllowed: false,
      lockReason: 'Second is off during live games. Open the game after it ends.',
      timestamp: Date.now(),
    });
    const startDownload = () => {
      const ctl: { progress: (p: any) => void; resolve: () => void } = { progress: () => {}, resolve: () => {} };
      mockLoadModel.mockImplementationOnce(
        (onProgress: any) =>
          new Promise<void>((resolve) => {
            ctl.progress = onProgress;
            ctl.resolve = resolve;
          })
      );
      click('btn-download-model');
      return ctl;
    };

    it('offers the model at once, and keeps the text from code while it downloads', async () => {
      await settle(600);
      const banner = document.getElementById('model-banner')!;
      expect(banner.style.display).toBe('flex');
      expect(text('model-banner')).toContain('Lichess Cloud Eval');
      expect(text('output-text')).toMatch(/Explain .* with E/);
      const verdict = text('selected-move-verdict');
      expect(verdict).not.toBe('');

      click('btn-explain-move');
      await settle(30);
      expect(banner.style.display).toBe('flex');
      expect(text('selected-move-verdict')).toBe(verdict);
      expect(text('output-text')).toBe(CODE_TEXT);

      startDownload();
      await settle(10);
      expect(text('output-text')).toBe(CODE_TEXT);
      expect(text('status-indicator')).toBe('Downloading');

      // A newly selected move is evaluated while the download is running
      mockStockfishEvaluate.mockClear();
      push({ ...tabResponse, moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'], selectedMoveSan: 'Bb5', activePly: 5 });
      await settle(600);
      expect(mockStockfishEvaluate).toHaveBeenCalled();
      expect(text('output-text')).toContain('Explain 3. Bb5 with E');
      expect(mockGenerate).not.toHaveBeenCalled();
    });

    it('explains moves from code while the model downloads', async () => {
      await settle(600);
      startDownload();
      await settle(10);
      expect((document.getElementById('btn-explain-move') as HTMLButtonElement).disabled).toBe(false);
      click('btn-explain-move');
      await settle(30);
      expect(text('output-text')).toBe(CODE_TEXT);
      expect(text('status-indicator')).toBe('Downloading');
      expect((document.getElementById('btn-more-detail') as HTMLButtonElement).disabled).toBe(false);
      expect(mockGenerate).not.toHaveBeenCalled();
    });

    it('hides engine results on a live game, also during the download', async () => {
      await settle(600);
      const dl = startDownload();
      await settle(10);
      push(liveGame());
      dl.progress({ phase: 'downloading', percent: 10, loadedBytes: 10, totalBytes: 100, message: '' });
      await settle(600);
      expect(document.getElementById('app-shell')!.classList.contains('is-locked')).toBe(true);
      expect(text('status-indicator')).toBe('Locked');
      expect(document.getElementById('engine-intel-strip')!.style.display).toBe('none');
      expect(text('output-text')).not.toContain('Stockfish');
      expect(text('selected-move-verdict')).toBe('');
      dl.resolve();
      await settle(10);
      expect(text('status-indicator')).toBe('Locked');
      expect(mockGenerate).not.toHaveBeenCalled();
    });

    it('shows one consistent progress value, and names the start step', async () => {
      const dl = startDownload();
      await settle(10);
      const MB = 1048576;
      dl.progress({
        phase: 'downloading', percent: 28, loadedBytes: 148 * MB, totalBytes: 510 * MB,
        message: 'Downloading model weights: 28% (148.0 / 510.0 MB)', bytesPerSec: 15 * MB, etaSeconds: 23,
      });
      expect(text('status-indicator')).toBe('Downloading');
      expect(text('model-banner').match(/29%/g)).toHaveLength(1);
      expect(text('model-banner')).not.toContain('28%');
      expect(text('download-progress-meta')).toBe('15.0 MB/s · about 25 s left');

      dl.progress({ phase: 'loading', percent: 95, loadedBytes: 0, totalBytes: 0, message: 'Initializing' });
      expect(text('status-indicator')).toBe('Starting model');
      expect(document.getElementById('download-progress-track')!.getAttribute('aria-valuenow')).toBe('100');
      dl.resolve();
      await settle(10);
    });

    it('runs the explanation the user asked for once the download finishes', async () => {
      click('btn-explain-move');
      await settle(30);
      const dl = startDownload();
      await settle(10);
      mockIsModelLoaded.mockReturnValue(true);
      dl.resolve();
      await settle(60);
      expect(mockGenerate).toHaveBeenCalledTimes(1);
      expect(text('sr-announcer')).toContain('Moving the knight');
    });

    it('does not start an explanation the user did not ask for', async () => {
      const dl = startDownload();
      await settle(10);
      mockIsModelLoaded.mockReturnValue(true);
      dl.resolve();
      await settle(60);
      expect(mockGenerate).not.toHaveBeenCalled();
      expect(text('status-indicator')).toBe('Ready');
    });

    it('keeps keyboard focus on a usable control when the download starts and stops', async () => {
      let reject: (e: Error) => void = () => {};
      mockLoadModel.mockImplementationOnce(() => new Promise<void>((_r, rej) => (reject = rej)));
      document.getElementById('btn-download-model')!.focus();
      click('btn-download-model');
      await settle(10);
      expect(document.activeElement?.id).toBe('model-banner');
      reject(new Error('Model loading aborted'));
      await settle(10);
      expect(document.activeElement?.id).toBe('btn-download-model');
      expect(text('download-progress-text')).toBe('Download cancelled.');
    });

    it('uses a neutral card, not the fair-play lock, on pages without a game', () => {
      push({ url: 'https://lichess.org/', pageType: 'other', isAllowed: false, timestamp: Date.now() });
      expect(document.getElementById('lock-banner')!.classList.contains('is-neutral')).toBe(true);
      expect(text('status-indicator')).toBe('Off');
      push(liveGame());
      expect(document.getElementById('lock-banner')!.classList.contains('is-neutral')).toBe(false);
      expect(text('lock-banner-title')).toBe('Fair-Play Lock');
      expect(text('status-indicator')).toBe('Locked');
    });

    it('keeps the commentary area out of the live regions', () => {
      expect(document.getElementById('output-text')!.closest('[aria-live], [role="status"]')).toBeNull();
      expect(document.getElementById('sr-announcer')!.getAttribute('aria-live')).toBe('polite');
    });
  });
});
