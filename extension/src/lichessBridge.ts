/**
 * Minimal MAIN-world bridge for Lichess's official JS Public API (`window.lichess`).
 *
 * Strictly read-only observation (`analysis.change`, `ply`, and the start position and
 * variant from `analysis.data()`) plus safe analysis-board navigation (`analysis.navigate.{prev,next,first,last}`).
 * Never references or calls `playUci`, `chessground`, `chat`, `socket`, or `overrides`.
 */

export const BRIDGE_EVENT_TYPE = 'SECOND_LICHESS_BRIDGE_EVENT' as const;
export const BRIDGE_NAV_TYPE = 'SECOND_LICHESS_BRIDGE_NAV' as const;
export const BRIDGE_PING_TYPE = 'SECOND_LICHESS_BRIDGE_PING' as const;

export type BridgeNavDirection = 'prev' | 'next' | 'first' | 'last';

const VALID_NAV_DIRECTIONS = new Set<string>(['prev', 'next', 'first', 'last']);
const POLL_INTERVAL_MS = 250;
const MAX_POLL_ATTEMPTS = 20;

export interface LichessBridgePayload {
  type: typeof BRIDGE_EVENT_TYPE;
  url: string;
  hasLichessApi: boolean;
  hasAnalysisApi: boolean;
  fen?: string;
  path?: string;
  ply?: number;
  /** True when Lichess described the loaded game, so a missing `initialFen` means the standard start. */
  hasGameData?: boolean;
  initialFen?: string;
  variant?: string;
}

interface LichessPublicApi {
  events?: {
    on?: (name: string, cb: (...args: any[]) => void) => void;
    off?: (name: string, cb: (...args: any[]) => void) => void;
  };
  analysis?: {
    navigate?: Partial<Record<BridgeNavDirection, () => void>>;
    data?: () => { game?: { initialFen?: unknown; variant?: { key?: unknown } } } | undefined;
  };
}

function getTargetOrigin(win: Window): string {
  const origin = win.location?.origin;
  return origin && origin !== 'null' ? origin : '*';
}

function isSameOriginMessage(event: MessageEvent, win: Window): boolean {
  if (event.source !== win) return false;
  const winOrigin = win.location?.origin;
  if (winOrigin && winOrigin !== 'null' && event.origin !== winOrigin) {
    return false;
  }
  return true;
}

function getLichessApi(win: Window): LichessPublicApi | undefined {
  return (win as unknown as { lichess?: LichessPublicApi }).lichess;
}

function readGameData(
  api: LichessPublicApi | undefined
): Pick<LichessBridgePayload, 'hasGameData' | 'initialFen' | 'variant'> {
  try {
    const game = api?.analysis?.data?.()?.game;
    if (!game) return { hasGameData: false };
    return {
      hasGameData: true,
      initialFen: typeof game.initialFen === 'string' ? game.initialFen : undefined,
      variant: typeof game.variant?.key === 'string' ? game.variant.key : undefined,
    };
  } catch {
    return { hasGameData: false };
  }
}

function buildSnapshot(
  win: Window,
  extra: Partial<Pick<LichessBridgePayload, 'fen' | 'path' | 'ply'>> = {}
): LichessBridgePayload {
  const api = getLichessApi(win);
  const hasLichessApi = Boolean(api?.events?.on);
  const hasAnalysisApi = Boolean(api?.analysis?.navigate);
  return {
    type: BRIDGE_EVENT_TYPE,
    url: win.location?.href ?? '',
    hasLichessApi,
    hasAnalysisApi,
    ...readGameData(api),
    ...extra,
  };
}

/**
 * Initialize the MAIN-world bridge on `win`. Idempotent across repeated injections.
 * Returns a teardown function (primarily for unit tests).
 */
export function initLichessBridge(win: Window = window): () => void {
  const flagKey = '__secondLichessBridgeInitialized';
  const cleanupKey = '__secondLichessBridgeCleanup';
  if ((win as any)[flagKey]) {
    const existingCleanup = (win as any)[cleanupKey];
    return typeof existingCleanup === 'function' ? existingCleanup : () => {};
  }
  (win as any)[flagKey] = true;

  let disposed = false;
  let attachedApi: LichessPublicApi | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let pollAttempts = 0;

  const postSnapshot = (
    extra: Partial<Pick<LichessBridgePayload, 'fen' | 'path' | 'ply'>> = {}
  ) => {
    if (disposed) return;
    win.postMessage(buildSnapshot(win, extra), getTargetOrigin(win));
  };

  const onAnalysisChange = (fen: unknown, path: unknown) => {
    postSnapshot({
      fen: typeof fen === 'string' ? fen : undefined,
      path: typeof path === 'string' ? path : undefined,
    });
  };

  const onPly = (ply: unknown) => {
    postSnapshot({
      ply: typeof ply === 'number' && Number.isFinite(ply) ? ply : undefined,
    });
  };

  const tryAttachApi = (): boolean => {
    if (disposed || attachedApi) return Boolean(attachedApi);
    const api = getLichessApi(win);
    if (!api?.events || typeof api.events.on !== 'function') {
      return false;
    }
    attachedApi = api;
    api.events.on('analysis.change', onAnalysisChange);
    api.events.on('ply', onPly);
    postSnapshot();
    return true;
  };

  const onWindowMessage = (event: MessageEvent) => {
    if (disposed || !isSameOriginMessage(event, win)) return;
    const data = event.data as { type?: unknown; direction?: unknown } | null;
    if (!data || typeof data !== 'object') return;

    if (data.type === BRIDGE_PING_TYPE) {
      if (!attachedApi) {
        tryAttachApi();
      }
      postSnapshot();
      return;
    }

    if (data.type === BRIDGE_NAV_TYPE) {
      const dir = data.direction;
      if (typeof dir !== 'string' || !VALID_NAV_DIRECTIONS.has(dir)) return;
      const navFn = getLichessApi(win)?.analysis?.navigate?.[dir as BridgeNavDirection];
      if (typeof navFn === 'function') {
        navFn();
      }
    }
  };

  win.addEventListener('message', onWindowMessage);

  // Lichess creates the events API first and the analysis API later, after its first position
  // event, so poll for both and report again once the start position can be read.
  const hasAnalysis = () => Boolean(getLichessApi(win)?.analysis);
  if (!tryAttachApi() || !hasAnalysis()) {
    pollTimer = setInterval(() => {
      pollAttempts++;
      const wasAttached = Boolean(attachedApi);
      const ready = tryAttachApi() && hasAnalysis();
      if (ready && wasAttached) postSnapshot();
      if ((ready || pollAttempts >= MAX_POLL_ATTEMPTS) && pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }, POLL_INTERVAL_MS);
  }

  const cleanup = () => {
    disposed = true;
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    win.removeEventListener('message', onWindowMessage);
    if (attachedApi?.events && typeof attachedApi.events.off === 'function') {
      attachedApi.events.off('analysis.change', onAnalysisChange);
      attachedApi.events.off('ply', onPly);
    }
    attachedApi = null;
    delete (win as any)[flagKey];
    delete (win as any)[cleanupKey];
  };

  (win as any)[cleanupKey] = cleanup;
  return cleanup;
}

if (
  typeof window !== 'undefined' &&
  typeof document !== 'undefined' &&
  !document.getElementById('app-shell') &&
  !(typeof process !== 'undefined' && process?.env?.VITEST) &&
  (window.location?.hostname === 'lichess.org' ||
    window.location?.hostname?.endsWith('.lichess.org'))
) {
  initLichessBridge(window);
}
