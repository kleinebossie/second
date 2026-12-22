/**
 * Content Script for Second Chrome Extension (injected on lichess.org).
 *
 * Implements Lichess page detection and board state extraction per PLAN.md Section 9.2:
 * 1. Detects page type from URL and DOM.
 * 2. Reads game ID, current FEN, and move list (prefers API, falls back to DOM).
 * 3. Observes move updates and communicates with extension side panel.
 */

import {
  detectPageType,
  checkGameStatus,
  getCachedFinishedGameData,
  isGameConfirmedFinished,
  wasGameLiveAtLastCheck,
  CHECK_FAILED_MESSAGE,
  LOCK_OFF_MESSAGE,
  PUZZLE_OFF_MESSAGE,
  OTHER_PAGE_MESSAGE,
  VERIFYING_GAME_MESSAGE,
} from './lock.js';
import type {
  ExtensionMessage,
  LichessGameState,
  NavigateMoveDirection,
  PageType,
} from './types.js';
import {
  fetchLichessGameApi,
  clearApiGameCache,
  type ApiGameData,
} from './api/lichessApi.js';
import {
  renderBoardHighlight,
  clearBoardHighlight,
  destroyBoardOverlay,
  hasActiveBoardHighlight,
  OVERLAY_ELEMENT_ID,
} from './boardOverlay.js';
import {
  BRIDGE_EVENT_TYPE,
  BRIDGE_NAV_TYPE,
  BRIDGE_PING_TYPE,
  type BridgeNavDirection,
  type LichessBridgePayload,
} from './lichessBridge.js';

export type { LichessGameState, PageType, ApiGameData };
export { fetchLichessGameApi, clearApiGameCache };

export interface BridgeObservedState {
  url: string;
  hasLichessApi: boolean;
  hasAnalysisApi: boolean;
  fen?: string;
  path?: string;
  ply?: number;
  hasGameData?: boolean;
  initialFen?: string;
  variant?: string;
  updatedAt: number;
}

let latestBridgeState: BridgeObservedState | null = null;
let onBridgeStateUpdated: (() => void) | null = null;

function normalizeBridgeUrlKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, 'https://lichess.org');
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return rawUrl.split('#')[0].replace(/\/+$/, '');
  }
}

export function getBridgeStateForUrl(url: string): BridgeObservedState | null {
  if (!latestBridgeState) return null;
  return isSamePage(latestBridgeState.url, url) ? latestBridgeState : null;
}

export function resetBridgeState(): void {
  latestBridgeState = null;
  onBridgeStateUpdated = null;
  invalidateMoveCaches();
  if (activeMutationObserver) {
    activeMutationObserver.disconnect();
    activeMutationObserver = null;
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('message', handleBridgeMessage);
  }
}

export function handleBridgeMessage(event: MessageEvent): void {
  if (typeof window === 'undefined' || event.source !== window) return;
  const winOrigin = window.location?.origin;
  if (winOrigin && winOrigin !== 'null' && event.origin !== winOrigin) return;

  const data = event.data as Partial<LichessBridgePayload> | null;
  if (!data || typeof data !== 'object' || data.type !== BRIDGE_EVENT_TYPE) return;

  const currentUrl = typeof data.url === 'string' && data.url ? data.url : window.location?.href ?? '';
  const prev = getBridgeStateForUrl(currentUrl);
  // FEN and path describe one position, so they are only ever replaced together.
  const hasPosition = data.fen !== undefined || data.path !== undefined;
  const nextFen = hasPosition
    ? typeof data.fen === 'string' && isLikelyFen(data.fen)
      ? data.fen.trim()
      : undefined
    : prev?.fen;
  const nextPath = hasPosition
    ? typeof data.path === 'string'
      ? data.path
      : undefined
    : prev?.path;
  const nextPly =
    typeof data.ply === 'number' && Number.isFinite(data.ply) ? data.ply : prev?.ply;
  const gameSource = typeof data.hasGameData === 'boolean' ? data : prev;
  const initialFen =
    typeof gameSource?.initialFen === 'string' && isLikelyFen(gameSource.initialFen)
      ? customStartFen(gameSource.initialFen)
      : undefined;
  const variant = typeof gameSource?.variant === 'string' ? gameSource.variant : undefined;

  const gameChanged = prev?.initialFen !== initialFen || prev?.variant !== variant;
  const changed =
    !prev ||
    prev.fen !== nextFen ||
    prev.ply !== nextPly ||
    prev.path !== nextPath ||
    prev.hasAnalysisApi !== Boolean(data.hasAnalysisApi);

  latestBridgeState = {
    url: currentUrl,
    hasLichessApi: Boolean(data.hasLichessApi),
    hasAnalysisApi: Boolean(data.hasAnalysisApi),
    fen: nextFen,
    path: nextPath,
    ply: nextPly,
    hasGameData: Boolean(gameSource?.hasGameData),
    initialFen,
    variant,
    updatedAt: Date.now(),
  };

  if (gameChanged || (changed && (data.fen !== undefined || data.ply !== undefined))) {
    onBridgeStateUpdated?.();
  }
}

/**
 * Validates that a candidate string looks like a genuine FEN rather than a share URL.
 */
export function isLikelyFen(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return false;
  return /^[prnbqkPRNBQK1-8]{1,8}(?:\/[prnbqkPRNBQK1-8]{1,8}){7}\s+[wb]\s+(?:-|[KQA-Hkqa-h]{1,4})\s+(?:-|[a-h][36])(?:\s+\d+\s+\d+)?$/.test(
    trimmed
  );
}

/** Returns the FEN only when it differs from the standard start position. */
function customStartFen(fen: string): string | undefined {
  const trimmed = fen.trim();
  return trimmed.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -') ? undefined : trimmed;
}

/** Absolute ply of a start position, matching how Lichess numbers plies. */
function startPlyOf(initialFen: string | undefined): number {
  if (!initialFen) return 0;
  const [, turn, , , , fullmove] = initialFen.split(/\s+/);
  return (Math.max(1, Number(fullmove) || 1) - 1) * 2 + (turn === 'b' ? 1 : 0);
}

const VARIANT_KEYS = new Set([
  'chess960',
  'crazyhouse',
  'antichess',
  'atomic',
  'horde',
  'kingOfTheHill',
  'racingKings',
  'threeCheck',
]);

/** Reads a non-standard variant from the board page (`main.analyse.variant-atomic`) or its URL. */
function detectVariantFromPage(url: string): string | undefined {
  const app = document.querySelector('main.analyse, .round__app');
  for (const cls of app?.classList ?? []) {
    if (cls.startsWith('variant-') && VARIANT_KEYS.has(cls.slice(8))) return cls.slice(8);
  }
  const urlKey = url.match(/\/analysis\/([A-Za-z0-9]+)/)?.[1];
  return urlKey && VARIANT_KEYS.has(urlKey) ? urlKey : undefined;
}

let cachedFenInput: HTMLInputElement | null = null;
let cachedPgnNode: (HTMLInputElement | HTMLTextAreaElement | HTMLElement) | null = null;
let cachedBoardWrap: Element | null = null;
let cachedWhitePlayerEl: Element | null = null;
let cachedBlackPlayerEl: Element | null = null;
let cachedOpeningEl: Element | null = null;
let cachedPlayerOrientation: boolean | null = null;
const pgnInitialFenCache = new WeakMap<Element, { text: string; fen: string | undefined }>();

function extractInitialFenFromPgnNode(
  node: HTMLInputElement | HTMLTextAreaElement | HTMLElement
): string | undefined {
  const raw = 'value' in node && typeof node.value === 'string' ? node.value : node.textContent || '';
  const cached = pgnInitialFenCache.get(node);
  if (cached && cached.text === raw) {
    return cached.fen;
  }
  let fen: string | undefined;
  if (raw.includes('[FEN')) {
    const match = raw.match(/\[FEN\s+"([^"]+)"\]/);
    if (match && isLikelyFen(match[1])) {
      fen = match[1].trim();
    }
  }
  pgnInitialFenCache.set(node, { text: raw, fen });
  return fen;
}

/**
 * Extracts a custom starting FEN for `/analysis/fromPosition/...`,
 * `/analysis/standard/<FEN>`, `/analysis/<FEN>`, or PGN `[FEN "..."]` headers
 * when the game does not begin from the standard setup.
 */
export function extractInitialFenFromUrlAndDom(url?: string): string | undefined {
  if (url) {
    try {
      const parsed = new URL(url, 'https://lichess.org');
      const markers = ['/analysis/fromPosition/', '/analysis/standard/', '/analysis/'];
      for (const marker of markers) {
        const idx = parsed.pathname.indexOf(marker);
        if (idx !== -1) {
          const raw = decodeURIComponent(parsed.pathname.slice(idx + marker.length))
            .replace(/_/g, ' ')
            .trim();
          if (isLikelyFen(raw)) {
            return raw;
          }
        }
      }
    } catch {
      // ignore invalid URL
    }
  }

  if (typeof document !== 'undefined') {
    if (cachedPgnNode && cachedPgnNode.isConnected) {
      return extractInitialFenFromPgnNode(cachedPgnNode);
    }
    const pgnNodes = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLElement>(
      'textarea.pgn, .pgn textarea, .analyse__underboard textarea, .study__share textarea, .pgn .copyable'
    );
    if (pgnNodes.length === 1) {
      cachedPgnNode = pgnNodes[0];
      return extractInitialFenFromPgnNode(pgnNodes[0]);
    }
    for (const node of pgnNodes) {
      const fen = extractInitialFenFromPgnNode(node);
      if (fen) {
        cachedPgnNode = node;
        return fen;
      }
    }
  }

  return undefined;
}

/**
 * Extracts current board FEN from Lichess DOM.
 * Returns `undefined` when no FEN input or meta tag is mounted (e.g. study with Share tab closed)
 * so custom-FEN studies are never corrupted by a fake starting-position fallback.
 */
export function extractFenFromDom(): string | undefined {
  if (typeof document === 'undefined') {
    return undefined;
  }

  if (cachedFenInput && cachedFenInput.isConnected) {
    if (cachedFenInput.value && isLikelyFen(cachedFenInput.value)) {
      return cachedFenInput.value.trim();
    }
  }

  // 1. Try explicit FEN inputs before generic copyable inputs (which also hold share URLs)
  const fenInputs = document.querySelectorAll<HTMLInputElement>(
    '.analyse__fen input, .study__fen input, input.fen, input.copyable'
  );
  for (const input of fenInputs) {
    if (input.value && isLikelyFen(input.value)) {
      cachedFenInput = input;
      return input.value.trim();
    }
  }

  // 2. Try looking in meta tags
  const metaFen = document.querySelector('meta[name="chess-fen"]');
  if (metaFen) {
    const content = metaFen.getAttribute('content');
    if (content && isLikelyFen(content)) return content.trim();
  }

  return undefined;
}

interface DomMoveNode {
  el: HTMLElement;
  san: string;
  path?: string;
  inVariation: boolean;
  isMainline: boolean;
  mainlineIndex: number;
}

const VARIATION_CONTAINER_TAGS = new Set(['INTERRUPT', 'LINES', 'LINE', 'INLINE', 'VARIATION']);

/**
 * Locates the primary Lichess move-list element.
 *
 * Lichess renders the analysis tree as `tview2-inline` or `tview2-column`
 * inside `.analyse__moves`, and renders standard game/round move lists inside
 * `.rm6`, `.game__moves`, or `l4x`.
 */
let cachedMoveScope: HTMLElement | null = null;

function findMoveListScope(): ParentNode | null {
  if (typeof document === 'undefined') return null;
  if (cachedMoveScope && cachedMoveScope.isConnected) {
    return cachedMoveScope;
  }
  const analysisMoves = document.querySelector<HTMLElement>('.analyse__moves');
  if (analysisMoves) {
    cachedMoveScope = analysisMoves.querySelector<HTMLElement>('.tview2') || analysisMoves;
    return cachedMoveScope;
  }
  cachedMoveScope =
    document.querySelector<HTMLElement>('.tview2') ||
    document.querySelector<HTMLElement>('.rm6') ||
    document.querySelector<HTMLElement>('.game__moves') ||
    document.querySelector<HTMLElement>('.round__app l4x') ||
    document.querySelector<HTMLElement>('l4x');
  return cachedMoveScope;
}

function isInVariation(node: Element, scope: ParentNode): boolean {
  let el: Element | null = node.parentElement;
  while (el) {
    if (VARIATION_CONTAINER_TAGS.has(el.tagName)) return true;
    if (el.parentNode === scope) break;
    el = el.parentElement;
  }
  return false;
}

const sanExtractionCache = new WeakMap<Element, { text: string; san: string }>();
const IGNORED_SAN_CHILD_TAGS = new Set(['EVAL', 'GLYPH', 'INDEX', 'SAN']);

/**
 * Extracts text from a move node while skipping nested eval/glyph/index children
 * without allocating a DOM clone.
 */
function collectDirectSanText(node: Element): string {
  let out = '';
  const children = node.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.nodeType === 3) {
      out += child.nodeValue || '';
    } else if (child.nodeType === 1) {
      const el = child as Element;
      if (
        IGNORED_SAN_CHILD_TAGS.has(el.tagName) ||
        el.classList.contains('eval') ||
        el.classList.contains('glyph') ||
        el.classList.contains('index')
      ) {
        continue;
      }
      out += collectDirectSanText(el);
    }
  }
  return out;
}

function findSanChildElement(node: Element): Element | null {
  const children = node.children;
  for (let i = 0; i < children.length; i++) {
    if (children[i].tagName === 'SAN') return children[i];
  }
  if (children.length > 0 && 'getElementsByTagName' in node) {
    const nested = node.getElementsByTagName('san');
    if (nested.length > 0) return nested[0];
  }
  return null;
}

/**
 * Extracts clean SAN from a Lichess move node. Lichess nests `<index>`,
 * `<glyph>` and `<eval>` inside each `<move>`, so reading textContent directly
 * would contaminate the move list.
 */
function extractSanFromNode(node: Element): string {
  const sanEl = findSanChildElement(node);
  if (sanEl) {
    const sanText = sanEl.textContent || '';
    const cached = sanExtractionCache.get(node);
    if (cached && cached.text === sanText) {
      return cached.san;
    }
    const clean = sanText
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/(?:[\+\-−]\d+(?:\.\d+)?|#[+\-−]?\d+)\s*$/g, '')
      .replace(/[?!]+$/g, '')
      .trim();
    sanExtractionCache.set(node, { text: sanText, san: clean });
    return clean;
  }

  const rawText = node.textContent || '';
  const cached = sanExtractionCache.get(node);
  if (cached && cached.text === rawText) {
    return cached.san;
  }

  const raw = node.childNodes.length > 0 ? collectDirectSanText(node) : rawText;

  const clean = raw
    .replace(/\s+/g, ' ')
    .trim()
    // Strip trailing engine evaluation text (+0.2, -1.5, #3)
    .replace(/(?:[\+\-−]\d+(?:\.\d+)?|#[+\-−]?\d+)\s*$/g, '')
    // Strip move quality glyphs (?!, ?, !, etc.)
    .replace(/[?!]+$/g, '')
    .trim();

  sanExtractionCache.set(node, { text: rawText, san: clean });
  return clean;
}

interface ParsedMoveCache {
  scope: ParentNode;
  elements: HTMLElement[];
  liveMoveCollection: HTMLCollectionOf<Element> | null;
  hasMainlineClass: boolean;
  nodes: DomMoveNode[];
  mainlineNodes: DomMoveNode[];
  moves: string[];
  nodeByEl: Map<HTMLElement, DomMoveNode>;
  byPath: Map<string, DomMoveNode>;
}

let lastParsedMoveCache: ParsedMoveCache | null = null;

function elementsMatchCache(elements: ArrayLike<Element>, cached: HTMLElement[]): boolean {
  if (elements.length !== cached.length) return false;
  for (let i = 0; i < elements.length; i++) {
    if (elements[i] !== cached[i]) return false;
  }
  return true;
}

function collectMoveElements(scope: ParentNode): {
  elements: HTMLElement[];
  liveMoveCollection: HTMLCollectionOf<Element> | null;
} {
  if ('getElementsByTagName' in scope) {
    const live = (scope as Element).getElementsByTagName('move');
    if (live.length > 0) {
      const elements = new Array<HTMLElement>(live.length);
      for (let i = 0; i < live.length; i++) {
        elements[i] = live[i] as HTMLElement;
      }
      return { elements, liveMoveCollection: live };
    }
  } else {
    const moveEls = scope.querySelectorAll<HTMLElement>('move');
    if (moveEls.length > 0) {
      return { elements: Array.from(moveEls), liveMoveCollection: null };
    }
  }
  // Older markup / round-view variants still used on some Lichess surfaces.
  return {
    elements: Array.from(
      scope.querySelectorAll<HTMLElement>(
        ':scope > kwdb, :scope > m2, :scope > u5i, l4x > kwdb, rm6 > m2, u8t > u5i'
      )
    ),
    liveMoveCollection: null,
  };
}

const ACTIVE_MOVE_SELECTOR =
  'move.active, move.a1t, kwdb.active, kwdb.a1t, m2.active, m2.a1t, u5i.active, u5i.a1t';
const MOVE_CONTAINER_SELECTOR =
  '.tview2, .analyse__moves, .rm6, .game__moves, l4x, .analyse__fen, .study__fen';

/**
 * Finds the move on the board. Only `.active` counts: Lichess also marks a `.current` move
 * (last game move, or the mistake being retried) that is not necessarily on the board.
 */
function findActiveCachedNode(
  scope: ParentNode,
  cache: ParsedMoveCache
): { activeEl: HTMLElement | null; activeNode: DomMoveNode | undefined } {
  if ('getElementsByClassName' in scope) {
    const elScope = scope as Element;
    const actives = elScope.getElementsByClassName('active');
    for (let i = 0; i < actives.length; i++) {
      const el = actives[i] as HTMLElement;
      const node = cache.nodeByEl.get(el);
      if (node) return { activeEl: el, activeNode: node };
    }
    const a1ts = elScope.getElementsByClassName('a1t');
    for (let i = 0; i < a1ts.length; i++) {
      const el = a1ts[i] as HTMLElement;
      const node = cache.nodeByEl.get(el);
      if (node) return { activeEl: el, activeNode: node };
    }
    return { activeEl: null, activeNode: undefined };
  }

  const activeEl = scope.querySelector<HTMLElement>(ACTIVE_MOVE_SELECTOR);
  return {
    activeEl,
    activeNode: activeEl ? cache.nodeByEl.get(activeEl) : undefined,
  };
}

function getMoveNodesWithFastPath(scope: ParentNode): {
  nodes: DomMoveNode[];
  mainlineNodes: DomMoveNode[];
  moves: string[];
  byPath: Map<string, DomMoveNode>;
  activeNode?: DomMoveNode;
} {
  let collectedElements: HTMLElement[] | null = null;
  let collectedLive: HTMLCollectionOf<Element> | null = null;

  if (lastParsedMoveCache && lastParsedMoveCache.scope === scope) {
    const firstEl = lastParsedMoveCache.elements[0] ?? null;
    const connected = !firstEl || firstEl.isConnected;
    let matches = false;

    if (connected && lastParsedMoveCache.liveMoveCollection) {
      const cachedEls = lastParsedMoveCache.elements;
      if (lastParsedMoveCache.liveMoveCollection.length === cachedEls.length) {
        matches = true;
        for (let i = 0; i < cachedEls.length; i++) {
          if (!cachedEls[i].isConnected) {
            matches = false;
            break;
          }
        }
      }
    } else if (connected) {
      const collected = collectMoveElements(scope);
      collectedElements = collected.elements;
      collectedLive = collected.liveMoveCollection;
      matches = elementsMatchCache(collectedElements, lastParsedMoveCache.elements);
    }

    if (matches) {
      const { activeEl, activeNode } = findActiveCachedNode(scope, lastParsedMoveCache);
      // Verify Snabbdom didn't reuse this active element in-place with mutated path, SAN, or mainline class
      const activeIntact =
        !activeEl ||
        Boolean(
          activeNode &&
            activeNode.path === (activeEl.getAttribute('p') || activeEl.dataset.path || undefined) &&
            activeNode.san === extractSanFromNode(activeEl) &&
            (!lastParsedMoveCache.hasMainlineClass ||
              activeNode.isMainline === activeEl.classList.contains('mainline'))
        );
      if (activeIntact) {
        return {
          nodes: lastParsedMoveCache.nodes,
          mainlineNodes: lastParsedMoveCache.mainlineNodes,
          moves: lastParsedMoveCache.moves,
          byPath: lastParsedMoveCache.byPath,
          activeNode,
        };
      }
    }
  }

  let elements: HTMLElement[];
  let liveMoveCollection: HTMLCollectionOf<Element> | null;
  if (collectedElements !== null) {
    elements = collectedElements;
    liveMoveCollection = collectedLive;
  } else {
    const collected = collectMoveElements(scope);
    elements = collected.elements;
    liveMoveCollection = collected.liveMoveCollection;
  }

  let hasMainlineClass = false;
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (el.tagName === 'MOVE' && el.classList.contains('mainline')) {
      hasMainlineClass = true;
      break;
    }
  }

  const nodes: DomMoveNode[] = [];
  const mainlineNodes: DomMoveNode[] = [];
  const moves: string[] = [];
  const nodeByEl = new Map<HTMLElement, DomMoveNode>();
  const byPath = new Map<string, DomMoveNode>();
  let firstActive: DomMoveNode | undefined;

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (el.classList.contains('empty')) continue;

    const san = extractSanFromNode(el);
    if (!san || /^\d+\.?$/.test(san)) continue;

    const inVariation = isInVariation(el, scope);
    // In inline view, `.mainline` is the ground truth. In column/legacy view,
    // anything outside a variation container belongs to the mainline.
    const isMainline = hasMainlineClass ? el.classList.contains('mainline') : !inVariation;
    const isActive = el.classList.contains('active') || el.classList.contains('a1t');
    const path = el.getAttribute('p') || el.dataset.path || undefined;

    const node: DomMoveNode = {
      el,
      san,
      path,
      inVariation,
      isMainline,
      mainlineIndex: isMainline ? mainlineNodes.length : -1,
    };
    nodes.push(node);
    nodeByEl.set(el, node);
    if (path) {
      const existing = byPath.get(path);
      if (!existing || (node.isMainline && !existing.isMainline)) {
        byPath.set(path, node);
      }
    }
    if (isActive && !firstActive) firstActive = node;
    if (isMainline) {
      mainlineNodes.push(node);
      moves.push(san);
    }
  }

  lastParsedMoveCache = {
    scope,
    elements,
    liveMoveCollection,
    hasMainlineClass,
    nodes,
    mainlineNodes,
    moves,
    nodeByEl,
    byPath,
  };

  return { nodes, mainlineNodes, moves, byPath, activeNode: firstActive };
}

/**
 * Rebuilds the full move sequence leading to `activePath` from pre-indexed Lichess tree
 * paths in O(depth). Each path segment is two characters, one per ply.
 */
function buildLineFromPath(byPath: Map<string, DomMoveNode>, activePath: string): string[] | undefined {
  if (!activePath || activePath.length % 2 !== 0) return undefined;

  const line: string[] = [];
  for (let length = 2; length <= activePath.length; length += 2) {
    const node = byPath.get(activePath.slice(0, length));
    if (!node) return undefined;
    line.push(node.san);
  }
  return line.length > 0 ? line : undefined;
}

/**
 * Extracts the game's mainline move list and the line currently on the board.
 *
 * The previous implementation selected every `move` node, which also pulled in
 * the user's variation lines. That shifted all later plies and made the
 * extension analyze a completely different move. This version keeps variations
 * separate from the game mainline and uses Lichess's `p` tree paths to resolve
 * the selected line precisely.
 */
export function extractMovesFromDom(): {
  moves: string[];
  selectedMoveSan?: string;
  activePly?: number;
  activeLine?: string[];
  activePath?: string;
  activeIsVariation?: boolean;
} {
  if (typeof document === 'undefined') {
    return { moves: [] };
  }

  const scope = findMoveListScope();
  if (!scope) {
    return { moves: [] };
  }

  const { moves, byPath, activeNode } = getMoveNodesWithFastPath(scope);

  let selectedMoveSan: string | undefined;
  let activePly: number | undefined;
  let activeLine: string[] | undefined;
  let activePath: string | undefined;
  let activeIsVariation: boolean | undefined;

  if (activeNode) {
    selectedMoveSan = activeNode.san;
    activePath = activeNode.path;
    activeIsVariation = !activeNode.isMainline;

    if (activePath) {
      activeLine = buildLineFromPath(byPath, activePath);
      if (activeLine && activeLine.length > 0) {
        activePly = activeLine.length;
      } else {
        // Path exists but the line could not be reconstructed (e.g. collapsed
        // ancestors). Fall back to its depth for mainline positions only.
        const depth = activePath.length / 2;
        if (!activeIsVariation) activePly = depth;
      }
    }

    if (!activePly && activeNode.isMainline) {
      const index = activeNode.mainlineIndex;
      if (index >= 0) {
        activePly = index + 1;
        activeLine = moves.slice(0, activePly);
      }
    }
  }

  // When a DOM move list exists with no active move, the board is at the starting position
  // (ply 0). The URL hash is not used here: Lichess updates it up to a second later.
  if (!activeNode && activePly === undefined && moves.length > 0) {
    activePly = 0;
    activeLine = [];
    selectedMoveSan = undefined;
  }

  return {
    moves,
    selectedMoveSan,
    activePly,
    activeLine,
    activePath,
    activeIsVariation,
  };
}

const GAME_END_STATUS_RE =
  /\b(?:checkmate|mate|resigned|resign|time\s*out|out\s*of\s*time|draw|stalemate|aborted|victory|cheat|canceled|cancelled|threefold|insufficient)\b/i;

/**
 * Detects Lichess DOM cues indicating that a previously live game has ended.
 * Note: This NEVER unlocks Second on its own (strictly fail-closed); it only
 * triggers a fresh Lichess API verification with `bypassLiveCache: true`.
 */
export function hasLichessGameEndCueInDom(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('.result-wrap .result, .result-wrap .status, .rcontrols .follow-up')) {
    return true;
  }
  const statusNodes = document.querySelectorAll('.game__meta .status, .round__app .status, .rcontrols .status');
  for (const node of statusNodes) {
    if (GAME_END_STATUS_RE.test(node.textContent || '')) {
      return true;
    }
  }
  return false;
}

/**
 * Steps the Lichess board to the requested move direction or mainline ply.
 * Returns true if a navigation action was dispatched.
 */
export function navigateLichessMove(direction: NavigateMoveDirection, ply?: number): boolean {
  if (typeof document === 'undefined') return false;

  const clickFirstEnabled = (selectors: string[]): boolean => {
    for (const sel of selectors) {
      const btn = document.querySelector<HTMLButtonElement>(sel);
      if (btn && !btn.disabled && !btn.classList.contains('disabled')) {
        btn.click();
        return true;
      }
    }
    return false;
  };

  if (direction === 'ply' && typeof ply === 'number' && Number.isFinite(ply)) {
    const targetPly = Math.max(0, Math.floor(ply));
    if (targetPly === 0) {
      return navigateLichessMove('first');
    }
    const scope = findMoveListScope();
    if (scope) {
      const { mainlineNodes } = getMoveNodesWithFastPath(scope);
      const targetNode = mainlineNodes[targetPly - 1];
      if (targetNode?.el) {
        targetNode.el.click();
        return true;
      }
    }
    return false;
  }

  // 1. Prefer Lichess's official public JS API (window.lichess.analysis.navigate) when available
  if (direction !== 'ply' && typeof window !== 'undefined') {
    const bridge = getBridgeStateForUrl(window.location.href);
    if (bridge?.hasAnalysisApi) {
      const origin = window.location?.origin;
      window.postMessage(
        { type: BRIDGE_NAV_TYPE, direction: direction as BridgeNavDirection },
        origin && origin !== 'null' ? origin : '*'
      );
      return true;
    }
  }

  // 2. Prefer Lichess's native transport controls when present
  const actMap: Record<Exclude<NavigateMoveDirection, 'ply'>, string[]> = {
    first: [
      '.analyse__controls button[data-act="first"]',
      '.rcontrols button[data-act="first"]',
      '.replay button[data-act="first"]',
      'button.fbt[data-act="first"]',
      'button[data-act="first"]',
    ],
    prev: [
      '.analyse__controls button[data-act="prev"]',
      '.rcontrols button[data-act="prev"]',
      '.replay button[data-act="prev"]',
      'button.fbt[data-act="prev"]',
      'button[data-act="prev"]',
    ],
    next: [
      '.analyse__controls button[data-act="next"]',
      '.rcontrols button[data-act="next"]',
      '.replay button[data-act="next"]',
      'button.fbt[data-act="next"]',
      'button[data-act="next"]',
    ],
    last: [
      '.analyse__controls button[data-act="last"]',
      '.rcontrols button[data-act="last"]',
      '.replay button[data-act="last"]',
      'button.fbt[data-act="last"]',
      'button[data-act="last"]',
    ],
  };

  if (direction !== 'ply' && clickFirstEnabled(actMap[direction])) {
    return true;
  }

  // 2. Fall back to clicking adjacent mainline move nodes directly in the DOM
  const scope = findMoveListScope();
  if (scope && direction !== 'ply') {
    const { mainlineNodes, activeNode } = getMoveNodesWithFastPath(scope);
    if (mainlineNodes.length > 0) {
      const activeIdx = activeNode ? mainlineNodes.indexOf(activeNode) : -1;
      if (direction === 'last') {
        mainlineNodes[mainlineNodes.length - 1].el.click();
        return true;
      }
      if (direction === 'next') {
        const nextIdx = activeIdx >= 0 ? Math.min(activeIdx + 1, mainlineNodes.length - 1) : 0;
        if (nextIdx !== activeIdx) {
          mainlineNodes[nextIdx].el.click();
          return true;
        }
      }
      if (direction === 'prev' && activeIdx > 0) {
        mainlineNodes[activeIdx - 1].el.click();
        return true;
      }
    }
  }

  // 3. Final fallback: dispatch Lichess's standard keyboard shortcuts
  if (direction !== 'ply') {
    const keyMap: Record<Exclude<NavigateMoveDirection, 'ply'>, string> = {
      prev: 'ArrowLeft',
      next: 'ArrowRight',
      first: 'ArrowUp',
      last: 'ArrowDown',
    };
    const key = keyMap[direction];
    const target = document.body || document.documentElement;
    if (target) {
      const evt = new KeyboardEvent('keydown', {
        key,
        code: key,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(evt);
      return true;
    }
  }

  return false;
}

function isSamePage(a: string, b: string): boolean {
  return a === b || normalizeBridgeUrlKey(a) === normalizeBridgeUrlKey(b);
}

/**
 * Fail-closed veto for analysis and study URLs: the address looks safe, but the page shows a
 * running broadcast, a round board or a puzzle. This can only lock, never unlock.
 */
function hasUnsafePageInDom(pageType: PageType): boolean {
  if (typeof document === 'undefined' || (pageType !== 'analysis' && pageType !== 'study')) return false;
  return document.querySelector('main.is-relay, .round__app, main.puzzle, .storm, .racer') !== null;
}

export interface GetLichessGameStateOptions {
  bypassLiveCache?: boolean;
}

/**
 * Query full game state. Prefers Lichess API for games, falls back to DOM.
 */
export async function getLichessGameState(
  fetchFn: typeof fetch = fetch,
  options: GetLichessGameStateOptions = {}
): Promise<LichessGameState> {
  const url = typeof window !== 'undefined' ? window.location.href : 'https://lichess.org';
  const detection = detectPageType(url);

  let isAllowed = false;
  let lockReason: string | undefined;
  let whitePlayer: string | undefined;
  let blackPlayer: string | undefined;
  let opening: string | undefined;
  let apiMoves: string[] | undefined;
  let apiInitialFen: string | undefined;
  let variant: string | undefined;

  if (detection.pageType === 'puzzle') {
    return {
      url,
      pageType: 'puzzle',
      isAllowed: false,
      lockReason: PUZZLE_OFF_MESSAGE,
      timestamp: Date.now(),
    };
  }

  if (detection.pageType === 'other' || hasUnsafePageInDom(detection.pageType)) {
    return {
      url,
      pageType: 'other',
      isAllowed: false,
      lockReason: OTHER_PAGE_MESSAGE,
      timestamp: Date.now(),
    };
  }

  if (detection.pageType === 'analysis' || detection.pageType === 'study') {
    isAllowed = true;
  } else if (detection.pageType === 'game' && detection.gameId) {
    const status = await checkGameStatus(detection.gameId, fetchFn, {
      bypassLiveCache: options.bypassLiveCache,
    });
    const apiData = status.isFinished
      ? (getCachedFinishedGameData(detection.gameId) ??
        (await fetchLichessGameApi(detection.gameId, fetchFn)))
      : null;
    // The page may have moved on while the API answered; never report the old page's result.
    if (typeof window !== 'undefined' && !isSamePage(window.location.href, url)) {
      return getLichessGameState(fetchFn, options);
    }
    if (status.isFinished) {
      isAllowed = true;
      if (apiData) {
        if (apiData.moves.length > 0) apiMoves = apiData.moves;
        if (apiData.whitePlayer) whitePlayer = apiData.whitePlayer;
        if (apiData.blackPlayer) blackPlayer = apiData.blackPlayer;
        if (apiData.opening) opening = apiData.opening;
        if (apiData.initialFen) apiInitialFen = apiData.initialFen;
        if (apiData.variant) variant = apiData.variant;
      }
    } else {
      return {
        url,
        pageType: 'game',
        gameId: detection.gameId,
        isAllowed: false,
        lockReason: status.error ? CHECK_FAILED_MESSAGE : LOCK_OFF_MESSAGE,
        timestamp: Date.now(),
      };
    }
  }

  // Fallback to DOM player extraction if API did not provide them.
  if (typeof document !== 'undefined') {
    if (!cachedBoardWrap || !cachedBoardWrap.isConnected) {
      cachedBoardWrap = document.querySelector('.cg-wrap');
    }
    const isFlipped = Boolean(cachedBoardWrap?.classList.contains('orientation-black'));
    if (cachedPlayerOrientation !== isFlipped) {
      cachedWhitePlayerEl = null;
      cachedBlackPlayerEl = null;
      cachedPlayerOrientation = isFlipped;
    }

    if (!whitePlayer) {
      let pWhite = cachedWhitePlayerEl?.isConnected ? cachedWhitePlayerEl : null;
      if (!pWhite) {
        pWhite =
          document.querySelector(
            '.game__meta .user-link.white, .game__meta .player.white .user-link, .player.white .username'
          ) ||
          document.querySelector(
            isFlipped ? '.ruser-top .user-link' : '.ruser-bottom .user-link'
          );
        if (pWhite) cachedWhitePlayerEl = pWhite;
      }
      if (pWhite) whitePlayer = pWhite.textContent?.trim();
    }
    if (!blackPlayer) {
      let pBlack = cachedBlackPlayerEl?.isConnected ? cachedBlackPlayerEl : null;
      if (!pBlack) {
        pBlack =
          document.querySelector(
            '.game__meta .user-link.black, .game__meta .player.black .user-link, .player.black .username'
          ) ||
          document.querySelector(
            isFlipped ? '.ruser-bottom .user-link' : '.ruser-top .user-link'
          );
        if (pBlack) cachedBlackPlayerEl = pBlack;
      }
      if (pBlack) blackPlayer = pBlack.textContent?.trim();
    }
    if (!opening) {
      let domOpening = cachedOpeningEl?.isConnected ? cachedOpeningEl : null;
      if (!domOpening) {
        domOpening = document.querySelector(
          '.game__meta .opening, .analyse__wiki .title, .copyables .opening'
        );
        if (domOpening) cachedOpeningEl = domOpening;
      }
      if (domOpening) opening = domOpening.textContent?.trim();
    }
  }

  const bridge = getBridgeStateForUrl(url);
  const domMovesResult = extractMovesFromDom();
  // Lichess throttles position events, so its FEN counts only while it is for the selected move.
  const bridgeFenIsCurrent =
    domMovesResult.moves.length === 0 ||
    bridge?.path === (domMovesResult.activePath ?? (domMovesResult.selectedMoveSan ? undefined : ''));
  const fen = (bridgeFenIsCurrent ? bridge?.fen : undefined) || extractFenFromDom();
  // The loaded game is the best source: a PGN import can leave an old FEN in the URL.
  const initialFen =
    apiInitialFen ||
    (bridge?.hasGameData ? bridge.initialFen : extractInitialFenFromUrlAndDom(url));
  if (!variant) {
    const pageVariant =
      bridge?.variant ?? (typeof document !== 'undefined' ? detectVariantFromPage(url) : undefined);
    if (pageVariant !== 'standard') variant = pageVariant;
  }
  let moves = apiMoves && apiMoves.length > 0 ? apiMoves : domMovesResult.moves;

  let activePly = domMovesResult.activePly;
  let selectedMoveSan = domMovesResult.selectedMoveSan;
  let activeLine = domMovesResult.activeLine;
  const activePath = domMovesResult.activePath;
  const activeIsVariation = domMovesResult.activeIsVariation;

  // When the DOM could not give the full line to a mainline move, rebuild it from the
  // API move list. A complete tree path is exact and wins: the user may have promoted
  // their own line over the game's moves.
  const domLineIsComplete = Boolean(
    activePath && activeLine && activeLine.length * 2 === activePath.length
  );
  if (
    !domLineIsComplete &&
    apiMoves &&
    apiMoves.length > 0 &&
    selectedMoveSan &&
    !activeIsVariation &&
    activePly &&
    activePly > 0 &&
    activePly <= apiMoves.length
  ) {
    if (apiMoves[activePly - 1] === selectedMoveSan) {
      activeLine = apiMoves.slice(0, activePly);
    } else {
      const candidates = apiMoves
        .map((san, index) => (san === selectedMoveSan ? index + 1 : -1))
        .filter((ply) => ply > 0);
      if (candidates.length === 1) {
        activePly = candidates[0];
        activeLine = apiMoves.slice(0, activePly);
      }
    }
  }

  // If the selected move is a variation but its line could not be rebuilt, offer only
  // the board position. A game move with the same name would be a different move.
  if (activeIsVariation && (!activeLine || activeLine.length === 0)) {
    activePly = undefined;
    selectedMoveSan = undefined;
    moves = [];
  }

  // If DOM had no move list at all, use the ply Lichess reports (round pages scramble their
  // move list markup), then the hash ply, then the final move from API moves.
  if (activePly === undefined && !selectedMoveSan && moves.length > 0 && !activeIsVariation) {
    let reportedPly: number | undefined;
    if (typeof document !== 'undefined' && document.querySelector('.round__app')) {
      reportedPly = bridge?.ply;
    }
    if (reportedPly === undefined && typeof window !== 'undefined') {
      const hashMatch = window.location?.hash.match(/^#(\d+)$/);
      if (hashMatch) reportedPly = parseInt(hashMatch[1], 10);
    }
    const linePly = reportedPly === undefined ? undefined : reportedPly - startPlyOf(initialFen);
    if (linePly === 0) {
      activePly = 0;
      activeLine = [];
      selectedMoveSan = undefined;
    } else if (linePly && linePly > 0 && linePly <= moves.length) {
      activePly = linePly;
      activeLine = moves.slice(0, linePly);
      selectedMoveSan = moves[linePly - 1];
    } else {
      selectedMoveSan = moves[moves.length - 1];
      activePly = moves.length;
      activeLine = [...moves];
    }
  } else if (!selectedMoveSan && activePly && activePly > 0 && moves.length >= activePly) {
    selectedMoveSan = moves[activePly - 1];
  }

  return {
    url,
    pageType: detection.pageType,
    gameId: detection.pageType === 'game' ? detection.gameId : undefined,
    isAllowed,
    lockReason,
    fen,
    initialFen,
    variant,
    moves,
    selectedMoveSan,
    activePly,
    activeLine,
    activePath,
    activeIsVariation,
    whitePlayer,
    blackPlayer,
    opening,
    timestamp: Date.now(),
  };
}

let broadcastSequenceId = 0;
let lastBroadcastSignature: string | null = null;
let sidepanelListening = true;
let lastObservedAllowed = false;
let lastAllowedUrl = '';
/** A provisional lock was sent, so the panel still needs the real result even if it is unchanged. */
let provisionalLockSent = false;
/** Move that was selected when the current arrows were drawn. */
let highlightedMoveKey: string | null = null;
let lastLockedLiveGameId: string | null = null;
let lastLiveCheckAt = 0;
let gameEndRecheckAttempts = 0;
let gameEndRecheckTimer: ReturnType<typeof setTimeout> | null = null;
let lastGameEndRecheckAt = 0;

const MAX_GAME_END_RECHECK_ATTEMPTS = 3;
const GAME_END_RECHECK_COOLDOWN_MS = 2000;
/** Without a game-end cue, board changes in a live game ask the API again at most this often. */
const LIVE_GAME_RECHECK_MS = 20_000;

/** Wait times before the next try when Lichess could not be asked about a game. */
const CHECK_RETRY_DELAYS_MS = [3_000, 10_000, 30_000, 60_000, 120_000];
let checkRetryTimer: ReturnType<typeof setTimeout> | null = null;
let checkRetryAttempts = 0;

function clearCheckRetry(): void {
  if (checkRetryTimer !== null) clearTimeout(checkRetryTimer);
  checkRetryTimer = null;
  checkRetryAttempts = 0;
}

/** The page stays locked after a failed check. Ask again later, so that a finished game still opens. */
function scheduleCheckRetry(): void {
  if (checkRetryTimer !== null) return;
  // After the first tries, keep asking at the last, slowest pace while the panel is open
  const delay = CHECK_RETRY_DELAYS_MS[Math.min(checkRetryAttempts++, CHECK_RETRY_DELAYS_MS.length - 1)];
  checkRetryTimer = setTimeout(() => {
    checkRetryTimer = null;
    if (sidepanelListening && lastLockedLiveGameId) void broadcastState({ bypassLiveCache: true });
  }, delay);
}

function clearGameEndRecheckState(): void {
  clearCheckRetry();
  if (gameEndRecheckTimer !== null) {
    clearTimeout(gameEndRecheckTimer);
    gameEndRecheckTimer = null;
  }
  gameEndRecheckAttempts = 0;
  lastGameEndRecheckAt = 0;
}

function computeBroadcastSignature(state: LichessGameState): string {
  return [
    normalizeBridgeUrlKey(state.url), // without the hash, which Lichess rewrites after every move
    state.pageType,
    state.gameId ?? '',
    state.isAllowed ? '1' : '0',
    state.lockReason ?? '',
    state.fen ?? '',
    state.initialFen ?? '',
    state.variant ?? '',
    state.activePath ?? '',
    state.activePly ?? '',
    state.selectedMoveSan ?? '',
    state.moves?.length ?? 0,
    state.activeLine?.join(',') ?? '',
  ].join('|');
}

function recordObservedState(state: LichessGameState): void {
  lastObservedAllowed = Boolean(state.isAllowed);
  lastAllowedUrl = state.isAllowed ? state.url : '';
  if (state.pageType === 'game' && !state.isAllowed && state.gameId) {
    if (lastLockedLiveGameId !== state.gameId) {
      lastLockedLiveGameId = state.gameId;
      clearGameEndRecheckState();
    }
    lastLiveCheckAt = Date.now();
    if (state.lockReason === CHECK_FAILED_MESSAGE) scheduleCheckRetry();
    else clearCheckRetry();
  } else {
    lastLockedLiveGameId = null;
    clearGameEndRecheckState();
  }
}

/** True only while the page on screen is the exact page that was last verified as allowed. */
function isCurrentPageUnlocked(): boolean {
  if (!lastObservedAllowed || typeof window === 'undefined') return false;
  const url = window.location.href;
  const detection = detectPageType(url);
  return (
    detection.isAllowedType &&
    isSamePage(url, lastAllowedUrl) &&
    !hasUnsafePageInDom(detection.pageType)
  );
}

/** Identifies the move on the board, so arrows for another move can be removed at once. */
function currentMoveKey(): string {
  const { moves, activePath, activePly, selectedMoveSan } = extractMovesFromDom();
  const ply = moves.length > 0 ? activePly : getBridgeStateForUrl(window.location.href)?.ply;
  return `${activePath ?? ''}|${ply ?? ''}|${selectedMoveSan ?? ''}`;
}

function clearHighlightIfMoveChanged(): void {
  if (hasActiveBoardHighlight() && currentMoveKey() !== highlightedMoveKey) {
    clearBoardHighlight();
  }
}

function lockedState(pageType: PageType, lockReason: string, gameId?: string): LichessGameState {
  return {
    url: window.location.href,
    pageType,
    gameId,
    isAllowed: false,
    lockReason,
    timestamp: Date.now(),
  };
}

/** Sends state to the side panel. Resolves to false when no panel is listening to this tab. */
async function sendState(state: LichessGameState): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return true;
  const message: ExtensionMessage = { type: 'LICHESS_STATE_UPDATE', payload: state };
  try {
    const resp: any = await chrome.runtime.sendMessage(message);
    sidepanelListening = resp?.ack === true;
  } catch {
    sidepanelListening = false;
  }
  if (!sidepanelListening) {
    // Side panel is closed or on another tab: pause background work and drop stale DOM caches
    clearGameEndRecheckState();
    clearBoardHighlight();
    invalidateMoveCaches();
  }
  return sidepanelListening;
}

/**
 * Broadcast current state to extension runtime, dropping stale async results and duplicate payloads.
 *
 * On a game that is not yet confirmed as finished, the panel is locked first and the API is asked
 * second. Otherwise the panel would keep the previous page unlocked while the request runs.
 */
export async function broadcastState(
  options: GetLichessGameStateOptions & { announceLock?: boolean } = {}
): Promise<void> {
  const seq = ++broadcastSequenceId;
  try {
    const page = detectPageType(window.location.href);
    if (
      page.pageType === 'game' &&
      !isGameConfirmedFinished(page.gameId) &&
      (options.announceLock || lastLockedLiveGameId !== page.gameId)
    ) {
      lastObservedAllowed = false;
      provisionalLockSent = true;
      clearBoardHighlight();
      const listening = await sendState(lockedState('game', VERIFYING_GAME_MESSAGE, page.gameId));
      if (!listening || seq !== broadcastSequenceId) return;
    }

    const state = await getLichessGameState(fetch, options);
    if (seq !== broadcastSequenceId) return;
    recordObservedState(state);

    const signature = computeBroadcastSignature(state);
    if (signature === lastBroadcastSignature && !provisionalLockSent) {
      // If a live game DOM shows a game-end cue but Lichess export API hasn't caught up yet,
      // schedule a bounded polite follow-up verification so the user unlocks automatically.
      if (
        sidepanelListening &&
        lastLockedLiveGameId &&
        hasLichessGameEndCueInDom() &&
        gameEndRecheckAttempts < MAX_GAME_END_RECHECK_ATTEMPTS &&
        gameEndRecheckTimer === null
      ) {
        gameEndRecheckAttempts++;
        gameEndRecheckTimer = setTimeout(() => {
          gameEndRecheckTimer = null;
          if (!sidepanelListening || !lastLockedLiveGameId) return;
          void broadcastState({ bypassLiveCache: true });
        }, 2500);
      }
      return;
    }

    lastBroadcastSignature = signature;
    provisionalLockSent = false;

    if (state.isAllowed) {
      clearHighlightIfMoveChanged();
    } else {
      clearBoardHighlight();
    }

    void sendState(state);
  } catch (err) {
    // A page that cannot be read is not verified: lock until the next successful read.
    console.debug('Failed to broadcast Lichess state:', err);
    if (seq !== broadcastSequenceId) return;
    lastObservedAllowed = false;
    lastBroadcastSignature = null;
    clearBoardHighlight();
    void sendState(lockedState('other', OTHER_PAGE_MESSAGE));
  }
}

const IGNORED_MUTATION_TAGS = new Set(['EVAL', 'COORDS', 'CG-BOARD']);
const IGNORED_MUTATION_CLASSES = new Set([
  'second-board-overlay',
  'rclock',
  'clock',
  'mchat',
  'ceval-box',
  'ceval',
  'eval-gauge',
  'chat__members',
  'cg-board',
]);

function isIgnoredMutationTarget(target: Node | null): boolean {
  let el: Element | null = target instanceof Element ? target : target?.parentElement ?? null;
  while (el) {
    if (el.id === OVERLAY_ELEMENT_ID || IGNORED_MUTATION_TAGS.has(el.tagName)) {
      return true;
    }
    const cls = el.classList;
    for (let i = 0; i < cls.length; i++) {
      if (IGNORED_MUTATION_CLASSES.has(cls[i])) {
        return true;
      }
    }
    if (el === document.body || el === document.documentElement) break;
    el = el.parentElement;
  }
  return false;
}

function invalidateMoveCaches(): void {
  cachedMoveScope = null;
  lastParsedMoveCache = null;
  cachedFenInput = null;
  cachedPgnNode = null;
  cachedBoardWrap = null;
  cachedWhitePlayerEl = null;
  cachedBlackPlayerEl = null;
  cachedOpeningEl = null;
  cachedPlayerOrientation = null;
}

const RELEVANT_AREA_SELECTOR =
  '.analyse__fen, .study__fen, input.fen, input.copyable, .pgn, .cg-wrap, .game__meta, .result-wrap, .rcontrols, .follow-up, .status';
const RELEVANT_ADDED_SELECTOR = `${MOVE_CONTAINER_SELECTOR}, .result-wrap, .follow-up`;

function isRelevantMutation(mutation: MutationRecord, moveScope: ParentNode | null): boolean {
  const target = mutation.target;
  if (!moveScope) return !isIgnoredMutationTarget(target);

  if (moveScope.contains(target)) {
    if (isIgnoredMutationTarget(target)) return false;
    if (
      mutation.type === 'childList' ||
      mutation.type === 'characterData' ||
      mutation.attributeName === 'p' ||
      mutation.attributeName === 'data-path'
    ) {
      lastParsedMoveCache = null;
    } else if (mutation.type === 'attributes' && mutation.attributeName === 'class' && lastParsedMoveCache) {
      const cachedNode =
        target instanceof HTMLElement ? lastParsedMoveCache.nodeByEl.get(target) : undefined;
      // Only keep cache on pure .active/.a1t/.current highlight toggles; invalidate on .mainline/promotion edits
      if (
        !cachedNode ||
        (lastParsedMoveCache.hasMainlineClass &&
          cachedNode.isMainline !== (target as HTMLElement).classList.contains('mainline'))
      ) {
        lastParsedMoveCache = null;
      }
    }
    return true;
  }

  // Most page noise (engine lines, chat, clocks) ends at this one native lookup.
  const el = target instanceof Element ? target : target.parentElement;
  if (!el) return true;
  if (el.closest(RELEVANT_AREA_SELECTOR)) return !isIgnoredMutationTarget(target);

  // `main` carries the variant and broadcast classes; other attribute changes here are noise
  if (mutation.type === 'attributes') return el.tagName === 'MAIN';

  // Detect SPA swap of move list container on childList mutations (check both root and descendants)
  if (mutation.type === 'childList') {
    if (!(moveScope as Element).isConnected) {
      invalidateMoveCaches();
      return true;
    }
    for (const node of mutation.addedNodes) {
      if (
        node instanceof Element &&
        (node.matches(RELEVANT_ADDED_SELECTOR) ||
          (node.firstElementChild && node.querySelector(RELEVANT_ADDED_SELECTOR)))
      ) {
        invalidateMoveCaches();
        return true;
      }
    }
  }

  return false;
}

let activeMutationObserver: MutationObserver | null = null;

// Initialize listeners (idempotent across repeated executeScript calls).
export function initContentScript(): void {
  lastBroadcastSignature = null;
  sidepanelListening = true;
  lastObservedAllowed = false;
  provisionalLockSent = false;
  lastLockedLiveGameId = null;
  invalidateMoveCaches();
  clearGameEndRecheckState();

  const pingBridge = () => {
    if (typeof window === 'undefined' || typeof window.postMessage !== 'function') return;
    const origin = window.location?.origin;
    window.postMessage(
      { type: BRIDGE_PING_TYPE },
      origin && origin !== 'null' ? origin : '*'
    );
  };

  if (
    typeof window !== 'undefined' &&
    (window as any).__secondContentScriptInitialized
  ) {
    pingBridge();
    void broadcastState();
    return;
  }
  if (typeof window !== 'undefined') {
    (window as any).__secondContentScriptInitialized = true;
  }
  if (activeMutationObserver) {
    activeMutationObserver.disconnect();
    activeMutationObserver = null;
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingBypassLiveCache = false;
  const scheduleBroadcast = (delayMs = 45, options: GetLichessGameStateOptions = {}) => {
    if (options.bypassLiveCache) {
      pendingBypassLiveCache = true;
    }
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const bypassLiveCache = pendingBypassLiveCache;
      pendingBypassLiveCache = false;
      void broadcastState(bypassLiveCache ? { bypassLiveCache: true } : {});
    }, delayMs);
  };

  let lastCheckedHref = typeof window !== 'undefined' ? window.location.href : '';
  let lastUrlAllowedType = detectPageType(lastCheckedHref).isAllowedType;

  const resetForNavigation = () => {
    lastObservedAllowed = false;
    latestBridgeState = null;
    invalidateMoveCaches();
    clearBoardHighlight();
    clearGameEndRecheckState();
    pingBridge();
  };

  /** Drops everything known about the old page. Returns false when only the hash changed. */
  const handleUrlChange = (): boolean => {
    const href = window.location.href;
    if (href === lastCheckedHref) return false;
    const samePage = isSamePage(href, lastCheckedHref);
    lastCheckedHref = href;
    if (samePage) return false;
    lastUrlAllowedType = detectPageType(href).isAllowedType;
    resetForNavigation();
    return true;
  };

  // Boards need a moment to render after navigation; locking does not.
  const scheduleNavigationBroadcast = () => {
    if (!sidepanelListening) return;
    const { pageType } = detectPageType(window.location.href);
    scheduleBroadcast(pageType === 'analysis' || pageType === 'study' ? 80 : 0);
  };

  const isLiveGameRecentlyChecked = () =>
    lastLockedLiveGameId !== null &&
    wasGameLiveAtLastCheck(lastLockedLiveGameId) &&
    Date.now() - lastLiveCheckAt < LIVE_GAME_RECHECK_MS;

  onBridgeStateUpdated = () => {
    if (sidepanelListening && lastUrlAllowedType && !isLiveGameRecentlyChecked()) {
      clearHighlightIfMoveChanged();
      scheduleBroadcast(25);
    }
  };
  if (typeof window !== 'undefined') {
    window.removeEventListener('message', handleBridgeMessage);
    window.addEventListener('message', handleBridgeMessage);
    pingBridge();
  }

  // Listen for queries & commands from side panel.
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message: ExtensionMessage | undefined, _sender, sendResponse) => {
      if (message?.type === 'GET_PAGE_STATE') {
        if (!sidepanelListening) {
          invalidateMoveCaches();
        }
        sidepanelListening = true;
        handleUrlChange();
        const shouldBypass = Boolean(lastLockedLiveGameId && hasLichessGameEndCueInDom());
        const reply = getLichessGameState(fetch, shouldBypass ? { bypassLiveCache: true } : {});
        const page = detectPageType(window.location.href);
        if (page.pageType === 'game' && !isGameConfirmedFinished(page.gameId)) {
          // The panel may still show another tab as unlocked, so lock it while the API answers.
          void broadcastState({ announceLock: true });
        }
        reply
          .then((state) => {
            recordObservedState(state);
            lastBroadcastSignature = computeBroadcastSignature(state);
            sendResponse(state);
          })
          .catch(() => {
            lastObservedAllowed = false;
            clearBoardHighlight();
            sendResponse(lockedState('other', OTHER_PAGE_MESSAGE));
          });
        return true; // async response
      }

      if (message?.type === 'HIGHLIGHT_BOARD') {
        if (!isCurrentPageUnlocked()) {
          clearBoardHighlight();
          sendResponse({ ok: false });
          return false;
        }
        const ok = renderBoardHighlight(message.payload);
        highlightedMoveKey = currentMoveKey();
        sendResponse({ ok });
        return false;
      }

      if (message?.type === 'CLEAR_BOARD_HIGHLIGHT') {
        clearBoardHighlight();
        sendResponse({ ok: true });
        return false;
      }

      if (message?.type === 'NAVIGATE_MOVE') {
        if (!isCurrentPageUnlocked()) {
          clearBoardHighlight();
          sendResponse({ ok: false });
          return false;
        }
        sidepanelListening = true;
        const ok = navigateLichessMove(message.direction, message.ply);
        if (ok) {
          scheduleBroadcast(35);
        }
        sendResponse({ ok });
        return false;
      }

      return false;
    });
  }

  // Observe board & move list changes, ignoring noisy clock/chat/eval/board-drag ticks.
  const targetNode = document.body;
  if (targetNode) {
    const observer = new MutationObserver((mutations) => {
      if (typeof window === 'undefined' || typeof document === 'undefined') {
        return;
      }
      if (handleUrlChange()) {
        scheduleNavigationBroadcast();
        return;
      }
      if (!sidepanelListening || !lastUrlAllowedType) {
        return;
      }

      // Check every record: each one can invalidate a cache, not only the first relevant one.
      const moveScope = findMoveListScope();
      let relevant = false;
      for (const mutation of mutations) {
        if (isRelevantMutation(mutation, moveScope)) relevant = true;
      }
      if (!relevant) {
        return;
      }
      clearHighlightIfMoveChanged();

      // If currently locked on a live game and Lichess renders game-end cues, bypass the 5s live cache
      // (throttled) so Second auto-unlocks immediately once the API confirms termination.
      if (lastLockedLiveGameId && hasLichessGameEndCueInDom()) {
        const now = Date.now();
        if (
          gameEndRecheckAttempts < MAX_GAME_END_RECHECK_ATTEMPTS &&
          now - lastGameEndRecheckAt >= GAME_END_RECHECK_COOLDOWN_MS
        ) {
          lastGameEndRecheckAt = now;
          gameEndRecheckAttempts++;
          scheduleBroadcast(120, { bypassLiveCache: true });
          return;
        }
      } else if (isLiveGameRecentlyChecked()) {
        return;
      }

      scheduleBroadcast(45);
    });

    observer.observe(targetNode, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'value', 'p', 'data-path'],
    });
    activeMutationObserver = observer;
  }

  // Handle URL navigation inside Lichess SPA. The Navigation API also reports pushState and
  // replaceState; without it they are caught by the URL check on the next DOM mutation.
  (window as any).navigation?.addEventListener?.('currententrychange', () => {
    if (handleUrlChange()) scheduleNavigationBroadcast();
  });
  window.addEventListener('popstate', () => {
    handleUrlChange();
    resetForNavigation();
    scheduleNavigationBroadcast();
  });
  window.addEventListener('hashchange', () => {
    if (!sidepanelListening || !detectPageType(window.location.href).isAllowedType) return;
    scheduleBroadcast(30);
  });
  window.addEventListener('pagehide', () => {
    lastObservedAllowed = false;
    clearGameEndRecheckState();
    destroyBoardOverlay();
  });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    // Restored from the back/forward cache: verify the page again and tell the panel.
    sidepanelListening = true;
    lastBroadcastSignature = null;
    resetForNavigation();
    scheduleNavigationBroadcast();
  });

  // Initial broadcast
  void broadcastState();
}

// Only run automatically in content script context on Lichess pages, never in sidepanel or Vitest.
if (
  typeof window !== 'undefined' &&
  typeof document !== 'undefined' &&
  !document.getElementById('app-shell') &&
  !(typeof process !== 'undefined' && process?.env?.VITEST) &&
  (window.location?.hostname === 'lichess.org' ||
    window.location?.hostname?.endsWith('.lichess.org'))
) {
  initContentScript();
}
