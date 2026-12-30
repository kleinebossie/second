// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { modelSizeText } from '../src/runtime/modelShards';

const {
  mockIsModelLoaded,
  mockGetCurrentModel,
  mockIsModelCached,
  mockLoadModel,
  mockAbortLoad,
  mockCancelDownload,
  mockSetWebGpuEnabled,
  mockSetWebGpuFallbackCallback,
  mockGetRuntimeInfo,
  mockGenerate,
  mockDeleteModelCache,
  mockCheckHardware,
  mockProbeModelCachedInOpfs,
  mockHasObsoleteModelFiles,
  mockRemoveObsoleteModelFiles,
  mockLoadSettings,
  mockSaveSettings,
  mockStockfishEvaluate,
} = vi.hoisted(() => ({
  mockIsModelLoaded: vi.fn(() => false),
  mockGetCurrentModel: vi.fn((): '2B' | '0.8B' | null => null),
  mockIsModelCached: vi.fn(async (_m?: string) => false),
  mockLoadModel: vi.fn(async (_m?: string, _cb?: any, _opts?: any) => {}),
  mockAbortLoad: vi.fn(),
  mockCancelDownload: vi.fn(),
  mockSetWebGpuEnabled: vi.fn(),
  mockSetWebGpuFallbackCallback: vi.fn(),
  mockGetRuntimeInfo: vi.fn((): { backend: 'webgpu' | 'cpu'; threads: number; modelKey: string; loaded: boolean } => ({
    backend: 'webgpu',
    threads: 4,
    modelKey: '',
    loaded: false,
  })),
  mockGenerate: vi.fn(async () => ({
    text: 'This move develops cleanly and keeps the position solid.',
    metrics: { tokens: 10, tokensPerSec: 20, ttftMs: 50, totalMs: 300, backend: 'webgpu' as const },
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
  mockProbeModelCachedInOpfs: vi.fn(async (_m?: string): Promise<boolean | null> => false),
  mockHasObsoleteModelFiles: vi.fn(async () => false),
  mockRemoveObsoleteModelFiles: vi.fn(async () => {}),
  mockLoadSettings: vi.fn(async (): Promise<any> => ({
    level: 'club',
    modelSize: '0.8B',
    modelSizeExplicit: true,
    cloudEval: false,
    autoExplain: false,
    showBoardArrows: true,
    webGpuEnabled: true,
  })),
  mockSaveSettings: vi.fn(async (partial: any) => ({
    level: 'club',
    modelSize: '0.8B',
    modelSizeExplicit: true,
    cloudEval: false,
    autoExplain: false,
    showBoardArrows: true,
    webGpuEnabled: true,
    ...partial,
  })),
  mockStockfishEvaluate: vi.fn(async (fen: string) => ({
    fen,
    depth: 16,
    pvs: [{ moves: ['e7e5'], score: { type: 'cp', value: 25 } }],
  })),
}));

vi.mock('../src/runtime/modelMetadata.js', () => ({
  checkHardwareCapabilities: mockCheckHardware,
  probeModelCachedInOpfs: mockProbeModelCachedInOpfs,
  hasObsoleteModelFiles: mockHasObsoleteModelFiles,
  removeObsoleteModelFiles: mockRemoveObsoleteModelFiles,
  removeUnfinishedModelFiles: vi.fn(async () => {}),
}));

vi.mock('../src/runtime/modelRunner.js', () => ({
  ModelRunner: class {
    isModelLoaded = mockIsModelLoaded;
    getCurrentModel = mockGetCurrentModel;
    isModelCached = mockIsModelCached;
    loadModel = mockLoadModel;
    abortLoad = mockAbortLoad;
    cancelDownload = mockCancelDownload;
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
    setConstrainedMemory = vi.fn();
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
    getCached = vi.fn(() => null);
    getEvaluation = vi.fn(async () => null);
    isInCooldown = vi.fn(() => false);
    isPositionNegativeCached = vi.fn(() => false);
  },
}));

vi.mock('../src/storage/settings.js', () => ({
  onSettingsSaved: vi.fn(),
  DEFAULT_SETTINGS: {
    level: 'club',
    modelSize: '0.8B',
    cloudEval: true,
    autoExplain: false,
    showBoardArrows: true,
  },
  loadSettings: mockLoadSettings,
  saveSettings: mockSaveSettings,
}));

vi.mock('../src/storage/ratings.js', () => ({
  getRatings: vi.fn(async () => []),
  saveRating: vi.fn(async () => {}),
  deleteRating: vi.fn(async () => {}),
  exportRatingsAsJsonBlob: vi.fn(async () => new Blob(['{}'])),
}));

vi.mock('../src/lock.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lock.js')>()),
  evaluatePageAccess: vi.fn(async () => ({ allowed: true, pageType: 'analysis' })),
}));

const html = fs.readFileSync(path.resolve(__dirname, '../sidepanel.html'), 'utf-8');

it('shows the real download sizes in the panel', () => {
  const sizes = html.match(/~[\d.]+ [MG]B/g) ?? [];
  expect(sizes.length).toBeGreaterThan(2);
  expect(new Set(sizes)).toEqual(new Set([modelSizeText('0.8B'), modelSizeText('2B')]));
});

function setupDomAndChrome(ua: string, initialPageState?: any) {
  document.documentElement.innerHTML = html;
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  const pageState = initialPageState ?? {
    url: 'https://lichess.org/analysis',
    pageType: 'analysis',
    isAllowed: true,
    moves: ['e4'],
    selectedMoveSan: 'e4',
    activePly: 1,
    timestamp: Date.now(),
  };
  (globalThis as any).chrome = {
    runtime: {
      lastError: undefined,
      onMessage: { addListener: vi.fn() },
      sendMessage: vi.fn(() => Promise.resolve()),
    },
    tabs: {
      query: vi.fn((_q: any, cb?: any) => {
        const tabs = [{ id: 1, windowId: 10, url: pageState.url, active: true }];
        if (cb) cb(tabs);
        return Promise.resolve(tabs);
      }),
      sendMessage: vi.fn((_tabId: number, _msg: any, cb?: any) => {
        if (cb) cb(pageState);
        return Promise.resolve(pageState);
      }),
      onActivated: { addListener: vi.fn() },
      onUpdated: { addListener: vi.fn() },
    },
    windows: {
      getCurrent: vi.fn((cb: any) => cb({ id: 10 })),
      onFocusChanged: { addListener: vi.fn() },
    },
    permissions: {
      contains: vi.fn(async () => true),
      onAdded: { addListener: vi.fn() },
      onRemoved: { addListener: vi.fn() },
    },
    storage: {
      session: { get: vi.fn(async () => ({})), remove: vi.fn(async () => {}) },
      onChanged: { addListener: vi.fn() },
    },
  };
}

const WIN_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const LINUX_FIREFOX_UA =
  'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0';

describe('Model download and settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckHardware.mockResolvedValue({
      webAssemblySupported: true,
      webGpuSupported: true,
      relaxedSimdSupported: true,
      jspiSupported: true,
      adapterInfo: 'nvidia ampere',
      isWeakDevice: false,
      isWindows: true,
    });
    mockIsModelLoaded.mockReturnValue(false);
    mockGetCurrentModel.mockReturnValue(null);
    mockIsModelCached.mockResolvedValue(false);
    mockProbeModelCachedInOpfs.mockResolvedValue(false);
    mockHasObsoleteModelFiles.mockResolvedValue(false);
    mockGetRuntimeInfo.mockReturnValue({ backend: 'webgpu', threads: 4, modelKey: '', loaded: false });
    mockLoadModel.mockImplementation(async () => {});
    mockGenerate.mockImplementation(async () => ({
      text: 'This move develops cleanly and keeps the position solid.',
      metrics: { tokens: 10, tokensPerSec: 20, ttftMs: 50, totalMs: 300, backend: 'webgpu' as const },
    }));
    mockStockfishEvaluate.mockImplementation(async (fen: string) => ({
      fen,
      depth: 16,
      pvs: [{ moves: ['e7e5'], score: { type: 'cp', value: 25 } }],
    }));
    let settingsState: any = {
      level: 'club',
      modelSize: '0.8B',
      modelSizeExplicit: true,
      cloudEval: false,
      autoExplain: false,
      showBoardArrows: true,
      webGpuEnabled: true,
    };
    mockLoadSettings.mockImplementation(async () => ({ ...settingsState }));
    mockSaveSettings.mockImplementation(async (partial: any) => {
      settingsState = { ...settingsState, ...partial };
      return { ...settingsState };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not download a model when WebGPU is switched', async () => {
    setupDomAndChrome(WIN_CHROME_UA);
    mockProbeModelCachedInOpfs.mockImplementation(async (m?: string) => m === '0.8B');
    mockIsModelLoaded.mockReturnValue(true);
    mockGetCurrentModel.mockReturnValue('0.8B');
    mockGetRuntimeInfo.mockReturnValue({ backend: 'webgpu', threads: 4, modelKey: '0.8B', loaded: true });

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    await initSidepanel();
    const { getModelRunner } = await import('../src/sidepanel/modelAccess.js');
    await getModelRunner();

    document.getElementById('btn-settings-open')!.click();
    const select = document.getElementById('setting-model') as HTMLSelectElement;
    select.value = '2B';
    select.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 40));

    mockLoadModel.mockClear();
    const webgpu = document.getElementById('setting-webgpu') as HTMLInputElement;
    webgpu.checked = false;
    webgpu.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 40));

    expect(mockLoadModel).not.toHaveBeenCalled();
  });

  it('does not call a model loaded or cached that is not', async () => {
    setupDomAndChrome(WIN_CHROME_UA);
    mockProbeModelCachedInOpfs.mockImplementation(async (m?: string) => m === '0.8B');
    mockIsModelLoaded.mockReturnValue(true);
    mockGetCurrentModel.mockReturnValue('0.8B');
    mockGetRuntimeInfo.mockReturnValue({ backend: 'webgpu', threads: 4, modelKey: '0.8B', loaded: true });

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    await initSidepanel();
    const { getModelRunner } = await import('../src/sidepanel/modelAccess.js');
    await getModelRunner();

    document.getElementById('btn-settings-open')!.click();
    const select = document.getElementById('setting-model') as HTMLSelectElement;
    select.value = '2B';
    select.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 40));

    expect(document.getElementById('settings-model-backend')!.textContent).toBe('Not downloaded');
  });

  it('shows a crash at the start of the model as an error', async () => {
    setupDomAndChrome(WIN_CHROME_UA);
    mockLoadModel.mockRejectedValueOnce(new Error('Aborted(OOM)'));

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    await initSidepanel();

    document.getElementById('btn-download-model')!.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(document.getElementById('model-banner-title')!.textContent).toBe('Download failed');
    expect(document.getElementById('download-progress-text')!.textContent).not.toBe('Download cancelled.');
    expect(document.getElementById('download-progress-row')!.getAttribute('role')).toBe('alert');
  });

  it('does not load a model again on every move after a crash', async () => {
    setupDomAndChrome(WIN_CHROME_UA);
    mockProbeModelCachedInOpfs.mockResolvedValue(true);
    mockLoadModel.mockRejectedValue(new Error('(ABORT)'));

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    const { updatePageState } = await import('../src/sidepanel/explain.js');
    await initSidepanel();
    await new Promise((r) => setTimeout(r, 40));
    expect(mockLoadModel).toHaveBeenCalledTimes(1);

    updatePageState({
      url: 'https://lichess.org/analysis',
      pageType: 'analysis',
      isAllowed: true,
      moves: ['e4', 'e5'],
      selectedMoveSan: 'e5',
      activePly: 2,
      timestamp: Date.now(),
    });
    await new Promise((r) => setTimeout(r, 40));

    expect(mockLoadModel).toHaveBeenCalledTimes(1);
  });

  it('keeps an evaluation error on screen while the model loads', async () => {
    setupDomAndChrome(WIN_CHROME_UA);
    mockProbeModelCachedInOpfs.mockResolvedValue(true);

    let emitProgress!: (p: any) => void;
    let resolveLoad!: () => void;
    mockLoadModel.mockImplementation((_m: any, cb?: any) => {
      if (cb) emitProgress = cb;
      return new Promise<void>((res) => {
        resolveLoad = res;
      });
    });

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    const { panel } = await import('../src/sidepanel/state.js');
    await initSidepanel();
    panel.warmupPromise = null;
    panel.warmupUnavailable = true;
    panel.isWarmingModel = false;

    mockStockfishEvaluate.mockRejectedValue(new Error('Stockfish worker crashed'));

    document.getElementById('btn-explain-move')!.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(document.getElementById('output-text')!.textContent).toContain('Stockfish worker crashed');

    emitProgress({ phase: 'loading', percent: 95, loadedBytes: 0, totalBytes: 0, message: 'Init...' });
    resolveLoad();
    await new Promise((r) => setTimeout(r, 40));

    expect(document.getElementById('output-text')!.textContent).not.toContain('Loading 0.8B');
    expect(document.getElementById('status-indicator')!.textContent).not.toBe('Loading 95%');
  });

  it('keeps Longer available after a WebGPU switch in Firefox', async () => {
    setupDomAndChrome(LINUX_FIREFOX_UA);
    mockCheckHardware.mockResolvedValue({
      webAssemblySupported: true,
      webGpuSupported: true,
      relaxedSimdSupported: true,
      jspiSupported: true,
      adapterInfo: 'amd rdna2',
      isWeakDevice: false,
    });
    mockProbeModelCachedInOpfs.mockResolvedValue(true);
    mockIsModelLoaded.mockReturnValue(true);
    mockGetCurrentModel.mockReturnValue('0.8B');
    mockGetRuntimeInfo.mockReturnValue({ backend: 'webgpu', threads: 1, modelKey: '0.8B', loaded: true });

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    await initSidepanel();

    // Wait for explain to finish (dynamic imports + evaluation + generate)
    const { runExplanation } = await import('../src/sidepanel/explain.js');
    await runExplanation('short');

    const btnMore = document.getElementById('btn-more-detail') as HTMLButtonElement;
    // Precondition: Longer button MUST be enabled after explanation completes
    expect(btnMore.disabled).toBe(false);

    // Open Settings and toggle WebGPU off (reloads runtime)
    document.getElementById('btn-settings-open')!.click();
    const webgpu = document.getElementById('setting-webgpu') as HTMLInputElement;
    webgpu.checked = false;
    webgpu.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 80));

    expect(btnMore.disabled).toBe(false);
  });

  it('says that the disk is full', async () => {
    setupDomAndChrome(LINUX_FIREFOX_UA);
    mockCheckHardware.mockResolvedValue({
      webAssemblySupported: true,
      webGpuSupported: false,
      relaxedSimdSupported: true,
      jspiSupported: true,
      isWeakDevice: false,
    });
    mockLoadModel.mockRejectedValueOnce(
      new DOMException('Cannot write past 209715200 bytes, the storage is full', 'QuotaExceededError')
    );

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    await initSidepanel();

    document.getElementById('btn-download-model')!.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(document.getElementById('download-progress-text')!.textContent).toMatch(
      /Not enough browser storage space on disk/i
    );
  });

  it('knows that a stopped start still has all files', async () => {
    setupDomAndChrome(WIN_CHROME_UA);
    let cachedNow = false;
    mockProbeModelCachedInOpfs.mockImplementation(async () => cachedNow);
    mockLoadModel.mockImplementation(async (_m: any, cb?: any) => {
      cachedNow = true;
      cb?.({ phase: 'loading', percent: 95, loadedBytes: 0, totalBytes: 0, message: 'Init...' });
      throw new Error('Model loading aborted');
    });

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    await initSidepanel();

    document.getElementById('btn-download-model')!.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(document.getElementById('status-indicator')!.textContent).not.toBe('No model');
    expect(document.getElementById('settings-model-backend')!.textContent).toBe('Downloaded');
  });

  it('drops the error of the other model after a switch', async () => {
    setupDomAndChrome(WIN_CHROME_UA);
    let settingsState: any = {
      level: 'club',
      modelSize: '2B',
      modelSizeExplicit: true,
      cloudEval: false,
      autoExplain: false,
      showBoardArrows: true,
      webGpuEnabled: true,
    };
    mockLoadSettings.mockImplementation(async () => ({ ...settingsState }));
    mockSaveSettings.mockImplementation(async (partial: any) => {
      settingsState = { ...settingsState, ...partial };
      return { ...settingsState };
    });
    mockLoadModel.mockRejectedValueOnce(new Error('Failed to fetch'));

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    await initSidepanel();

    document.getElementById('btn-download-model')!.click();
    await new Promise((r) => setTimeout(r, 60));
    // Precondition: Download error must be shown
    expect(document.getElementById('status-indicator')!.textContent).toBe('Download error');

    // Switch to 0.8B (not cached) in Settings
    const select = document.getElementById('setting-model') as HTMLSelectElement;
    select.value = '0.8B';
    select.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 60));

    expect(document.getElementById('status-indicator')!.textContent).toBe('Ready');
    expect(document.getElementById('model-banner')!.style.display).toBe('flex');
  });

  it('does not promise to replace a model that is gone', async () => {
    setupDomAndChrome(WIN_CHROME_UA);
    let oldFilesExist = true;
    mockHasObsoleteModelFiles.mockImplementation(async () => oldFilesExist);
    mockRemoveObsoleteModelFiles.mockImplementation(async () => {
      oldFilesExist = false;
    });
    mockLoadModel.mockRejectedValueOnce(new Error('Model loading aborted'));

    const { initSidepanel } = await import('../src/sidepanel/main.js');
    await initSidepanel();
    expect(document.getElementById('model-banner-desc')!.textContent).toContain('It replaces the old one');

    document.getElementById('btn-download-model')!.click();
    await new Promise((r) => setTimeout(r, 40));
    expect(oldFilesExist).toBe(false);

    expect(document.getElementById('model-banner-desc')!.textContent).not.toContain('It replaces the old one');
  });
});
