/** Downloads the model after the user asks for it. */

import { hasObsoleteModelFiles, removeObsoleteModelFiles, removeUnfinishedModelFiles } from '../runtime/modelMetadata.js';
import { MODEL_SIZE_MB, SMALL_MODEL_TEXT } from '../runtime/modelShards.js';
import {
  acquireWakeLockBestEffort,
  checkStorageQuotaForModel,
  describeError,
  formatFriendlyError,
  isLoadStopped,
  isWindowsPlatform,
  privateModeName,
  probePartialDownloadBytes,
  requestPersistentStorageBestEffort,
  isModelBlocked,
} from '../runtime/platform.js';
import { saveSettings } from '../storage/settings.js';
import { ui } from './elements.js';
import { type ModelSize, panel } from './state.js';
import { resolveStateMoveContext, scheduleLocalPreEval } from './evaluation.js';
import { runExplanation } from './explain.js';
import { formatBytesMb, makePreEvalKey } from './helpers.js';
import { checkModelCachedDedup, getModelRunner, updateSettingsModelCard } from './modelAccess.js';
import {
  checkModelBanner,
  hideDownloadProgress,
  setDownloadButtonText,
  setModelBannerCopy,
  updateDownloadProgressUi,
  updateModelBannerDeviceNote,
} from './modelBanner.js';
import { switchModelSizeSetting } from './settingsDialog.js';
import {
  announce,
  renderIdleContent,
  setRestingStatus,
  setStatusIndicator,
  syncActionControls,
  syncShellBannerClasses,
} from './view.js';

/**
 * Verifies the browser storage quota before spending minutes downloading 510 MB - 1.2 GB, subtracting
 * resumable OPFS bytes and accounting for non-contiguous partial bytes reclaimed on truncate.
 * Shows a note and returns false when the model does not fit.
 */
async function hasRoomForModel(targetModel: ModelSize, approxSizeMB: number): Promise<boolean> {
  panel.isProbingDownload = true;
  ui.btnDownloadModel.disabled = true;
  syncActionControls();
  let quotaCheck: Awaited<ReturnType<typeof checkStorageQuotaForModel>> = {
    ok: true,
    requiredMB: Math.ceil(approxSizeMB * 1.15),
    isLikelyPrivateMode: false,
  };
  try {
    // Files from older versions must not count against the free space for this download
    await removeObsoleteModelFiles();
    await removeUnfinishedModelFiles(targetModel);
    const partialInfo = await probePartialDownloadBytes(targetModel);
    const reclaimableBytes = Math.max(0, partialInfo.physicalBytes - partialInfo.resumableBytes);
    quotaCheck = await checkStorageQuotaForModel(
      approxSizeMB,
      undefined,
      partialInfo.resumableBytes,
      reclaimableBytes
    );
  } catch {
    // Proceed with download if quota probe unexpectedly threw
  } finally {
    panel.isProbingDownload = false;
    syncActionControls();
  }
  if (targetModel !== panel.currentSettings.modelSize) {
    ui.btnDownloadModel.disabled = false;
    return false;
  }
  if (!quotaCheck.ok) {
    ui.btnDownloadModel.disabled = false;
    const availText =
      quotaCheck.availableMB !== undefined ? `~${quotaCheck.availableMB} MB free` : 'insufficient space';
    const privateHint = quotaCheck.isLikelyPrivateMode
      ? ` (storage may be capped by disk space or ${privateModeName()})`
      : '';
    ui.modelBannerDeviceNote.style.display = 'flex';
    ui.modelBannerDeviceNote.classList.add('is-error');
    if (
      targetModel === '2B' &&
      quotaCheck.availableMB !== undefined &&
      quotaCheck.availableMB >= Math.ceil(MODEL_SIZE_MB['0.8B'] * 1.15)
    ) {
      ui.modelBannerDeviceText.textContent = `Low storage (${availText}, need ~${quotaCheck.requiredMB} MB for 2B)${privateHint}. Switch to ${SMALL_MODEL_TEXT} instead.`;
      ui.btnSwitch08b.style.display = 'inline-flex';
    } else {
      ui.modelBannerDeviceText.textContent = `Not enough browser storage (${availText}, need ~${quotaCheck.requiredMB} MB)${privateHint}. Free disk space and retry.`;
      ui.btnSwitch08b.style.display = targetModel === '2B' ? 'inline-flex' : 'none';
    }
    setStatusIndicator('Low storage', 'error');
    return false;
  }
  // Clear any previous Low storage error note before starting a fresh download attempt
  updateModelBannerDeviceNote();
  return true;
}

async function downloadModel(): Promise<void> {
  if (panel.isDownloadingModel || panel.isProbingDownload || panel.isReloadingRuntime) return;
  if (isModelBlocked(panel.lastHardwareSupport)) return;
  const targetModel = panel.currentSettings.modelSize;
  const approxSizeMB = MODEL_SIZE_MB[targetModel];
  // Read before the storage check, which disables the button and drops its focus.
  const hadFocus = document.activeElement === ui.btnDownloadModel;

  if (!(await hasRoomForModel(targetModel, approxSizeMB))) return;

  panel.isStartingModel = false;
  panel.isDownloadingModel = true;
  // This is a choice for this size, so a failed download must not change it at the next start
  if (!panel.currentSettings.modelSizeExplicit) {
    panel.currentSettings = { ...panel.currentSettings, modelSizeExplicit: true };
    void saveSettings({ modelSize: targetModel, modelSizeExplicit: true }).catch(() => {});
  }
  let downloadSucceeded = false;
  let downloadFailed = false;
  ui.btnDownloadModel.disabled = true;
  setDownloadButtonText('Downloading...');
  ui.btnCancelDownload.style.display = 'inline-flex';
  ui.btnCancelDownload.disabled = false;
  ui.btnSwitch08b.disabled = true;
  ui.downloadProgressTrack.classList.remove('is-error');
  ui.downloadProgressRow.removeAttribute('role');
  syncActionControls();
  updateDownloadProgressUi({ phase: 'downloading', percent: 0, message: 'Connecting to Hugging Face...' });
  // The Download button is hidden during the download, so keep focus next to it.
  // Focus the card, not Cancel, so a repeated Enter press cannot stop the download.
  if (hadFocus) ui.modelBanner.focus({ preventScroll: true });
  renderIdleContent();
  announce('Downloading the model.');
  if (panel.currentPageState?.isAllowed && (panel.hasMoveSelected || panel.canExplainPosition)) {
    scheduleLocalPreEval(resolveStateMoveContext(panel.currentPageState));
  }

  panel.releaseDownloadWakeLock?.();
  panel.releaseDownloadWakeLock = await acquireWakeLockBestEffort();

  try {
    if (!isWindowsPlatform()) await removeUnfinishedModelFiles(targetModel);
    const [runner, saved] = await Promise.all([getModelRunner(), probePartialDownloadBytes(targetModel)]);
    // Cancel was pressed before there was a load to stop
    if (ui.btnCancelDownload.disabled) throw new Error('Download cancelled');
    await runner.loadModel(
      targetModel,
      (p) => {
        updateDownloadProgressUi(p);
      },
      { forceReload: true, saved }
    );
    void requestPersistentStorageBestEffort();
    downloadSucceeded = true;
    panel.warmupUnavailable = false;
    panel.lastKnownModelCached = true;
    panel.modelMissing = false;
    updateSettingsModelCard(true);
    if (targetModel === panel.currentSettings.modelSize) {
      ui.modelBanner.style.display = 'none';
      syncShellBannerClasses();
    }
    ui.btnDownloadModel.disabled = false;
    setDownloadButtonText('Download');
    ui.btnCancelDownload.style.display = 'none';
    hideDownloadProgress();
  } catch (err: any) {
    const msg = describeError(err);
    const wasCancelled = ui.btnCancelDownload.disabled || isLoadStopped(err);
    ui.downloadProgressTrack.classList.toggle('is-error', !wasCancelled);
    ui.downloadProgressRow.style.display = 'flex';
    ui.downloadProgressText.style.display = 'block';
    if (!wasCancelled) ui.downloadProgressRow.setAttribute('role', 'alert');
    if (wasCancelled) {
      panel.explainAfterDownloadKey = null;
      ui.downloadProgressTrack.style.display = 'none';
      ui.downloadProgressText.textContent = 'Download cancelled.';
    } else {
      const friendly = formatFriendlyError(msg, 'download');
      ui.downloadProgressText.textContent = friendly.message;
      if (friendly.suggest08B && targetModel === '2B') {
        ui.modelBannerDeviceNote.style.display = 'flex';
        ui.modelBannerDeviceNote.classList.add('is-error');
        ui.modelBannerDeviceText.textContent = `Try the lighter model ${SMALL_MODEL_TEXT} for this device.`;
        ui.btnSwitch08b.style.display = 'inline-flex';
      }
    }
    ui.downloadProgressMeta.textContent = '';
    downloadFailed = !wasCancelled;
    setDownloadButtonText(wasCancelled ? 'Download' : 'Retry');
    ui.btnDownloadModel.disabled = false;
  } finally {
    panel.releaseDownloadWakeLock?.();
    panel.releaseDownloadWakeLock = null;
    panel.isDownloadingModel = false;
    panel.isStartingModel = false;
    if (panel.hasOldModel) panel.hasOldModel = await hasObsoleteModelFiles();
    const cardHadFocus = ui.modelBanner.contains(document.activeElement);
    setModelBannerCopy();
    ui.btnCancelDownload.style.display = 'none';
    ui.btnSwitch08b.disabled = panel.isGenerating;
    syncActionControls();
    setRestingStatus();
    if (downloadFailed) {
      const modelTitle = document.getElementById('model-banner-title');
      if (modelTitle) modelTitle.textContent = 'Download failed';
      const modelDesc = document.getElementById('model-banner-desc');
      if (modelDesc) modelDesc.textContent = '';
      if (panel.currentPageState?.isAllowed) setStatusIndicator('Download error', 'error');
    }
    renderIdleContent();
    if (cardHadFocus) {
      (downloadSucceeded && !ui.btnExplainMove.disabled ? ui.btnExplainMove : ui.btnDownloadModel).focus();
    }
    if (downloadSucceeded) {
      announce('The model is ready.');
      const requestedKey = panel.explainAfterDownloadKey;
      panel.explainAfterDownloadKey = null;
      if (
        requestedKey !== null &&
        requestedKey === makePreEvalKey(panel.currentMoveCtx) &&
        !ui.btnExplainMove.disabled &&
        panel.lastExplanation?.detail !== 'long'
      ) {
        // With a text on screen, the user asked for a longer one
        void runExplanation(panel.lastExplanation ? 'long' : 'short');
      } else if (panel.lastExplanation?.isStandIn && !ui.btnExplainMove.disabled) {
        void runExplanation(panel.lastExplanation.detail);
      }
    }
    if (targetModel !== panel.currentSettings.modelSize) {
      void checkModelBanner();
    } else if (!downloadSucceeded && (await checkModelCachedDedup(targetModel))) {
      // All files are there: only the start of the model was stopped, or failed
      updateSettingsModelCard(true);
      if (downloadFailed) {
        const modelTitle = document.getElementById('model-banner-title');
        if (modelTitle) modelTitle.textContent = 'The model did not start';
      } else {
        await checkModelBanner();
      }
    } else if (!downloadSucceeded) {
      void probePartialDownloadBytes(targetModel).then((partial) => {
        if (
          partial.hasPartial &&
          partial.resumableBytes > 0 &&
          targetModel === panel.currentSettings.modelSize &&
          !panel.isDownloadingModel
        ) {
          setDownloadButtonText(downloadFailed ? 'Retry' : 'Resume download');
          const descEl = document.getElementById('model-banner-desc');
          if (descEl) {
            descEl.textContent = downloadFailed
              ? `${formatBytesMb(partial.resumableBytes)} already saved. Retry will pick up from there.`
              : `${formatBytesMb(partial.resumableBytes)} already downloaded. Resume to pick up where it stopped.`;
          }
        }
      });
    }
  }
}

export function listenToDownload(): void {
  ui.btnSwitch08b.addEventListener('click', async () => {
    if (panel.isDownloadingModel || panel.isGenerating || panel.isReloadingRuntime) return;
    try {
      await switchModelSizeSetting('0.8B', true);
    } catch {
      // ignore
    }
  });

  // Explicit Consent Model Download + Cancel
  ui.btnDownloadModel.addEventListener('click', () => void downloadModel());

  ui.btnCancelDownload.addEventListener('click', () => {
    if (!panel.isDownloadingModel) return;
    ui.btnCancelDownload.disabled = true;
    panel.modelRunnerInstance?.cancelDownload?.();
    panel.modelRunnerInstance?.abortLoad?.();
  });
}
