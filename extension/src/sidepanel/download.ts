/** Downloads the model after the user asks for it. */

import { hasObsoleteModelFiles, removeObsoleteModelFiles } from '../runtime/modelMetadata.js';
import { MODEL_SIZE_MB } from '../runtime/modelShards.js';
import {
  acquireWakeLockBestEffort,
  checkStorageQuotaForModel,
  describeError,
  formatFriendlyError,
  isLoadStopped,
  privateModeName,
  probePartialDownloadBytes,
  requestPersistentStorageBestEffort,
  isModelBlocked,
} from '../runtime/platform.js';
import { ui } from './elements.js';
import { panel } from './state.js';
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
import {
  announce,
  renderIdleContent,
  setRestingStatus,
  setStatusIndicator,
  syncActionControls,
  syncShellBannerClasses,
} from './view.js';

/**
 * Verifies the browser storage quota before spending minutes downloading 510 MB, subtracting
 * resumable OPFS bytes and accounting for non-contiguous partial bytes reclaimed on truncate.
 * Shows a note and returns false when the model does not fit.
 */
async function hasRoomForModel(): Promise<boolean> {
  panel.isProbingDownload = true;
  ui.btnDownloadModel.disabled = true;
  syncActionControls();
  let quotaCheck: Awaited<ReturnType<typeof checkStorageQuotaForModel>> = {
    ok: true,
    requiredMB: Math.ceil(MODEL_SIZE_MB * 1.15),
    isLikelyPrivateMode: false,
  };
  try {
    // Files from older versions must not count against the free space for this download
    await removeObsoleteModelFiles();
    const partialInfo = await probePartialDownloadBytes();
    const reclaimableBytes = Math.max(0, partialInfo.physicalBytes - partialInfo.resumableBytes);
    quotaCheck = await checkStorageQuotaForModel(
      MODEL_SIZE_MB,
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
  if (!quotaCheck.ok) {
    ui.btnDownloadModel.disabled = false;
    const availText =
      quotaCheck.availableMB !== undefined ? `~${quotaCheck.availableMB} MB free` : 'insufficient space';
    const privateHint = quotaCheck.isLikelyPrivateMode
      ? ` (storage may be capped by disk space or ${privateModeName()})`
      : '';
    ui.modelBannerDeviceNote.style.display = 'flex';
    ui.modelBannerDeviceNote.classList.add('is-error');
    ui.modelBannerDeviceText.textContent = `Not enough browser storage (${availText}, need ~${quotaCheck.requiredMB} MB)${privateHint}. Free disk space and retry. Most short explanations work without the model.`;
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
  // Read before the storage check, which disables the button and drops its focus.
  const hadFocus = document.activeElement === ui.btnDownloadModel;

  if (!(await hasRoomForModel())) return;

  panel.isStartingModel = false;
  panel.isDownloadingModel = true;
  let downloadSucceeded = false;
  let downloadFailed = false;
  ui.btnDownloadModel.disabled = true;
  setDownloadButtonText('Downloading...');
  ui.btnCancelDownload.style.display = 'inline-flex';
  ui.btnCancelDownload.disabled = false;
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
    const [runner, saved] = await Promise.all([getModelRunner(), probePartialDownloadBytes()]);
    // Cancel was pressed before there was a load to stop
    if (ui.btnCancelDownload.disabled) throw new Error('Download cancelled');
    await runner.loadModel(updateDownloadProgressUi, { forceReload: true, savedBytes: saved.resumableBytes });
    void requestPersistentStorageBestEffort();
    downloadSucceeded = true;
    panel.warmupUnavailable = false;
    panel.lastKnownModelCached = true;
    panel.modelMissing = false;
    updateSettingsModelCard(true);
    ui.modelBanner.style.display = 'none';
    syncShellBannerClasses();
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
      ui.downloadProgressText.textContent = formatFriendlyError(msg, 'download');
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
    if (!downloadSucceeded && (await checkModelCachedDedup())) {
      // All files are there: only the start of the model was stopped, or failed
      updateSettingsModelCard(true);
      if (downloadFailed) {
        const modelTitle = document.getElementById('model-banner-title');
        if (modelTitle) modelTitle.textContent = 'The model did not start';
      } else {
        await checkModelBanner();
      }
    } else if (!downloadSucceeded) {
      void probePartialDownloadBytes().then((partial) => {
        if (partial.hasPartial && !panel.isDownloadingModel) {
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
  // Explicit Consent Model Download + Cancel
  ui.btnDownloadModel.addEventListener('click', () => void downloadModel());

  ui.btnCancelDownload.addEventListener('click', () => {
    if (!panel.isDownloadingModel) return;
    ui.btnCancelDownload.disabled = true;
    panel.modelRunnerInstance?.cancelDownload?.();
    panel.modelRunnerInstance?.abortLoad?.();
  });
}
