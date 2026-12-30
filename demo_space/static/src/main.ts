/**
 * Static in-browser demo for Second (Hugging Face Static Space).
 *
 * Supports:
 * 1. Instant <100 ms verified preset examples (zero model download).
 * 2. Shareable #preset= and #fen=&move= hash deep-links.
 * 3. Full client-side Stockfish WASM + Second-1.2-0.8B / 2B (wllama WASM) inference
 *    for any user-pasted PGN or FEN.
 */

import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { makeSan, parseSan } from 'chessops/san';
import { makeUci, parseUci } from 'chessops/util';
import { type ClaimContext, createClaimGuard } from '../../../extension/src/core/claimGuard.js';
import {
  SYSTEM_MESSAGE,
  buildPromptForInference,
  type Verdict,
} from '../../../extension/src/core/promptBuilder.js';
import { classifyMoveVerdict, evalToWhiteWinChance, formatEngineScore } from '../../../extension/src/core/analysisInsights.js';
import { describeGameEnd } from '../../../extension/src/core/moveReason.js';
import { StockfishEngine } from '../../../extension/src/engine/stockfish.js';
import { ModelRunner, type ModelKey } from '../../../extension/src/runtime/modelRunner.js';
import type { EngineEval } from '../../../extension/src/types.js';
import {
  buildDeepLinkHash,
  parseDeepLinkHash,
  type DeepLinkState,
  type DemoDetail,
  type DemoLevel,
} from './deepLink.js';
import { SVG_PIECES } from './pieces.js';
import { INSTANT_PRESETS, type InstantPreset } from './presets.js';

interface SelectableMove {
  label: string;
  fenBefore: string;
  fenAfter: string;
  moveUci: string;
  moveSan: string;
  fromSq: number;
  toSq: number;
}

type BoardThemeId = 'sheet' | 'wood' | 'slate';

interface BoardTheme {
  light: string;
  dark: string;
  coordLight: string;
  coordDark: string;
}

const BOARD_THEMES: Record<BoardThemeId, BoardTheme> = {
  sheet: {
    light: '#E7ECE4',
    dark: '#7B9B8A',
    coordLight: '#5E7A6B',
    coordDark: '#D2DAD0',
  },
  wood: {
    light: '#F0D9B5',
    dark: '#B58863',
    coordLight: '#B58863',
    coordDark: '#F0D9B5',
  },
  slate: {
    light: '#DEE3E6',
    dark: '#8CA2AD',
    coordLight: '#8CA2AD',
    coordDark: '#DEE3E6',
  },
};

const POSITION_ONLY = '__POSITION__';
const SAMPLE_PGN_LABEL = 'Sample PGN: 4... Nxe4?';
const SAMPLE_PGN_TEXT = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 Nxe4';

const MODEL_UI_LABELS: Record<ModelKey, { short: string; size: string }> = {
  '2B': { short: 'Second-1.2-2B', size: '~1.2 GB' },
  '0.8B': { short: 'Second-1.2-0.8B', size: '~510 MB' },
};

const presetStrip = document.getElementById('preset-strip') as HTMLDivElement;
const inputEl = document.getElementById('chess-input') as HTMLTextAreaElement;
const modelSelect = document.getElementById('model-select') as HTMLSelectElement;
const parseBtn = document.getElementById('btn-parse') as HTMLButtonElement;
const downloadBtn = document.getElementById('btn-download') as HTMLButtonElement;
const explainBtn = document.getElementById('btn-explain') as HTMLButtonElement;
const copyLinkBtn = document.getElementById('btn-copy-link') as HTMLButtonElement;
const flipBtn = document.getElementById('btn-flip') as HTMLButtonElement;
const moveSelect = document.getElementById('move-select') as HTMLSelectElement;
const detailSelect = document.getElementById('detail-select') as HTMLSelectElement;
const statusEl = document.getElementById('status') as HTMLDivElement;
const progressBar = document.getElementById('download-progress') as HTMLDivElement;
const progressFill = document.getElementById('download-fill') as HTMLDivElement;
const boardEl = document.getElementById('board') as HTMLDivElement;
const arrowsSvg = document.getElementById('board-arrows') as unknown as SVGSVGElement;
const evalWhiteEl = document.getElementById('eval-white') as HTMLDivElement;
const evalLabelEl = document.getElementById('eval-label') as HTMLSpanElement;
const verdictEl = document.getElementById('verdict') as HTMLDivElement;
const sourceBadgeEl = document.getElementById('source-badge') as HTMLSpanElement;
const outputEl = document.getElementById('output') as HTMLDivElement;
const promptDebugEl = document.getElementById('prompt-debug') as HTMLPreElement;
const themeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.theme-btn'));

const stockfish = new StockfishEngine({
  workerScriptUrl: './engine/stockfish-18-lite-single.js',
  defaultDepth: 15,
  defaultTimeMs: 1800,
});
const runner = new ModelRunner();

let currentMoves: SelectableMove[] = [];
let currentBaseFen = makeFen(Chess.default().toSetup());
let activePreset: InstantPreset | null = null;
let activeTheme: BoardThemeId = 'sheet';
/** The extension has one level. Two saved examples and old links use the other one. */
let currentLevel: DemoLevel = 'club';
let orientation: 'white' | 'black' = 'white';
let currentDisplayFen = currentBaseFen;
let currentHighlights: number[] = [];
let currentBestArrow: { from: number; to: number } | null = null;
let isDownloading = false;
let isBusy = false;
let userChangedModel = false;
let copyLinkResetTimer: number | null = null;
const cachedModelMap: Record<ModelKey, boolean> = {
  '2B': false,
  '0.8B': false,
};

function getSelectedModel(): ModelKey {
  return modelSelect.value === '0.8B' ? '0.8B' : '2B';
}

function getSelectedDetail(): DemoDetail {
  return detailSelect.value === 'long' ? 'long' : 'short';
}

function refreshDownloadButton(): void {
  const modelKey = getSelectedModel();
  const meta = MODEL_UI_LABELS[modelKey];
  if (isDownloading) {
    downloadBtn.disabled = true;
    downloadBtn.textContent = `Downloading ${meta.short}...`;
    return;
  }
  if (runner.isModelLoaded() && runner.getCurrentModel() === modelKey) {
    downloadBtn.disabled = true;
    downloadBtn.textContent = `${meta.short} ready`;
    return;
  }
  downloadBtn.disabled = false;
  if (cachedModelMap[modelKey]) {
    downloadBtn.textContent = `Load cached ${meta.short}`;
  } else {
    downloadBtn.textContent = `Download ${meta.short} (${meta.size})`;
  }
}

function isMatchingActivePreset(): boolean {
  return Boolean(
    activePreset &&
      moveSelect.value === '0' &&
      currentLevel === activePreset.level &&
      getSelectedDetail() === activePreset.detail
  );
}

function getCurrentShareHash(): string {
  const level = currentLevel;
  const detail = getSelectedDetail();
  if (activePreset && moveSelect.value === '0') {
    const state: DeepLinkState = { preset: activePreset.id };
    if (level !== activePreset.level) state.level = level;
    if (detail !== activePreset.detail) state.detail = detail;
    return buildDeepLinkHash(state);
  }

  const sel = moveSelect.value;
  if (sel !== POSITION_ONLY) {
    const entry = currentMoves[Number(sel)];
    if (entry) {
      const state: DeepLinkState = {
        fen: entry.fenBefore,
        move: entry.moveUci,
      };
      if (level !== 'club') state.level = level;
      if (detail !== 'short') state.detail = detail;
      return buildDeepLinkHash(state);
    }
  }

  const state: DeepLinkState = { fen: currentBaseFen };
  if (level !== 'club') state.level = level;
  if (detail !== 'short') state.detail = detail;
  return buildDeepLinkHash(state);
}

function syncUrlHash(force = false): void {
  if (!force && !window.location.hash) return;
  const nextHash = getCurrentShareHash();
  if (!nextHash || window.location.hash === nextHash) return;
  try {
    window.history.replaceState(null, '', nextHash);
  } catch {
    // Ignore history API errors inside restricted sandboxes.
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand below (e.g. sandboxed iframe permissions).
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(ta);
  }
  return ok;
}

function buildMoveFromFenAndToken(fen: string, rawMove?: string): {
  baseFen: string;
  moves: SelectableMove[];
  moveError?: string;
} {
  const fenRes = parseFen(fen);
  if (fenRes.isErr) {
    throw new Error('Invalid FEN in link.');
  }
  const posRes = Chess.fromSetup(fenRes.value);
  if (posRes.isErr) {
    throw new Error('Illegal chess position in link.');
  }
  const pos = posRes.value;
  const baseFen = makeFen(pos.toSetup());
  const token = rawMove?.trim();
  if (!token) {
    return { baseFen, moves: [] };
  }

  const uciCandidate = parseUci(token);
  const resolvedMove =
    uciCandidate && pos.isLegal(uciCandidate) ? uciCandidate : parseSan(pos, token);
  if (!resolvedMove || !pos.isLegal(resolvedMove)) {
    return {
      baseFen,
      moves: [],
      moveError: `Move "${token}" is not legal in this position; showing FEN instead.`,
    };
  }

  const moveSan = makeSan(pos, resolvedMove);
  const moveUci = makeUci(resolvedMove);
  const prefix = pos.turn === 'white' ? `${pos.fullmoves}.` : `${pos.fullmoves}...`;
  pos.play(resolvedMove);
  const fenAfter = makeFen(pos.toSetup());
  const fromSq = 'from' in resolvedMove ? resolvedMove.from : -1;
  const toSq = resolvedMove.to;

  return {
    baseFen,
    moves: [
      {
        label: `${prefix} ${moveSan}`,
        fenBefore: baseFen,
        fenAfter,
        moveUci,
        moveSan,
        fromSq,
        toSq,
      },
    ],
  };
}

function sqIndexFromUci(uci?: string): { from: number; to: number } | null {
  if (!uci) return null;
  const parsed = parseUci(uci);
  if (!parsed || !('from' in parsed)) return null;
  return { from: parsed.from, to: parsed.to };
}

function sqToCoords(sq: number): { x: number; y: number } {
  const file = sq % 8;
  const rank = Math.floor(sq / 8);
  const col = orientation === 'white' ? file : 7 - file;
  const row = orientation === 'white' ? 7 - rank : rank;
  return { x: col * 100 + 50, y: row * 100 + 50 };
}

function drawBestArrow(arrow: { from: number; to: number } | null): void {
  arrowsSvg.innerHTML = '';
  if (!arrow || arrow.from < 0 || arrow.to < 0) return;

  const start = sqToCoords(arrow.from);
  const end = sqToCoords(arrow.to);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;

  const ux = dx / len;
  const uy = dy / len;
  const x1 = start.x + ux * 16;
  const y1 = start.y + uy * 16;
  const x2 = end.x - ux * 24;
  const y2 = end.y - uy * 24;

  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  const marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
  marker.setAttribute('id', 'second-best-arrowhead');
  marker.setAttribute('markerWidth', '4');
  marker.setAttribute('markerHeight', '4');
  marker.setAttribute('refX', '2.5');
  marker.setAttribute('refY', '2');
  marker.setAttribute('orient', 'auto');
  const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  poly.setAttribute('points', '0 0, 4 2, 0 4');
  poly.setAttribute('fill', '#34d399');
  marker.appendChild(poly);
  defs.appendChild(marker);
  arrowsSvg.appendChild(defs);

  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('x1', String(x1));
  line.setAttribute('y1', String(y1));
  line.setAttribute('x2', String(x2));
  line.setAttribute('y2', String(y2));
  line.setAttribute('stroke', '#34d399');
  line.setAttribute('stroke-width', '14');
  line.setAttribute('stroke-linecap', 'round');
  line.setAttribute('stroke-opacity', '0.88');
  line.setAttribute('marker-end', 'url(#second-best-arrowhead)');
  arrowsSvg.appendChild(line);
}

/** Without scores the bar stands in the middle, and the label shows a dash instead of an old or made up score. */
function setEvalBar(whiteChance: number, label: string): void {
  evalWhiteEl.style.height = `${Math.round(whiteChance)}%`;
  evalLabelEl.textContent = label;
}

const clearEvalBar = (): void => setEvalBar(50, '-');
const showEval = (scores: EngineEval, fen: string): void => setEvalBar(evalToWhiteWinChance(scores, fen), formatEngineScore(scores, fen));

function renderBoard(
  fen: string,
  highlights: number[] = [],
  bestArrow: { from: number; to: number } | null = null
): void {
  currentDisplayFen = fen;
  currentHighlights = highlights;
  currentBestArrow = bestArrow;

  const setup = parseFen(fen).unwrap();
  const pos = Chess.fromSetup(setup).unwrap();
  const theme = BOARD_THEMES[activeTheme];
  const inCheck = pos.isCheck();
  const kingSq = inCheck ? pos.board.kingOf(pos.turn) : undefined;

  boardEl.innerHTML = '';
  const ranks = orientation === 'white' ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const files = orientation === 'white' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];

  for (let rIdx = 0; rIdx < 8; rIdx++) {
    const rank = ranks[rIdx];
    for (let fIdx = 0; fIdx < 8; fIdx++) {
      const file = files[fIdx];
      const sq = rank * 8 + file;
      const isLight = (rank + file) % 2 === 1;
      const div = document.createElement('div');
      const isMoved = highlights.includes(sq);
      const isKingCheck = kingSq === sq;

      div.className = `sq${isMoved ? ' moved' : ''}${isKingCheck ? ' in-check' : ''}`;
      div.style.backgroundColor = isLight ? theme.light : theme.dark;

      if (fIdx === 0) {
        const rankLabel = document.createElement('span');
        rankLabel.className = 'coord-rank';
        rankLabel.style.color = isLight ? theme.coordLight : theme.coordDark;
        rankLabel.textContent = String(rank + 1);
        div.appendChild(rankLabel);
      }
      if (rIdx === 7) {
        const fileLabel = document.createElement('span');
        fileLabel.className = 'coord-file';
        fileLabel.style.color = isLight ? theme.coordLight : theme.coordDark;
        fileLabel.textContent = 'abcdefgh'[file];
        div.appendChild(fileLabel);
      }

      const piece = pos.board.get(sq);
      if (piece) {
        const key =
          (piece.color === 'white' ? 'w' : 'b') +
          (piece.role === 'knight' ? 'n' : piece.role[0]);
        if (SVG_PIECES[key]) {
          div.insertAdjacentHTML('beforeend', SVG_PIECES[key]);
        }
      }
      boardEl.appendChild(div);
    }
  }

  drawBestArrow(bestArrow);
}

function setVerdictBadge(label: string, verdictWord?: string): void {
  verdictEl.textContent = label;
  verdictEl.className = 'verdict-badge';
  const v = (verdictWord ?? label).toLowerCase();
  if (v.includes('blunder')) verdictEl.classList.add('verdict-blunder');
  else if (v.includes('mistake')) verdictEl.classList.add('verdict-mistake');
  else if (v.includes('inaccuracy')) verdictEl.classList.add('verdict-inaccuracy');
  else if (v.includes('good')) verdictEl.classList.add('verdict-good');
  else if (/best|only move|checkmate/.test(v)) verdictEl.classList.add('verdict-best');
}

function parseInput(raw: string): { baseFen: string; moves: SelectableMove[] } {
  const text = raw.trim();
  if (!text) throw new Error('Paste a PGN or FEN first.');

  const fenRes = parseFen(text);
  if (fenRes.isOk) {
    const posRes = Chess.fromSetup(fenRes.value);
    if (posRes.isOk) {
      return { baseFen: makeFen(posRes.value.toSetup()), moves: [] };
    }
  }

  const games = parsePgn(text);
  if (!games.length) throw new Error('Could not parse PGN or FEN.');
  const game = games[0];
  const startRes = startingPosition(game.headers);
  if (startRes.isErr) throw new Error('Invalid starting position in PGN.');

  const pos = startRes.value;
  const moves: SelectableMove[] = [];
  let node = game.moves;
  while (node.children.length > 0) {
    const child = node.children[0];
    const san = child.data.san;
    const move = parseSan(pos, san);
    if (!move) break;

    const fenBefore = makeFen(pos.toSetup());
    const moveSan = makeSan(pos, move);
    const moveUci = makeUci(move);
    const prefix = pos.turn === 'white' ? `${pos.fullmoves}.` : `${pos.fullmoves}...`;

    pos.play(move);
    const fenAfter = makeFen(pos.toSetup());
    const fromSq = 'from' in move ? move.from : -1;
    const toSq = move.to;

    moves.push({
      label: `${prefix} ${moveSan}`,
      fenBefore,
      fenAfter,
      moveUci,
      moveSan,
      fromSq,
      toSq,
    });
    node = child;
  }

  if (moves.length === 0) {
    return { baseFen: makeFen(pos.toSetup()), moves: [] };
  }
  return { baseFen: moves[moves.length - 1].fenAfter, moves };
}

function updateMoveDropdown(selectIdx?: number): void {
  moveSelect.innerHTML = '';
  const posOpt = document.createElement('option');
  posOpt.value = POSITION_ONLY;
  posOpt.textContent = 'Position overview (current FEN)';
  moveSelect.appendChild(posOpt);

  currentMoves.forEach((m, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = m.label;
    moveSelect.appendChild(opt);
  });

  if (typeof selectIdx === 'number' && currentMoves[selectIdx]) {
    moveSelect.value = String(selectIdx);
  } else if (currentMoves.length > 0) {
    moveSelect.value = String(currentMoves.length - 1);
  } else {
    moveSelect.value = POSITION_ONLY;
  }
  syncBoardToSelection();
}

function syncBoardToSelection(): void {
  clearEvalBar();
  const val = moveSelect.value;
  if (val === POSITION_ONLY) {
    renderBoard(currentBaseFen);
  } else {
    const entry = currentMoves[Number(val)];
    if (entry) {
      const hl = [entry.fromSq, entry.toSq].filter((s) => s >= 0);
      renderBoard(entry.fenAfter, hl);
    }
  }
}

async function evaluateFens(...fens: string[]): Promise<EngineEval[]> {
  await stockfish.init();
  const local: EngineEval[] = [];
  for (const fen of fens) local.push(await stockfish.evaluate(fen));
  return local;
}

async function startModelDownload(modelKey: ModelKey = getSelectedModel()): Promise<boolean> {
  if (runner.isModelLoaded() && runner.getCurrentModel() === modelKey) return true;
  if (isDownloading) return false;
  const meta = MODEL_UI_LABELS[modelKey];
  isDownloading = true;
  modelSelect.disabled = true;
  refreshDownloadButton();
  progressBar.style.display = 'block';
  progressFill.style.width = '4%';
  try {
    await runner.loadModel(modelKey, (p) => {
      progressFill.style.width = `${Math.max(4, p.percent)}%`;
      statusEl.textContent = p.message;
    });
    cachedModelMap[modelKey] = true;
    progressBar.style.display = 'none';
    statusEl.textContent = `${meta.short} loaded locally.`;
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.textContent = `Download error: ${msg}`;
    outputEl.textContent = `Model download failed: ${msg}`;
    return false;
  } finally {
    isDownloading = false;
    modelSelect.disabled = false;
    refreshDownloadButton();
  }
}

async function ensureModelReady(modelKey: ModelKey = getSelectedModel()): Promise<boolean> {
  if (runner.isModelLoaded() && runner.getCurrentModel() === modelKey) return true;
  const cached = cachedModelMap[modelKey] || (await runner.isModelCached(modelKey));
  cachedModelMap[modelKey] = cached;
  if (!cached) {
    refreshDownloadButton();
    return false;
  }
  const meta = MODEL_UI_LABELS[modelKey];
  statusEl.textContent = `Loading cached ${meta.short}...`;
  await runner.loadModel(modelKey, (p) => {
    statusEl.textContent = p.message;
  });
  refreshDownloadButton();
  return true;
}

/** isJudged: Stockfish has given its verdict, and only the words need the model. */
function showDownloadRequiredCallout(isJudged = false): void {
  const modelKey = getSelectedModel();
  const meta = MODEL_UI_LABELS[modelKey];
  if (!isJudged) {
    setVerdictBadge('Custom game');
    sourceBadgeEl.textContent = 'Custom PGN / FEN';
  }
  statusEl.textContent = `Download ${meta.short} (${meta.size}) for custom positions.`;
  outputEl.innerHTML = '';

  const box = document.createElement('div');
  box.className = 'output-callout';
  const p = document.createElement('div');
  p.textContent = isJudged
    ? `Download ${meta.short} (${meta.size}, cached once in your browser) to explain why.`
    : `Click Explain move for the verdict of Stockfish. For the words, download ${meta.short} (${meta.size}, cached once in your browser), or pick a saved example above.`;

  const actions = document.createElement('div');
  actions.style.display = 'flex';
  actions.style.flexWrap = 'wrap';
  actions.style.gap = '8px';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'emerald';
  btn.textContent = `Download ${meta.short} and explain`;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Downloading...';
    const ok = await startModelDownload(getSelectedModel());
    if (ok) {
      explainBtn.click();
    } else {
      btn.disabled = false;
      btn.textContent = 'Retry download and explain';
    }
  });
  actions.appendChild(btn);

  if (modelKey === '2B') {
    const fastBtn = document.createElement('button');
    fastBtn.type = 'button';
    fastBtn.textContent = 'Use smaller 0.8B (~510 MB)';
    fastBtn.addEventListener('click', () => {
      userChangedModel = true;
      modelSelect.value = '0.8B';
      refreshDownloadButton();
      if (runner.isModelLoaded() && runner.getCurrentModel() === '0.8B') {
        outputEl.textContent = 'Second-1.2-0.8B is ready. Click Explain move.';
      } else if (cachedModelMap['0.8B']) {
        outputEl.textContent = 'Second-1.2-0.8B is cached in your browser. Click Explain move.';
      } else {
        showDownloadRequiredCallout();
      }
    });
    actions.appendChild(fastBtn);
  }

  box.appendChild(p);
  box.appendChild(actions);
  outputEl.appendChild(box);
}

function selectInstantPreset(preset: InstantPreset, updateHash = false): void {
  activePreset = preset;
  Array.from(presetStrip.querySelectorAll('.preset-chip')).forEach((el) => {
    el.classList.toggle('active', (el as HTMLButtonElement).dataset.presetId === preset.id);
  });

  inputEl.value = preset.fenBefore;
  const moveCoords = sqIndexFromUci(preset.moveUci);
  const bestCoords = sqIndexFromUci(preset.bestMoveUci);

  currentBaseFen = preset.fenBefore;
  currentMoves = [
    {
      label: `${preset.moveSan} (saved example)`,
      fenBefore: preset.fenBefore,
      fenAfter: preset.fenAfter,
      moveUci: preset.moveUci,
      moveSan: preset.moveSan,
      fromSq: moveCoords?.from ?? -1,
      toSq: moveCoords?.to ?? -1,
    },
  ];
  updateMoveDropdown(0);

  currentLevel = preset.level;
  detailSelect.value = preset.detail;

  const hl = moveCoords ? [moveCoords.from, moveCoords.to] : [];
  const showBest = preset.bestMoveUci !== preset.moveUci ? bestCoords : null;
  renderBoard(preset.fenAfter, hl, showBest);
  const presetScores: EngineEval = { fen: preset.fenAfter, source: 'local', pvs: [{ score: { type: 'cp', value: preset.evalCpAfter }, moves: [] }] };
  showEval(presetScores, preset.fenAfter);

  setVerdictBadge(`${preset.moveSan} · ${preset.verdict}`, preset.verdict);
  sourceBadgeEl.textContent = `Saved · ${preset.modelLabel}`;
  outputEl.textContent = preset.explanation;
  promptDebugEl.textContent = preset.promptText;
  statusEl.textContent = `Saved ${preset.modelLabel} output.`;
  syncUrlHash(updateHash);
}

function selectSamplePgn(): void {
  activePreset = null;
  currentLevel = 'club';
  Array.from(presetStrip.querySelectorAll('.preset-chip')).forEach((el) => {
    el.classList.toggle('active', (el as HTMLButtonElement).dataset.presetId === '__SAMPLE_PGN__');
  });
  inputEl.value = SAMPLE_PGN_TEXT;
  const parsed = parseInput(SAMPLE_PGN_TEXT);
  currentBaseFen = parsed.baseFen;
  currentMoves = parsed.moves;
  updateMoveDropdown(7);
  setVerdictBadge('Custom game');
  sourceBadgeEl.textContent = 'Local model';
  promptDebugEl.textContent = '(click Explain move)';
  syncUrlHash(true);
  const selectedModel = getSelectedModel();
  if (runner.isModelLoaded() && runner.getCurrentModel() === selectedModel) {
    outputEl.textContent = 'Click Explain move to analyze.';
  } else if (cachedModelMap[selectedModel]) {
    outputEl.textContent = `${MODEL_UI_LABELS[selectedModel].short} is cached. Click Explain move.`;
  } else {
    showDownloadRequiredCallout();
  }
}

function applyDeepLink(rawHash: string): boolean {
  const parsedLink = parseDeepLinkHash(rawHash);
  if (!parsedLink) return false;

  if (parsedLink.preset) {
    const found = INSTANT_PRESETS.find((p) => p.id === parsedLink.preset);
    if (found) {
      selectInstantPreset(found, false);
      if (parsedLink.level) currentLevel = parsedLink.level;
      if (parsedLink.detail) detailSelect.value = parsedLink.detail;
      return true;
    }
  }

  if (parsedLink.fen) {
    try {
      const built = buildMoveFromFenAndToken(parsedLink.fen, parsedLink.move);
      const linkedMove = built.moves[0];

      // If the linked FEN + move matches a pre-computed instant preset, display it immediately.
      if (linkedMove) {
        const matchingPreset = INSTANT_PRESETS.find(
          (p) =>
            p.fenBefore === linkedMove.fenBefore &&
            p.moveUci === linkedMove.moveUci &&
            (!parsedLink.level || parsedLink.level === p.level) &&
            (!parsedLink.detail || parsedLink.detail === p.detail)
        );
        if (matchingPreset) {
          selectInstantPreset(matchingPreset, false);
          return true;
        }
      }

      activePreset = null;
      Array.from(presetStrip.querySelectorAll('.preset-chip')).forEach((el) =>
        el.classList.remove('active')
      );
      inputEl.value = built.baseFen;
      currentBaseFen = built.baseFen;
      currentMoves = built.moves;
      if (parsedLink.level) currentLevel = parsedLink.level;
      if (parsedLink.detail) detailSelect.value = parsedLink.detail;
      updateMoveDropdown(built.moves.length > 0 ? 0 : undefined);
      setVerdictBadge(linkedMove ? `${linkedMove.label} (shared link)` : 'Shared position');
      sourceBadgeEl.textContent = 'Shared link';
      promptDebugEl.textContent = '(click Explain move)';

      const selectedModel = getSelectedModel();
      if (runner.isModelLoaded() && runner.getCurrentModel() === selectedModel) {
        outputEl.textContent = 'Shared position loaded. Click Explain move to analyze.';
      } else if (cachedModelMap[selectedModel]) {
        outputEl.textContent = `${MODEL_UI_LABELS[selectedModel].short} is cached. Click Explain move to analyze this position.`;
      } else {
        showDownloadRequiredCallout();
      }
      if (built.moveError) {
        statusEl.textContent = built.moveError;
      } else {
        statusEl.textContent = linkedMove
          ? `Loaded shared position and move ${linkedMove.moveSan}.`
          : 'Loaded shared FEN position.';
      }
      return true;
    } catch (err) {
      statusEl.textContent = err instanceof Error ? err.message : 'Invalid shared link.';
      return false;
    }
  }

  return false;
}

modelSelect.addEventListener('change', () => {
  userChangedModel = true;
  refreshDownloadButton();
  const modelKey = getSelectedModel();
  if (!isMatchingActivePreset() && !(runner.isModelLoaded() && runner.getCurrentModel() === modelKey)) {
    if (cachedModelMap[modelKey]) {
      statusEl.textContent = `${MODEL_UI_LABELS[modelKey].short} is cached in your browser.`;
    } else if (!activePreset) {
      showDownloadRequiredCallout();
    }
  }
});

downloadBtn.addEventListener('click', () => {
  void startModelDownload(getSelectedModel());
});

copyLinkBtn.addEventListener('click', async () => {
  const hash = getCurrentShareHash();
  if (!hash) return;
  syncUrlHash(true);
  const shareUrl = `${window.location.origin}${window.location.pathname}${hash}`;
  const copied = await copyTextToClipboard(shareUrl);
  if (copyLinkResetTimer !== null) {
    window.clearTimeout(copyLinkResetTimer);
  }
  copyLinkBtn.classList.toggle('copied', copied);
  copyLinkBtn.textContent = copied ? 'Link copied' : 'Link in URL bar';
  statusEl.textContent = copied
    ? 'Position link copied to clipboard.'
    : 'Updated URL hash. Copy the link from your browser address bar.';
  copyLinkResetTimer = window.setTimeout(() => {
    copyLinkBtn.classList.remove('copied');
    copyLinkBtn.textContent = 'Copy link';
    copyLinkResetTimer = null;
  }, 2200);
});

parseBtn.addEventListener('click', () => {
  try {
    activePreset = null;
    Array.from(presetStrip.querySelectorAll('.preset-chip')).forEach((el) =>
      el.classList.remove('active')
    );
    const parsed = parseInput(inputEl.value);
    currentBaseFen = parsed.baseFen;
    currentMoves = parsed.moves;
    updateMoveDropdown();
    setVerdictBadge(currentMoves.length ? 'Moves loaded' : 'FEN loaded');
    sourceBadgeEl.textContent = 'Local model';
    statusEl.textContent = currentMoves.length
      ? `Loaded ${currentMoves.length} moves.`
      : 'Loaded FEN position.';
    syncUrlHash(true);
    const selectedModel = getSelectedModel();
    if (!(runner.isModelLoaded() && runner.getCurrentModel() === selectedModel)) {
      void runner.isModelCached(selectedModel).then((cached) => {
        cachedModelMap[selectedModel] = cached;
        refreshDownloadButton();
        if (!cached) showDownloadRequiredCallout();
        else outputEl.textContent = `${MODEL_UI_LABELS[selectedModel].short} is cached. Click Explain move.`;
      });
    } else {
      outputEl.textContent = 'Click Explain move to analyze.';
    }
  } catch (err) {
    statusEl.textContent = err instanceof Error ? err.message : String(err);
  }
});

moveSelect.addEventListener('change', () => {
  if (activePreset && moveSelect.value === '0') {
    selectInstantPreset(activePreset, true);
    return;
  }
  activePreset = null;
  syncBoardToSelection();
  syncUrlHash(true);
});

detailSelect.addEventListener('change', () => {
  syncUrlHash(false);
});

flipBtn.addEventListener('click', () => {
  orientation = orientation === 'white' ? 'black' : 'white';
  renderBoard(currentDisplayFen, currentHighlights, currentBestArrow);
});

themeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.theme as BoardThemeId;
    if (!next || !(next in BOARD_THEMES)) return;
    activeTheme = next;
    themeButtons.forEach((b) => b.classList.toggle('active', b === btn));
    renderBoard(currentDisplayFen, currentHighlights, currentBestArrow);
  });
});

explainBtn.addEventListener('click', async () => {
  if (isBusy) return;
  isBusy = true;
  explainBtn.disabled = true;

  try {
    const level = currentLevel;
    const detail = getSelectedDetail();
    const sel = moveSelect.value;
    const modelKey = getSelectedModel();

    const ready = await ensureModelReady(modelKey);
    // If user is on an instant preset with matching defaults, render immediately in <100 ms.
    if (!ready && isMatchingActivePreset() && activePreset) {
      selectInstantPreset(activePreset, false);
      return;
    }

    setVerdictBadge('Analyzing...');
    sourceBadgeEl.textContent = `Live · ${ready ? MODEL_UI_LABELS[modelKey].short : 'Stockfish'}`;
    statusEl.textContent = 'Running Stockfish evaluation...';
    let position: Omit<ClaimContext, 'facts' | 'verdict'> & { verdict?: Verdict };

    if (sel === POSITION_ONLY) {
      const [evalBefore] = await evaluateFens(currentBaseFen);
      showEval(evalBefore, currentBaseFen);
      const bestCoords = sqIndexFromUci(evalBefore.pvs?.[0]?.moves?.[0]);
      renderBoard(currentBaseFen, [], bestCoords);
      setVerdictBadge('Position overview', 'best');
      position = { fen: currentBaseFen, evalBefore };
    } else {
      const entry = currentMoves[Number(sel)];
      if (!entry) throw new Error('Select a valid move first.');
      const [evalBefore, evalAfter] = await evaluateFens(entry.fenBefore, entry.fenAfter);
      const mover = entry.fenBefore.split(' ')[1] === 'b' ? 'black' : 'white';
      const { verdict } = classifyMoveVerdict(evalBefore, evalAfter, mover, entry.moveUci, entry.fenAfter);
      const bestUci = evalBefore.pvs?.[0]?.moves?.[0];
      const bestCoords = bestUci && bestUci !== entry.moveUci ? sqIndexFromUci(bestUci) : null;
      const hl = [entry.fromSq, entry.toSq].filter((s) => s >= 0);
      renderBoard(entry.fenAfter, hl, bestCoords);
      showEval(evalAfter, entry.fenAfter);
      setVerdictBadge(`${entry.label} · ${verdict}`, verdict);
      // Nothing is left to explain with a best reply
      const end = describeGameEnd(entry.moveSan, entry.fenAfter);
      if (end || verdict === 'Checkmate') {
        outputEl.textContent = end ?? '';
        statusEl.textContent = 'Done.';
        return;
      }
      position = { fen: entry.fenBefore, moveUci: entry.moveUci, evalBefore, evalAfter, verdict };
    }

    if (!ready) {
      showDownloadRequiredCallout(true);
      return;
    }

    const { prompt, userMessage } = buildPromptForInference({
      ...position,
      task: position.moveUci ? 'explain_move' : 'explain_position',
      level,
      detail,
    });
    const facts = userMessage.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
    // As in the extension: sentences that the board proves false never reach the screen
    const claimGuard = createClaimGuard({ ...position, facts });
    let written = '';
    const showChecked = (final: boolean): void => {
      outputEl.textContent = claimGuard ? claimGuard.check(written, final).text : written;
    };
    promptDebugEl.textContent = userMessage;
    outputEl.textContent = '';
    statusEl.textContent = 'Explaining...';

    await runner.generate(
      prompt,
      (token) => {
        written += token;
        showChecked(false);
      },
      {
        maxTokens: detail === 'long' ? 450 : 256,
        userMessage,
        systemMessage: SYSTEM_MESSAGE,
      }
    );
    showChecked(true);
    statusEl.textContent = 'Done.';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setVerdictBadge('Error', 'blunder');
    statusEl.textContent = `Error: ${msg}`;
    outputEl.textContent = `Could not generate explanation: ${msg}`;
  } finally {
    isBusy = false;
    explainBtn.disabled = false;
  }
});

// Build instant preset buttons + sample PGN button
INSTANT_PRESETS.forEach((preset) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'preset-chip';
  btn.dataset.presetId = preset.id;
  btn.textContent = preset.title;
  btn.addEventListener('click', () => selectInstantPreset(preset, true));
  presetStrip.appendChild(btn);
});

const pgnChip = document.createElement('button');
pgnChip.type = 'button';
pgnChip.className = 'preset-chip';
pgnChip.dataset.presetId = '__SAMPLE_PGN__';
pgnChip.textContent = SAMPLE_PGN_LABEL;
pgnChip.addEventListener('click', selectSamplePgn);
presetStrip.appendChild(pgnChip);

// Initialize from hash/query deep-link if present, otherwise first verified instant example (<100 ms)
const initialLinkSource = window.location.hash || window.location.search;
if (!applyDeepLink(initialLinkSource)) {
  selectInstantPreset(INSTANT_PRESETS[0], false);
}

window.addEventListener('hashchange', () => {
  applyDeepLink(window.location.hash);
});

refreshDownloadButton();

void Promise.all([
  runner.isModelCached('2B'),
  runner.isModelCached('0.8B'),
]).then(([cached2B, cached08B]) => {
  cachedModelMap['2B'] = cached2B;
  cachedModelMap['0.8B'] = cached08B;
  if (!userChangedModel) {
    // Visitors who already have only the larger model keep it
    modelSelect.value = cached2B && !cached08B ? '2B' : '0.8B';
  }
  refreshDownloadButton();
  if (outputEl.querySelector('.output-callout')) {
    const selectedModel = getSelectedModel();
    if (cachedModelMap[selectedModel]) {
      outputEl.textContent = `${MODEL_UI_LABELS[selectedModel].short} is cached. Click Explain move.`;
    } else {
      showDownloadRequiredCallout();
    }
  }
});
