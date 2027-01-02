/**
 * Persistent Bounded LRU Explanation Cache for Second Chrome Extension.
 *
 * Persists up to 120 move/position explanations in `chrome.storage.local`
 * using per-entry keys + a compact LRU index (with one-time seamless migration
 * from the legacy v1 monolithic array, and `localStorage` fallback for tests).
 *
 * Writing an explanation or updating a vote serializes ONLY the single entry
 * and the compact index instead of rewriting all 120 entries (~30x less I/O),
 * and revision-tagged self-writes avoid self-invalidating the in-memory cache
 * on `chrome.storage.onChanged`.
 */

import type { EngineEval } from '../types.js';
import type { Frame } from '../core/plans.js';
import { MODEL_NAME } from '../runtime/modelShards.js';
import type { GenerationMetrics } from '../runtime/tokenStream.js';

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
  /** The model that was in use. Entries from before 1.3 have '2B' or '0.8B'. */
  modelKey: string;
  prompt?: string;
  text: string;
  /** The sentences that code put around the text. */
  frame?: Frame;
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

const LEGACY_STORAGE_KEY = 'second_explanation_cache_v1';
const INDEX_KEY = 'second_explanation_cache_index_v2';
const ENTRY_KEY_PREFIX = 'second_exp_v2_';
export const MAX_EXPLANATION_CACHE_ENTRIES = 120;

interface StoredCacheIndex {
  /** LRU-ordered [cacheKey, storageId] pairs (oldest first, most-recently-used last). */
  entries: Array<[string, string]>;
  /** Monotonic ID counter for generating unique entry storage keys. */
  nextId: number;
  /** Writer revision token to distinguish self-writes from external window updates. */
  rev?: string;
}

const INSTANCE_ID = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
let writeSeq = 0;

let writeQueue: Promise<void> = Promise.resolve();
let memoryIndex: StoredCacheIndex | null = null;
let memoryIdByKey: Map<string, string> | null = null;
let memoryEntries: Map<string, CachedExplanationEntry> | null = null;
let allEntriesHydrated = false;
let indexLoad: Promise<ChromeCacheState | null> | null = null;
let lastWrittenRev: string | null = null;
let lastWrittenEntryKey: string | null = null;
let lastWrittenEntryTimestamp: number | null = null;
let lastWrittenEntryVote: 'up' | 'down' | null | undefined = undefined;
let hydratedStorageRef: unknown = undefined;
let attachedOnChangedRef: unknown = undefined;

function entryStorageKey(id: string): string {
  return `${ENTRY_KEY_PREFIX}${id}`;
}

function nextRevision(): string {
  return `${INSTANCE_ID}:${++writeSeq}`;
}

function getChromeStorageLocal(): chrome.storage.LocalStorageArea | undefined {
  return typeof chrome !== 'undefined' ? chrome.storage?.local : undefined;
}

function invalidateMemoryState(): void {
  indexLoad = null;
  memoryIndex = null;
  memoryIdByKey = null;
  memoryEntries = null;
  allEntriesHydrated = false;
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
    invalidateMemoryState();
    lastWrittenRev = null;
    lastWrittenEntryKey = null;
    lastWrittenEntryTimestamp = null;
    lastWrittenEntryVote = undefined;
    hydratedStorageRef = storageApi;
  }
  const onChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined;
  if (onChanged && typeof onChanged.addListener === 'function' && onChanged !== attachedOnChangedRef) {
    attachedOnChangedRef = onChanged;
    onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      const idxChange = changes[INDEX_KEY];
      if (idxChange) {
        const incomingRev = idxChange.newValue?.rev;
        if (lastWrittenRev && incomingRev === lastWrittenRev) {
          return;
        }
        // If we just cleared the cache and index was removed, keep empty state warm
        if (idxChange.newValue === undefined && memoryIndex && memoryIndex.entries.length === 0) {
          return;
        }
        invalidateMemoryState();
        return;
      }
      if (LEGACY_STORAGE_KEY in changes) {
        // Ignore our own cleanup removal of legacy key after migration
        if (changes[LEGACY_STORAGE_KEY]?.newValue === undefined && memoryIndex !== null) {
          return;
        }
        invalidateMemoryState();
        return;
      }
      for (const k in changes) {
        if (k.startsWith(ENTRY_KEY_PREFIX)) {
          const newVal = changes[k]?.newValue;
          if (
            k === lastWrittenEntryKey &&
            newVal &&
            newVal.timestamp === lastWrittenEntryTimestamp &&
            newVal.vote === lastWrittenEntryVote
          ) {
            continue;
          }
          invalidateMemoryState();
          return;
        }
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

function normalizeEntry(item: CachedExplanationEntry): CachedExplanationEntry {
  return {
    ...item,
    vote: item.vote === 'up' || item.vote === 'down' ? item.vote : null,
  };
}

function sanitizeStoredIndex(raw: unknown): {
  index: StoredCacheIndex;
  idByKey: Map<string, string>;
} | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const entries: Array<[string, string]> = [];
  const idByKey = new Map<string, string>();

  if (Array.isArray(obj.entries)) {
    for (const pair of obj.entries) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const [key, id] = pair;
      if (typeof key !== 'string' || !key || typeof id !== 'string' || !id) continue;
      if (idByKey.has(key)) continue;
      idByKey.set(key, id);
      entries.push([key, id]);
    }
  } else if (Array.isArray(obj.order) && obj.ids && typeof obj.ids === 'object') {
    const rawIds = obj.ids as Record<string, unknown>;
    for (const key of obj.order) {
      if (typeof key !== 'string' || !key || idByKey.has(key)) continue;
      const id = rawIds[key];
      if (typeof id !== 'string' || !id) continue;
      idByKey.set(key, id);
      entries.push([key, id]);
    }
  } else {
    return null;
  }

  while (entries.length > MAX_EXPLANATION_CACHE_ENTRIES) {
    const oldest = entries.shift();
    if (oldest) idByKey.delete(oldest[0]);
  }

  const nextId =
    typeof obj.nextId === 'number' && Number.isFinite(obj.nextId) && obj.nextId > 0
      ? Math.trunc(obj.nextId)
      : entries.length + 1;

  return {
    index: {
      entries,
      nextId,
      rev: typeof obj.rev === 'string' ? obj.rev : undefined,
    },
    idByKey,
  };
}

function chromeGet(
  storageApi: chrome.storage.LocalStorageArea,
  keys: string[]
): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    storageApi.get(keys, (result) => {
      const lastError = chrome.runtime?.lastError;
      if (lastError) {
        console.warn('Failed to load explanation cache from chrome.storage.local:', lastError.message);
        resolve(null);
        return;
      }
      resolve((result as Record<string, unknown>) ?? {});
    });
  });
}

function chromeSet(
  storageApi: chrome.storage.LocalStorageArea,
  items: Record<string, unknown>
): Promise<void> {
  return new Promise((resolve, reject) => {
    storageApi.set(items, () => {
      const lastError = chrome.runtime?.lastError;
      if (lastError) {
        reject(new Error(lastError.message || 'Failed to persist explanation cache'));
        return;
      }
      resolve();
    });
  });
}

function chromeRemove(
  storageApi: chrome.storage.LocalStorageArea,
  keys: string[]
): Promise<void> {
  if (keys.length === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    storageApi.remove(keys, () => {
      const lastError = chrome.runtime?.lastError;
      if (lastError) {
        reject(new Error(lastError.message || 'Failed to remove explanation cache keys'));
        return;
      }
      resolve();
    });
  });
}

function buildMapFromRaw(rawList: unknown): Map<string, CachedExplanationEntry> {
  const map = new Map<string, CachedExplanationEntry>();
  if (!Array.isArray(rawList)) return map;
  for (const item of rawList) {
    if (isValidEntry(item)) {
      const normalized = normalizeEntry(item);
      if (map.has(normalized.key)) {
        map.delete(normalized.key);
      }
      map.set(normalized.key, normalized);
    }
  }
  while (map.size > MAX_EXPLANATION_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  return map;
}

/**
 * Moves `(key, id)` to the tail (most-recently-used position) of `entries`.
 * Returns true if the array order changed, false if it was already at the tail.
 */
function touchIndexEntry(entries: Array<[string, string]>, key: string, id: string): boolean {
  const len = entries.length;
  if (len > 0 && entries[len - 1][0] === key) {
    return false;
  }
  for (let i = len - 2; i >= 0; i--) {
    if (entries[i][0] === key) {
      entries.splice(i, 1);
      entries.push([key, id]);
      return true;
    }
  }
  entries.push([key, id]);
  return true;
}

interface ChromeCacheState {
  index: StoredCacheIndex;
  idByKey: Map<string, string>;
  entries: Map<string, CachedExplanationEntry>;
}

/**
 * Returns the shared index, or null when storage cannot be read. Callers that ask at the same
 * time share one read: a second, older answer must not replace an index that already has a new entry.
 */
async function ensureChromeIndex(storageApi: chrome.storage.LocalStorageArea): Promise<ChromeCacheState | null> {
  if (memoryIndex !== null && memoryIdByKey !== null && memoryEntries !== null) {
    return { index: memoryIndex, idByKey: memoryIdByKey, entries: memoryEntries };
  }
  indexLoad ??= loadChromeIndex(storageApi);
  const load = indexLoad;
  const state = await load;
  if (indexLoad === load) {
    indexLoad = null;
    if (state) {
      memoryIndex = state.index;
      memoryIdByKey = state.idByKey;
      memoryEntries = state.entries;
      allEntriesHydrated = state.entries.size === state.index.entries.length;
    }
  } else if (state) {
    // Another caller has stored this state, or it went stale while it was loading
    return ensureChromeIndex(storageApi);
  }
  return state;
}

async function loadChromeIndex(storageApi: chrome.storage.LocalStorageArea): Promise<ChromeCacheState | null> {
  const res = await chromeGet(storageApi, [INDEX_KEY, LEGACY_STORAGE_KEY]);
  if (!res) return null;

  const parsed = sanitizeStoredIndex(res[INDEX_KEY]);
  const legacyRaw = res[LEGACY_STORAGE_KEY];

  if (!parsed && Array.isArray(legacyRaw) && legacyRaw.length > 0) {
    // Seamless one-time migration from v1 monolithic array to per-entry v2 storage
    const migratedMap = buildMapFromRaw(legacyRaw);
    const indexEntries: Array<[string, string]> = [];
    const idByKey = new Map<string, string>();
    const itemsToWrite: Record<string, unknown> = {};
    let nextId = 1;

    for (const [k, entry] of migratedMap) {
      const id = String(nextId++);
      indexEntries.push([k, id]);
      idByKey.set(k, id);
      itemsToWrite[entryStorageKey(id)] = entry;
    }

    const rev = nextRevision();
    const migratedIndex: StoredCacheIndex = { entries: indexEntries, nextId, rev };
    itemsToWrite[INDEX_KEY] = migratedIndex;

    try {
      lastWrittenRev = rev;
      await chromeSet(storageApi, itemsToWrite);
      await chromeRemove(storageApi, [LEGACY_STORAGE_KEY]).catch(() => {});
    } catch {
      // Fall back to in-memory migrated state without dropping data
    }

    return { index: migratedIndex, idByKey, entries: migratedMap };
  }

  const index: StoredCacheIndex = parsed?.index ?? { entries: [], nextId: 1 };
  const idByKey = parsed?.idByKey ?? new Map<string, string>();
  return { index, idByKey, entries: new Map() };
}

function hydrateLocalStorageCache(): Map<string, CachedExplanationEntry> {
  if (memoryEntries !== null) {
    return memoryEntries;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (raw) {
        memoryEntries = buildMapFromRaw(JSON.parse(raw));
        allEntriesHydrated = true;
        return memoryEntries;
      }
    }
  } catch {
    // ignore corrupt localStorage
  }
  memoryEntries = new Map();
  allEntriesHydrated = true;
  return memoryEntries;
}

function persistLocalStorageMap(map: Map<string, CachedExplanationEntry>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(Array.from(map.values())));
  } catch {
    // ignore storage quota errors in fallback
  }
}

async function loadSingleChromeEntry(
  storageApi: chrome.storage.LocalStorageArea,
  idByKey: Map<string, string>,
  entries: Map<string, CachedExplanationEntry>,
  key: string
): Promise<CachedExplanationEntry | null> {
  const cached = entries.get(key);
  if (cached) return cached;

  const id = idByKey.get(key);
  if (!id) return null;

  const storageKey = entryStorageKey(id);
  const res = await chromeGet(storageApi, [storageKey]);
  const raw = res?.[storageKey];
  if (!isValidEntry(raw)) {
    return null;
  }
  const normalized = normalizeEntry(raw);
  entries.set(key, normalized);
  return normalized;
}

/** Raise this when the models, prompt facts or text checks change, so that old explanations are not reused. */
const EXPLANATION_REVISION = 7;

/**
 * Builds a deterministic cache key for a move or position explanation.
 */
export function makeExplanationCacheKey(
  fenBefore: string,
  moveUci: string | undefined,
  level: string,
  detail: string,
  useCloudEval: boolean = true
): string {
  const normFen = fenBefore.trim();
  const normMove = (moveUci || '').trim().toLowerCase();
  return `${normFen}\0${normMove}\0${level}\0${detail}\0${MODEL_NAME}\0${useCloudEval ? '1' : '0'}\0r${EXPLANATION_REVISION}`;
}

/**
 * Looks up a cached explanation by key and refreshes its LRU position in memory.
 */
export async function getCachedExplanation(key: string): Promise<CachedExplanationEntry | null> {
  const storageApi = ensureStorageBinding();
  if (storageApi) {
    const state = await ensureChromeIndex(storageApi);
    const id = state?.idByKey.get(key);
    if (!state || !id) return null;
    const { index, idByKey, entries } = state;
    const entry = await loadSingleChromeEntry(storageApi, idByKey, entries, key);
    if (!entry) return null;
    touchIndexEntry(index.entries, key, id);
    return cloneEntry(entry);
  }

  const map = hydrateLocalStorageCache();
  const entry = map.get(key);
  if (!entry) return null;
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
    const storageApi = ensureStorageBinding();
    const stored = cloneEntry(normalizeEntry(entry));

    if (storageApi) {
      const state = await ensureChromeIndex(storageApi);
      // Writing a fresh index here would lose every saved explanation
      if (!state) throw new Error('Failed to read the explanation cache');
      const { index, idByKey, entries } = state;
      const evictedStorageKeys: string[] = [];

      let id = idByKey.get(stored.key);
      let indexChanged = false;
      if (!id) {
        while (index.entries.length >= MAX_EXPLANATION_CACHE_ENTRIES) {
          const oldest = index.entries.shift();
          if (!oldest) break;
          const [oldestKey, evictedId] = oldest;
          evictedStorageKeys.push(entryStorageKey(evictedId));
          idByKey.delete(oldestKey);
          entries.delete(oldestKey);
        }
        id = String(index.nextId++);
        idByKey.set(stored.key, id);
        indexChanged = true;
      }

      if (touchIndexEntry(index.entries, stored.key, id)) {
        indexChanged = true;
      }
      entries.set(stored.key, stored);

      const entryKey = entryStorageKey(id);
      const itemsToWrite: Record<string, unknown> = { [entryKey]: stored };
      lastWrittenEntryKey = entryKey;
      lastWrittenEntryTimestamp = stored.timestamp;
      lastWrittenEntryVote = stored.vote;

      if (indexChanged) {
        const rev = nextRevision();
        index.rev = rev;
        lastWrittenRev = rev;
        itemsToWrite[INDEX_KEY] = index;
      }

      try {
        await chromeSet(storageApi, itemsToWrite);
      } catch (err) {
        invalidateMemoryState();
        throw err;
      }

      if (evictedStorageKeys.length > 0) {
        await chromeRemove(storageApi, evictedStorageKeys).catch(() => {});
      }
      return;
    }

    const map = hydrateLocalStorageCache();
    if (map.has(stored.key)) {
      map.delete(stored.key);
    } else if (map.size >= MAX_EXPLANATION_CACHE_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) {
        map.delete(oldest);
      }
    }
    map.set(stored.key, stored);
    persistLocalStorageMap(map);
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
    const storageApi = ensureStorageBinding();

    if (storageApi) {
      const state = await ensureChromeIndex(storageApi);
      const id = state?.idByKey.get(key);
      if (!state || !id) return false;
      const { index, idByKey, entries } = state;
      const existing = await loadSingleChromeEntry(storageApi, idByKey, entries, key);
      if (!existing) return false;

      const updated: CachedExplanationEntry = {
        ...existing,
        vote,
      };
      entries.set(key, updated);
      const indexChanged = touchIndexEntry(index.entries, key, id);

      const entryKey = entryStorageKey(id);
      const itemsToWrite: Record<string, unknown> = { [entryKey]: updated };
      lastWrittenEntryKey = entryKey;
      lastWrittenEntryTimestamp = updated.timestamp;
      lastWrittenEntryVote = updated.vote;

      if (indexChanged) {
        const rev = nextRevision();
        index.rev = rev;
        lastWrittenRev = rev;
        itemsToWrite[INDEX_KEY] = index;
      }

      try {
        await chromeSet(storageApi, itemsToWrite);
      } catch (err) {
        invalidateMemoryState();
        throw err;
      }
      return true;
    }

    const map = hydrateLocalStorageCache();
    const existing = map.get(key);
    if (!existing) return false;
    const updated: CachedExplanationEntry = {
      ...existing,
      vote,
    };
    map.delete(key);
    map.set(key, updated);
    persistLocalStorageMap(map);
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
  const storageApi = ensureStorageBinding();
  let values: CachedExplanationEntry[];

  if (storageApi) {
    const state = await ensureChromeIndex(storageApi);
    if (!state) return [];
    const { index, entries } = state;
    if (!allEntriesHydrated && index.entries.length > 0) {
      const missingKeys: Array<{ cacheKey: string; storageKey: string }> = [];
      for (const [cacheKey, id] of index.entries) {
        if (!entries.has(cacheKey)) {
          missingKeys.push({ cacheKey, storageKey: entryStorageKey(id) });
        }
      }
      if (missingKeys.length > 0) {
        const res = await chromeGet(
          storageApi,
          missingKeys.map((m) => m.storageKey)
        );
        if (res) {
          for (const { cacheKey, storageKey } of missingKeys) {
            const raw = res[storageKey];
            if (isValidEntry(raw)) {
              entries.set(cacheKey, normalizeEntry(raw));
            }
          }
        }
      }
      allEntriesHydrated = true;
    }
    values = Array.from(entries.values());
  } else {
    values = Array.from(hydrateLocalStorageCache().values());
  }

  const filtered = gameId ? values.filter((entry) => entry.gameId === gameId) : values;
  filtered.sort((a, b) => b.timestamp - a.timestamp);
  const capped = limit > 0 ? filtered.slice(0, limit) : filtered;
  return capped.map(cloneEntry);
}

/**
 * Clears all cached explanations from memory and persistent storage.
 */
export function clearExplanationCache(): Promise<void> {
  return enqueueWrite(async () => {
    const storageApi = ensureStorageBinding();

    if (storageApi) {
      const keysToRemove: string[] = [INDEX_KEY, LEGACY_STORAGE_KEY];
      if (memoryIndex) {
        for (const [, id] of memoryIndex.entries) {
          keysToRemove.push(entryStorageKey(id));
        }
      } else {
        const res = await chromeGet(storageApi, [INDEX_KEY]);
        const parsed = sanitizeStoredIndex(res?.[INDEX_KEY]);
        if (parsed) {
          for (const [, id] of parsed.index.entries) {
            keysToRemove.push(entryStorageKey(id));
          }
        }
      }
      indexLoad = null;
      memoryIndex = { entries: [], nextId: 1 };
      memoryIdByKey = new Map();
      memoryEntries = new Map();
      allEntriesHydrated = true;
      lastWrittenRev = null;
      lastWrittenEntryKey = null;
      lastWrittenEntryTimestamp = null;
      lastWrittenEntryVote = undefined;
      await chromeRemove(storageApi, keysToRemove);
      return;
    }

    memoryIndex = null;
    memoryIdByKey = null;
    memoryEntries = new Map();
    allEntriesHydrated = true;

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(LEGACY_STORAGE_KEY);
      } catch {
        // ignore
      }
    }
  });
}
