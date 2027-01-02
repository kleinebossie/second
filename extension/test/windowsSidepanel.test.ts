// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { PENDING_EXPLAIN_COMMAND_KEY } from '../src/runtime/platform.js';
import { MODEL_URL } from '../src/runtime/modelShards.js';

async function opfsKeyForUrl(url: string): Promise<string> {
  const hashBuf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(url));
  const hashHex = Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${hashHex}_${url.split('/').pop()}`;
}

const {
  mockIsModelLoaded,
  mockIsModelCached,
  mockLoadModel,
  mockSetWebGpuEnabled,
  mockSetWebGpuFallbackCallback,
  mockGetRuntimeInfo,
  mockGenerate,
  mockDeleteModelCache,
  mockCheckHardware,
  mockLoadSettings,
  mockSaveSettings,
  mockSetConstrainedMemory,
} = vi.hoisted(() => ({
  mockIsModelLoaded: vi.fn(() => false),
  mockIsModelCached: vi.fn(async () => false),
  mockLoadModel: vi.fn(async () => {}),
  mockSetWebGpuEnabled: vi.fn(),
  mockSetWebGpuFallbackCallback: vi.fn(),
  mockGetRuntimeInfo: vi.fn((): { backend: 'webgpu' | 'cpu'; threads: number; loaded: boolean } => ({
    backend: 'webgpu',
    threads: 4,
    loaded: false,
  })),
  mockGenerate: vi.fn(async () => ({
    text: 'Control the center with e4.',
    metrics: { tokens: 6, tokensPerSec: 20, ttftMs: 50, totalMs: 300, backend: 'cpu' as const },
  })),
  mockDeleteModelCache: vi.fn(async () => {}),
  mockCheckHardware: vi.fn(async (): Promise<any> => ({
    webAssemblySupported: true,
    webGpuSupported: true,
    relaxedSimdSupported: true,
    jspiSupported: true,
    adapterInfo: 'nvidia ampere',
    isWeakDevice: false,
    isWindows: true,
  })),
  mockLoadSettings: vi.fn(async (): Promise<any> => ({
    level: 'club',
    cloudEval: true,
    autoExplain: false,
    showBoardArrows: true,
  })),
  mockSaveSettings: vi.fn(async (partial: any) => ({
    level: 'club',
    cloudEval: true,
    autoExplain: false,
    showBoardArrows: true,
    ...partial,
  })),
  mockSetConstrainedMemory: vi.fn(),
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
  probeModelCachedInOpfs: vi.fn(async () => null),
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
    setWebGpuEnabled = mockSetWebGpuEnabled;
    setWebGpuFallbackCallback = mockSetWebGpuFallbackCallback;
    getRuntimeInfo = mockGetRuntimeInfo;
    generate = mockGenerate;
    stop = vi.fn();
    deleteModelCache = mockDeleteModelCache;
    static checkHardware = mockCheckHardware;
  },
}));

vi.mock('../src/engine/stockfish.js', () => ({
  StockfishEngine: class {
    init = vi.fn(async () => {});
    setConstrainedMemory = mockSetConstrainedMemory;
    evaluate = vi.fn(async (fen: string) => ({
      fen,
      depth: 16,
      pvs: [{ moves: ['b8c6'], score: { type: 'cp', value: 20 } }],
    }));
    evaluateAux = vi.fn(async (fen: string) => ({
      fen,
      depth: 16,
      pvs: [{ moves: ['b8c6'], score: { type: 'cp', value: 20 } }],
    }));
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
    cloudEval: true,
    autoExplain: false,
    showBoardArrows: true,
  },
  loadSettings: () => mockLoadSettings(),
  saveSettings: (p: any) => mockSaveSettings(p),
}));

vi.mock('../src/storage/ratings.js', () => ({
  saveRating: vi.fn(async () => {}),
  deleteRating: vi.fn(async () => {}),
  getRatings: vi.fn(async () => []),
  exportRatingsAsJsonBlob: vi.fn(async () => new Blob(['[{"id":"1"}]'], { type: 'application/json' })),
}));

vi.mock('../src/core/promptBuilder.js', () => ({
  buildPromptForInference: vi.fn(() => ({
    prompt: '<|im_start|>user\nMock prompt<|im_end|>',
    userMessage: 'Mock user message',
    systemMessage: 'Mock system message',
  })),
  classifyVerdict: vi.fn(() => 'Good'),
}));

vi.mock('../src/core/moveResolution.js', () => ({
  resolveMoveContext: vi.fn(() => ({
    fenBefore: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    fenAfter: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
    moveSan: 'e5',
    moveUci: 'e7e5',
  })),
}));

import { clearExplanationCache } from '../src/storage/explanationCache.js';
import { initSidepanel } from '../src/sidepanel/main.js';
import { CODE_TEXT } from './helpers/plainTexts.js';

const sidepanelHtml = fs.readFileSync(path.resolve(__dirname, '../sidepanel.html'), 'utf-8');
const WIN64_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Regenerate works again when the whole run is over, also the saving. */
async function explainAndWait(): Promise<void> {
  document.getElementById('btn-explain-move')!.click();
  await vi.waitFor(() => expect((document.getElementById('btn-regenerate') as HTMLButtonElement).disabled).toBe(false));
}

/** Long enough for the panel on a busy computer. */
const SETTLE_MS = 200;

describe('Windows Sidepanel Usability Integration', () => {
  let onActivatedListeners: Array<(info: any) => void> = [];
  let onFocusChangedListeners: Array<(windowId: number) => void> = [];
  let messageListeners: Array<(msg: any, sender?: any, sendResponse?: any) => void> = [];
  let storageChangedListeners: Array<(changes: Record<string, any>, areaName: string) => void> = [];
  let sessionStore: Record<string, any> = {};
  let origUaDesc: PropertyDescriptor | undefined;
  let origStorageDesc: PropertyDescriptor | undefined;

  beforeEach(async () => {
    await clearExplanationCache();
    vi.clearAllMocks();
    onActivatedListeners = [];
    onFocusChangedListeners = [];
    messageListeners = [];
    storageChangedListeners = [];
    sessionStore = {};
    mockIsModelLoaded.mockReturnValue(false);
    mockGetRuntimeInfo.mockReturnValue({
      backend: 'webgpu',
      threads: 4,
      loaded: false,
    });
    mockCheckHardware.mockResolvedValue({
      webAssemblySupported: true,
      webGpuSupported: true,
      relaxedSimdSupported: true,
      jspiSupported: true,
      adapterInfo: 'nvidia ampere',
      isWeakDevice: false,
      isWindows: true,
    });
    mockLoadSettings.mockResolvedValue({
      level: 'club',
      cloudEval: true,
      autoExplain: false,
      showBoardArrows: true,
    });

    document.documentElement.innerHTML = sidepanelHtml;
    origUaDesc = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
    origStorageDesc = Object.getOwnPropertyDescriptor(navigator, 'storage');

    Object.defineProperty(navigator, 'userAgent', {
      value: WIN64_CHROME_UA,
      configurable: true,
    });
    Object.defineProperty(navigator, 'storage', {
      value: {
        estimate: vi.fn(async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 })),
        persisted: vi.fn(async () => false),
        persist: vi.fn(async () => true),
      },
      configurable: true,
    });

    (globalThis as any).chrome = {
      windows: {
        getCurrent: vi.fn((cb: (win: any) => void) => cb({ id: 100 })),
        onFocusChanged: {
          addListener: vi.fn((fn: any) => onFocusChangedListeners.push(fn)),
        },
      },
      storage: {
        onChanged: {
          addListener: vi.fn((fn: any) => storageChangedListeners.push(fn)),
        },
        session: {
          get: vi.fn(async (keys: string[]) => {
            const out: Record<string, any> = {};
            for (const k of keys) {
              if (k in sessionStore) out[k] = sessionStore[k];
            }
            return out;
          }),
          remove: vi.fn(async (keys: string[]) => {
            for (const k of keys) delete sessionStore[k];
          }),
        },
      },
      tabs: {
        query: vi.fn((q: any, cb?: (tabs: any[]) => void) => {
          const tabs = [{ id: 10, windowId: q?.windowId ?? 100, active: true, url: 'https://lichess.org/analysis' }];
          if (cb) {
            cb(tabs);
            return;
          }
          return Promise.resolve(tabs);
        }),
        sendMessage: vi.fn((_tabId: number, _msg: any, cb?: (r: any) => void) => {
          const resp = {
            url: 'https://lichess.org/analysis',
            pageType: 'analysis',
            isAllowed: true,
            moves: ['e4', 'e5'],
            selectedMoveSan: 'e5',
            activePly: 2,
            timestamp: Date.now(),
          };
          if (cb) {
            cb(resp);
            return;
          }
          return Promise.resolve(resp);
        }),
        onActivated: {
          addListener: vi.fn((fn: any) => onActivatedListeners.push(fn)),
        },
        onUpdated: { addListener: vi.fn() },
      },
      runtime: {
        lastError: undefined,
        onMessage: {
          addListener: vi.fn((fn: any) => messageListeners.push(fn)),
        },
        sendMessage: vi.fn((_msg: any, cb?: any) => cb?.()),
      },
    };
  });

  afterEach(() => {
    if (origUaDesc) Object.defineProperty(navigator, 'userAgent', origUaDesc);
    if (origStorageDesc) Object.defineProperty(navigator, 'storage', origStorageDesc);
    delete document.documentElement.dataset.platform;
    vi.restoreAllMocks();
  });

  it('pins tab queries to currentWindowId, isolates other Windows windows, and throttles noisy Alt-Tab focus events', async () => {
    await initSidepanel();

    expect(document.documentElement.dataset.platform).toBe('windows');
    const webGpuRow = document.getElementById('setting-webgpu-row') as HTMLElement;
    expect(webGpuRow.style.display).toBe('flex');

    const queryMock = (globalThis as any).chrome.tabs.query as ReturnType<typeof vi.fn>;
    expect(queryMock).toHaveBeenCalledWith({ active: true, windowId: 100 }, expect.any(Function));
    const queriesBefore = queryMock.mock.calls.length;

    // Tab switch in another Windows monitor/window (windowId 999) is ignored
    for (const listener of onActivatedListeners) {
      listener({ tabId: 99, windowId: 999 });
    }
    expect(queryMock.mock.calls.length).toBe(queriesBefore);

    // Immediate Alt-Tab focus back to window 100 does not spam redundant queries when state is fresh
    for (const listener of onFocusChangedListeners) {
      listener(100);
    }
    expect(queryMock.mock.calls.length).toBe(queriesBefore);

    // COMMAND_EXPLAIN_MOVE from another window is silently ignored (does NOT call sendResponse
    // with { ack: false } so the real target window in dual-open multi-window Chrome can ack!)
    const cmdResp = vi.fn();
    for (const listener of messageListeners) {
      listener({ type: 'COMMAND_EXPLAIN_MOVE', tabId: 10, windowId: 999 }, undefined, cmdResp);
    }
    expect(cmdResp).not.toHaveBeenCalled();

    // Matching windowId + tabId DOES call sendResponse({ ack: true })
    const matchResp = vi.fn();
    for (const listener of messageListeners) {
      listener({ type: 'COMMAND_EXPLAIN_MOVE', tabId: 10, windowId: 100 }, undefined, matchResp);
    }
    expect(matchResp).toHaveBeenCalledWith({ ack: true });
  });

  it('never starts the model on Relaxed-SIMD disabled (Edge Enhanced Security), but still shows the text from code', async () => {
    mockCheckHardware.mockResolvedValue({
      webAssemblySupported: true,
      webGpuSupported: false,
      relaxedSimdSupported: false,
      jspiSupported: true,
      isWeakDevice: false,
      isWindows: true,
    });
    mockIsModelCached.mockResolvedValue(true);

    await initSidepanel();

    const btnDownload = document.getElementById('btn-download-model') as HTMLButtonElement;
    expect(btnDownload.disabled).toBe(true);
    expect(document.getElementById('model-banner-device-text')!.textContent).toMatch(/Relaxed SIMD/i);
    // Warmup must NOT attempt to load WASM when Relaxed SIMD is blocked
    expect(mockLoadModel).not.toHaveBeenCalled();

    const output = document.getElementById('output-text')!;
    await explainAndWait();
    expect(output.textContent).toBe(CODE_TEXT);

    // A new text needs the model, so Regenerate says why there is none
    document.getElementById('btn-regenerate')!.click();
    await vi.waitFor(() => expect(output.textContent).toMatch(/Relaxed SIMD/i));
    expect(mockLoadModel).not.toHaveBeenCalled();
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('shows Resume download only for contiguous resumable OPFS bytes and subtracts them from quota check', async () => {
    const key = await opfsKeyForUrl(MODEL_URL);
    const files: Record<string, { size: number; text?: string }> = {
      [key]: { size: 440 * 1024 * 1024 },
      [`__metadata____partial__${key}`]: {
        size: 128,
        text: JSON.stringify({
          originalURL: MODEL_URL,
          originalSize: 510 * 1024 * 1024,
          etag: '"strong-etag"',
          contiguous: 400 * 1024 * 1024,
        }),
      },
    };
    Object.defineProperty(navigator, 'storage', {
      value: {
        estimate: vi.fn(async () => ({ quota: 200 * 1024 * 1024, usage: 0 })),
        getDirectory: async () => ({
          getDirectoryHandle: async () => ({
            getFileHandle: async (name: string) => {
              const entry = files[name];
              if (!entry) throw new Error('NotFoundError');
              return {
                getFile: async () => ({
                  size: entry.size,
                  text: async () => entry.text ?? '',
                }),
              };
            },
          }),
        }),
      },
      configurable: true,
    });

    await initSidepanel();

    const btnDownload = document.getElementById('btn-download-model') as HTMLButtonElement;
    expect(btnDownload.textContent).toMatch(/Resume download/i);
    // 200 MB free is too little for the whole model, but enough for the part that is missing
    btnDownload.click();
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    expect(mockLoadModel).toHaveBeenCalledWith(expect.any(Function), {
      forceReload: true,
      savedBytes: 400 * 1024 * 1024,
    });
  });

  it('clears Low storage error state when retrying after freeing space', async () => {
    let availableQuota = 300 * 1024 * 1024;
    Object.defineProperty(navigator, 'storage', {
      value: {
        estimate: vi.fn(async () => ({ quota: availableQuota, usage: 0 })),
      },
      configurable: true,
    });

    await initSidepanel();

    const btnDownload = document.getElementById('btn-download-model') as HTMLButtonElement;
    btnDownload.click();
    await new Promise((r) => setTimeout(r, SETTLE_MS));

    const deviceNote = document.getElementById('model-banner-device-note') as HTMLElement;
    const statusText = document.getElementById('status-indicator') as HTMLElement;
    expect(deviceNote.classList.contains('is-error')).toBe(true);
    expect(statusText.textContent).toBe('Low storage');

    expect(deviceNote.textContent).toMatch(/Free disk space and retry\. Explanations also work without the model/);
    expect(mockLoadModel).not.toHaveBeenCalled();

    // Freeing disk space and retrying download clears any error note before download starts
    availableQuota = 5 * 1024 * 1024 * 1024;
    btnDownload.click();
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    expect(deviceNote.classList.contains('is-error')).toBe(false);
    expect(mockLoadModel).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ forceReload: true })
    );
  });

  it.each([
    ['Firefox on a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:162.0) Gecko/20100101 Firefox/162.0', 'flex'],
    ['Chrome on Linux', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'none'],
  ])('shows the WebGPU switch only where WebGPU can be used: %s', async (_name, value, display) => {
    Object.defineProperty(navigator, 'userAgent', { value, configurable: true });
    await initSidepanel();
    document.getElementById('btn-settings-open')!.click();
    expect(document.getElementById('setting-webgpu-row')!.style.display).toBe(display);
  });

  it('keeps the Windows WebGPU settings row visible during open modal session even when GPU probe is false', async () => {
    mockCheckHardware.mockResolvedValue({
      webAssemblySupported: true,
      webGpuSupported: false,
      relaxedSimdSupported: true,
      jspiSupported: true,
      isWeakDevice: false,
      isWindows: true,
    });
    mockLoadSettings.mockResolvedValue({
      level: 'club',
      cloudEval: true,
      autoExplain: false,
      showBoardArrows: true,
      webGpuEnabled: false,
      webGpuAutoDisabledReason: 'Previous crash',
    });

    await initSidepanel();
    const btnSettings = document.getElementById('btn-settings-open') as HTMLButtonElement;
    btnSettings.click();

    const row = document.getElementById('setting-webgpu-row') as HTMLElement;
    const toggle = document.getElementById('setting-webgpu') as HTMLInputElement;
    expect(row.style.display).toBe('flex');

    // Toggling ON must NOT make the row disappear under the user's cursor
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    expect(row.style.display).toBe('flex');
    expect(document.getElementById('setting-webgpu-sub')!.textContent).toMatch(/No compatible WebGPU adapter/i);
  });

  it('reloads a loaded model when toggling WebGPU in Settings and reports accurate fallback backend', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockGetRuntimeInfo.mockReturnValue({
      backend: 'cpu',
      threads: 6,
      loaded: true,
    });
    mockLoadSettings.mockResolvedValue({
      level: 'club',
      cloudEval: true,
      autoExplain: false,
      showBoardArrows: true,
      webGpuEnabled: false,
      webGpuAutoDisabledReason: 'D3D12 timeout',
      webGpuAutoDisabledAdapter: 'nvidia ampere',
    });

    await initSidepanel();

    // Re-enabling WebGPU triggers forceReload and surfaces CPU fallback message when GPU still fails
    const toggle = document.getElementById('setting-webgpu') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, SETTLE_MS));

    expect(mockSaveSettings).toHaveBeenCalledWith(expect.objectContaining({ webGpuEnabled: true }));
    expect(mockLoadModel).toHaveBeenCalledWith(undefined, {
      forceReload: true,
      knownCached: true,
    });
    expect(document.getElementById('settings-feedback')!.textContent).toMatch(/using CPU WASM/i);
    expect(document.getElementById('settings-model-backend')!.title).toMatch(/CPU WASM/);
    expect(document.getElementById('status-indicator')!.textContent).toBe('Ready');
  });

  it('re-enables WebGPU automatically when Windows GPU adapter changes after prior auto-disable', async () => {
    mockLoadSettings.mockResolvedValue({
      level: 'club',
      cloudEval: true,
      autoExplain: false,
      showBoardArrows: true,
      webGpuEnabled: false,
      webGpuAutoDisabledReason: 'Old driver crash',
      webGpuAutoDisabledAdapter: 'intel gen-9',
    });
    mockCheckHardware.mockResolvedValue({
      webAssemblySupported: true,
      webGpuSupported: true,
      relaxedSimdSupported: true,
      jspiSupported: true,
      adapterInfo: 'nvidia ada',
      isWeakDevice: false,
      isWindows: true,
    });

    await initSidepanel();
    const toggle = document.getElementById('setting-webgpu') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
  });

  it('waits for slow loadSettings() before executing cold-open pending explain-move command on Windows', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    let resolveSettings!: (s: any) => void;
    mockLoadSettings.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve;
        })
    );
    sessionStore[PENDING_EXPLAIN_COMMAND_KEY] = {
      tabId: 10,
      windowId: 100,
      createdAt: Date.now(),
    };

    const bootPromise = initSidepanel();
    // Give queryActiveTab() time to resolve while loadSettings() is still pending
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    expect(mockGenerate).not.toHaveBeenCalled();

    // Now the saved settings are there, and the waiting command runs
    resolveSettings({
      level: 'club',
      cloudEval: true,
      autoExplain: false,
      showBoardArrows: true,
      webGpuEnabled: false,
    });
    await bootPromise;
    await new Promise((r) => setTimeout(r, SETTLE_MS));

    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(PENDING_EXPLAIN_COMMAND_KEY in sessionStore).toBe(false);
  });

  it('consumes late session storage writes via storage.onChanged and does not stall when hardware probe throws', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockCheckHardware.mockRejectedValueOnce(new Error('GPU probe unavailable'));
    await initSidepanel();
    expect(mockGenerate).not.toHaveBeenCalled();

    // Background SW writes pending command slightly after sidepanel cold boot finished reading session storage
    const lateCmd = { tabId: 10, windowId: 100, commandId: 'cmd-1', createdAt: Date.now() };
    sessionStore[PENDING_EXPLAIN_COMMAND_KEY] = lateCmd;
    for (const fn of storageChangedListeners) {
      fn({ [PENDING_EXPLAIN_COMMAND_KEY]: { newValue: lateCmd } }, 'session');
    }
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    expect(mockGenerate).toHaveBeenCalledTimes(1);

    // Duplicate delivery of the exact same commandId must be deduplicated (never double-triggers)
    for (const fn of storageChangedListeners) {
      fn({ [PENDING_EXPLAIN_COMMAND_KEY]: { newValue: lateCmd } }, 'session');
    }
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });

  it('prevents double-click Download during slow Windows quota probe and preserves Resume UI after cancel', async () => {
    const key = await opfsKeyForUrl(MODEL_URL);
    const files: Record<string, { size: number; text?: string }> = {
      [key]: { size: 420 * 1024 * 1024 },
      [`__metadata____partial__${key}`]: {
        size: 128,
        text: JSON.stringify({ originalURL: MODEL_URL, originalSize: 510 * 1024 * 1024, etag: '"strong-etag"' }),
      },
    };
    let resolveEstimate!: (v: any) => void;
    let firstEstimate = true;
    Object.defineProperty(navigator, 'storage', {
      value: {
        estimate: vi.fn(() => {
          if (firstEstimate) {
            firstEstimate = false;
            return new Promise((resolve) => {
              resolveEstimate = resolve;
            });
          }
          return Promise.resolve({ quota: 5 * 1024 * 1024 * 1024, usage: 0 });
        }),
        getDirectory: async () => ({
          getDirectoryHandle: async () => ({
            getFileHandle: async (name: string) => {
              const entry = files[name];
              if (!entry) throw new Error('NotFoundError');
              return {
                getFile: async () => ({
                  size: entry.size,
                  text: async () => entry.text ?? '',
                }),
              };
            },
          }),
        }),
      },
      configurable: true,
    });

    mockLoadModel.mockRejectedValueOnce(new Error('Model loading aborted'));
    await initSidepanel();

    const btnDownload = document.getElementById('btn-download-model') as HTMLButtonElement;
    // Double-click while async quota probe is still in-flight
    btnDownload.click();
    btnDownload.click();
    await vi.waitFor(() => expect(firstEstimate).toBe(false));
    resolveEstimate({ quota: 5 * 1024 * 1024 * 1024, usage: 0 });
    await vi.waitFor(() => expect(mockLoadModel).toHaveBeenCalled());
    await vi.waitFor(() => expect(btnDownload.textContent).toMatch(/Resume download/i));

    // Only ONE loadModel call triggered, and after cancel OPFS is re-probed so "Resume download" stays visible!
    expect(mockLoadModel).toHaveBeenCalledTimes(1);
    expect(btnDownload.textContent).toMatch(/Resume download/i);
    expect(document.getElementById('model-banner-desc')!.textContent).toMatch(/already downloaded/i);
  });

  it('keeps the text from code when the browser runs out of memory, and says once what to do', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    mockGenerate.mockRejectedValue(new RangeError('Invalid typed array length: 1163217991'));
    await initSidepanel();
    const output = document.getElementById('output-text')!;
    const status = document.getElementById('status-indicator')!;
    const advice = 'The browser ran out of memory for the model. Close other tabs and try again. Explanations also work without the model.';

    await explainAndWait();
    expect(status.textContent).toBe('Ready');
    expect(Array.from(output.children, (part) => part.textContent)).toEqual([CODE_TEXT, advice]);
    expect(document.getElementById('sr-announcer')!.textContent).toContain(advice);
    expect(document.getElementById('model-banner')!.style.display).toBe('none');

    // The text was not saved, so the model gets another chance. The same problem is not told again.
    await explainAndWait();
    expect(mockGenerate).toHaveBeenCalledTimes(2);
    expect(output.textContent).toBe(CODE_TEXT);

    document.getElementById('btn-regenerate')!.click();
    await vi.waitFor(() => expect(output.textContent).toBe(`Could not finish explanation: ${advice}`));
    expect(status.textContent).toBe('Error');

    mockGenerate.mockResolvedValue({ text: 'Control the center with e4.', metrics: {} as any });
    await explainAndWait();
    expect(output.textContent).toBe('Control the center with e4.');
  });

  it('ignores IME composing keystrokes and keeps Export ratings Blob URL alive 60s on Windows', async () => {
    mockIsModelLoaded.mockReturnValue(true);
    await initSidepanel();

    // IME composing 'e' must NOT trigger Explain move
    const imeEvent = new KeyboardEvent('keydown', { key: 'e', bubbles: true });
    Object.defineProperty(imeEvent, 'isComposing', { value: true });
    document.dispatchEvent(imeEvent);
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    expect(mockGenerate).not.toHaveBeenCalled();

    // Export ratings uses 60_000ms revoke timer on Windows (stub anchor click to avoid jsdom navigation noise)
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:ratings');
    URL.revokeObjectURL = vi.fn();
    try {
      const btnExport = document.getElementById('btn-export-ratings') as HTMLButtonElement;
      btnExport.click();
      await new Promise((r) => setTimeout(r, SETTLE_MS));

      expect(anchorClickSpy).toHaveBeenCalled();
      expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === 60_000)).toBe(true);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('falls back to execCommand copy on Windows when clipboard.writeText fails due to focus', async () => {
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    mockIsModelLoaded.mockReturnValue(true);
    await initSidepanel();

    const btnExplain = document.getElementById('btn-explain-move') as HTMLButtonElement;
    btnExplain.click();
    await new Promise((r) => setTimeout(r, 50));

    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn(async () => {
          throw new Error('NotAllowedError: Document is not focused');
        }),
      },
      configurable: true,
    });
    const execCmd = vi.fn(() => true);
    (document as any).execCommand = execCmd;

    const btnCopy = document.getElementById('btn-copy-commentary') as HTMLButtonElement;
    expect(btnCopy.disabled).toBe(false);
    btnCopy.click();
    await new Promise((r) => setTimeout(r, SETTLE_MS));

    expect(execCmd).toHaveBeenCalledWith('copy');
    expect(btnCopy.getAttribute('aria-label')).toBe('Copied');
  });
});
