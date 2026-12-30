/** The card that offers the model download and shows its progress. */

import { hasObsoleteModelFiles } from '../runtime/modelMetadata.js';
import type { ModelDownloadProgress } from '../runtime/downloadProgress.js';
import { modelSizeText, SMALL_MODEL_TEXT } from '../runtime/modelShards.js';
import { browserName, isModelBlocked, isWindowsPlatform, probePartialDownloadBytes, relaxedSimdMessage } from '../runtime/platform.js';
import { ui } from './elements.js';
import { panel } from './state.js';
import { formatBytesMb, formatEta } from './helpers.js';
import { checkModelCachedDedup, updateSettingsModelCard } from './modelAccess.js';
import { CLOUD_NOTE, renderIdleContent, setRestingStatus, syncShellBannerClasses } from './view.js';

export function setDownloadButtonText(label: string): void {
  const span = ui.btnDownloadModel.querySelector('span');
  if (span) {
    span.textContent = label;
  } else {
    ui.btnDownloadModel.textContent = label;
  }
}

export function updateDownloadProgressUi(
  progress: Pick<ModelDownloadProgress, 'phase' | 'percent' | 'message'> & Partial<ModelDownloadProgress>
): void {
  const { phase, message, loadedBytes = 0, totalBytes = 0 } = progress;
  const hasBytes = phase === 'downloading' && loadedBytes > 0 && totalBytes > 0;
  panel.isStartingModel = phase === 'ready' || (phase === 'loading' && progress.percent >= 95);

  // The runner reserves the last 5% for model start. The panel shows the real download share.
  const rawPercent = panel.isStartingModel ? 100 : hasBytes ? (loadedBytes / totalBytes) * 100 : progress.percent;
  const percent = Math.max(0, Math.min(100, Math.floor(rawPercent)));

  let text = message;
  const details: string[] = [];
  if (panel.isStartingModel) {
    text = 'Download complete. First startup can take a minute.';
  } else if (hasBytes) {
    text = `${percent}% · ${formatBytesMb(loadedBytes)} of ${formatBytesMb(totalBytes)}`;
    if (progress.bytesPerSec) {
      details.push(`${(progress.bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`);
    }
    const eta = formatEta(progress.etaSeconds);
    if (eta) details.push(eta);
  }

  ui.downloadProgressTrack.style.display = 'block';
  ui.downloadProgressTrack.setAttribute('aria-valuenow', String(percent));
  ui.downloadProgressTrack.setAttribute('aria-valuetext', text);
  ui.downloadProgressFill.style.width = `${Math.max(percent, 2)}%`;
  ui.downloadProgressRow.style.display = 'flex';
  ui.downloadProgressText.style.display = 'block';
  ui.downloadProgressText.textContent = text;
  ui.downloadProgressMeta.textContent = details.join(' · ');
  setModelBannerCopy();
  setRestingStatus();
}

export function hideDownloadProgress(): void {
  ui.downloadProgressTrack.classList.remove('is-error');
  ui.downloadProgressTrack.style.display = 'none';
  ui.downloadProgressRow.style.display = 'none';
  ui.downloadProgressText.style.display = 'none';
  ui.downloadProgressMeta.textContent = '';
}

/** Title and description of the model card for the current download state. */
export function setModelBannerCopy(): void {
  const title = document.getElementById('model-banner-title');
  const desc = document.getElementById('model-banner-desc');
  if (!title || !desc) return;
  if (panel.isDownloadingModel) {
    title.textContent = panel.isStartingModel ? 'Starting model' : 'Downloading model';
    desc.textContent = panel.currentPageState?.isAllowed
      ? 'Keep this panel open. You can still step through your game.'
      : 'Keep this panel open until the download finishes.';
    return;
  }
  const size = panel.currentSettings.modelSize;
  const download = `One-time ${modelSizeText(size)} download from Hugging Face.`;
  if (panel.hasOldModel) {
    title.textContent = 'Update the AI model';
    desc.textContent = `This version of Second needs a new, more accurate model. ${download} It replaces the old one.`;
    return;
  }
  title.textContent = 'Download the AI model';
  desc.textContent = `${download} Runs on your computer. ${CLOUD_NOTE}`;
}

export function updateModelBannerDeviceNote(): void {
  const isWindows = isWindowsPlatform();
  if (panel.lastHardwareSupport && !panel.lastHardwareSupport.webAssemblySupported) {
    ui.modelBannerDeviceNote.style.display = 'flex';
    ui.modelBannerDeviceNote.classList.add('is-error');
    ui.modelBannerDeviceText.textContent = 'WebAssembly is not available in this browser.';
    ui.btnSwitch08b.style.display = 'none';
    ui.btnDownloadModel.disabled = true;
    return;
  }

  if (panel.lastHardwareSupport?.relaxedSimdSupported === false) {
    ui.modelBannerDeviceNote.style.display = 'flex';
    ui.modelBannerDeviceNote.classList.add('is-error');
    ui.modelBannerDeviceText.textContent = relaxedSimdMessage();
    ui.btnSwitch08b.style.display = 'none';
    ui.btnDownloadModel.disabled = true;
    return;
  }

  ui.modelBannerDeviceNote.classList.remove('is-error');
  if (panel.lastHardwareSupport?.is32BitWindows) {
    ui.modelBannerDeviceNote.style.display = 'flex';
    if (panel.currentSettings.modelSize === '2B') {
      ui.modelBannerDeviceText.textContent =
        `32-bit browser detected: ${SMALL_MODEL_TEXT} recommended to prevent memory crashes.`;
      ui.btnSwitch08b.style.display = 'inline-flex';
    } else {
      ui.modelBannerDeviceText.textContent = `32-bit browser detected: using ${SMALL_MODEL_TEXT}.`;
      ui.btnSwitch08b.style.display = 'none';
    }
  } else if (isWindows && panel.lastHardwareSupport && panel.lastHardwareSupport.jspiSupported === false) {
    ui.modelBannerDeviceNote.style.display = 'flex';
    if (panel.currentSettings.modelSize === '2B') {
      ui.modelBannerDeviceText.textContent = `Older ${browserName()} detected: ${SMALL_MODEL_TEXT} recommended for stability.`;
      ui.btnSwitch08b.style.display = 'inline-flex';
    } else {
      ui.modelBannerDeviceText.textContent = `Older ${browserName()} detected: using ${SMALL_MODEL_TEXT}.`;
      ui.btnSwitch08b.style.display = 'none';
    }
  } else if (panel.lastHardwareSupport?.isWeakDevice) {
    ui.modelBannerDeviceNote.style.display = 'flex';
    if (panel.currentSettings.modelSize === '2B') {
      ui.modelBannerDeviceText.textContent = `Low-spec device: ${SMALL_MODEL_TEXT} recommended.`;
      ui.btnSwitch08b.style.display = 'inline-flex';
    } else {
      ui.modelBannerDeviceText.textContent = `Low-spec device: using ${SMALL_MODEL_TEXT}.`;
      ui.btnSwitch08b.style.display = 'none';
    }
  } else {
    ui.btnSwitch08b.style.display = 'none';
    ui.modelBannerDeviceNote.style.display = 'none';
  }
}

export function setModelMissing(missing: boolean): void {
  if (panel.modelMissing === missing) return;
  panel.modelMissing = missing;
  if (panel.isGenerating) return;
  setRestingStatus();
  // Keep notices such as "Stopped." in place. Only the idle content depends on the model.
  if (ui.outputText.querySelector('.welcome-card, .engine-brief')) renderIdleContent();
}

export function checkModelBanner(): Promise<boolean> {
  const targetModel = panel.currentSettings.modelSize;
  setModelBannerCopy();

  if (panel.isDownloadingModel) {
    ui.modelBanner.style.display = 'flex';
    ui.btnCancelDownload.style.display = 'inline-flex';
    updateModelBannerDeviceNote();
    syncShellBannerClasses();
    return Promise.resolve(false);
  }

  hideDownloadProgress();
  ui.btnCancelDownload.style.display = 'none';
  ui.btnDownloadModel.style.display = '';
  setDownloadButtonText('Download');
  const wasmBlocked = isModelBlocked(panel.lastHardwareSupport);
  ui.btnDownloadModel.disabled = wasmBlocked;
  updateModelBannerDeviceNote();

  if (wasmBlocked) {
    ui.modelBanner.style.display = 'flex';
    syncShellBannerClasses();
    return Promise.resolve(false);
  }

  if (
    panel.modelRunnerInstance?.isModelLoaded() &&
    panel.modelRunnerInstance.getCurrentModel() === targetModel
  ) {
    setModelMissing(false);
    ui.modelBanner.style.display = 'none';
    syncShellBannerClasses();
    updateSettingsModelCard(true);
    return Promise.resolve(true);
  }
  return checkModelCachedDedup(targetModel)
    .then(async (cached) => {
      if (targetModel !== panel.currentSettings.modelSize || panel.isDownloadingModel) {
        return false;
      }
      if (isModelBlocked(panel.lastHardwareSupport)) {
        return false;
      }
      updateSettingsModelCard(cached);
      if (
        cached ||
        (panel.modelRunnerInstance?.isModelLoaded() &&
          panel.modelRunnerInstance.getCurrentModel() === targetModel)
      ) {
        setModelMissing(false);
        ui.modelBanner.style.display = 'none';
        syncShellBannerClasses();
        return true;
      }
      panel.hasOldModel = await hasObsoleteModelFiles();
      if (targetModel !== panel.currentSettings.modelSize || panel.isDownloadingModel) return false;
      setModelBannerCopy();
      const partial = await probePartialDownloadBytes(targetModel);
      if (targetModel !== panel.currentSettings.modelSize || panel.isDownloadingModel) return false;
      // Most texts need no model. Offer it when one does, or when the user already chose it before.
      const isOffered = panel.wantsModel || panel.hasOldModel || partial.hasPartial;
      ui.modelBanner.style.display = isOffered ? 'flex' : 'none';
      syncShellBannerClasses();
      setModelMissing(true);
      if (
        partial.hasPartial &&
        partial.resumableBytes > 0 &&
        targetModel === panel.currentSettings.modelSize &&
        !panel.isDownloadingModel
      ) {
        setDownloadButtonText('Resume download');
        const savedMb = formatBytesMb(partial.resumableBytes);
        const descEl = document.getElementById('model-banner-desc');
        if (descEl) {
          descEl.textContent = `${savedMb} already downloaded. Resume to pick up where it stopped.`;
        }
      }
      return false;
    })
    .catch(() => false);
}
