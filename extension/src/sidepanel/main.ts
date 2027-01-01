/**
 * Starts the side panel: loads the settings, connects the buttons, and follows the open tab.
 *
 * The other modules, from the bottom up:
 * - state.ts, elements.ts: the shared state and the elements of the page.
 * - helpers.ts, view.ts, board.ts: small functions, the parts of the panel, and the chess page.
 * - evaluation.ts: Cloud Eval and Stockfish.
 * - pageAccess.ts: what the open page is, and why the panel is locked or off.
 * - modelAccess.ts, modelBanner.ts, download.ts: the language model on this device.
 * - explain.ts: follows the selected move and writes its explanation.
 * - review.ts, reviewView.ts: the review of a whole game.
 * - sharing.ts, settingsDialog.ts: copy, ratings and reports, and the settings window.
 */

import { checkHardwareCapabilities } from '../runtime/modelMetadata.js';
import {
  isWindowsPlatform,
  PENDING_EXPLAIN_COMMAND_KEY,
  type PendingExplainCommand,
  isModelBlocked,
} from '../runtime/platform.js';
import {
  detectPageType,
  evaluatePageAccess,
  getCachedFinishedGameData,
  isSamePage,
  OTHER_PAGE_MESSAGE,
  PUZZLE_OFF_MESSAGE,
  siteFromUrl,
  VERIFYING_GAME_MESSAGE,
} from '../lock.js';
import { requestSites } from './siteAccess.js';
import { DEFAULT_SETTINGS, loadSettings, onSettingsSaved } from '../storage/settings.js';
import { fetchLichessGameApi } from '../api/lichessApi.js';
import { refreshElements, ui } from './elements.js';
import { panel, resetSession } from './state.js';
import { clearBoardHighlight, followTab, listenToBoardHighlights, navigateBoardMove } from './board.js';
import { listenToDownload } from './download.js';
import { cancelLocalPreEval, scheduleLocalPreEval, stockfish } from './evaluation.js';
import {
  abortActiveGeneration,
  abortModelLoad,
  cancelAutoExplainTimer,
  ensureAllowedRuntimeWarmup,
  maybeRunPendingExplainCommand,
  runExplanation,
  updatePageState,
} from './explain.js';
import { isUnsupportedVariant } from './helpers.js';
import {
  hasWebGpuSwitch,
  isEffectiveWebGpuEnabled,
  refreshHardwareSummaryText,
  syncWebGpuSettingsRow,
  updateSettingsModelCard,
} from './modelAccess.js';
import { checkModelBanner, updateModelBannerDeviceNote } from './modelBanner.js';
import {
  consumePendingExplainCommand,
  injectAndReadState,
  lockedPageState,
  readChesscomTab,
  refreshSiteAccess,
  resolveCurrentWindowId,
  stateFromLichessApi,
} from './pageAccess.js';
import {
  adoptSavedSettings,
  applySettingsToUi,
  closeSettingsModal,
  listenToModelDelete,
  listenToSettingsForm,
  openSettingsModal,
} from './settingsDialog.js';
import {
  copyCurrentCommentary,
  listenToCopyMenu,
  listenToRatings,
  listenToRatingsExport,
  resetCopyButtonIcon,
} from './sharing.js';
import { listenToReview } from './review.js';
import { closeCopyFormatMenu, syncShellBannerClasses } from './view.js';
import { expectClick, stopAhead } from './writeAhead.js';

/** Only the newest page check may change the panel. Never set back to zero, so a late one cannot pass for new. */
let stateEvalSequenceId = 0;

async function init(): Promise<void> {
  const isWindows = isWindowsPlatform();
  if (typeof document !== 'undefined' && document.documentElement) {
    if (isWindows) {
      document.documentElement.dataset.platform = 'windows';
    } else {
      delete document.documentElement.dataset.platform;
    }
  }

  setupEventListeners();
  let isWindowKnown = false;

  // Attach Chrome listeners synchronously BEFORE any async windowId/storage calls so
  // runtime messages arriving during cold panel boot are never missed.
  if (typeof chrome !== 'undefined') {
    if (chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message?.type === 'COMMAND_EXPLAIN_MOVE') {
          if (message.isSingleKey) {
            const { tab } = sender ?? {};
            const isHere = tab?.id === panel.activeTabId && (panel.currentWindowId === null || tab?.windowId === panel.currentWindowId);
            const isOn = panel.settingsReady && panel.currentSettings.singleKeyShortcuts !== false;
            if (isHere && isOn && !panel.isPracticing && panel.currentPageState?.isAllowed && !panel.isGenerating && !ui.btnExplainMove.disabled) void runExplanation('short');
            return false;
          }
          const msgCommandId =
            typeof message.commandId === 'string' && message.commandId.length > 0
              ? message.commandId
              : undefined;
          if (msgCommandId && msgCommandId === panel.lastExecutedCommandId) {
            if (typeof sendResponse === 'function') sendResponse({ ack: true });
            return false;
          }
          if (panel.currentWindowId === null && typeof message.windowId === 'number') {
            // Still resolving this window's ID during cold boot: queue without sending a premature
            // { ack: false } so another matching panel (or session fallback) is not disrupted.
            panel.pendingExplainCommand = {
              tabId: typeof message.tabId === 'number' ? message.tabId : undefined,
              windowId: message.windowId,
              commandId: msgCommandId,
              createdAt: Date.now(),
            };
            return false;
          }
          if (
            panel.currentWindowId !== null &&
            typeof message.windowId === 'number' &&
            message.windowId !== panel.currentWindowId
          ) {
            // Do NOT call sendResponse({ ack: false }): in multi-window Chrome, responding first
            // would resolve sendMessage before the target window's panel can send { ack: true }.
            return false;
          }
          if (
            typeof message.tabId === 'number' &&
            panel.activeTabId !== null &&
            message.tabId !== panel.activeTabId
          ) {
            return false;
          }
          if (typeof sendResponse === 'function') sendResponse({ ack: true });
          if (
            (!panel.settingsReady || !panel.hardwareProbeSettled || !panel.currentPageState)
          ) {
            panel.pendingExplainCommand = {
              tabId: typeof message.tabId === 'number' ? message.tabId : undefined,
              windowId: typeof message.windowId === 'number' ? message.windowId : undefined,
              commandId: msgCommandId,
              createdAt: Date.now(),
            };
            return false;
          }
          if (panel.currentPageState?.isAllowed && !panel.isGenerating && !ui.btnExplainMove.disabled) {
            if (msgCommandId) panel.lastExecutedCommandId = msgCommandId;
            void runExplanation('short');
          }
          return false;
        }

        if (message?.type === 'PAGE_STATE_UPDATE') {
          if (sender?.tab) {
            if (sender.tab.active === false) {
              if (typeof sendResponse === 'function') sendResponse({ ack: false });
              return false;
            }
            // The window of this panel is not known yet: init() asks the tab itself in a moment
            if (!isWindowKnown) return false;
            if (
              panel.currentWindowId !== null &&
              typeof sender.tab.windowId === 'number' &&
              sender.tab.windowId !== panel.currentWindowId
            ) {
              // Do not answer, as above: the first answer wins, and with `ack: false` the page would
              // stop its updates while the panel of its own window still follows it.
              return false;
            }
            if (
              panel.activeTabId !== null &&
              sender.tab.id !== undefined &&
              sender.tab.id !== panel.activeTabId
            ) {
              return false; // the panel of another window can still answer
            }
          } else {
            // Firefox leaves out the tab while it closes, also when it is in another window. Taking
            // that state could unlock this panel during a live game.
            if (typeof sendResponse === 'function') sendResponse({ ack: false });
            return false;
          }
          if (typeof sendResponse === 'function') {
            sendResponse({ ack: true });
          }
          // The tab went on to another page after this message left: ask it again
          if (sender.tab.url && message.payload?.url && !isSamePage(message.payload.url, sender.tab.url)) {
            queryActiveTab();
            return false;
          }
          stateEvalSequenceId++;
          if (sender.tab.id !== undefined) followTab(sender.tab.id);
          updatePageState(message.payload);
        }
        return false;
      });
    }

    const onSiteAccessChanged = () => {
      void refreshSiteAccess();
      queryActiveTab();
    };
    chrome.permissions?.onAdded?.addListener(onSiteAccessChanged);
    chrome.permissions?.onRemoved?.addListener(onSiteAccessChanged);

    if (chrome.tabs?.onActivated) {
      chrome.tabs.onActivated.addListener((activeInfo) => {
        // Ignore tab switches in other windows: an analysis board there must not unlock this panel.
        if (
          panel.currentWindowId !== null &&
          typeof activeInfo?.windowId === 'number' &&
          activeInfo.windowId !== panel.currentWindowId
        ) {
          return;
        }
        if (typeof activeInfo?.tabId === 'number') {
          followTab(activeInfo.tabId);
        }
        queryActiveTab();
      });
    }

    if (chrome.tabs?.onUpdated) {
      chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
        if (tab && tab.active === false) {
          return;
        }
        if (
          panel.currentWindowId !== null &&
          typeof tab?.windowId === 'number' &&
          tab.windowId !== panel.currentWindowId
        ) {
          return;
        }
        if (panel.activeTabId !== null && tabId !== panel.activeTabId) {
          return;
        }
        if (changeInfo.url) {
          lockUntilVerified(changeInfo.url);
        }
        if (changeInfo.status === 'complete' || changeInfo.url) {
          queryActiveTab();
        }
      });
    }

    if (chrome.windows?.onFocusChanged) {
      chrome.windows.onFocusChanged.addListener((windowId) => {
        if (panel.currentWindowId === null || windowId !== panel.currentWindowId) return;
        // Avoid noisy Alt-Tab re-queries when state for this window is already fresh
        if (panel.activeTabId !== null && panel.currentPageState && Date.now() - panel.lastStateUpdatedAt < 1500) {
          return;
        }
        queryActiveTab();
      });
    }

    if (chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'session' || !(PENDING_EXPLAIN_COMMAND_KEY in changes)) return;
        const nextPending = changes[PENDING_EXPLAIN_COMMAND_KEY]?.newValue as
          | PendingExplainCommand
          | undefined;
        if (!nextPending || typeof nextPending.createdAt !== 'number') return;
        if (Date.now() - nextPending.createdAt > 10_000) return;
        if (
          panel.currentWindowId !== null &&
          typeof nextPending.windowId === 'number' &&
          nextPending.windowId !== panel.currentWindowId
        ) {
          return;
        }
        if (nextPending.commandId && nextPending.commandId === panel.lastExecutedCommandId) {
          void chrome.storage?.session?.remove?.([PENDING_EXPLAIN_COMMAND_KEY]).catch(() => {});
          return;
        }
        panel.pendingExplainCommand = nextPending;
        void chrome.storage?.session?.remove?.([PENDING_EXPLAIN_COMMAND_KEY]).catch(() => {});
        maybeRunPendingExplainCommand();
      });
    }
  }

  // Every window has its own panel. Find this window first, so the panel only follows its own tabs.
  await resolveCurrentWindowId();
  isWindowKnown = true;
  void consumePendingExplainCommand().then(() => maybeRunPendingExplainCommand());

  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', handleSidepanelTeardown);
    window.addEventListener('pagehide', handleSidepanelTeardown);
  }

  void refreshSiteAccess();
  queryActiveTab();

  const settingsPromise = loadSettings()
    .then((loaded) => {
      panel.currentSettings = { ...DEFAULT_SETTINGS, ...loaded };
      applySettingsToUi();
    })
    .catch((err) => {
      console.debug('Failed to load settings:', err);
    })
    .finally(() => {
      panel.settingsReady = true;
      onSettingsSaved(adoptSavedSettings);
    });

  const hardwarePromise = checkHardwareCapabilities()
    .then((hw) => {
      panel.lastHardwareSupport = hw;
      if (
        isWindows &&
        (hw.is32BitWindows || (hw.deviceMemoryGB !== undefined && hw.deviceMemoryGB <= 4))
      ) {
        stockfish.setConstrainedMemory?.(true);
      }
      if (hasWebGpuSwitch()) {
        panel.modelRunnerInstance?.setWebGpuEnabled?.(isEffectiveWebGpuEnabled());
      }
      refreshHardwareSummaryText();
      syncWebGpuSettingsRow();
      updateModelBannerDeviceNote();
      if (isModelBlocked(hw)) {
        ui.modelBanner.style.display = 'flex';
        syncShellBannerClasses();
      }
    })
    .catch((err) => {
      console.debug('Hardware check error:', err);
    })
    .finally(() => {
      panel.hardwareProbeSettled = true;
    });

  const bannerPromise = Promise.all([settingsPromise, hardwarePromise]).then(async () => {
    const cached = await checkModelBanner();
    updateSettingsModelCard(cached);
    ensureAllowedRuntimeWarmup(cached);
    maybeRunPendingExplainCommand();
  });

  await Promise.all([settingsPromise, hardwarePromise, bannerPromise]);
}

function handleSidepanelTeardown(): void {
  cancelLocalPreEval();
  stopAhead();
  cancelAutoExplainTimer();
  resetCopyButtonIcon();
  clearBoardHighlight();
  panel.releaseDownloadWakeLock?.();
  panel.releaseDownloadWakeLock = null;
  panel.modelRunnerInstance?.abortLoad?.();
  panel.modelRunnerInstance?.stop?.();
  stockfish.terminate?.();
}

function handleDocumentKeydown(e: KeyboardEvent): void {
  // 1. Settings modal Escape & Focus Trap
  if (ui.settingsModal.classList.contains('open')) {
    if (e.key === 'Escape') {
      e.preventDefault();
      // Escape first answers the open delete question, then closes the dialog
      if (ui.deleteConfirmRow.style.display !== 'none' && !ui.btnConfirmDeleteNo.disabled) ui.btnConfirmDeleteNo.click();
      else closeSettingsModal();
      return;
    }

    if (e.key === 'Tab') {
      const focusables = Array.from(
        ui.settingsModal.querySelectorAll<HTMLElement>(
          'button:not(:disabled), select:not(:disabled):not(.sr-only), input:not(:disabled), [tabindex]:not([tabindex="-1"])'
        )
      )
        .filter((el) => {
          if (el.getAttribute('tabindex') === '-1' || el.classList.contains('sr-only')) return false;
          if (el.closest('[style*="display: none"]')) return false;
          if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            if (window.getComputedStyle(el).display === 'none') return false;
          }
          return el.offsetParent !== null || el === document.activeElement;
        })
        .sort((a, b) =>
          a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
        );

      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    return;
  }

  // 2. Global Panel Keyboard Shortcuts (ignore when composing in IME, modifier pressed, or typing in inputs)
  if (isWindowsPlatform() && (e.isComposing || e.keyCode === 229)) {
    return;
  }
  // Checked before the input filter, because the menu contains a checkbox.
  if (e.key === 'Escape' && ui.copyFormatMenu && ui.copyFormatMenu.style.display !== 'none') {
    e.preventDefault();
    closeCopyFormatMenu();
    ui.btnCopyMenu?.focus();
    return;
  }

  const target = e.target as HTMLElement | null;
  const tagName = target?.tagName?.toUpperCase() || '';
  if (
    tagName === 'INPUT' ||
    tagName === 'SELECT' ||
    tagName === 'TEXTAREA' ||
    target?.isContentEditable ||
    target?.closest?.('#copy-format-menu')
  ) {
    return;
  }

  if (e.key === 'Escape' && panel.isGenerating) {
    e.preventDefault();
    abortModelLoad();
    abortActiveGeneration({ userStopped: true });
    return;
  }

  if (e.ctrlKey || e.metaKey || e.altKey) return;
  // Speech input can type single letters by accident, so these can be off
  if (/^[a-z]$/i.test(e.key) && panel.currentSettings.singleKeyShortcuts === false) return;

  // The explanation is out of sight during a question
  if (panel.isPracticing) return;

  if (e.key === 'e' || e.key === 'E') {
    if (!panel.isGenerating && !ui.btnExplainMove.disabled) {
      e.preventDefault();
      void runExplanation('short');
    }
  } else if (e.key === 'l' || e.key === 'L') {
    if (!panel.isGenerating && !ui.btnMoreDetail.disabled) {
      e.preventDefault();
      const nextDetail = panel.lastExplanation?.detail === 'long' ? 'short' : 'long';
      void runExplanation(nextDetail);
    }
  } else if (e.key === 'c' || e.key === 'C') {
    // Only intercept C when no text is actively selected by the user
    const sel = typeof window !== 'undefined' ? window.getSelection?.()?.toString() : '';
    if (!sel && panel.lastExplanation?.text && !ui.btnCopyCommentary.disabled) {
      e.preventDefault();
      void copyCurrentCommentary();
    }
  } else if (e.key === 'ArrowLeft') {
    if (panel.currentPageState?.isAllowed && !isUnsupportedVariant(panel.currentPageState.variant)) {
      e.preventDefault();
      navigateBoardMove('prev');
    }
  } else if (e.key === 'ArrowRight') {
    if (panel.currentPageState?.isAllowed && !isUnsupportedVariant(panel.currentPageState.variant)) {
      e.preventDefault();
      navigateBoardMove('next');
    }
  }
}

/** The evaluation stops while the window is hidden, so start it again when the user returns. */
function resumePreEval(): void {
  if (document.visibilityState === 'hidden') stopAhead();
  if (document.visibilityState === 'visible' && panel.currentMoveCtx) scheduleLocalPreEval(panel.currentMoveCtx);
}

function setupEventListeners(): void {
  // Settings modal accessibility
  ui.btnSettingsOpen.addEventListener('click', openSettingsModal);
  ui.btnSettingsClose.addEventListener('click', closeSettingsModal);
  ui.settingsModal.addEventListener('click', (e) => {
    if (e.target === ui.settingsModal) closeSettingsModal();
  });
  document.removeEventListener('keydown', handleDocumentKeydown);
  document.addEventListener('keydown', handleDocumentKeydown);
  document.removeEventListener('visibilitychange', resumePreEval);
  document.addEventListener('visibilitychange', resumePreEval);
  document.documentElement.addEventListener('pointerenter', expectClick);

  ui.btnAllowSites.addEventListener('click', () => {
    // The permission listeners below refresh the panel when the user accepts.
    void requestSites(panel.blockedSites).catch((err) => console.debug('Site access request failed:', err));
  });

  ui.btnOpenLichess.addEventListener('click', () => {
    const targetUrl = 'https://lichess.org/analysis';
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      chrome.tabs.create({ url: targetUrl });
    } else if (typeof window !== 'undefined') {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    }
  });

  // Explain and Stop share one place in the header, so the second click of a double click hits the other one.
  ui.btnExplainMove.addEventListener('click', (e) => {
    if (e.detail <= 1) void runExplanation('short');
  });
  ui.btnStopGeneration.addEventListener('click', (e) => {
    if (e.detail > 1) return;
    abortModelLoad();
    abortActiveGeneration({ userStopped: true });
  });
  ui.btnMoreDetail.addEventListener('click', () => {
    if (panel.isReloadingRuntime) return;
    const nextDetail = panel.lastExplanation?.detail === 'long' ? 'short' : 'long';
    void runExplanation(nextDetail);
  });
  ui.btnRegenerate.addEventListener('click', () => {
    if (panel.isReloadingRuntime) return;
    // The menu closes, so the focus goes back to the button that opened it
    ui.btnCopyMenu.focus();
    void runExplanation(panel.lastExplanation?.detail ?? 'short', { bypassCache: true });
  });

  listenToSettingsForm();
  listenToDownload();
  listenToModelDelete();
  listenToRatingsExport();
  listenToBoardHighlights();
  listenToCopyMenu();
  listenToRatings();
  listenToReview();
}

/**
 * Locks as soon as the tab leaves the verified page, before the new page has loaded.
 * Analysis boards, studies and the game that was already verified stay open.
 */
function lockUntilVerified(url: string): void {
  // Behind the lock for a game in another tab there can be a page that opens after that game
  const verified = panel.heldPageState ?? panel.currentPageState;
  if (!verified?.isAllowed) return;
  const page = detectPageType(url);
  if (page.pageType === 'game') {
    if (page.gameId && page.gameId === verified.gameId) return;
  } else if (page.isAllowedType) {
    return;
  }
  updatePageState({
    url,
    pageType: page.pageType,
    isAllowed: false,
    lockReason:
      page.pageType === 'game'
        ? VERIFYING_GAME_MESSAGE
        : page.pageType === 'puzzle'
          ? PUZZLE_OFF_MESSAGE
          : OTHER_PAGE_MESSAGE,
    timestamp: Date.now(),
  });
}

function queryActiveTab(): void {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
  const seq = ++stateEvalSequenceId;

  const tryQuery = (queryInfo: chrome.tabs.QueryInfo, fallback?: () => void) => {
    chrome.tabs.query(queryInfo, (tabs) => {
      if (seq !== stateEvalSequenceId) return;
      const tab = tabs?.find((t) => siteFromUrl(t.url)) || tabs?.[0];
      if (tab?.id) {
        followTab(tab.id);
        if (!tab.url || !siteFromUrl(tab.url)) {
          void evaluateCurrentUrl(tab.url || '', undefined, seq);
          return;
        }
        lockUntilVerified(tab.url); // the tab can take a while to answer
        chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_STATE' }, (response) => {
          const unreachable = Boolean(chrome.runtime.lastError); // read it first, or the browser logs an error
          if (seq !== stateEvalSequenceId) return;
          const isAboutOtherPage = Boolean(response?.url && tab.url && !isSamePage(response.url, tab.url));
          if (unreachable || !response || isAboutOtherPage) {
            void evaluateCurrentUrl(tab.url || '', tab.id, seq);
            return;
          }
          updatePageState(response);
        });
      } else if (fallback) {
        fallback();
      } else {
        followTab(null);
        updatePageState({
          url: '',
          pageType: 'other',
          isAllowed: false,
          lockReason: 'Open a chess tab to use Second.',
          timestamp: Date.now(),
        });
      }
    });
  };

  if (panel.currentWindowId !== null) {
    tryQuery({ active: true, windowId: panel.currentWindowId });
    return;
  }

  tryQuery({ active: true, currentWindow: true }, () => {
    tryQuery({ active: true, lastFocusedWindow: true }, () => {
      tryQuery({ active: true });
    });
  });
}

async function evaluateCurrentUrl(url: string, tabId?: number, seq?: number): Promise<void> {
  const activeSeq = seq ?? ++stateEvalSequenceId;
  // The site can take seconds to answer. Do not keep the previous position open until then.
  lockUntilVerified(url);

  // chess.com only answers its own pages, so there the content script does the check.
  if (siteFromUrl(url) === 'chesscom' && detectPageType(url).isAllowedType) {
    const state = await readChesscomTab(tabId, url);
    if (activeSeq === stateEvalSequenceId) updatePageState(state);
    return;
  }

  const evalResult = await evaluatePageAccess(url);
  if (activeSeq !== stateEvalSequenceId) return;

  if (!evalResult.allowed) {
    updatePageState(lockedPageState(url, evalResult.reason));
    // After an update of Second the tab runs no page script. It must, to see the game end or to ask again.
    if (tabId && detectPageType(url).pageType === 'game') {
      const state = await injectAndReadState(tabId, 'lichess', url);
      if (state && activeSeq === stateEvalSequenceId) updatePageState(state);
    }
    return;
  }

  const evalGameId = evalResult.pageType === 'game' ? evalResult.gameId : undefined;

  let appliedInitialState = false;
  const applyApiDataState = (apiData: Awaited<ReturnType<typeof fetchLichessGameApi>>) => {
    if (!apiData || activeSeq !== stateEvalSequenceId) return;
    updatePageState(stateFromLichessApi(url, evalGameId, apiData));
    appliedInitialState = true;
  };

  const cachedApiData = evalGameId ? getCachedFinishedGameData(evalGameId) : undefined;
  if (cachedApiData) {
    applyApiDataState(cachedApiData);
  }

  let gotScriptState = false;

  const apiTask =
    evalGameId && !cachedApiData
      ? fetchLichessGameApi(evalGameId)
          .then((apiData) => {
            if (gotScriptState || activeSeq !== stateEvalSequenceId) return;
            applyApiDataState(apiData);
          })
          .catch((err) => {
            console.debug('Failed to fetch game details from API:', err);
          })
      : Promise.resolve();

  const scriptTask =
    tabId
      ? injectAndReadState(tabId, 'lichess', url).then((state) => {
          if (!state || activeSeq !== stateEvalSequenceId) return;
          gotScriptState = true;
          updatePageState(state);
        })
      : Promise.resolve();

  await Promise.all([apiTask, scriptTask]);
  if (activeSeq !== stateEvalSequenceId) return;

  if (!gotScriptState && !appliedInitialState) {
    updatePageState({
      url,
      pageType: evalResult.pageType,
      gameId: evalGameId,
      isAllowed: true,
      moves: [],
      timestamp: Date.now(),
    });
  }
}

export async function initSidepanel(): Promise<void> {
  panel.releaseDownloadWakeLock?.();
  refreshElements();
  resetSession();
  cancelLocalPreEval();
  stopAhead();
  cancelAutoExplainTimer();
  resetCopyButtonIcon();
  await init();
}
