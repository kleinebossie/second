/** Loads the language model code, and shows how the model runs on this device. */

import type { ModelRunner } from '../runtime/modelRunner.js';
import { probeModelCachedInOpfs } from '../runtime/modelMetadata.js';
import { MODEL_VERSION } from '../runtime/modelShards.js';
import { isFirefox, isWindowsPlatform } from '../runtime/platform.js';
import { saveSettings } from '../storage/settings.js';
import { ui } from './elements.js';
import { type ModelSize, panel } from './state.js';

function getModelRunnerModule(): Promise<typeof import('../runtime/modelRunner.js')> {
  if (!panel.modelRunnerModulePromise) {
    panel.modelRunnerModulePromise = import('../runtime/modelRunner.js');
  }
  return panel.modelRunnerModulePromise;
}

export async function getModelRunner(): Promise<ModelRunner> {
  if (panel.modelRunnerInstance) return panel.modelRunnerInstance;
  const mod = await getModelRunnerModule();
  if (!panel.modelRunnerInstance) {
    panel.modelRunnerInstance = new mod.ModelRunner();
    if (hasWebGpuSwitch()) {
      applyWebGpuSetting(panel.modelRunnerInstance);
    }
  }
  return panel.modelRunnerInstance;
}

/** Where the user can turn WebGPU off: Chrome and Edge on other systems never use it. */
export function hasWebGpuSwitch(): boolean {
  return isWindowsPlatform() || isFirefox();
}

export function isEffectiveWebGpuEnabled(): boolean {
  if (!hasWebGpuSwitch()) return true;
  if (panel.currentSettings.webGpuEnabled === false) {
    // If auto-disabled for a specific adapter and the user's GPU/driver changed, allow retrying
    const recordedAdapter = panel.currentSettings.webGpuAutoDisabledAdapter;
    const liveAdapter = panel.lastHardwareSupport?.adapterInfo;
    if (
      panel.currentSettings.webGpuAutoDisabledReason &&
      recordedAdapter &&
      liveAdapter &&
      recordedAdapter !== liveAdapter
    ) {
      return true;
    }
    return false;
  }
  return true;
}

function applyWebGpuSetting(runner: ModelRunner): void {
  runner.setWebGpuEnabled?.(isEffectiveWebGpuEnabled());
  runner.setWebGpuFallbackCallback?.((event) => {
    panel.currentSettings.webGpuEnabled = false;
    panel.currentSettings.webGpuAutoDisabledReason = event.reason;
    panel.currentSettings.webGpuAutoDisabledAdapter = event.adapterInfo;
    void saveSettings({
      webGpuEnabled: false,
      webGpuAutoDisabledReason: event.reason,
      webGpuAutoDisabledAdapter: event.adapterInfo,
    }).catch(() => {});
    syncWebGpuSettingsRow();
    updateSettingsModelCard(panel.lastKnownModelCached);
  });
}

export function getPromptBuilderModule(): Promise<typeof import('../core/promptBuilder.js')> {
  if (!panel.promptBuilderModulePromise) {
    panel.promptBuilderModulePromise = import('../core/promptBuilder.js');
  }
  return panel.promptBuilderModulePromise;
}

export async function checkModelCachedDedup(targetModel: ModelSize): Promise<boolean> {
  if (panel.modelRunnerInstance?.isModelLoaded() && panel.modelRunnerInstance.getCurrentModel() === targetModel) {
    panel.lastKnownModelCached = true;
    return true;
  }
  if (panel.inFlightCacheCheck && panel.inFlightCacheModel === targetModel) {
    return panel.inFlightCacheCheck;
  }
  panel.inFlightCacheModel = targetModel;
  const p = (async () => {
    const opfsResult = await probeModelCachedInOpfs(targetModel);
    if (opfsResult !== null) {
      panel.lastKnownModelCached = opfsResult;
      return opfsResult;
    }
    const runner = await getModelRunner();
    if (runner.isModelLoaded() && runner.getCurrentModel() === targetModel) {
      panel.lastKnownModelCached = true;
      return true;
    }
    const cached = await runner.isModelCached(targetModel);
    panel.lastKnownModelCached = cached;
    return cached;
  })().finally(() => {
    if (panel.inFlightCacheCheck === p) {
      panel.inFlightCacheCheck = null;
      panel.inFlightCacheModel = null;
    }
  });
  panel.inFlightCacheCheck = p;
  return p;
}

/** What the model runs on, for anyone who looks for the cause of a problem. */
export function refreshHardwareSummaryText(): void {
  const hw = panel.lastHardwareSupport;
  if (!hw) return;
  const runtimeInfo = panel.modelRunnerInstance?.getRuntimeInfo?.();
  const effectiveGpu = runtimeInfo?.loaded
    ? runtimeInfo.backend === 'webgpu'
    : hw.webGpuSupported && isEffectiveWebGpuEnabled();
  let hwSummary = effectiveGpu ? 'WebGPU' : 'CPU WASM';
  if (hw.adapterInfo) hwSummary += ` · ${hw.adapterInfo}`;
  if (hw.is32BitWindows) hwSummary += ' · 32-bit';
  else if (hw.isWeakDevice) hwSummary += ' · Low-spec';
  ui.settingsModelBackend.title = hwSummary;
}

export function syncWebGpuSettingsRow(): void {
  if (!ui.settingWebGpuRow || !ui.settingWebGpu) return;
  const hasGpu = Boolean(panel.lastHardwareSupport?.webGpuSupported);
  const wasAutoDisabled = Boolean(panel.currentSettings.webGpuAutoDisabledReason);
  const keepVisible =
    hasGpu ||
    wasAutoDisabled ||
    panel.currentSettings.webGpuEnabled === false ||
    panel.isReloadingRuntime ||
    panel.webGpuRowShownInModalSession;
  if (!hasWebGpuSwitch() || !keepVisible) {
    ui.settingWebGpuRow.style.display = 'none';
    return;
  }
  ui.settingWebGpuRow.style.display = 'flex';
  if (ui.settingsModal.classList.contains('open')) {
    panel.webGpuRowShownInModalSession = true;
  }
  const effectiveEnabled = isEffectiveWebGpuEnabled();
  ui.settingWebGpu.checked = effectiveEnabled;
  if (ui.settingWebGpuSub) {
    if (!effectiveEnabled && wasAutoDisabled) {
      ui.settingWebGpuSub.textContent = 'Auto-switched to CPU after GPU error';
      ui.settingWebGpuSub.style.display = 'block';
    } else if (!effectiveEnabled) {
      ui.settingWebGpuSub.textContent = 'Using CPU WASM mode';
      ui.settingWebGpuSub.style.display = 'block';
    } else if (!hasGpu) {
      ui.settingWebGpuSub.textContent = 'No compatible WebGPU adapter detected; using CPU WASM.';
      ui.settingWebGpuSub.style.display = 'block';
    } else {
      ui.settingWebGpuSub.textContent = '';
      ui.settingWebGpuSub.style.display = 'none';
    }
  }
}

export function updateSettingsModelCard(cached: boolean): void {
  ui.settingsModelName.textContent = `Second v${MODEL_VERSION}`;
  const runtimeInfo = panel.modelRunnerInstance?.getRuntimeInfo?.();
  // After a switch the runtime can still hold the other model
  const isLoaded = runtimeInfo?.loaded === true && runtimeInfo.modelKey === panel.currentSettings.modelSize;
  ui.settingsModelBackend.textContent = isLoaded
    ? runtimeInfo.backend === 'webgpu' ? 'WebGPU · Loaded' : `CPU ${runtimeInfo.threads}T · Loaded`
    : cached ? 'Downloaded' : 'Not downloaded';
  ui.settingsModelBackend.classList.toggle('is-missing', !isLoaded && !cached);
}
