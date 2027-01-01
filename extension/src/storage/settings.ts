/**
 * Settings Storage Controller for Second Chrome Extension.
 * Persists user configuration in chrome.storage.local with localStorage fallback.
 */

import type { ExtensionSettings } from '../types.js';

export type { ExtensionSettings };

export const DEFAULT_SETTINGS: ExtensionSettings = {
  level: 'club',
  cloudEval: true,
  autoExplain: false,
  showBoardArrows: true,
};

const SETTINGS_KEY = 'second_settings';

let settingsWriteQueue: Promise<void> = Promise.resolve();
let cachedSettings: ExtensionSettings | null = null;
let cachedStorageRef: unknown = undefined;
let attachedOnChangedRef: unknown = undefined;

function getChromeStorageLocal(): chrome.storage.LocalStorageArea | undefined {
  return typeof chrome !== 'undefined' ? chrome.storage?.local : undefined;
}

function ensureSettingsCacheBinding(): chrome.storage.LocalStorageArea | undefined {
  const storageApi = getChromeStorageLocal();
  if (storageApi !== cachedStorageRef) {
    cachedSettings = null;
    cachedStorageRef = storageApi;
  }
  const onChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined;
  if (onChanged && typeof onChanged.addListener === 'function' && onChanged !== attachedOnChangedRef) {
    attachedOnChangedRef = onChanged;
    onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && SETTINGS_KEY in changes) {
        const nextVal = changes[SETTINGS_KEY]?.newValue;
        cachedSettings = nextVal !== undefined ? sanitizeSettings(nextVal) : null;
      }
    });
  }
  return storageApi;
}

/** Calls `listener` with the new settings when a panel in any window saves them. */
export function onSettingsSaved(listener: (settings: ExtensionSettings) => void): void {
  if (typeof chrome === 'undefined') return;
  chrome.storage?.onChanged?.addListener?.((changes, areaName) => {
    const saved = areaName === 'local' ? changes[SETTINGS_KEY]?.newValue : undefined;
    if (saved !== undefined) listener(sanitizeSettings(saved));
  });
}

function enqueueSettingsWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = settingsWriteQueue.then(task, task);
  settingsWriteQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function sanitizeSettings(raw: unknown): ExtensionSettings {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const result: ExtensionSettings = {
    level: obj.level === 'beginner' || obj.level === 'club' ? obj.level : DEFAULT_SETTINGS.level,
    cloudEval: typeof obj.cloudEval === 'boolean' ? obj.cloudEval : DEFAULT_SETTINGS.cloudEval,
    autoExplain:
      typeof obj.autoExplain === 'boolean' ? obj.autoExplain : DEFAULT_SETTINGS.autoExplain,
    showBoardArrows:
      typeof obj.showBoardArrows === 'boolean'
        ? obj.showBoardArrows
        : DEFAULT_SETTINGS.showBoardArrows,
  };
  if (typeof obj.singleKeyShortcuts === 'boolean') {
    result.singleKeyShortcuts = obj.singleKeyShortcuts;
  }
  if (
    typeof obj.completedExplanationsCount === 'number' &&
    Number.isFinite(obj.completedExplanationsCount) &&
    obj.completedExplanationsCount >= 0
  ) {
    result.completedExplanationsCount = Math.floor(obj.completedExplanationsCount);
  }
  if (typeof obj.reviewPromptDismissed === 'boolean') {
    result.reviewPromptDismissed = obj.reviewPromptDismissed;
  }
  if (Array.isArray(obj.reviewPromptShownAt)) {
    result.reviewPromptShownAt = obj.reviewPromptShownAt
      .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)
      .slice(0, 2);
  }
  if (typeof obj.shareIncludeAttribution === 'boolean') {
    result.shareIncludeAttribution = obj.shareIncludeAttribution;
  }
  if (typeof obj.webGpuEnabled === 'boolean') {
    result.webGpuEnabled = obj.webGpuEnabled;
  }
  if (typeof obj.webGpuAutoDisabledReason === 'string') {
    result.webGpuAutoDisabledReason = obj.webGpuAutoDisabledReason.slice(0, 200);
  }
  if (typeof obj.webGpuAutoDisabledAdapter === 'string') {
    result.webGpuAutoDisabledAdapter = obj.webGpuAutoDisabledAdapter.slice(0, 200);
  }
  // Before 1.3 there was a 2B model, which was too large for some graphics cards. That says nothing about the small one.
  if (obj.modelSize === '2B' && result.webGpuAutoDisabledReason) {
    delete result.webGpuEnabled;
    delete result.webGpuAutoDisabledReason;
    delete result.webGpuAutoDisabledAdapter;
  }
  return result;
}

function readChromeSettings(storageApi: chrome.storage.LocalStorageArea): Promise<ExtensionSettings> {
  return new Promise((resolve, reject) => {
    storageApi.get([SETTINGS_KEY], (result) => {
      const lastError = chrome.runtime?.lastError;
      if (lastError) {
        reject(new Error(lastError.message || 'Failed to load settings'));
        return;
      }
      const sanitized = sanitizeSettings(result?.[SETTINGS_KEY]);
      cachedSettings = sanitized;
      resolve({ ...sanitized });
    });
  });
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const storageApi = ensureSettingsCacheBinding();
  if (storageApi) {
    if (cachedSettings) {
      return { ...cachedSettings };
    }
    try {
      return await readChromeSettings(storageApi);
    } catch (err) {
      console.warn('Failed to load settings from chrome.storage.local:', err);
      return { ...DEFAULT_SETTINGS };
    }
  }

  // Fallback for non-extension environments (tests)
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        return sanitizeSettings(JSON.parse(raw));
      }
    }
  } catch {
    // ignore
  }

  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(settings: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  return enqueueSettingsWrite(async () => {
    const storageApi = ensureSettingsCacheBinding();
    // A failed read must fail the save, or the defaults would replace the user's other settings
    const current = storageApi ? (cachedSettings ?? (await readChromeSettings(storageApi))) : await loadSettings();
    const updated: ExtensionSettings = sanitizeSettings({
      ...current,
      ...settings,
    });

    if (storageApi) {
      await new Promise<void>((resolve, reject) => {
        storageApi.set({ [SETTINGS_KEY]: updated }, () => {
          const lastError = chrome.runtime?.lastError;
          if (lastError) {
            reject(new Error(lastError.message || 'Failed to save settings'));
            return;
          }
          resolve();
        });
      });
      cachedSettings = updated;
    } else if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
      } catch {
        // ignore
      }
    }

    return { ...updated };
  });
}
