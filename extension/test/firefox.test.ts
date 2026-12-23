import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error build script without types
import { toFirefoxManifest, useStaticWllamaWorkers, wllamaWorkerFiles } from '../firefox.js';
import { handleBackgroundCommand } from '../src/background.js';
import {
  browserName,
  formatFriendlyError,
  privateModeName,
  hasPanelPerWindow,
  PENDING_EXPLAIN_COMMAND_KEY,
  relaxedSimdMessage,
} from '../src/runtime/platform.js';

const FIREFOX_LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0';
const CHROME_LINUX_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WLLAMA_DIR = 'node_modules/@wllama/wllama';

const chromiumManifest = JSON.parse(readFileSync('manifest.json', 'utf8'));

describe('Firefox manifest', () => {
  it('replaces the Chromium side panel with a sidebar and an event page', () => {
    const manifest = toFirefoxManifest(chromiumManifest);

    expect(manifest.sidebar_action).toMatchObject({
      default_panel: 'sidepanel.html',
      open_at_install: false,
    });
    expect(manifest.background).toEqual({ scripts: ['background.js'], type: 'module' });
    expect(manifest.permissions).not.toContain('sidePanel');
    expect(manifest.commands._execute_sidebar_action).toEqual({
      ...chromiumManifest.commands._execute_action,
      description: 'Open Second sidebar',
      suggested_key: { default: 'Alt+Shift+J' },
    });
    expect(manifest.commands['explain-move']).toEqual({
      ...chromiumManifest.commands['explain-move'],
      suggested_key: { default: 'Alt+Shift+Q' },
    });
    for (const key of [
      'side_panel',
      'minimum_chrome_version',
      'cross_origin_opener_policy',
      'cross_origin_embedder_policy',
    ]) {
      expect(manifest).not.toHaveProperty(key);
    }
    expect(manifest.commands).not.toHaveProperty('_execute_action');
  });

  it('keeps everything else, and does not change its input', () => {
    const before = structuredClone(chromiumManifest);
    const manifest = toFirefoxManifest(chromiumManifest);

    for (const key of ['description', 'version', 'content_scripts', 'content_security_policy', 'action']) {
      expect(manifest[key]).toEqual(chromiumManifest[key]);
    }
    expect(chromiumManifest).toEqual(before);
  });

  it('asks for optional hosts at install', () => {
    const manifest = toFirefoxManifest({
      ...chromiumManifest,
      host_permissions: ['https://lichess.org/*'],
      optional_host_permissions: ['https://www.chess.com/*'],
    });

    expect(manifest.host_permissions).toEqual(['https://lichess.org/*', 'https://www.chess.com/*']);
    expect(manifest).not.toHaveProperty('optional_host_permissions');
  });

  it('has the ID, minimum version and data declaration that addons.mozilla.org needs', () => {
    const { gecko } = toFirefoxManifest(chromiumManifest).browser_specific_settings;

    expect(gecko.id).toMatch(/^[a-z0-9-._]+@[a-z0-9-._]+$/);
    expect(parseInt(gecko.strict_min_version, 10)).toBeGreaterThanOrEqual(153);
    expect(gecko.data_collection_permissions).toEqual({ required: ['websiteContent'] });
  });
});

describe('wllama workers for Firefox', () => {
  it('starts both workers from packaged files instead of blob: URLs', async () => {
    const code = useStaticWllamaWorkers(readFileSync(`${WLLAMA_DIR}/esm/index.js`, 'utf8'));
    const files = await wllamaWorkerFiles(WLLAMA_DIR);

    expect(code).not.toMatch(/= createWorker\(/);
    for (const [file, source] of Object.entries(files) as [string, string][]) {
      expect(code).toContain(`new Worker('/${file}`);
      expect(() => new Function(source)).not.toThrow();
    }
  });

  it('fails the build when a wllama update changes the code it replaces', () => {
    expect(() => useStaticWllamaWorkers('something else')).toThrow('wllama changed');
  });
});

describe('browser names in messages', () => {
  const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Safari/537.36';
  it.each([
    [chrome, 'Chrome', /Edge|Firefox/],
    [`${chrome} Edg/159.0.0.0`, 'Edge', /Chrome|Firefox/],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0', 'Firefox', /Chrome|Edge/],
  ])('names only the browser in use: %s', (userAgent, name, others) => {
    expect(browserName({ userAgent })).toBe(name);
    expect(relaxedSimdMessage({ userAgent })).toContain(`Update ${name}`);
    expect(relaxedSimdMessage({ userAgent })).not.toMatch(others);
  });
});

describe('Firefox sidebar', () => {
  const origChrome = (globalThis as any).chrome;

  function stubUserAgent(ua: string): void {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  }

  afterEach(() => {
    (globalThis as any).chrome = origChrome;
    vi.restoreAllMocks();
  });

  it('opens on the explain shortcut in the same tick, and queues the command for a closed panel', async () => {
    stubUserAgent(FIREFOX_LINUX_UA);
    const open = vi.fn(async () => {});
    const set = vi.fn(async (_items: Record<string, unknown>) => {});
    (globalThis as any).chrome = {
      sidebarAction: { open },
      runtime: { sendMessage: vi.fn(() => Promise.reject(new Error('Receiving end does not exist'))) },
      storage: { session: { set } },
    };

    handleBackgroundCommand('explain-move', { id: 42, windowId: 7 } as chrome.tabs.Tab);
    expect(open).toHaveBeenCalledTimes(1);

    await new Promise((r) => setTimeout(r, 10));
    expect(set.mock.calls[0]?.[0]?.[PENDING_EXPLAIN_COMMAND_KEY]).toMatchObject({
      tabId: 42,
      windowId: 7,
      commandId: expect.any(String),
    });
  });

  it('toggles on the toolbar button', async () => {
    const toggle = vi.fn(async () => {});
    const onClicked = { addListener: vi.fn() };
    (globalThis as any).chrome = { sidebarAction: { toggle }, action: { onClicked } };
    vi.resetModules();
    await import('../src/background.js');

    onClicked.addListener.mock.calls[0][0]({ id: 1, windowId: 2 });
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('has one panel per window on every system, unlike Chrome on Linux', () => {
    expect(hasPanelPerWindow({ userAgent: FIREFOX_LINUX_UA })).toBe(true);
    expect(hasPanelPerWindow({ userAgent: CHROME_LINUX_UA })).toBe(false);
  });

  it.each([
    [FIREFOX_LINUX_UA, 'private browsing'],
    [CHROME_LINUX_UA, 'Incognito'],
    [`${CHROME_LINUX_UA} Edg/159.0.0.0`, 'InPrivate'],
  ])('uses the word of the browser for a private window: %s', (userAgent, name) => {
    expect(privateModeName({ userAgent })).toBe(name);
  });

  it('does not name Chrome or Edge in error messages', () => {
    stubUserAgent(FIREFOX_LINUX_UA);
    for (const raw of ['QuotaExceededError', 'CompileError: relaxed simd']) {
      expect(formatFriendlyError(raw, 'load').message).not.toMatch(/Chrome|Edge|Incognito/);
    }
  });
});
