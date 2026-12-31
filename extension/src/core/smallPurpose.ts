/** What a quiet move does when it has no bigger purpose. Too small to explain a mistake, but better than nothing. */

import { between } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import type { NormalMove, Square } from 'chessops/types';
import { makeSquare, opposite, squareFile, squareRank } from 'chessops/util';
import { capturedRole, followLine, isEnPrise } from './claimBoard.js';
import { attackersOf, CENTER, nameAt, purposesOf, roleAt, seenFrom, withTurn } from './movePurpose.js';
import { passedPawns, rowFor, squareInFront } from './pawnFeatures.js';

const distance = (a: Square, b: Square): number => Math.max(Math.abs(squareFile(a) - squareFile(b)), Math.abs(squareRank(a) - squareRank(b)));
const MIN_ROOM = 4;
/** A piece that sees more squares than this was not shut in. */
const MAX_SHUT_IN = 4;

/** Two kings on one line with one square between them, and the other side has to move. */
function hasOpposition(next: Chess): boolean {
  const [a, b] = [next.board.kingOf('white')!, next.board.kingOf('black')!];
  const isPawnEnding = next.board.occupied.equals(next.board.pawn.union(next.board.king));
  return isPawnEnding && distance(a, b) === 2 && (squareFile(a) === squareFile(b) || squareRank(a) === squareRank(b));
}

function kingPurpose(start: Chess, next: Chess, { from, to }: NormalMove): string | null {
  if (hasOpposition(next)) return 'takes the opposition, so the other king has to step aside';
  const isEndgame = start.board.occupied.diff(start.board.pawn).diff(start.board.king).size() <= 4;
  const isEdge = [0, 1, 6, 7].includes(squareFile(to)) && squareRank(to) === squareRank(from) && Math.min(squareFile(to), 7 - squareFile(to)) < Math.min(squareFile(from), 7 - squareFile(from));
  const isHome = squareRank(from) === (start.turn === 'white' ? 0 : 7);
  if (!isEndgame) return isHome && isEdge && !start.isCheck() && next.board.queen.intersects(next.board[next.turn]) ? `tucks the king away on ${makeSquare(to)}` : null;
  const nearer = (pawns: Square[]): Square | undefined => pawns.filter((pawn) => distance(to, pawn) < distance(from, pawn)).sort((a, b) => distance(to, a) - distance(to, b))[0];
  const theirs = nearer(passedPawns(next, opposite(start.turn)));
  if (theirs !== undefined) return `brings the king closer to the passed pawn on ${makeSquare(theirs)}`;
  // The king has to watch the other pawns first
  if (passedPawns(next, opposite(start.turn)).some((pawn) => distance(to, pawn) <= 4)) return null;
  const ours = nearer(passedPawns(next, start.turn));
  return ours === undefined ? null : `brings the king closer to its own passed pawn on ${makeSquare(ours)}`;
}

/** Whether the other side goes to that square in a line of Stockfish. */
type IsUsed = (from: Square, to: Square) => boolean;

/** On that square, the piece would attack or pin something. */
const isUseful = (pos: Chess): IsUsed => (from, to) => pos.isLegal({ from, to }) && purposesOf(pos, { from, to }).some(({ kind, weight }) => kind === 'center' || (weight >= 2 && ['attacks', 'fork', 'pins', 'hits pinned', 'mate threat', 'outpost'].includes(kind)));

/** "takes the square g4 away from the bishop on c8" */
function takesSquare(start: Chess, next: Chess, { from, to }: NormalMove, isUsed: IsUsed): string | null {
  const opponent = opposite(start.turn);
  const before = withTurn(start, opponent);
  if (before.isCheck() || capturedRole(start, { from, to })) return null;
  for (const square of seenFrom(next, to).diff(seenFrom(start, from))) {
    if (rowFor(square, start.turn) > 3 || start.board.has(square)) continue;
    const guest = attackersOf(before, square, opponent).find((piece) => isUsed(piece, square) && ['knight', 'bishop'].includes(roleAt(before, piece)) && before.isLegal({ from: piece, to: square }));
    if (guest !== undefined && attackersOf(start, square, start.turn).every((piece) => roleAt(start, piece) !== 'pawn')) return `takes the square ${makeSquare(square)} away from the ${nameAt(start, guest)}`;
  }
  return null;
}

function rooksPurpose(start: Chess, next: Chess, { from, to }: NormalMove): string | null {
  const [a, b, ...others] = next.board.pieces(start.turn, 'rook');
  if (b === undefined || others.length > 0) return null;
  const isLinked = (pos: Chess): boolean => pos.board.pieces(start.turn, 'rook').has(a) && pos.board.pieces(start.turn, 'rook').has(b) && seenFrom(pos, a).has(b);
  if (!isLinked(next)) return null;
  if (squareFile(a) === squareFile(b)) return [a, b].includes(to) && squareFile(from) !== squareFile(to) ? `doubles the rooks on the ${makeSquare(a)[0]}-file` : null;
  return !isLinked(start) && ![a, b].includes(to) ? 'connects the rooks' : null;
}

/** The played move makes the same room. */
function isPossibleAfter(start: Chess, played: NormalMove, move: NormalMove): boolean {
  const next = start.clone();
  next.play(played);
  const again = withTurn(next, start.turn);
  return again.isLegal(move);
}

const isMinor = (pos: Chess, square: Square): boolean => ['knight', 'bishop'].includes(roleAt(pos, square));

/** The minor piece that could be traded for the piece on this square. That is a better reason to move away than room. */
const chaserOf = (pos: Chess, square: Square): Square | undefined => (roleAt(pos, square) === 'pawn' ? undefined : attackersOf(pos, square, opposite(pos.turn)).find((from) => isMinor(pos, from)));
const isChased = (pos: Chess, square: Square): boolean => chaserOf(pos, square) !== undefined;

/** 6. c3 after 5... c5: the pawn on d4 needs it. */
function supportsAttacked(start: Chess, { from, to }: NormalMove): boolean {
  if (roleAt(start, from) !== 'pawn') return false;
  const next = start.clone();
  next.play({ from, to });
  return [...seenFrom(next, to).intersect(next.board.pieces(start.turn, 'pawn'))].some((square) => {
    const hits = attackersOf(start, square, next.turn);
    return CENTER.includes(square) && hits.some((attacker) => roleAt(next, attacker) === 'pawn') && hits.length > attackersOf(start, square, start.turn).length - 1;
  });
}

/** "makes room for Nh2": the piece stood in the way of a move that comes later in the line. Room for a rook or a queen says less. */
export function makesRoom(start: Chess, uciMoves: string[], isForRooks = false, played?: NormalMove): string | null {
  const { all, moves } = followLine(start, uciMoves.slice(0, 7));
  const [first] = moves;
  // A check has a better reason, and so has a pawn that protects an attacked one
  if (!first || capturedRole(start, first) || all[1]?.isCheck() || roleAt(start, first.from) === 'king' || isChased(start, first.from) || supportsAttacked(start, first)) return null;
  for (const i of [2, 4, 6]) {
    const move = moves[i];
    // Only a piece that still stands on its first square was kept in by the other one
    // The piece itself goes on first, or the other one only takes back there
    if (!move || move.to === first.to || moves.slice(0, i).some(({ from }) => from === first.to)) return null;
    if ( !all[i].board.has(move.from) || start.board.getRole(move.from) !== all[i].board.getRole(move.from) || !start.board[start.turn].has(move.from)) continue;
    if (moves.slice(0, i).some(({ from, to }) => from === move.from || to === move.from)) continue;
    // Bxa6 takes a bishop that is not there yet
    if (capturedRole(all[i], move) && !start.board.has(move.to)) continue;
    if (!isForRooks && ['rook', 'queen'].includes(roleAt(all[i], move.from))) continue;
    // A piece rarely moves away for something that comes much later, and a king has better reasons
    if (i > 2 && roleAt(start, first.from) !== 'pawn' && !makeSan(all[i], move).startsWith('O-O')) continue;
    // The king goes there because it has to, except when a pawn makes the room
    if (roleAt(all[i], move.from) === 'king' && !makeSan(all[i], move).startsWith('O-O') && roleAt(start, first.from) !== 'pawn') continue;
    const isInWay = move.to === first.from || between(move.from, move.to).has(first.from);
    // The bishop can still stand in the way when the knight has gone
    if (makeSan(all[i], move).startsWith('O-O') && !all[1].isCheck() && !withTurn(all[1], start.turn).isLegal(move)) return null;
    if (isInWay && !(i === 2 && all[1].isCheck()) && !(played && isPossibleAfter(start, played, move))) return `makes room for ${makeSan(all[i], move)}`;
  }
  return null;
}

/** Without help, the piece would fall on that square. */
function isLostThere(start: Chess, move: NormalMove): boolean {
  if (!start.isLegal(move)) return false;
  const next = start.clone();
  next.play(move);
  return isEnPrise(next, move.to);
}

/** "prepares e5": the piece guards the square where its own pawn goes soon, also from behind that pawn, and the other side attacks that square. */
export function preparesPush(start: Chess, uciMoves: string[]): string | null {
  const { all, moves } = followLine(start, uciMoves.slice(0, 5));
  const [first] = moves;
  if (!first || roleAt(start, first.from) === 'king' || (roleAt(start, first.from) === 'queen' && attackersOf(start, first.from, opposite(start.turn)).length > 0)) return null;
  for (const i of [2, 4]) {
    const move = moves[i];
    if (!move || !all[i].board.has(first.to) || moves[i - 1].to === first.to) return null;
    const isPush = move.from !== first.to && roleAt(all[i], move.from) !== 'king' && !capturedRole(all[i], move);
    if (isPush && roleAt(all[i], move.from) !== 'pawn' && !isLostThere(start, move)) continue;
    // The pawn falls there anyway
    if (all[i + 1] && isEnPrise(all[i + 1], move.to)) continue;
    // Nothing can go to a square where an enemy piece still stands
    if (all[1].board.has(move.to)) continue;
    if (!isPush || seenFrom(start, first.from).has(move.to) || !(seenFrom(all[i], first.to).has(move.to) || (all[i + 1] && seenFrom(all[i + 1], first.to).has(move.to)))) continue;
    if (attackersOf(all[i], move.to, opposite(start.turn)).length > 0) return `prepares ${makeSan(all[i], move)}`;
  }
  return null;
}

/** "prepares Ba4": the piece goes on to a square that it could not reach before, and nothing chases it there. */
export function headsFor(start: Chess, uciMoves: string[]): string | null {
  const { all, moves } = followLine(start, uciMoves.slice(0, 5));
  const [first] = moves;
  if (!first || capturedRole(start, first) || ['pawn', 'king'].includes(roleAt(start, first.from))) return null;
  const i = moves.findIndex(({ from }, ply) => ply > 0 && ply % 2 === 0 && from === first.to);
  // A queen can go anywhere, so only her next move counts
  if (i < 0 || (i > 2 && roleAt(start, first.from) === 'queen') || moves.slice(1, i).some(({ to }) => to === first.to) || start.isLegal({ ...moves[i], from: first.from }) || moves[i].to === first.from) return null;
  // Be3 and then back to f2: that is no plan
  if (rowFor(moves[i].to, start.turn) < rowFor(first.to, start.turn) && rowFor(first.to, start.turn) < 4) return null;
  if (isEnPrise(withTurn(all[i], opposite(start.turn)), first.to) || all[i].isCheck() || capturedRole(all[i], moves[i])) return null;
  return `prepares ${makeSan(all[i], moves[i])}`;
}

/** Follows the name of the move, like a purpose. Null when the board shows nothing. */
export function smallPurpose(start: Chess, move: NormalMove, isUsed: IsUsed = isUseful(withTurn(start, opposite(start.turn)))): string | null {
  const role = roleAt(start, move.from);
  const next = start.clone();
  next.play(move);
  if (start.isCheck() && role !== 'king' && !capturedRole(start, move) && !next.isEnd()) return 'blocks the check';
  if (next.isEnd() || isEnPrise(next, move.to)) return null;
  if (role === 'king') return start.board[start.turn].has(move.to) ? null : (kingPurpose(start, next, move) ?? rooksPurpose(start, next, move));
  if (role === 'pawn') {
    const supported = [...seenFrom(next, move.to).intersect(next.board.pieces(start.turn, 'pawn'))].find((square) => CENTER.includes(square));
    if (supported !== undefined) return `supports the pawn on ${makeSquare(supported)}`;
    const guarded = [...seenFrom(next, move.to).intersect(next.board[start.turn])].find((square) => ['knight', 'bishop', 'rook'].includes(roleAt(next, square)) && attackersOf(next, square, next.turn).length > 0);
    if (guarded !== undefined) return `adds protection to the ${nameAt(next, guarded)}`;
    const stopped = capturedRole(start, move) || next.isCheck() ? undefined : [...start.board.pieces(opposite(start.turn), 'pawn')].find((pawn) => squareInFront(pawn, opposite(start.turn)) === move.to);
    if (stopped !== undefined) return `blocks the pawn on ${makeSquare(stopped)}`;
    const taken = takesSquare(start, next, move, isUsed);
    if (taken) return taken;
    const file = squareFile(move.to);
    const isSpace = attackersOf(next, move.to, next.turn).length === 0 && rowFor(move.to, start.turn) >= 3 && (file <= 2 || file >= 5);
    return isSpace && start.board.occupied.diff(start.board.pawn).size() > 6 ? `gains space on the ${file <= 2 ? 'queenside' : 'kingside'}` : null;
  }
  if (next.isCheck()) return 'gives check';
  const opponent = opposite(start.turn);
  const helped = [...seenFrom(next, move.to).diff(seenFrom(start, move.from)).intersect(next.board[start.turn])].find(
    (square) => square !== move.from && roleAt(next, square) !== 'king' && attackersOf(next, square, opponent).length > 0 && attackersOf(start, square, start.turn).length < attackersOf(next, square, opponent).length,
  );
  if (helped !== undefined) return `adds protection to the ${nameAt(next, helped)}`;
  const rooks = rooksPurpose(start, next, move);
  if (rooks) return rooks;
  if (role === 'knight' && [0, 7].includes(squareFile(move.from)) && ![0, 7].includes(squareFile(move.to)) && !capturedRole(start, move)) return 'brings the knight back from the edge of the board';
  const chaser = chaserOf(start, move.from);
  if (role === 'bishop' && chaser !== undefined && roleAt(start, chaser) === 'knight' && !capturedRole(start, move) && !attackersOf(next, move.to, opponent).includes(chaser)) return `gets the bishop away from the ${nameAt(start, chaser)}`;
  const room = (pos: Chess, square: Square): number => seenFrom(pos, square).diff(pos.board[start.turn]).size();
  // A queen has room enough, and a capture has a better reason
  if (role === 'queen' || start.board.has(move.to)) return null;
  return room(start, move.from) <= MAX_SHUT_IN && room(next, move.to) - room(start, move.from) >= MIN_ROOM ? `gives the ${role} more room` : null;
}
