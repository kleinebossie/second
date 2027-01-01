/** The settings window. */

import { checkHardwareCapabilities } from '../runtime/modelMetadata.js';
import { describeError, formatFriendlyError } from '../runtime/platform.js';
import { type ExtensionSettings, saveSettings } from '../storage/settings.js';
import { getRatings } from '../storage/ratings.js';
import { clearExplanationCache } from '../storage/explanationCache.js';
import { loadReviews } from './reviewStore.js';
import { loadMistakes } from '../storage/mistakes.js';
import { ui } from './elements.js';
import { panel } from './state.js';
import { applyDefaultBoardArrows } from './board.js';
import { cancelLocalPreEval, cloudEval } from './evaluation.js';
import { cancelAutoExplainTimer, invalidateCurrentCommentary } from './explain.js';
import {
  getModelRunner,
  hasWebGpuSwitch,
  isEffectiveWebGpuEnabled,
  refreshHardwareSummaryText,
  syncWebGpuSettingsRow,
  updateSettingsModelCard,
} from './modelAccess.js';
import { checkModelBanner } from './modelBanner.js';
import {
  setExportButtonCount,
  setRestingStatus,
  setStatusIndicator,
  showSettingsToast,
  syncActionControls,
  withShortcut,
} from './view.js';
import { stopAhead } from './writeAhead.js';

let previouslyFocusedElement: HTMLElement | null = null;

export function applySettingsToUi(): void {
  ui.settingCloudEval.checked = panel.currentSettings.cloudEval;
  ui.settingAutoExplain.checked = Boolean(panel.currentSettings.autoExplain);
  ui.settingBoardArrows.checked = panel.currentSettings.showBoardArrows !== false;
  ui.settingShortcuts.checked = panel.currentSettings.singleKeyShortcuts !== false;
  showShortcutKeys();
  if (ui.toggleShareAttribution) {
    ui.toggleShareAttribution.checked = panel.currentSettings.shareIncludeAttribution !== false;
  }
  if (hasWebGpuSwitch()) {
    panel.modelRunnerInstance?.setWebGpuEnabled?.(isEffectiveWebGpuEnabled());
    syncWebGpuSettingsRow();
  }
  cloudEval.setEnabled(panel.currentSettings.cloudEval);
}

/** Names the key in the tooltip and for screen readers, but only while the keys work. */
function showShortcutKeys(): void {
  for (const [button, key] of [
    [ui.btnExplainMove, 'E'],
    [ui.btnMoreDetail, 'L'],
    [ui.btnCopyCommentary, 'C'],
  ] as const) {
    button.title = withShortcut(button.title.replace(/ \([A-Z]\)$/, ''), key);
    if (ui.settingShortcuts.checked) button.setAttribute('aria-keyshortcuts', key.toLowerCase());
    else button.removeAttribute('aria-keyshortcuts');
  }
}

/** Takes over settings that a panel in another window saved, for example Cloud Eval off. */
export function adoptSavedSettings(saved: ExtensionSettings): void {
  const before = panel.currentSettings;
  panel.currentSettings = { ...before, ...saved };
  if (Object.entries(saved).every(([key, value]) => String(before[key as keyof ExtensionSettings]) === String(value))) return;
  applySettingsToUi();
  if (!saved.autoExplain) cancelAutoExplainTimer();
  if (before.showBoardArrows !== saved.showBoardArrows) applyDefaultBoardArrows();
}

export function openSettingsModal(): void {
  previouslyFocusedElement = document.activeElement as HTMLElement | null;
  ui.deleteConfirmRow.style.display = 'none';
  ui.btnDeleteModel.setAttribute('aria-expanded', 'false');
  ui.btnDeleteModel.disabled = panel.isGenerating || panel.isDownloadingModel || panel.isReloadingRuntime;
  ui.settingsFeedback.textContent = '';
  ui.settingsFeedback.classList.remove('is-error');
  syncActionControls();
  updateSettingsModelCard(panel.lastKnownModelCached);
  refreshHardwareSummaryText();
  void getRatings()
    .then((list) => setExportButtonCount(list.length))
    .catch(() => setExportButtonCount(0));
  void Promise.all([loadReviews(), loadMistakes()]).then((lists) => {
    ui.btnDeleteReviews.style.display = lists.flat().length > 0 ? '' : 'none';
  });
  ui.settingsModal.classList.add('open');
  ui.settingsModal.setAttribute('aria-hidden', 'false');
  syncWebGpuSettingsRow();
  ui.btnSettingsOpen.setAttribute('aria-expanded', 'true');
  ui.appShell.setAttribute('inert', '');
  ui.appShell.setAttribute('aria-hidden', 'true');
  ui.settingCloudEval.focus();
}

export function closeSettingsModal(): void {
  if (!ui.settingsModal.classList.contains('open')) return;
  panel.webGpuRowShownInModalSession = false;
  ui.settingsModal.classList.remove('open');
  ui.settingsModal.setAttribute('aria-hidden', 'true');
  ui.btnSettingsOpen.setAttribute('aria-expanded', 'false');
  ui.appShell.removeAttribute('inert');
  ui.appShell.removeAttribute('aria-hidden');
  ui.deleteConfirmRow.style.display = 'none';
  ui.btnDeleteModel.setAttribute('aria-expanded', 'false');
  ui.btnDeleteModel.disabled = panel.isGenerating || panel.isDownloadingModel || panel.isReloadingRuntime;
  if (
    previouslyFocusedElement &&
    document.contains(previouslyFocusedElement) &&
    !(previouslyFocusedElement as HTMLButtonElement).disabled &&
    typeof previouslyFocusedElement.focus === 'function'
  ) {
    previouslyFocusedElement.focus();
  } else {
    ui.btnSettingsOpen.focus();
  }
}

/** Saves the WebGPU switch, and loads the model again when it is in use. */
async function changeWebGpu(): Promise<void> {
  const toggleEl = ui.settingWebGpu;
  if (!toggleEl) return;
  if (panel.isDownloadingModel || panel.isGenerating || panel.isReloadingRuntime) {
    toggleEl.checked = isEffectiveWebGpuEnabled();
    return;
  }
  const nextEnabled = toggleEl.checked;
  try {
    panel.currentSettings = await saveSettings({
      webGpuEnabled: nextEnabled,
      webGpuAutoDisabledReason: '',
      webGpuAutoDisabledAdapter: '',
    });
  } catch {
    toggleEl.checked = isEffectiveWebGpuEnabled();
    showSettingsToast('Save failed.', true);
    return;
  }

  panel.warmupUnavailable = false;
  panel.modelRunnerInstance?.setWebGpuEnabled?.(nextEnabled);
  syncWebGpuSettingsRow();
  updateSettingsModelCard(panel.lastKnownModelCached);
  refreshHardwareSummaryText();

  const shouldReload = panel.modelRunnerInstance?.isModelLoaded() || panel.isWarmingModel;
  if (!shouldReload) {
    showSettingsToast(nextEnabled ? 'WebGPU enabled.' : 'Switched to CPU WASM mode.');
    return;
  }

  panel.isReloadingRuntime = true;
  stopAhead();
  panel.modelRunnerInstance?.stop();
  syncActionControls();
  showSettingsToast('Reloading runtime...');
  try {
    if (panel.warmupPromise) {
      panel.modelRunnerInstance?.abortLoad?.();
      await panel.warmupPromise.catch(() => {});
    }
    const runner = panel.modelRunnerInstance ?? (await getModelRunner());
    await runner.loadModel(undefined, { forceReload: true, knownCached: true });
    const actualBackend = runner.getRuntimeInfo?.()?.backend;
    const refreshedHw = await checkHardwareCapabilities().catch(() => panel.lastHardwareSupport);
    if (refreshedHw) {
      panel.lastHardwareSupport =
        actualBackend === 'webgpu' && !refreshedHw.webGpuSupported
          ? { ...refreshedHw, webGpuSupported: true }
          : refreshedHw;
    }
    syncWebGpuSettingsRow();
    updateSettingsModelCard(true);
    refreshHardwareSummaryText();
    if (nextEnabled && actualBackend === 'cpu') {
      showSettingsToast('WebGPU unavailable on this GPU; using CPU WASM.');
    } else {
      showSettingsToast(nextEnabled ? 'WebGPU enabled.' : 'Switched to CPU WASM mode.');
    }
  } catch (err: any) {
    showSettingsToast(`Saved, but reload failed: ${formatFriendlyError(describeError(err), 'load')}`, true);
  } finally {
    panel.isReloadingRuntime = false;
    syncActionControls();
    updateSettingsModelCard(panel.lastKnownModelCached);
    refreshHardwareSummaryText();
    if (!panel.isGenerating && !panel.isDownloadingModel && !panel.isWarmingModel) {
      setRestingStatus();
    }
  }
}

export function listenToSettingsForm(): void {
  // Settings form listeners with save feedback
  ui.settingCloudEval.addEventListener('change', async () => {
    try {
      panel.currentSettings = await saveSettings({ cloudEval: ui.settingCloudEval.checked });
      cloudEval.setEnabled(panel.currentSettings.cloudEval);
      showSettingsToast(
        panel.currentSettings.cloudEval ? 'Cloud Eval on.' : 'Stockfish only.'
      );
    } catch {
      applySettingsToUi();
      showSettingsToast('Save failed.', true);
    }
  });

  ui.settingBoardArrows.addEventListener('change', async () => {
    try {
      panel.currentSettings = await saveSettings({ showBoardArrows: ui.settingBoardArrows.checked });
      applyDefaultBoardArrows();
      showSettingsToast(
        panel.currentSettings.showBoardArrows ? 'Arrows on.' : 'Arrows off.'
      );
    } catch {
      applySettingsToUi();
      showSettingsToast('Save failed.', true);
    }
  });

  ui.settingShortcuts.addEventListener('change', async () => {
    try {
      panel.currentSettings = await saveSettings({ singleKeyShortcuts: ui.settingShortcuts.checked });
      applySettingsToUi();
      showSettingsToast(ui.settingShortcuts.checked ? 'Shortcuts on.' : 'Shortcuts off.');
    } catch {
      applySettingsToUi();
      showSettingsToast('Save failed.', true);
    }
  });

  ui.settingAutoExplain.addEventListener('change', async () => {
    try {
      panel.currentSettings = await saveSettings({ autoExplain: ui.settingAutoExplain.checked });
      applySettingsToUi();
      if (!panel.currentSettings.autoExplain) cancelAutoExplainTimer();
      showSettingsToast(
        panel.currentSettings.autoExplain ? 'Auto-explain on.' : 'Auto-explain off.'
      );
    } catch {
      applySettingsToUi();
      showSettingsToast('Save failed.', true);
    }
  });

  ui.settingWebGpu?.addEventListener('change', () => void changeWebGpu());
}

export function listenToModelDelete(): void {
  // Inline Delete Model Confirmation
  ui.btnDeleteModel.addEventListener('click', () => {
    if (panel.isGenerating || panel.isDownloadingModel || panel.isReloadingRuntime) return;
    ui.deleteConfirmRow.style.display = 'flex';
    ui.btnDeleteModel.setAttribute('aria-expanded', 'true');
    ui.btnDeleteModel.disabled = true;
    ui.btnConfirmDeleteNo.focus();
  });

  ui.btnConfirmDeleteNo.addEventListener('click', () => {
    ui.deleteConfirmRow.style.display = 'none';
    ui.btnDeleteModel.setAttribute('aria-expanded', 'false');
    ui.btnDeleteModel.disabled = panel.isGenerating || panel.isDownloadingModel || panel.isReloadingRuntime;
    ui.btnDeleteModel.focus();
  });

  ui.btnConfirmDeleteYes.addEventListener('click', async () => {
    if (panel.isGenerating || panel.isDownloadingModel || panel.isReloadingRuntime) return;
    ui.btnConfirmDeleteYes.disabled = true;
    ui.btnConfirmDeleteNo.disabled = true;
    // Nothing may load or use the model while its files go away
    panel.isReloadingRuntime = true;
    stopAhead();
    syncActionControls();
    try {
      const runner = await getModelRunner();
      runner.abortLoad?.();
      await runner.deleteModelCache();
      panel.lastKnownModelCached = false;
      updateSettingsModelCard(false);
      ui.deleteConfirmRow.style.display = 'none';
      ui.btnDeleteModel.setAttribute('aria-expanded', 'false');
      panel.warmupUnavailable = true;
      panel.lastWarmupError = null;
      cancelLocalPreEval();
      await clearExplanationCache();
      invalidateCurrentCommentary();
      void checkModelBanner();
      setStatusIndicator('Model deleted', 'idle');
      closeSettingsModal();
    } catch (err: any) {
      const rawErr = describeError(err);
      const displayErr = formatFriendlyError(rawErr, 'delete');
      showSettingsToast(displayErr, true);
      // Some files can be gone already
      panel.lastKnownModelCached = false;
      panel.isReloadingRuntime = false;
      void checkModelBanner().then(updateSettingsModelCard);
    } finally {
      panel.isReloadingRuntime = false;
      syncActionControls();
      ui.btnConfirmDeleteYes.disabled = false;
      ui.btnConfirmDeleteNo.disabled = false;
    }
  });
}
