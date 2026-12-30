/**
 * Live-Game Lock (Fail Closed) for Second Chess Assistant.
 *
 * Implements strict fair-play verification:
 * - Allowed: analysis boards, studies, and game pages where the site confirms the game has ended.
 * - Disallowed: active live games, puzzles, storm, racer, streak, TV, or unconfirmed games.
 * - Fail closed: if the API request fails, times out, or returns an ambiguous status -> LOCKED.
 */

import type { ApiGameData } from './types.js';

export type { ApiGameData };

export type ChessSite = 'lichess' | 'chesscom';

const SITE_ORIGINS: Record<string, ChessSite> = {
  'https://lichess.org': 'lichess',
  'https://www.chess.com': 'chesscom',
};

/** Only the real sites are trusted: other hosts, ports and plain http are never verified as safe. */
export function siteFromUrl(rawUrl: string | URL | undefined): ChessSite | null {
  try {
    return SITE_ORIGINS[new URL(rawUrl ?? '').origin] ?? null;
  } catch {
    return null;
  }
}

export type PageDetection =
  | { pageType: 'analysis'; isAllowedType: true }
  | { pageType: 'study'; isAllowedType: true }
  | { pageType: 'game'; gameId: string; isAllowedType: true }
  | { pageType: 'puzzle'; isAllowedType: false }
  | { pageType: 'other'; isAllowedType: false };

export type GameStatusResult =
  | { isFinished: true; status: string }
  | { isFinished: false; status?: string; error?: string };

export type AccessEvaluation =
  | { allowed: true; reason: string; pageType: 'analysis' | 'study' }
  | { allowed: true; reason: string; pageType: 'game'; gameId: string; status: string }
  | { allowed: false; reason: string; pageType: 'game'; gameId?: string; status?: string }
  | { allowed: false; reason: string; pageType: 'puzzle' | 'other' };

export const LOCK_OFF_MESSAGE = 'Second is off during live games. Open the game after it ends.';
export const OTHER_TAB_GAME_MESSAGE =
  'You are playing in another tab. Second is off until that game ends or you close the tab.';
export const PUZZLE_OFF_MESSAGE = 'Second is off during puzzles and tactical challenges.';
export const VERIFYING_GAME_MESSAGE = 'Checking that this game has ended.';
export const CHECK_FAILED_MESSAGE =
  'Could not check if this game has ended. Second will retry automatically, or you can reload the page.';
export const CHESSCOM_ACCESS_MESSAGE =
  'On Chess.com, click the button below to allow access. On Lichess, open a finished game, analysis board, or study.';
export const SITE_ACCESS_MESSAGE = 'Second has no access to Lichess. Click the button below to allow it.';
export const BOTH_SITES_ACCESS_MESSAGE =
  'Second has no access to Lichess or Chess.com. Click the button below to allow access.';
export const UNREADABLE_BOARD_MESSAGE =
  'Second is off because it could not read the board on this page. Try reloading the page.';
export const UNREADABLE_GAME_MESSAGE =
  'Second could not read the moves from this game. Open it in the Chess.com analysis board.';
export const OTHER_PAGE_MESSAGE = 'Open a finished game, analysis board, or study to use Second.';

/**
 * Standard Lichess game termination statuses indicating a finished game.
 */
export const FINISHED_GAME_STATUSES = new Set([
  'aborted',
  'mate',
  'resign',
  'outoftime',
  'timeout',
  'draw',
  'stalemate',
  'cheat',
  'nostart',
  'unknownfinish',
  'insufficientmaterialclaim',
  'variantend',
]);

const RESERVED_PATHS = new Set([
  'accounts',
  'activity',
  'analysis',
  'bookmark',
  'broadcast',
  'broadcasts',
  'calendar',
  'download',
  'features',
  'feedback',
  'insights',
  'marathon',
  'messages',
  'openings',
  'password',
  'patterns',
  'playoffs',
  'practice',
  'rankings',
  'register',
  'security',
  'settings',
  'sponsors',
  'streamer',
  'timeline',
  'tournament',
  'training',
  'trophies',
  'variants',
]);

const STUDY_LOBBY_SEGMENTS = new Set([
  'all',
  'by',
  'hot',
  'likes',
  'member-of',
  'mine',
  'my-studies',
  'newest',
  'popular',
  'private',
  'public',
  'search',
  'staff-picks',
  'topic',
  'updated',
]);

/**
 * chess.com numbers live and daily games separately, so the same number can be two games. The game
 * ID therefore keeps the kind: `live-123`, `daily-123`, or `any-123` when the URL does not say.
 */
const CHESSCOM_GAME_ID_RE = /^(live|daily|any)-(\d{1,20})$/;

function detectChesscomPage(rawPathname: string): PageDetection {
  const pathname = rawPathname.replace(/^\/[a-z]{2}(?:[-_][A-Za-z]{2})?(?=\/)/, ''); // e.g. /fr/analysis

  if (/^\/(?:puzzles|daily-chess-puzzle)(?:\/|$)/.test(pathname)) {
    return { pageType: 'puzzle', isAllowedType: false };
  }

  // The analysis board of a daily game also opens while that game is running, so it needs the check.
  const game =
    pathname.match(/^\/(?:analysis\/)?game\/(live|daily)\/(\d{1,20})(?:\/|$)/) ??
    pathname.match(/^\/(live|daily)\/game\/(\d{1,20})(?:\/|$)/);
  if (game) {
    return { pageType: 'game', gameId: `${game[1]}-${game[2]}`, isAllowedType: true };
  }
  const untyped = pathname.match(/^\/game\/(\d{1,20})(?:\/|$)/);
  if (untyped) {
    return { pageType: 'game', gameId: `any-${untyped[1]}`, isAllowedType: true };
  }

  // Boards that hold no game against a person: an empty board, a pasted PGN, or a finished bot game.
  if (/^\/analysis(?:$|\/game\/(?:pgn|computer)\/)/.test(pathname)) {
    return { pageType: 'analysis', isAllowedType: true };
  }

  return { pageType: 'other', isAllowedType: false };
}

/** Detects the page type from a Lichess or chess.com URL. */
export function detectPageType(rawUrl: string | URL): PageDetection {
  const site = siteFromUrl(rawUrl);
  if (!site) {
    return { pageType: 'other', isAllowedType: false };
  }

  const pathname = new URL(rawUrl).pathname.replace(/\/+$/, ''); // trim trailing slashes
  if (site === 'chesscom') return detectChesscomPage(pathname);

  // 1. Analysis board
  if (pathname === '/analysis' || pathname.startsWith('/analysis/')) {
    return { pageType: 'analysis', isAllowedType: true };
  }

  // 2. Studies (require an actual 8-char study ID; exclude /study lobby/browse pages)
  const studyMatch = pathname.match(/^\/study\/([a-zA-Z0-9]{8})(?:\/([a-zA-Z0-9]{8}))?$/);
  if (studyMatch && !STUDY_LOBBY_SEGMENTS.has(studyMatch[1].toLowerCase())) {
    return { pageType: 'study', isAllowedType: true };
  }

  // 3. Puzzles and training modes
  if (
    pathname === '/training' ||
    pathname.startsWith('/training/') ||
    pathname === '/puzzle' ||
    pathname.startsWith('/puzzle/') ||
    pathname === '/storm' ||
    pathname.startsWith('/storm/') ||
    pathname === '/streak' ||
    pathname.startsWith('/streak/') ||
    pathname === '/racer' ||
    pathname.startsWith('/racer/')
  ) {
    return { pageType: 'puzzle', isAllowedType: false };
  }

  // 4. Game pages: /:gameId, /game/:gameId, /round/:gameId (8-char game ID or 12-char with player token, optional /white, /black, or ply number)
  // Lichess game IDs are 8 alphanumeric characters (or 12 for player secret URL)
  const gameMatch = pathname.match(
    /^(?:\/game(?:\/export)?|\/round)?\/([a-zA-Z0-9]{8})(?:[a-zA-Z0-9]{4})?(?:\/(?:white|black|\d+))?(?:\/\d+)?$/
  );
  if (gameMatch) {
    const gameId = gameMatch[1];
    if (!RESERVED_PATHS.has(gameId.toLowerCase())) {
      return { pageType: 'game', gameId, isAllowedType: true };
    }
  }

  // 5. Other pages (TV, home, players, tournaments, etc.)
  return { pageType: 'other', isAllowedType: false };
}

const MAX_STATUS_CACHE_SIZE = 500;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;

const gameStatusCache = new Map<string, { result: GameStatusResult; expiresAt: number }>();
const finishedGameDataCache = new Map<string, { data: ApiGameData; expiresAt: number }>();
const inFlightStatusChecks = new Map<string, Promise<GameStatusResult>>();
const cooldownUntil: Record<ChessSite, number> = { lichess: 0, chesscom: 0 };

function setGameStatusCache(gameId: string, result: GameStatusResult, ttlMs: number): void {
  if (gameStatusCache.has(gameId)) {
    gameStatusCache.delete(gameId);
  } else if (gameStatusCache.size >= MAX_STATUS_CACHE_SIZE) {
    const oldestKey = gameStatusCache.keys().next().value;
    if (oldestKey !== undefined) gameStatusCache.delete(oldestKey);
  }
  gameStatusCache.set(gameId, { result, expiresAt: Date.now() + ttlMs });
}

/** True only when the site already confirmed that this game has ended. */
export function isGameConfirmedFinished(gameId: string): boolean {
  const cached = gameStatusCache.get(gameId);
  return Boolean(cached && cached.result.isFinished && Date.now() < cached.expiresAt);
}

/** True when the last API answer said the game was running (not an error), however old it is. */
export function wasGameLiveAtLastCheck(gameId: string): boolean {
  const result = gameStatusCache.get(gameId)?.result;
  return Boolean(result && !result.isFinished && result.status);
}

function setFinishedGameDataCache(gameId: string, data: ApiGameData, ttlMs: number): void {
  if (finishedGameDataCache.has(gameId)) {
    finishedGameDataCache.delete(gameId);
  } else if (finishedGameDataCache.size >= MAX_STATUS_CACHE_SIZE) {
    const oldestKey = finishedGameDataCache.keys().next().value;
    if (oldestKey !== undefined) finishedGameDataCache.delete(oldestKey);
  }
  finishedGameDataCache.set(gameId, { data, expiresAt: Date.now() + ttlMs });
}

export function getCachedFinishedGameData(gameId: string): ApiGameData | undefined {
  const entry = finishedGameDataCache.get(gameId);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) {
    finishedGameDataCache.delete(gameId);
    return undefined;
  }
  // Refresh LRU order
  finishedGameDataCache.delete(gameId);
  finishedGameDataCache.set(gameId, entry);
  return entry.data;
}

function parseRetryAfterMs(headers: Headers | undefined, fallbackMs: number): number {
  const raw = headers?.get?.('Retry-After');
  if (!raw) return fallbackMs;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 300_000);
  }
  return fallbackMs;
}

export function clearGameStatusCache(): void {
  gameStatusCache.clear();
  finishedGameDataCache.clear();
  inFlightStatusChecks.clear();
  cooldownUntil.lichess = 0;
  cooldownUntil.chesscom = 0;
}

/** The side that resigned, from a game in Lichess's JSON. */
export function lichessResignation(game: any): ApiGameData['resignedBy'] {
  if (game?.status !== 'resign') return undefined;
  return game.winner === 'white' ? 'black' : game.winner === 'black' ? 'white' : undefined;
}

function parseApiGameDataFromStatusPayload(data: any): ApiGameData | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const hasGameDetails =
    typeof data.moves === 'string' ||
    Boolean(data.players) ||
    Boolean(data.opening) ||
    typeof data.initialFen === 'string';
  if (!hasGameDetails) return undefined;

  const movesStr = (typeof data.moves === 'string' ? data.moves : '').trim();
  const moves = movesStr ? movesStr.split(/\s+/) : [];
  const whitePlayer = data?.players?.white?.user?.name || data?.players?.white?.userId;
  const blackPlayer = data?.players?.black?.user?.name || data?.players?.black?.userId;
  const opening = data?.opening?.name;
  const initialFen =
    typeof data?.initialFen === 'string' && data.initialFen.trim() && data.initialFen !== 'startpos'
      ? data.initialFen.trim()
      : undefined;
  const variant =
    typeof data?.variant === 'string'
      ? data.variant
      : typeof data?.variant?.key === 'string'
        ? data.variant.key
        : undefined;

  return { moves, whitePlayer, blackPlayer, opening, initialFen, variant, resignedBy: lichessResignation(data) };
}

export interface CheckGameStatusOptions {
  /**
   * When true, bypasses cached non-finished (live/error) results so a game-end
   * cue on the page can immediately re-verify termination with the site.
   * Always respects HTTP 429 rate-limit cooldowns and 24h finished-game cache.
   */
  bypassLiveCache?: boolean;
}

/** One site's answer about a game. `unclear` answers are errors: the game stays locked. */
type GameAnswer =
  | { status: string; isFinished: boolean; data?: ApiGameData }
  | { unclear: string };

type GameRequest = (url: string) => Promise<any>;

class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    readonly headers: Headers | undefined
  ) {
    super(`The site returned status ${status}`);
  }
}

async function askLichess(gameId: string, request: GameRequest): Promise<GameAnswer> {
  const data = await request(
    `https://lichess.org/game/export/${gameId}?moves=true&pgnInJson=false&clocks=false&evals=false&opening=true`
  );
  const status = (data?.status || '').toLowerCase().trim();
  if (!status) return { unclear: 'Empty status in API response' };
  if (data.id !== undefined && data.id !== gameId) return { unclear: 'API answered for another game' };
  return {
    status,
    isFinished: FINISHED_GAME_STATUSES.has(status),
    data: parseApiGameDataFromStatusPayload(data),
  };
}

const CHESSCOM_RESULTS = new Set(['1-0', '0-1', '1/2-1/2']);

/**
 * Reads the answer of the endpoint that the chess.com board itself loads. It is not documented, so
 * two fields must agree: one renamed or misread field must never unlock a running game.
 * Returns null when the answer does not describe game `id`.
 */
function readChesscomAnswer(payload: any, id: string): Exclude<GameAnswer, { unclear: string }> | null {
  const game = payload?.game;
  if (!game || typeof game !== 'object') return null;
  // String() turns [5] into "5" and throws on some objects
  if (!['string', 'number'].includes(typeof game.id) || String(game.id) !== id) return null;
  const isFinished = game.isFinished === true && CHESSCOM_RESULTS.has(game.pgnHeaders?.Result);
  return {
    isFinished,
    status: isFinished ? String(game.gameEndReason || 'finished') : 'started',
    data: { moves: [], chesscomGame: game },
  };
}

async function askChesscom(gameId: string, request: GameRequest): Promise<GameAnswer> {
  const [, kind, id] = gameId.match(CHESSCOM_GAME_ID_RE)!;
  const ask = async (type: string) =>
    readChesscomAnswer(await request(`https://www.chess.com/callback/${type}/game/${id}`), id);
  const missingIs404 = (err: unknown) => {
    if (err instanceof HttpStatusError && err.status === 404) return undefined;
    throw err;
  };

  // Without a kind in the URL the number can be a live game, a daily game or both. All must have ended.
  const answers =
    kind === 'any'
      ? await Promise.all([ask('live').catch(missingIs404), ask('daily').catch(missingIs404)])
      : [await ask(kind)];
  const games = answers.filter((game) => game !== undefined);
  if (games.length === 0 || games.includes(null)) return { unclear: 'No clear answer about this game' };
  // A live game that is still running also answers 404, so a finished daily game proves nothing here
  if (kind === 'any' && answers[0] === undefined) return { unclear: 'A live game with this number can be running' };
  return games.find((game) => !game!.isFinished) ?? games[0]!;
}

/**
 * Asks the site if a specific game has ended.
 * Fail-closed: any network failure, timeout, non-200 response, or unclear status returns isFinished: false.
 * Deduplicates in-flight calls and caches finished games for 24h, live games for 5s, and errors briefly.
 * Also caches finished-game moves and metadata from the same response to avoid a second request.
 */
export async function checkGameStatus(
  gameId: string,
  fetchFn: typeof fetch = fetch,
  options: CheckGameStatusOptions = {}
): Promise<GameStatusResult> {
  const site: ChessSite = CHESSCOM_GAME_ID_RE.test(gameId) ? 'chesscom' : 'lichess';
  if (site === 'lichess' && !/^[a-zA-Z0-9]{8}$/.test(gameId)) {
    return { isFinished: false, error: 'Invalid game ID' };
  }

  const now = Date.now();
  const cached = gameStatusCache.get(gameId);
  if (cached && now < cached.expiresAt) {
    if (cached.result.isFinished || !options.bypassLiveCache) {
      gameStatusCache.delete(gameId);
      gameStatusCache.set(gameId, cached);
      return cached.result;
    }
    gameStatusCache.delete(gameId);
  }

  if (now < cooldownUntil[site]) {
    return { isFinished: false, error: 'Rate-limit cooldown active' };
  }

  if (fetchFn === fetch) {
    const pending = inFlightStatusChecks.get(gameId);
    if (pending) return pending;
  }

  const runCheck = async (): Promise<GameStatusResult> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    const request: GameRequest = async (url) => {
      const init: RequestInit = {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      };
      const response = await (fetchFn === globalThis.fetch
        ? fetchFn.call(globalThis, url, init)
        : fetchFn(url, init));
      if (!response.ok) throw new HttpStatusError(response.status, response.headers);
      return response.json();
    };
    const fail = (error: string, ttlMs: number): GameStatusResult => {
      const result: GameStatusResult = { isFinished: false, error };
      setGameStatusCache(gameId, result, ttlMs);
      return result;
    };

    try {
      const answer = await (site === 'chesscom' ? askChesscom : askLichess)(gameId, request);
      if ('unclear' in answer) return fail(answer.unclear, 3_000);

      const { status, isFinished, data } = answer;
      // Finished games cached for 24h; live games cached for 5s.
      const ttlMs = isFinished ? 86_400_000 : 5_000;
      const result: GameStatusResult = isFinished
        ? { isFinished: true, status }
        : { isFinished: false, status };
      setGameStatusCache(gameId, result, ttlMs);
      if (isFinished && data) setFinishedGameDataCache(gameId, data, ttlMs);
      return result;
    } catch (err: any) {
      if (err instanceof HttpStatusError) {
        if (err.status !== 429) return fail(err.message, 5_000);
        const cooldownMs = parseRetryAfterMs(err.headers, DEFAULT_RATE_LIMIT_COOLDOWN_MS);
        cooldownUntil[site] = Date.now() + cooldownMs;
        return fail(err.message, Math.min(cooldownMs, 10_000));
      }
      return fail(err?.message || 'Network error fetching game status', 3_000);
    } finally {
      clearTimeout(timeoutId);
    }
  };

  const promise = runCheck();
  if (fetchFn === fetch) {
    inFlightStatusChecks.set(gameId, promise);
    promise.finally(() => {
      if (inFlightStatusChecks.get(gameId) === promise) {
        inFlightStatusChecks.delete(gameId);
      }
    });
  }
  return promise;
}

/**
 * Evaluates whether Second should be enabled or locked for the given URL.
 * Strictly fail-closed.
 */
export async function evaluatePageAccess(
  rawUrl: string | URL,
  fetchFn: typeof fetch = fetch
): Promise<AccessEvaluation> {
  const detection = detectPageType(rawUrl);

  switch (detection.pageType) {
    case 'analysis':
      return {
        allowed: true,
        reason: 'Analysis board is open for study.',
        pageType: 'analysis',
      };

    case 'study':
      return {
        allowed: true,
        reason: 'Study is open for review.',
        pageType: 'study',
      };

    case 'puzzle':
      return {
        allowed: false,
        reason: PUZZLE_OFF_MESSAGE,
        pageType: 'puzzle',
      };

    case 'game': {
      if (!detection.gameId) {
        return {
          allowed: false,
          reason: LOCK_OFF_MESSAGE,
          pageType: 'game',
        };
      }

      const statusResult = await checkGameStatus(detection.gameId, fetchFn);
      if (statusResult.isFinished) {
        return {
          allowed: true,
          reason: `Game has ended (${statusResult.status}). Review enabled.`,
          pageType: 'game',
          gameId: detection.gameId,
          status: statusResult.status,
        };
      }

      return {
        allowed: false,
        reason: statusResult.error ? CHECK_FAILED_MESSAGE : LOCK_OFF_MESSAGE,
        pageType: 'game',
        gameId: detection.gameId,
        status: statusResult.status || 'live_or_unknown',
      };
    }

    case 'other':
    default:
      return {
        allowed: false,
        reason: OTHER_PAGE_MESSAGE,
        pageType: 'other',
      };
  }
}

/** The address without query, hash and closing slash. Lichess rewrites the hash after every move. */
export function pageKeyOf(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, 'https://lichess.org');
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return rawUrl.split('#')[0].replace(/\/+$/, '');
  }
}

export function isSamePage(a: string, b: string): boolean {
  return a === b || pageKeyOf(a) === pageKeyOf(b);
}
