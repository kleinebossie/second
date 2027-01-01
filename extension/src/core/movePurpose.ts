/** What a move does right now, in words. Every purpose is checked on the board, and the weight says what a coach would mention first. */

import { attacks, between, bishopAttacks, knightAttacks, kingAttacks, pawnAttacks, ray } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import type { Color, NormalMove, Role, Square } from 'chessops/types';
import { makeSquare, opposite, squareFile, squareRank } from 'chessops/util';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';
import { balance, capturedRole, isEnPrise, takenAt, takingGain } from './claimBoard.js';
import { backwardPawns, fileSquares, isolatedPawns, isStrongSquare, kingShield, passedPawns, piecesAtHome, rowFor, squareInFront } from './pawnFeatures.js';

export type PurposeKind =
  | 'unpins' | 'mate threat' | 'attacks' | 'fork' | 'hits pinned' | 'pins' | 'wins' | 'takes' | 'trade' | 'offers' | 'defends' | 'saves' | 'castles' | 'develops' | 'file' | 'seventh'
  | 'hinders' | 'outpost' | 'center' | 'passed' | 'break' | 'behind' | 'blocks' | 'aims' | 'weak pawn' | 'opens' | 'storm' | 'king walk' | 'air' | 'plan'
  | 'sacrifice' | 'answers' | 'bars' | 'leaves' | 'blocks own' | 'own king' | 'own pawns' | 'own bishops' | 'misplaces' | 'slow' | 'helps';

export interface Purpose {
  kind: PurposeKind;
  weight: number;
  /** Follows the name of the move: "attacks the rook on c5". */
  text: string;
  /** The square that it is about. */
  square?: Square;
}

interface Played {
  before: Chess;
  after: Chess;
  move: NormalMove;
  role: Role;
  me: Color;
  opponent: Color;
  captured?: Role;
  isCastling: boolean;
  /** Nothing can take the moved piece for free. */
  isSafe: boolean;
  /** Enemy pieces that can be won now and could not before this move. */
  newTargets: Square[];
}

const LAST_OPENING_MOVE = 18;
export const CENTER = [27, 28, 35, 36];
const worthOf = (role: Role): number => (role === 'king' ? 100 : PIECE_VALUES[role]);
const isMinor = (role: Role | undefined): boolean => role === 'knight' || role === 'bishop';
export const roleAt = (pos: Chess, square: Square): Role => pos.board.getRole(square)!;
export const nameAt = (pos: Chess, square: Square): string => `${roleAt(pos, square)} on ${makeSquare(square)}`;
export const seenFrom = (pos: Chess, square: Square): SquareSet => attacks(pos.board.get(square)!, square, pos.board.occupied);
export const attackersOf = (pos: Chess, square: Square, side: Color): Square[] => [...pos.board[side]].filter((from) => seenFrom(pos, from).has(square));
const byValue = (pos: Chess) => (a: Square, b: Square) => worthOf(roleAt(pos, b)) - worthOf(roleAt(pos, a));

export function withTurn(pos: Chess, side: Color): Chess {
  const flipped = pos.clone();
  flipped.turn = side;
  flipped.epSquare = undefined;
  return flipped;
}

/** Pieces of `side` that the other side can win by taking, if it is its turn. */
function hanging(pos: Chess, side: Color): Square[] {
  if (pos.turn === side && pos.isCheck()) return [];
  const taker = pos.turn === side ? withTurn(pos, opposite(side)) : pos;
  return [...pos.board[side]].filter((square) => roleAt(pos, square) !== 'king' && isEnPrise(taker, square));
}

/** The bigger piece behind the target, when the attacker pins the target to it. */
export function pinnedTo(pos: Chess, attacker: Square, target: Square): Square | undefined {
  const piece = pos.board.get(attacker)!;
  if (!['bishop', 'rook', 'queen'].includes(piece.role) || !attacks(piece, attacker, SquareSet.empty()).has(target)) return undefined;
  const behind = ray(attacker, target).intersect(pos.board[opposite(piece.color)]);
  return [...behind].find((square) => {
    const path = between(attacker, square);
    const isBigger = worthOf(roleAt(pos, square)) > Math.max(worthOf(piece.role), worthOf(roleAt(pos, target)));
    return path.has(target) && path.intersect(pos.board.occupied).size() === 1 && isBigger;
  });
}

/**
 * "skewers the queen on e4 and the rook on h1": the first piece has to leave the line, and the one behind it falls.
 * `pos` is the position after the move, and `from` is the square of the attacker.
 */
export function skewerFrom(pos: Chess, from: Square): { text: string; front: Square; behind: Square } | null {
  const piece = pos.board.get(from);
  if (!piece || !['bishop', 'rook', 'queen'].includes(piece.role) || isEnPrise(pos, from)) return null;
  const enemy = pos.board[opposite(piece.color)];
  const worth = (square: Square): number => worthOf(roleAt(pos, square));
  for (const front of seenFrom(pos, from).intersect(enemy)) {
    const behind = [...ray(from, front).intersect(enemy)].find((square) => between(from, square).has(front) && between(from, square).intersect(pos.board.occupied).size() === 1);
    if (behind === undefined || roleAt(pos, behind) === 'pawn' || roleAt(pos, behind) === 'king') continue;
    const isKing = roleAt(pos, front) === 'king';
    // A queen that is attacked by a queen can just take it, and so can a rook on its own line
    const isForced = isKing || (worth(front) > worthOf(piece.role) && worth(front) >= worth(behind));
    const gone = pos.clone();
    gone.board.take(front);
    const isLoose = worth(behind) > worthOf(piece.role) || attackersOf(gone, behind, opposite(piece.color)).length === 0;
    // Rg1 blocks the check, and the queen behind the king is safe
    const isBlocked = isKing && pos.isCheck() && [...pos.allDests()].some(([square, dests]) => square !== front && dests.intersect(between(from, front)).nonEmpty());
    if (isForced && isLoose && !isBlocked) return { text: `skewers the ${isKing ? 'king' : nameAt(pos, front)} and the ${nameAt(pos, behind)}`, front, behind };
  }
  return null;
}

function playMove(before: Chess, move: NormalMove): Played {
  const after = before.clone();
  after.play(move);
  const me = before.turn;
  const opponent = opposite(me);
  const isCastling = makeSan(before, move).startsWith('O-O');
  const old = hanging(before, opponent);
  const targets = after.isCheck() ? [] : hanging(after, opponent);
  // Out of check, only the moved piece itself can make a new threat that a reader sees
  const isNew = (square: Square) => !old.includes(square) && (!before.isCheck() || seenFrom(after, move.to).has(square));
  return {
    before, after, move, me, opponent, isCastling,
    role: roleAt(before, move.from),
    captured: isCastling ? undefined : capturedRole(before, move),
    isSafe: isCastling || !isEnPrise(after, move.to),
    newTargets: targets.filter(isNew).sort(byValue(after)),
  };
}

type Rule = (played: Played) => Purpose | null;

/** The captured piece was attacking something that is not well protected. */
export function attackedByCaptured(before: Chess, move: NormalMove): string {
  const [me, opponent] = [before.turn, opposite(before.turn)];
  if (before.isCheck() && before.ctx().checkers.has(move.to)) return ' that gives check';
  const target = [...seenFrom(before, move.to).intersect(before.board[me])].find((square) => {
    if (['king', 'queen'].includes(roleAt(before, square)) || square === move.from) return false;
    return attackersOf(before, square, opponent).length >= attackersOf(before, square, me).length;
  });
  return target === undefined ? '' : ` that attacks the ${nameAt(before, target)}`;
}

const captures: Rule = (played) => {
  const { before, captured, role, move, isSafe } = played;
  if (!captured) return null;
  if (captured === 'queen' && role === 'queen') return { kind: 'trade', weight: 2.2, text: 'trades queens' };
  const isEven = captured === role || (isMinor(captured) && isMinor(role));
  const isWon = before.board.has(move.to) ? isEnPrise(before, move.to) && !(isEven && captured !== 'pawn' && takingGain(before, move.to) < 2) : isSafe;
  if (isWon) return { kind: 'wins', weight: 1.9 + Math.min(3, worthOf(captured)) / 2, text: `takes the ${nameAt(before, takenAt(before, move))}`, square: move.to };
  if (role === 'pawn' && captured === 'pawn') return { kind: 'trade', weight: 1.2, text: `trades pawns on ${makeSquare(move.to)}`, square: move.to };
  if (!isEven) return captured === 'pawn' ? null : { kind: 'takes', weight: 1.45, text: `takes the ${nameAt(before, move.to)}`, square: move.to };
  const pieces = captured === role ? `${role}s on ${makeSquare(move.to)}` : `the ${role} for the ${nameAt(before, move.to)}${attackedByCaptured(before, move)}`;
  return { kind: 'trade', weight: 1.7, text: `trades ${pieces}`, square: move.to };
};

/** Bxh7+: a piece for a pawn next to the king. */
const sacrifices: Rule = ({ after, captured, role, move, opponent, isSafe }) => {
  const king = after.board.kingOf(opponent)!;
  if (captured !== 'pawn' || role === 'pawn' || role === 'king' || isSafe || rowFor(king, opponent) > 1 || [3, 4].includes(squareFile(king))) return null;
  if (Math.max(Math.abs(squareFile(king) - squareFile(move.to)), Math.abs(squareRank(king) - squareRank(move.to))) > 2) return null;
  return { kind: 'sacrifice', weight: 2.4, text: `gives up the ${role} to open up the king`, square: move.to };
};

const targets: Rule = ({ before, after, move, me, isSafe, isCastling, newTargets: [first, second] }) => {
  if (first === undefined || !isSafe || isCastling) return null;
  const isHit = (square: Square) => seenFrom(after, move.to).has(square);
  const isUncovered = (square: Square) => [...after.board[me]].some((from) => from !== move.to && seenFrom(after, from).has(square) && !seenFrom(before, from).has(square));
  if (second !== undefined && worthOf(roleAt(after, second)) >= 3) {
    if (isHit(first) && isHit(second)) return { kind: 'fork', weight: 3.4, text: `attacks the ${nameAt(after, first)} and the ${nameAt(after, second)} at once`, square: first };
    const [hit, uncovered] = isHit(first) ? [first, second] : [second, first];
    if (isHit(hit) && isUncovered(uncovered)) return { kind: 'fork', weight: 3.4, text: `attacks the ${nameAt(after, hit)} and uncovers an attack on the ${nameAt(after, uncovered)}`, square: hit };
  }
  const value = worthOf(roleAt(after, first));
  const verb = isHit(first) ? 'attacks' : isUncovered(first) ? 'uncovers an attack on' : null;
  if (!verb) {
    // Qc2 behind the bishop on d3: together they attack h7
    const path = between(move.to, first).intersect(after.board.occupied);
    const [partner] = path;
    const isBattery = path.size() === 1 && !(roleAt(after, move.to) === 'rook' && roleAt(after, partner) === 'rook') && after.board[me].has(partner) && attacks(after.board.get(move.to)!, move.to, SquareSet.empty()).has(first) && ['bishop', 'rook', 'queen'].includes(roleAt(after, partner)) && seenFrom(after, partner).has(first);
    return isBattery ? { kind: 'attacks', weight: value >= 3 ? 2.8 : 2.1, text: `attacks the ${nameAt(after, first)} together with the ${nameAt(after, partner)}`, square: first } : null;
  }
  return { kind: 'attacks', weight: value >= 9 ? 3 : value >= 3 ? 2.8 : 2.1, text: `${verb} the ${nameAt(after, first)}`, square: first };
};

const skewers: Rule = ({ before, after, move, isSafe, isCastling }) => {
  const found = isSafe && !isCastling ? skewerFrom(after, move.to) : null;
  if (!found || (seenFrom(before, move.from).has(found.front) && skewerFrom(withTurn(before, after.turn), move.from)?.behind === found.behind)) return null;
  return { kind: 'fork', weight: 3.5, text: found.text, square: found.behind };
};

/** The other side has to answer the check first, so what the piece attacks too is in danger. */
const checksAndHits: Rule = ({ before, after, move, me, opponent, isSafe }) => {
  if (!isSafe || !after.isCheck()) return null;
  const old = hanging(before, opponent);
  const free = withTurn(after, me);
  const [hit] = [...seenFrom(after, move.to).intersect(after.board[opponent]).diff(after.board.king)].filter((square) => !old.includes(square) && isEnPrise(free, square)).sort(byValue(after));
  if (hit === undefined) return null;
  return { kind: 'fork', weight: worthOf(roleAt(after, hit)) >= 3 ? 3.2 : 2.5, text: `gives check and attacks the ${nameAt(after, hit)}`, square: hit };
};

/** The name of a move that is checkmate, for the side to move. It tries every move, so it must not look at anything else. */
function findMate(pos: Chess): string | null {
  for (const [from, squares] of pos.allDests()) {
    for (const to of squares) {
      const isPromotion = pos.board.pawn.has(from) && (to < 8 || to >= 56);
      const move: NormalMove = { from, to, ...(isPromotion ? { promotion: 'queen' as const } : {}) };
      const next = pos.clone();
      next.play(move);
      if (next.isCheckmate()) return makeSan(pos, move);
    }
  }
  return null;
}

const threatensMate: Rule = ({ before, after, me, isSafe }) => {
  if (!isSafe || after.isCheck()) return null;
  const mate = findMate(withTurn(after, me));
  return mate && !findMate(before) ? { kind: 'mate threat', weight: 3.6, text: `threatens checkmate with ${mate}` } : null;
};

const pins: Rule = ({ before, after, move, opponent, isSafe, newTargets }) => {
  if (!isSafe) return null;
  for (const target of seenFrom(after, move.to).intersect(after.board[opponent]).diff(after.board.pawn).diff(after.board.king)) {
    // A bishop on the same line can take the bishop that pins it
    if (roleAt(after, target) === roleAt(after, move.to)) continue;
    const behind = pinnedTo(after, move.to, target);
    const isOld = behind !== undefined && pinnedTo(before, move.from, target) === behind;
    // Nobody chased the piece that pins, so the move has another reason
    if (isOld && attackersOf(before, move.from, opponent).length === 0) continue;
    if (isOld) return { kind: 'pins', weight: 2.2, text: `keeps the ${nameAt(after, target)} pinned to the ${roleAt(after, behind!)}`, square: target };
    if (behind !== undefined) return { kind: 'pins', weight: newTargets.includes(target) ? 3.1 : 2.6, text: `pins the ${nameAt(after, target)} to the ${roleAt(after, behind)}`, square: target };
  }
  return null;
};

const hitsPinned: Rule = ({ before, after, move, me, opponent, isSafe, newTargets }) => {
  if (!isSafe) return null;
  const fresh = seenFrom(after, move.to).intersect(after.board[opponent]).diff(after.board.pawn).diff(after.board.king).diff(seenFrom(before, move.from));
  const target = [...fresh].find((square) => !newTargets.includes(square) && [...after.board[me]].some((from) => from !== move.to && pinnedTo(after, from, square) !== undefined));
  return target === undefined ? null : { kind: 'hits pinned', weight: 2.7, text: `attacks the pinned ${nameAt(after, target)}`, square: target };
};

const saves: Rule = ({ before, after, move, me, role, captured, isCastling, newTargets: [target] }) => {
  if (isCastling || captured || role === 'pawn' || !hanging(before, me).includes(move.from) || hanging(after, me).includes(move.to)) return null;
  const isHit = target !== undefined && !after.isCheck() && worthOf(roleAt(after, target)) >= 3 && roleAt(after, target) !== role && seenFrom(after, move.to).has(target);
  return { kind: 'saves', weight: isHit ? 3.05 : 2.6, text: `moves the ${role} out of danger${isHit ? ` and attacks the ${nameAt(after, target)}` : ''}`, square: move.to };
};

const defends: Rule = ({ before, after, move, me, role, captured }) => {
  if (captured || after.isCheck()) return null;
  const still = hanging(after, me);
  const [saved] = hanging(before, me).filter((square) => square !== move.from && after.board[me].has(square) && !still.includes(square)).sort(byValue(after));
  if (saved === undefined) return null;
  const isBlocked = !seenFrom(after, move.to).has(saved) && attackersOf(before, saved, opposite(me)).some((from) => between(from, saved).has(move.to));
  // Ke2 steps off the f-file, but it does not protect the pawn on d4
  if (role === 'king' && !isBlocked && !seenFrom(after, move.to).has(saved) && attackersOf(after, saved, me).length <= attackersOf(before, saved, me).length) return null;
  // Moving in between protects a pawn, but such a move mostly has a better reason
  return { kind: 'defends', weight: worthOf(roleAt(after, saved)) >= 3 ? 2.9 : isBlocked ? 2 : 2.5, text: `${isBlocked ? 'blocks the attack on' : 'protects'} the ${nameAt(after, saved)}`, square: saved };
};

const develops: Rule = ({ before, move, me, role, isCastling }) => {
  if (isCastling) return { kind: 'castles', weight: 2.3, text: 'brings the king to safety' };
  const isFirstMove = isMinor(role) && rowFor(move.from, me) === 0 && rowFor(move.to, me) > 0;
  return isFirstMove && before.fullmoves <= LAST_OPENING_MOVE ? { kind: 'develops', weight: 1.9, text: `develops the ${role}` } : null;
};

const blocksCheck: Rule = ({ before, after, move, role, captured, opponent, isSafe }) => {
  if (!before.isCheck() || role === 'king' || captured || !isSafe) return null;
  const isTrade = role === 'queen' && seenFrom(after, move.to).intersects(after.board.pieces(opponent, 'queen'));
  return { kind: 'answers', weight: 2.1, text: `blocks the check${isTrade ? ' and offers a queen trade' : ''}` };
};

const offersQueens: Rule = ({ after, move, role, captured, opponent, isSafe }) =>
  role === 'queen' && !captured && isSafe && seenFrom(after, move.to).intersects(after.board.pieces(opponent, 'queen')) ? { kind: 'offers', weight: 2.1, text: 'offers a queen trade' } : null;

const offersTrade: Rule = ({ before, after, move, me, role, captured, opponent, isSafe, isCastling }) => {
  if (!['rook', 'bishop', 'knight'].includes(role) || captured || !isSafe || isCastling) return null;
  const fresh = seenFrom(after, move.to).diff(seenFrom(before, move.from));
  // A pinned knight cannot take, so there is no trade
  const isFree = (square: Square): boolean => ![...after.board[me]].some((from) => from !== move.to && pinnedTo(after, from, square) !== undefined);
  const isNew = [...fresh.intersect(after.board.pieces(opponent, role))].some(isFree);
  // A bishop likes to keep away from a knight
  const [bishop] = role === 'knight' ? fresh.intersect(after.board.pieces(opponent, 'bishop')) : [];
  if (bishop !== undefined && attackersOf(after, move.to, me).length > 0) return { kind: 'offers', weight: 2.15, text: `attacks the ${nameAt(after, bishop)}`, square: bishop };
  // A knight far up the board is worth a move
  const outpost = role === 'knight' && attackersOf(after, move.to, me).length > 0 ? [...fresh.intersect(after.board.pieces(opponent, 'knight'))].find((square) => rowFor(square, opponent) >= 4 && isFree(square)) : undefined;
  if (outpost !== undefined) return { kind: 'offers', weight: 1.85, text: `challenges the ${nameAt(after, outpost)}`, square: outpost };
  return isNew && attackersOf(after, move.to, me).length > 0 ? { kind: 'offers', weight: 1.35, text: `offers a ${role} trade` } : null;
};

const takesFile: Rule = ({ before, after, move, me, role, captured, isSafe, isCastling }) => {
  // A check or a capture has a better reason
  if (role !== 'rook' || isCastling || !isSafe || captured || after.isCheck() || squareFile(move.from) === squareFile(move.to)) return null;
  const pawns = after.board.pawn.intersect(fileSquares(squareFile(move.to)));
  if (pawns.intersects(after.board[me])) return null;
  // With three pawns left, an open file is nothing special
  if ([0, 1, 2, 3, 4, 5, 6, 7].filter((file) => after.board.pawn.isDisjoint(fileSquares(file))).length > 4) return null;
  // The rook already had an open file
  if (before.board.pawn.intersect(fileSquares(squareFile(move.from))).isEmpty()) return null;
  const isDouble = [...after.board.pieces(me, 'rook')].some((square) => square !== move.to && squareFile(square) === squareFile(move.to) && seenFrom(after, square).has(move.to));
  if (isDouble) return { kind: 'file', weight: 2.1, text: `doubles the rooks on the ${makeSquare(move.to)[0]}-file` };
  // The other rook has that file already
  if (before.board.pieces(me, 'rook').intersect(fileSquares(squareFile(move.to))).nonEmpty()) return null;
  return { kind: 'file', weight: pawns.isEmpty() ? 2.1 : 1.7, text: `takes the ${pawns.isEmpty() ? 'open' : 'half-open'} ${makeSquare(move.to)[0]}-file` };
};

/** A pawn that nobody protects there says more than the rank. */
const reachesSeventh: Rule = ({ move, after, me, role, captured, isSafe, newTargets: [target] }) =>
  role === 'rook' && !captured && isSafe && !after.isCheck() && rowFor(move.to, me) === 6 && rowFor(move.from, me) !== 6
    ? { kind: 'seventh', weight: target !== undefined && seenFrom(after, move.to).has(target) ? 2 : 2.2, text: `gets the rook to the ${me === 'white' ? 'seventh' : 'second'} rank` }
    : null;

const placesKnight: Rule = ({ after, move, me, role, captured, isSafe }) => {
  if (role !== 'knight' || !isSafe) return null;
  if (isStrongSquare(after, move.to, me)) return { kind: 'outpost', weight: 2.3, text: 'puts the knight on a strong square where no pawn can chase it' };
  const isCentral = squareFile(move.to) >= 2 && squareFile(move.to) <= 5 && [3, 4].includes(rowFor(move.to, me));
  const isActive = isCentral && !captured && rowFor(move.from, me) > 0;
  return isActive ? { kind: 'center', weight: 1.5, text: CENTER.includes(move.to) ? 'brings the knight to the centre' : 'brings the knight to an active square' } : null;
};

const passedPawn: Rule = ({ after, move, me, role, isSafe }) => {
  if (move.promotion) return { kind: 'passed', weight: 3, text: `gets a new ${move.promotion}`, square: move.to };
  if (role !== 'pawn' || !isSafe || !passedPawns(after, me).includes(move.to)) return null;
  // Taken en passant
  if (after.epSquare !== undefined && [...after.allDests().entries()].some(([from, dests]) => after.board.pawn.has(from) && dests.has(after.epSquare!))) return null;
  const text = squareFile(move.from) === squareFile(move.to) ? 'pushes the passed pawn' : `creates a passed pawn on ${makeSquare(move.to)}`;
  return { kind: 'passed', weight: 1.6 + rowFor(move.to, me) * 0.2, text, square: move.to };
};

/** a4 against the pawns on b5 and a6: when the pawn on a6 takes back, the rook behind it falls. */
function brokenGuard(after: Chess, from: Square, target: Square, me: Color): string | null {
  const mine = withTurn(after, me);
  const take = { from, to: target };
  if (after.isCheck() || !mine.isLegal(take)) return null;
  const taken = mine.clone();
  taken.play(take);
  const guards = attackersOf(taken, target, taken.turn);
  if (taken.isEnd() || guards.length !== 1 || roleAt(taken, guards[0]) !== 'pawn' || !taken.isLegal({ from: guards[0], to: target })) return null;
  const back = taken.clone();
  back.play({ from: guards[0], to: target });
  const fallen = [...back.board[taken.turn]].find((square) => ['queen', 'rook'].includes(roleAt(back, square)) && isEnPrise(back, square) && !isEnPrise(withTurn(taken, me), square));
  return fallen === undefined ? null : `attacks the pawn on ${makeSquare(target)}, and the pawn on ${makeSquare(guards[0])} cannot take back because the ${nameAt(back, fallen)} would fall`;
}

const pawnBreak: Rule = ({ after, move, me, opponent, role, captured }) => {
  if (role !== 'pawn' || captured) return null;
  const [piece] = [...pawnAttacks(me, move.to).intersect(after.board[opponent])].filter((square) => worthOf(roleAt(after, square)) >= 3 && roleAt(after, square) !== 'king');
  if (piece !== undefined && attackersOf(after, move.to, me).length > 0) return { kind: 'break', weight: 2.2, text: `attacks the ${nameAt(after, piece)}`, square: piece };
  const [hit] = pawnAttacks(me, move.to).intersect(after.board.pieces(opponent, 'pawn'));
  const broken = hit === undefined ? null : brokenGuard(after, move.to, hit, me);
  if (broken) return { kind: 'break', weight: 2.3, text: broken, square: hit };
  return hit === undefined ? null : { kind: 'break', weight: 1.8, text: `challenges the pawn on ${makeSquare(hit)}`, square: hit };
};

/** 14. f4 "makes it harder for Black to play e5", when that push would attack a piece. */
const hindersPush: Rule = ({ before, me, opponent, move: { to }, role, captured }) => {
  const passed = withTurn(before, opponent);
  if (role !== 'pawn' || captured || passed.isCheck()) return null;
  for (const square of pawnAttacks(me, to)) {
    const isPush = [...before.board.pieces(opponent, 'pawn')].some((pawn) => squareFile(pawn) === squareFile(square) && passed.isLegal({ from: pawn, to: square }));
    const isHit = [...pawnAttacks(opponent, square).intersect(before.board[me])].some((piece) => !['pawn', 'king'].includes(roleAt(before, piece)));
    if (isPush && isHit && !pawnAttacks(opponent, square).intersects(before.board.pieces(me, 'pawn'))) return { kind: 'hinders', weight: 1.65, text: `makes it harder for ${opponent === 'white' ? 'White' : 'Black'} to play ${makeSquare(square)}`, square };
  }
  return null;
};

/** h6 "gives the bishop on g6 the square h7", when a pawn could trap it. */
const givesFlight: Rule = ({ before, after, me, opponent, move: { from }, role, captured }) => {
  if (role !== 'pawn' || captured || after.isCheck()) return null;
  for (const bishop of before.board.pieces(me, 'bishop')) {
    if (!bishopAttacks(bishop, before.board.occupied).has(from)) continue;
    const isTrapped = (pos: Chess): boolean => {
      const turn = withTurn(pos, opponent);
      return !turn.isCheck() && [...pos.board.pieces(opponent, 'pawn')].some((pawn) => {
        const push = squareInFront(pawn, opponent);
        if (push === undefined || !pawnAttacks(opponent, push).has(bishop) || !turn.isLegal({ from: pawn, to: push })) return false;
        const pushed = playMove(turn, { from: pawn, to: push }).after;
        if (isEnPrise(pushed, push)) return false;
        return [...seenFrom(pushed, bishop).diff(pushed.board[me])].every((square) => attackersOf(pushed, square, opponent).length > 0 && !(pushed.board[opponent].has(square) && square !== push && roleAt(pushed, square) !== 'pawn'));
      });
    };
    // h3 keeps the bishop on f4 when a knight comes to h5
    const isHunted = (): boolean => {
      const turn = withTurn(before, opponent);
      const isHome = rowFor(from, me) === 1 && [0, 7].includes(squareFile(from)) && rowFor(bishop, me) >= 3;
      return isHome && !turn.isCheck() && attackersOf(after, from, opponent).length === 0 && [...before.board.pieces(opponent, 'knight')].some((knight) => [...seenFrom(before, knight).diff(before.board.occupied)].some((square) => knightAttacks(square).has(bishop) && attackersOf(before, square, me).length === 0 && turn.isLegal({ from: knight, to: square })));
    };
    if (isHunted()) return { kind: 'air', weight: 1.6, text: `gives the ${nameAt(before, bishop)} the square ${makeSquare(from)}`, square: bishop };
    if (isTrapped(before) && !isTrapped(after)) return { kind: 'air', weight: 2.4, text: `gives the ${nameAt(before, bishop)} the square ${makeSquare(from)}`, square: bishop };
  }
  return null;
};

const pawnSpace: Rule = ({ before, after, move, me, opponent, role, captured, isSafe }) => {
  if (role !== 'pawn' || captured) return null;
  if (CENTER.includes(move.to) && isSafe) return { kind: 'center', weight: 1.6, text: 'takes space in the centre' };
  const king = squareFile(after.board.kingOf(opponent)!);
  const isNearKing = king >= 5 && Math.abs(squareFile(move.to) - king) <= 1 && rowFor(move.to, me) >= 3;
  // Next to an own king that has left its first row, such a push mostly gives it air
  const own = after.board.kingOf(me)!;
  const isOwnKing = rowFor(own, me) > 0 && Math.abs(squareFile(move.to) - squareFile(own)) <= 1;
  // f4 protects the attacked pawn on e5
  const isSupport = [...pawnAttacks(me, move.to).intersect(after.board.pieces(me, 'pawn'))].some((square) => attackersOf(after, square, opponent).length > 0);
  return isNearKing && !isOwnKing && !isSupport && before.fullmoves > 10 && after.board.pieces(me, 'queen').nonEmpty() ? { kind: 'storm', weight: 1.6, text: `pushes a pawn towards the ${opponent} king` } : null;
};

const opensBishop: Rule = ({ before, after, move, me, isCastling }) => {
  if (isCastling) return null;
  const room = (pos: Chess, square: Square) => seenFrom(pos, square).diff(pos.board[me]).size();
  const freed = [...after.board.pieces(me, 'bishop')].find((square) => square !== move.to && room(after, square) - room(before, square) >= 3);
  return freed === undefined ? null : { kind: 'opens', weight: 1.4, text: `opens the way for the ${nameAt(after, freed)}`, square: freed };
};

const blocksPawn: Rule = ({ before, after, move, me, opponent, role, isSafe, captured, isCastling }) => {
  if (!isSafe) return null;
  const pawns = passedPawns(before, opponent);
  const blocked = pawns.find((pawn) => squareInFront(pawn, opponent) === move.to);
  if (blocked !== undefined) return { kind: 'blocks', weight: 2.3, text: `blocks the passed pawn on ${makeSquare(blocked)}`, square: blocked };
  if (captured || !['knight', 'bishop', 'rook'].includes(role) || isCastling || after.isCheck()) return null;
  // The pawn falls as soon as it goes on
  const covered = pawns.find((pawn) => {
    const front = squareInFront(pawn, opponent);
    return front !== undefined && rowFor(pawn, opponent) >= 3 && after.board[opponent].has(pawn) && !after.board.occupied.has(front) && seenFrom(after, move.to).has(front) && attackersOf(before, front, me).length === 0 && attackersOf(after, front, opponent).length === 0;
  });
  return covered === undefined ? null : { kind: 'blocks', weight: 1.7, text: `keeps the passed pawn on ${makeSquare(covered)} from moving on`, square: covered };
};

/** Qd3 in front of the pawn on d2, and the bishop on c1 has no way out. */
const blocksCentre: Rule = ({ before, after, move, opponent, isSafe, isCastling }) => {
  const pawn = [...after.board.pieces(opponent, 'pawn')].find((square) => squareInFront(square, opponent) === move.to);
  if (pawn === undefined || isCastling || !isSafe || rowFor(pawn, opponent) !== 1 || ![3, 4].includes(squareFile(pawn)) || before.fullmoves > LAST_OPENING_MOVE) return null;
  const shutIn = [...after.board.pieces(opponent, 'bishop')].find((square) => rowFor(square, opponent) === 0 && Math.abs(squareFile(square) - squareFile(pawn)) === 1 && seenFrom(after, square).diff(after.board[opponent]).isEmpty());
  return shutIn === undefined ? null : { kind: 'blocks', weight: 2.15, text: `blocks the pawn on ${makeSquare(pawn)}, so that the ${nameAt(after, shutIn)} cannot come out`, square: pawn };
};

/** Bb4 watches f8, when the way between the king and its rook is free. */
const barsCastling: Rule = ({ before, after, move, me, opponent, captured, isSafe, isCastling }) => {
  if (captured || !isSafe || isCastling || after.isCheck()) return null;
  const king = after.board.kingOf(opponent)!;
  for (const rook of after.castles.castlingRights.intersect(after.board[opponent])) {
    const isShort = rook > king;
    const path = isShort ? [king + 1, king + 2] : [king - 1, king - 2];
    if (between(king, rook).intersects(after.board.occupied) || path.some((square) => attackersOf(before, square, me).length > 0)) continue;
    if (path.some((square) => seenFrom(after, move.to).has(square))) return { kind: 'bars', weight: 2, text: `stops ${opponent === 'white' ? 'White' : 'Black'} from castling` };
  }
  return null;
};

const getsBehind: Rule = ({ before, after, move, me, opponent, role, isSafe, isCastling }) => {
  if (role !== 'rook' || !isSafe || isCastling || squareFile(move.from) === squareFile(move.to)) return null;
  const isBehind = (side: Color) => (pawn: Square) => rowFor(pawn, side) >= 3 && rowFor(move.to, side) < rowFor(pawn, side) && seenFrom(after, move.to).has(pawn);
  const own = passedPawns(before, me).find(isBehind(me));
  if (own !== undefined) return { kind: 'behind', weight: 2.2, text: `puts the rook behind its own passed pawn on ${makeSquare(own)}`, square: own };
  const other = passedPawns(before, opponent).find(isBehind(opponent));
  return other === undefined ? null : { kind: 'behind', weight: 2, text: `puts the rook behind the passed pawn on ${makeSquare(other)}`, square: other };
};

const pressure: Rule = ({ before, after, move, me, opponent, role, isSafe, isCastling, newTargets }) => {
  if (role === 'pawn' || role === 'king' || isCastling || !isSafe) return null;
  const fresh = [...seenFrom(after, move.to).diff(seenFrom(before, move.from)).intersect(after.board.pieces(opponent, 'pawn'))].filter((square) => !newTargets.includes(square));
  const nearKing = kingAttacks(after.board.kingOf(opponent)!);
  const aimed = fresh.find((square) => nearKing.has(square) && attackersOf(after, square, me).length >= 2);
  if (aimed !== undefined) return { kind: 'aims', weight: 2, text: `adds pressure on ${makeSquare(aimed)}, next to the king`, square: aimed };
  // A check is played for the check
  if (after.isCheck()) return null;
  const weak = [...isolatedPawns(after, opponent), ...backwardPawns(after, opponent)].find((square) => fresh.includes(square) && attackersOf(after, square, me).length >= attackersOf(after, square, opponent).length);
  return weak === undefined ? null : { kind: 'weak pawn', weight: 1.6, text: `puts pressure on the weak pawn on ${makeSquare(weak)}`, square: weak };
};

const kingMoves: Rule = ({ before, after, move, me, opponent, role, captured, isCastling }) => {
  const pieces = before.board.occupied.diff(before.board.pawn).diff(before.board.king).size();
  const isEndgame = pieces <= 6;
  // With queens on the board, the king is not safe in the centre
  const isQuiet = pieces <= 2 || before.board.pieces(opponent, 'queen').isEmpty();
  const toCenter = (square: Square) => Math.max(Math.abs(squareFile(square) - 3.5), Math.abs(squareRank(square) - 3.5));
  if (role === 'king' && !isCastling && isEndgame && isQuiet && !before.isCheck() && toCenter(move.to) < toCenter(move.from)) {
    const steps = (square: Square, pawn: Square) => Math.max(Math.abs(squareFile(square) - squareFile(pawn)), Math.abs(squareRank(square) - squareRank(pawn)));
    const pawn = passedPawns(after, opponent).find((square) => steps(move.to, square) < steps(move.from, square));
    if (pawn !== undefined) return { kind: 'king walk', weight: 1.7, text: `brings the king closer to the passed pawn on ${makeSquare(pawn)}` };
    return { kind: 'king walk', weight: 1.7, text: 'brings the king towards the centre' };
  }
  const king = after.board.kingOf(me)!;
  // A king that can step up already has room
  const hasRoom = [...kingAttacks(king).diff(before.board[me])].some((square) => rowFor(square, me) === 1 && attackersOf(before, square, opponent).length === 0);
  const givesAir = role === 'pawn' && Math.abs(move.to - move.from) === 8 && !hasRoom && !captured && !isEndgame && rowFor(king, me) === 0 && kingAttacks(king).has(move.from) && ![3, 4].includes(squareFile(king)) && ![2, 5].includes(squareFile(move.from)) && attackersOf(after, move.from, opponent).length === 0;
  // Without an open way for a rook or a queen, nothing threatens the first row
  const heavy = after.board[opponent].intersect(after.board.rook.union(after.board.queen));
  const isOpen = [0, 1, 2, 3, 4, 5, 6, 7].some((file) => !after.board.pawn.intersects(fileSquares(file)) || !after.board.pieces(opponent, 'pawn').intersects(fileSquares(file)) && heavy.intersects(fileSquares(file)));
  return givesAir && heavy.nonEmpty() && isOpen ? { kind: 'air', weight: 1.2, text: 'gives the king room to move' } : null;
};

/** Kh8 "frees the bishop on g7 from the pin", when it stood between its king and a rook. */
const unpins: Rule = ({ before, after, me, opponent, role, isCastling }) => {
  if (role !== 'king' || before.isCheck()) return null;
  const isPinned = (pos: Chess, square: Square): boolean => {
    const king = pos.board.kingOf(me)!;
    return [...pos.board[opponent]].some((from) => ['bishop', 'rook', 'queen'].includes(roleAt(pos, from)) && attacks(pos.board.get(from)!, from, SquareSet.empty()).has(king) && between(from, king).has(square) && between(from, king).intersect(pos.board.occupied).size() === 1);
  };
  const freed = [...before.board[me]].find((square) => !['king', 'pawn'].includes(roleAt(before, square)) && after.board[me].has(square) && isPinned(before, square) && !isPinned(after, square));
  if (freed !== undefined && isCastling) return { kind: 'castles', weight: 2.55, text: `brings the king to safety and frees the ${nameAt(before, freed)} from the pin`, square: freed };
  return freed === undefined ? null : { kind: 'unpins', weight: 2.3, text: `frees the ${nameAt(before, freed)} from the pin`, square: freed };
};

const RULES = [unpins, captures, sacrifices, threatensMate, skewers, targets, checksAndHits, pins, hitsPinned, saves, defends, develops, blocksCheck, offersQueens, offersTrade, takesFile, reachesSeventh, placesKnight, passedPawn, pawnBreak, givesFlight, hindersPush, pawnSpace, opensBishop, blocksPawn, blocksCentre, barsCastling, getsBehind, pressure, kingMoves];

function apply(rules: Rule[], pos: Chess, move: NormalMove): Purpose[] {
  if (!pos.board.has(move.from)) return [];
  const played = playMove(pos, move);
  if (played.after.isEnd()) return [];
  return rules.flatMap((rule) => rule(played) ?? []).sort((a, b) => b.weight - a.weight);
}

/** What the move does, the most important purpose first. */
export const purposesOf = (pos: Chess, move: NormalMove): Purpose[] => apply(RULES, pos, move);

const leavesPiece: Rule = ({ before, after, captured, move, me, role }) => {
  const old = hanging(before, me);
  const [left] = hanging(after, me).filter((square) => (square !== move.to || (role === 'pawn' && !captured && squareFile(move.from) === squareFile(move.to))) && !old.includes(square)).sort(byValue(after));
  return left === undefined ? null : { kind: 'leaves', weight: 2.8, text: `leaves the ${nameAt(after, left)} without enough protection`, square: left };
};

const blocksOwnBishop: Rule = ({ before, after, move, me }) => {
  const room = (pos: Chess, square: Square) => seenFrom(pos, square).diff(pos.board[me]).size();
  const blocked = [...after.board.pieces(me, 'bishop')].find((square) => square !== move.to && rowFor(square, me) === 0 && room(after, square) <= 2 && room(before, square) - room(after, square) >= 2);
  return blocked === undefined ? null : { kind: 'blocks own', weight: 2, text: `blocks the ${nameAt(after, blocked)}`, square: blocked };
};

const weakensKing: Rule = ({ before, after, move, me, opponent, role }) => {
  if (after.board.pieces(opponent, 'queen').isEmpty()) return null;
  const canCastle = [...before.castles.castlingRights].some((square) => before.board[me].has(square));
  if (role === 'king') return canCastle && !before.isCheck() ? { kind: 'own king', weight: 2.4, text: 'gives up the right to castle' } : null;
  const king = before.board.kingOf(me)!;
  const file = squareFile(king);
  const isShield = role === 'pawn' && rowFor(move.from, me) <= 2 && rowFor(king, me) <= 1 && (file >= 5 || file <= 2) && Math.abs(squareFile(move.from) - file) <= 1;
  const isWeaker = kingShield(after, me).length < kingShield(before, me).length || squareFile(move.from) === 5 || rowFor(move.to, me) >= 3;
  return isShield && isWeaker ? { kind: 'own king', weight: 2.1, text: 'weakens the pawns in front of its own king' } : null;
};

const weakensPawns: Rule = ({ before, after, move, me, role, captured }) => {
  const onFile = (pos: Chess): number => pos.board.pieces(me, 'pawn').intersect(fileSquares(squareFile(move.to))).size();
  if (role === 'pawn' && captured && onFile(after) > 1 && onFile(after) > onFile(before)) return { kind: 'own pawns', weight: 1.9, text: `leaves doubled pawns on the ${makeSquare(move.to)[0]}-file`, square: move.to };
  const isNew = (find: typeof isolatedPawns) => find(after, me).find((square) => !find(before, me).includes(square));
  const isolated = isNew(isolatedPawns);
  if (isolated !== undefined) return { kind: 'own pawns', weight: 1.8, text: `leaves an isolated pawn on ${makeSquare(isolated)}`, square: isolated };
  const backward = isNew(backwardPawns);
  return backward === undefined ? null : { kind: 'own pawns', weight: 1.7, text: `leaves a weak pawn on ${makeSquare(backward)}`, square: backward };
};

/** 6... c4 passes the pawn on d4, and White's centre is safe. */
const releasesCentre: Rule = ({ before, after, move, me, opponent, role, captured }) => {
  if (role !== 'pawn' || captured) return null;
  const hits = (pos: Chess, from: Square): SquareSet => pawnAttacks(me, from).intersect(pos.board.pieces(opponent, 'pawn'));
  const [left] = [...hits(before, move.from)].filter((square) => CENTER.includes(square));
  return left === undefined || hits(after, move.to).nonEmpty() ? null : { kind: 'own pawns', weight: 2.1, text: `takes the pressure off the pawn on ${makeSquare(left)}`, square: left };
};

/** Bxf6 with the pair of bishops on the other side only. */
const givesBishop: Rule = ({ after, me, opponent, role, captured, move }) => {
  if (role !== 'bishop' || captured !== 'knight' || attackersOf(after, move.to, opponent).length === 0) return null;
  return after.board.pieces(opponent, 'bishop').size() === 2 && after.board.pieces(me, 'bishop').size() === 2 ? { kind: 'own bishops', weight: 1.9, text: 'gives up the pair of bishops' } : null;
};

const misplaces: Rule = ({ move, me, role, captured }) => {
  if (role === 'knight' && !captured && [0, 7].includes(squareFile(move.to))) return { kind: 'misplaces', weight: 1.8, text: 'puts the knight on the edge of the board' };
  return isMinor(role) && rowFor(move.to, me) === 0 && rowFor(move.from, me) > 0 ? { kind: 'misplaces', weight: 1.7, text: `moves the ${role} back to the first row` } : null;
};

const isSlow: Rule = ({ before, move, me, opponent, role, captured }) => {
  const atHome = piecesAtHome(before, me).length;
  const isSidePawn = role === 'pawn' && [0, 1, 6, 7].includes(squareFile(move.to));
  const isSecondMove = isMinor(role) && rowFor(move.from, me) > 0;
  if (captured || before.fullmoves > 12 || !(role === 'queen' || isSidePawn || isSecondMove)) return null;
  // The first row of the queen is where she starts
  const isAgain = isSecondMove || (role === 'queen' && rowFor(move.from, me) > 0);
  const isKingLeft = before.castles.castlingRights.intersects(before.board[me]);
  const left = atHome >= 2 ? `${atHome} minor pieces are still at home` : atHome === 1 && isKingLeft ? 'a minor piece and the king are still at home' : null;
  if (left && isAgain && !attackersOf(before, move.from, opponent).length) return { kind: 'slow', weight: atHome >= 2 ? 1.9 : 1.75, text: `moves the ${role === 'queen' ? '' : 'same '}${role} again while ${left}` };
  if (atHome < 2) return null;
  return { kind: 'slow', weight: 1.9, text: `does not help development while ${atHome} minor pieces are still at home` };
};

/** f6 stands on the best square of the knight on g8. */
const takesKnightSquare: Rule = ({ before, move, me, role, captured }) => {
  const home = me === 'white' ? 6 : 62;
  const isKnightLeft = before.board.pieces(me, 'knight').has(home);
  if (role !== 'pawn' || captured || before.fullmoves > 12 || !isKnightLeft || squareFile(move.to) !== 5 || rowFor(move.to, me) !== 2) return null;
  return { kind: 'blocks own', weight: 1.9, text: `takes the square ${makeSquare(move.to)} away from its own knight on ${makeSquare(home)}` };
};

/** The side with less material wants to keep the queens. */
const tradesBehind: Rule = ({ before, after, move, me, opponent, role, captured }) => {
  if (role !== 'queen' || captured !== 'queen' || balance(before, me) >= 0 || balance(after, me) - 9 >= 0 || attackersOf(after, move.to, opponent).length === 0) return null;
  return { kind: 'helps', weight: 2.1, text: `trades queens, which helps ${opponent === 'white' ? 'White' : 'Black'}, who has more material` };
};

/** What the move spoils for its own side, the most important first. */
export const damageOf = (pos: Chess, move: NormalMove): Purpose[] =>
  makeSan(pos, move).startsWith('O-O') ? [] : apply([leavesPiece, blocksOwnBishop, weakensKing, releasesCentre, weakensPawns, givesBishop, misplaces, isSlow, takesKnightSquare, tradesBehind], pos, move);
