/** Reads the Lichess page: moves, position, players, opening and game end. Also decides which page changes matter. */

import { OVERLAY_ELEMENT_ID } from './boardOverlay.js';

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
export function customStartFen(fen: string): string | undefined {
  const trimmed = fen.trim();
  return trimmed.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -') ? undefined : trimmed;
}

/** Absolute ply of a start position, matching how Lichess numbers plies. */
export function startPlyOf(initialFen: string | undefined): number {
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
export function detectVariantFromPage(url: string): string | undefined {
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

export function findMoveListScope(): ParentNode | null {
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

export function getMoveNodesWithFastPath(scope: ParentNode): {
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

interface PlayersAndOpening {
  whitePlayer?: string;
  blackPlayer?: string;
  opening?: string;
}

/** Fills in the names and the opening that are still unknown. */
export function readPlayersAndOpening(known: PlayersAndOpening): PlayersAndOpening {
  if (typeof document === 'undefined') return known;
  let { whitePlayer, blackPlayer, opening } = known;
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
  return { whitePlayer, blackPlayer, opening };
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

export function invalidateMoveCaches(): void {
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

export function isRelevantMutation(mutation: MutationRecord, moveScope: ParentNode | null): boolean {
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
