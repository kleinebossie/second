/** Why a quiet move is a mistake: what the reply does, what the move spoils, or what the best move does. Checked with a few short searches. */

import { kingAttacks, pawnAttacks } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { type Color, isNormal, type NormalMove, type Role } from 'chessops/types';
import { makeSquare, opposite, parseSquare, parseUci, squareFile } from 'chessops/util';
import { findChase } from './chase.js';
import type { EngineEval, EngineScore } from '../types.js';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';
import { chasesToEdge, findKingAttack, findTrap, isTrapAfter, opensCentre } from './boardReason.js';
import { balance, capturedRole, followLine, isEnPrise, type Line, takenAt } from './claimBoard.js';
import { findFaults, takesWing } from './earlyFaults.js';
import { nextCheck } from './followUp.js';
import { formatLine, type GamePly } from './gameReview.js';
import { attackersOf, damageOf, nameAt, type Purpose, type PurposeKind, purposesOf, roleAt, seenFrom, withTurn } from './movePurpose.js';
import { fileSquares } from './pawnFeatures.js';
import { AS_GOOD, chanceOf, changes, isConvincing, type MoveReason, nameLoss, negate, outcomeOf, readFen } from './moveReason.js';
import { departed, doubleAttack, isStillThreat, nameTrap, pinnedGuard, sharpenAttack, wasHanging } from './tactics.js';

type Search = (fen: string) => Promise<EngineEval | null>;

/** A purpose below this weight is too small to be the reason. */
const MIN_WEIGHT = 1.4;
const MIN_REPLY_WEIGHT = 1.6;
/** Win chance that the better move may still lose in a line that shows why it is better. */
const MAX_COST = 10;
/** What a move spoils is worth telling next to a small thing that the better move does. */
const MIN_ALSO_WEIGHT = 1.7;
/** Developing a piece is a good idea, but its absence alone is seldom why a move is bad. */
const MIN_CAUSE_WEIGHT = 2.05;
/** Win chance that a threat has to be worth. */
const MIN_THREAT = 5;
/** Say these about the better move only when the played move does not do the same thing. */
const GENERAL: PurposeKind[] = ['develops', 'castles', 'center', 'air', 'saves', 'storm', 'hinders', 'trade'];
/** Every move does something like this, so it is no reason why a reply is strong. */
export const COMMON_REPLIES: PurposeKind[] = ['answers', 'offers', 'saves', 'air', 'develops', 'castles', 'defends'];
/** A line of moves does not end with one of these. */
export const DULL: PurposeKind[] = ['saves', 'defends', 'air', 'develops', 'storm', 'hinders', 'castles', 'king walk', 'file', 'answers', 'offers', 'center'];

/** A threat that the other side carries out a few moves later was not stopped by move `i` of the line. */
export function comesAnyway({ all, moves }: Line, i: number, proven: string): boolean {
  const threat = /^stops .* with (\S+)$/.exec(proven)?.[1];
  return threat !== undefined && moves.some((move, j) => j > i && j < i + 6 && makeSan(all[j], move) === threat);
}

/** "Attacks the knight on f4" already tells that the move threatens to take it. */
export function addsTo(found: Purpose | undefined, proven: string): boolean {
  if (/^threatens \S+$/.test(proven)) return false;
  if (!found) return true;
  // An attack on a piece says more than a pawn
  if ((found.weight >= 2.8 || found.kind === 'saves') && / to win a pawn with /.test(proven)) return false;
  const target = /([a-h][1-8])\S*$/.exec(proven)?.[1];
  const isSame = (square?: number): boolean => square !== undefined && makeSquare(square) === target;
  if (proven.includes('checkmate')) return true;
  if (proven.startsWith('threatens')) return found.kind !== 'fork' && !isSame(found.square);
  if (proven.startsWith('stops')) return found.kind !== 'saves' && !(found.kind === 'defends' && isSame(found.square)) && found.kind !== 'fork';
  return DULL.includes(found.kind) && !['saves', 'defends'].includes(found.kind);
}

/** A plan with one of these purposes is worth following. */
const NO_PLAN: PurposeKind[] = ['sacrifice', 'answers', 'saves', 'defends', 'trade', 'air', 'castles', 'develops', 'unpins'];
/** After the opening, a piece that comes out is no gift any more. */
const MAX_HELP_MOVE = 14;
/** What a move does also when its piece is taken right away. */
const LAST_DEEDS: PurposeKind[] = ['sacrifice', 'answers', 'wins', 'offers', 'trade', 'takes', 'break', 'opens'];
const PLAIN_PLANS: PurposeKind[] = ['passed', 'file', 'seventh'];

type Skip = (purpose: Purpose) => boolean;
const keyOf = ({ kind, square }: Purpose): string => `${kind} ${square ?? ''}`;

export function readMove(pos: Chess, uci: string | undefined): NormalMove | null {
  const move = uci ? parseUci(uci) : undefined;
  return move && isNormal(move) && pos.isLegal(move) ? move : null;
}

function after(pos: Chess, move: NormalMove): Chess {
  const next = pos.clone();
  next.play(move);
  return next;
}

/** The pieces that a sentence names stand on those squares now. */
const isOnBoard = (pos: Chess, text: string): boolean =>
  [...text.matchAll(/(queen|rook|bishop|knight|pawn) on (\w\d)/g)].every(([, role, square]) => pos.board.getRole(parseSquare(square)!) === role);

/** "the pawn on e4 with Nxe4": the second move of the side takes something, and the line shows that it keeps the profit. */
function wonNext({ all, moves }: Line, uciMoves: string[]): string | null {
  const [start, , pos] = all;
  const role = capturedRole(pos, moves[2]);
  if (!role || moves[2].to === moves[1].to) return null;
  // The piece that was taken just before the line is taken back
  if (start.halfmoves === 0 && start.board.getRole(moves[2].to) === role && start.isLegal(moves[2])) return null;
  const whole = followLine(start, uciMoves.slice(0, 8));
  const outcome = outcomeOf(whole, balance(start, start.turn), start.turn);
  if (!outcome || outcome.gain < 1 || !isConvincing(outcome) || outcome.plies < 3) return null;
  return `the ${role} on ${makeSquare(moves[2].to)} with ${makeSan(pos, moves[2])}`;
}

/** "e6, which attacks the knight on d5": the first move protects the square of a later pawn move or piece that hits something. */
function thirdMove(pos: Chess, uciMoves: string[], skip: Skip): Purpose | null {
  const { all, moves } = followLine(pos, uciMoves.slice(0, 5));
  const [first, , , , third] = moves;
  if (!third || third.from === first.to || moves[3].to === third.to || all.slice(1, 5).some((at) => at.isCheck()) || capturedRole(all[4], third)) return null;
  if (!all[4].board.has(first.to) || !seenFrom(all[4], first.to).has(third.to) || seenFrom(pos, first.from).has(third.to)) return null;
  const hit = purposesOf(all[4], third).find((purpose) => !skip(purpose) && ['attacks', 'fork', 'break', 'hits pinned'].includes(purpose.kind) && purpose.weight >= 2.2);
  return hit && isOnBoard(pos, hit.text) ? { kind: 'plan', weight: 2, text: `${makeSan(all[4], third)}, which ${hit.text}` } : null;
}

/** "and later Qd5+ gives check and attacks the pawn on b7": a double attack further on in the line that wins something. */
function laterFork(pos: Chess, uciMoves: string[]): string | null {
  const { all, moves } = followLine(pos, uciMoves.slice(0, 9));
  for (const i of [2, 4]) {
    if (!moves[i]) return null;
    const fork = purposesOf(all[i], moves[i]).find(({ kind }) => kind === 'fork');
    const targets = [...(fork?.text ?? '').matchAll(/ on (\w\d)/g)].map(([, square]) => square);
    const isWon = moves.slice(i + 1).some((move, k) => k % 2 === 1 && targets.includes(makeSquare(move.to)));
    if (fork && isWon && isOnBoard(pos, fork.text)) return `${makeSan(all[i], moves[i])} ${fork.text}`;
  }
  return null;
}

/** The main purpose of the first move of a line. When that is a small one, the next move of the same side can show the idea. */
export function ideaOf(pos: Chess, uciMoves: string[], skip: Skip): Purpose | null {
  const line = followLine(pos, uciMoves.slice(0, 3));
  if (!line.moves[0]) return null;
  const [first, reply, second] = line.moves;
  const trap = findTrap(pos, uciMoves);
  const caught: Purpose | null = trap && { kind: 'attacks', weight: 3, ...trap };
  if (caught && !skip(caught)) return caught;
  // A piece that is taken right away does nothing more than that
  const isTaken = reply?.to === first.to || (reply !== undefined && line.all[2] !== undefined && !line.all[2].board[pos.turn].has(first.to) && reply.to !== first.to);
  // An open way is worth nothing to a bishop that falls
  const castles = (move: NormalMove, i: number): boolean => i % 2 === 1 && makeSan(full.all[i], move).startsWith('O-O');
  const full = followLine(pos, uciMoves.slice(0, 6));
  const falls = ({ kind, square }: Purpose): boolean => (kind === 'bars' && full.moves.some(castles)) || kind === 'opens' && square !== undefined && ([uciMoves[1], uciMoves[3]].some((uci) => uci?.slice(2, 4) === makeSquare(square)) || (uciMoves.length > 4 && !uciMoves.some((uci) => uci.startsWith(makeSquare(square)))));
  const takesPawn: Purpose | null = !isTaken && capturedRole(pos, first) === 'pawn' ? { kind: 'takes', weight: 1.6, text: `takes the pawn on ${makeSquare(takenAt(pos, first))}`, square: first.to } : null;
  // Bb5 attacks the queen, and she goes away instead of taking it, so a tactic protects the bishop
  const chased = reply && !isTaken && first.to !== reply.to && line.all[1].board.has(first.to) && !line.all[1].isCheck() && !capturedRole(pos, first) && !capturedRole(line.all[1], reply) && seenFrom(line.all[1], first.to).has(reply.from) && !seenFrom(pos, first.from).has(reply.from) ? roleAt(line.all[1], reply.from) : undefined;
  const hunter = roleAt(pos, first.from);
  if (chased && chased !== 'king' && hunter !== 'king' && PIECE_VALUES[chased] >= 5 && PIECE_VALUES[chased] > PIECE_VALUES[hunter] && isEnPrise(line.all[1], first.to)) {
    const hit: Purpose = { kind: 'attacks', weight: 2.9, text: `attacks the ${nameAt(line.all[1], reply!.from)}`, square: reply!.from };
    if (!skip(hit)) return hit;
  }
  // The bishop goes on with the next move, so it does not keep the pin
  const isPassing = ({ kind, text }: Purpose): boolean => kind === 'pins' && text.startsWith('keeps ') && second?.from === first.to;
  const top = purposesOf(pos, first).find((purpose) => !skip(purpose) && !falls(purpose) && !isPassing(purpose) && (isTaken ? LAST_DEEDS.includes(purpose.kind) : purpose.kind !== 'sacrifice')) ?? takesPawn;
  const attack = (top?.weight ?? 0) < 2.6 ? findKingAttack(pos, uciMoves) : null;
  if (attack) return { kind: 'aims', weight: 2.6, text: attack };
  if (top?.kind === 'break') {
    const chase = chasesToEdge(pos, uciMoves);
    const centre = top.text.startsWith('challenges') ? opensCentre(pos, uciMoves) : null;
    if (chase) return { ...top, weight: 2.4, text: chase };
    if (centre) return { ...top, weight: 2.4, text: centre };
  }
  // exf4 is no trade when nobody takes back
  if (top?.kind === 'trade' && reply && reply.to !== first.to && !/queens/.test(top.text)) top.text = `takes the ${capturedRole(pos, first)} on ${makeSquare(takenAt(pos, first))}`;
  const won = second && wonNext(line, uciMoves);
  if (won && top?.kind === 'trade' && reply.to === first.to) return { ...top, weight: 2.9, text: `${top.text.replace(/ that (?:attacks|gives) .*$/, '')} and then takes ${won}` };
  if (won && line.all[1].isCheck() && !capturedRole(pos, first) && !isTaken && (top?.weight ?? 0) < 3.3) return { kind: 'fork', weight: 3.1, text: `gives check and then takes ${won}`, square: second.to };
  if (top?.kind === 'trade' && reply?.to === first.to && line.all[1].board.pawn.has(reply.from) && line.all[2]) {
    const file = fileSquares(squareFile(reply.to));
    const count = (at: Chess): number => at.board.pieces(line.all[1].turn, 'pawn').intersect(file).size();
    if (count(line.all[2]) > 1 && count(line.all[2]) > count(line.all[1])) top.text = `${top.text.replace(/ that (?:attacks|gives) .*$/, '')} and leaves ${line.all[1].turn === 'white' ? 'White' : 'Black'} with doubled pawns`;
  }
  if (top?.kind === 'trade' && second && reply?.to === first.to && second.to !== reply.to) {
    const fork = purposesOf(line.all[2], second).find(({ kind }) => kind === 'fork');
    if (fork) return { kind: 'plan', weight: 2.6, text: `${makeSan(line.all[2], second)}, which ${fork.text}` };
  }
  if (top?.kind === 'file') return { ...top, text: `${top.text}${nextCheck(pos, uciMoves)}` };
  // Out of check, the second move is forced and shows no plan
  if ((top && top.weight >= 1.9) || !second || second.to === reply.to || line.all[2].isCheck()) return top;
  const later = purposesOf(line.all[2], second);
  // A piece that has to run away follows no plan
  if (later.some(({ kind }) => kind === 'saves') && !(line.all[1].isCheck() && later[0].kind === 'fork')) return top;
  const plan = later.find((purpose) => !skip(purpose) && !NO_PLAN.includes(purpose.kind) && !(purpose.kind === 'bars' && full.moves.some(castles)));
  if (!plan || plan.weight < 2) return thirdMove(pos, uciMoves, skip) ?? top;
  // Nothing has to prepare a move that is there already
  const isThere = (move: NormalMove): boolean => pos.isLegal(move) && purposesOf(pos, move).some(({ text }) => text === plan.text);
  // A rook that came from e7 does not leave to prepare Re7
  if ((second.from === first.to && second.to === first.from) || isThere(second) || (second.from === first.to && pos.isLegal({ ...second, from: first.from })) || (second.from === first.to && isThere({ ...second, from: first.from }))) return top;
  // The reply can make it possible, and then the reader does not see it on the board
  const alone = withTurn(line.all[1], pos.turn);
  if (!line.all[1].isCheck() && !line.all[1].board.has(second.to) && !alone.isLegal(second)) return top;
  const holds = line.all[1].isCheck() || (alone.isLegal(second) && purposesOf(alone, second).some(({ text }) => text === plan.text));
  // 34. exd5 Rxe1 takes a rook, and so does the answer
  const answer = readMove(after(line.all[2], second), uciMoves[3]);
  const worth = (role: Role | undefined): number => (role && role !== 'king' ? PIECE_VALUES[role] : 0);
  if (plan.kind === 'wins' && answer && worth(capturedRole(after(line.all[2], second), answer)) >= worth(capturedRole(line.all[2], second))) return top;
  const isPlain = PLAIN_PLANS.includes(plan.kind) || !holds || !isOnBoard(line.all[1], plan.text);
  const weight = plan.weight * (isPlain ? 0.55 : 0.8);
  if (weight <= (top?.weight ?? 0)) return top;
  const san = makeSan(line.all[2], second);
  const blocker = line.all[1].isCheck() && plan.square === reply.to && ['attacks', 'hits pinned'].includes(plan.kind);
  if (blocker) return { kind: 'plan', weight: plan.weight * 0.8, text: `${san}, which attacks the ${line.all[2].board.getRole(reply.to)} that blocks the check on ${makeSquare(reply.to)}` };
  return { kind: 'plan', weight, text: isPlain ? san : `${san}, which ${plan.text}` };
}

/** A gain that is too small to be the point of a move. */
export const ONLY_PAWNS = /^\w+ pawns?$/;

/** What a player gets from a line by force, in words: "a pawn", "the exchange". */
export function namedGain(start: Chess, uciMoves: string[]): string | null {
  const line = followLine(start, uciMoves);
  const outcome = outcomeOf(line, balance(start, start.turn), start.turn);
  if (!outcome || outcome.gain < 1 || !isConvincing(outcome)) return null;
  const { pieces, promotions } = changes(line, outcome.plies, start.turn);
  const name = promotions > 0 ? 'a new queen' : nameLoss(negate(pieces));
  return name === 'material' ? null : name;
}

const LINE_PLIES = 3;
const formatStart = (fen: string, pos: Chess, uciMoves: string[], plies = LINE_PLIES): string => {
  const line = followLine(pos, uciMoves);
  return formatLine(fen, line.moves.slice(0, plies).map((move, i) => makeSan(line.all[i], move)));
};

/** In a won or lost position, even a piece hardly changes the win chance. */
/** Win chance that an attack on the king has to cost. */
const MIN_ATTACK_GAP = 12;
const MIN_JUMP = 200;
function isBigJump(score: EngineScore, usual: EngineEval, side: Color): boolean {
  const base = usual.pvs[0]?.score;
  if (score.type !== 'cp' || base?.type !== 'cp') return false;
  return (score.value - base.value) * (side === 'white' ? 1 : -1) >= MIN_JUMP;
}

/** Call it for a mistake without a mate, lost material or a big threat in the lines. */
export async function findPurposeReason(move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>, before: EngineEval, afterEval: EngineEval, search: Search): Promise<MoveReason | null> {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const [bestLine, replyLine] = [before.pvs[0]?.moves ?? [], afterEval.pvs[0]?.moves ?? []];
  const played = start && readMove(start, move.uci);
  const best = start && readMove(start, bestLine[0]);
  const reply = next && readMove(next, replyLine[0]);
  if (!start || !next || !played || !best || !reply || bestLine[0] === move.uci) return null;
  const mover = start.turn;
  const chance = (scores: EngineEval | null): number => chanceOf(scores?.pvs[0]?.score, mover);
  const searchFrom = (pos: Chess): Promise<EngineEval | null> => search(makeFen(pos.toSetup()));
  const [bestChance, playedChance] = [chance(before), chance(afterEval)];
  const gap = bestChance - playedChance;

  // Is this reply the fault of the move? Not when it is just as good after the best move.
  const afterBest = after(start, best);
  const isPossible = !afterBest.isEnd() && afterBest.isLegal(reply);
  const samePurposes = new Set(isPossible ? purposesOf(afterBest, reply).map(keyOf) : []);
  // Later in the best line too, unless the played move comes first there as well
  const sooner = bestLine.slice(0, 6);
  let isOwnFault = bestLine[1] !== replyLine[0] && (!sooner.includes(replyLine[0]) || sooner.includes(move.uci));
  if (isPossible && isOwnFault) {
    const both = after(afterBest, reply);
    isOwnFault = both.isEnd() || chance(await searchFrom(both)) >= bestChance + (departed(start, played, reply) ? -0.1 : 0.25) * gap;
  }

  // What if the side skipped its turn? Then the threats that were there already show up.
  const [replySan, replyMoves] = [makeSan(next, reply), formatStart(move.fenAfter, next, replyLine)];
  const passed = withTurn(start, opposite(mover));
  const skipped = start.isCheck() || passed.isCheck() ? null : await searchFrom(passed);
  const passChance = skipped?.pvs[0] ? chance(skipped) : null;
  if (passChance !== null && skipped!.pvs[0].moves[0] === replyLine[0] && isOwnFault && isStillThreat(next, reply) && bestChance - passChance >= 0.5 * gap && /[x+]/.test(replySan)) {
    // The threat can win something else once the move is played
    const promised = namedGain(passed, skipped!.pvs[0].moves);
    const gain = promised === namedGain(next, replyLine) ? promised : null;
    // An even trade is no threat
    if (promised || replySan.endsWith('+')) return { kind: 'ignores', text: `does not stop ${mover === 'white' ? 'Black' : 'White'}'s threat of ${replySan}${gain ? `, which wins ${gain}` : ''}`, line: replyMoves };
  }

  // A quiet move that was a threat already: 10... Ng3 attacks the rook on h1
  if (passChance !== null && skipped!.pvs[0].moves[0] === replyLine[0] && isOwnFault && bestChance - passChance >= 0.5 * gap && !/[x+]/.test(replySan) && passed.isLegal(reply)) {
    const isHit = ({ kind }: Purpose): boolean => ['attacks', 'fork', 'mate threat'].includes(kind);
    const [hit, old] = [purposesOf(next, reply).find(isHit), purposesOf(passed, reply).find(isHit)];
    if (hit && hit.weight >= 2.8 && old?.text === hit.text) return { kind: 'ignores', text: `does not stop ${mover === 'white' ? 'Black' : 'White'}'s threat of ${replySan}, which ${hit.text}`, line: replyMoves };
  }

  /** "Attacks the rook" has to hold: when the other side does nothing, the rook falls. */
  const isReal = async (purpose: Purpose, pos: Chess, first: NormalMove, base: number): Promise<boolean> => {
    // A piece is only saved when Stockfish would take it
    if (purpose.kind === 'saves' && pos === start && skipped?.pvs[0]) return skipped.pvs[0].moves.slice(0, 5).some((uci, i) => i % 2 === 0 && uci.slice(2, 4) === makeSquare(first.from));
    // The line has shown already that a trapped piece falls
    if (!['attacks', 'fork', 'hits pinned'].includes(purpose.kind) || purpose.text.startsWith('traps ')) return true;
    const quiet = after(pos, first);
    const again = withTurn(quiet, pos.turn);
    const moves = pos === start ? bestLine : replyLine;
    // The other side answers the check. When that protects the piece, nothing was attacked.
    if (quiet.isCheck() && purpose.square !== undefined) return moves.length < 3 || moves[1].slice(0, 2) === makeSquare(purpose.square) || [moves[2], moves[4]].some((uci) => uci?.slice(2, 4) === makeSquare(purpose.square!));
    if (quiet.isCheck() || again.isCheck() || again.isEnd()) return true;
    const pv = (await searchFrom(again))?.pvs[0];
    const own = pv?.moves.filter((_, i) => i % 2 === 0).slice(0, 2) ?? [];
    const other = pv && readMove(again, pv.moves[0]);
    if (purpose.kind === 'attacks' && other && other.from === first.to && other.to !== purpose.square && !own.some((uci) => uci.slice(2, 4) === makeSquare(purpose.square!)) && !seenFrom(pos, first.from).has(other.to)) {
      const both = doubleAttack(pos, first, purpose.square!)?.includes(` on ${makeSquare(other.to)}`) ? doubleAttack(pos, first, purpose.square!) : doubleAttack(pos, first, other.to);
      if (both?.includes(` on ${makeSquare(purpose.square!)}`) && chanceOf(pv.score, pos.turn) - base >= MIN_THREAT) {
        Object.assign(purpose, { kind: 'fork', weight: 3, text: both });
        return true;
      }
    }
    return pv !== undefined && own.some((uci) => uci.slice(2, 4) === makeSquare(purpose.square!)) && (chanceOf(pv.score, pos.turn) - base >= MIN_THREAT || isBigJump(pv.score, pos === start ? before : afterEval, pos.turn));
  };
  const provenIdea = async (pos: Chess, moves: string[], base: number, skip: Skip): Promise<Purpose | null> => {
    const failed = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const idea = ideaOf(pos, moves, (purpose) => skip(purpose) || failed.has(keyOf(purpose)));
      if (!idea || (await isReal(idea, pos, readMove(pos, moves[0])!, base))) return idea;
      failed.add(keyOf(idea));
    }
    return null;
  };

  const own = purposesOf(start, played);
  const ownKeys = new Set(own.map(keyOf));
  const ownKinds = new Set(own.map((purpose) => purpose.kind));
  const betterIdea = await provenIdea(start, bestLine, bestChance, (purpose) => ownKeys.has(keyOf(purpose)) || (purpose.kind === 'defends' && purpose.square === played.from) || (purpose.kind === 'saves' && next.board[mover].has(best.from) && !isEnPrise(next, best.from)) || (GENERAL.includes(purpose.kind) && ownKinds.has(purpose.kind)));
  const takesBack = reply.to === played.to && capturedRole(start, played) !== undefined;
  // The same piece is trapped after the better move
  const isNoTrap = ({ square, text }: Purpose): boolean => text.startsWith('traps ') && square !== undefined && isTrapAfter(afterBest, reply, square);
  const replyIdea = await provenIdea(next, replyLine, 100 - playedChance, (purpose) =>
    isNoTrap(purpose) || (!isOwnFault && !purpose.text.startsWith('traps ') && (purpose.kind === 'plan' || samePurposes.has(keyOf(purpose)))) || COMMON_REPLIES.includes(purpose.kind) || (takesBack && ['wins', 'trade'].includes(purpose.kind)));
  // A queen that comes in next to the king says more than what the better move does
  const attack = isOwnFault && gap >= MIN_ATTACK_GAP && (replyIdea?.weight ?? 0) < 2.9 ? findKingAttack(next, replyLine) : null;
  if (attack) {
    const isOld = !passed.isCheck() && passed.isLegal(reply) && isStillThreat(next, reply);
    return { kind: isOld ? 'ignores' : 'lets', text: `${isOld ? 'does not stop' : `lets ${mover === 'white' ? 'Black' : 'White'} play`} ${replySan}, which ${attack}`, line: replyMoves };
  }
  // What the best move spoils too is not the difference
  const damageKey = (purpose: Purpose): string => (purpose.kind === 'leaves' ? keyOf(purpose) : purpose.kind);
  const sameDamage = new Set(damageOf(start, best).map(damageKey));
  const taken = [replyLine[0], replyLine[2], replyLine[4]].map((uci) => uci?.slice(2, 4));
  // Pawns in front of the king only matter when something comes near it
  const lineAfter = followLine(next, replyLine.slice(0, 8));
  const isKingHit = lineAfter.moves.some((other, i) => i % 2 === 0 && (lineAfter.all[i + 1].isCheck() || seenFrom(lineAfter.all[i + 1], other.to).intersects(kingAttacks(lineAfter.all[i + 1].board.kingOf(mover)!))));
  const spoiled = damageOf(start, played).filter((purpose) => isKingHit || purpose.kind !== 'own king' || roleAt(start, played.from) === 'king').filter(({ kind, square, ...rest }) => !(kind === 'own pawns' && replyLine[0].slice(2, 4) === makeSquare(played.to)) && !(kind === 'slow' && namedGain(next, replyLine)) && !sameDamage.has(damageKey({ kind, square, ...rest })) && (kind !== 'leaves' || taken.includes(makeSquare(square!))) && (kind !== 'own king' || played.from !== start.board.kingOf(mover) || bestLine.some((uci) => /^e([18])[acgh]\1$/.test(uci) && uci.startsWith(makeSquare(played.from)))));
  const faults = await findFaults({ start, played, best, bestLine, next, replyLine }, async (pos) => {
    const pv = (await searchFrom(pos))?.pvs[0];
    return pv ? { moves: pv.moves, isGood: chanceOf(pv.score, mover) >= bestChance - MAX_COST } : null;
  });
  const [damage] = [...faults, ...spoiled].sort((a, b) => b.weight - a.weight);

  // A move that is worse than skipping the turn does harm. Otherwise it misses something.
  const harm = passChance === null ? 0 : passChance - playedChance - (bestChance - passChance);
  const tilt = 0.15 * Math.max(-1, Math.min(1, harm / Math.max(5, gap)));
  const replyWeight = (replyIdea?.weight ?? 0) * (1 + tilt);
  const damageWeight = (damage?.weight ?? 0) * (1 + tilt);
  const betterWeight = (betterIdea?.weight ?? 0) * (1 - tilt);

  const bestSan = makeSan(start, best);
  const better = betterIdea && betterIdea.weight >= MIN_WEIGHT ? { ...betterIdea, text: `${nameTrap(betterIdea.text, start, best)}${betterIdea.kind === 'attacks' ? takesWing(start, best, bestLine, betterIdea.square) : ''}` } : null;
  const instead = better ? `${bestSan} ${better.kind === 'plan' ? 'prepares ' : ''}${better.text}` : undefined;
  const lets = (): MoveReason => {
    const { kind, text, weight, square } = replyIdea!;
    const opponent = mover === 'white' ? 'Black' : 'White';
    if (kind === 'wins' && wasHanging(start, played, reply)) return { kind: 'lets', instead, text: `leaves ${text.replace('takes ', '')} under attack, and ${opponent} takes it with ${replySan}`, line: replyMoves };
    const answer = readMove(after(next, reply), replyLine[1]);
    const role = capturedRole(next, reply);
    if (kind === 'wins' && role && answer && answer.to !== reply.to && capturedRole(after(next, reply), answer) === role) {
      return { kind: 'lets', instead, text: `lets ${opponent} trade ${role}s with ${replySan}`, line: replyMoves };
    }
    // Be3 attacks the rook on d4, and the pawn on a7 behind it falls
    const chase = kind === 'attacks' && square !== undefined ? findChase(followLine(next, replyLine), { from: reply.to, to: square }, `a ${roleAt(next, square)}`) : null;
    const deed = chase?.loot ? chase.deed : text.startsWith('traps ') ? (findTrap(next, replyLine, played.to)?.text ?? text) : sharpenAttack(text, after(next, reply));
    const now = kind === 'plan' || kind === 'break' || deed !== text ? null : departed(start, played, reply, square);
    // Bxh1 also takes a rook, and a reader wants to know that first
    const taken = kind === 'plan' && role && !takesBack && !text.includes(', which') ? purposesOf(next, reply).find((purpose) => ['wins', 'trade'].includes(purpose.kind))?.text.replace(/ that (?:attacks|gives) .*$/, '') : null;
    const follow = kind === 'plan' ? `${taken ? `, which ${taken}` : ''}, to follow with ${text}` : `, which ${now ? deed.replace(/ that (?:attacks|gives) .*$/, '') : deed}${now ? ` ${now}` : ''}`;
    const guard = pinnedGuard(after(next, reply), reply.to)?.replace('take back.', role ? 'take back' : 'take it');
    return { kind: 'lets', instead, isMinor: weight < 2 || takesBack, text: `lets ${opponent} play ${replySan}${follow}${guard ? `. ${guard}` : ''}`, line: chase?.loot ? formatStart(move.fenAfter, next, replyLine, chase.loot.plies) : replyMoves };
  };
  // 6. Qxd8+ Kxd8: an even trade, but the king has to take back
  const back = readMove(after(next, reply), replyLine[1]);
  const isKingOut = back !== null && back.to === reply.to && back.from === next.board.kingOf(mover) && next.castles.castlingRights.intersects(next.board[mover]);
  if (isKingOut && isOwnFault && !after(next, reply).isEnd() && start.fullmoves <= MAX_HELP_MOVE && (replyIdea?.weight ?? 0) < 2.6) {
    const [me, opponent] = mover === 'white' ? ['White', 'Black'] : ['Black', 'White'];
    return { kind: 'lets', instead, text: `lets ${opponent} play ${replySan}, and after ${makeSan(after(next, reply), back)}, ${me} can no longer castle`, line: replyMoves };
  }
  const isDim = replyIdea && replyIdea.weight < 2.2 && replyIdea.kind !== 'wins' && laterFork(next, replyLine);
  if (replyIdea && !isDim && replyWeight >= MIN_REPLY_WEIGHT && replyWeight >= damageWeight * 0.9 && replyWeight >= betterWeight * 0.75) return lets();
  const later = isOwnFault && !takesBack && Math.max(betterWeight, damageWeight) < 2.6 ? laterFork(next, replyLine) : null;
  if (later) return { kind: 'lets', instead, isMinor: false, text: `lets ${mover === 'white' ? 'Black' : 'White'} play ${replySan}, and later ${later}`, line: formatStart(move.fenAfter, next, replyLine) };
  if (damage && damageWeight >= MIN_REPLY_WEIGHT && damageWeight >= betterWeight * 0.75) return { kind: 'spoils', isMinor: !['leaves', 'own king'].includes(damage.kind), text: damage.text, instead, line: replyMoves };
  const free = capturedRole(next, reply);
  // The same piece falls after the best move
  const isLostAnyway = free !== undefined && readMove(afterBest, bestLine[1]) !== null && capturedRole(afterBest, readMove(afterBest, bestLine[1])!) === free;
  if (free && !isLostAnyway && !takesBack && isOwnFault && (better?.weight ?? 0) < 2.6 && !replyLine.some((uci, i) => i % 2 === 1 && uci.slice(2, 4) === makeSquare(reply.to))) {
    const opponent = mover === 'white' ? 'Black' : 'White';
    return { kind: 'lets', instead, isMinor: false, text: `lets ${opponent} take the ${free} on ${makeSquare(reply.to)} with ${replySan}`, line: replyMoves };
  }
  // 14... c5 covers d4, where the knight wanted to go
  const isPiece = ['knight', 'bishop'].includes(start.board.getRole(best.from) ?? '') && !capturedRole(start, best) && next.board[mover].has(best.from);
  const isCovered = isPiece && next.board.getRole(reply.from) === 'pawn' && pawnAttacks(opposite(mover), reply.to).has(best.to) && !attackersOf(next, best.to, opposite(mover)).some((from) => next.board.getRole(from) === 'pawn');
  if (isCovered) return { kind: 'lets', instead, isMinor: false, text: `lets ${mover === 'white' ? 'Black' : 'White'} play ${replySan}, which takes the square ${makeSquare(best.to)} away from the ${start.board.getRole(best.from)}`, line: replyMoves };
  if (better) {
    const idea = better.kind === 'plan' ? `, with the idea of ${better.text}` : `, which ${better.text}`;
    // Another move without that idea is as good, so the idea is not the reason
    const isOneOfMany = before.pvs.slice(1).some(({ score, moves }) => {
      const other = moves[0] === move.uci ? null : readMove(start, moves[0]);
      return other !== null && bestChance - chanceOf(score, mover) < AS_GOOD && !purposesOf(start, other).some((purpose) => keyOf(purpose) === keyOf(better));
    });
    // 13. Bb5 loses to something, and not because 13. g4 was good
    const isLosing = playedChance < 25 && bestChance < 65 && gap >= 25 && !['wins', 'mate threat', 'saves', 'defends'].includes(better.kind);
    return { kind: 'better', also: damage && damage.weight >= MIN_ALSO_WEIGHT ? damage.text : undefined, isMinor: better.weight < MIN_CAUSE_WEIGHT || isOneOfMany || isLosing, text: `misses ${bestSan}${idea}`, line: formatStart(move.fenBefore, start, bestLine) };
  }
  if (replyIdea && replyIdea.weight >= MIN_WEIGHT) return lets();
  // 8. dxc6 Nxc6 only helps Black
  const role = next.board.getRole(reply.from);
  const isHome = (role === 'knight' || role === 'bishop') && next.board[next.turn].has(reply.from) && Math.floor(reply.from / 8) === (next.turn === 'white' ? 0 : 7);
  if (!takesBack || !isHome || start.fullmoves > MAX_HELP_MOVE) return null;
  return { kind: 'lets', instead, isMinor: true, text: `helps ${next.turn === 'white' ? 'White' : 'Black'} develop a ${role} with ${replySan}`, line: replyMoves };
}
