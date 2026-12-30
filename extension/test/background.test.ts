import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleBackgroundCommand } from '../src/background.js';
import { PENDING_EXPLAIN_COMMAND_KEY } from '../src/runtime/platform.js';

const WIN64_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UBUNTU_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function stubNavigator(ua: string, platform?: string): () => void {
  const origUa = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  const origUaData = Object.getOwnPropertyDescriptor(navigator, 'userAgentData');
  Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
  Object.defineProperty(navigator, 'userAgentData', {
    value: platform ? { platform } : undefined,
    configurable: true,
  });
  return () => {
    if (origUa) Object.defineProperty(navigator, 'userAgent', origUa);
    if (origUaData) Object.defineProperty(navigator, 'userAgentData', origUaData);
    else delete (navigator as any).userAgentData;
  };
}

describe('Background Service Worker Windows Command Handling', () => {
  const origChrome = (globalThis as any).chrome;

  afterEach(() => {
    (globalThis as any).chrome = origChrome;
    vi.restoreAllMocks();
  });

  it('synchronously opens sidePanel on Windows and queues pending command in session storage if panel is closed', async () => {
    const restore = stubNavigator(WIN64_CHROME_UA, 'Windows');
    const openMock = vi.fn(async () => {});
    const sessionSetMock = vi.fn(async (_items: Record<string, unknown>) => {});
    const sendMessageMock = vi.fn(() => Promise.reject(new Error('Receiving end does not exist')));

    (globalThis as any).chrome = {
      sidePanel: { open: openMock },
      runtime: { sendMessage: sendMessageMock },
      storage: { session: { set: sessionSetMock } },
    };

    try {
      handleBackgroundCommand('explain-move', { id: 42, windowId: 7 } as chrome.tabs.Tab);

      // Must be called synchronously inside user gesture
      expect(openMock).toHaveBeenCalledWith({ windowId: 7 });
      expect(sendMessageMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'COMMAND_EXPLAIN_MOVE',
          tabId: 42,
          windowId: 7,
          commandId: expect.any(String),
        })
      );

      await new Promise((r) => setTimeout(r, 10));
      expect(sessionSetMock).toHaveBeenCalledTimes(1);
      const saved = sessionSetMock.mock.calls[0]?.[0]?.[PENDING_EXPLAIN_COMMAND_KEY] as
        | { tabId?: number; windowId?: number; commandId?: string; createdAt?: number }
        | undefined;
      expect(saved).toMatchObject({ tabId: 42, windowId: 7 });
      expect(typeof saved?.commandId).toBe('string');
      expect(typeof saved?.createdAt).toBe('number');
    } finally {
      restore();
    }
  });

  it('queues pending command on Windows multi-window when another window panel answers { ack: false }', async () => {
    const restore = stubNavigator(WIN64_CHROME_UA, 'Windows');
    const openMock = vi.fn(async () => {});
    const sessionSetMock = vi.fn(async (_items: Record<string, unknown>) => {});
    // Window 1's open panel resolves with { ack: false } because message.windowId (7) !== window 1
    const sendMessageMock = vi.fn(async () => ({ ack: false }));

    (globalThis as any).chrome = {
      sidePanel: { open: openMock },
      runtime: { sendMessage: sendMessageMock },
      storage: { session: { set: sessionSetMock } },
    };

    try {
      handleBackgroundCommand('explain-move', { id: 42, windowId: 7 } as chrome.tabs.Tab);
      expect(openMock).toHaveBeenCalledWith({ windowId: 7 });

      await new Promise((r) => setTimeout(r, 10));
      expect(sessionSetMock).toHaveBeenCalledTimes(1);
      const saved = sessionSetMock.mock.calls[0]?.[0]?.[PENDING_EXPLAIN_COMMAND_KEY] as
        | { tabId?: number; windowId?: number }
        | undefined;
      expect(saved).toMatchObject({ tabId: 42, windowId: 7 });
    } finally {
      restore();
    }
  });

  it('re-registers setPanelBehavior on Windows cold service worker wake but not on Linux top-level import', async () => {
    const setPanelBehaviorMock = vi.fn(async () => {});
    (globalThis as any).chrome = {
      sidePanel: { setPanelBehavior: setPanelBehaviorMock },
      runtime: { onInstalled: { addListener: vi.fn() }, onStartup: { addListener: vi.fn() }, onMessage: { addListener: vi.fn() } },
      action: { onClicked: { addListener: vi.fn() } },
      commands: { onCommand: { addListener: vi.fn() } },
    };

    const restoreWin = stubNavigator(WIN64_CHROME_UA, 'Windows');
    try {
      vi.resetModules();
      await import('../src/background.js');
      expect(setPanelBehaviorMock).toHaveBeenCalledWith({ openPanelOnActionClick: true });
    } finally {
      restoreWin();
    }

    setPanelBehaviorMock.mockClear();
    const restoreLinux = stubNavigator(UBUNTU_CHROME_UA, 'Linux');
    try {
      vi.resetModules();
      await import('../src/background.js');
      expect(setPanelBehaviorMock).not.toHaveBeenCalled();
    } finally {
      restoreLinux();
    }
  });

  it('opens the panel of the window and keeps the command for it on Linux too', async () => {
    const restore = stubNavigator(UBUNTU_CHROME_UA, 'Linux');
    const openMock = vi.fn(async () => {});
    const sessionSetMock = vi.fn(async () => {});
    const sendMessageMock = vi.fn(() => Promise.reject(new Error('Receiving end does not exist')));

    (globalThis as any).chrome = {
      sidePanel: { open: openMock },
      runtime: { sendMessage: sendMessageMock },
      storage: { session: { set: sessionSetMock } },
    };

    try {
      handleBackgroundCommand('explain-move', { id: 42, windowId: 7 } as chrome.tabs.Tab);
      await new Promise((r) => setTimeout(r, 10));

      expect(openMock).toHaveBeenCalledWith({ windowId: 7 });
      expect(sessionSetMock).toHaveBeenCalledTimes(1);
      expect(sendMessageMock).toHaveBeenCalledWith({
        type: 'COMMAND_EXPLAIN_MOVE',
        tabId: 42,
        windowId: 7,
        commandId: expect.any(String),
      });
    } finally {
      restore();
    }
  });
});
