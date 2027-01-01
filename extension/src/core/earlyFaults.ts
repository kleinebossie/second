/** What a move does wrong by the rules of thumb of the opening, and a piece that stands in the way of its own pawn. These need the lines of Stockfish too. */

import { between, pawnAttacks } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import type { Color, NormalMove, Square } from 'chessops/types';
import { makeSquare, opposite, squareFile } from 'chessops/util';
import { capturedRole, followLine, isEnPrise } from './claimBoard.js';
import { nameAt, type Purpose, roleAt, seenFrom } from './movePurpose.js';
import { rowFor, squareInFront } from './pawnFeatures.js';

const LAST_MOVE = 14;
const nameOf = (side: Color): string => (side === 'white' ? 'White' : 'Black');
const play = (pos: Chess, move: NormalMove): Chess => {
  const next = pos.clone();
  next.play(move);
  return next;
};

export interface Lines {
  start: Chess;
  played: NormalMove;
  best: NormalMove;
  /** Starts with the better move. */
  bestLine: string[];
  next: Chess;
  /** Starts with the reply to the played move. */
  replyLine: string[];
}

/** The best line from a position, and if it is about as good for the player as the better move. */
export type Look = (pos: Chess) => Promise<{ moves: string[]; isGood: boolean } | null>;

/** The pieces that still stand between the king and the nearest rook. None for a king that has castled, null when it never can. */
function stepsToCastle(pos: Chess, side: Color): number | null {
  const king = pos.board.kingOf(side)!;
  const rooks = [...pos.castles.castlingRights.intersect(pos.board[side])];
  if (!rooks.length) return rowFor(king, side) === 0 && ![3, 4].includes(squareFile(king)) ? -1 : null;
  return Math.min(...rooks.map((rook) => between(king, rook).intersect(pos.board.occupied).size()));
}

const castlesAt = (pos: Chess, uciMoves: string[], side: Color): number => {
  const { all, moves } = followLine(pos, uciMoves);
  return moves.findIndex(({ from, to }, i) => all[i].turn === side && roleAt(all[i], from) === 'king' && (all[i].board[side].has(to) || Math.abs(to - from) === 2));
};

/** Nb5 blocks the pawn on b4: after a5, it cannot go on to b5 any more, and it falls. */
async function blocksPush({ start, played, best, next, replyLine }: Lines, look: Look): Promise<Purpose | null> {
  const me = start.turn;
  const pawn = [...next.board.pieces(me, 'pawn')].find((square) => squareInFront(square, me) === played.to);
  if (pawn === undefined || roleAt(start, played.from) === 'pawn' || capturedRole(start, played)) return null;
  const { all, moves } = followLine(next, replyLine.slice(0, 7));
  const usual = play(start, best);
  const isPawnAt = (i: number): boolean => all[i].board.pieces(me, 'pawn').has(pawn);
  const fall = moves.findIndex(({ to }, i) => i % 2 === 0 && to === pawn && isPawnAt(i));
  // The attack may come one move later: 9... Qe7 10. Ne2 a5
  for (let i = 0; i < Math.min(fall, 3); i += 2) {
    const hit = moves[i];
    const isHit = seenFrom(all[i + 1], hit.to).has(pawn) && !seenFrom(all[i], hit.from).has(pawn);
    // A pawn that can take a piece does not have to move on
    if (!isHit || capturedRole(all[i], hit) || !all[i + 1].board[me].has(played.to) || (roleAt(all[i], hit.from) !== 'pawn' && pawnAttacks(me, pawn).has(hit.to)) || !usual.isLegal(hit)) continue;
    const answered = play(usual, hit);
    const push = { from: pawn, to: played.to };
    if (!answered.isLegal(push)) continue;
    const pushed = play(answered, push);
    if (isEnPrise(pushed, played.to) || !(await look(pushed))?.isGood) continue;
    return { kind: 'blocks own', weight: 2.6, text: `blocks the pawn on ${makeSquare(pawn)}, so ${nameOf(me)} cannot answer ${makeSan(all[i], hit)} with ${makeSquare(played.to)}`, square: pawn };
  }
  return null;
}

/** Be2 stands between the queen and h5: after d4 Bxh3, Qh5+ wins the bishop back, and after Be2 Bxh3 White cannot play it. */
async function blocksAnswer({ start, played, best, next, replyLine }: Lines, look: Look): Promise<Purpose | null> {
  const me = start.turn;
  const [reply] = followLine(next, replyLine.slice(0, 1)).moves;
  const usual = play(start, best);
  if (!reply || !usual.isLegal(reply) || capturedRole(next, reply) !== capturedRole(usual, reply) || roleAt(usual, reply.from) !== roleAt(next, reply.from)) return null;
  const better = play(usual, reply);
  const found = better.isEnd() ? null : await look(better);
  const { all, moves } = followLine(better, found?.moves.slice(0, 3) ?? []);
  const [answer] = moves;
  // An answer with the piece that made the better move is another story
  if (!found?.isGood || !answer || answer.from === best.to || answer.from === played.from || !start.board[me].has(answer.from)) return null;
  const isInTheWay = between(answer.from, answer.to).has(played.to) || answer.to === played.to;
  // Only an answer that wins the piece back is worth telling: a check or another capture first, and then the piece
  const isSharp = all[1]?.isCheck() || capturedRole(better, answer) !== undefined;
  const isBack = capturedRole(next, reply) !== undefined && answer.to !== reply.to && moves[2]?.to === reply.to;
  if (!isInTheWay || !isSharp || !isBack || play(next, reply).isLegal(answer)) return null;
  return { kind: 'blocks own', weight: 2.7, text: `blocks the ${nameAt(start, answer.from)}, so ${nameOf(me)} cannot answer ${makeSan(next, reply)} with ${makeSan(better, answer)}, which would win the ${roleAt(next, reply.from)} back`, square: answer.from };
}

const isCentral = (square: Square): boolean => [3, 4].includes(squareFile(square));

/** A pawn move in the centre that leads to a trade there at once. */
function opensCentre(pos: Chess, move: NormalMove, answer: NormalMove | undefined): boolean {
  if (roleAt(pos, move.from) !== 'pawn' || !isCentral(move.to)) return false;
  if (capturedRole(pos, move)) return capturedRole(pos, move) === 'pawn';
  const other = opposite(pos.turn);
  const isContact = [...pawnAttacks(pos.turn, move.to).intersect(pos.board.pieces(other, 'pawn'))].some(isCentral);
  return isContact && answer?.to === move.to && roleAt(play(pos, move), answer.from) === 'pawn';
}

/** The side whose king is safe first wants an open centre, and the other side does not. */
function opensTooEarly({ start, played, best, next, replyLine }: Lines): Purpose | null {
  const me = start.turn;
  const [mine, other] = [stepsToCastle(start, me), stepsToCastle(start, next.turn)];
  const [reply, answer] = followLine(next, replyLine.slice(0, 2)).moves;
  if (mine === null || mine < 0 || other === null || other >= mine || start.board.queen.size() < 2 || start.isCheck()) return null;
  if (!opensCentre(start, played, reply) || (roleAt(start, best.from) === 'pawn' && isCentral(best.to)) || (answer && castlesAt(next, replyLine.slice(0, 2), me) >= 0)) return null;
  // Without queens, the king is not in danger
  const end = followLine(next, replyLine.slice(0, 5)).all.at(-1)!;
  if (end.board.queen.size() < 2) return null;
  return { kind: 'slow', weight: 2, text: `opens the centre before ${nameOf(me)} has castled` };
}

/** g4 before O-O or O-O-O. */
function stormsTooEarly({ start, played, bestLine, next, replyLine }: Lines): Purpose | null {
  const me = start.turn;
  const mine = stepsToCastle(start, me);
  const king = squareFile(next.board.kingOf(next.turn)!);
  const isWing = stepsToCastle(start, next.turn) === -1 && Math.abs(squareFile(played.to) - king) <= 1 && !isCentral(played.to);
  if (roleAt(start, played.from) !== 'pawn' || capturedRole(start, played) || rowFor(played.to, me) < 3 || !isWing || mine === null || mine < 0) return null;
  const usual = castlesAt(start, bestLine.slice(0, 3), me);
  const now = castlesAt(next, replyLine.slice(0, 2), me);
  return usual < 0 || now >= 0 ? null : { kind: 'slow', weight: 2, text: `pushes a pawn towards the ${next.turn} king before its own king has castled` };
}

/** dxc5 Nxc5: the pawn leaves the centre, and a piece of the other side comes to a good square. */
function givesCentre({ start, played, best, next, replyLine }: Lines): Purpose | null {
  const [reply] = followLine(next, replyLine.slice(0, 1)).moves;
  if (!reply || reply.to !== played.to || roleAt(start, played.from) !== 'pawn' || !isCentral(played.from) || isCentral(played.to) || capturedRole(start, played) !== 'pawn') return null;
  const role = roleAt(next, reply.from);
  if ((role !== 'knight' && role !== 'bishop') || best.to === played.to || rowFor(played.from, start.turn) < 3) return null;
  return { kind: 'own pawns', weight: 2.2, text: `trades the centre pawn on ${makeSquare(played.from)} and helps the ${next.turn === 'white' ? 'white' : 'black'} ${role} to a good square with ${makeSan(next, reply)}` };
}

/** d5, and after c6 and cxd5 no pawn protects it any more. */
function pushesTooFar({ start, played, best, next, replyLine }: Lines): Purpose | null {
  const me = start.turn;
  if (roleAt(start, played.from) !== 'pawn' || capturedRole(start, played) || !isCentral(played.to) || rowFor(played.to, me) !== 4 || (roleAt(start, best.from) === 'pawn' && isCentral(best.to))) return null;
  const { all, moves } = followLine(next, replyLine.slice(0, 9));
  const hit = moves.findIndex((move, i) => i % 2 === 0 && i < 5 && roleAt(all[i], move.from) === 'pawn' && pawnAttacks(next.turn, move.to).has(played.to) && !capturedRole(all[i], move));
  const take = moves.findIndex((move, i) => i > hit && i % 2 === 0 && move.to === played.to && roleAt(all[i], move.from) === 'pawn');
  if (hit < 0 || take < 0) return null;
  const end = all.at(-1)!;
  const isAlone = end.board.pieces(me, 'pawn').has(played.to) ? pawnAttacks(opposite(me), played.to).intersect(end.board.pieces(me, 'pawn')).isEmpty() : true;
  return isAlone ? { kind: 'own pawns', weight: 2.1, text: `moves the centre pawn too early, and ${nameOf(next.turn)} can attack it with ${makeSan(all[hit], moves[hit])}` } : null;
}

export async function findFaults(lines: Lines, look: Look): Promise<Purpose[]> {
  const early = lines.start.fullmoves <= LAST_MOVE ? [opensTooEarly(lines), stormsTooEarly(lines), givesCentre(lines), pushesTooFar(lines)] : [];
  return [await blocksPush(lines, look), await blocksAnswer(lines, look), ...early].filter((fault): fault is Purpose => fault !== null);
}

/** "g5 attacks the bishop on h4 and takes space on the kingside": the piece has to go, and the own king lives somewhere else. */
export function takesWing(start: Chess, best: NormalMove, bestLine: string[], target: Square | undefined): string {
  const me = start.turn;
  const { all, moves } = followLine(start, bestLine.slice(0, 8));
  const file = squareFile(best.to);
  const isKingSide = file >= 6;
  const isPiece = target !== undefined && ['knight', 'bishop'].includes(start.board.getRole(target) ?? '');
  if (roleAt(start, best.from) !== 'pawn' || capturedRole(start, best) || rowFor(best.to, me) < 3 || (file > 1 && file < 6) || !isPiece || moves[1]?.from !== target || capturedRole(all[1], moves[1])) return '';
  const end = all.at(-1)!;
  const king = squareFile(end.board.kingOf(me)!);
  const isAway = isKingSide ? king <= 4 : king >= 3;
  return isAway && end.board[me].has(best.to) && start.board.queen.size() === 2 ? ` and takes space on the ${isKingSide ? 'kingside' : 'queenside'}` : '';
}
