/** The settings window. */

import { checkHardwareCapabilities, hasObsoleteModelFiles } from '../runtime/modelMetadata.js';
import { describeError, formatFriendlyError } from '../runtime/platform.js';
import { type ExtensionSettings, saveSettings } from '../storage/settings.js';
import { getRatings } from '../storage/ratings.js';
import { clearExplanationCache } from '../storage/explanationCache.js';
import { loadReviews } from './reviewStore.js';
import { loadMistakes } from '../storage/mistakes.js';
import { ui } from './elements.js';
import { type ModelSize, panel } from './state.js';
import { applyDefaultBoardArrows } from './board.js';
import { cancelLocalPreEval, cloudEval } from './evaluation.js';
import { cancelAutoExplainTimer, invalidateCurrentCommentary, warmUpModel } from './explain.js';
import {
  checkModelCachedDedup,
  getModelRunner,
  hasWebGpuSwitch,
  isEffectiveWebGpuEnabled,
  refreshHardwareSummaryText,
  syncWebGpuSettingsRow,
  updateSettingsModelCard,
} from './modelAccess.js';
import { checkModelBanner, updateModelBannerDeviceNote } from './modelBanner.js';
import {
  setExportButtonCount,
  setRestingStatus,
  setStatusIndicator,
  showSettingsToast,
  syncActionControls,
  withShortcut,
} from './view.js';

let previouslyFocusedElement: HTMLElement | null = null;

export function applySettingsToUi(): void {
  ui.settingModel.value = panel.currentSettings.modelSize;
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
  if (before.modelSize !== saved.modelSize) void checkModelBanner();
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

/** The 2B model of an older version is on disk, and nothing shows that this person used 0.8B instead. */
async function usedOld2B(size: ModelSize): Promise<boolean> {
  if (await checkModelCachedDedup('0.8B')) return false;
  return (await hasObsoleteModelFiles('2B')) && (size === '2B' || !(await hasObsoleteModelFiles('0.8B')));
}

/**
 * Aligns a model size the user never explicitly picked with what is on disk.
 * - Inherited 2B (old default) without cached weights moves to 0.8B.
 * - 0.8B default with only 2B cached stays on 2B, so upgrades never force a second download.
 * - After an update to a new model, the files of the old one count as weights: who used 2B gets the new 2B offered.
 */
export async function reconcileInheritedModelSize(): Promise<void> {
  if (panel.currentSettings.modelSizeExplicit) return;
  const initialSize = panel.currentSettings.modelSize;
  let nextSize: ModelSize;
  try {
    if (initialSize === '0.8B' && (await checkModelCachedDedup('0.8B'))) return;
    nextSize = (await checkModelCachedDedup('2B')) || (await usedOld2B(initialSize)) ? '2B' : '0.8B';
  } catch (err) {
    console.debug('Model size reconciliation skipped:', err);
    return;
  }
  // The user may have picked a model or started a download while the cache probe ran.
  if (
    nextSize === initialSize ||
    panel.currentSettings.modelSizeExplicit ||
    panel.currentSettings.modelSize !== initialSize ||
    panel.isDownloadingModel ||
    panel.isProbingDownload
  ) {
    return;
  }
  panel.currentSettings = await saveSettings({ modelSize: nextSize }).catch(() => ({
    ...panel.currentSettings,
    modelSize: nextSize,
  }));
  applySettingsToUi();
  updateModelBannerDeviceNote();
}

export async function switchModelSizeSetting(modelSize: ModelSize, explicit = true): Promise<void> {
  cancelLocalPreEval();
  panel.currentSettings = await saveSettings({ modelSize, modelSizeExplicit: explicit });
  ui.settingModel.value = modelSize;
  panel.warmupUnavailable = false;
  panel.lastWarmupError = null;
  updateModelBannerDeviceNote();
  // An error or a load that was about the other model
  if (panel.isWarmingModel && panel.warmupTargetModel !== modelSize) panel.modelRunnerInstance?.abortLoad?.();
  if (!panel.isGenerating && !panel.isDownloadingModel) setRestingStatus();
  const cached = await checkModelBanner();
  updateSettingsModelCard(cached);
  if (cached) {
    void warmUpModel({ knownCached: true });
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

  // Another model can still be loaded after a switch to one that is not downloaded yet
  const modelSize = panel.currentSettings.modelSize;
  const shouldReload = Boolean(
    (panel.modelRunnerInstance?.isModelLoaded() && panel.modelRunnerInstance.getCurrentModel() === modelSize) ||
      (panel.isWarmingModel && panel.warmupTargetModel === modelSize)
  );
  if (!shouldReload) {
    showSettingsToast(nextEnabled ? 'WebGPU enabled.' : 'Switched to CPU WASM mode.');
    return;
  }

  panel.isReloadingRuntime = true;
  syncActionControls();
  showSettingsToast('Reloading runtime...');
  try {
    if (panel.warmupPromise) {
      panel.modelRunnerInstance?.abortLoad?.();
      await panel.warmupPromise.catch(() => {});
    }
    const runner = panel.modelRunnerInstance ?? (await getModelRunner());
    const activeModel = panel.currentSettings.modelSize;
    await runner.loadModel(activeModel, undefined, { forceReload: true, knownCached: true });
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
    const friendly = formatFriendlyError(describeError(err), 'load');
    showSettingsToast(`Saved, but reload failed: ${friendly.message}`, true);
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
  ui.settingModel.addEventListener('change', async () => {
    if (panel.isDownloadingModel || panel.isGenerating || panel.isReloadingRuntime) {
      ui.settingModel.value = panel.currentSettings.modelSize;
      return;
    }
    try {
      const modelSize: ModelSize = ui.settingModel.value === '0.8B' ? '0.8B' : '2B';
      panel.wantsModel = true;
      await switchModelSizeSetting(modelSize, true);
      showSettingsToast(`Model: ${modelSize}`);
    } catch {
      applySettingsToUi();
      showSettingsToast('Could not save model.', true);
    }
  });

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
    syncActionControls();
    try {
      const runner = await getModelRunner();
      runner.abortLoad?.();
      await runner.deleteModelCache();
      panel.lastKnownModelCached = false;
      panel.wantsModel = false;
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
      const displayErr = formatFriendlyError(rawErr, 'delete').message;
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
