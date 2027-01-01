/**
 * Fact extractor for chess positions.
 * This module computes deterministic facts from positions and engine evaluations.
 * It exports functions to evaluate winning chances, classify moves, and extract facts.
 */

import { Chess } from "chessops";
import { attacks, ray } from "chessops/attacks";
import { parseFen } from "chessops/fen";
import { makeSan, makeSanAndPlay } from "chessops/san";
import { SquareSet } from "chessops/squareSet";
import { Color, isNormal, NormalMove, Role } from "chessops/types";
import {
  kingCastlesTo,
  makeSquare,
  opposite,
  parseSquare,
  makeUci,
  parseUci,
  roleToChar,
  squareFile,
  squareRank,
} from "chessops/util";
import { allowedMateVerdict } from "./mateVerdict.js";
import { lookupOpening } from "./openings.js";

export interface EngineScore {
  type: "cp" | "mate";
  value: number;
}

export interface EnginePv {
  moves: string[];
  score: EngineScore;
}

export interface EngineEval {
  fen: string;
  pvs: EnginePv[];
}

export type Verdict =
  | "Best"
  | "Only move"
  | "Good"
  | "Inaccuracy"
  | "Mistake"
  | "Blunder";

export const PIECE_VALUES: Record<Role, number> = {
  pawn: 1,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 0,
};

const CENTRAL_SQUARES = new Set<number>([27, 28, 35, 36]); // d4, e4, d5, e5
const WING_CENTER_45_SQUARES = new Set<number>([26, 29, 34, 37]); // c4, f4, c5, f5
const WHITE_START_MINORS = new Set<number>([1, 2, 5, 6]); // b1, c1, f1, g1
const BLACK_START_MINORS = new Set<number>([57, 58, 61, 62]); // b8, c8, f8, g8
const FILE_LETTERS = "abcdefgh";

/** Check if sq lies inside the central c3-f6 box. */
function isExtendedCenter(sq: number): boolean {
  const f = squareFile(sq);
  const r = squareRank(sq);
  return f >= 2 && f <= 5 && r >= 2 && r <= 5;
}

/** Check if sq lies on central fourth or fifth rank files c through f. */
function isCenter45(sq: number): boolean {
  const f = squareFile(sq);
  const r = squareRank(sq);
  return f >= 2 && f <= 5 && r >= 3 && r <= 4;
}

/** Check whether color still retains any castling rights. */
function hasCastlingRights(pos: Chess, color: Color): boolean {
  return pos.castles.rook[color].a !== undefined || pos.castles.rook[color].h !== undefined;
}

/** Check whether move represents castling in standard or Chess960 UCI. */
function isCastlingMove(pos: Chess, move: NormalMove): boolean {
  const p = pos.board.get(move.from);
  if (!p || p.role !== "king") return false;
  return (
    pos.board[pos.turn].has(move.to) ||
    Math.abs(squareFile(move.to) - squareFile(move.from)) === 2
  );
}

/** Check whether move captures an enemy piece or en passant pawn. */
function isCaptureMove(pos: Chess, move: NormalMove): boolean {
  const p = pos.board.get(move.from);
  if (!p) return false;
  if (p.role === "king" && pos.board[pos.turn].has(move.to)) return false;
  const target = pos.board.get(move.to);
  if (target && target.color !== pos.turn) return true;
  return p.role === "pawn" && pos.epSquare !== undefined && move.to === pos.epSquare;
}

/** Return true if move encodes castling in Chess960 king-takes-friendly-rook notation. */
export function isKingTakesFriendlyRook(pos: Chess, move: NormalMove): boolean {
  const p = pos.board.get(move.from);
  return Boolean(p && p.role === "king" && pos.board[pos.turn].has(move.to));
}

/**
 * Return true for "e1h1", which is a second spelling of "e1g1". A king or rook on another square, as
 * in Chess960, has only the king-takes-rook spelling: "c1g1" is no legal move, and "f1g1" is Kg1.
 */
export function isCastlingAlias(pos: Chess, move: NormalMove): boolean {
  const rookFile = squareFile(move.to);
  return isKingTakesFriendlyRook(pos, move) && squareFile(move.from) === 4 && (rookFile === 0 || rookFile === 7);
}

/** Write "e1h1" as "e1g1". Other Chess960 castling moves have no second spelling. */
function canonicalMoveUci(pos: Chess | undefined, uci: string): string {
  if (!pos || !uci) return uci;
  const move = parseUci(uci);
  if (!move || !isNormal(move) || !isCastlingAlias(pos, move)) return uci;
  const kingDest = kingCastlesTo(pos.turn, move.to > move.from ? "h" : "a");
  return `${makeSquare(move.from)}${makeSquare(kingDest)}`;
}

/** Normalize castling target squares to the king destination square. */
function normalizeMoveTo(pos: Chess, move: NormalMove, color: Color = pos.turn): number {
  const pieceBefore = pos.board.get(move.from);
  if (pieceBefore && pieceBefore.role === "king" && pos.board[color].has(move.to)) {
    return kingCastlesTo(color, move.to > move.from ? "h" : "a");
  }
  return move.to;
}

/** Count squares that the piece on sq attacks, excluding friendly pieces. */
function pieceMobility(pos: Chess, sq: number): number {
  const piece = pos.board.get(sq);
  if (!piece) return 0;
  return attacks(piece, sq, pos.board.occupied).diff(pos.board[piece.color]).size();
}

/** Count pawns on fileIdx for one color or both colors. */
function countPawnsOnFile(pos: Chess, fileIdx: number, color?: Color): number {
  let count = 0;
  const targetColors: Color[] = color ? [color] : ["white", "black"];
  for (const c of targetColors) {
    for (const sq of pos.board.pawn.intersect(pos.board[c])) {
      if (squareFile(sq) === fileIdx) count++;
    }
  }
  return count;
}

/** Classify whether a rook move claims an open or half-open file. */
function classifyRookFileMove(
  posBefore: Chess,
  posAfter: Chess,
  fromSq: number,
  toSq: number,
  moverColor: Color
): "open" | "half-open" | null {
  const fromFile = squareFile(fromSq);
  const toFile = squareFile(toSq);
  if (fromFile === toFile) return null;
  if (countPawnsOnFile(posBefore, toFile, moverColor) > 0) return null;

  const oppColor = opposite(moverColor);
  const fromFriendly = countPawnsOnFile(posBefore, fromFile, moverColor);
  const fromEnemy = countPawnsOnFile(posBefore, fromFile, oppColor);
  const toEnemy = countPawnsOnFile(posAfter, toFile, oppColor);

  if (toEnemy === 0 && (fromFriendly >= 1 || fromEnemy >= 1)) {
    return "open";
  }
  if (toEnemy >= 1 && fromFriendly >= 1) {
    return "half-open";
  }
  return null;
}

/** Return true when move is a pawn capturing an enemy pawn or en passant. */
function isPawnTakesPawn(posBefore: Chess, move: NormalMove): boolean {
  const mover = posBefore.board.get(move.from);
  if (!mover || mover.role !== "pawn") return false;
  if (!isCaptureMove(posBefore, move)) return false;
  if (
    posBefore.epSquare !== undefined &&
    move.to === posBefore.epSquare &&
    !posBefore.board.get(move.to)
  ) {
    return true;
  }
  const target = posBefore.board.get(move.to);
  return target !== undefined && target.role === "pawn";
}

export interface LegalMoveInfo {
  move: NormalMove;
  from: number;
  to: number;
  promotionVal: number;
}

/**
 * Enumerate all legal moves for the current position.
 * Castling destinations use king squares to match standard order.
 */
export function getLegalMoves(pos: Chess): LegalMoveInfo[] {
  const moves: LegalMoveInfo[] = [];
  const turn = pos.turn;
  const promoRank = turn === "white" ? 7 : 0;

  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    if (!piece) continue;

    for (const dest of dests) {
      if (piece.role === "king" && pos.board[turn].has(dest)) {
        const kingDest = kingCastlesTo(turn, dest > from ? "h" : "a");
        moves.push({
          move: { from, to: kingDest },
          from,
          to: kingDest,
          promotionVal: 0,
        });
      } else if (piece.role === "pawn" && squareRank(dest) === promoRank) {
        const promos: Array<{ role: Role; val: number }> = [
          { role: "queen", val: 5 },
          { role: "rook", val: 4 },
          { role: "bishop", val: 3 },
          { role: "knight", val: 2 },
        ];
        for (const p of promos) {
          moves.push({
            move: { from, to: dest, promotion: p.role },
            from,
            to: dest,
            promotionVal: p.val,
          });
        }
      } else {
        moves.push({
          move: { from, to: dest },
          from,
          to: dest,
          promotionVal: 0,
        });
      }
    }
  }
  return moves;
}

/**
 * Convert an engine score to White centipawns.
 * If score type is cp, return the centipawn value.
 * If score type is mate, compute a bounded centipawn value.
 * When score type is unknown, return zero.
 */
export function scoreToWhiteCp(score: EngineScore): number {
  const scoreType = score.type ?? "cp";
  if (scoreType === "cp") {
    return Number(score.value ?? 0);
  }
  if (scoreType === "mate") {
    const m = Math.trunc(Number(score.value ?? 0));
    if (m > 0) return 10000.0 - m * 10.0;
    if (m < 0) return -10000.0 - m * 10.0;
    return 0.0;
  }
  return 0.0;
}

/**
 * Calculate the White winning chance percentage.
 * This function uses the standard Lichess winning chances formula.
 */
export function winChanceWhite(score: EngineScore): number {
  const cp = Math.max(-10000.0, Math.min(10000.0, scoreToWhiteCp(score)));
  return 50.0 + 50.0 * (2.0 / (1.0 + Math.exp(-0.00368208 * cp)) - 1.0);
}

/**
 * Calculate the winning chance percentage for one side.
 * If isWhite is true, return the White winning chance.
 * Otherwise, return one hundred minus the White winning chance.
 */
export function winChance(score: EngineScore, isWhite: boolean = true): number {
  const w = winChanceWhite(score);
  return isWhite ? w : 100.0 - w;
}

export const winChanceSide = winChance;

/**
 * Round a percentage value to the nearest integer.
 * This function rounds half values upward.
 */
export function roundPct(val: number): number {
  return Math.floor(val + 0.5);
}

function hasSingleLegalMove(pos: Chess): boolean {
  let count = 0;
  const turn = pos.turn;
  const promoRank = turn === "white" ? 7 : 0;

  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    if (!piece) continue;
    for (const dest of dests) {
      if (piece.role === "pawn" && squareRank(dest) === promoRank && !pos.board[turn].has(dest)) {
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
 * Classify the quality of a played move.
 * If the move is best and other moves lose win chance, return Only move.
 * If the win chance drop is at least twenty percent, return Blunder.
 * If the drop is at least ten percent, return Mistake.
 * If the drop is at least five percent, return Inaccuracy.
 * If the move lets the opponent force mate, grade it by the score before the move.
 * When the drop is small, return Best or Good.
 */
export function classifyVerdict(
  evalBefore: EngineEval,
  evalAfter: EngineEval | null | undefined,
  moveUci: string,
  parsedPos?: Chess
): Verdict {
  const parseRes = parsedPos ? null : parseFen(evalBefore.fen);
  let verdictPos = parsedPos;
  if (!verdictPos && parseRes && parseRes.isOk) {
    const chessRes = Chess.fromSetup(parseRes.value);
    if (chessRes.isOk) {
      verdictPos = chessRes.value;
    }
  }
  const isWhite = verdictPos
    ? verdictPos.turn === "white"
    : parseRes && parseRes.isOk
      ? parseRes.value.turn === "white"
      : evalBefore.fen.split(" ")[1] === "w";
  const pvs = evalBefore.pvs ?? [];
  const bestMoveUci =
    pvs.length > 0 && pvs[0].moves && pvs[0].moves.length > 0
      ? pvs[0].moves[0]
      : "";
  const normMoveUci = canonicalMoveUci(verdictPos, moveUci);
  const normBestUci = canonicalMoveUci(verdictPos, bestMoveUci);
  const wcBefore =
    pvs.length > 0 && pvs[0].score ? winChanceSide(pvs[0].score, isWhite) : 50.0;

  let wcAfter = wcBefore;
  if (
    evalAfter &&
    evalAfter.pvs &&
    evalAfter.pvs.length > 0 &&
    evalAfter.pvs[0].score
  ) {
    wcAfter = winChanceSide(evalAfter.pvs[0].score, isWhite);
  }

  if (normMoveUci === normBestUci) {
    if (verdictPos && hasSingleLegalMove(verdictPos)) {
      return "Only move";
    }
    if (pvs.length >= 2 && pvs[1].score) {
      const wcSecond = winChanceSide(pvs[1].score, isWhite);
      if (wcBefore - wcSecond >= 15.0) {
        return "Only move";
      }
    }
  }

  const drop = wcBefore - wcAfter;
  if (normMoveUci === normBestUci && drop <= 2.0) {
    return "Best";
  }
  if (normMoveUci !== normBestUci && pvs[0]?.score) {
    const mateVerdict = allowedMateVerdict(pvs[0].score, evalAfter, isWhite);
    if (mateVerdict) return mateVerdict;
  }
  if (drop >= 20.0) {
    return "Blunder";
  }
  if (drop >= 10.0) {
    return "Mistake";
  }
  if (drop >= 5.0) {
    return "Inaccuracy";
  }
  return "Good";
}

/**
 * Convert a sequence of UCI moves to SAN strings.
 * If a move is illegal on the board, stop processing.
 * Return at most maxPlies SAN strings.
 */
export function uciLineToSan(
  fen: string,
  uciMoves: string[],
  maxPlies = 6,
  parsedPos?: Chess
): string[] {
  let pos: Chess;
  if (parsedPos) {
    pos = parsedPos.clone();
  } else {
    const parseRes = parseFen(fen);
    if (parseRes.isErr) return [];
    const chessRes = Chess.fromSetup(parseRes.value);
    if (chessRes.isErr) return [];
    pos = chessRes.value;
  }

  const sanList: string[] = [];
  const limit = Math.min(uciMoves.length, maxPlies);
  for (let i = 0; i < limit; i++) {
    const move = parseUci(uciMoves[i]);
    if (!move || !pos.isLegal(move)) break;
    sanList.push(makeSanAndPlay(pos, move));
  }
  return sanList;
}

const COUNT_WORDS = ["", "a", "two", "three", "four", "five", "six", "seven", "eight"];

/**
 * Compute the material balance fact.
 * When material is equal, return material equal.
 * When one side has more material, name the advantage.
 */
export function computeMaterialFact(pos: Chess): string {
  const b = pos.board;
  const wMask = b.white;
  const bMask = b.black;

  const wP = b.pawn.intersect(wMask).size();
  const wN = b.knight.intersect(wMask).size();
  const wB = b.bishop.intersect(wMask).size();
  const wR = b.rook.intersect(wMask).size();
  const wQ = b.queen.intersect(wMask).size();

  const bP = b.pawn.intersect(bMask).size();
  const bN = b.knight.intersect(bMask).size();
  const bB = b.bishop.intersect(bMask).size();
  const bR = b.rook.intersect(bMask).size();
  const bQ = b.queen.intersect(bMask).size();

  const whitePts = wP + 3 * (wN + wB) + 5 * wR + 9 * wQ;
  const blackPts = bP + 3 * (bN + bB) + 5 * bR + 9 * bQ;
  const diff = whitePts - blackPts;

  if (diff === 0) {
    return "Material: equal.";
  }

  const winnerName = diff > 0 ? "White" : "Black";
  const adv = Math.abs(diff);
  const wWinner = diff > 0;

  const netP = Math.max(0, wWinner ? wP - bP : bP - wP);
  let netN = Math.max(0, wWinner ? wN - bN : bN - wN);
  let netB = Math.max(0, wWinner ? wB - bB : bB - wB);
  const netR = Math.max(0, wWinner ? wR - bR : bR - wR);
  const netQ = Math.max(0, wWinner ? wQ - bQ : bQ - wQ);

  const loserNetP = Math.max(0, wWinner ? bP - wP : wP - bP);
  let loserNetN = Math.max(0, wWinner ? bN - wN : wN - bN);
  let loserNetB = Math.max(0, wWinner ? bB - wB : wB - bB);
  const loserNetR = Math.max(0, wWinner ? bR - wR : wR - bR);
  const loserNetQ = Math.max(0, wWinner ? bQ - wQ : wQ - bQ);

  // A bishop for a knight is an even swap
  const bishopSwap = Math.min(netB, loserNetN);
  netB -= bishopSwap;
  loserNetN -= bishopSwap;
  const knightSwap = Math.min(netN, loserNetB);
  netN -= knightSwap;
  loserNetB -= knightSwap;

  // Exchange advantage
  if (
    adv === 2 &&
    netR === 1 &&
    loserNetN + loserNetB === 1 &&
    netP === 0 &&
    loserNetP === 0 &&
    netQ === 0 &&
    loserNetQ === 0
  ) {
    return `${winnerName} is up the exchange.`;
  }

  // Pieces against pawns or other pieces: "up a pawn" would hide what each side really has
  if (loserNetP + loserNetN + loserNetB + loserNetR + loserNetQ > 0) {
    return `${winnerName} is ahead in material.`;
  }

  const surplus = (
    [
      ["queen", netQ],
      ["rook", netR],
      ["bishop", netB],
      ["knight", netN],
      ["pawn", netP],
    ] as Array<[string, number]>
  )
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${COUNT_WORDS[count] ?? count} ${name}${count > 1 ? "s" : ""}`);
  if (surplus.length > 2) return `${winnerName} is far ahead in material.`;
  const suffix = surplus.length === 1 ? "" : " in material";
  return `${winnerName} is up ${surplus.join(" and ")}${suffix}.`;
}

/**
 * Compute the current game phase fact.
 * When piece count is low, return endgame.
 * When early moves have undeveloped back ranks, return opening.
 * Otherwise, return middlegame.
 */
export function computePhaseFact(pos: Chess): string {
  let majorMinor = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = pos.board.get(sq);
    if (p && p.role !== "pawn" && p.role !== "king") {
      majorMinor++;
    }
  }

  const initialMinors: Array<{ sq: number; color: Color; role: Role }> = [
    { sq: 1, color: "white", role: "knight" }, // b1
    { sq: 2, color: "white", role: "bishop" }, // c1
    { sq: 5, color: "white", role: "bishop" }, // f1
    { sq: 6, color: "white", role: "knight" }, // g1
    { sq: 57, color: "black", role: "knight" }, // b8
    { sq: 58, color: "black", role: "bishop" }, // c8
    { sq: 61, color: "black", role: "bishop" }, // f8
    { sq: 62, color: "black", role: "knight" }, // g8
  ];

  let backrankDeveloped = 0;
  for (const m of initialMinors) {
    const p = pos.board.get(m.sq);
    if (!p || p.color !== m.color || p.role !== m.role) {
      backrankDeveloped++;
    }
  }

  if (majorMinor <= 6) {
    return "Phase: endgame.";
  }
  if (pos.fullmoves <= 10 && majorMinor >= 12 && backrankDeveloped < 6) {
    return "Phase: opening.";
  }
  return "Phase: middlegame.";
}

/**
 * Compute king safety facts for both kings.
 * If a king is in check, return a check fact.
 * If a king has not castled after move nine, return a castling fact.
 */
export function computeKingSafetyFacts(pos: Chess): string[] {
  const facts: string[] = [];
  const entries: Array<{ color: Color; sideName: string; startSq: number }> = [
    { color: "white", sideName: "White", startSq: 4 }, // e1
    { color: "black", sideName: "Black", startSq: 60 }, // e8
  ];

  for (const entry of entries) {
    const ksq = pos.board.kingOf(entry.color);
    if (pos.turn === entry.color && pos.isCheck()) {
      if (ksq !== undefined) {
        facts.push(`${entry.sideName} king is in check on ${makeSquare(ksq)}.`);
      }
    } else if (pos.fullmoves >= 10) {
      const hasCastlingRights =
        pos.castles.rook[entry.color].a !== undefined ||
        pos.castles.rook[entry.color].h !== undefined;
      if (ksq === entry.startSq && hasCastlingRights) {
        facts.push(`${entry.sideName} has not castled.`);
      }
    }
  }
  return facts;
}

/**
 * Find undefended pieces that enemy pieces attack.
 * Return at most two facts for hanging pieces.
 */
export function computeHangingFacts(pos: Chess): string[] {
  const facts: string[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const p = pos.board.get(sq);
    if (!p || p.role === "pawn" || p.role === "king") continue;
    const enemy = opposite(p.color);
    const friendly = p.color;
    if (
      pos.kingAttackers(sq, enemy, pos.board.occupied).nonEmpty() &&
      pos.kingAttackers(sq, friendly, pos.board.occupied).isEmpty()
    ) {
      facts.push(`The ${p.role} on ${makeSquare(sq)} is not defended.`);
    }
  }
  return facts.slice(0, 2);
}

/** Value of what a move takes, including the piece that a promotion adds. */
function takenValue(pos: Chess, move: NormalMove): number {
  if (!isCaptureMove(pos, move)) return 0;
  const target = pos.board.get(move.to);
  const promoted = move.promotion ? PIECE_VALUES[move.promotion] - PIECE_VALUES.pawn : 0;
  return (target ? PIECE_VALUES[target.role] : PIECE_VALUES.pawn) + promoted;
}

/** Points that a capture wins after all sensible recaptures on the same square. */
function exchangeGain(pos: Chess, move: NormalMove): number {
  const next = pos.clone();
  next.play(move);
  let recapture: LegalMoveInfo | null = null;
  let cheapest = Infinity;
  for (const m of getLegalMoves(next).sort(compareLegalMoves)) {
    if (m.to !== move.to || !isCaptureMove(next, m.move)) continue;
    const role = next.board.get(m.from)?.role;
    const cost = role === "king" ? 100 : role ? PIECE_VALUES[role] : Infinity;
    if (cost < cheapest) {
      cheapest = cost;
      recapture = m;
    }
  }
  const lost = recapture ? Math.max(0, exchangeGain(next, recapture.move)) : 0;
  return takenValue(pos, move) - lost;
}

/**
 * Points that a capture really wins: the best capture that the other side then has, anywhere on
 * the board, counts against it.
 */
function safeGain(pos: Chess, move: NormalMove): number {
  const gain = exchangeGain(pos, move);
  if (gain <= 0) return gain;
  const next = pos.clone();
  next.play(move);
  let answer = 0;
  for (const m of getLegalMoves(next)) {
    if (isCaptureMove(next, m.move)) answer = Math.max(answer, exchangeGain(next, m.move));
  }
  return takenValue(pos, move) - answer;
}

/** Return true when the side to move mates in at most `depth` moves that all give check. */
function matesWithCheck(pos: Chess, depth: number): boolean {
  const enemyKingSq = pos.board.kingOf(opposite(pos.turn));
  return getLegalMoves(pos).some((m) => {
    if (!mightGiveCheck(pos, m.move, enemyKingSq)) return false;
    const next = pos.clone();
    next.play(m.move);
    if (!next.isCheck()) return false;
    const replies = getLegalMoves(next);
    if (replies.length === 0) return true;
    return (
      depth > 1 &&
      replies.every((reply) => {
        const after = next.clone();
        after.play(reply.move);
        return matesWithCheck(after, depth - 1);
      })
    );
  });
}

/** Return true when a move lets the other side mate in one or two moves with checks. */
function allowsMate(pos: Chess, move: NormalMove): boolean {
  const next = pos.clone();
  next.play(move);
  return matesWithCheck(next, 2);
}

/** Order legal moves deterministically with higher promotions first. */
function compareLegalMoves(a: LegalMoveInfo, b: LegalMoveInfo): number {
  return a.from !== b.from
    ? a.from - b.from
    : a.to !== b.to
    ? a.to - b.to
    : b.promotionVal - a.promotionVal;
}

/** Quickly filter moves that cannot deliver direct or discovered check. */
function mightGiveCheck(pos: Chess, move: NormalMove, enemyKingSq: number | undefined): boolean {
  if (enemyKingSq === undefined) return false;
  const moverRole = pos.board.getRole(move.from);
  if (!moverRole) return true;
  const effectiveRole = move.promotion ?? moverRole;
  const occAfter = pos.board.occupied.without(move.from).with(move.to);
  if (attacks({ color: pos.turn, role: effectiveRole }, move.to, occAfter).has(enemyKingSq)) {
    return true;
  }
  if (ray(move.from, enemyKingSq).nonEmpty()) {
    return true;
  }
  if (moverRole === "pawn" && pos.epSquare !== undefined && move.to === pos.epSquare) {
    return true;
  }
  if (moverRole === "king" && isCastlingMove(pos, move)) {
    return true;
  }
  return false;
}

/** Return the top Stockfish PV check within 100 centipawns of PV zero. */
function getQualifyingPvCheck(pos: Chess, engineEval?: EngineEval | null): NormalMove | null {
  if (!engineEval || !engineEval.pvs || engineEval.pvs.length === 0) {
    return null;
  }
  const pvs = engineEval.pvs;
  const sideSign = pos.turn === "white" ? 1.0 : -1.0;
  const pv0Score = pvs[0].score;
  const pv0Cp = pv0Score ? scoreToWhiteCp(pv0Score) * sideSign : null;

  const limit = Math.min(3, pvs.length);
  for (let idx = 0; idx < limit; idx++) {
    const pv = pvs[idx];
    const moves = pv.moves ?? [];
    if (moves.length === 0) continue;
    if (idx > 0) {
      if (pv0Cp === null || !pv.score) continue;
      const pvCp = scoreToWhiteCp(pv.score) * sideSign;
      if (pv0Cp - pvCp > 100.0) continue;
    }
    const parsed = parseUci(moves[0]);
    if (!parsed || !isNormal(parsed) || !pos.isLegal(parsed)) continue;
    const after = pos.clone();
    after.play(parsed);
    if (after.isCheck()) {
      return parsed;
    }
  }
  return null;
}

/** True when the engine lists the move among its lines close to the best one, or gives no lines. */
function isEngineCandidate(pos: Chess, move: NormalMove, engineEval?: EngineEval | null): boolean {
  const pvs = engineEval?.pvs ?? [];
  if (pvs.length === 0) return true;
  const isWhite = pos.turn === "white";
  const best = pvs[0].score ? winChanceSide(pvs[0].score, isWhite) : 50.0;
  return pvs.some((pv) => {
    const first = pv.moves?.[0] ? parseUci(pv.moves[0]) : undefined;
    return (
      first !== undefined &&
      isNormal(first) &&
      first.from === move.from &&
      first.to === move.to &&
      (!pv.score || best - winChanceSide(pv.score, isWhite) < 10.0)
    );
  });
}

/** Check if a legal check forces mate, wins material, or wins a clear advantage. */
function isForcingCheck(pos: Chess, move: NormalMove): { isMate: boolean; qualifies: boolean } {
  const moverPiece = pos.board.get(move.from);
  if (!moverPiece) return { isMate: false, qualifies: false };

  const side = pos.turn;
  const opp = opposite(side);
  const origMoverVal = PIECE_VALUES[moverPiece.role];
  const effectiveMover = move.promotion ?? moverPiece.role;
  const moverVal = PIECE_VALUES[effectiveMover];
  const toSq = normalizeMoveTo(pos, move);

  const target = pos.board.get(move.to);
  const isEp =
    moverPiece.role === "pawn" &&
    pos.epSquare !== undefined &&
    move.to === pos.epSquare &&
    !target;
  const isCap = (target !== undefined && target.color !== side) || isEp;
  const targetVal = isEp ? PIECE_VALUES.pawn : target ? PIECE_VALUES[target.role] : 0;

  const after = pos.clone();
  after.play(move);
  if (after.isCheckmate()) {
    return { isMate: true, qualifies: true };
  }

  const oppLegal = getLegalMoves(after);
  const recaptures = oppLegal.filter((r) => normalizeMoveTo(after, r) === toSq);

  // Priority 2: captures material safely or wins an exchange or piece
  if (isCap && (recaptures.length === 0 || targetVal > origMoverVal)) {
    return { isMate: false, qualifies: true };
  }

  // Confirm the checking piece is safe before evaluating non-winning-capture forcing checks
  let isSafe = false;
  if (recaptures.length === 0) {
    isSafe = true;
  } else {
    const defended =
      after.kingAttackers(toSq, side, after.board.occupied).size() >= recaptures.length;
    let allGe = true;
    for (const r of recaptures) {
      const rp = after.board.get(r.from);
      if (!rp || PIECE_VALUES[rp.role] < moverVal) {
        allGe = false;
        break;
      }
    }
    isSafe = defended && allGe;
  }

  if (!isSafe) {
    return { isMate: false, qualifies: false };
  }

  // Priority 3a: royal fork or double attack against an undefended or higher-value piece
  const recapturerFromSqs = new Set<number>(recaptures.map((r) => r.from));
  const checkerAfter = after.board.get(toSq);
  if (checkerAfter) {
    for (const tSq of attacks(checkerAfter, toSq, after.board.occupied)) {
      const tPiece = after.board.get(tSq);
      if (!tPiece || tPiece.color !== opp) continue;
      if (tPiece.role === "pawn" || tPiece.role === "king") continue;
      if (recapturerFromSqs.has(tSq)) continue;
      const isUndefended = after.kingAttackers(tSq, opp, after.board.occupied).isEmpty();
      const isHigher = PIECE_VALUES[tPiece.role] > moverVal;
      if (isUndefended || isHigher) {
        return { isMate: false, qualifies: true };
      }
    }
  }

  // Priority 3b: safe check strips castling rights by forcing a king move
  if (hasCastlingRights(after, opp) && oppLegal.length > 0) {
    const allKingReplies = oppLegal.every((r) => after.board.get(r.from)?.role === "king");
    if (allKingReplies) {
      return { isMate: false, qualifies: true };
    }
  }

  return { isMate: false, qualifies: false };
}

/**
 * Find Stockfish-supported or forcing checks and high value captures.
 * If Stockfish top lines include a check within 100 centipawns, report that check.
 * If no PV check qualifies, report a check only when it wins an advantage.
 * If a capture of a non-pawn piece wins material, record the top capture. A capture that only
 * trades pieces, or that loses the capturing piece, reads as a gain and misleads the model.
 */
export function computeChecksAndCapturesFacts(
  pos: Chess,
  engineEval?: EngineEval | null
): string[] {
  const sideName = pos.turn === "white" ? "White" : "Black";
  const facts: string[] = [];
  let checkMoveSan: string | null = null;
  let checkMoveFromTo: [number, number] | null = null;

  const legalMoves = getLegalMoves(pos);
  legalMoves.sort(compareLegalMoves);

  const pvCheck = getQualifyingPvCheck(pos, engineEval);
  if (pvCheck) {
    checkMoveSan = makeSan(pos, pvCheck);
    checkMoveFromTo = [pvCheck.from, normalizeMoveTo(pos, pvCheck)];
    facts.push(`${sideName} has a check: ${checkMoveSan}.`);
  } else {
    const enemyKingSq = pos.board.kingOf(opposite(pos.turn));
    let mateMove: NormalMove | null = null;
    let firstForcing: NormalMove | null = null;

    for (const m of legalMoves) {
      if (!mightGiveCheck(pos, m.move, enemyKingSq)) continue;
      const clone = pos.clone();
      clone.play(m.move);
      if (!clone.isCheck()) continue;
      const res = isForcingCheck(pos, m.move);
      if (res.isMate) {
        mateMove = m.move;
        break;
      }
      if (res.qualifies && !firstForcing) {
        firstForcing = m.move;
      }
    }

    const chosenCheck = mateMove ?? firstForcing;
    if (chosenCheck) {
      checkMoveSan = makeSan(pos, chosenCheck);
      checkMoveFromTo = [chosenCheck.from, normalizeMoveTo(pos, chosenCheck)];
      facts.push(`${sideName} has a check: ${checkMoveSan}.`);
    }
  }

  // Captures of non-pawn pieces
  interface CaptureItem {
    targetVal: number;
    from: number;
    to: number;
    promotionVal: number;
    move: NormalMove;
    role: Role;
  }
  const captures: CaptureItem[] = [];

  for (const m of legalMoves) {
    const target = pos.board.get(m.move.to);
    if (target && target.color !== pos.turn && target.role !== "pawn") {
      const targetVal = PIECE_VALUES[target.role];
      captures.push({
        targetVal,
        from: m.from,
        to: m.to,
        promotionVal: m.promotionVal,
        move: m.move,
        role: target.role,
      });
    }
  }

  captures.sort((a, b) =>
    a.targetVal !== b.targetVal
      ? b.targetVal - a.targetVal
      : a.from !== b.from
      ? a.from - b.from
      : a.to !== b.to
      ? a.to - b.to
      : b.promotionVal - a.promotionVal
  );

  for (const item of captures) {
    if (
      checkMoveFromTo !== null &&
      item.from === checkMoveFromTo[0] &&
      item.to === checkMoveFromTo[1]
    ) {
      continue;
    }
    if (!isEngineCandidate(pos, item.move, engineEval) || safeGain(pos, item.move) <= 0) continue;
    const san = makeSan(pos, item.move);
    if (san !== checkMoveSan) {
      facts.push(`${sideName} can capture the ${item.role} on ${makeSquare(item.to)} with ${san}.`);
      break;
    }
  }

  return facts;
}

/** A threat wins at least the exchange, or a pawn with check. Other pawn wins are too small to call a threat. */
const MIN_THREAT_GAIN = 2;

/**
 * Find the most dangerous threat for the specified color.
 * A threat is a move that mates or wins a piece when the other side does nothing about it.
 * When the engine gives a reply, the threat must also survive a look at that line: if the reply
 * leaves the winning capture on the board and the engine still does not play it, it wins nothing.
 * A capture that lets the other side mate with checks is no threat either.
 */
export function computeThreatFact(
  pos: Chess,
  color: Color,
  engineEval?: EngineEval | null
): string | null {
  if (pos.isCheck()) return null;

  const setup = pos.toSetup();
  setup.turn = color;
  setup.epSquare = undefined;
  const res = Chess.fromSetup(setup);
  if (res.isErr) return null;
  const temp = res.value;

  const colorName = color === "white" ? "White" : "Black";
  const legalMoves = getLegalMoves(temp);
  legalMoves.sort(compareLegalMoves);

  const enemyKingSq = temp.board.kingOf(opposite(color));
  for (const m of legalMoves) {
    if (!mightGiveCheck(temp, m.move, enemyKingSq)) continue;
    const afterM = temp.clone();
    afterM.play(m.move);
    if (afterM.isCheckmate()) {
      return `${colorName} threatens ${makeSan(temp, m.move)}.`;
    }
  }

  let bestGain = 0;
  let bestMove: NormalMove | null = null;
  for (const m of legalMoves) {
    const target = temp.board.get(m.to);
    if (!target || target.color === color) continue;
    const afterM = temp.clone();
    afterM.play(m.move);
    const gain = safeGain(temp, m.move);
    if (gain < (afterM.isCheck() ? 1 : MIN_THREAT_GAIN)) continue;
    if (gain <= bestGain || isIgnoredByEngine(pos, color, m.move, engineEval)) continue;
    if (!allowsMate(temp, m.move)) {
      bestGain = gain;
      bestMove = m.move;
    }
  }
  return bestMove ? `${colorName} threatens ${makeSan(temp, bestMove)}.` : null;
}

/** True when the engine reply leaves a capture possible and the engine then plays something else. */
function isIgnoredByEngine(
  pos: Chess,
  color: Color,
  capture: NormalMove,
  engineEval?: EngineEval | null
): boolean {
  if (pos.turn === color) return false;
  const line = engineEval?.pvs?.[0]?.moves ?? [];
  const reply = line[0] ? parseUci(line[0]) : undefined;
  const next = line[1] ? parseUci(line[1]) : undefined;
  if (!reply || !isNormal(reply) || !next || !isNormal(next) || !pos.isLegal(reply)) return false;
  const after = pos.clone();
  after.play(reply);
  if (next.from === capture.from && next.to === capture.to) return false;
  return after.isLegal(capture) && isCaptureMove(after, capture) && safeGain(after, capture) > 0;
}

/**
 * Find enemy pieces that the moved piece attacks.
 * If another friendly piece supports the attack, mention that piece.
 * When no attacked piece exists, return null.
 */
export function computeMovedPieceAttackFact(
  posBefore: Chess,
  move: NormalMove,
  boardAfter: Chess
): string | null {
  if (boardAfter.isCheck()) {
    return null;
  }

  const pieceBefore = posBefore.board.get(move.from);
  if (pieceBefore && pieceBefore.role === "king") {
    return null;
  }

  const moverColor = posBefore.turn;
  const toSq = normalizeMoveTo(posBefore, move, moverColor);

  const moveSan = makeSan(posBefore, move);
  const movedPiece = boardAfter.board.get(toSq);
  if (!movedPiece) return null;

  const att = attacks(movedPiece, toSq, boardAfter.board.occupied);
  const attackedBefore = pieceBefore
    ? attacks(pieceBefore, move.from, posBefore.board.occupied)
    : SquareSet.empty();
  interface AttackCandidate {
    score: number;
    sq: number;
    text: string;
  }
  const candidates: AttackCandidate[] = [];

  for (const sq of att) {
    const target = boardAfter.board.get(sq);
    if (target && target.color !== moverColor && target.role !== "king") {
      // The piece attacked this target before the move too
      if (attackedBefore.has(sq)) continue;
      const targetVal = PIECE_VALUES[target.role];
      const otherAttackers = [...boardAfter.kingAttackers(sq, moverColor, boardAfter.board.occupied).without(toSq)];
      const otherNonPawns = otherAttackers.filter((s) => {
        const p = boardAfter.board.get(s);
        return p && p.role !== "pawn" && p.role !== "king";
      });
      otherNonPawns.sort((a, b) => a - b);
      if (otherNonPawns.length > 0) {
        const otherSq = otherNonPawns[0];
        const otherPiece = boardAfter.board.get(otherSq)!;
        candidates.push({
          score: -targetVal,
          sq,
          text: `${moveSan} attacks the ${target.role} on ${makeSquare(sq)} together with the ${otherPiece.role} on ${makeSquare(otherSq)}.`,
        });
      } else if (target.role !== "pawn") {
        candidates.push({
          score: -targetVal,
          sq,
          text: `${moveSan} attacks the ${target.role} on ${makeSquare(sq)}.`,
        });
      }
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => (a.score !== b.score ? a.score - b.score : a.sq - b.sq));
  return candidates[0].text;
}

/** What the engine reply does to the material. */
interface ReplyFacts {
  /** "After Nf6, White's best reply is e5." */
  fact: string;
  /** The reply itself takes a piece and keeps it. */
  capture?: string;
  /** The reply wins a piece on the next move. */
  win?: string;
}

/**
 * Identify the opponent best reply from engine variations, and trace the variation to detect
 * material gain.
 */
function describeReply(
  posBefore: Chess,
  move: NormalMove,
  posAfter: Chess,
  evalAfter?: EngineEval | null
): ReplyFacts | null {
  const pvsMoves = evalAfter?.pvs?.[0]?.moves;
  if (!pvsMoves || pvsMoves.length === 0) return null;
  const replyMove = parseUci(pvsMoves[0]);
  if (!replyMove || !isNormal(replyMove) || !posAfter.isLegal(replyMove)) return null;

  const oppColor = posAfter.turn;
  const oppName = oppColor === "white" ? "White" : "Black";
  const moveSan = makeSan(posBefore, move);
  const replySan = makeSan(posAfter, replyMove);

  const facts: ReplyFacts = { fact: `After ${moveSan}, ${oppName}'s best reply is ${replySan}.` };

  function getNetPts(b: Chess): number {
    let oppPts = 0;
    let moverPts = 0;
    for (let sq = 0; sq < 64; sq++) {
      const p = b.board.get(sq);
      if (!p || p.role === "king") continue;
      if (p.color === oppColor) oppPts += PIECE_VALUES[p.role];
      else moverPts += PIECE_VALUES[p.role];
    }
    return oppPts - moverPts;
  }

  const initialNet = getNetPts(posAfter);

  const sim = posAfter.clone();
  let cap = sim.board.get(replyMove.to);
  let capSqIdx = replyMove.to;
  if (
    !cap &&
    posAfter.epSquare !== undefined &&
    replyMove.to === posAfter.epSquare &&
    posAfter.board.getRole(replyMove.from) === "pawn"
  ) {
    const epDelta = oppColor === "white" ? -8 : 8;
    capSqIdx = replyMove.to + epDelta;
    cap = sim.board.get(capSqIdx);
  }
  sim.play(replyMove);

  for (const uci of pvsMoves.slice(1, 3)) {
    const m = parseUci(uci);
    if (m && sim.isLegal(m)) {
      sim.play(m);
    } else {
      break;
    }
  }

  // Case 1: replyMove captures a piece
  if (cap && cap.color !== oppColor && cap.role !== "king") {
    const capVal = PIECE_VALUES[cap.role];
    const netGain = getNetPts(sim) - initialNet;
    if (netGain >= capVal) {
      const capSq = makeSquare(capSqIdx);
      facts.capture = `After ${moveSan}, ${oppName} captures the ${cap.role} on ${capSq} with ${replySan}.`;
      return facts;
    }
  }

  // Case 2: replyMove does not capture a non-pawn piece
  if ((!cap || cap.role === "pawn") && pvsMoves.length >= 3) {
    const sim2 = posAfter.clone();
    sim2.play(replyMove);
    const m1 = parseUci(pvsMoves[1]);
    if (m1 && sim2.isLegal(m1)) {
      sim2.play(m1);
      const m2 = parseUci(pvsMoves[2]);
      if (m2 && sim2.isLegal(m2)) {
        const cap3 = sim2.board.get(m2.to);
        if (cap3 && cap3.color !== oppColor && cap3.role !== "pawn" && cap3.role !== "king") {
          sim2.play(m2);
          if (pvsMoves.length >= 4) {
            const m3 = parseUci(pvsMoves[3]);
            if (m3 && sim2.isLegal(m3)) {
              sim2.play(m3);
            }
          }
          const netGain = getNetPts(sim2) - initialNet;
          if (netGain >= 2) {
            const sqName = makeSquare(m2.to);
            const pBefore = posBefore.board.get(m2.to);
            const pAfter = posAfter.board.get(m2.to);
            const stoodOnSq =
              (pBefore !== undefined && pBefore.role === cap3.role && pBefore.color === cap3.color) ||
              (pAfter !== undefined && pAfter.role === cap3.role && pAfter.color === cap3.color);
            if (stoodOnSq) {
              facts.win = `After ${replySan}, ${oppName} wins the ${cap3.role} on ${sqName}.`;
            } else {
              facts.win = `After ${replySan}, ${oppName} wins the ${cap3.role}.`;
            }
          }
        }
      }
    }
  }

  return facts;
}

/** The facts of describeReply() as a list. */
export function computeReplyAndMaterialChangeFacts(
  posBefore: Chess,
  move: NormalMove,
  posAfter: Chess,
  evalAfter?: EngineEval | null
): string[] {
  const facts = describeReply(posBefore, move, posAfter, evalAfter);
  return facts ? [facts.fact, facts.capture, facts.win].filter((f): f is string => f !== undefined) : [];
}

/**
 * Check if sqMid lies strictly between sq1 and sq2 along a ray.
 */
export function isBetween(sqMid: number, sq1: number, sq2: number): boolean {
  const r1 = Math.floor(sq1 / 8);
  const c1 = sq1 % 8;
  const rm = Math.floor(sqMid / 8);
  const cm = sqMid % 8;
  const r2 = Math.floor(sq2 / 8);
  const c2 = sq2 % 8;
  const dr = r2 - r1;
  const dc = c2 - c1;

  if (dr === 0 && dc !== 0) {
    return r1 === rm && Math.min(c1, c2) < cm && cm < Math.max(c1, c2);
  }
  if (dc === 0 && dr !== 0) {
    return c1 === cm && Math.min(r1, r2) < rm && rm < Math.max(r1, r2);
  }
  if (Math.abs(dr) === Math.abs(dc) && dr !== 0) {
    const drm = rm - r1;
    const dcm = cm - c1;
    if (Math.abs(drm) !== Math.abs(dcm)) {
      return false;
    }
    if ((dr > 0) !== (drm > 0) || (dc > 0) !== (dcm > 0)) {
      return false;
    }
    return Math.abs(drm) < Math.abs(dr);
  }
  return false;
}

/**
 * Return direction vectors for sliding pieces.
 */
export function getRayDirections(role: Role): Array<[number, number]> {
  const diag: Array<[number, number]> = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const orth: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (role === "bishop") return diag;
  if (role === "rook") return orth;
  if (role === "queen") return [...diag, ...orth];
  return [];
}

/**
 * Scan along a direction vector for the first two pieces.
 */
export function scanRay(
  pos: Chess,
  startSq: number,
  dr: number,
  dc: number
): {
  firstSq: number | null;
  firstPiece: { role: Role; color: Color } | null;
  secondSq: number | null;
  secondPiece: { role: Role; color: Color } | null;
} {
  let r = Math.floor(startSq / 8) + dr;
  let c = (startSq % 8) + dc;
  let firstSq: number | null = null;
  let firstPiece: { role: Role; color: Color } | null = null;
  let secondSq: number | null = null;
  let secondPiece: { role: Role; color: Color } | null = null;

  while (r >= 0 && r < 8 && c >= 0 && c < 8) {
    const sq = r * 8 + c;
    const p = pos.board.get(sq);
    if (p) {
      if (firstSq === null) {
        firstSq = sq;
        firstPiece = p;
      } else if (secondSq === null) {
        secondSq = sq;
        secondPiece = p;
        break;
      }
    }
    r += dr;
    c += dc;
  }
  return { firstSq, firstPiece, secondSq, secondPiece };
}

/**
 * Return true when the side to move can take the piece on sq and profit.
 * A fork, pin, or skewer by a piece that can simply be taken is not a real threat.
 */
function canBeWon(pos: Chess, sq: number, equalTradeCounts: boolean): boolean {
  const piece = pos.board.get(sq);
  if (!piece) return false;
  let cheapest = Infinity;
  for (const m of getLegalMoves(pos)) {
    if (m.move.to !== sq) continue;
    const role = pos.board.get(m.move.from)?.role;
    if (role) cheapest = Math.min(cheapest, PIECE_VALUES[role]);
  }
  if (cheapest === Infinity) return false;
  if (pos.kingAttackers(sq, piece.color, pos.board.occupied).isEmpty()) return true;
  const pieceVal = PIECE_VALUES[piece.role];
  return equalTradeCounts ? cheapest <= pieceVal : cheapest < pieceVal;
}

/** Find the top two enemy pieces forked by the piece on attackerSq. */
function checkForkOnBoard(
  pos: Chess,
  attackerSq: number,
  attackerColor: Color
): Array<{ target: { role: Role; color: Color }; sq: number }> | null {
  const attackerPiece = pos.board.get(attackerSq);
  if (!attackerPiece || attackerPiece.role === "king") return null;
  if (canBeWon(pos, attackerSq, true)) return null;

  const attackerVal = PIECE_VALUES[attackerPiece.role];
  const oppColor = opposite(attackerColor);
  const att = attacks(attackerPiece, attackerSq, pos.board.occupied);

  const candidates: Array<{ target: { role: Role; color: Color }; sq: number }> = [];
  for (const sq of att) {
    const target = pos.board.get(sq);
    if (!target || target.color !== oppColor) continue;

    if (target.role === "king") {
      candidates.push({ target, sq });
    } else {
      const targetVal = PIECE_VALUES[target.role];
      const isUndefended = pos.kingAttackers(sq, oppColor, pos.board.occupied).isEmpty();
      const isHigherVal = targetVal > attackerVal;
      if (isUndefended || isHigherVal) {
        candidates.push({ target, sq });
      }
    }
  }

  if (candidates.length === 0) return null;

  // A pawn is never the point of a fork
  const qualifying = candidates.filter(
    (c) => c.target.role === "king" || PIECE_VALUES[c.target.role] >= 3
  );

  if (qualifying.length < 2) return null;

  qualifying.sort((a, b) => {
    const rankA = a.target.role === "king" ? 100 : PIECE_VALUES[a.target.role];
    const rankB = b.target.role === "king" ? 100 : PIECE_VALUES[b.target.role];
    return rankB !== rankA ? rankB - rankA : a.sq - b.sq;
  });

  return [qualifying[0], qualifying[1]];
}

/**
 * Detect a fork by the moved piece or the best reply piece.
 * A fork attacks two or more high value or undefended pieces.
 * If the moved piece forks, return the fork fact.
 * If the best reply forks, return the reply fork fact.
 */
export function computeForkFact(
  posBefore: Chess,
  move: NormalMove,
  boardAfter: Chess,
  evalAfter?: EngineEval | null
): string | null {
  const moverColor = posBefore.turn;
  const toSq = normalizeMoveTo(posBefore, move, moverColor);

  // Check moved piece
  const pair = checkForkOnBoard(boardAfter, toSq, moverColor);
  if (pair) {
    const moveSan = makeSan(posBefore, move);
    const p1Name = pair[0].target.role;
    const sq1Name = makeSquare(pair[0].sq);
    const p2Name = pair[1].target.role;
    const sq2Name = makeSquare(pair[1].sq);
    return `${moveSan} forks the ${p1Name} on ${sq1Name} and the ${p2Name} on ${sq2Name}.`;
  }

  // Check best reply piece
  if (
    evalAfter &&
    evalAfter.pvs &&
    evalAfter.pvs.length > 0 &&
    evalAfter.pvs[0].moves &&
    evalAfter.pvs[0].moves.length > 0
  ) {
    const replyUci = evalAfter.pvs[0].moves[0];
    const replyMove = parseUci(replyUci);
    if (replyMove && isNormal(replyMove) && boardAfter.isLegal(replyMove)) {
      const sim = boardAfter.clone();
      const replySan = makeSan(boardAfter, replyMove);
      const oppColor = opposite(moverColor);
      const replyTo = normalizeMoveTo(boardAfter, replyMove, oppColor);
      sim.play(replyMove);
      const pairReply = checkForkOnBoard(sim, replyTo, oppColor);
      if (pairReply) {
        const p1Name = pairReply[0].target.role;
        const sq1Name = makeSquare(pairReply[0].sq);
        const p2Name = pairReply[1].target.role;
        const sq2Name = makeSquare(pairReply[1].sq);
        return `${replySan} forks the ${p1Name} on ${sq1Name} and the ${p2Name} on ${sq2Name}.`;
      }
    }
  }

  return null;
}

/** Find the highest priority enemy piece pinned along a ray from sliderSq. */
function checkPinOnBoard(
  pos: Chess,
  sliderSq: number,
  sliderColor: Color
): { fSq: number; fP: { role: Role; color: Color }; sSq: number; sP: { role: Role; color: Color } } | null {
  const slider = pos.board.get(sliderSq);
  if (!slider || (slider.role !== "bishop" && slider.role !== "rook" && slider.role !== "queen")) {
    return null;
  }
  if (canBeWon(pos, sliderSq, false)) return null;

  const oppColor = opposite(sliderColor);
  const directions = getRayDirections(slider.role);
  interface PinCandidate {
    rank: number;
    fSq: number;
    fP: { role: Role; color: Color };
    sSq: number;
    sP: { role: Role; color: Color };
  }
  const candidates: PinCandidate[] = [];

  for (const [dr, dc] of directions) {
    const { firstSq, firstPiece, secondSq, secondPiece } = scanRay(pos, sliderSq, dr, dc);
    if (firstSq === null || !firstPiece || firstPiece.color !== oppColor) continue;
    if (firstPiece.role === "king") continue;
    if (secondSq === null || !secondPiece || secondPiece.color !== oppColor) continue;

    const fVal = PIECE_VALUES[firstPiece.role];
    const sVal = PIECE_VALUES[secondPiece.role];

    const isAbsolute = secondPiece.role === "king";
    const isRelative = (secondPiece.role === "queen" || secondPiece.role === "rook") && sVal > fVal && fVal >= 3;

    if (isAbsolute || isRelative) {
      const rank = isAbsolute ? 100 : sVal;
      candidates.push({ rank, fSq: firstSq, fP: firstPiece, sSq: secondSq, sP: secondPiece });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => (a.rank !== b.rank ? b.rank - a.rank : a.fSq - b.fSq));
  const top = candidates[0];
  return { fSq: top.fSq, fP: top.fP, sSq: top.sSq, sP: top.sP };
}

/**
 * Detect a pin by the moved piece or the best reply piece.
 * A pin holds a piece in front of a more valuable piece.
 * If the moved piece pins, return the pin fact.
 * If the best reply pins, return the reply pin fact.
 */
export function computePinFact(
  posBefore: Chess,
  move: NormalMove,
  boardAfter: Chess,
  evalAfter?: EngineEval | null
): string | null {
  const moverColor = posBefore.turn;
  const toSq = normalizeMoveTo(posBefore, move, moverColor);

  // Check moved piece
  const res = checkPinOnBoard(boardAfter, toSq, moverColor);
  if (res) {
    const moveSan = makeSan(posBefore, move);
    const pName = res.fP.role;
    const sqName = makeSquare(res.fSq);
    const tgtName = res.sP.role;
    const tgtSq = makeSquare(res.sSq);
    return `${moveSan} pins the ${pName} on ${sqName} to the ${tgtName} on ${tgtSq}.`;
  }

  // Check best reply piece
  if (
    evalAfter &&
    evalAfter.pvs &&
    evalAfter.pvs.length > 0 &&
    evalAfter.pvs[0].moves &&
    evalAfter.pvs[0].moves.length > 0
  ) {
    const replyUci = evalAfter.pvs[0].moves[0];
    const replyMove = parseUci(replyUci);
    if (replyMove && isNormal(replyMove) && boardAfter.isLegal(replyMove)) {
      const sim = boardAfter.clone();
      const replySan = makeSan(boardAfter, replyMove);
      const oppColor = opposite(moverColor);
      const replyTo = normalizeMoveTo(boardAfter, replyMove, oppColor);
      sim.play(replyMove);
      const resReply = checkPinOnBoard(sim, replyTo, oppColor);
      if (resReply) {
        const pName = resReply.fP.role;
        const sqName = makeSquare(resReply.fSq);
        const tgtName = resReply.sP.role;
        const tgtSq = makeSquare(resReply.sSq);
        return `${replySan} pins the ${pName} on ${sqName} to the ${tgtName} on ${tgtSq}.`;
      }
    }
  }

  return null;
}

/** Find the highest priority enemy piece skewered along a ray from sliderSq. */
function checkSkewerOnBoard(
  pos: Chess,
  sliderSq: number,
  sliderColor: Color
): { fSq: number; fP: { role: Role; color: Color }; sSq: number; sP: { role: Role; color: Color } } | null {
  const slider = pos.board.get(sliderSq);
  if (!slider || (slider.role !== "bishop" && slider.role !== "rook" && slider.role !== "queen")) {
    return null;
  }
  if (canBeWon(pos, sliderSq, false)) return null;

  const oppColor = opposite(sliderColor);
  const directions = getRayDirections(slider.role);
  interface SkewerCandidate {
    fVal: number;
    sVal: number;
    fSq: number;
    fP: { role: Role; color: Color };
    sSq: number;
    sP: { role: Role; color: Color };
  }
  const candidates: SkewerCandidate[] = [];

  for (const [dr, dc] of directions) {
    const { firstSq, firstPiece, secondSq, secondPiece } = scanRay(pos, sliderSq, dr, dc);
    if (firstSq === null || !firstPiece || firstPiece.color !== oppColor) continue;
    if (firstPiece.role !== "king" && firstPiece.role !== "queen" && firstPiece.role !== "rook") continue;
    if (secondSq === null || !secondPiece || secondPiece.color !== oppColor) continue;
    if (secondPiece.role === "king") continue;

    const fVal = firstPiece.role === "king" ? 100 : PIECE_VALUES[firstPiece.role];
    const sVal = PIECE_VALUES[secondPiece.role];

    if (sVal <= fVal && sVal >= 3) {
      candidates.push({ fVal, sVal, fSq: firstSq, fP: firstPiece, sSq: secondSq, sP: secondPiece });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) =>
    a.fVal !== b.fVal ? b.fVal - a.fVal : a.sVal !== b.sVal ? b.sVal - a.sVal : a.fSq - b.fSq
  );
  const top = candidates[0];
  return { fSq: top.fSq, fP: top.fP, sSq: top.sSq, sP: top.sP };
}

/**
 * Detect a skewer by the moved piece or the best reply piece.
 * A skewer attacks a high value piece with a piece behind it.
 * If the moved piece skewers, return the skewer fact.
 * If the best reply skewers, return the reply skewer fact.
 */
export function computeSkewerFact(
  posBefore: Chess,
  move: NormalMove,
  boardAfter: Chess,
  evalAfter?: EngineEval | null
): string | null {
  const moverColor = posBefore.turn;
  const toSq = normalizeMoveTo(posBefore, move, moverColor);

  // Check moved piece
  const res = checkSkewerOnBoard(boardAfter, toSq, moverColor);
  if (res) {
    const moveSan = makeSan(posBefore, move);
    const p1Name = res.fP.role;
    const sq1Name = makeSquare(res.fSq);
    const p2Name = res.sP.role;
    const sq2Name = makeSquare(res.sSq);
    return `${moveSan} skewers the ${p1Name} on ${sq1Name} and the ${p2Name} on ${sq2Name}.`;
  }

  // Check best reply piece
  if (
    evalAfter &&
    evalAfter.pvs &&
    evalAfter.pvs.length > 0 &&
    evalAfter.pvs[0].moves &&
    evalAfter.pvs[0].moves.length > 0
  ) {
    const replyUci = evalAfter.pvs[0].moves[0];
    const replyMove = parseUci(replyUci);
    if (replyMove && isNormal(replyMove) && boardAfter.isLegal(replyMove)) {
      const sim = boardAfter.clone();
      const replySan = makeSan(boardAfter, replyMove);
      const oppColor = opposite(moverColor);
      const replyTo = normalizeMoveTo(boardAfter, replyMove, oppColor);
      sim.play(replyMove);
      const resReply = checkSkewerOnBoard(sim, replyTo, oppColor);
      if (resReply) {
        const p1Name = resReply.fP.role;
        const sq1Name = makeSquare(resReply.fSq);
        const p2Name = resReply.sP.role;
        const sq2Name = makeSquare(resReply.sSq);
        return `${replySan} skewers the ${p1Name} on ${sq1Name} and the ${p2Name} on ${sq2Name}.`;
      }
    }
  }

  return null;
}

/**
 * Detect a discovered attack created by moving a piece.
 * Moving a piece unblocks a friendly sliding piece attack.
 * If an attack opens against a king, queen, rook, or undefended minor piece, return the fact.
 */
export function computeDiscoveredAttackFact(
  posBefore: Chess,
  move: NormalMove,
  boardAfter: Chess
): string | null {
  const moverColor = posBefore.turn;
  const oppColor = opposite(moverColor);
  const fromSq = move.from;
  const toSq = normalizeMoveTo(posBefore, move, moverColor);

  interface DiscCandidate {
    targetVal: number;
    sq1: number;
    slider: { role: Role; color: Color };
    sq2: number;
    target: { role: Role; color: Color };
  }
  const candidates: DiscCandidate[] = [];

  for (let sq1 = 0; sq1 < 64; sq1++) {
    const slider = boardAfter.board.get(sq1);
    if (!slider || slider.color !== moverColor) continue;
    if (slider.role !== "bishop" && slider.role !== "rook" && slider.role !== "queen") continue;
    if (sq1 === toSq) continue;

    const att = attacks(slider, sq1, boardAfter.board.occupied);
    for (const sq2 of att) {
      const target = boardAfter.board.get(sq2);
      if (!target || target.color !== oppColor) continue;

      let targetVal = 0;
      if (target.role === "king") {
        targetVal = 100;
      } else if (target.role === "queen" || target.role === "rook") {
        targetVal = PIECE_VALUES[target.role];
        // An equal, defended target is only a trade offer
        if (
          targetVal <= PIECE_VALUES[slider.role] &&
          boardAfter.kingAttackers(sq2, oppColor, boardAfter.board.occupied).nonEmpty()
        ) {
          continue;
        }
      } else if (target.role === "bishop" || target.role === "knight") {
        if (boardAfter.kingAttackers(sq2, oppColor, boardAfter.board.occupied).isEmpty()) {
          targetVal = PIECE_VALUES[target.role];
        } else {
          continue;
        }
      } else {
        continue;
      }

      if (isBetween(fromSq, sq1, sq2)) {
        const attBefore = attacks(slider, sq1, posBefore.board.occupied);
        if (!attBefore.has(sq2)) {
          candidates.push({ targetVal, sq1, slider, sq2, target });
        }
      }
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => (a.targetVal !== b.targetVal ? b.targetVal - a.targetVal : a.sq1 - b.sq1));
  const top = candidates[0];
  const moveSan = makeSan(posBefore, move);
  const sliderName = top.slider.role;
  const sq1Name = makeSquare(top.sq1);
  const targetName = top.target.role;
  const sq2Name = makeSquare(top.sq2);
  return `${moveSan} opens a discovered attack from the ${sliderName} on ${sq1Name} against the ${targetName} on ${sq2Name}.`;
}

/**
 * Detect a forced checkmate or checkmate threat from engine evaluations.
 * If the mover has forced mate, report the moves to mate.
 * If the opponent has forced mate, report the checkmate threat.
 */
export function computeMateThreatFact(
  posBefore: Chess,
  _move: NormalMove,
  boardAfter: Chess,
  evalAfter?: EngineEval | null
): string | null {
  if (!evalAfter || !evalAfter.pvs || evalAfter.pvs.length === 0) return null;
  const pv = evalAfter.pvs[0];
  if (!pv.score || pv.score.type !== "mate") return null;
  const val = Math.trunc(Number(pv.score.value ?? 0));
  if (val === 0) return null;
  if (!pv.moves || pv.moves.length === 0) return null;

  const replyMove = parseUci(pv.moves[0]);
  if (!replyMove || !isNormal(replyMove) || !boardAfter.isLegal(replyMove)) return null;

  const replySan = makeSan(boardAfter, replyMove);
  const moverColor = posBefore.turn;
  const moverName = moverColor === "white" ? "White" : "Black";
  const oppName = moverColor === "white" ? "Black" : "White";
  const moverHasMate = moverColor === "white" ? val > 0 : val < 0;
  const n = Math.abs(val);
  const movesStr = n === 1 ? "move" : "moves";

  if (moverHasMate) {
    const claim = `${moverName} has a forced checkmate in ${n} ${movesStr}`;
    const boardNext = boardAfter.clone();
    boardNext.play(replyMove);
    const nextMove = pv.moves.length > 1 ? parseUci(pv.moves[1]) : undefined;
    if (!nextMove || !isNormal(nextMove) || !boardNext.isLegal(nextMove)) return `${claim}.`;
    return `${claim} starting with ${makeSan(boardNext, nextMove)}.`;
  }
  if (n > 1) return `${oppName} can force checkmate in ${n} moves with ${replySan}.`;
  return `${oppName} threatens checkmate with ${replySan}.`;
}

/**
 * Detect whether an opponent recapture centralizes or activates a piece.
 * Check whether the played move is a capture and the top reply recaptures there.
 * When that recapture enters the center or gains activity, return a fact.
 */
export function computeRecaptureActivityFact(
  posBefore: Chess,
  move: NormalMove,
  boardAfter: Chess,
  evalAfter?: EngineEval | null
): string | null {
  if (!isCaptureMove(posBefore, move)) return null;
  if (!evalAfter || !evalAfter.pvs || evalAfter.pvs.length === 0) return null;
  const pv0 = evalAfter.pvs[0];
  if (!pv0.moves || pv0.moves.length === 0) return null;

  const replyMove = parseUci(pv0.moves[0]);
  if (!replyMove || !isNormal(replyMove) || !boardAfter.isLegal(replyMove)) return null;
  if (replyMove.to !== move.to || !isCaptureMove(boardAfter, replyMove)) return null;

  const recapPiece = boardAfter.board.get(replyMove.from);
  if (
    !recapPiece ||
    (recapPiece.role !== "knight" &&
      recapPiece.role !== "bishop" &&
      recapPiece.role !== "rook" &&
      recapPiece.role !== "queen")
  ) {
    return null;
  }

  const moveSan = makeSan(posBefore, move);
  const replySan = makeSan(boardAfter, replyMove);
  const oppColor = boardAfter.turn;
  const oppName = oppColor === "white" ? "White" : "Black";
  const pieceName = recapPiece.role;

  if (CENTRAL_SQUARES.has(replyMove.to) && !CENTRAL_SQUARES.has(replyMove.from)) {
    return `After ${moveSan}, ${oppName}'s recapture ${replySan} centralizes the ${pieceName}.`;
  }

  const mobilityBefore = pieceMobility(boardAfter, replyMove.from);
  const simReply = boardAfter.clone();
  simReply.play(replyMove);
  const mobilityAfter = pieceMobility(simReply, replyMove.to);

  const backRank = oppColor === "white" ? 0 : 7;
  const developedFromBack =
    squareRank(replyMove.from) === backRank && isExtendedCenter(replyMove.to);
  if (developedFromBack || mobilityAfter >= mobilityBefore + 2) {
    return `After ${moveSan}, ${oppName}'s recapture ${replySan} increases ${pieceName} activity.`;
  }

  return null;
}

/**
 * Explain what the best move accomplishes when the played move is bad.
 * When the verdict is Inaccuracy, Mistake, or Blunder, check the best move.
 * Report tactical gains, central pawn space or tension, king safety, or activity.
 */
export function computeRefutationReasonFact(
  posBefore: Chess,
  move: NormalMove,
  _boardAfter: Chess,
  evalBefore: EngineEval,
  evalAfter?: EngineEval | null,
  moveUci?: string | null
): string | null {
  const actualMoveUci =
    moveUci ??
    `${makeSquare(move.from)}${makeSquare(move.to)}${move.promotion ? roleToChar(move.promotion) : ""}`;
  const verdict = classifyVerdict(evalBefore, evalAfter, actualMoveUci, posBefore);
  if (verdict !== "Inaccuracy" && verdict !== "Mistake" && verdict !== "Blunder") {
    return null;
  }

  const pvs = evalBefore.pvs ?? [];
  if (pvs.length === 0 || !pvs[0].moves || pvs[0].moves.length === 0) return null;
  const bestUci = pvs[0].moves[0];
  if (canonicalMoveUci(posBefore, bestUci) === actualMoveUci) return null;

  const bestMove = parseUci(bestUci);
  if (!bestMove || !isNormal(bestMove) || !posBefore.isLegal(bestMove)) return null;

  const bestSan = makeSan(posBefore, bestMove);
  if (bestSan === makeSan(posBefore, move)) return null;
  const moverColor = posBefore.turn;
  const oppColor = opposite(moverColor);
  const bestTo = normalizeMoveTo(posBefore, bestMove, moverColor);
  const pieceBefore = posBefore.board.get(bestMove.from);

  // 1. Best move ends the game, or captures a piece
  const sim = posBefore.clone();
  sim.play(bestMove);
  if (sim.isCheckmate()) return `Best move ${bestSan} is checkmate.`;
  const targetBefore = posBefore.board.get(bestTo);
  const isEnPassant =
    pieceBefore?.role === "pawn" &&
    posBefore.epSquare !== undefined &&
    bestTo === posBefore.epSquare &&
    !targetBefore;
  if (targetBefore && targetBefore.color === oppColor) {
    const targetName = targetBefore.role;
    const sqName = makeSquare(bestTo);
    return `Best move ${bestSan} captures the ${targetName} on ${sqName}.`;
  }
  if (isEnPassant) {
    const capSq = bestTo + (moverColor === "white" ? -8 : 8);
    const sqName = makeSquare(capSq);
    return `Best move ${bestSan} captures the pawn on ${sqName}.`;
  }

  const forked = checkForkOnBoard(sim, bestTo, moverColor);
  if (forked) {
    const [one, two] = forked.map((f) => `${f.target.role} on ${makeSquare(f.sq)}`);
    return `Best move ${bestSan} forks the ${one} and the ${two}.`;
  }

  // 2. Best move defends a hanging piece
  const bestPieceAfter = sim.board.get(bestTo);
  if (bestPieceAfter) {
    const bestAttacks = attacks(bestPieceAfter, bestTo, sim.board.occupied);
    interface DefCandidate {
      val: number;
      sq: number;
      role: Role;
    }
    const defCandidates: DefCandidate[] = [];

    for (const sq of bestAttacks) {
      if (sq !== bestTo) {
        const p = sim.board.get(sq);
        if (p && p.color === moverColor && p.role !== "king") {
          const wasAttacked = posBefore.kingAttackers(sq, oppColor, posBefore.board.occupied).nonEmpty();
          const wasDefended = posBefore.kingAttackers(sq, moverColor, posBefore.board.occupied).nonEmpty();
          if (wasAttacked && !wasDefended) {
            defCandidates.push({ val: PIECE_VALUES[p.role], sq, role: p.role });
          }
        }
      }
    }

    if (defCandidates.length > 0) {
      defCandidates.sort((a, b) => (a.val !== b.val ? b.val - a.val : a.sq - b.sq));
      const top = defCandidates[0];
      const pieceName = top.role;
      const sqName = makeSquare(top.sq);
      return `Best move ${bestSan} defends the ${pieceName} on ${sqName}.`;
    }
  }

  // 3. Best move develops a piece and prepares castling
  if (hasCastlingRights(posBefore, moverColor) && posBefore.fullmoves <= 12) {
    if (pieceBefore && (pieceBefore.role === "knight" || pieceBefore.role === "bishop")) {
      const startSqs = moverColor === "white" ? WHITE_START_MINORS : BLACK_START_MINORS;
      if (startSqs.has(bestMove.from)) {
        const pieceName = pieceBefore.role;
        return `Best move ${bestSan} develops the ${pieceName} and prepares castling.`;
      }
    }
  }

  // 4. Central pawn advance: space, tension, or pawn attack on a piece
  if (pieceBefore && pieceBefore.role === "pawn") {
    const playedIsPawnCapture = isPawnTakesPawn(posBefore, move);
    const playedTo = move.to;
    const playedToSq = makeSquare(playedTo);

    // 4a. Central pawn advance attacking an enemy non-pawn, non-king piece
    if (isExtendedCenter(bestTo) && bestPieceAfter) {
      interface AttackedTarget {
        val: number;
        sq: number;
        role: Role;
      }
      const attackedTargets: AttackedTarget[] = [];
      for (const tSq of attacks(bestPieceAfter, bestTo, sim.board.occupied)) {
        const target = sim.board.get(tSq);
        if (
          target &&
          target.color === oppColor &&
          target.role !== "pawn" &&
          target.role !== "king" &&
          posBefore.board.get(tSq) !== undefined
        ) {
          attackedTargets.push({ val: PIECE_VALUES[target.role], sq: tSq, role: target.role });
        }
      }
      if (attackedTargets.length > 0) {
        attackedTargets.sort((a, b) => (a.val !== b.val ? b.val - a.val : a.sq - b.sq));
        const top = attackedTargets[0];
        const tSqName = makeSquare(top.sq);
        const targetName = top.role;
        if (isCenter45(bestTo)) {
          if (playedIsPawnCapture && CENTRAL_SQUARES.has(playedTo)) {
            return `Best move ${bestSan} gains space and attacks the ${targetName} on ${tSqName} instead of trading in the center.`;
          }
          return `Best move ${bestSan} gains central space and attacks the ${targetName} on ${tSqName}.`;
        }
        return `Best move ${bestSan} attacks the ${targetName} on ${tSqName}.`;
      }
    }

    // 4b. Space-gaining central or 4th/5th-rank pawn push
    if (isCenter45(bestTo)) {
      if (playedIsPawnCapture && isExtendedCenter(playedTo)) {
        return `Best move ${bestSan} keeps central space and tension instead of trading on ${playedToSq}.`;
      }
      if (CENTRAL_SQUARES.has(bestTo)) {
        return `Best move ${bestSan} claims central space on ${makeSquare(bestTo)}.`;
      }
      return `Best move ${bestSan} gains space and challenges the center.`;
    }

    // 4c. Solid tension-holding pawn move
    if (isExtendedCenter(bestTo) && playedIsPawnCapture && CENTRAL_SQUARES.has(playedTo)) {
      return `Best move ${bestSan} maintains central tension instead of trading on ${playedToSq}.`;
    }
  }

  // 5. Best move castles to keep the king safe
  if (isCastlingMove(posBefore, bestMove)) {
    return `Best move ${bestSan} castles to keep the king safe.`;
  }

  // 6. Best move saves an attacked piece
  if (
    pieceBefore &&
    (pieceBefore.role === "knight" ||
      pieceBefore.role === "bishop" ||
      pieceBefore.role === "rook" ||
      pieceBefore.role === "queen")
  ) {
    const pieceName = pieceBefore.role;
    const wasAttacked = posBefore.kingAttackers(bestMove.from, oppColor, posBefore.board.occupied).nonEmpty();
    const stillAttacked = sim.kingAttackers(bestTo, oppColor, sim.board.occupied).nonEmpty();
    if (wasAttacked && !stillAttacked && isEnPrise(posBefore, bestMove.from)) {
      return `Best move ${bestSan} moves the attacked ${pieceName} to safety.`;
    }

    // 7. Piece centralization, open file, or activity gain
    if (CENTRAL_SQUARES.has(bestTo) && !CENTRAL_SQUARES.has(bestMove.from)) {
      return `Best move ${bestSan} centralizes the ${pieceName}.`;
    }

    if (pieceBefore.role === "rook") {
      const rookFileKind = classifyRookFileMove(posBefore, sim, bestMove.from, bestTo, moverColor);
      if (rookFileKind === "open") {
        return `Best move ${bestSan} places the rook on an open file.`;
      }
      if (rookFileKind === "half-open") {
        return `Best move ${bestSan} places the rook on a half-open file.`;
      }
    }

    const mobilityBefore = pieceMobility(posBefore, bestMove.from);
    const mobilityAfter = pieceMobility(sim, bestTo);
    if (mobilityAfter >= mobilityBefore + 2) {
      return `Best move ${bestSan} increases ${pieceName} activity.`;
    }
  }

  return null;
}

/** Compute material point difference from moverColor perspective. */
function moverNetMaterial(pos: Chess, moverColor: Color): number {
  let net = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = pos.board.get(sq);
    if (!p || p.role === "king") continue;
    const val = PIECE_VALUES[p.role];
    net += p.color === moverColor ? val : -val;
  }
  return net;
}

/** Count mover pawns on the center squares and fifth-rank extended center. */
function countMoverCentralPawns(pos: Chess, moverColor: Color): number {
  const rank5 = moverColor === "white" ? 4 : 3;
  let count = 0;
  for (const sq of pos.board.pawn.intersect(pos.board[moverColor])) {
    const f = squareFile(sq);
    const r = squareRank(sq);
    if (CENTRAL_SQUARES.has(sq) || (r === rank5 && f >= 2 && f <= 5)) {
      count++;
    }
  }
  return count;
}

/** Compute net non-pawn, non-king mobility difference for moverColor. */
function netPieceMobility(pos: Chess, moverColor: Color): number {
  const oppColor = opposite(moverColor);
  let moverMob = 0;
  let oppMob = 0;
  const pieceSet = pos.board.knight.union(pos.board.bishop).union(pos.board.rook).union(pos.board.queen);
  for (const sq of pieceSet.intersect(pos.board[moverColor])) {
    moverMob += pieceMobility(pos, sq);
  }
  for (const sq of pieceSet.intersect(pos.board[oppColor])) {
    oppMob += pieceMobility(pos, sq);
  }
  return moverMob - oppMob;
}

/** Settle one recapture ply when the horizon ends in a capture. */
function settledMaterial(
  statesMeta: Array<{ pos: Chess; wasCap: boolean; toSq: number }>,
  pvMoves: string[],
  commonPlies: number,
  moverColor: Color,
  nextPvIdx: number
): number {
  const { pos: eqBoard, wasCap, toSq: capToSq } = statesMeta[commonPlies - 1];
  if (wasCap && nextPvIdx >= 0 && nextPvIdx < pvMoves.length) {
    const nextMove = parseUci(pvMoves[nextPvIdx]);
    if (
      nextMove &&
      isNormal(nextMove) &&
      !isKingTakesFriendlyRook(eqBoard, nextMove) &&
      eqBoard.isLegal(nextMove) &&
      isCaptureMove(eqBoard, nextMove) &&
      normalizeMoveTo(eqBoard, nextMove) === capToSq
    ) {
      const settled = eqBoard.clone();
      settled.play(nextMove);
      return moverNetMaterial(settled, moverColor);
    }
  }
  return moverNetMaterial(eqBoard, moverColor);
}

/**
 * Compare key positional or material differences between played and best lines.
 * Simulate up to four plies from posBefore for both lines on bad moves.
 * Report the highest priority concrete difference.
 */
export function computeLineComparisonFact(
  posBefore: Chess,
  move: NormalMove,
  boardAfter: Chess,
  evalBefore: EngineEval,
  evalAfter?: EngineEval | null,
  moveUci?: string | null
): string | null {
  const actualMoveUci =
    moveUci ??
    `${makeSquare(move.from)}${makeSquare(move.to)}${move.promotion ? roleToChar(move.promotion) : ""}`;
  const verdict = classifyVerdict(evalBefore, evalAfter, actualMoveUci, posBefore);
  if (verdict !== "Inaccuracy" && verdict !== "Mistake" && verdict !== "Blunder") {
    return null;
  }
  if (!evalAfter) return null;

  const pvsBefore = evalBefore.pvs ?? [];
  const pvsAfter = evalAfter.pvs ?? [];
  if (pvsBefore.length === 0 || !pvsBefore[0].moves || pvsBefore[0].moves.length === 0) return null;
  if (pvsAfter.length === 0 || !pvsAfter[0].moves || pvsAfter[0].moves.length === 0) return null;

  const bestUci = pvsBefore[0].moves[0];
  if (canonicalMoveUci(posBefore, bestUci) === actualMoveUci) return null;

  const bestMove = parseUci(bestUci);
  if (!bestMove || !isNormal(bestMove) || !posBefore.isLegal(bestMove)) return null;

  const moveSan = makeSan(posBefore, move);
  const bestSan = makeSan(posBefore, bestMove);
  if (bestSan === moveSan) return null;

  const moverColor = posBefore.turn;
  const oppColor = opposite(moverColor);
  const moverName = moverColor === "white" ? "White" : "Black";

  const playedPvMoves = pvsAfter[0].moves;
  const playedSim = boardAfter.clone();
  let moverCastledPlayed = isCastlingMove(posBefore, move);
  const playedStatesMeta: Array<{ pos: Chess; wasCap: boolean; toSq: number }> = [
    {
      pos: playedSim.clone(),
      wasCap: isCaptureMove(posBefore, move),
      toSq: normalizeMoveTo(posBefore, move, moverColor),
    },
  ];
  const playedCastledAtPly: boolean[] = [moverCastledPlayed];
  for (const uci of playedPvMoves.slice(0, 3)) {
    const m = parseUci(uci);
    if (!m || !isNormal(m) || !playedSim.isLegal(m)) break;
    if (playedSim.turn === moverColor && isCastlingMove(playedSim, m)) {
      moverCastledPlayed = true;
    }
    const wasCap = isCaptureMove(playedSim, m);
    const toSq = normalizeMoveTo(playedSim, m, playedSim.turn);
    playedSim.play(m);
    playedStatesMeta.push({ pos: playedSim.clone(), wasCap, toSq });
    playedCastledAtPly.push(moverCastledPlayed);
  }

  const bestPvMoves = pvsBefore[0].moves;
  const bestSim = posBefore.clone();
  const bestStatesMeta: Array<{ pos: Chess; wasCap: boolean; toSq: number }> = [];
  for (const uci of bestPvMoves.slice(0, 4)) {
    const m = parseUci(uci);
    if (!m || !isNormal(m) || !bestSim.isLegal(m)) break;
    const wasCap = isCaptureMove(bestSim, m);
    const toSq = normalizeMoveTo(bestSim, m, bestSim.turn);
    bestSim.play(m);
    bestStatesMeta.push({ pos: bestSim.clone(), wasCap, toSq });
  }

  if (bestStatesMeta.length === 0) return null;

  // 0. Checkmate delivered or avoided
  const bestFinal = bestStatesMeta[bestStatesMeta.length - 1].pos;
  const playedFinal = playedStatesMeta[playedStatesMeta.length - 1].pos;
  const bestMateByMover = bestFinal.isCheckmate() && bestFinal.turn === oppColor;
  const playedMateByMover = playedFinal.isCheckmate() && playedFinal.turn === oppColor;
  const playedMateByOpp = playedFinal.isCheckmate() && playedFinal.turn === moverColor;
  const bestMateByOpp = bestFinal.isCheckmate() && bestFinal.turn === moverColor;

  if (bestMateByMover && !playedMateByMover) {
    return `Unlike ${moveSan}, the best line with ${bestSan} leads to checkmate.`;
  }
  if (playedMateByOpp && !bestMateByOpp) {
    return `Unlike ${moveSan}, ${bestSan} avoids checkmate.`;
  }

  // Equalize ply count across simulated lines before comparing state metrics
  let commonPlies = Math.min(playedStatesMeta.length, bestStatesMeta.length);
  if (commonPlies % 2 === 1) {
    commonPlies -= 1;
  }
  if (commonPlies < 2) return null;

  const playedEq = playedStatesMeta[commonPlies - 1].pos;
  const bestEq = bestStatesMeta[commonPlies - 1].pos;
  moverCastledPlayed = playedCastledAtPly[commonPlies - 1];

  // 1. Material difference (settle 1 immediate recapture ply when horizon ends in a capture)
  const matBefore = moverNetMaterial(posBefore, moverColor);
  const matPlayed = settledMaterial(
    playedStatesMeta,
    playedPvMoves,
    commonPlies,
    moverColor,
    commonPlies - 1
  );
  const matBest = settledMaterial(
    bestStatesMeta,
    bestPvMoves,
    commonPlies,
    moverColor,
    commonPlies
  );
  const matDiff = matBest - matPlayed;
  if (matDiff >= 1) {
    if (matDiff >= 2) {
      if (matPlayed < matBefore) {
        return `Unlike ${moveSan}, the best line with ${bestSan} avoids losing material.`;
      }
      return `Unlike ${moveSan}, the best line with ${bestSan} wins material.`;
    }
    if (matPlayed < matBefore) {
      return `Unlike ${moveSan}, the best line with ${bestSan} avoids losing a pawn.`;
    }
    return `Unlike ${moveSan}, the best line with ${bestSan} wins a pawn.`;
  }

  // 2. Mover central pawn control, when the best move itself is the central pawn move
  if (
    posBefore.board.getRole(bestMove.from) === "pawn" &&
    countMoverCentralPawns(bestEq, moverColor) > countMoverCentralPawns(playedEq, moverColor)
  ) {
    return `Unlike ${moveSan}, ${bestSan} keeps stronger central pawn control.`;
  }

  // 3. King safety, when the best move itself castles or the played line ends in check
  const playedInCheck = playedEq.turn === moverColor && playedEq.isCheck();
  const bestInCheck = bestEq.turn === moverColor && bestEq.isCheck();
  if (
    (isCastlingMove(posBefore, bestMove) && !moverCastledPlayed) ||
    (playedInCheck && !bestInCheck)
  ) {
    return `Unlike ${moveSan}, ${bestSan} gives ${moverName} better king safety.`;
  }

  // 4. Piece activity
  if (netPieceMobility(bestEq, moverColor) - netPieceMobility(playedEq, moverColor) >= 4) {
    return `Unlike ${moveSan}, ${bestSan} leaves ${moverName} with more active pieces.`;
  }

  return null;
}

/**
 * Compute a positional fact describing what a quiet or strategic move does.
 */
export function computeMovePositionalFact(
  posBefore: Chess,
  move: NormalMove,
  posAfter: Chess
): string | null {
  const moveSan = makeSan(posBefore, move);
  const moverColor = posBefore.turn;
  const piece = posBefore.board.get(move.from);
  if (!piece) return null;

  if (isCastlingMove(posBefore, move)) {
    return `${moveSan} castles to safeguard the king.`;
  }

  const toSq = normalizeMoveTo(posBefore, move, moverColor);
  const toSqName = makeSquare(toSq);

  if (piece.role === "pawn") {
    const isCap = isCaptureMove(posBefore, move);
    if (isPawnTakesPawn(posBefore, move) && CENTRAL_SQUARES.has(toSq)) {
      return `${moveSan} releases central tension on ${toSqName}.`;
    }
    if (!isCap && CENTRAL_SQUARES.has(toSq)) {
      return `${moveSan} claims central space on ${toSqName}.`;
    }
    if (!isCap && WING_CENTER_45_SQUARES.has(toSq)) {
      return `${moveSan} gains space and challenges the center.`;
    }
    return null;
  }

  const pieceName = piece.role;
  if (piece.role === "knight" || piece.role === "bishop") {
    const startSqs = moverColor === "white" ? WHITE_START_MINORS : BLACK_START_MINORS;
    if (startSqs.has(move.from) && isExtendedCenter(toSq)) {
      return `${moveSan} develops the ${pieceName} toward the center.`;
    }
  }

  if (
    piece.role === "knight" ||
    piece.role === "bishop" ||
    piece.role === "rook" ||
    piece.role === "queen"
  ) {
    if (CENTRAL_SQUARES.has(toSq) && !CENTRAL_SQUARES.has(move.from)) {
      return `${moveSan} centralizes the ${pieceName}.`;
    }
  }

  if (piece.role === "rook") {
    const rookFileKind = classifyRookFileMove(posBefore, posAfter, move.from, toSq, moverColor);
    if (rookFileKind !== null) {
      const fileLetter = FILE_LETTERS[squareFile(toSq)];
      if (rookFileKind === "open") {
        return `${moveSan} places the rook on the open ${fileLetter}-file.`;
      }
      return `${moveSan} places the rook on the half-open ${fileLetter}-file.`;
    }
  }

  return null;
}

/**
 * Compute one structural or positional fact about the current board.
 */
export function computePositionStructureFact(pos: Chess): string | null {
  // 1. Central pawn tension
  const whiteC4F4 = [26, 27, 28, 29]; // c4, d4, e4, f4
  const blackC5F5 = [34, 35, 36, 37]; // c5, d5, e5, f5
  for (const wSq of whiteC4F4) {
    const wp = pos.board.get(wSq);
    if (wp && wp.color === "white" && wp.role === "pawn") {
      const wFile = squareFile(wSq);
      for (const bSq of blackC5F5) {
        const bp = pos.board.get(bSq);
        if (bp && bp.color === "black" && bp.role === "pawn") {
          if (Math.abs(wFile - squareFile(bSq)) === 1) {
            return `Central pawn tension exists between ${makeSquare(wSq)} and ${makeSquare(bSq)}.`;
          }
        }
      }
    }
  }

  // 2. Central space advantage
  let wSpace = 0;
  for (const sq of pos.board.pawn.intersect(pos.board.white)) {
    const f = squareFile(sq);
    const r = squareRank(sq);
    if (f >= 2 && f <= 5 && r >= 3 && r <= 5) wSpace++;
  }
  let bSpace = 0;
  for (const sq of pos.board.pawn.intersect(pos.board.black)) {
    const f = squareFile(sq);
    const r = squareRank(sq);
    if (f >= 2 && f <= 5 && r >= 2 && r <= 4) bSpace++;
  }
  if (Math.abs(wSpace - bSpace) >= 2) {
    const leader = wSpace > bSpace ? "White" : "Black";
    return `${leader} has more central space.`;
  }

  // 3. Open central file (d-file, then e-file) that belongs to one side
  for (const fileIdx of [3, 4]) {
    if (countPawnsOnFile(pos, fileIdx) > 0) continue;
    const owners = new Set<Color>();
    for (const sq of pos.board.rook.union(pos.board.queen)) {
      if ((sq & 7) === fileIdx) owners.add(pos.board.get(sq)!.color);
    }
    if (owners.size === 1) {
      return `${owners.has("white") ? "White" : "Black"} controls the open ${FILE_LETTERS[fileIdx]}-file.`;
    }
  }

  // 4. Opening development lead
  if (pos.fullmoves <= 12) {
    const minors = pos.board.knight.union(pos.board.bishop);
    let wDev = 0;
    for (const sq of minors.intersect(pos.board.white)) {
      if (!WHITE_START_MINORS.has(sq)) wDev++;
    }
    let bDev = 0;
    for (const sq of minors.intersect(pos.board.black)) {
      if (!BLACK_START_MINORS.has(sq)) bDev++;
    }
    if (Math.abs(wDev - bDev) >= 2) {
      const leader = wDev > bDev ? "White" : "Black";
      return `${leader} leads in piece development.`;
    }
  }

  return null;
}

/** A capture that the engine line takes back: how much it wins at first, and the words for it. */
interface Recapture {
  /** Value of the taken piece minus the value of the piece that takes. */
  gain: number;
  /** "Black recaptures with Qxd7" */
  text: string;
}

function findRecapture(posBefore: Chess, capture: NormalMove, uci: string | undefined): Recapture | null {
  const answer = uci ? parseUci(uci) : undefined;
  if (!answer || !isNormal(answer) || answer.to !== capture.to || !isCaptureMove(posBefore, capture)) return null;
  const target = posBefore.board.get(capture.to)?.role ?? "pawn"; // En passant ends on an empty square
  const posAfter = posBefore.clone();
  posAfter.play(capture);
  if (!posAfter.isLegal(answer)) return null;
  const name = posAfter.turn === "white" ? "White" : "Black";
  return {
    gain: PIECE_VALUES[target] - PIECE_VALUES[posAfter.board.get(capture.to)!.role],
    text: `${name} recaptures with ${makeSan(posAfter, answer)}`,
  };
}

/**
 * Name an even trade: both pieces are worth the same, and the whole exchange on that square wins
 * nothing. With two rooks against one defender, Rxd8+ wins a rook although Black takes back.
 */
function computeEvenTradeFact(posBefore: Chess, capture: NormalMove, recapture: Recapture | null): string | null {
  if (recapture?.gain !== 0 || exchangeGain(posBefore, capture) !== 0) return null;
  return `${makeSan(posBefore, capture)} is an even trade, because ${recapture.text}.`;
}

/** Drop the facts that call the piece lost with which the played move started a trade. */
function dropLostPieceFacts(
  posBefore: Chess,
  move: NormalMove,
  posAfter: Chess,
  facts: Array<string | null>
): Array<string | null> {
  const oppName = posAfter.turn === "white" ? "White" : "Black";
  const moveSan = makeSan(posBefore, move);
  const lost = `the ${posAfter.board.get(move.to)?.role} on ${makeSquare(move.to)}`;
  return facts.filter(
    (f) =>
      !(
        f &&
        f.toLowerCase().includes(lost) &&
        (f.includes("not defended") || f.includes(` captures ${lost}`) || f.includes(`${oppName} can capture`))
      ) || f.startsWith(moveSan)
  );
}

/** Name the piece that the played move captures. */
function computeCaptureFact(posBefore: Chess, move: NormalMove): string | null {
  if (!isCaptureMove(posBefore, move)) return null;
  const target = posBefore.board.get(move.to);
  // En passant takes the pawn beside the start square
  const square = target ? move.to : (move.from & 56) | (move.to & 7);
  return `${makeSan(posBefore, move)} captures the ${target?.role ?? "pawn"} on ${makeSquare(square)}.`;
}

const MAX_EXCHANGE_REPLIES = 3;

/**
 * Return the position where the exchange that a capture starts comes to rest.
 * Material counted in the middle of an exchange is misleading. Follow the best line through
 * captures and checks to its first quiet move. Return null when the fight goes on for longer than
 * MAX_EXCHANGE_REPLIES. When the engine line ends first, settle one recapture.
 */
function posAfterExchange(
  posBefore: Chess,
  move: NormalMove,
  posAfter: Chess,
  evalAfter?: EngineEval | null
): Chess | null {
  const moves = evalAfter?.pvs?.[0]?.moves ?? [];
  if (moves.length === 0 || !isCaptureMove(posBefore, move)) return posAfter;
  const pos = posAfter.clone();
  let afterRecapture = posAfter;
  for (let idx = 0; idx < moves.length; idx++) {
    const reply = parseUci(moves[idx]);
    if (!reply || !isNormal(reply) || isKingTakesFriendlyRook(pos, reply) || !pos.isLegal(reply)) break;
    const isCapture = isCaptureMove(pos, reply);
    const wasCheck = pos.isCheck();
    const next = pos.clone();
    next.play(reply);
    if (!(isCapture || wasCheck || next.isCheck())) return pos;
    if (idx === MAX_EXCHANGE_REPLIES) return null;
    pos.play(reply);
    if (idx === 0 && isCapture && reply.to === move.to) afterRecapture = pos.clone();
  }
  return afterRecapture;
}

/** True when the other side could win the piece on sq if it were to move. */
function isEnPrise(pos: Chess, sq: number): boolean {
  const piece = pos.board.get(sq);
  if (!piece) return false;
  const setup = pos.toSetup();
  setup.turn = opposite(piece.color);
  setup.epSquare = undefined;
  const res = Chess.fromSetup(setup);
  if (res.isErr) return false;
  return getLegalMoves(res.value).some((m) => m.to === sq && exchangeGain(res.value, m.move) > 0);
}

/**
 * Say that a move answers a check, saves an attacked piece, or defends one.
 * `answer` is the engine's next move: a piece that it captures was not brought to safety.
 */
function computeMoveServiceFact(pos: Chess, move: NormalMove, next: Chess, answer?: string): string | null {
  const piece = pos.board.get(move.from);
  if (!piece) return null;
  const san = makeSan(pos, move);
  if (pos.isCheck()) {
    return getLegalMoves(pos).length === 1
      ? `${san} is the only legal move, because ${pos.turn === "white" ? "White" : "Black"} is in check.`
      : `${san} gets out of check.`;
  }
  const to = normalizeMoveTo(pos, move);
  const taker = answer ? parseUci(answer) : undefined;
  if (taker?.to === to && next.isLegal(taker)) return null;
  if (piece.role !== "pawn" && piece.role !== "king" && isEnPrise(pos, move.from) && !isEnPrise(next, to)) {
    return `${san} moves the attacked ${piece.role} to safety.`;
  }
  const moved = next.board.get(to) ?? piece;
  let saved: number | null = null;
  for (const sq of attacks(moved, to, next.board.occupied)) {
    const own = next.board.get(sq);
    if (!own || own.color !== piece.color || own.role === "king") continue;
    if (!isEnPrise(pos, sq) || isEnPrise(next, sq)) continue;
    if (saved === null || PIECE_VALUES[own.role] > PIECE_VALUES[next.board.get(saved)!.role]) saved = sq;
  }
  return saved === null ? null : `${san} defends the ${next.board.get(saved)!.role} on ${makeSquare(saved)}.`;
}

/**
 * Say in words who stands better after the move. The prompt gives the win chances as numbers, but
 * a small model repeats words and overlooks numbers: at 4% it still wrote "the position is balanced".
 */
function computeStandingFact(posBefore: Chess, move: NormalMove, evalAfter?: EngineEval | null): string | null {
  const score = evalAfter?.pvs?.[0]?.score;
  if (!score || score.type === "mate") return null;
  const [leader, word] = describeStanding(score);
  return `After ${makeSan(posBefore, move)}, ${leader} is ${word}.`;
}

/** Who is better, and by how much, in words: ["Black", "clearly better"] or ["the position", "about equal"]. */
export function describeStanding(score: EngineScore): [string, string] {
  const white = winChanceWhite(score);
  const chance = Math.max(white, 100 - white);
  if (chance < 54) return ["the position", "about equal"];
  const word = chance >= 80 ? "winning" : chance >= 62 ? "clearly better" : "slightly better";
  return [white >= 50 ? "White" : "Black", word];
}

/**
 * Say who would stand better after the best move, or after the second-best move when the played
 * move was the only good one. The model compares the two moves, and without this it guesses.
 */
function computeAlternativeStandingFact(posBefore: Chess, move: NormalMove, evalBefore: EngineEval): string | null {
  const pvs = evalBefore.pvs ?? [];
  const uciOf = (idx: number) => (pvs[idx]?.moves?.[0] ? parseUci(pvs[idx].moves[0]) : undefined);
  const isBest = canonicalMoveUci(posBefore, pvs[0]?.moves?.[0] ?? "") === canonicalMoveUci(posBefore, makeUci(move));
  const best = uciOf(0);
  if (!best || !isNormal(best) || !posBefore.isLegal(best)) return null;
  const score = pvs[isBest ? 1 : 0]?.score;
  if (!score || score.type === "mate" || !pvs[0].score) return null;
  const [leader, word] = describeStanding(score);
  if (!isBest) return `After ${makeSan(posBefore, best)}, ${leader} would be ${word}.`;

  const second = uciOf(1);
  if (!second || !isNormal(second) || !posBefore.isLegal(second)) return null;
  const isWhite = posBefore.turn === "white";
  if (winChanceSide(pvs[0].score, isWhite) - winChanceSide(score, isWhite) < 15.0) return null;
  return `After the second-best move ${makeSan(posBefore, second)}, ${leader} would be ${word}.`;
}

/**
 * Say what the best reply does. Without this the model has only the name of the reply, and it
 * makes up a purpose for it.
 */
function computeReplyPurposeFact(
  posBefore: Chess,
  move: NormalMove,
  posAfter: Chess,
  evalAfter: EngineEval | null | undefined
): string | null {
  const line = evalAfter?.pvs?.[0]?.moves ?? [];
  const reply = line[0] ? parseUci(line[0]) : undefined;
  if (!reply || !isNormal(reply) || isKingTakesFriendlyRook(posAfter, reply)) return null;
  if (!posAfter.isLegal(reply)) return null;
  const piece = posAfter.board.get(reply.from);
  if (!piece) return null;
  const next = posAfter.clone();
  next.play(reply);

  if (isCaptureMove(posAfter, reply)) {
    // The trade fact of the played move already covers a recapture
    if (isCaptureMove(posBefore, move) && reply.to === move.to) return null;
    return computeCaptureFact(posAfter, reply);
  }
  if (next.isCheck()) return null;

  // An attack is a purpose only when the attacked piece is really in danger
  const attack = computeMovedPieceAttackFact(posAfter, reply, next);
  const target = attack ? parseSquare(/ on ([a-h][1-8])/.exec(attack)?.[1] ?? "") : undefined;
  if (attack && target !== undefined && isEnPrise(next, target)) return attack;

  const service = computeMoveServiceFact(posAfter, reply, next, line[1]);
  if (service) return service;
  return computeMovePositionalFact(posAfter, reply, next);
}

/**
 * Append shared position facts to rawFacts.
 * Extract hanging pieces, checks, captures, threats, and king safety.
 * Extract position structure, material balance, phase, and opening facts.
 */
export function appendPositionFacts(
  board: Chess,
  fen: string,
  moveUci: string | null | undefined,
  rawFacts: Array<string | null>,
  parsedPosBefore?: Chess,
  engineEval?: EngineEval | null,
  materialPos: Chess | null = board
): void {
  let posBefore = parsedPosBefore;
  if (!posBefore) {
    const parseRes = parseFen(fen);
    if (parseRes.isErr) return;
    const chessRes = Chess.fromSetup(parseRes.value);
    if (chessRes.isErr) return;
    posBefore = chessRes.value;
  }

  for (const f of computeHangingFacts(board)) {
    rawFacts.push(f);
  }

  for (const f of computeChecksAndCapturesFacts(board, engineEval)) {
    rawFacts.push(f);
  }

  rawFacts.push(computeThreatFact(board, posBefore.turn, engineEval));

  for (const f of computeKingSafetyFacts(board)) {
    rawFacts.push(f);
  }

  rawFacts.push(computePositionStructureFact(board));
  if (materialPos) rawFacts.push(computeMaterialFact(materialPos));
  rawFacts.push(computePhaseFact(posBefore));

  const opening = lookupOpening(fen, moveUci);
  if (opening) {
    rawFacts.push(`Opening: ${opening}.`);
  }
}

/**
 * Extract ordered facts for a position or move task.
 * If the task is explain_move, extract move-specific facts.
 * If the task is explain_position, extract candidate moves and position facts.
 * Remove duplicate facts while preserving order.
 */
export function extractFacts(
  task: string,
  fen: string,
  evalBefore: EngineEval,
  evalAfter?: EngineEval | null,
  moveUci?: string | null,
  parsedPos?: Chess
): string[] {
  let posBefore = parsedPos;
  if (!posBefore) {
    const parseRes = parseFen(fen);
    if (parseRes.isErr) {
      throw new Error(`Invalid FEN: ${fen}`);
    }
    const chessRes = Chess.fromSetup(parseRes.value);
    if (chessRes.isErr) {
      throw new Error(`Invalid setup for FEN: ${fen}`);
    }
    posBefore = chessRes.value;
  }
  let rawFacts: Array<string | null> = [];

  if (task === "explain_move") {
    if (!moveUci) {
      throw new Error("move_uci is required for task explain_move");
    }
    const move = parseUci(moveUci);
    if (!move || !isNormal(move) || isCastlingAlias(posBefore, move) || !posBefore.isLegal(move)) {
      throw new Error(`Invalid or illegal move_uci: ${moveUci}`);
    }
    const posAfter = posBefore.clone();
    posAfter.play(move);

    if (posAfter.isStalemate()) {
      // Nothing else on the board matters: there is no reply, threat or material to play for
      const opponent = posAfter.turn === "white" ? "White" : "Black";
      const stalemate = `${makeSan(posBefore, move)} is stalemate. ${opponent} has no legal move and the game is a draw.`;
      return [computeCaptureFact(posBefore, move), stalemate].filter((f): f is string => Boolean(f));
    }

    if (posAfter.isCheckmate()) {
      const opponent = posAfter.turn === "white" ? "White" : "Black";
      const king = `The ${posAfter.turn} king on ${makeSquare(posAfter.board.kingOf(posAfter.turn)!)} is in check`;
      const checkmate = `${makeSan(posBefore, move)} is checkmate. ${king} and ${opponent} has no legal move.`;
      return [checkmate, computeCaptureFact(posBefore, move)].filter((f): f is string => Boolean(f));
    }

    // 0. Who stands better. The model overlooks this lower down, and calls a lost position balanced
    rawFacts.push(computeStandingFact(posBefore, move, evalAfter));
    rawFacts.push(computeAlternativeStandingFact(posBefore, move, evalBefore));

    // 1. What the move takes, whether that is a trade, then what the moved piece attacks
    const line = evalAfter?.pvs?.[0]?.moves ?? [];
    const recapture = findRecapture(posBefore, move, line[0]);
    const isTrade = recapture !== null && recapture.gain >= 0;
    rawFacts.push(computeCaptureFact(posBefore, move));
    if (isTrade) rawFacts.push(computeEvenTradeFact(posBefore, move, recapture) ?? `${recapture.text}.`);
    rawFacts.push(computeMovedPieceAttackFact(posBefore, move, posAfter));

    // 2 & 3. Reply, its purpose, and the material change in the line
    const reply = describeReply(posBefore, move, posAfter, evalAfter);
    if (reply) {
      const replyMove = parseUci(line[0]) as NormalMove;
      // A capture that the other side takes back for the same value is a trade, not a won piece
      const replyTrade = recapture
        ? null
        : computeEvenTradeFact(posAfter, replyMove, findRecapture(posAfter, replyMove, line[1]));
      rawFacts.push(reply.fact);
      if (reply.capture) rawFacts.push(replyTrade ?? reply.capture);
      else rawFacts.push(replyTrade ?? computeReplyPurposeFact(posBefore, move, posAfter, evalAfter), reply.win ?? null);
    }

    // 4. Opponent recapture centralization or activity gain
    rawFacts.push(computeRecaptureActivityFact(posBefore, move, posAfter, evalAfter));

    // 5. Tactical motifs
    if (evalAfter?.pvs?.[0]?.score?.type !== "mate") {
      rawFacts.push(computeForkFact(posBefore, move, posAfter, evalAfter));
      rawFacts.push(computePinFact(posBefore, move, posAfter, evalAfter));
      rawFacts.push(computeSkewerFact(posBefore, move, posAfter, evalAfter));
    }
    rawFacts.push(computeDiscoveredAttackFact(posBefore, move, posAfter));
    rawFacts.push(computeMateThreatFact(posBefore, move, posAfter, evalAfter));

    // 6. Refutation reason and line comparison
    rawFacts.push(computeRefutationReasonFact(posBefore, move, posAfter, evalBefore, evalAfter, moveUci));
    rawFacts.push(computeLineComparisonFact(posBefore, move, posAfter, evalBefore, evalAfter, moveUci));

    // 7. What a quiet move is for
    if (!isCaptureMove(posBefore, move)) {
      const answer = evalAfter?.pvs?.[0]?.moves?.[0];
      rawFacts.push(computeMoveServiceFact(posBefore, move, posAfter, answer));
    }
    rawFacts.push(computeMovePositionalFact(posBefore, move, posAfter));

    // 8. Shared position facts
    const settled = posAfterExchange(posBefore, move, posAfter, evalAfter);
    appendPositionFacts(posAfter, fen, moveUci, rawFacts, posBefore, evalAfter, settled);
    if (isTrade) rawFacts = dropLostPieceFacts(posBefore, move, posAfter, rawFacts);
  } else if (task === "explain_position") {
    // 1. Candidate moves fact
    const pvs = evalBefore.pvs ?? [];
    if (pvs.length >= 2) {
      const candidateSans: string[] = [];
      for (const pv of pvs.slice(0, 3)) {
        const moves = pv.moves ?? [];
        if (moves.length > 0) {
          const m = parseUci(moves[0]);
          if (m && posBefore.isLegal(m)) {
            const san = makeSan(posBefore, m);
            if (!candidateSans.includes(san)) {
              candidateSans.push(san);
            }
          }
        }
      }
      if (candidateSans.length >= 2) {
        rawFacts.push(`Top candidate moves: ${candidateSans.join(", ")}.`);
      }
    }

    // 2-9. Shared position facts
    appendPositionFacts(posBefore, fen, null, rawFacts, posBefore, evalBefore);
  } else {
    throw new Error(`Unknown task: ${task}`);
  }

  const uniqueFacts: string[] = [];
  const seen = new Set<string>();
  for (const f of rawFacts) {
    if (f && !seen.has(f)) {
      seen.add(f);
      uniqueFacts.push(f);
    }
  }

  return uniqueFacts;
}
