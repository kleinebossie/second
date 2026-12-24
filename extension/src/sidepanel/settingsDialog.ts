/** The settings window. */

import { checkHardwareCapabilities } from '../runtime/modelMetadata.js';
import { formatFriendlyError, isWindowsPlatform } from '../runtime/platform.js';
import { saveSettings } from '../storage/settings.js';
import { getRatings } from '../storage/ratings.js';
import { clearExplanationCache } from '../storage/explanationCache.js';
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
} from './view.js';

let previouslyFocusedElement: HTMLElement | null = null;

export function applySettingsToUi(): void {
  ui.settingModel.value = panel.currentSettings.modelSize;
  ui.settingCloudEval.checked = panel.currentSettings.cloudEval;
  ui.settingAutoExplain.checked = Boolean(panel.currentSettings.autoExplain);
  ui.settingBoardArrows.checked = panel.currentSettings.showBoardArrows !== false;
  if (ui.toggleShareAttribution) {
    ui.toggleShareAttribution.checked = panel.currentSettings.shareIncludeAttribution !== false;
  }
  if (hasWebGpuSwitch()) {
    panel.modelRunnerInstance?.setWebGpuEnabled?.(isEffectiveWebGpuEnabled());
    syncWebGpuSettingsRow();
  }

  if (!panel.lastExplanation) {
    ui.modelBadge.textContent = `Second ${panel.currentSettings.modelSize}`;
  }
  cloudEval.setEnabled(panel.currentSettings.cloudEval);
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

/**
 * Aligns a model size the user never explicitly picked with what is on disk.
 * - Inherited 2B (old default) without cached weights moves to 0.8B.
 * - 0.8B default with only 2B cached stays on 2B, so upgrades never force a second download.
 */
export async function reconcileInheritedModelSize(): Promise<void> {
  if (panel.currentSettings.modelSizeExplicit) return;
  const initialSize = panel.currentSettings.modelSize;
  let nextSize: ModelSize;
  try {
    if (initialSize === '0.8B' && (await checkModelCachedDedup('0.8B'))) return;
    nextSize = (await checkModelCachedDedup('2B')) ? '2B' : '0.8B';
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
  if (!panel.lastExplanation) {
    ui.modelBadge.textContent = `Second ${panel.currentSettings.modelSize}`;
  }
  panel.warmupUnavailable = false;
  panel.lastWarmupError = null;
  updateModelBannerDeviceNote();
  if (
    isWindowsPlatform() &&
    ui.statusIndicator.textContent === 'Low storage' &&
    !panel.isGenerating &&
    !panel.isDownloadingModel
  ) {
    setRestingStatus();
  }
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

  const shouldReload = Boolean(panel.modelRunnerInstance?.isModelLoaded() || panel.isWarmingModel);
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
    const friendly = formatFriendlyError(String(err?.message || err), 'load');
    showSettingsToast(`Saved, but reload failed: ${friendly.message}`, true);
  } finally {
    panel.isReloadingRuntime = false;
    syncActionControls();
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
    try {
      const runner = await getModelRunner();
      runner.abortLoad?.();
      await runner.deleteModelCache();
      panel.lastKnownModelCached = false;
      updateSettingsModelCard(false);
      ui.deleteConfirmRow.style.display = 'none';
      ui.btnDeleteModel.setAttribute('aria-expanded', 'false');
      ui.btnDeleteModel.disabled = panel.isGenerating || panel.isDownloadingModel || panel.isReloadingRuntime;
      panel.warmupUnavailable = true;
      panel.lastWarmupError = null;
      cancelLocalPreEval();
      await clearExplanationCache();
      invalidateCurrentCommentary();
      void checkModelBanner();
      setStatusIndicator('Model deleted', 'idle');
      closeSettingsModal();
    } catch (err: any) {
      const rawErr = String(err?.message || err);
      const displayErr = isWindowsPlatform()
        ? formatFriendlyError(rawErr, 'delete').message
        : `Could not delete model: ${rawErr}`;
      showSettingsToast(displayErr, true);
      if (isWindowsPlatform()) {
        // Re-sync cache status in case some shards were removed before a lock error
        panel.lastKnownModelCached = false;
        void checkModelBanner();
      }
    } finally {
      ui.btnConfirmDeleteYes.disabled = false;
      ui.btnConfirmDeleteNo.disabled = false;
    }
  });
}
