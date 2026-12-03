/**
 * Fast, pure Chess Analysis Insights Helper for Second Chrome Extension.
 *
 * Computes immediate engine intelligence (~0ms, zero LLM dependency) from
 * `EngineEval` and FEN strings using `chessops`:
 * - White/side winning chances with proper checkmate (`score mate 0`) handling
 * - Formatted engine score strings (`+1.4`, `-0.8`, `+M3`, `-M2`, `#`, `0.0`)
 * - Move verdict classification (explicitly fixing checkmate-as-blunder)
 * - Multi-PV conversion to SAN lines + step-by-step FENs for mini-board & arrows
 * - SAN -> exact `{ from, to, uci, fenAfter }` resolution for interactive hover arrows
 * - Safe `deriveEvalAfterSafe` with accurate forced-mate countdown
 * - Sub-millisecond quick tags (`Checkmate`, `Check`, `Capture`, `Castle`, `Promotion`, Opening)
 */

import { Chess } from 'chessops';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan, makeSanAndPlay, parseSan } from 'chessops/san';
import type { Color, NormalMove, Role } from 'chessops/types';
import { isNormal } from 'chessops/types';
import { kingCastlesTo, parseUci, roleToChar, squareRank } from 'chessops/util';
import { lookupOpening } from '../../../core/ts/src/openings.js';
import type { EngineEval, EngineScore } from '../types.js';

export type VerdictTone = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder' | 'neutral';

export interface MoveVerdictResult {
  verdict: string;
  tone: VerdictTone;
  winChanceBefore: number;
  winChanceAfter: number;
  cpLossEstimate: number;
  scoreBeforeText: string;
  scoreAfterText: string;
}

export interface PvStep {
  san: string;
  uci: string;
  from: string;
  to: string;
  fenAfter: string;
}

export interface FormattedPvLine {
  rank: number;
  firstUci: string;
  firstSan: string;
  from: string;
  to: string;
  scoreText: string;
  whiteWinChance: number;
  pvSans: string[];
  pvUcis: string[];
  pvSteps: PvStep[];
}

export interface ResolvedSanMove {
  from: string;
  to: string;
  uci: string;
  san: string;
  fenAfter: string;
}

const PROMO_ROLES: readonly Role[] = ['queen', 'rook', 'bishop', 'knight'];

const STANDARD_CASTLING_ROOK_TO_KING: Record<string, { standard: string; right: string }> = {
  e1h1: { standard: 'e1g1', right: 'K' },
  e1a1: { standard: 'e1c1', right: 'Q' },
  e8h8: { standard: 'e8g8', right: 'k' },
  e8a8: { standard: 'e8c8', right: 'q' },
};

function squareToString(sq: number): string {
  const file = String.fromCharCode('a'.charCodeAt(0) + (sq % 8));
  const rank = String.fromCharCode('1'.charCodeAt(0) + Math.floor(sq / 8));
  return file + rank;
}

function parseChessPosition(fen?: string | null): Chess | null {
  if (!fen) return null;
  try {
    const setup = parseFen(fen);
    if (setup.isErr) return null;
    const chess = Chess.fromSetup(setup.value);
    return chess.isOk ? chess.value : null;
  } catch {
    return null;
  }
}

function getFenTurn(fen?: string | null): Color | null {
  if (!fen) return null;
  const parts = fen.trim().split(/\s+/);
  if (parts[1] === 'w') return 'white';
  if (parts[1] === 'b') return 'black';
  return null;
}

function normalizeCastlingUci(uci: string, fenBefore?: string): string {
  const lower = uci.trim().toLowerCase();
  const mapping = STANDARD_CASTLING_ROOK_TO_KING[lower];
  if (!mapping || !fenBefore) return lower;
  const castlingField = fenBefore.trim().split(/\s+/)[2] || '';
  return castlingField.includes(mapping.right) ? mapping.standard : lower;
}

function formatNormalizedMove(pos: Chess, move: NormalMove): { from: string; to: string; uci: string } {
  const piece = pos.board.get(move.from);
  const toSq =
    piece?.role === 'king' && pos.board[pos.turn].has(move.to)
      ? kingCastlesTo(pos.turn, move.to > move.from ? 'h' : 'a')
      : move.to;
  const from = squareToString(move.from);
  const to = squareToString(toSq);
  const promo = move.promotion ? roleToChar(move.promotion) : '';
  return { from, to, uci: `${from}${to}${promo}` };
}

function parseUciOnBoard(pos: Chess, rawUci: string): NormalMove | null {
  const parsed = parseUci(rawUci.trim().toLowerCase());
  if (!parsed || !isNormal(parsed)) return null;
  if (pos.isLegal(parsed)) return parsed;

  // Handle standard castling UCI (e.g., e1g1) when chessops expects king-captures-rook internally or vice versa
  const piece = pos.board.get(parsed.from);
  if (piece?.role === 'king') {
    const dests = pos.dests(parsed.from);
    for (const dest of dests) {
      if (pos.board[pos.turn].has(dest)) {
        const kingDest = kingCastlesTo(pos.turn, dest > parsed.from ? 'h' : 'a');
        if (kingDest === parsed.to || dest === parsed.to) {
          const castlingMove: NormalMove = { from: parsed.from, to: dest };
          if (pos.isLegal(castlingMove)) return castlingMove;
        }
      }
    }
  }
  return null;
}

function scoreToWhiteCpSafe(score: EngineScore, fenTurn?: Color | null): number {
  if (score.type === 'cp') {
    return Number.isFinite(score.value) ? score.value : 0;
  }
  if (score.type === 'mate') {
    const m = Math.trunc(Number(score.value ?? 0));
    if (m > 0) return 10000 - m * 10;
    if (m < 0) return -10000 - m * 10;
    // score mate 0 means the side to move is ALREADY checkmated!
    if (fenTurn === 'white') return -10000;
    if (fenTurn === 'black') return 10000;
    return 0;
  }
  return 0;
}

function cpToWhiteWinChance(cp: number): number {
  const clamped = Math.max(-10000, Math.min(10000, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

function hasSingleLegalMove(pos: Chess): boolean {
  let count = 0;
  const turn = pos.turn;
  const promoRank = turn === 'white' ? 7 : 0;

  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    if (!piece) continue;
    for (const dest of dests) {
      if (piece.role === 'pawn' && squareRank(dest) === promoRank && !pos.board[turn].has(dest)) {
        count += 4;
      } else {
        count += 1;
      }
      if (count > 1) return false;
    }
  }
  return count === 1;
}

/**
 * Computes White's winning chance percentage (0..100) from an `EngineEval`.
 * Properly handles checkmate positions (`pos.isCheckmate()` and `score mate 0`):
 * the side to move is checkmated, so the opponent has 100% win chance.
 */
export function evalToWhiteWinChance(
  evalObj: EngineEval | null | undefined,
  fen?: string
): number {
  const effectiveFen = fen || evalObj?.fen;
  const pos = parseChessPosition(effectiveFen);
  if (pos) {
    if (pos.isCheckmate()) {
      return pos.turn === 'white' ? 0 : 100;
    }
    if (pos.isStalemate() || pos.isInsufficientMaterial()) {
      return 50;
    }
  }

  const score = evalObj?.pvs?.[0]?.score;
  if (!score) return 50;

  if (score.type === 'mate') {
    const m = Math.trunc(Number(score.value ?? 0));
    if (m > 0) return 100;
    if (m < 0) return 0;
    // mate 0 -> side to move is checkmated
    const turn = pos?.turn ?? getFenTurn(effectiveFen);
    if (turn === 'white') return 0;
    if (turn === 'black') return 100;
    return 50;
  }

  return cpToWhiteWinChance(scoreToWhiteCpSafe(score, pos?.turn ?? getFenTurn(effectiveFen)));
}

/**
 * Formats an `EngineEval`'s primary score into a concise human-readable string
 * from White's perspective (`+1.4`, `-0.8`, `+M3`, `-M2`, `#`, `0.0`).
 */
export function formatEngineScore(
  evalObj: EngineEval | null | undefined,
  fen?: string
): string {
  const effectiveFen = fen || evalObj?.fen;
  const pos = parseChessPosition(effectiveFen);
  if (pos) {
    if (pos.isCheckmate()) return '#';
    if (pos.isStalemate() || pos.isInsufficientMaterial()) return '0.0';
  }

  const score = evalObj?.pvs?.[0]?.score;
  if (!score) return '0.0';

  if (score.type === 'mate') {
    const m = Math.trunc(Number(score.value ?? 0));
    if (m === 0) return '#';
    return m > 0 ? `+M${m}` : `-M${Math.abs(m)}`;
  }

  const pawns = score.value / 100;
  if (!Number.isFinite(pawns) || Math.abs(pawns) < 0.05) {
    return '0.0';
  }
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}

/**
 * Classifies move quality with win-chance swing, estimated centipawn loss, and formatted scores.
 * Explicitly detects checkmate on `fenAfter` / `score mate 0` so delivering checkmate is never
 * misclassified as a Blunder.
 */
export function classifyMoveVerdict(
  evalBefore: EngineEval,
  evalAfter: EngineEval | null | undefined,
  moverColor: 'white' | 'black',
  playedUci?: string,
  fenAfter?: string
): MoveVerdictResult {
  const isWhite = moverColor === 'white';
  const effectiveFenAfter = fenAfter || evalAfter?.fen;
  const posBefore = parseChessPosition(evalBefore.fen);
  const posAfter = parseChessPosition(effectiveFenAfter);

  const scoreBeforeText = formatEngineScore(evalBefore, evalBefore.fen);
  const whiteWcBefore = evalToWhiteWinChance(evalBefore, evalBefore.fen);
  const winChanceBefore = isWhite ? whiteWcBefore : 100 - whiteWcBefore;

  const evalAfterScore = evalAfter?.pvs?.[0]?.score;
  const isDeliveredCheckmate = Boolean(
    posAfter?.isCheckmate() ||
      (evalAfterScore?.type === 'mate' && Math.trunc(evalAfterScore.value) === 0)
  );

  if (isDeliveredCheckmate) {
    return {
      verdict: 'Checkmate',
      tone: 'best',
      winChanceBefore,
      winChanceAfter: 100,
      cpLossEstimate: 0,
      scoreBeforeText,
      scoreAfterText: '#',
    };
  }

  const scoreAfterText = evalAfter
    ? formatEngineScore(evalAfter, effectiveFenAfter)
    : scoreBeforeText;
  const whiteWcAfter = evalAfter
    ? evalToWhiteWinChance(evalAfter, effectiveFenAfter)
    : whiteWcBefore;
  const winChanceAfter = isWhite ? whiteWcAfter : 100 - whiteWcAfter;

  const sideSign = isWhite ? 1 : -1;
  const cpBefore = evalBefore.pvs?.[0]?.score
    ? Math.max(-1500, Math.min(1500, scoreToWhiteCpSafe(evalBefore.pvs[0].score, posBefore?.turn ?? getFenTurn(evalBefore.fen)))) * sideSign
    : 0;
  const cpAfter = evalAfter?.pvs?.[0]?.score
    ? Math.max(-1500, Math.min(1500, scoreToWhiteCpSafe(evalAfter.pvs[0].score, posAfter?.turn ?? getFenTurn(effectiveFenAfter)))) * sideSign
    : cpBefore;
  const cpLossEstimate = Math.max(0, Math.round(cpBefore - cpAfter));

  const pvs = evalBefore.pvs ?? [];
  const bestUci = pvs[0]?.moves?.[0] || '';
  const normPlayed = playedUci ? normalizeCastlingUci(playedUci, evalBefore.fen) : '';
  const normBest = bestUci ? normalizeCastlingUci(bestUci, evalBefore.fen) : '';
  const isBestMove = Boolean(normPlayed && normBest && normPlayed === normBest);

  if (isBestMove) {
    if (posBefore && hasSingleLegalMove(posBefore)) {
      return {
        verdict: 'Only move',
        tone: 'best',
        winChanceBefore,
        winChanceAfter,
        cpLossEstimate,
        scoreBeforeText,
        scoreAfterText,
      };
    }
    if (pvs.length >= 2 && pvs[1]?.score) {
      const whiteWcSecond = evalToWhiteWinChance(
        { fen: evalBefore.fen, pvs: [pvs[1]] },
        evalBefore.fen
      );
      const wcSecond = isWhite ? whiteWcSecond : 100 - whiteWcSecond;
      if (winChanceBefore - wcSecond >= 15.0) {
        return {
          verdict: 'Only move',
          tone: 'best',
          winChanceBefore,
          winChanceAfter,
          cpLossEstimate,
          scoreBeforeText,
          scoreAfterText,
        };
      }
    }
  }

  const drop = winChanceBefore - winChanceAfter;

  if (isBestMove && drop <= 2.0) {
    return {
      verdict: 'Best',
      tone: 'best',
      winChanceBefore,
      winChanceAfter,
      cpLossEstimate,
      scoreBeforeText,
      scoreAfterText,
    };
  }
  if (drop >= 20.0) {
    return {
      verdict: 'Blunder',
      tone: 'blunder',
      winChanceBefore,
      winChanceAfter,
      cpLossEstimate,
      scoreBeforeText,
      scoreAfterText,
    };
  }
  if (drop >= 10.0) {
    return {
      verdict: 'Mistake',
      tone: 'mistake',
      winChanceBefore,
      winChanceAfter,
      cpLossEstimate,
      scoreBeforeText,
      scoreAfterText,
    };
  }
  if (drop >= 5.0) {
    return {
      verdict: 'Inaccuracy',
      tone: 'inaccuracy',
      winChanceBefore,
      winChanceAfter,
      cpLossEstimate,
      scoreBeforeText,
      scoreAfterText,
    };
  }

  return {
    verdict: 'Good',
    tone: 'good',
    winChanceBefore,
    winChanceAfter,
    cpLossEstimate,
    scoreBeforeText,
    scoreAfterText,
  };
}

/**
 * Converts an `EngineEval`'s Multi-PV UCI lines into rich SAN lines with step-by-step
 * `from`, `to`, and `fenAfter` snapshots for interactive PV previews, mini-board scrubbing,
 * and live board arrows.
 */
export function formatMultiPvLines(
  fen: string,
  evalObj: EngineEval | null | undefined,
  maxPlies = 6
): FormattedPvLine[] {
  if (!evalObj || !Array.isArray(evalObj.pvs) || evalObj.pvs.length === 0) {
    return [];
  }
  const basePos = parseChessPosition(fen);
  if (!basePos) return [];

  const result: FormattedPvLine[] = [];
  const limitPlies = Math.max(1, maxPlies);

  for (let idx = 0; idx < evalObj.pvs.length; idx++) {
    const pv = evalObj.pvs[idx];
    if (!pv || !Array.isArray(pv.moves) || pv.moves.length === 0) continue;

    const pos = basePos.clone();
    const pvSteps: PvStep[] = [];
    const pvSans: string[] = [];
    const pvUcis: string[] = [];

    const stepsToReplay = Math.min(pv.moves.length, limitPlies);
    for (let i = 0; i < stepsToReplay; i++) {
      const move = parseUciOnBoard(pos, pv.moves[i]);
      if (!move) break;
      const { from, to, uci } = formatNormalizedMove(pos, move);
      const san = makeSanAndPlay(pos, move);
      const fenAfter = makeFen(pos.toSetup());
      pvSteps.push({ san, uci, from, to, fenAfter });
      pvSans.push(san);
      pvUcis.push(uci);
    }

    if (pvSteps.length === 0) continue;

    const singleEval: EngineEval = { fen, pvs: [pv] };
    result.push({
      rank: idx + 1,
      firstUci: pvSteps[0].uci,
      firstSan: pvSteps[0].san,
      from: pvSteps[0].from,
      to: pvSteps[0].to,
      scoreText: formatEngineScore(singleEval, fen),
      whiteWinChance: evalToWhiteWinChance(singleEval, fen),
      pvSans,
      pvUcis,
      pvSteps,
    });
  }

  return result;
}

function normalizeSanToken(san: string): string {
  let s = san.trim().replace(/[!?]+$/g, '');
  if (s.startsWith('0-0-0')) {
    s = 'O-O-O' + s.slice(5);
  } else if (s.startsWith('0-0')) {
    s = 'O-O' + s.slice(3);
  }
  return s;
}

function sanTokensMatch(a: string, b: string): boolean {
  const na = normalizeSanToken(a);
  const nb = normalizeSanToken(b);
  if (na === nb) return true;
  return na.replace(/[+#]+$/, '') === nb.replace(/[+#]+$/, '');
}

function* iterateLegalNormalMoves(pos: Chess): Generator<NormalMove> {
  const turn = pos.turn;
  const promoRank = turn === 'white' ? 7 : 0;
  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    if (!piece) continue;
    for (const dest of dests) {
      if (piece.role === 'king' && pos.board[turn].has(dest)) {
        yield { from, to: dest };
      } else if (piece.role === 'pawn' && squareRank(dest) === promoRank) {
        for (const promotion of PROMO_ROLES) {
          yield { from, to: dest, promotion };
        }
      } else {
        yield { from, to: dest };
      }
    }
  }
}

/**
 * Resolves a SAN move string (e.g., `Nf3`, `O-O`, `exd5`, `e8=Q+`) against a FEN
 * into exact `{ from, to, uci, san, fenAfter }` squares for live board arrows & mini-board preview.
 */
export function resolveSanToSquares(fen: string, san: string): ResolvedSanMove | null {
  const trimmed = san.trim();
  if (!trimmed) return null;

  const pos = parseChessPosition(fen);
  if (!pos) return null;

  let matched: NormalMove | null = null;
  const normalized = normalizeSanToken(trimmed);
  if (normalized) {
    const parsed = parseSan(pos, normalized);
    if (parsed && isNormal(parsed) && pos.isLegal(parsed)) {
      matched = parsed;
    }
  }

  if (!matched) {
    for (const move of iterateLegalNormalMoves(pos)) {
      if (sanTokensMatch(makeSan(pos, move), trimmed)) {
        matched = move;
        break;
      }
    }
  }

  if (!matched) return null;

  const { from, to, uci } = formatNormalizedMove(pos, matched);
  const canonicalSan = makeSanAndPlay(pos, matched);
  const fenAfter = makeFen(pos.toSetup());
  return { from, to, uci, san: canonicalSan, fenAfter };
}

export interface LegalPawnPushSets {
  before: Set<string>;
  after: Set<string>;
  all: Set<string>;
}

const BARE_PAWN_PUSH_RE = /^[a-h][2-7]$/;

function collectQuietPawnPushesForFen(fen: string | undefined, target: Set<string>): void {
  if (!fen) return;
  const pos = parseChessPosition(fen);
  if (!pos) return;
  for (const move of iterateLegalNormalMoves(pos)) {
    if (move.promotion) continue;
    if (pos.board.get(move.from)?.role !== 'pawn') continue;
    const san = makeSan(pos, move).replace(/[+#!?]+$/, '');
    if (BARE_PAWN_PUSH_RE.test(san)) {
      target.add(san);
    }
  }
}

/**
 * Collects all legal quiet pawn-push SAN destinations (e.g. `d4`, `e4`) for `fenBefore`
 * and `fenAfter`, allowing the commentary highlighter to reliably distinguish bare pawn
 * moves from square references and route board hover arrows to the exact pawn.
 */
export function collectLegalPawnPushes(
  fenBefore?: string,
  fenAfter?: string,
  playedSan?: string
): LegalPawnPushSets {
  const before = new Set<string>();
  const after = new Set<string>();

  collectQuietPawnPushesForFen(fenBefore, before);
  collectQuietPawnPushesForFen(fenAfter, after);

  if (playedSan) {
    const cleanPlayed = playedSan
      .trim()
      .replace(/^\d+(?:\.{1,3}|\u2026)\s*/, '')
      .replace(/[+#!?]+$/, '');
    if (BARE_PAWN_PUSH_RE.test(cleanPlayed)) {
      before.add(cleanPlayed);
    }
  }

  const all = new Set<string>([...before, ...after]);
  return { before, after, all };
}

/**
 * Safely derives `evalAfter` directly from `evalBefore.pvs` when the played move matches
 * one of the top-N PVs with enough depth (or forced mate).
 * Properly handles mate countdown:
 * - `mate 1` delivered by mover -> `mate 0` (checkmate, `moves: []`)
 * - `mate N` (`|N| > 1`) delivered by mover -> `mate (N - 1)`
 * - Normalizes castling UCI (`e1h1` -> `e1g1`).
 */
export function deriveEvalAfterSafe(
  fenBefore: string,
  moveUci: string | undefined,
  evalBefore: EngineEval,
  fenAfter: string | undefined
): EngineEval | null {
  if (!moveUci || !fenAfter || !Array.isArray(evalBefore?.pvs)) return null;

  const effectiveFenBefore = fenBefore || evalBefore.fen;
  const target = normalizeCastlingUci(moveUci, effectiveFenBefore);
  const isBlackToMove = getFenTurn(effectiveFenBefore) === 'black';
  const posAfter = parseChessPosition(fenAfter);

  // If the resulting position is already checkmate, we know the exact eval in 0ms
  if (posAfter?.isCheckmate()) {
    return {
      fen: fenAfter,
      pvs: [{ moves: [], score: { type: 'mate', value: 0 } }],
      depth: evalBefore.depth,
      source: evalBefore.source,
    };
  }

  for (const pv of evalBefore.pvs) {
    if (!pv || !Array.isArray(pv.moves) || pv.moves.length === 0) continue;
    const pvFirst = normalizeCastlingUci(pv.moves[0] || '', effectiveFenBefore);
    if (pvFirst !== target) continue;

    const score = pv.score;
    const isForcedMate = score?.type === 'mate' && score.value !== 0;

    if (pv.moves.length >= 4 || isForcedMate) {
      let nextScore: EngineScore = score;
      if (score?.type === 'mate' && score.value !== 0) {
        const moverIsMating =
          (!isBlackToMove && score.value > 0) || (isBlackToMove && score.value < 0);
        if (moverIsMating) {
          const absMate = Math.abs(score.value);
          if (absMate === 1) {
            nextScore = { type: 'mate', value: 0 };
          } else {
            nextScore = {
              type: 'mate',
              value: score.value > 0 ? score.value - 1 : score.value + 1,
            };
          }
        }
      }

      return {
        fen: fenAfter,
        pvs: [
          {
            moves: nextScore.type === 'mate' && nextScore.value === 0 ? [] : pv.moves.slice(1),
            score: nextScore,
          },
        ],
        depth:
          typeof evalBefore.depth === 'number' && evalBefore.depth > 1
            ? evalBefore.depth - 1
            : evalBefore.depth,
        source: evalBefore.source,
      };
    }
  }

  return null;
}

/**
 * Extracts instant (<1ms) tactical/structural tags for a move without needing the LLM.
 * Examples: `['Checkmate']`, `['Check', 'Capture']`, `['Castle']`, `['Promotion', 'Check']`,
 * plus recognized opening name when available.
 */
export function extractQuickTags(
  fenBefore: string,
  fenAfter?: string,
  moveSan?: string
): string[] {
  const tags: string[] = [];
  const addTag = (tag: string) => {
    if (tag && !tags.includes(tag)) {
      tags.push(tag);
    }
  };

  const posBefore = parseChessPosition(fenBefore);
  const posAfter = parseChessPosition(fenAfter);
  const cleanSan = (moveSan || '').trim();

  if (posAfter) {
    if (posAfter.isCheckmate()) {
      addTag('Checkmate');
    } else if (posAfter.isStalemate()) {
      addTag('Stalemate');
    } else if (posAfter.isCheck()) {
      addTag('Check');
    }
  } else if (cleanSan.endsWith('#')) {
    addTag('Checkmate');
  } else if (cleanSan.endsWith('+')) {
    addTag('Check');
  }

  if (/^(O-O|0-0)(-O|-0)?[+#!?]*$/.test(cleanSan)) {
    addTag('Castle');
  }

  if (/=[QRBN]/i.test(cleanSan)) {
    addTag('Promotion');
  }

  const sanCapture = cleanSan.includes('x');
  const boardCapture =
    posBefore && posAfter && posAfter.board.occupied.size() < posBefore.board.occupied.size();
  if (sanCapture || boardCapture) {
    addTag('Capture');
  }

  const opening =
    (fenAfter ? lookupOpening(fenAfter) : null) || lookupOpening(fenBefore);
  if (opening) {
    addTag(opening);
  }

  return tags;
}
