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
import { kingCastlesTo, parseUci, squareFile, squareRank } from 'chessops/util';
import type { Verdict } from '../../../core/ts/src/facts.js';
import { allowedMateVerdict } from '../../../core/ts/src/mateVerdict.js';
import { lookupOpening } from '../../../core/ts/src/openings.js';
import type { EngineEval, EngineScore } from '../types.js';
import { formatMoveUci } from './moveResolution.js';

export type VerdictTone = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder' | 'neutral';

export interface MoveVerdictResult {
  verdict: Verdict | 'Checkmate';
  tone: VerdictTone;
  winChanceBefore: number;
  winChanceAfter: number;
  cpLossEstimate: number;
  scoreBeforeText: string;
  scoreAfterText: string;
}

interface PvStep {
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

const SQUARE_NAMES: readonly string[] = Array.from({ length: 64 }, (_, sq) =>
  String.fromCharCode(97 + (sq & 7), 49 + (sq >> 3))
);

const STANDARD_CASTLING_ROOK_TO_KING: Record<string, { standard: string; right: string }> = {
  e1h1: { standard: 'e1g1', right: 'K' },
  e1a1: { standard: 'e1c1', right: 'Q' },
  e8h8: { standard: 'e8g8', right: 'k' },
  e8a8: { standard: 'e8c8', right: 'q' },
};

interface FenAnalysisEntry {
  pos: Chess | null;
  turn: Color | null;
  isCheck?: boolean;
  isCheckmate?: boolean;
  isStalemate?: boolean;
  isInsufficientMaterial?: boolean;
  hasSingleLegalMove?: boolean;
  occupiedSize?: number;
  quietPawnPushes?: readonly string[];
  firstMoveSteps?: Map<string, PvStep | null>;
}

const MAX_FEN_ANALYSIS_CACHE = 64;
const MAX_SAN_RESOLVE_CACHE = 128;
const fenAnalysisCache = new Map<string, FenAnalysisEntry>();
const sanResolveCache = new Map<string, ResolvedSanMove | null>();

function squareToString(sq: number): string {
  return SQUARE_NAMES[sq];
}

function getFenTurn(fen?: string | null): Color | null {
  if (!fen) return null;
  const trimmed = fen.trim();
  const sp = trimmed.indexOf(' ');
  if (sp === -1) return null;
  let i = sp + 1;
  while (i < trimmed.length && trimmed.charCodeAt(i) <= 32) i++;
  const ch = trimmed.charCodeAt(i);
  if (ch === 119) return 'white'; // 'w'
  if (ch === 98) return 'black'; // 'b'
  return null;
}

function getFenEntry(fen?: string | null): FenAnalysisEntry | null {
  if (!fen) return null;
  const cached = fenAnalysisCache.get(fen);
  if (cached) {
    fenAnalysisCache.delete(fen);
    fenAnalysisCache.set(fen, cached);
    return cached;
  }

  let pos: Chess | null = null;
  try {
    const setup = parseFen(fen);
    if (setup.isOk) {
      const chess = Chess.fromSetup(setup.value);
      if (chess.isOk) {
        pos = chess.value;
      }
    }
  } catch {
    pos = null;
  }

  const entry: FenAnalysisEntry = {
    pos,
    turn: pos ? pos.turn : getFenTurn(fen),
  };

  if (fenAnalysisCache.size >= MAX_FEN_ANALYSIS_CACHE) {
    const oldest = fenAnalysisCache.keys().next().value;
    if (oldest !== undefined) fenAnalysisCache.delete(oldest);
  }
  fenAnalysisCache.set(fen, entry);
  return entry;
}

function entryIsCheck(entry: FenAnalysisEntry | null): boolean {
  if (!entry?.pos) return false;
  if (entry.isCheck === undefined) {
    entry.isCheck = entry.pos.isCheck();
  }
  return entry.isCheck;
}

function entryIsCheckmate(entry: FenAnalysisEntry | null): boolean {
  if (!entry?.pos) return false;
  if (entry.isCheckmate === undefined) {
    entry.isCheckmate = entryIsCheck(entry) ? entry.pos.isCheckmate() : false;
  }
  return entry.isCheckmate;
}

function entryIsStalemate(entry: FenAnalysisEntry | null): boolean {
  if (!entry?.pos) return false;
  if (entry.isStalemate === undefined) {
    entry.isStalemate = entryIsCheck(entry) ? false : entry.pos.isStalemate();
  }
  return entry.isStalemate;
}

function entryIsInsufficientMaterial(entry: FenAnalysisEntry | null): boolean {
  if (!entry?.pos) return false;
  if (entry.isInsufficientMaterial === undefined) {
    entry.isInsufficientMaterial = entry.pos.isInsufficientMaterial();
  }
  return entry.isInsufficientMaterial;
}

function entryOccupiedSize(entry: FenAnalysisEntry | null): number {
  if (!entry?.pos) return 0;
  if (entry.occupiedSize === undefined) {
    entry.occupiedSize = entry.pos.board.occupied.size();
  }
  return entry.occupiedSize;
}

function entryHasSingleLegalMove(entry: FenAnalysisEntry | null): boolean {
  if (!entry?.pos) return false;
  if (entry.hasSingleLegalMove === undefined) {
    entry.hasSingleLegalMove = hasSingleLegalMove(entry.pos);
  }
  return entry.hasSingleLegalMove;
}

function entryQuietPawnPushes(entry: FenAnalysisEntry | null): readonly string[] {
  if (!entry?.pos) return [];
  if (entry.quietPawnPushes === undefined) {
    const pos = entry.pos;
    const turn = pos.turn;
    const promoRank = turn === 'white' ? 7 : 0;
    const pawns = pos.board.pawn.intersect(pos.board[turn]);
    const pushes: string[] = [];
    for (const from of pawns) {
      const fromFile = squareFile(from);
      const dests = pos.dests(from);
      for (const dest of dests) {
        if (squareFile(dest) === fromFile && squareRank(dest) !== promoRank) {
          pushes.push(SQUARE_NAMES[dest]);
        }
      }
    }
    entry.quietPawnPushes = pushes;
  }
  return entry.quietPawnPushes;
}

function normalizeCastlingUci(uci: string, fenBefore?: string): string {
  const lower = uci.trim().toLowerCase();
  const mapping = STANDARD_CASTLING_ROOK_TO_KING[lower];
  if (!mapping || !fenBefore) return lower;
  const castlingField = fenBefore.trim().split(/\s+/)[2] || '';
  // Chess960 FENs can name the file of the rook instead: "H" for "K"
  const rookFile = mapping.right < 'a' ? lower[2].toUpperCase() : lower[2];
  return castlingField.includes(mapping.right) || castlingField.includes(rookFile) ? mapping.standard : lower;
}

function formatNormalizedMove(pos: Chess, move: NormalMove): { from: string; to: string; uci: string } {
  const piece = pos.board.get(move.from);
  const toSq =
    piece?.role === 'king' && pos.board[pos.turn].has(move.to)
      ? kingCastlesTo(pos.turn, move.to > move.from ? 'h' : 'a')
      : move.to;
  // The king of the Chess960 move "f1h1" lands on g1, but "f1g1" is the move Kg1
  return { from: squareToString(move.from), to: squareToString(toSq), uci: formatMoveUci(pos, move) };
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

function winChanceFromScoreAndEntry(
  score: EngineScore | undefined,
  entry: FenAnalysisEntry | null
): number {
  if (entry?.pos) {
    if (entryIsCheckmate(entry)) {
      return entry.turn === 'white' ? 0 : 100;
    }
    if (entryIsStalemate(entry) || entryIsInsufficientMaterial(entry)) {
      return 50;
    }
  }

  if (!score) return 50;

  if (score.type === 'mate') {
    const m = Math.trunc(Number(score.value ?? 0));
    if (m > 0) return 100;
    if (m < 0) return 0;
    const turn = entry?.turn ?? null;
    if (turn === 'white') return 0;
    if (turn === 'black') return 100;
    return 50;
  }

  return cpToWhiteWinChance(scoreToWhiteCpSafe(score, entry?.turn ?? null));
}

function formatScoreFromScoreAndEntry(
  score: EngineScore | undefined,
  entry: FenAnalysisEntry | null
): string {
  if (entry?.pos) {
    if (entryIsCheckmate(entry)) return '#';
    if (entryIsStalemate(entry) || entryIsInsufficientMaterial(entry)) return '0.0';
  }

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
 * Computes White's winning chance percentage (0..100) from an `EngineEval`.
 * Properly handles checkmate positions (`pos.isCheckmate()` and `score mate 0`):
 * the side to move is checkmated, so the opponent has 100% win chance.
 */
export function evalToWhiteWinChance(
  evalObj: EngineEval | null | undefined,
  fen?: string
): number {
  const effectiveFen = fen || evalObj?.fen;
  const entry = getFenEntry(effectiveFen);
  return winChanceFromScoreAndEntry(evalObj?.pvs?.[0]?.score, entry);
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
  const entry = getFenEntry(effectiveFen);
  return formatScoreFromScoreAndEntry(evalObj?.pvs?.[0]?.score, entry);
}

const LOST_CHANCE = 10;
const NEARLY_LOST_CHANCE = 15;
/** The game was lost already, whatever the move. "Good" then only means that it did not get much worse. */
export const wasLostAnyway = (chanceBefore: number, chanceAfter: number): boolean =>
  chanceBefore < LOST_CHANCE || (chanceBefore < NEARLY_LOST_CHANCE && chanceAfter < LOST_CHANCE);

/** Longer mates are hard to see, and a winning side does not need them. */
const SHORT_MATE = 3;

/** True when a side had a mate in at most three moves and has no forced mate any more. */
export function missesShortMate(before: EngineScore | undefined, after: EngineScore | undefined, isWhite: boolean): boolean {
  const mateIn = (score: EngineScore | undefined) => (score?.type === 'mate' ? score.value * (isWhite ? 1 : -1) : 0);
  const had = mateIn(before);
  return had > 0 && had <= SHORT_MATE && after !== undefined && after.type !== 'mate';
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
  const entryBefore = getFenEntry(evalBefore.fen);
  const entryAfter = getFenEntry(effectiveFenAfter);

  const scoreBefore = evalBefore.pvs?.[0]?.score;
  const scoreBeforeText = formatScoreFromScoreAndEntry(scoreBefore, entryBefore);
  const whiteWcBefore = winChanceFromScoreAndEntry(scoreBefore, entryBefore);
  const winChanceBefore = isWhite ? whiteWcBefore : 100 - whiteWcBefore;

  const evalAfterScore = evalAfter?.pvs?.[0]?.score;
  const isDeliveredCheckmate = Boolean(
    entryIsCheckmate(entryAfter) ||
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
    ? formatScoreFromScoreAndEntry(evalAfterScore, entryAfter)
    : scoreBeforeText;
  const whiteWcAfter = evalAfter
    ? winChanceFromScoreAndEntry(evalAfterScore, entryAfter)
    : whiteWcBefore;
  const winChanceAfter = isWhite ? whiteWcAfter : 100 - whiteWcAfter;

  const sideSign = isWhite ? 1 : -1;
  const cpBefore = scoreBefore
    ? Math.max(-1500, Math.min(1500, scoreToWhiteCpSafe(scoreBefore, entryBefore?.turn))) * sideSign
    : 0;
  const cpAfter = evalAfterScore
    ? Math.max(-1500, Math.min(1500, scoreToWhiteCpSafe(evalAfterScore, entryAfter?.turn))) * sideSign
    : cpBefore;
  const cpLossEstimate = Math.max(0, Math.round(cpBefore - cpAfter));

  const pvs = evalBefore.pvs ?? [];
  const bestUci = pvs[0]?.moves?.[0] || '';
  const normPlayed = playedUci ? normalizeCastlingUci(playedUci, evalBefore.fen) : '';
  const normBest = bestUci ? normalizeCastlingUci(bestUci, evalBefore.fen) : '';
  const isBestMove = Boolean(normPlayed && normBest && normPlayed === normBest);

  if (isBestMove) {
    if (entryHasSingleLegalMove(entryBefore)) {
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
      const whiteWcSecond = winChanceFromScoreAndEntry(pvs[1].score, entryBefore);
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
  const mateVerdict =
    !isBestMove && scoreBefore ? allowedMateVerdict(scoreBefore, evalAfter, isWhite) : null;
  if (mateVerdict) {
    return {
      verdict: mateVerdict,
      tone: mateVerdict.toLowerCase() as VerdictTone,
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
  // A move that still wins can lose no win chance at all and yet miss a mate in one
  if (drop >= 5.0 || (!isBestMove && missesShortMate(scoreBefore, evalAfterScore, isWhite))) {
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

/** The first line for the user to read: `plies` moves, and a move or two more when that is in the middle of a trade. */
export function formatShortLine(fen: string, evalObj: EngineEval | null | undefined, plies: number): FormattedPvLine | undefined {
  const moves = evalObj?.pvs?.[0]?.moves ?? [];
  let end = plies;
  // Two moves in a row to the same square: the second one takes back
  while (end < plies + 3 && moves[end]?.slice(2, 4) === moves[end - 1]?.slice(2, 4)) end++;
  return formatMultiPvLines(fen, evalObj, end)[0];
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
  const entry = getFenEntry(fen);
  const basePos = entry?.pos;
  if (!basePos) return [];

  const result: FormattedPvLine[] = [];
  const limitPlies = Math.max(1, maxPlies);

  for (let idx = 0; idx < evalObj.pvs.length; idx++) {
    const pv = evalObj.pvs[idx];
    if (!pv || !Array.isArray(pv.moves) || pv.moves.length === 0) continue;

    const stepsToReplay = Math.min(pv.moves.length, limitPlies);

    // Fast path for single-ply PV formatting (used on every Stockfish progress tick):
    // memoize (fen, firstUci) -> PvStep on FenAnalysisEntry to skip clone + makeSan + makeFen.
    if (stepsToReplay === 1) {
      const rawFirst = pv.moves[0];
      let firstSteps = entry.firstMoveSteps;
      if (!firstSteps) {
        firstSteps = new Map();
        entry.firstMoveSteps = firstSteps;
      }
      let step = firstSteps.get(rawFirst);
      if (step === undefined) {
        const pos = basePos.clone();
        const move = parseUciOnBoard(pos, rawFirst);
        if (move) {
          const { from, to, uci } = formatNormalizedMove(pos, move);
          const san = makeSanAndPlay(pos, move);
          const fenAfter = makeFen(pos.toSetup());
          step = { san, uci, from, to, fenAfter };
        } else {
          step = null;
        }
        firstSteps.set(rawFirst, step);
      }
      if (!step) continue;

      result.push({
        rank: idx + 1,
        firstUci: step.uci,
        firstSan: step.san,
        from: step.from,
        to: step.to,
        scoreText: formatScoreFromScoreAndEntry(pv.score, entry),
        whiteWinChance: winChanceFromScoreAndEntry(pv.score, entry),
        pvSans: [step.san],
        pvUcis: [step.uci],
        pvSteps: [step],
      });
      continue;
    }

    const pos = basePos.clone();
    const pvSteps: PvStep[] = [];
    const pvSans: string[] = [];
    const pvUcis: string[] = [];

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

    result.push({
      rank: idx + 1,
      firstUci: pvSteps[0].uci,
      firstSan: pvSteps[0].san,
      from: pvSteps[0].from,
      to: pvSteps[0].to,
      scoreText: formatScoreFromScoreAndEntry(pv.score, entry),
      whiteWinChance: winChanceFromScoreAndEntry(pv.score, entry),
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
  if (!trimmed || !fen) return null;

  const cacheKey = `${fen}\0${trimmed}`;
  if (sanResolveCache.has(cacheKey)) {
    const cached = sanResolveCache.get(cacheKey) ?? null;
    sanResolveCache.delete(cacheKey);
    sanResolveCache.set(cacheKey, cached);
    return cached ? { ...cached } : null;
  }

  const entry = getFenEntry(fen);
  if (!entry?.pos) return null;

  const pos = entry.pos.clone();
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

  let resolved: ResolvedSanMove | null = null;
  if (matched) {
    const { from, to, uci } = formatNormalizedMove(pos, matched);
    const canonicalSan = makeSanAndPlay(pos, matched);
    const fenAfter = makeFen(pos.toSetup());
    resolved = { from, to, uci, san: canonicalSan, fenAfter };
  }

  if (sanResolveCache.size >= MAX_SAN_RESOLVE_CACHE) {
    const oldest = sanResolveCache.keys().next().value;
    if (oldest !== undefined) sanResolveCache.delete(oldest);
  }
  sanResolveCache.set(cacheKey, resolved);
  return resolved ? { ...resolved } : null;
}

export interface LegalPawnPushSets {
  before: Set<string>;
  after: Set<string>;
  all: Set<string>;
}

const BARE_PAWN_PUSH_RE = /^[a-h][2-7]$/;

function collectQuietPawnPushesForFen(fen: string | undefined, target: Set<string>): void {
  if (!fen) return;
  const pushes = entryQuietPawnPushes(getFenEntry(fen));
  for (let i = 0; i < pushes.length; i++) {
    target.add(pushes[i]);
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

  const all = new Set<string>(before);
  for (const sq of after) all.add(sq);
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
  const entryAfter = getFenEntry(fenAfter);

  // If the resulting position is already checkmate, we know the exact eval in 0ms
  if (entryIsCheckmate(entryAfter)) {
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

  const entryBefore = getFenEntry(fenBefore);
  const entryAfter = getFenEntry(fenAfter);
  const cleanSan = (moveSan || '').trim();

  if (entryAfter?.pos) {
    if (entryIsCheckmate(entryAfter)) {
      addTag('Checkmate');
    } else if (entryIsStalemate(entryAfter)) {
      addTag('Stalemate');
    } else if (entryIsCheck(entryAfter)) {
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
    entryBefore?.pos &&
    entryAfter?.pos &&
    entryOccupiedSize(entryAfter) < entryOccupiedSize(entryBefore);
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
