/**
 * Persistent Bounded LRU Explanation Cache for Second Chrome Extension.
 *
 * Persists up to 120 move/position explanations in `chrome.storage.local`
 * (with `localStorage` fallback for non-extension / test environments) using
 * a serialized write queue so stepping back/forth through a game or reopening
 * the side panel restores commentary, verdict, eval, and vote state in 0ms.
 */

import type { EngineEval } from '../types.js';
import type { GenerationMetrics } from '../runtime/modelRunner.js';

export interface CachedExplanationEntry {
  key: string;
  fenBefore: string;
  fenAfter?: string;
  moveUci?: string;
  moveSan?: string;
  ply?: number;
  gameId?: string;
  level: string;
  detail: string;
  modelKey: string;
  prompt?: string;
  text: string;
  verdict?: string;
  verdictTone?: string;
  scoreBeforeText?: string;
  scoreAfterText?: string;
  evalBefore?: EngineEval;
  evalAfter?: EngineEval;
  explanationId: string;
  vote: 'up' | 'down' | null;
  metrics?: GenerationMetrics;
  timestamp: number;
}

const STORAGE_KEY = 'second_explanation_cache_v1';
export const MAX_EXPLANATION_CACHE_ENTRIES = 120;

let writeQueue: Promise<void> = Promise.resolve();
let memoryCache: Map<string, CachedExplanationEntry> | null = null;
let hydratedStorageRef: unknown = undefined;
let attachedOnChangedRef: unknown = undefined;

function getChromeStorageLocal(): chrome.storage.LocalStorageArea | undefined {
  return typeof chrome !== 'undefined' ? chrome.storage?.local : undefined;
}

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task);
  writeQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function ensureStorageBinding(): chrome.storage.LocalStorageArea | undefined {
  const storageApi = getChromeStorageLocal();
  if (storageApi !== hydratedStorageRef) {
    memoryCache = null;
    hydratedStorageRef = storageApi;
  }
  const onChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined;
  if (onChanged && typeof onChanged.addListener === 'function' && onChanged !== attachedOnChangedRef) {
    attachedOnChangedRef = onChanged;
    onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && STORAGE_KEY in changes) {
        memoryCache = null;
      }
    });
  }
  return storageApi;
}

function cloneEntry(entry: CachedExplanationEntry): CachedExplanationEntry {
  return {
    ...entry,
    evalBefore: entry.evalBefore
      ? {
          ...entry.evalBefore,
          pvs: entry.evalBefore.pvs.map((pv) => ({
            moves: [...pv.moves],
            score: { ...pv.score },
          })),
        }
      : undefined,
    evalAfter: entry.evalAfter
      ? {
          ...entry.evalAfter,
          pvs: entry.evalAfter.pvs.map((pv) => ({
            moves: [...pv.moves],
            score: { ...pv.score },
          })),
        }
      : undefined,
    metrics: entry.metrics ? { ...entry.metrics } : undefined,
  };
}

function isValidEntry(raw: unknown): raw is CachedExplanationEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.key === 'string' &&
    obj.key.length > 0 &&
    typeof obj.fenBefore === 'string' &&
    typeof obj.text === 'string' &&
    typeof obj.explanationId === 'string' &&
    typeof obj.timestamp === 'number'
  );
}

function buildMapFromRaw(rawList: unknown): Map<string, CachedExplanationEntry> {
  const map = new Map<string, CachedExplanationEntry>();
  if (!Array.isArray(rawList)) return map;
  for (const item of rawList) {
    if (isValidEntry(item)) {
      const normalized: CachedExplanationEntry = {
        ...item,
        vote: item.vote === 'up' || item.vote === 'down' ? item.vote : null,
      };
      if (map.has(normalized.key)) {
        map.delete(normalized.key);
      }
      map.set(normalized.key, normalized);
    }
  }
  // Enforce cap keeping the most recently used entries (tail of Map)
  while (map.size > MAX_EXPLANATION_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  return map;
}

async function hydrateCache(): Promise<Map<string, CachedExplanationEntry>> {
  const storageApi = ensureStorageBinding();
  if (memoryCache !== null) {
    return memoryCache;
  }

  if (storageApi) {
    const loaded = await new Promise<unknown>((resolve) => {
      storageApi.get([STORAGE_KEY], (result) => {
        const lastError = chrome.runtime?.lastError;
        if (lastError) {
          console.warn('Failed to load explanation cache from chrome.storage.local:', lastError.message);
          resolve([]);
          return;
        }
        resolve(result?.[STORAGE_KEY] ?? []);
      });
    });
    memoryCache = buildMapFromRaw(loaded);
    return memoryCache;
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        memoryCache = buildMapFromRaw(JSON.parse(raw));
        return memoryCache;
      }
    }
  } catch {
    // ignore corrupt localStorage
  }

  memoryCache = new Map();
  return memoryCache;
}

async function persistMap(map: Map<string, CachedExplanationEntry>): Promise<void> {
  const storageApi = ensureStorageBinding();
  const serializedList = Array.from(map.values());

  if (storageApi) {
    await new Promise<void>((resolve, reject) => {
      storageApi.set({ [STORAGE_KEY]: serializedList }, () => {
        const lastError = chrome.runtime?.lastError;
        if (lastError) {
          reject(new Error(lastError.message || 'Failed to persist explanation cache'));
          return;
        }
        resolve();
      });
    });
    return;
  }

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serializedList));
    } catch {
      // ignore storage quota errors in fallback
    }
  }
}

/**
 * Builds a deterministic cache key for a move or position explanation.
 */
export function makeExplanationCacheKey(
  fenBefore: string,
  moveUci: string | undefined,
  level: string,
  detail: string,
  modelKey: string,
  useCloudEval: boolean = true
): string {
  const normFen = fenBefore.trim();
  const normMove = (moveUci || '').trim().toLowerCase();
  return `${normFen}\0${normMove}\0${level}\0${detail}\0${modelKey}\0${useCloudEval ? '1' : '0'}`;
}

/**
 * Looks up a cached explanation by key and refreshes its LRU position in memory.
 */
export async function getCachedExplanation(key: string): Promise<CachedExplanationEntry | null> {
  const map = await hydrateCache();
  const entry = map.get(key);
  if (!entry) return null;
  // Refresh LRU order in memory
  map.delete(key);
  map.set(key, entry);
  return cloneEntry(entry);
}

/**
 * Inserts or updates a cached explanation, evicting the least-recently-used
 * entry beyond `MAX_EXPLANATION_CACHE_ENTRIES` (120), and persists to storage.
 */
export function putCachedExplanation(entry: CachedExplanationEntry): Promise<void> {
  return enqueueWrite(async () => {
    const map = await hydrateCache();
    const stored = cloneEntry({
      ...entry,
      vote: entry.vote === 'up' || entry.vote === 'down' ? entry.vote : null,
    });
    if (map.has(stored.key)) {
      map.delete(stored.key);
    } else if (map.size >= MAX_EXPLANATION_CACHE_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) {
        map.delete(oldest);
      }
    }
    map.set(stored.key, stored);
    await persistMap(map);
  });
}

/**
 * Updates the saved thumbs up/down vote on an existing cached explanation without
 * creating a duplicate record. Returns `true` if the entry existed and was updated.
 */
export function updateCachedExplanationVote(
  key: string,
  vote: 'up' | 'down' | null
): Promise<boolean> {
  return enqueueWrite(async () => {
    const map = await hydrateCache();
    const existing = map.get(key);
    if (!existing) return false;
    const updated: CachedExplanationEntry = {
      ...existing,
      vote,
    };
    map.delete(key);
    map.set(key, updated);
    await persistMap(map);
    return true;
  });
}

/**
 * Returns recent cached explanations sorted newest-first, optionally filtered by `gameId`.
 */
export async function listRecentExplanations(
  gameId?: string,
  limit = 30
): Promise<CachedExplanationEntry[]> {
  const map = await hydrateCache();
  const entries = Array.from(map.values())
    .filter((entry) => (gameId ? entry.gameId === gameId : true))
    .sort((a, b) => b.timestamp - a.timestamp);
  const capped = limit > 0 ? entries.slice(0, limit) : entries;
  return capped.map(cloneEntry);
}

/**
 * Clears all cached explanations from memory and persistent storage.
 */
export function clearExplanationCache(): Promise<void> {
  return enqueueWrite(async () => {
    const storageApi = ensureStorageBinding();
    memoryCache = new Map();

    if (storageApi) {
      await new Promise<void>((resolve, reject) => {
        storageApi.remove([STORAGE_KEY], () => {
          const lastError = chrome.runtime?.lastError;
          if (lastError) {
            reject(new Error(lastError.message || 'Failed to clear explanation cache'));
            return;
          }
          resolve();
        });
      });
      return;
    }

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
    }
  });
}
