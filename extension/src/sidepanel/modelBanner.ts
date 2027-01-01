/** The card that offers the model download and shows its progress. */

import { hasObsoleteModelFiles } from '../runtime/modelMetadata.js';
import type { ModelDownloadProgress } from '../runtime/downloadProgress.js';
import { MODEL_SIZE_MB } from '../runtime/modelShards.js';
import { isModelBlocked, probePartialDownloadBytes, relaxedSimdMessage } from '../runtime/platform.js';
import { ui } from './elements.js';
import { panel } from './state.js';
import { formatBytesMb, formatEta } from './helpers.js';
import { checkModelCachedDedup, updateSettingsModelCard } from './modelAccess.js';
import { renderIdleContent, setRestingStatus, syncShellBannerClasses } from './view.js';

const OFFLINE_TEXT = 'Waiting for the internet connection';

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
  showConnection();
  setModelBannerCopy();
  setRestingStatus();
}

/** The download waits by itself until the internet is back. */
export function showConnection(): void {
  if (!panel.isDownloadingModel || panel.isStartingModel) return;
  if (navigator.onLine === false) ui.downloadProgressMeta.textContent = OFFLINE_TEXT;
  else if (ui.downloadProgressMeta.textContent === OFFLINE_TEXT) ui.downloadProgressMeta.textContent = '';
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
  const download = `One-time ~${MODEL_SIZE_MB} MB download from Hugging Face.`;
  if (panel.hasOldModel) {
    title.textContent = 'Update the AI model';
    desc.textContent = `This version of Second needs a new model. ${download} It replaces the old one.`;
    return;
  }
  title.textContent = 'Download the AI model';
  desc.textContent = `${download} Runs on your computer. Second also looks up position scores in Lichess Cloud Eval. A switch in Settings turns that off.`;
}

/** Shows why this browser cannot run the model, if it cannot. */
export function updateModelBannerDeviceNote(): void {
  const isBlocked = isModelBlocked(panel.lastHardwareSupport);
  ui.modelBannerDeviceNote.style.display = isBlocked ? 'flex' : 'none';
  ui.modelBannerDeviceNote.classList.toggle('is-error', isBlocked);
  if (!isBlocked) return;
  ui.modelBannerDeviceText.textContent = panel.lastHardwareSupport?.webAssemblySupported
    ? relaxedSimdMessage()
    : 'WebAssembly is not available in this browser.';
  ui.btnDownloadModel.disabled = true;
}

export function setModelMissing(missing: boolean): void {
  if (panel.modelMissing === missing) return;
  panel.modelMissing = missing;
  if (panel.isGenerating) return;
  // Keep notices such as "Stopped." in place. Only the idle content depends on the model.
  if (ui.outputText.querySelector('.welcome-card')) renderIdleContent();
}

export function checkModelBanner(): Promise<boolean> {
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
  setDownloadButtonText('Download');
  const wasmBlocked = isModelBlocked(panel.lastHardwareSupport);
  ui.btnDownloadModel.disabled = wasmBlocked;
  updateModelBannerDeviceNote();

  if (wasmBlocked) {
    ui.modelBanner.style.display = 'flex';
    syncShellBannerClasses();
    return Promise.resolve(false);
  }

  if (panel.modelRunnerInstance?.isModelLoaded()) {
    setModelMissing(false);
    ui.modelBanner.style.display = 'none';
    syncShellBannerClasses();
    updateSettingsModelCard(true);
    return Promise.resolve(true);
  }
  return checkModelCachedDedup()
    .then(async (cached) => {
      if (panel.isDownloadingModel || isModelBlocked(panel.lastHardwareSupport)) return false;
      updateSettingsModelCard(cached);
      if (cached || panel.modelRunnerInstance?.isModelLoaded()) {
        setModelMissing(false);
        ui.modelBanner.style.display = 'none';
        syncShellBannerClasses();
        return true;
      }
      panel.hasOldModel = await hasObsoleteModelFiles();
      if (panel.isDownloadingModel) return false;
      setModelBannerCopy();
      const partial = await probePartialDownloadBytes();
      if (panel.isDownloadingModel) return false;
      // Show the card only now, so it does not flash for people who already have the model.
      ui.modelBanner.style.display = 'flex';
      syncShellBannerClasses();
      setModelMissing(true);
      if (partial.hasPartial) {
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
