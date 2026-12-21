/**
 * Background Service Worker for Second Chrome Extension (Manifest V3).
 *
 * Responsibilities:
 * - Opens the side panel on extension icon click.
 * - Updates subtle per-tab action badges (`ready` / `locked` / `off`).
 * - Relays keyboard shortcut commands (`explain-move`) to the side panel.
 */

import type { ExtensionMessage, TabBadgeState } from './types.js';
import {
  isWindowsPlatform,
  PENDING_EXPLAIN_COMMAND_KEY,
  type PendingExplainCommand,
} from './runtime/platform.js';

function isWindowsServiceWorker(): boolean {
  return isWindowsPlatform();
}

function configureSidePanelBehavior(): void {
  if (
    typeof chrome !== 'undefined' &&
    chrome.sidePanel &&
    typeof chrome.sidePanel.setPanelBehavior === 'function'
  ) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
      console.error('Failed to set side panel behavior:', err);
    });
  }
}

function applyTabBadge(tabId: number | undefined, state: TabBadgeState): void {
  if (typeof tabId !== 'number') return;
  if (typeof chrome === 'undefined' || !chrome.action || typeof chrome.action.setBadgeText !== 'function') {
    return;
  }

  const target = { tabId };

  if (state === 'ready') {
    void chrome.action.setBadgeText({ ...target, text: '●' }).catch(() => {});
    void chrome.action.setBadgeBackgroundColor?.({ ...target, color: '#10b981' }).catch(() => {});
    void chrome.action.setBadgeTextColor?.({ ...target, color: '#ffffff' }).catch(() => {});
  } else if (state === 'locked') {
    void chrome.action.setBadgeText({ ...target, text: '•' }).catch(() => {});
    void chrome.action.setBadgeBackgroundColor?.({ ...target, color: '#d97706' }).catch(() => {});
    void chrome.action.setBadgeTextColor?.({ ...target, color: '#ffffff' }).catch(() => {});
  } else {
    void chrome.action.setBadgeText({ ...target, text: '' }).catch(() => {});
  }
}

export function handleBackgroundCommand(command: string, tab?: chrome.tabs.Tab): void {
  if (command !== 'explain-move') return;

  const isWindows = isWindowsServiceWorker();
  // On Windows, detect OS synchronously so cold-waking SWs preserve the user-gesture token
  // required by chrome.sidePanel.open(), letting the shortcut work even if the panel was closed.
  if (
    isWindows &&
    typeof chrome !== 'undefined' &&
    chrome.sidePanel &&
    typeof chrome.sidePanel.open === 'function' &&
    tab?.windowId !== undefined
  ) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {
      // Already open or unavailable; continue relaying the command.
    });
  }

  const commandId = isWindows
    ? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    : undefined;
  const msg: ExtensionMessage = {
    type: 'COMMAND_EXPLAIN_MOVE',
    tabId: typeof tab?.id === 'number' ? tab.id : undefined,
    windowId: typeof tab?.windowId === 'number' ? tab.windowId : undefined,
    ...(commandId ? { commandId } : {}),
  };

  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  const queuePendingForWindows = () => {
    // Side panel for this window was closed and is still booting on Windows (including when
    // another window's open panel answered `{ ack: false }`): queue a short-lived pending command
    // in session storage so the target window's panel executes it right after initialization.
    if (isWindows && chrome.storage?.session?.set) {
      const pending: PendingExplainCommand = {
        tabId: typeof tab?.id === 'number' ? tab.id : undefined,
        windowId: typeof tab?.windowId === 'number' ? tab.windowId : undefined,
        ...(commandId ? { commandId } : {}),
        createdAt: Date.now(),
      };
      void Promise.resolve(
        chrome.storage.session.set({ [PENDING_EXPLAIN_COMMAND_KEY]: pending })
      ).catch(() => {});
    }
  };
  Promise.resolve(chrome.runtime.sendMessage(msg))
    .then((response: any) => {
      if (isWindows && response?.ack !== true) {
        queuePendingForWindows();
      }
    })
    .catch(() => {
      queuePendingForWindows();
    });
}

// On Windows (especially Edge), re-register action-click side panel behavior on SW cold wake
if (isWindowsServiceWorker()) {
  configureSidePanelBehavior();
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    configureSidePanelBehavior();
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    configureSidePanelBehavior();
  });
}

// Fallback if setPanelBehavior is unavailable or failed.
if (typeof chrome !== 'undefined' && chrome.action?.onClicked) {
  chrome.action.onClicked.addListener((tab) => {
    if (chrome.sidePanel && typeof chrome.sidePanel.open === 'function' && tab?.windowId !== undefined) {
      chrome.sidePanel.open({ windowId: tab.windowId }).catch((err) => {
        console.error('Failed to open side panel:', err);
      });
    }
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message: ExtensionMessage | undefined, sender) => {
    if (message?.type === 'UPDATE_TAB_BADGE') {
      const targetTabId = typeof message.tabId === 'number' ? message.tabId : sender?.tab?.id;
      applyTabBadge(targetTabId, message.state);
    }
    return false;
  });
}

if (typeof chrome !== 'undefined' && chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command, tab) => {
    handleBackgroundCommand(command, tab);
  });
}
