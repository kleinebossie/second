/**
 * Background script for the Second extension (Manifest V3): a service worker in Chrome and Edge,
 * an event page in Firefox.
 *
 * Responsibilities:
 * - Opens the side panel on extension icon click.
 * - Updates subtle per-tab action badges (`ready` / `locked` / `off`).
 * - Relays keyboard shortcut commands (`explain-move`) to the side panel.
 */

import type { ExtensionMessage, TabBadgeState } from './types.js';
import {
  hasPanelPerWindow,
  isWindowsPlatform,
  PENDING_EXPLAIN_COMMAND_KEY,
  type PendingExplainCommand,
} from './runtime/platform.js';

function isWindowsServiceWorker(): boolean {
  return isWindowsPlatform();
}

/** Firefox only. Both calls must happen synchronously in the user gesture. */
function firefoxSidebar(): { open(): Promise<void>; toggle(): Promise<void> } | undefined {
  return typeof chrome !== 'undefined' ? (chrome as any).sidebarAction : undefined;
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

  const opensPanel = hasPanelPerWindow();
  firefoxSidebar()?.open().catch(() => {});
  // On Windows, detect OS synchronously so cold-waking SWs preserve the user-gesture token
  // required by chrome.sidePanel.open(), letting the shortcut work even if the panel was closed.
  if (
    opensPanel &&
    typeof chrome !== 'undefined' &&
    chrome.sidePanel &&
    typeof chrome.sidePanel.open === 'function' &&
    tab?.windowId !== undefined
  ) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {
      // Already open or unavailable; continue relaying the command.
    });
  }

  const commandId = opensPanel
    ? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    : undefined;
  const msg: ExtensionMessage = {
    type: 'COMMAND_EXPLAIN_MOVE',
    tabId: typeof tab?.id === 'number' ? tab.id : undefined,
    windowId: typeof tab?.windowId === 'number' ? tab.windowId : undefined,
    ...(commandId ? { commandId } : {}),
  };

  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  const queuePendingCommand = () => {
    // Side panel for this window was closed and is still booting (including when
    // another window's open panel answered `{ ack: false }`): queue a short-lived pending command
    // in session storage so the target window's panel executes it right after initialization.
    if (opensPanel && chrome.storage?.session?.set) {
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
      if (opensPanel && response?.ack !== true) {
        queuePendingCommand();
      }
    })
    .catch(() => {
      queuePendingCommand();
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

// Firefox, or fallback if setPanelBehavior is unavailable or failed.
if (typeof chrome !== 'undefined' && chrome.action?.onClicked) {
  chrome.action.onClicked.addListener((tab) => {
    const sidebar = firefoxSidebar();
    if (sidebar) {
      sidebar.toggle().catch((err) => {
        console.error('Failed to toggle the sidebar:', err);
      });
    } else if (chrome.sidePanel && typeof chrome.sidePanel.open === 'function' && tab?.windowId !== undefined) {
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
