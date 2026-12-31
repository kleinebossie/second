/** Chess board questions of the claim check: what stands where, what a line of moves leads to. */

import { attacks as attacksOf } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { parseSan } from 'chessops/san';
import type { SquareSet } from 'chessops/squareSet';
import { type Color, isNormal, type NormalMove, type Role, type Square } from 'chessops/types';
import { opposite, parseSquare, parseUci, squareFile, squareFromCoords, squareRank } from 'chessops/util';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';

/** A move of an engine line, with the position around it. */
export interface LineMove {
  move: NormalMove;
  from: Chess;
  to: Chess;
}

export const MAX_LINE_PLIES = 10;
export const SAN_ROLES = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', '': 'pawn' } as const;

export interface Line {
  /** Every position on the line, first the one before its first move. */
  all: Chess[];
  /** The moves between them. */
  moves: NormalMove[];
  /** Positions where no exchange is under way. */
  quiet: Chess[];
}

/** Points that the side to move wins by taking on a square, when both sides take back with their cheapest piece. */
export function takingGain(pos: Chess, square: Square): number {
  const target = pos.board.get(square);
  if (!target) return 0;
  const cost = (sq: Square) => PIECE_VALUES[pos.board.getRole(sq)!] || Infinity;
  const [taker] = [...pos.allDests()]
    .flatMap(([from, dests]) => (dests.has(square) ? [from] : []))
    .sort((a, b) => cost(a) - cost(b));
  if (taker === undefined) return 0;
  const next = pos.clone();
  next.play({ from: taker, to: square });
  return PIECE_VALUES[target.role] - Math.max(0, takingGain(next, square));
}

/** Return true when the side to move wins something by taking the piece on this square. */
export const isEnPrise = (pos: Chess, square: Square): boolean => takingGain(pos, square) > 0;

/** Return true when one of the two sides could mate with one move, if it were its turn. */
export function hasMateInOne(pos: Chess): boolean {
  const flipped = pos.clone();
  flipped.turn = opposite(pos.turn);
  return [pos, ...(pos.isCheck() ? [] : [flipped])].some((p) =>
    [...p.allDests()].some(([from, dests]) =>
      [...dests].some((to) => {
        const next = p.clone();
        const promotes = p.board.get(from)?.role === 'pawn' && (to < 8 || to >= 56);
        next.play({ from, to, ...(promotes ? { promotion: 'queen' as const } : {}) });
        return next.isCheckmate();
      })
    )
  );
}

/** Like parseSan, but "Qxd8" must capture something: parseSan also accepts it as a plain Qd8. */
export function readSan(pos: Chess, san: string): NormalMove | undefined {
  const m = parseSan(pos, san);
  if (!m || !isNormal(m)) return undefined;
  const enPassant = pos.board.get(m.from)?.role === 'pawn' && m.to === pos.epSquare;
  return san.includes('x') && !pos.board.get(m.to) && !enPassant ? undefined : m;
}

export function followLine(start: Chess, uciMoves: string[]): Line {
  const all = [start];
  const moves: NormalMove[] = [];
  const quiet: Chess[] = [];
  let pos = start;
  let finished = true;
  let lastTo: Square | undefined;
  for (const uci of uciMoves.slice(0, MAX_LINE_PLIES)) {
    const move = parseUci(uci);
    if (!move || !isNormal(move) || !pos.isLegal(move)) break;
    const next = pos.clone();
    next.play(move);
    const captures = pos.board.occupied.size() !== next.board.occupied.size();
    if (!captures) quiet.push(pos);
    finished = !captures;
    lastTo = move.to;
    all.push(next);
    moves.push(move);
    pos = next;
  }
  // A line can stop on a capture that is not worth taking back. After a single move nobody knows.
  if (finished || moves.length === 1 || (lastTo !== undefined && !isEnPrise(pos, lastTo))) quiet.push(pos);
  return { all, moves, quiet };
}

/** A move without its check sign. */
export function plain(san: string): string {
  return san.replace(/[+#]$/, '');
}

const isOwnPiece = (pos: Chess, sq: Square): boolean => pos.board[pos.turn].has(sq);

/** The role that a move captures. An en passant capture ends on an empty square. */
export function capturedRole(pos: Chess, move: NormalMove): Role | undefined {
  if (isOwnPiece(pos, move.to)) return undefined; // castling as "e1h1"
  const isPawnCapture = pos.board.get(move.from)?.role === 'pawn' && (move.from & 7) !== (move.to & 7);
  return pos.board.get(move.to)?.role ?? (isPawnCapture ? 'pawn' : undefined);
}

/** En passant, the pawn does not stand on the square where the move ends. */
export const takenAt = (pos: Chess, { from, to }: NormalMove): Square => (pos.board.pawn.has(from) && !pos.board.has(to) ? squareFromCoords(squareFile(to), squareRank(from))! : to);

/** Return true when `side` has not castled: it still can, or its king is on its square in standard chess. */
export function isUncastled(pos: Chess, side: Color): boolean {
  return pos.castles.castlingRights.intersect(pos.board[side]).nonEmpty() || pos.board.kingOf(side) === (side === 'white' ? 4 : 60);
}

/** Material balance in pawns, positive when `side` has more. */
export function balance(pos: Chess, side: Color): number {
  let sum = 0;
  for (const role of ['pawn', 'knight', 'bishop', 'rook', 'queen'] as const) {
    sum += PIECE_VALUES[role] * (pos.board.pieces(side, role).size() - pos.board.pieces(opposite(side), role).size());
  }
  return sum;
}

export function isUndefended(pos: Chess, sq: Square): boolean {
  const piece = pos.board.get(sq);
  return Boolean(piece) && pos.kingAttackers(sq, piece!.color, pos.board.occupied).isEmpty();
}

/**
 * The pieces of `side` that reach a square. A rook behind another rook counts, because it helps once
 * the front one has moved.
 */
export function reaching(pos: Chess, side: Color, sq: Square): SquareSet {
  const line = pos.board.rook.union(pos.board.queen).union(pos.board.bishop).intersect(pos.board[side]);
  return pos.kingAttackers(sq, side, pos.board.occupied.diff(line)).without(sq);
}

const MINORS = ['knight', 'bishop'] as const;
const PIECES = ['knight', 'bishop', 'rook', 'queen'] as const;

/**
 * Return true when "`side` is up <amount>" is a fair description of the position. With `onlyCount`, as
 * in "White is up a knight, but Black has two extra pawns", the rest of the material does not matter.
 */
export function isUp(pos: Chess, side: Color, amount: string, onlyCount = false): boolean {
  if (!onlyCount && balance(pos, side) <= 0) return false;
  const a = amount.toLowerCase();
  const net = (role: Role) => pos.board.pieces(side, role).size() - pos.board.pieces(opposite(side), role).size();
  const sum = (roles: readonly Role[], value: (role: Role) => number) =>
    roles.reduce((total, role) => total + value(role) * net(role), 0);
  const count = /\bthree\b/.test(a) ? 3 : /\btwo\b/.test(a) ? 2 : 1;
  if (/pawn/.test(a)) {
    const hasPawns = count === 1 ? net('pawn') >= 1 : net('pawn') === count;
    const pieces = sum(PIECES, (r) => PIECE_VALUES[r]);
    // Nobody who is a bishop up says "up a pawn"
    return hasPawns && (onlyCount || (pieces >= 0 && pieces < 3));
  }
  if (/exchange/.test(a)) return net('rook') >= 1 && sum(MINORS, () => 1) <= -1;
  if (/minor/.test(a)) return sum(MINORS, () => 1) >= count;
  if (/piece/.test(a)) return sum(PIECES, () => 1) >= count || sum(PIECES, (r) => PIECE_VALUES[r]) >= 3 * count;
  const role = PIECES.find((r) => a.includes(r));
  // A rook for a bishop is the exchange, not an extra rook
  if (role === 'rook' && onlyCount && sum(MINORS, () => 1) < 0 && balance(pos, side) < 4) return false;
  return role ? net(role) >= count : balance(pos, side) > 0;
}

/** Return true when the side that played `topic` has a piece that reaches the square of `san` after it. */
export function canFollow(topic: { from: Chess; to: Chess }, san: string): boolean {
  const [, letter, file, target] = /^([KQRBN]?)([a-h]?)[1-8]?x?([a-h][1-8])$/.exec(san) ?? [];
  if (!target) return true;
  const side = topic.from.turn;
  const role = SAN_ROLES[letter as keyof typeof SAN_ROLES];
  return [...topic.to.board.pieces(side, role)].some(
    (from) =>
      (!file || (from & 7) === file.charCodeAt(0) - 97) &&
      attacksOf({ role, color: side }, from, topic.to.board.occupied).has(parseSquare(target)!)
  );
}

/** Play a SAN, also when it would be the other side's turn. Return null when the move is not possible. */
export function playSan(pos: Chess, san: string, anySide = false): LineMove | null {
  const move = readSan(pos, san);
  if (move) {
    const to = pos.clone();
    to.play(move);
    return { move, from: pos, to };
  }
  if (!anySide || pos.isCheck()) return null;
  const flipped = pos.clone();
  flipped.turn = opposite(pos.turn);
  flipped.epSquare = undefined;
  return playSan(flipped, san);
}

/** Return true when `san` is the move that leads from one position to the next. */
export function movesInto(from: Chess, to: Chess, san: string): boolean {
  const m = readSan(from, san);
  if (!m) return false;
  const next = from.clone();
  next.play(m);
  return next.board.occupied.equals(to.board.occupied) && next.board.white.equals(to.board.white);
}

/** Return true when a text has named the reply. Both sides can play Bxf3, and then one mention is about the first move. */
export function isNamed(text: string, reply: string, first: string): boolean {
  const name = reply.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (text.match(new RegExp(`(?<![\\w=])${name}(?![\\w=])`, 'g'))?.length ?? 0) > (reply === first ? 1 : 0);
}

/** The number of legal moves. */
export const countMoves = (pos: Chess): number => [...pos.allDests().values()].reduce((total, dests) => total + dests.size(), 0);
