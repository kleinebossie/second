/**
 * Background Service Worker for Second Chrome Extension (Manifest V3).
 *
 * Responsibilities:
 * - Opens the side panel on extension icon click.
 * - Updates subtle per-tab action badges (`ready` / `locked` / `off`).
 * - Relays keyboard shortcut commands (`explain-move`) to the side panel.
 */

import type { ExtensionMessage, TabBadgeState } from './types.js';

function configureSidePanelBehavior(): void {
  if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
      console.error('Failed to set side panel behavior:', err);
    });
  }
}

function applyTabBadge(tabId: number | undefined, state: TabBadgeState): void {
  if (typeof tabId !== 'number') return;
  if (!chrome.action || typeof chrome.action.setBadgeText !== 'function') return;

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

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanelBehavior();
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanelBehavior();
});

// Fallback if setPanelBehavior is unavailable or failed.
if (chrome.action?.onClicked) {
  chrome.action.onClicked.addListener((tab) => {
    if (chrome.sidePanel && typeof chrome.sidePanel.open === 'function' && tab?.windowId !== undefined) {
      chrome.sidePanel.open({ windowId: tab.windowId }).catch((err) => {
        console.error('Failed to open side panel:', err);
      });
    }
  });
}

if (chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message: ExtensionMessage | undefined, sender) => {
    if (message?.type === 'UPDATE_TAB_BADGE') {
      const targetTabId = typeof message.tabId === 'number' ? message.tabId : sender?.tab?.id;
      applyTabBadge(targetTabId, message.state);
    }
    return false;
  });
}

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command === 'explain-move') {
      const msg: ExtensionMessage = {
        type: 'COMMAND_EXPLAIN_MOVE',
        tabId: typeof tab?.id === 'number' ? tab.id : undefined,
      };
      Promise.resolve(chrome.runtime.sendMessage(msg)).catch(() => {
        // Side panel is not open; ignore cleanly.
      });
    }
  });
}
