/** The concrete reason why a move is a mistake: a mate or lost material, read from the lines of Stockfish. */

import { kingAttacks } from 'chessops/attacks';
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { type Color, isNormal, type NormalMove, type Square } from 'chessops/types';
import { opposite, parseUci, squareRank } from 'chessops/util';
import type { EngineEval, EngineScore } from '../types.js';
import { balance, capturedRole, followLine, isEnPrise, type Line } from './claimBoard.js';
import { formatLine, type GamePly } from './gameReview.js';

export interface MoveReason {
  kind: 'allows mate' | 'misses mate' | 'draw' | 'loses' | 'misses' | 'threat' | 'ignores' | 'lets' | 'spoils' | 'better';
  /** Follows the name of the move: "loses a rook", "misses mate in 2". */
  text: string;
  /** What the better move does instead: "Bd4 blocks the passed pawn on d5". */
  instead?: string;
  /** What the played move spoils, next to a small thing that the better move does. */
  also?: string;
  /** True but small: a sentence should not call it the cause. */
  isMinor?: boolean;
  /** What the reply or the better move does: "attacks the rook on d4". */
  deed?: string;
  /** All moves until the loss, when `line` leaves out the ones that only swap pieces. */
  proof?: string;
  /** The moves that show it. After "misses" they start with the better move. */
  line: string;
}

const ROLES = ['queen', 'rook', 'bishop', 'knight', 'pawn'] as const;
type Piece = (typeof ROLES)[number];
/** A check or two can come before the capture that takes a piece back. */
const TAKE_BACK_PLIES = 4;
const COUNTS = ['', 'a', 'two', 'three', 'four'];

export function readFen(fen: string): Chess | null {
  return parseFen(fen).unwrap((setup) => Chess.fromSetup(setup).unwrap((p) => p, () => null), () => null);
}

/** Moves until `side` mates, negative when it gets mated, 0 without a forced mate. */
export function mateFor(scores: EngineEval, side: Color): number {
  const score = scores.pvs[0]?.score;
  if (score?.type !== 'mate') return 0;
  return side === 'white' ? score.value : -score.value;
}

function formatPlies(start: string, line: Line, plies: number): string {
  return formatLine(start, line.moves.slice(0, plies).map((move, i) => makeSan(line.all[i], move)));
}

interface Outcome {
  /** Points that the side wins (or loses, below 0) at the end of the line. */
  gain: number;
  /** Plies until most of that has happened. */
  plies: number;
  /** The loser leaves a pawn that it could take back. Such a pawn often comes back later. */
  isUnsettled: boolean;
}

/** True when the other side leaves a piece that captured, although it could take it. */
const canTakeBack = (line: Line, plies: number, winner: Color): boolean =>
  line.moves.slice(0, plies).some((move, i) => {
    const pos = line.all[i];
    const isTaken = line.moves[i + 1]?.to === move.to;
    return pos.turn === winner && capturedRole(pos, move) !== undefined && !isTaken && isEnPrise(line.all[i + 1], move.to);
  });

/** Where the piece that took at `ply` is taken itself, without having moved. -1 when it is not. */
function takenBackAt({ moves }: Line, ply: number): number {
  const { to } = moves[ply];
  const next = moves.findIndex((move, i) => i > ply && (move.to === to || move.from === to));
  return next >= 0 && moves[next].to === to ? next : -1;
}

/** Null when the line stops in the middle of an exchange. */
export function outcomeOf(line: Line, had: number, side: Color): Outcome | null {
  // After a single capture, the piece that took can still be taken
  if (line.moves.length === 1 && isEnPrise(line.all[1], line.moves[0].to)) return null;
  const gains = line.quiet.map((pos) => balance(pos, side) - had);
  const gain = gains.at(-1);
  if (gain === undefined) return null;
  // The line can go on for a while after the exchange that matters. A piece that comes back later does not count as lost.
  const size = Math.abs(gain);
  const sizes = gains.map((x) => x * Math.sign(gain));
  let i = gains.length - 1;
  for (let j = i; j >= 0 && sizes[j] >= size * 0.6; j--) if (sizes[j] <= Math.max(size + 1, size * 1.25)) i = j;
  // The price of a queen is what was given for her, not what happens next
  const queen = line.moves.findIndex((move, ply) => line.all[ply].turn === (gain > 0 ? side : opposite(side)) && capturedRole(line.all[ply], move) === 'queen');
  const back = queen < 0 ? -1 : takenBackAt(line, queen);
  const paid = queen < 0 ? -1 : line.quiet.findIndex((pos, at) => line.all.indexOf(pos) > Math.max(queen, back) && sizes[at] >= size);
  if (paid >= 0 && paid < i && line.all.indexOf(line.quiet[i]) <= MAX_PLIES) i = paid;
  const plies = line.all.indexOf(line.quiet[i]);
  return { gain, plies, isUnsettled: size < 2 && canTakeBack(line, plies, gain > 0 ? side : opposite(side)) };
}

/** Win chance of a position where nobody is really better. */
const FAIR_CHANCE = 42;

/** Two moves are about as good when they differ less than this in win chance. */
export const AS_GOOD = 3;

/** Nobody follows a longer line. */
const MAX_PLIES = 8;

/** Little material at the end of a long line says little: the other side can have a better way by then. */
export function isConvincing({ gain, plies, isUnsettled }: Outcome): boolean {
  const size = Math.abs(gain);
  return plies > 0 && plies <= (size < 2 ? 4 : size < 5 ? 6 : MAX_PLIES) && !isUnsettled;
}

/** The gain, or 0 when the line does not settle it. What the played move took itself (0 plies) is settled. */
const settledGain = (outcome: Outcome): number => (outcome.plies === 0 || isConvincing(outcome) ? outcome.gain : 0);

/** What `side` wins (above 0) and loses on the board during a line, and the new pieces of its own minus those of the other side. */
export function changes(line: Pick<Line, 'all' | 'moves'>, plies: number, side: Color): { pieces: Map<Piece, number>; promotions: number } {
  const pieces = new Map<Piece, number>(ROLES.map((role) => [role, 0]));
  const promoted = new Map<Square, Color>();
  for (const [i, move] of line.moves.slice(0, plies).entries()) {
    const pos = line.all[i];
    const captured = capturedRole(pos, move);
    if (captured && captured !== 'king') {
      // Taking a new queen only takes back the pawn that it was
      const role = promoted.delete(move.to) ? 'pawn' : captured;
      pieces.set(role, pieces.get(role)! + (pos.turn === side ? 1 : -1));
    }
    if (move.promotion || promoted.has(move.from)) promoted.set(move.to, pos.turn);
    promoted.delete(move.from);
  }
  // A bishop for a knight is an even trade
  const [bishop, knight] = [pieces.get('bishop')!, pieces.get('knight')!];
  if (bishop * knight < 0) {
    const even = Math.sign(bishop) * Math.min(Math.abs(bishop), Math.abs(knight));
    pieces.set('bishop', bishop - even).set('knight', knight + even);
  }
  const promotions = [...promoted.values()].reduce((sum, color) => sum + (color === side ? 1 : -1), 0);
  return { pieces, promotions };
}

function namePieces(pieces: [Piece, number][]): string | null {
  const names = pieces.map(([role, n]) => {
    if (n > 4) return null;
    if (role === 'queen' && n === 1) return 'the queen';
    return `${COUNTS[n]} ${role}${n > 1 ? 's' : ''}`;
  });
  return names.length > 2 || names.includes(null) ? null : names.join(' and ');
}

/** "a rook", "the exchange", "a knight for two pawns", or "material" for anything that needs more words. */
export function nameLoss(change: Map<Piece, number>): string {
  const lost = [...change].filter(([, n]) => n < 0).map(([role, n]): [Piece, number] => [role, -n]);
  const won = [...change].filter(([, n]) => n > 0);
  const isExchange =
    lost[0]?.[0] === 'rook' && lost[0][1] === 1 && won.length === 1 && won[0][1] === 1 && ['bishop', 'knight'].includes(won[0][0]);
  if (isExchange) {
    const rest = namePieces(lost.slice(1));
    return rest ? `the exchange and ${rest}` : 'the exchange';
  }
  const lostName = namePieces(lost);
  const wonName = namePieces(won);
  if (!lostName || wonName === null || (wonName && lost.length + won.length > 2 && lostName !== 'the queen')) {
    // Next to a piece, the pawns only make the sentence longer
    const hasPawns = change.get('pawn') !== undefined && change.get('pawn') !== 0;
    return hasPawns && lost[0] && lost[0][0] !== 'pawn' ? nameLoss(new Map([...change].filter(([role]) => role !== 'pawn'))) : 'material';
  }
  return wonName ? `${lostName} for ${wonName}` : lostName;
}

export const negate = (change: Map<Piece, number>) => new Map([...change].map(([role, n]) => [role, -n]));

/** A rook or queen gives mate on the king's own back rank, and only its own pieces stand on the squares in front of it. */
function isBackRankMate({ all }: Line): boolean {
  const end = all[all.length - 1];
  if (!end.isCheckmate()) return false;
  const king = end.board.kingOf(end.turn)!;
  const row = squareRank(king);
  const attackers = [...end.ctx().checkers];
  if (row !== (end.turn === 'white' ? 0 : 7) || attackers.length !== 1 || squareRank(attackers[0]) !== row) return false;
  const front = [...kingAttacks(king)].filter((square) => squareRank(square) !== row);
  return front.every((square) => end.board[end.turn].has(square));
}

/** The first mate in one that this side has if the other side passes. */
function findMateInOne(pos: Chess, side: Color): { san: string } | null {
  if (pos.turn !== side && pos.isCheck()) return null;
  const flipped = pos.clone();
  flipped.turn = side;
  flipped.epSquare = undefined;
  for (const [from, dests] of flipped.allDests()) {
    for (const to of dests) {
      const promotes = flipped.board.get(from)?.role === 'pawn' && (to < 8 || to >= 56);
      const move = { from, to, ...(promotes ? { promotion: 'queen' as const } : {}) };
      const next = flipped.clone();
      next.play(move);
      if (next.isCheckmate()) return { san: makeSan(flipped, move) };
    }
  }
  return null;
}

/** "22. Bc2, then Qxh7#": the reply threatens a mate that the best move does not allow. */
function findThreat(move: Pick<GamePly, 'fenAfter'>, start: Chess, best: Line, reply: Line): MoveReason | null {
  const [, afterReply] = reply.all;
  if (!afterReply) return null;
  // In the middle of a trade the threat is gone after the next move
  if (capturedRole(reply.all[0], reply.moves[0]) && reply.moves[1]?.to === reply.moves[0].to) return null;
  const opponent = opposite(start.turn);
  const mate = findMateInOne(afterReply, opponent);
  if (!mate || findMateInOne(start, opponent)) return null;
  const afterBest = best.all[2];
  if (afterBest && findMateInOne(afterBest, opponent)) return null;
  return { kind: 'threat', text: 'allows a mate threat', line: `${formatPlies(move.fenAfter, reply, 1)}, then ${mate.san}` };
}

/** The formula of Lichess, for the side that moved. */
export function chanceOf(score: EngineScore | undefined, side: Color): number {
  const cp = score?.type === 'mate' ? Math.sign(score.value) * 1000 : Math.max(-1000, Math.min(1000, score?.value ?? 0));
  const white = 100 / (1 + Math.exp(-0.00368208 * cp));
  return side === 'white' ? white : 100 - white;
}

/** True when the best move stood out: most other moves would have been a mistake too. Then the move did not allow anything special. */
export function wasOnlyBestGood(uci: string, before: EngineEval, after: EngineEval, mover: Color): boolean {
  const [best, second] = before.pvs.filter((pv) => pv.moves[0] !== uci).map((pv) => chanceOf(pv.score, mover));
  const played = chanceOf(after.pvs[0]?.score, mover);
  return second !== undefined && best - second >= (best - played) / 2;
}

const DRAW_CP = 10;

/** True when a line without a winner has `side` give check until the position comes back. */
function isPerpetual(scores: EngineEval, line: Line, side: Color): boolean {
  const score = scores.pvs[0]?.score;
  if (score?.type !== 'cp' || Math.abs(score.value) > DRAW_CP) return false;
  const seen = line.all.map((pos) => makeFen(pos.toSetup()).split(' ').slice(0, 2).join(' '));
  const end = seen.findIndex((fen, i) => seen.indexOf(fen) < i);
  if (end < 0) return false;
  return line.all.slice(seen.indexOf(seen[end]) + 1, end + 1).every((pos) => pos.turn === side || pos.isCheck());
}

/** What to say about a move that ends the game, or null. The rules know this better than the language model. */
export function describeGameEnd(san: string, fenAfter: string): string | null {
  const pos = readFen(fenAfter);
  if (!pos?.isEnd()) return null;
  if (pos.isCheckmate()) return `${san} is checkmate and ends the game.`;
  if (pos.isStalemate()) return `${san} is stalemate, so the game is a draw.`;
  return `After ${san}, neither side has enough pieces left to give mate, so the game is a draw.`;
}

/** A long line can end in the middle of the next exchange. A piece that fell early in it is lost all the same, when the line never brings it back. */
function settleLoss(next: Chess, uciMoves: string[], outcome: Outcome | null, had: number, mover: Color): Outcome | null {
  if (outcome && (isConvincing(outcome) || outcome.gain > -2)) return outcome;
  for (const plies of [1, 3, 5]) {
    if (plies >= uciMoves.length) break;
    const early = outcomeOf(followLine(next, uciMoves.slice(0, plies)), had, mover);
    if (early && early.gain <= -3 && isConvincing(early)) return early;
  }
  return outcome;
}

/** 31. fxe3 only takes the knight because Black gave it up there. */
function isGivenAway(line: Line, plies: number, winner: Color): boolean {
  const isGift = (i: number): boolean => {
    const [pos, last] = [line.all[i], line.moves[i - 1]];
    const role = capturedRole(pos, line.moves[i]);
    return i > 1 && role !== undefined && role !== 'pawn' && last.to === line.moves[i].to && capturedRole(line.all[i - 1], last) === undefined;
  };
  const captures = line.moves.slice(0, plies).flatMap((move, i) => (line.all[i].turn === winner && capturedRole(line.all[i], move) ? [i] : []));
  return captures.length > 0 && captures.every((i) => isGift(i));
}

/** The better line takes the pawn that the played move takes too. */
function takesTheSame(start: Chess, played: NormalMove, best: Line, gain: number): boolean {
  const role = capturedRole(start, played);
  return role === 'pawn' && gain < 2 && best.moves.some((move, i) => i % 2 === 0 && move.to === played.to);
}

/** The last capture, when it is there right after the reply and the moves in between only swap pieces. */
function leaveOutSwaps({ all, moves }: Line, plies: number): { pos: Chess; move: NormalMove } | null {
  const last = moves[plies - 1];
  if (plies < 5 || !last || all[1].isCheck() || balance(all[1], all[0].turn) !== balance(all[plies - 1], all[0].turn)) return null;
  const free = all[1].clone();
  free.turn = all[0].turn;
  free.epSquare = undefined;
  const isSame = free.board.getRole(last.to) === all[plies - 1].board.getRole(last.to) && free.board.get(last.from)?.role === all[plies - 1].board.get(last.from)?.role;
  return isSame && capturedRole(free, last) !== undefined && free.isLegal(last) && isEnPrise(free, last.to) ? { pos: free, move: last } : null;
}

/** Null when the move only makes the position worse, without a mate or lost material in the lines. */
export function findMoveReason(move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>, before: EngineEval, after: EngineEval): MoveReason | null {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const played = parseUci(move.uci);
  if (!start || !next || !played || !isNormal(played) || next.isCheckmate()) return null;
  const mover = start.turn;
  if (next.isEnd()) {
    return chanceOf(before.pvs[0]?.score, mover) > 50 ? { kind: 'draw', text: next.isStalemate() ? 'draws by stalemate' : 'draws, with too few pieces left to mate', line: '' } : null;
  }
  const best = followLine(start, before.pvs[0]?.moves ?? []);
  const reply = followLine(next, after.pvs[0]?.moves ?? []);

  const mateBefore = mateFor(before, mover);
  const mateAfter = mateFor(after, mover);
  if (mateAfter < 0) {
    return mateBefore < 0 ? null : { kind: 'allows mate', text: `allows mate in ${-mateAfter}${isBackRankMate(reply) ? ' on the back rank' : ''}`, line: formatPlies(move.fenAfter, reply, 7) };
  }
  if (mateBefore > 0 && mateAfter === 0) {
    return { kind: 'misses mate', text: `misses mate in ${mateBefore}${isBackRankMate(best) ? ' on the back rank' : ''}`, line: formatPlies(move.fenBefore, best, 7) };
  }
  if (mateBefore !== 0 || mateAfter !== 0) return null;

  if (isPerpetual(before, best, mover)) return { kind: 'misses', text: 'misses a draw by perpetual check', line: formatPlies(move.fenBefore, best, 5) };
  if (isPerpetual(after, reply, opposite(mover))) return { kind: 'draw', text: 'allows a draw by perpetual check', line: formatPlies(move.fenAfter, reply, 5) };

  const had = balance(start, mover);
  const afterReply = settleLoss(next, after.pvs[0]?.moves ?? [], outcomeOf(reply, had, mover), had, mover);
  const afterBest = outcomeOf(best, had, mover);
  const replyGain = afterReply ? settledGain(afterReply) : 0;
  const bestGain = afterBest ? settledGain(afterBest) : 0;
  if (!afterReply || !afterBest || bestGain - replyGain < 1) return findThreat(move, start, best, reply);
  // A bigger win that was there is the better story
  const isMissedWin = bestGain > 0 && isConvincing(afterBest) && bestGain > -replyGain;
  if (replyGain < 0 && !isMissedWin) {
    // The better move can lose something too. Then only a much bigger loss is the fault of this move.
    const isOwnFault = bestGain >= 0 || (bestGain >= -1 && replyGain <= -3) || bestGain - replyGain >= 5;
    if (!isConvincing(afterReply) || !isOwnFault) return null;
    // A piece down and still about equal, from a position that was not won: that is a sacrifice, and the piece is not the reason
    if (replyGain <= -3 && had < 2 && chanceOf(after.pvs[0]?.score, mover) >= FAIR_CHANCE && chanceOf(before.pvs[0]?.score, mover) < 100 - FAIR_CHANCE / 2) return findThreat(move, start, best, reply);
    // Once the queen falls, what the loser gives up next is no part of the reason
    const isQueenGone = replyGain <= -6 && capturedRole(next, reply.moves[0]) === 'queen' && !isEnPrise(reply.all[1], reply.moves[0].to);
    const plies = isQueenGone ? 1 : afterReply.plies;
    // What the move itself took counts too
    const whole = { all: [start, ...reply.all], moves: [played, ...reply.moves] };
    const { pieces, promotions } = changes(whole, plies + 1, mover);
    // The piece that takes the rook can be taken back, also when the line of Stockfish has something better first
    const last = reply.moves[plies - 1];
    const taker = last && reply.all[plies - 1].board.getRole(last.from);
    const isRook = last && capturedRole(reply.all[plies - 1], last) === 'rook' && reply.all[plies - 1].turn !== mover;
    if (isRook && (taker === 'knight' || taker === 'bishop') && pieces.get(taker) === 0 && isEnPrise(reply.all[plies], last.to)) pieces.set(taker, 1);
    const text = promotions < 0 ? 'lets a pawn promote' : `loses ${nameLoss(pieces)}`;
    const proof = formatPlies(move.fenAfter, reply, plies);
    // Stockfish can swap a knight for a bishop first. A player just loses the bishop
    const short = promotions < 0 ? null : leaveOutSwaps(reply, plies);
    if (!short) return { kind: 'loses', text, line: proof };
    const fallen = changes({ all: [start, next, short.pos], moves: [played, reply.moves[0], short.move] }, 3, mover).pieces;
    return { kind: 'loses', text: `loses ${nameLoss(fallen)}`, line: `${formatPlies(move.fenAfter, reply, 1)}, then ${makeSan(short.pos, short.move)}`, proof };
  }
  const took = balance(next, mover) - had;
  // 19. Rxf1 Bb5 takes a rook, but the piece that took it falls to a fork or a pin. The better move keeps what it takes.
  const afterMove = took > 0 && bestGain >= took ? outcomeOf(reply, balance(next, mover), mover) : null;
  const fallsAt = reply.moves.findIndex((m, i) => m.to === played.to && reply.all[i].turn !== mover);
  if (afterMove && afterMove.gain <= -2 && !isEnPrise(next, played.to) && isConvincing(afterMove) && fallsAt > 0 && fallsAt < afterMove.plies) {
    return { kind: 'loses', text: `loses ${nameLoss(changes(reply, afterMove.plies, mover).pieces)}`, line: formatPlies(move.fenAfter, reply, afterMove.plies) };
  }
  // When the move wins something too, also at the end of a long line, only a much bigger win is worth a line
  const isSameCapture = best.moves[0].to === played.to;
  // 12. Bxg4 hxg4 takes the bishop too, but gives one back. 12. hxg4 does not.
  const isTakenBack = isSameCapture && afterBest.plies === 1 && reply.moves[0]?.to === played.to;
  const early = isTakenBack ? [balance(reply.all[1], mover) - had] : isSameCapture ? [] : reply.quiet.filter((pos) => reply.all.indexOf(pos) <= TAKE_BACK_PLIES).map((pos) => balance(pos, mover) - had);
  const taken = isConvincing(afterReply) ? 0 : Math.min(took, ...early);
  const ownGain = Math.max(replyGain, taken);
  const isMuchBigger = ownGain <= 0 ? afterBest.gain - afterReply.gain >= 1 : bestGain - ownGain >= 3 || (ownGain <= 1 && bestGain >= 3);
  if (isMissedWin && isMuchBigger && !isGivenAway(best, afterBest.plies, mover) && !takesTheSame(start, played, best, bestGain)) {
    const { pieces, promotions } = changes(best, afterBest.plies, mover);
    // The line stops, but the piece that took last can still be taken back
    const end = best.moves[afterBest.plies - 1];
    const taker = best.all[afterBest.plies - 1].board.getRole(end.from) as Piece;
    if (afterBest.plies > 1 && best.moves.length === afterBest.plies && capturedRole(best.all[afterBest.plies - 1], end) && isEnPrise(best.all[afterBest.plies], end.to) && pieces.has(taker)) pieces.set(taker, pieces.get(taker)! - 1);
    // The move promoted too, only not in the best way
    if (promotions > 0 && played.promotion) return null;
    // Another move that is as good without the pawn shows that the pawn is not the point
    const isAsGood = ({ score, moves }: EngineEval['pvs'][number]): boolean => {
      const gain = outcomeOf(followLine(start, moves), had, mover);
      return moves[0] !== move.uci && gain !== null && settledGain(gain) < 1 && chanceOf(before.pvs[0].score, mover) - chanceOf(score, mover) < AS_GOOD;
    };
    if (promotions <= 0 && bestGain < 2 && before.pvs.slice(1).some(isAsGood)) return findThreat(move, start, best, reply);
    const won = nameLoss(negate(pieces));
    // A pawn down, the pawn only makes material even
    const isWonBack = had < 0 && had + bestGain <= 0 && !won.includes(' for ');
    const text = promotions > 0 ? 'misses a promotion' : `misses a chance to win ${isWonBack ? 'back ' : ''}${won}`;
    return { kind: 'misses', text, line: formatPlies(move.fenBefore, best, afterBest.plies) };
  }
  return findThreat(move, start, best, reply);
}
