/** The first sentence of an explanation. Code writes it from a checked reason, and the language model only continues it. */

import { between } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { Color, NormalMove, Role, Square } from 'chessops/types';
import { makeSquare, makeUci, opposite, parseSquare, parseUci } from 'chessops/util';
import type { EngineEval, EngineScore } from '../types.js';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';
import { balance, capturedRole, countMoves, followLine, hasMateInOne, isEnPrise, isUndefended, readSan, takenAt, takingGain } from './claimBoard.js';
import { explainStop, findBestAnswer } from './bestAnswer.js';
import { nameIdeas } from './chessTerms.js';
import { type ClosingInput, writeClosing } from './closingSentence.js';
import type { GamePly } from './gameReview.js';
import { followUp } from './followUp.js';
import { findKeySquare } from './keySquare.js';
import { type Purpose, type PurposeKind, attackedByCaptured, attackersOf, nameAt, purposesOf, roleAt, withTurn } from './movePurpose.js';
import { changes, chanceOf, findMoveReason, type MoveReason, mateFor, readFen, wasOnlyBestGood } from './moveReason.js';
import { addsTo, comesAnyway, COMMON_REPLIES, findPurposeReason, ideaOf, namedGain, ONLY_PAWNS, readMove } from './purposeReason.js';
import { describeOutcome } from './lineOutcome.js';
import { compareSameMoves } from './sameMoves.js';
import { findRefutedCapture } from './refutedCapture.js';
import { headsFor, makesRoom, preparesPush, smallPurpose } from './smallPurpose.js';
import { departed, doubleAttack, isStillThreat, isTrapped, nameTrap, pinnedGuard, wasHanging } from './tactics.js';
import { findThreatReason } from './threatReason.js';

type PlayedMove = Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>;
export type Search = (fen: string) => Promise<EngineEval | null>;

const nameOf = (side: Color): string => (side === 'white' ? 'White' : 'Black');
/** "12. Bxe7 Qxe7 13. Rd1" becomes ["Bxe7", "Qxe7", "Rd1"]. */
const movesIn = (line: string): string[] => line.replace(/\d+\.(?:\.\.)?\s*/g, '').split(/,? (?:then )?/).filter(Boolean);

interface Capture {
  index: number;
  san: string;
  /** "the rook on e1" */
  target: string;
  /** The piece only gets to that square later in the line, so a reader does not see it there. */
  isLater: boolean;
  /** Takes back on the same square. */
  isBack: boolean;
  /** Where the taken piece stands at the start of the line. */
  origin: Square;
  square: Square;
  /** The next move takes back something that is worth as much. */
  isTraded: boolean;
}

const worthOf = (role: Role | undefined): number => (role && role !== 'king' ? PIECE_VALUES[role] : 0);
const playOn = (pos: Chess, move: NormalMove): Chess => {
  const next = pos.clone();
  next.play(move);
  return next;
};

/** The captures of one side in a line. */
function capturesOf(start: Chess, sans: string[], side: Color, takenOn?: Square): Capture[] {
  const pos = start.clone();
  const captures: Capture[] = [];
  let last = takenOn;
  const origins = new Map<Square, Square>();
  for (const [index, san] of sans.entries()) {
    const move = readSan(pos, san);
    if (!move) break;
    const role = capturedRole(pos, move);
    const back = readSan(playOn(pos, move), sans[index + 1] ?? '');
    const isTraded = role !== undefined && back?.to === move.to && worthOf(pos.board.getRole(move.from)) >= worthOf(role);
    if (pos.turn === side && role) captures.push({ isTraded, index, san, target: `the ${role} on ${makeSquare(takenAt(pos, move))}`, isLater: start.board.getRole(takenAt(pos, move)) !== role, isBack: last === move.to, origin: origins.get(move.to) ?? move.to, square: move.to });
    origins.set(move.to, origins.get(move.from) ?? move.from);
    last = role ? move.to : undefined;
    pos.play(move);
  }
  return captures;
}

/** The capture that takes the piece in "loses a rook". For "two pawns", the last one. Taking back only counts when there is nothing else. */
function mainCapture(captures: Capture[], text: string): Capture | undefined {
  const lost = text.replace(/ for .*/, '');
  const role = lost.includes('exchange') ? 'rook' : /queen|rook|bishop|knight|pawn/.exec(lost)?.[0];
  const fresh = captures.filter(({ isBack }) => !isBack);
  const isOne = !/\b(?:two|three|four)\b/.test(lost);
  const named = isOne ? [...fresh.filter(({ isTraded }) => !isTraded), ...fresh, ...captures].find(({ target }) => target.startsWith(`the ${role} `)) : undefined;
  // A bishop and a knight are worth the same, so the piece that falls for good can be the other one
  const minor = isOne && named?.isTraded !== false && (role === 'bishop' || role === 'knight') ? fresh.find(({ isTraded, target }) => !isTraded && /^the (?:bishop|knight) /.test(target)) : undefined;
  return minor ?? named ?? fresh.at(-1) ?? captures.at(-1);
}

/** The double attack in a line that wins the captured piece: at the first move, or after one forced reply. */
function findDoubleAttack(start: Chess, sans: string[], main: Capture): { index: number; text: string } | null {
  const pos = start.clone();
  for (const [index, san] of sans.slice(0, Math.min(3, main.index)).entries()) {
    const move = readSan(pos, san);
    if (!move) return null;
    // A piece that moves in between is only followed from the first position
    const text = index === 0 ? doubleAttack(pos, move, main.origin) : index === 2 ? doubleAttack(pos, move, main.isLater ? main.origin : main.square) : null;
    if (text) return { index, text };
    pos.play(move);
  }
  return null;
}

/** "loses a rook. After Nc7+, White can take the rook on a8 with Nxa8" */
function describeLoss(start: Chess, played: NormalMove, next: Chess, sans: string[], text: string): string {
  const said = nameLossOf(start, played, next, sans, text);
  const reply = readSan(next, sans[0]);
  if (!reply || said.includes('at once')) return said;
  const after = next.clone();
  after.play(reply);
  if (after.isEnd()) return said;
  const isBare = said.endsWith(` after ${sans[0]}`);
  const guard = pinnedGuard(after, reply.to);
  const hit = isBare && !guard && !capturedRole(next, reply) ? describeHit(next, reply) : null;
  const threat = isBare && !after.isCheck() && hasMateInOne(withTurn(after, next.turn)) ? ', which threatens checkmate' : hit ? `. ${sans[0]} ${hit}` : '';
  return `${said}${threat}${guard ? `. ${(capturedRole(next, reply) ? guard : guard.replace('take back', 'take it')).slice(0, -1)}` : ''}`;
}

const HITS: PurposeKind[] = ['fork', 'hits pinned', 'pins', 'attacks'];

/** What a quiet reply goes for, when the piece that falls is another one: "attacks the queen on e4". */
function describeHit(next: Chess, reply: NormalMove): string | null {
  const after = playOn(next, reply);
  const trapped = [...after.board[after.turn]].find((square) => !isTrapped(withTurn(next, after.turn), square) && isTrapped(after, square));
  if (trapped !== undefined) return `traps the ${nameAt(after, trapped)}`;
  return purposesOf(next, reply).filter(({ kind }) => HITS.includes(kind)).sort((a, b) => b.weight - a.weight)[0]?.text ?? null;
}

/** "the bishops on c4 and f4": the piece that falls and another one that the other side could take too. */
function hangingWith(pos: Chess, square: Square): string | null {
  if (pos.isCheck() || pos.board.get(square)?.color !== pos.turn) return null;
  const free = withTurn(pos, opposite(pos.turn));
  const hanging = [...pos.board[pos.turn]].filter((at) => takingGain(free, at) >= 2);
  if (hanging.length !== 2 || !hanging.includes(square)) return null;
  const [a, b] = hanging.map((at) => pos.board.getRole(at));
  return a === b ? `the ${a}s on ${makeSquare(hanging[0])} and ${makeSquare(hanging[1])}` : `the ${nameAt(pos, hanging[0])} and the ${nameAt(pos, hanging[1])}`;
}

function nameLossOf(start: Chess, played: NormalMove, next: Chess, sans: string[], text: string): string {
  const takenOn = capturedRole(start, played) ? played.to : undefined;
  const winner = next.turn;
  const promotion = sans.findIndex((san, i) => i % 2 === 0 && san.includes('='));
  if (text.includes('promote') && promotion >= 0) {
    return `${text}. ${promotion > 0 ? `After ${sans[0]}, ` : ''}${nameOf(winner)} gets a new queen with ${sans[promotion]}`;
  }
  const captures = capturesOf(next, sans, winner, takenOn);
  // 13. Bxf6 Bxf6 is a trade. The knight that falls next is the loss.
  const minor = /^loses a (bishop|knight)$/.exec(text)?.[1];
  const other = minor && captures.find(({ isBack, target }) => !isBack && /^the (?:bishop|knight) /.test(target))?.target.split(' ')[1];
  if (minor && other && other !== minor && captures[0]?.isBack && !captures.some(({ isBack, target }) => !isBack && target.startsWith(`the ${minor} `))) {
    return nameLossOf(start, played, next, sans, `loses a ${other}`);
  }
  const main = mainCapture(captures, text);
  if (!main) return `${text} after ${sans[0]}`;
  const double = findDoubleAttack(next, sans, main);
  // Kg4 f5+ Bxf5+: without f5, the bishop has nothing to take there
  const placeOf = (san?: string): string | undefined => /[a-h][1-8](?=\D*$)/.exec(san ?? '')?.[0];
  const isInvited = double !== null && double.index === 2 && !sans[0].includes('x') && placeOf(sans[1]) === placeOf(sans[2]);
  if (double && !isInvited) return `${text}. ${double.index > 0 ? `${nameOf(winner)} plays ${sans[0]} first, and then ` : ''}${sans[double.index]} ${double.text}`;
  const reply = readSan(next, sans[0]);
  if (reply && main.index > 0 && !capturedRole(next, reply)) {
    const after = next.clone();
    after.play(reply);
    if (isTrapped(after, main.origin)) return `${text}. ${sans[0]} traps the ${after.board.getRole(main.origin)} on ${makeSquare(main.origin)}`;
  }
  if (reply && main.index > 0 && !capturedRole(next, reply)) {
    const cut = attackersOf(next, main.origin, start.turn).find((from) => between(from, main.origin).has(reply.to));
    if (cut !== undefined && next.board[start.turn].has(main.origin)) return `${text}. ${sans[0]} cuts off the ${nameAt(next, main.origin)} from the ${nameAt(next, cut)}`;
  }
  // Often the other side gives it up on another square, so the capture itself proves nothing
  if (main.isLater) return `${text} after ${sans[0]}`;
  if (main.index === 0 && reply) {
    if (wasHanging(start, played, reply)) return `${text}. ${main.target.replace('the', 'The')} was already under attack, and ${nameOf(winner)} takes it with ${main.san}`;
    const now = departed(start, played, reply);
    return `${text}. ${nameOf(winner)} takes ${main.target} with ${main.san}${now ? `, ${now}` : ''}`;
  }
  const both = reply && captures[0].index === 0 ? hangingWith(playOn(next, reply), main.origin) : null;
  if (both) return `${text}. After ${sans[0]}, ${nameOf(winner)} attacks ${both} at the same time, and ${nameOf(start.turn)} can only save one`;
  if (captures[0].index === 0) {
    const isGuard = reply !== undefined && isDefenderGone(next, reply, main);
    return `${text}. ${nameOf(winner)} plays ${sans[0]} first${isGuard ? `, which removes the defender of ${main.target}, and then takes it` : ` and then takes ${main.target}`} with ${main.san}`;
  }
  // The line can only get there because of an answer in between
  const first = next.clone();
  if (reply) first.play(reply);
  const free = withTurn(first, winner);
  const take = readSan(free, main.san);
  if (!first.isCheck() && (!take || !isEnPrise(free, main.square))) return `${text} after ${sans[0]}`;
  return `${text}. After ${sans[0]}, ${nameOf(winner)} can take ${main.target} with ${main.san}`;
}

/** 1. Nxf6 takes the only piece that protects the rook on d8. */
function isDefenderGone(next: Chess, reply: NormalMove, main: Capture): boolean {
  const owner = opposite(next.turn);
  if (!next.board[owner].has(main.square) || !next.board[owner].has(reply.to) || !next.board.has(main.origin)) return false;
  const guards = attackersOf(next, main.square, owner);
  return guards.length === 1 && guards[0] === reply.to;
}

function describeMissedWin(start: Chess, sans: string[], text: string): string | null {
  const main = mainCapture(capturesOf(start, sans, start.turn), text);
  if (!main || main.index === 0) return `${text} with ${sans[0]}`;
  const double = findDoubleAttack(start, sans, main);
  if (double) return `${text} with ${double.index > 0 ? `${sans[0]}, followed by ` : ''}${sans[double.index]}, which ${double.text}`;
  const role = main.target.split(' ')[1];
  const own = sans.slice(1, main.index).filter((_, i) => i % 2 === 1);
  const [first, second] = [readSan(start, sans[0]), main.index === 2 ? sans[2] : undefined];
  const free = first && !capturedRole(start, first) && withTurn(playOn(start, first), start.turn);
  // Rxa8 is no part of the plan when only a weak reply makes it possible
  if (second && free && !playOn(start, first).isCheck() && !readSan(free, second) && !sans[1].replace(/\W+$/, '').endsWith(second.replace(/\W+$/, '').slice(-2))) return null;
  const later = own.length === 0 ? `followed by ${main.san}` : own.length === 1 ? `followed by ${own[0]} and then ${main.san}` : `and later ${main.san}`;
  return `${text} with ${sans[0]}, ${later}${text.includes(role) ? '' : `, which takes ${main.target}`}`;
}

/** The reason as a part of a sentence that starts with the move, without a period at the end. */
function describeReason(reason: MoveReason, move: PlayedMove): string | null {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const played = start && readMove(start, move.uci);
  if (!start || !next || !played) return null;
  const { kind, text } = reason;
  const sans = movesIn(reason.proof ?? reason.line);
  if (['lets', 'spoils', 'better', 'ignores'].includes(kind)) return text;
  if (kind === 'loses') return describeLoss(start, played, next, sans, text);
  if (kind === 'allows mate' && sans.length === 1) return `allows checkmate with ${sans[0]}`;
  if (kind === 'allows mate' || kind === 'misses mate') return `${text}, starting with ${sans[0]}`;
  const goal = (name: string): string => (name === 'mate' ? (sans.length > 2 ? `checkmate, starting with ${sans[1]}` : `checkmate with ${sans[1]}`) : name === 'to promote' ? 'to promote a pawn' : `${name} with ${sans[1]}`);
  if (reason.deed) return kind === 'threat' ? `lets ${nameOf(next.turn)} play ${sans[0]}, which ${reason.deed}` : `misses ${sans[0]}, which ${reason.deed}`;
  if (kind === 'threat') {
    const goalText = goal(/threat (to .*)$/.exec(text)?.[1] ?? 'mate');
    const reply = readSan(next, sans[0]);
    const now = reply && departed(start, played, reply);
    return `lets ${nameOf(next.turn)} play ${sans[0]}, which threatens ${goalText}${now ? ` ${now}` : ''}`;
  }
  if (kind === 'draw') return sans[0] ? `${text} with ${sans[0]}` : text;
  const threat = /^misses a move that threatens (.*)$/.exec(text);
  if (threat) return `misses ${sans[0]}, which threatens ${goal(threat[1])}`;
  return text.includes('chance to win') || text.includes('promotion') ? describeMissedWin(start, sans, text) : `${text} with ${sans[0]}`;
}

/** "The move Rd2 is a blunder because it loses a rook." */
function openMistake(san: string, verdict: string, reason: MoveReason, move: PlayedMove): string | null {
  const said = describeReason(reason, move);
  if (!said) return null;
  const name = verdict.toLowerCase();
  const start = `The move ${san} is ${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`;
  if (!reason.isMinor) return `${start} because it ${said}.`;
  const better = /^misses (\S+), (?:which|with the idea of) (.*)$/.exec(said);
  if (!better) return `${start}. It ${said}.`;
  if (reason.also) return `${start}. It ${reason.also}. The better move ${better[1]} ${said.includes(', with the idea of ') ? 'prepares ' : ''}${better[2]}.`;
  return `${start}. The better move ${better[1]} ${said.includes(', with the idea of ') ? 'prepares ' : ''}${better[2]}.`;
}

/** Win chance that a stopped or a new threat has to be worth. */
const MIN_CHANCE = 12;
/** Hundredths of a pawn. In a won or lost position, even a piece hardly changes the win chance. */
const MIN_JUMP = 200;
const pointsFor = (score: EngineScore, side: Color): number => (score.type === 'mate' ? 0 : side === 'white' ? score.value : -score.value);
const MAX_MATE = 3;
/** Win chance that the other side would get with the move that is no longer good. */
const MIN_COVERED = 6;
const MIN_SIMPLE_WEIGHT = 1.2;
/** A smaller purpose says less than what the move makes possible. */
const MIN_PLAIN_WEIGHT = 1.6;
/** These need no search: they hold on the board right after the move. */
const PROVEN: PurposeKind[] = ['wins', 'trade', 'saves', 'defends', 'develops', 'castles', 'pins', 'blocks', 'offers', 'answers'];

/** After a trade: "Then hxg4 takes the queen on g4." Null when the next move takes nothing more than a pawn. */
function nextCapture(next: Chess, line: string[], square: Square): string | null {
  const back = readMove(next, line[0]);
  if (!back) return null;
  const pos = next.clone();
  pos.play(back);
  const move = readMove(pos, line[1]);
  const role = move && capturedRole(pos, move);
  if (!role || role === 'pawn') return null;
  if (line[2]?.slice(2, 4) === line[1].slice(2, 4) && role === pos.board.getRole(move.from)) return `Then ${makeSan(pos, move)} trades ${role}s.`;
  return `Then ${makeSan(pos, move)} takes ${move.to === square ? `the ${role} there` : `the ${role} on ${makeSquare(move.to)}`}.`;
}

/** "Black can give check again and again, which is a draw." The lines of Stockfish stop just before the position repeats, so look at the king. */
function findPerpetual(start: Chess, line: string[], score: EngineScore): string | null {
  if (score.type !== 'cp' || score.value !== 0) return null;
  const { all } = followLine(start, line);
  const checked = all.filter((_, i) => i % 2 === 1);
  const kings = all.filter((_, i) => i > 0 && i % 2 === 0).map((pos) => pos.board.kingOf(opposite(start.turn)));
  const isRunning = checked.length >= 3 && checked.slice(-3).every((pos) => pos.isCheck());
  return isRunning && kings.slice(0, -1).includes(kings.at(-1)) ? `${nameOf(start.turn)} can give check again and again.` : null;
}

/** What a normal move does: it takes something, gets out of check or develops. Null when there is nothing to tell. */
function openSimpleMove(san: string, start: Chess, played: NormalMove, next: Chess, line: string[]): string | null {
  const reply = readMove(next, line[0]);
  const mover = nameOf(start.turn);
  if (countMoves(start) === 1) return start.isCheck() ? `${san} is the only legal move, because ${mover} is in check.` : `${san} is the only legal move.`;
  const captured = capturedRole(start, played);
  if (captured) {
    const isTakenBack = reply?.to === played.to;
    const isLevel = !isTakenBack && balance(start, start.turn) < 0 && balance(next, start.turn) === 0;
    const guard = isTakenBack ? null : pinnedGuard(next, played.to);
    const hit = isTakenBack || isLevel ? undefined : purposesOf(start, played).find(({ kind, weight }) => ['attacks', 'fork'].includes(kind) && weight >= 2.8);
    const then = isTakenBack ? nextCapture(next, line, played.to) : null;
    const attacked = isTakenBack && !then && captured !== 'pawn' ? attackedByCaptured(start, played) : '';
    const deed = hit ? (hit.text.startsWith('gives check and ') ? `, gives check and ${hit.text.slice('gives check and '.length)}` : ` and ${hit.text}`) : '';
    const role = roleAt(start, played.from);
    if (isTakenBack && !then && role !== 'king' && worthOf(role) - worthOf(captured) >= 2) return `${san} gives up the ${role} for the ${captured} on ${makeSquare(played.to)}, and ${nameOf(next.turn)} takes back with ${makeSan(next, reply)}.`;
    // The side with a piece more likes a queen trade
    if (isTakenBack && !then && role === 'queen' && captured === 'queen') return `${san} trades queens${balance(start, start.turn) >= 3 ? ' to make things simpler' : ''}, and ${nameOf(next.turn)} takes back with ${makeSan(next, reply)}.${losesCastling(next, reply)}`;
    const isFree = !hit && !isTakenBack && !isLevel && captured !== 'pawn' && isUndefended(start, played.to);
    return `${san} takes the ${isFree ? 'unprotected ' : ''}${captured} on ${makeSquare(takenAt(start, played))}${attacked}${deed}${isTakenBack ? `, and ${nameOf(next.turn)} takes back with ${makeSan(next, reply)}` : isLevel ? ', so material is even again' : ''}.${guard ? ` ${guard}` : then ? ` ${then}` : ''}${losesCastling(next, reply)}`;
  }
  if (start.isCheck()) return `${san} gets out of check.`;
  const falls = fallenIn(next, line);
  const [purpose] = purposesOf(start, played).filter(({ kind, square }) => !(kind === 'defends' && falls.includes(square!)));
  const plan = ideaOf(start, [makeUci(played), ...line], () => false);
  const isPlain = !purpose || purpose.weight < MIN_PLAIN_WEIGHT;
  if (isPlain && plan?.kind === 'plan' && !plan.text.startsWith('K') && plan.text.includes('which ') && !next.isCheck()) return `${san} prepares ${plan.text}.`;
  const push = preparesPush(start, [makeUci(played), ...line]);
  if (push && purpose?.kind === 'develops') return `${san} ${purpose.text} and ${push}.`;
  const small = (isPlain ? (makesRoom(start, [makeUci(played), ...line]) ?? push) : null) ?? (purpose && purpose.weight >= MIN_SIMPLE_WEIGHT ? purpose.text : smallPurpose(start, played)) ?? (isPlain ? (makesRoom(start, [makeUci(played), ...line], true) ?? headsFor(start, [makeUci(played), ...line])) : null);
  // A pawn that falls anyway is no goal
  const own = /^(?:brings the king closer to its own|supports|adds protection to) .* on (\w\d)$/.exec(small ?? '')?.[1];
  const isKept = parseUci(line[1] ?? '')?.to === parseSquare(own ?? '') && line[1]?.slice(0, 2) === makeSquare(played.to);
  const deed = own && !isKept && falls.some((square) => makeSquare(square) === own) ? null : small;
  if (deed && deed !== 'gives check') return `${san} ${deed}.`;
  if (plan?.kind === 'plan') return deed ? `${san} gives check and prepares ${plan.text}.` : `${san} prepares ${plan.text}.`;
  return deed && `${san} ${deed}.${losesCastling(next, reply)}`;
}

/** The squares where the other side takes something in the first moves of a line. */
function fallenIn(next: Chess, line: string[]): Square[] {
  const { all, moves } = followLine(next, line.slice(0, 3));
  return moves.flatMap((move, i) => (all[i].turn === next.turn && capturedRole(all[i], move) ? [move.to] : []));
}

/** " After Kf8, Black can no longer castle." */
function losesCastling(next: Chess, reply: NormalMove | null): string {
  if (!reply || !next.isCheck() || next.board.getRole(reply.from) !== 'king' || !next.castles.castlingRights.intersects(next.board[next.turn])) return '';
  return ` After ${makeSan(next, reply)}, ${nameOf(next.turn)} can no longer castle.`;
}

/** "Re6+ gives up the rook: after Bxe6, Qxe6+ attacks the king and the rook on g8 at once." */
function describeSacrifice(san: string, start: Chess, played: NormalMove, next: Chess, line: string[]): string | null {
  const reply = readMove(next, line[0]);
  const role = start.board.getRole(played.from);
  const captured = capturedRole(start, played);
  if (!reply || reply.to !== played.to || !role || role === 'pawn' || role === 'king') return null;
  if (PIECE_VALUES[role] - (captured ? PIECE_VALUES[captured] : 0) < 2) return null;
  const pos = next.clone();
  pos.play(reply);
  const second = readMove(pos, line[1]);
  const target = line[3] ? parseSquare(line[3].slice(2, 4)) : undefined;
  const double = second && target !== undefined ? doubleAttack(pos, second, target) : null;
  return second && double ? `${san} gives up the ${role}: after ${makeSan(next, reply)}, ${makeSan(pos, second)} ${double}.` : null;
}

/** What a threat wins. A capture of a protected piece is a trade, and after a long line only the first piece is sure. */
function isGivenUp(pos: Chess, line: string[]): boolean {
  const { all, moves } = followLine(pos, line.slice(0, 6));
  const taken = [2, 4].find((i) => moves[i] && !['pawn', undefined].includes(capturedRole(all[i], moves[i])));
  return taken !== undefined && moves[taken - 1].to === moves[taken].to && capturedRole(all[taken - 1], moves[taken - 1]) === undefined && moves[taken - 1].from !== moves[0].to && !all[taken - 1].isCheck();
}

function threatGain(pos: Chess, move: NormalMove, line: string[]): string | null {
  const gain = namedGain(pos, line);
  const role = capturedRole(pos, move);
  // A quiet move that wins a pawn later is no threat that a reader sees
  if (!role && gain && ONLY_PAWNS.test(gain) && !makeSan(pos, move).endsWith('+')) return null;
  // Bd6+ wins a knight only because White gives it up to stop something worse
  if (gain && !role && !ONLY_PAWNS.test(gain) && isGivenUp(pos, line)) return null;
  // Qe2 wins the knight that it attacks, also when it is traded for a bishop later
  const hit = role ? undefined : purposesOf(pos, move).find(({ kind }) => kind === 'attacks')?.square;
  if (gain && hit !== undefined && /^a (?:knight|bishop)$/.test(gain)) return nameTaken(gain, pos.board.getRole(hit));
  // e7 attacks the rook, so it is no threat to win a knight
  if (gain && hit !== undefined && /^a (?:knight|bishop) for /.test(gain) && ['rook', 'queen'].includes(roleAt(pos, hit))) return null;
  // After a check, only the piece that falls first is sure
  if (gain && !role && /^two (?!pawns)/.test(gain)) return gain.replace(/^two (\w+)s\b.*/, 'a $1');
  if (gain && role === 'pawn' && !ONLY_PAWNS.test(gain) && gain !== 'a new queen') {
    // Rxe4 takes a pawn. A rook that falls three moves later is not what it threatens
    const isPiece = ownCaptures(pos, line).some(({ index, isTraded, target }) => (index === 2 || index === 4) && !isTraded && !target.startsWith('the pawn'));
    const seen = purposesOf(pos, move).filter(({ kind }) => ['fork', 'attacks', 'hits pinned', 'pins', 'mate threat', 'opens'].includes(kind)).map(({ text }) => text).join(' ');
    const isSeen = makeSan(pos, move).endsWith('+') || /queen|rook|bishop|knight|checkmate/.test(seen);
    const isQueen = gain.includes('queen') && !seen.includes('queen') && !makeSan(pos, move).endsWith('+');
    if (!isPiece || !isSeen || isQueen) return isEnPrise(pos, move.to) ? 'a pawn' : null;
  }
  if (!gain || !role || role === 'pawn') return gain;
  if (!isEnPrise(pos, move.to)) return null;
  // Nxe7+ takes the queen, whatever falls later
  const taker = pos.board.getRole(move.from);
  if (role === 'queen') return line[1]?.slice(2, 4) === line[0].slice(2, 4) && taker !== 'queen' ? `the queen for a ${taker}` : 'the queen';
  // Nxc3 bxc3 Bxc3 wins a pawn, and not the knight
  const isBack = line[1]?.slice(2, 4) === line[0].slice(2, 4);
  if (isBack && worthOf(taker) >= worthOf(role)) return takingGain(pos, move.to) < 2 ? 'a pawn' : null;
  const isLong = (gain.includes(' and ') && !gain.includes(' for ')) || /^two (?!pawns)/.test(gain);
  return isLong ? `a ${role}` : nameTaken(gain, role);
}

/** A knight and a bishop can be traded later in the line. The reader sees the one that falls first. */
const nameTaken = (gain: string, role: string | undefined): string => (role === 'knight' || role === 'bishop' ? gain.replace(/^a (knight|bishop)\b/, `a ${role}`) : gain);

/** Rab8 does not win the pawn that dxe5 takes, when that pawn was already lost before. */
function wasWonAlready(start: Chess, line: string[], gain: string): boolean {
  const [first, , second] = followLine(start, line).moves;
  return ONLY_PAWNS.test(gain) && second !== undefined && capturedRole(start, first) === undefined && start.isLegal(second) && capturedRole(start, second) !== undefined && isEnPrise(start, second.to);
}

/** "attacks the queen on f6 and the bishop on b6 at once": how a quiet move wins something. */
function winningAttack(start: Chess, line: string[]): string | null {
  const { all, moves } = followLine(start, line);
  if (!moves[0] || capturedRole(start, moves[0])) return null;
  const [, reply, second] = moves;
  const taken = second && capturedRole(all[2], second) ? (reply.to === second.to ? reply.from : second.to) : undefined;
  return taken === undefined ? null : doubleAttack(start, moves[0], taken);
}

/** The captures of the side that moves first, in a line of Stockfish. */
function ownCaptures(start: Chess, line: string[]): Capture[] {
  const { all, moves } = followLine(start, line.slice(0, 6));
  return capturesOf(start, moves.map((move, i) => makeSan(all[i], move)), start.turn);
}

/** "attacks the rook on h1": the piece that falls later is attacked by the move itself. */
function hitTarget(start: Chess, played: NormalMove, line: string[]): string | null {
  const origins = ownCaptures(start, line).map(({ origin }) => origin);
  const hit = purposesOf(start, played).find(({ kind, square }) => ['attacks', 'fork', 'hits pinned', 'pins'].includes(kind) && square !== undefined && origins.includes(square));
  return hit ? nameTrap(hit.text, start, played) : null;
}

/** "Nxa8": the next move takes what the gain names. */
function nextTake(start: Chess, line: string[], gain: string): string | null {
  const next = ownCaptures(start, line).find(({ index }) => index === 2);
  const role = next?.target.split(' ')[1];
  const isTakingBack = line[1]?.slice(2, 4) === line[0].slice(2, 4);
  return next && role && !next.isTraded && !next.isLater && !isTakingBack && (gain.includes(role) || (gain.includes('exchange') && role === 'rook')) ? next.san : null;
}

/** What the move attacks is what falls. */
const isNamedIn = (gain: string, attack: string): boolean =>
  ONLY_PAWNS.test(gain) || [...attack.matchAll(/(\w+) on \w\d/g)].some(([, role]) => gain.includes(role) || (role === 'rook' && gain.includes('exchange')) || (/knight|bishop/.test(role) && /^(?:a|two) (?:knight|bishop)/.test(gain)));

/** The other side gives something later by choice, or it was there to take already. Then a quiet move did not win it. */
function isGift(start: Chess, line: string[], gain: string): boolean {
  const { all, moves } = followLine(start, line);
  if (!moves[0] || capturedRole(start, moves[0]) || moves[0].promotion) return false;
  if (nextTake(start, line, gain) === null) return !all[1]?.isCheck();
  if (start.isLegal(moves[2]) && isEnPrise(start, moves[2].to)) return true;
  // a4 does not win the pawn on e5 that Black leaves with the next move
  const passed = withTurn(all[1], start.turn);
  return !all[1].isCheck() && !(passed.isLegal(moves[2]) && isEnPrise(passed, moves[2].to));
}

/** A quiet move is only a threat when it attacks something itself. */
function isRealThreat(pos: Chess, move: NormalMove): boolean {
  if (capturedRole(pos, move) || move.promotion || makeSan(pos, move).endsWith('+')) return true;
  // Ng6 can be taken, but it opens the way to the queen
  const next = playOn(pos, move);
  const uncovered = [...next.board.pieces(next.turn, 'queen')].some((queen) => attackersOf(next, queen, pos.turn).some((from) => from !== move.to && !attackersOf(pos, queen, pos.turn).includes(from)));
  if (uncovered) return true;
  return purposesOf(pos, move).some(({ kind }) => ['fork', 'attacks', 'hits pinned', 'pins', 'mate threat'].includes(kind));
}

/** After 28. Rxa8 Nxa8, the threat of Nd2 is still there. */
async function isThreatLeft(start: Chess, line: string[], threat: NormalMove, loss: string, search: Search): Promise<boolean> {
  const { all, moves } = followLine(start, line.slice(0, 2));
  if (!moves[1] || !capturedRole(start, moves[0]) || moves[1].to !== moves[0].to || !all[2] || all[2].isCheck()) return false;
  const again = withTurn(all[2], opposite(start.turn));
  if (again.isCheck() || again.isEnd() || !again.isLegal(threat)) return false;
  const pv = (await search(makeFen(again.toSetup())))?.pvs[0];
  return pv !== undefined && pv.moves[0] === makeUci(threat) && threatGain(again, threat, pv.moves) === loss;
}

/** The same capture is still possible and nothing new protects the target. Then the move at most answers with something else. */
function isTargetLeft(start: Chess, line: string[], threat: NormalMove): boolean {
  const { all } = followLine(start, line.slice(0, 2));
  // Bh4+ Kd1 leaves the queen on b4 under attack
  const pos = all[1]?.isCheck() ? all[2] : all[1];
  const again = pos && withTurn(pos, opposite(start.turn));
  if (!again || again.isCheck() || again.isEnd() || !again.isLegal(threat) || !start.board[start.turn].has(threat.to)) return false;
  const isSame = again.board[start.turn].has(threat.to) && again.board.getRole(threat.to) === start.board.getRole(threat.to);
  return isSame && isEnPrise(again, threat.to) && attackersOf(again, threat.to, start.turn).length <= attackersOf(start, threat.to, start.turn).length;
}

/** c5 does not stop Bh6+ when that check still wins the knight. */
async function isStillWinning(next: Chess, threat: NormalMove, loss: string, search: Search): Promise<boolean> {
  if (next.isCheck() || !next.isLegal(threat)) return false;
  const pv = (await search(makeFen(playOn(next, threat).toSetup())))?.pvs[0];
  return pv !== undefined && threatGain(next, threat, [makeUci(threat), ...pv.moves]) === loss;
}

/** b4 does not stop a threat to win a knight while the knight on g5 is still under attack. */
function isPieceLeft(start: Chess, next: Chess, loss: string): boolean {
  const role = /^a (knight|bishop|rook)\b/.exec(loss)?.[1] as Role | undefined;
  if (!role || next.isCheck()) return false;
  const before = withTurn(start, next.turn);
  return [...start.board.pieces(start.turn, role)].some((square) => next.board.pieces(start.turn, role).has(square) && isEnPrise(before, square) && isEnPrise(next, square));
}

/** exf8=B Rxf8 loses the same as exf8=Q Rxf8, but nobody plays it. */
const asQueen = (move: NormalMove, line: string[]): NormalMove => (move.promotion && line[1]?.slice(2, 4) === makeSquare(move.to) ? { ...move, promotion: 'queen' } : move);

/** "covers c5, so that Nc5 does not work": what the other side would play if it could move first. */
async function findCovered(start: Chess, next: Chess, line: string[], score: EngineScore, search: Search): Promise<string | null> {
  if (start.isCheck() || next.isCheck()) return null;
  const free = withTurn(start, next.turn);
  if (free.isEnd() || free.isCheck()) return null;
  const pv = (await search(makeFen(free.toSetup())))?.pvs[0];
  const threat = pv && readMove(free, pv.moves[0]);
  // Its own piece on that square is no news
  if (!threat || threat.to === parseSquare(line[0]?.slice(2, 4) ?? '') || next.board[start.turn].has(threat.to) !== start.board[start.turn].has(threat.to) || !next.board.has(threat.from) || pv.moves[0] === line[0] || chanceOf(score, start.turn) - chanceOf(pv.score, start.turn) < MIN_COVERED) return null;
  const san = makeSan(free, threat);
  const target = capturedRole(free, threat);
  if (!next.isLegal(threat)) return target ? null : `stops ${nameOf(next.turn)} from playing ${san}`;
  const both = playOn(next, threat);
  if (capturedRole(next, threat) !== target || both.isEnd()) return null;
  if (isEnPrise(playOn(free, threat), threat.to) || !isEnPrise(both, threat.to)) {
    // c5 stops d5, because then cxd6 is strong
    if (target || roleAt(free, threat.from) !== 'pawn' || both.isCheck()) return null;
    const answer = (await search(makeFen(both.toSetup())))?.pvs[0]?.score;
    return answer && chanceOf(answer, start.turn) - chanceOf(score, start.turn) >= MIN_COVERED ? `stops ${nameOf(next.turn)} from playing ${san}` : null;
  }
  if (attackersOf(next, threat.to, start.turn).length <= attackersOf(start, threat.to, start.turn).length) return null;
  if (!target && roleAt(free, threat.from) === 'pawn') return `makes it harder for ${nameOf(next.turn)} to play ${san}`;
  return `${target ? `protects the ${target} on ${makeSquare(threat.to)}` : `covers ${makeSquare(threat.to)}`}, so that ${makeSan(next, threat)} does not work`;
}

/** An attack on the queen that has to be answered. */
const hitsQueen = (start: Chess, move: NormalMove): boolean => purposesOf(start, move).some(({ kind, text }) => kind === 'attacks' && text.startsWith('attacks the queen'));

/** What a good move wins, stops, threatens or does, as a full sentence. Null when it only makes a normal move. */
async function findDeed(san: string, move: PlayedMove, after: EngineEval, search: Search, isBetter = false): Promise<string | null> {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const [pv] = after.pvs;
  if (!start || !next || !pv || next.isEnd() || mateFor(after, start.turn) < 0) return null;
  const mover = start.turn;
  const opponent = opposite(mover);
  const chance = chanceOf(pv.score, mover);
  const line = [move.uci, ...pv.moves];
  const played = readMove(start, move.uci);
  const searchFrom = async (pos: Chess): Promise<EngineEval | null> => (pos.isCheck() || pos.isEnd() ? null : search(makeFen(pos.toSetup())));

  const mateIn = mateFor(after, mover);
  if (mateIn > 0) {
    const { all, moves } = followLine(next, pv.moves);
    const sans = moves.map((reply, i) => makeSan(all[i], reply));
    const end = sans[mateIn * 2 - 1]?.endsWith('#') ? sans[mateIn * 2 - 1] : null;
    if (mateIn === 1 && end) return `${san} forces checkmate: after ${sans[0]}, ${end} is mate.`;
    return mateIn <= MAX_MATE ? `${san} forces checkmate in ${mateIn} more ${mateIn === 1 ? 'move' : 'moves'}${end ? `, ending with ${end}` : ''}.` : null;
  }

  const perpetual = findPerpetual(start, line, pv.score);
  if (perpetual) return `${san} makes a draw, because ${perpetual}`;

  const sacrifice = played && describeSacrifice(san, start, played, next, pv.moves);
  if (sacrifice) return sacrifice;
  const gain = namedGain(start, line);
  const attacks = gain && played && !capturedRole(start, played) ? [winningAttack(start, line), hitTarget(start, played, line)].filter((text) => text !== null) : [];
  const how = attacks.find((text) => isNamedIn(gain!, text));
  // The queen gets away for something smaller
  const chased = how ? undefined : attacks.find((text) => / the queen on /.test(text));
  if (chased) return `${san} ${chased}.`;
  // A piece that takes back wins nothing
  const isTakingBack = start.halfmoves === 0 && start.epSquare === undefined && played !== null && capturedRole(start, played) !== undefined;
  if (gain && !wasWonAlready(start, line, gain) && (how || !isGift(start, line, gain))) {
    // Bb5 wins a pawn with Bxd3+, but the threat is checkmate
    if (played && !next.isCheck() && !capturedRole(start, played) && ONLY_PAWNS.test(gain)) {
      const mating = await searchFrom(withTurn(next, mover));
      const [first] = mating?.pvs[0]?.moves ?? [];
      const mate = mating ? mateFor(mating, mover) : 0;
      const threat = readMove(withTurn(next, mover), first);
      if (threat && mate > 0 && mate <= MAX_MATE) return `${san} threatens checkmate${mate === 1 ? ' with' : ', starting with'} ${makeSan(withTurn(next, mover), threat)}.`;
    }
    const isEven = played !== null && capturedRole(start, played) === 'pawn' && balance(start, mover) < 0 && balance(next, mover) === 0;
    // Re1+ skewers the queen, and only then a pawn walks in
    const {
      all,
      moves: [, answered, second],
    } = followLine(start, line.slice(0, 3));
    if (gain === 'a new queen' && !how && second && second.to !== answered.to && capturedRole(all[2], second) === 'queen' && worthOf(roleAt(all[2], second.from)) < worthOf('queen')) return `${san} wins the queen on ${makeSquare(second.to)}, because ${makeSan(all[2], second)} comes next.`;
    if (isTakingBack || gain === 'a new queen' || (isEven && ONLY_PAWNS.test(gain))) return null;
    const taken = played ? capturedRole(start, played) : undefined;
    // Bxd2 Kxd2 is a trade. What falls after it is the gain, and that has its own sentence
    if (played && taken && taken !== 'pawn' && !ONLY_PAWNS.test(gain) && pv.moves[0]?.slice(2, 4) === move.uci.slice(2, 4) && worthOf(taken) === worthOf(roleAt(start, played.from))) return null;
    const follow = how || taken ? null : nextTake(start, line, gain);
    // "attacks the knight on f3 and wins it for a pawn"
    const target = / the (\w+) on \w\d$/.exec(how ?? '')?.[1];
    // The attacked piece takes something of its own before it falls
    const [reply] = next.isEnd() ? [] : pv.moves;
    const answer = reply ? readMove(next, reply) : null;
    const eaten = answer ? capturedRole(next, answer) : undefined;
    if (answer && eaten && how?.endsWith(` on ${makeSquare(answer.from)}`) && worthOf(eaten) >= worthOf(roleAt(next, answer.from))) return `${san} ${how}.`;
    const won = nameTaken(gain, taken).replace(new RegExp(`^(?:a|the) ${target}\\b`), 'it');
    return `${san} ${how ? `${how} and ` : ''}wins ${won}${follow ? `, because ${follow} comes next` : ''}.`;
  }

  // A piece that is taken right away threatens nothing
  const isTaken = pv.moves[0]?.slice(2, 4) === move.uci.slice(2, 4);
  const withoutMove = withTurn(start, opponent);
  const threat = start.isCheck() ? null : await searchFrom(withoutMove);
  const [threatPv] = threat?.pvs ?? [];
  const threatMove = threatPv && readMove(withoutMove, threatPv.moves[0]);
  const mateThreat = threat ? mateFor(threat, opponent) : 0;
  // After a check, the same mate can still be there
  const isDelayed = async (): Promise<boolean> => {
    if (mateThreat <= 0 || !next.isCheck()) return false;
    const reply = readMove(next, pv.moves[0]);
    const again = reply && withTurn(playOn(next, reply), opponent);
    if (!again || again.isCheck()) return false;
    const scores = mateThreat === 1 ? null : await searchFrom(again);
    return scores ? mateFor(scores, opponent) > 0 : hasMateInOne(again);
  };
  // Both queens go, so nobody stops a threat to a queen
  const isQueenTrade = played !== null && capturedRole(start, played) === 'queen' && roleAt(start, played.from) === 'queen' && pv.moves[0]?.slice(2, 4) === move.uci.slice(2, 4);
  const isFallen = threatPv !== undefined && threatMove !== null && pv.moves[0]?.slice(2, 4) === threatPv.moves[0].slice(2, 4);
  const stops = async (isBig: boolean): Promise<string | null> => {
    if (!threat || !threatMove || isQueenTrade || (threatPv.moves[0] === pv.moves[0] && mateThreat !== 1) || (!isBig && mateThreat <= 0) || (await isDelayed())) return null;
    const name = makeSan(withoutMove, asQueen(threatMove, threatPv.moves));
    const caught = played && !isTaken ? capturedRole(start, played) : undefined;
    const also = caught ? `takes the ${caught} on ${makeSquare(takenAt(start, played!))} and ` : '';
    if (mateThreat > 0 && mateThreat <= MAX_MATE) return `${san} ${also}stops the threat of checkmate with ${name}.`;
    const loss = isFallen ? null : threatGain(withoutMove, threatMove, threatPv.moves);
    // The attacked piece goes away with check, and what comes next says more
    if (played && next.isCheck() && threatMove.to === played.from) return null;
    if (played && loss && ONLY_PAWNS.test(loss) && hitsQueen(start, played)) return null;
    const isReal = loss !== null && isRealThreat(withoutMove, threatMove) && (isBetter || !(isTargetLeft(start, line, threatMove) || isPieceLeft(start, next, loss))) && !(await isThreatLeft(start, line, threatMove, loss, search)) && !(await isStillWinning(next, threatMove, loss, search));
    return isReal ? `${san} ${also}stops ${nameOf(opponent)}'s threat of ${name}${loss === 'a new queen' ? '' : `, which would win ${loss}`}.` : null;
  };
  const stopped = await stops(threatPv !== undefined && chance - chanceOf(threatPv.score, mover) >= MIN_CHANCE);
  if (stopped) return stopped;

  // The other side would take the piece, so the move saves it too
  const role = played && start.board.getRole(played.from);
  const isSaving = played !== null && !capturedRole(start, played) && purposesOf(start, played).some(({ kind }) => kind === 'saves') && (threatPv?.moves.slice(0, 5).some((uci, i) => i % 2 === 0 && uci.slice(2, 4) === makeSquare(played.from)) ?? false);
  const taken = played ? capturedRole(start, played) : undefined;
  const saves = isSaving ? `moves the ${role} out of danger and ` : played && taken && taken !== 'pawn' && !isTakingBack ? `takes the ${taken} on ${makeSquare(takenAt(start, played))} and ` : '';
  const again = withTurn(next, mover);
  const plan = next.isCheck() || isTaken ? null : await searchFrom(again);
  const [planPv] = plan?.pvs ?? [];
  const planMove = planPv && readMove(again, planPv.moves[0]);
  if (plan && planMove && planPv) {
    const name = makeSan(again, asQueen(planMove, planPv.moves));
    const mate = mateFor(plan, mover);
    if (mate > 0 && mate <= MAX_MATE) return `${san} ${saves}threatens checkmate${mate === 1 ? ' with' : ', starting with'} ${name}.`;
    const win = threatGain(again, planMove, planPv.moves);
    const jump = pointsFor(planPv.score, mover) - pointsFor(pv.score, mover);
    // Kg7 attacks the rook itself. The check that comes first is only a detail
    const hit = played ? purposesOf(start, played).find(({ kind, weight }) => kind === 'attacks' && weight >= 2.8) : undefined;
    const isHit = win !== null && hit !== undefined && planMove.to !== hit.square && win.includes(/ the (\w+) on /.exec(hit.text)?.[1] ?? '-');
    if (win && !isHit && (chanceOf(planPv.score, mover) - chance >= MIN_CHANCE || jump >= MIN_JUMP)) return `${san} ${saves}threatens ${name}${win === 'a new queen' ? '' : `, which would win ${win}`}.`;
  }
  // In a won or lost position, a quiet move can still save a piece
  const isQuiet = taken === undefined && !next.isCheck() && threatPv !== undefined && pv.score.type === 'cp';
  const saved = isQuiet && (await stops(mateThreat > 0 || pointsFor(pv.score, mover) - pointsFor(threatPv.score, mover) >= MIN_JUMP));
  if (saved) return saved;
  const idea = ideaOf(start, line, ({ kind }) => ['wins', 'air', 'develops', 'castles', 'plan'].includes(kind));
  return idea && idea.kind !== 'plan' && idea.weight >= 1.9 && !(played && capturedRole(start, played)) ? `${san} ${idea.kind === 'saves' ? '' : saves}${idea.text}.` : null;
}

/** "threatens Nxc7, which would win a rook" as "threatens to win a rook with Nxc7", for behind "which". */
export const nameWin = (text: string): string =>
  text.replace(/ ?\bthreatens (\S+), which would win (.*?)(\.?)$/, (found, san, gain, end) => `${found.startsWith(' ') ? ' ' : ''}threatens to win ${gain} with ${san}${end}`).replace(/ threat of (\S+), which would win (.*?)(\.?)$/, ' threat to win $2 with $1$3');

/** True for many moves, so a move of the other side that it prevents says more. */
const IS_GENERIC = /^\S+ (?:opens the way for|gives the|takes space|gains space|pushes a pawn|makes room for [RQ])/;

/** The first sentence about a good move. */
export async function openGoodMove(san: string, move: PlayedMove, after: EngineEval, search: Search): Promise<string | null> {
  const start = readFen(move.fenBefore);
  const deed = start && countMoves(start) === 1 ? null : await findDeed(san, move, after, search);
  if (deed && start?.isCheck() && !deed.includes('checkmate in') && !deed.includes('blocks the check')) return deed.replace(`${san} `, `${san} gets out of check${/ and (?:wins|threatens) /.test(deed) ? ',' : ' and'} `);
  if (deed) return deed;
  const next = readFen(move.fenAfter);
  const played = start && readMove(start, move.uci);
  if (!start || !next || !played) return null;
  const simple = openSimpleMove(san, start, played, next, after.pvs[0]?.moves ?? []);
  const isGeneric = simple !== null && IS_GENERIC.test(simple) && !/ which /.test(simple);
  if (simple === null || isGeneric) {
    const [pv] = after.pvs;
    const covered = pv && !capturedRole(start, played) ? await findCovered(start, next, pv.moves, pv.score, search) : null;
    if (covered || !simple) return covered && `${san} ${covered}.`;
  }
  const isBareTrade = / takes back with \S+\.$/.test(simple);
  const then = isBareTrade ? await followTrade(next, after, search) : null;
  return then ? `${simple} Then ${then}` : simple;
}

/** What the trade was for: the deed of the next move, "Qg4 attacks the rook on e6." */
async function followTrade(next: Chess, after: EngineEval, search: Search): Promise<string | null> {
  const [pv] = after.pvs;
  const back = readMove(next, pv.moves[0]);
  const pos = back && playOn(next, back);
  const second = pos && !pos.isCheck() ? readMove(pos, pv.moves[1]) : null;
  if (!pos || !second) return null;
  const move = { fenBefore: makeFen(pos.toSetup()), fenAfter: makeFen(playOn(pos, second).toSetup()), uci: pv.moves[1] };
  return findDeed(makeSan(pos, second), move, { ...after, fen: move.fenAfter, pvs: [{ ...pv, moves: pv.moves.slice(2) }] }, search);
}

/** Why a move is a mistake: what the lines of Stockfish show, then a threat, then what the moves are for. */
export async function findReason(move: PlayedMove, before: EngineEval, after: EngineEval, search: Search): Promise<MoveReason | null> {
  return findMoveReason(move, before, after) ?? (await findThreatReason(move, before, after, search)) ?? findPurposeReason(move, before, after, search);
}

/** A smaller plan does not tell why a move is the best one. */
const MIN_PLAN_WEIGHT = 2;

/** The best move gives check, and after the answer the same mate is there again. */
function isOnlyDelayed(after: Chess, line: string[]): boolean {
  const reply = after.isCheck() ? readMove(after, line[1]) : null;
  if (!reply) return false;
  const pos = after.clone();
  pos.play(reply);
  return !pos.isEnd() && !pos.isCheck() && hasMateInOne(withTurn(pos, after.turn));
}

/** What the best move does, as far as the board alone proves it: "Nd6 moves the knight out of danger". */
function describeBest(move: PlayedMove, before: EngineEval, reply: EngineEval, isGood = false): string | undefined {
  const start = readFen(move.fenBefore);
  const line = before.pvs[0]?.moves ?? [];
  const best = start && readMove(start, line[0]);
  const played = start && readMove(start, move.uci);
  if (!start || !best || !played) return undefined;
  const keyOf = ({ kind, square }: Purpose): string => (kind === 'wins' || kind === 'attacks' ? `${kind} ${square}` : kind);
  const own = new Set(purposesOf(start, played).map(keyOf));
  // The played move saves that piece too
  const next = readFen(move.fenAfter);
  if (next?.board[start.turn].has(best.from) && !isEnPrise(next, best.from)) own.add('saves');
  const find = (isProven: boolean): string | null => {
    const idea = ideaOf(start, line, (purpose) => own.has(keyOf(purpose)) || (isProven && !PROVEN.includes(purpose.kind)));
    return idea && (idea.kind === 'plan' ? !isProven && idea.weight >= MIN_PLAN_WEIGHT ? `prepares ${idea.text}` : null : idea.text);
  };
  const passed = withTurn(start, opposite(start.turn));
  const after = start.clone();
  after.play(best);
  if (!start.isCheck() && !passed.isCheck() && hasMateInOne(passed) && !after.isEnd() && !hasMateInOne(after) && !isOnlyDelayed(after, line)) return `${makeSan(start, best)} stops the threat of checkmate`;
  // Moves of the other side in the lines without the best move
  const others = [reply.pvs[0]?.moves ?? [], ...before.pvs.slice(1).map(({ moves }) => moves.slice(1))].flatMap((moves) => moves.filter((_, i) => i % 2 === 0).slice(0, 3));
  const isUsed = (from: Square, to: Square): boolean => others.some((uci) => uci.slice(0, 4) === makeSquare(from) + makeSquare(to));
  const plain = (isGood ? null : find(true)) ?? find(false);
  // Both ways to castle connect the rooks
  const ownPurpose = (): string | null => {
    const small = smallPurpose(start, best, isUsed);
    return small !== null && played && small === smallPurpose(start, played, isUsed) ? null : small;
  };
  // Ng5 is not in the lines, but it would attack something
  const takenSquare = (): string | null => {
    const small = smallPurpose(start, best);
    return small?.startsWith('takes the square ') && small !== smallPurpose(start, played) ? small : null;
  };
  const found = (plain && plain !== 'gives the king room to move' ? plain : null) ?? makesRoom(start, line, false, played) ?? plain ?? ownPurpose() ?? makesRoom(start, line, true, played) ?? headsFor(start, line) ?? takenSquare();
  const text = found && nameTrap(found, start, best);
  // More room is true, but it does not tell why the move is better
  const said = text && text !== 'gives check' && !text.endsWith('more room') ? text : followUp(start, line, played);
  // Next to a good move, a king that has one square is no reason
  return said && !(isGood && /^forces the king to \w\d$/.test(said)) ? `${makeSan(start, best)} ${said}` : undefined;
}

/** Good ideas that most moves have. They do not tell why this one is better. */
const IS_GENERAL = /^\S+ (?:develops|brings|gives|gains|supports|prepares)/;

/** Win chance that a stopped threat may cost after the played move, before the best reply counts as something else. */
const SAME_THREAT = 6;

/**
 * What the better move wins, stops or threatens, proven by a short search. The board alone only shows the smaller things.
 * `known` is what the board shows, and `opening` tells why the played move is bad.
 */
async function proveBest(move: PlayedMove, before: EngineEval, after: EngineEval, opening: string, known: string | undefined, search: Search): Promise<string | undefined> {
  const start = readFen(move.fenBefore);
  const played = readFen(move.fenAfter);
  const [pv] = before.pvs;
  const best = start && readMove(start, pv?.moves[0]);
  if (!start || !played || !best || known?.endsWith('stops the threat of checkmate')) return known;
  const san = makeSan(start, best);
  if (opening.includes(` ${san}`)) return known;
  if (known?.endsWith('out of danger') && !opening.includes(` on ${makeSquare(best.from)}`)) {
    // The board shows an attack, but Stockfish may never take the piece
    const passed = withTurn(start, opposite(start.turn));
    const line = passed.isCheck() ? null : (await search(makeFen(passed.toSetup())))?.pvs[0]?.moves;
    if (line && !line.slice(0, 5).some((uci, i) => i % 2 === 0 && uci.slice(2, 4) === makeSquare(best.from))) return proveBest(move, before, after, opening, undefined, search);
  }
  const free = capturedRole(start, best);
  if (free && free !== 'pawn' && isUndefended(start, best.to) && !(played.board.has(best.to) && parseUci(move.uci)?.to === best.to)) return `${san} takes the unprotected ${free} on ${makeSquare(best.to)}`;
  if (known?.startsWith(`${san} takes the `) && parseUci(move.uci)?.to !== best.to && isEnPrise(start, best.to) && namedGain(start, pv.moves)) return known;
  const found = await findKeySquare(move, before, after, search);
  // A capture is there to take something
  const key = free && found?.text.startsWith('keeps the ') ? null : found;
  if (key?.isWeak && opening.includes('allows ')) return `${san} ${key.text}`;
  // The opening tells what the reply does already
  const tail = / so that (\S+) does not work$/.exec(key?.text ?? '')?.[1];
  if (key && !key.isWeak && !key.text.includes('less strong')) {
    const [deed] = key.text.split(', so that ');
    const hit = /^\S+ (attacks the (?:queen|rook|bishop|knight) on \w\d)$/.exec(known ?? '')?.[1];
    if (hit && deed.startsWith('protects ')) return `${san} ${hit} and ${deed}`;
    return `${san} ${tail && opening.includes(tail) ? deed : key.text}`;
  }
  const next = start.clone();
  next.play(best);
  const deed = await findDeed(san, { fenBefore: move.fenBefore, fenAfter: makeFen(next.toSetup()), uci: pv.moves[0] }, { ...before, pvs: [{ ...pv, moves: pv.moves.slice(1) }] }, search, true);
  const stopped = /stops (White|Black)'s threat of ([^\s,]+?)(?:, which would win (.*))?\.$/.exec(deed ?? '');
  if (stopped) {
    const [, side, threat, gain] = stopped;
    const answer = readSan(played, threat);
    if (!answer || !isStillThreat(played, answer) || pv.moves[1] === makeUci(answer)) return known;
    // The played move has to leave the threat alive, or this is not the difference
    const isReply = after.pvs[0]?.moves[0] === makeUci(answer);
    if (!isReply) {
      const hit = played.clone();
      hit.play(answer);
      const scores = hit.isEnd() ? null : await search(makeFen(hit.toSetup()));
      if (!scores?.pvs[0] || chanceOf(scores.pvs[0].score, start.turn) > chanceOf(after.pvs[0]?.score, start.turn) + SAME_THREAT) return known;
    }
    const name = makeSan(played, answer);
    if (!opening.includes(name)) return `${san} stops ${side}'s threat ${gain ? `to win ${gain} with` : 'of'} ${name}`;
    const small = known?.slice(san.length + 1).replace(/ out of danger and attacks .*$/, ' out of danger');
    // Protecting the piece already tells how the threat is stopped
    if (/^(?:protects|blocks the attack on) /.test(small ?? '') && small!.endsWith(` on ${makeSquare(answer.to)}`)) return known;
    return `${san} ${small && !/^(?:prepares|stops) /.test(small) ? `${small}, ` : ''}stops the threat of ${name}`;
  }
  if (!key && (!known || IS_GENERIC.test(known)) && !free && !next.isCheck()) {
    const covered = await findCovered(start, next, pv.moves.slice(1), pv.score, search);
    const [push] = after.pvs[0]?.moves ?? [];
    const answer = push ? readMove(played, push) : null;
    if (covered && answer && covered.endsWith(` ${makeSan(played, answer)}`)) return `${san} ${covered}`;
  }
  if (key && !key.isWeak && (!known || IS_GENERAL.test(known)) && !opening.includes('now that')) return `${san} ${key.text}`;
  if (known && [' protects ', ' blocks the attack ', ' takes the '].some((verb) => known.startsWith(`${san}${verb}`)) && !known.startsWith(`${san} takes the pawn`) && !deed?.includes('checkmate')) return known;
  const threatens = / (threatens (?:checkmate(?: with |, starting with ))?[^\s,]+(?:, which would win .*)?)\.$/.exec(deed ?? '')?.[1];
  if (threatens && !played.isCheck()) {
    // The same threat after the played move makes no difference
    const again = withTurn(played, start.turn);
    const name = /(?:with |starting with |threatens )(\S+?)(?:,|$)/.exec(threatens)?.[1] ?? '';
    const same = again.isCheck() || again.isEnd() ? null : readSan(again, name);
    const scores = same ? await search(makeFen(again.toSetup())) : null;
    if (same && scores?.pvs[0]?.moves[0] === makeUci(same) && (!threatens.includes('checkmate') || mateFor(scores, start.turn) > 0)) return known;
  }
  return threatens ? `${san} ${threatens.replace(/^threatens (\S+), which would win (.*)$/, 'threatens to win $2 with $1')}` : key?.isWeak && (!known || IS_GENERAL.test(known)) ? `${san} ${key.text}` : known;
}

export interface CodeText {
  /** Why the move is good or bad. */
  opening: string;
  /** Who stands better, and the best move. */
  closing: string;
}

const isMistake = (verdict: string): boolean => ['Inaccuracy', 'Mistake', 'Blunder'].includes(verdict);

/** The better move stops the reply, so the played move allows it. */
function describeAllowed(plain: string, move: PlayedMove, after: EngineEval, proven: string | undefined): string | null {
  const next = readFen(move.fenAfter);
  const reply = next && readMove(next, after.pvs[0]?.moves[0]);
  if (!next || !reply || !proven) return null;
  const san = makeSan(next, reply);
  const isStopped = proven.endsWith(' from castling') || proven.includes(`so that ${san} `) || proven.endsWith(`out of ${makeSquare(reply.to)}`) || proven.endsWith(` to play ${san}`);
  if (!isStopped) return null;
  const idea = ideaOf(next, after.pvs[0].moves, ({ kind }) => kind === 'plan' || COMMON_REPLIES.includes(kind));
  return `${plain} because it lets ${nameOf(next.turn)} play ${san}${idea && idea.kind !== 'plan' && idea.weight >= MIN_SIMPLE_WEIGHT ? `, which ${idea.text}` : ''}.`;
}

/** "gives up a bishop for two pawns": the piece is taken, and only pawns come back. */
function describeGift(move: PlayedMove, after: EngineEval): string | null {
  const [start, next] = [readFen(move.fenBefore), readFen(move.fenAfter)];
  const played = start && readMove(start, move.uci);
  if (!start || !next || !played) return null;
  const role = roleAt(start, played.from);
  const line = followLine(next, after.pvs[0]?.moves.slice(0, 6) ?? []);
  if (!['knight', 'bishop'].includes(role) || line.moves[0]?.to !== played.to) return null;
  // Only the captures that follow each other belong to the deal
  const plain = line.moves.findIndex((other, i) => capturedRole(line.all[i], other) === undefined);
  const plies = plain < 0 ? line.moves.length : plain;
  const { pieces, promotions } = changes({ all: [start, ...line.all], moves: [played, ...line.moves] }, plies + 1, start.turn);
  const pawns = pieces.get('pawn') ?? 0;
  const isOnlyPiece = [...pieces].every(([piece, count]) => piece === 'pawn' || count === (piece === role ? -1 : 0));
  return promotions === 0 && isOnlyPiece && (pawns === 1 || pawns === 2) ? `gives up a ${role} for ${pawns === 1 ? 'a pawn' : 'two pawns'}` : null;
}

/** Code finds no reason: tell only what Stockfish shows. In that case a language model makes up a reason. */
async function writePlainText(input: Omit<ClosingInput, 'opening' | 'instead'>, search: Search): Promise<CodeText | null> {
  const { after, before, move, san, verdict } = input;
  if (isMistake(verdict)) {
    const plain = `The move ${san} is ${verdict === 'Inaccuracy' ? 'an' : 'a'} ${verdict.toLowerCase()}`;
    const known = describeBest(move, before, after);
    const proven = await proveBest(move, before, after, plain, known, search);
    // The threat that only the better move stops is the reason
    const ignored = /^(\S+) stops (.*?'s threat) (?:to win (.*) with|of) (\S+)$/.exec(proven ?? '');
    const opening = ignored ? `${plain} because it does not stop ${ignored[2]} of ${ignored[4]}${ignored[3] ? `, which wins ${ignored[3]}` : ''}.` : `${plain}.`;
    const small = known && !/ (?:prepares|stops) /.test(known) ? `${known.replace(/ out of danger and attacks .*$/, ' out of danger')},` : ignored?.[1];
    const gift = describeGift(move, after);
    if (gift) {
      const said = `${plain} because it ${gift}.`;
      return { opening: said, closing: writeClosing({ ...input, opening: said, instead: proven }) ?? '' };
    }
    const allowed = ignored ? null : describeAllowed(plain, move, after, proven);
    if (allowed) return { opening: allowed, closing: writeClosing({ ...input, opening: allowed, instead: proven }) ?? '' };
    const missed = /^(\S+) (threatens (?:checkmate|to win (?!a pawn|\w+ pawns)).*)$/.exec(proven ?? '');
    const start = readFen(move.fenBefore);
    if (missed && start && wasOnlyBestGood(move.uci, before, after, start.turn)) {
      const said = `${plain} because it misses ${missed[1]}, which ${missed[2]}.`;
      return { opening: said, closing: writeClosing({ ...input, opening: said, instead: proven }) ?? '' };
    }
    const closing = writeClosing({ ...input, opening, instead: ignored ? `${small} stops the threat of ${ignored[4]}` : proven });
    return closing ? { opening, closing } : null;
  }
  const closing = writeClosing({ ...input, opening: '', instead: describeBest(move, before, after, true) });
  if (!closing) return null;
  const mate = mateFor(input.after, readFen(move.fenAfter)?.turn ?? 'white');
  if (mate > 0) return { opening: `After ${san}, checkmate follows in ${mate} more ${mate === 1 ? 'move' : 'moves'}.`, closing };
  if (verdict === 'Good') return { opening: `${san} is a reasonable move.`, closing };
  const name = verdict === 'Only move' ? 'the only good move' : 'the best move';
  const rest = closing
    .replace(`It is ${name} and keeps`, 'The move keeps')
    .replace(new RegExp(`It is ${name}(?:: a|, but )(\\w)`), (_all, letter: string) => (name === 'the best move' ? letter.toUpperCase() : `A${letter}`))
    .replace(`It is ${name}.`, '')
    .trim();
  return { opening: `${san} is ${name}.`, closing: rest };
}

/** What the best reply threatens or stops says more than what it looks like. */
export async function proveReply(text: string, said: string, move: PlayedMove, after: EngineEval, search: Search): Promise<string> {
  const next = readFen(move.fenAfter);
  const [pv] = after.pvs;
  const reply = next && readMove(next, pv?.moves[0]);
  if (!next || !reply || next.isCheck() || capturedRole(next, reply)) return text;
  const san = makeSan(next, reply);
  const sentence = new RegExp(`(best reply is ${san.replace(/[+#=]/g, '\\$&')})(?=[.,])(?:, [^.]*)?\\.`);
  const last = playOn(next, reply);
  if (san.endsWith('+') || !sentence.test(text) || last.isEnd() || pv.score.type === 'mate') return text;
  const fenAfter = makeFen(last.toSetup());
  const deed = await findDeed(san, { fenBefore: move.fenAfter, fenAfter, uci: makeUci(reply) }, { ...after, fen: fenAfter, pvs: [{ ...pv, moves: pv.moves.slice(1) }] }, search);
  const proven = nameWin(deed?.slice(san.length + 1).replace(/\.$/, '') ?? '');
  const [found] = purposesOf(next, reply);
  if (!/^(?:threatens|stops)/.test(proven) || !addsTo(found, proven) || comesAnyway(followLine(next, pv.moves), 0, proven)) return text;
  const threat = /^stops .* with (\S+)$/.exec(proven)?.[1];
  // The text has just told what the move threatens
  const isTold = threat !== undefined && said.includes(` ${threat}`);
  if (isTold && /, which (?:attacks|pins|moves|chases)/.test(sentence.exec(text)![0])) return text;
  return text.replace(sentence, `$1, which ${isTold ? 'stops that threat' : proven}.`);
}

/** An explanation without a language model. It takes a few short searches. Null when there is no engine line. */
export async function writeCodeText(input: Omit<ClosingInput, 'opening' | 'instead'>, search: Search): Promise<CodeText | null> {
  const text = await composeText(input, search);
  const finish = (part: string): string => nameIdeas(tellGuard(nameTactics(part)), input);
  return text && { opening: finish(text.opening), closing: finish(text.closing) };
}

/** Why a pawn cannot take back gets its own sentence, right after the one that names the attack. */
const tellGuard = (text: string): string => text.replace(/, and (the pawn on \w\d cannot take back) (because the \w+ on \w\d would fall)([^.]*\.)/, (_all, guard: string, why: string, rest: string) => `${rest.replace(/^, and /, ' and ')} T${guard.slice(1)}, ${why}.`);

/** A player knows these tactics by name: "Nc7+ forks the king and the rook on a8". */
export const nameTactics = (text: string): string => text.replace(/\buncovers an attack on (the (?:queen|rook|bishop|knight)) /g, 'opens a discovered attack on $1 ').replace(/\buncovers a check\b/g, 'gives a discovered check').replace(/\battack(s?) (the (?:king|\w+ on \w\d) and the (?:king|\w+ on \w\d)) at once\b/g, 'fork$1 $2');

async function composeText(input: Omit<ClosingInput, 'opening' | 'instead'>, search: Search): Promise<CodeText | null> {
  const found = (await writeReasonedText(input, search)) ?? (await writePlainText(input, search));
  const text = found && { ...found, closing: await proveReply(found.closing, found.opening, input.move, input.after, search) };
  const why = text && (await findWarning(input, text.opening, search));
  if (text && why && !text.opening.includes('checkmate')) return { opening: `${text.opening} ${why}`, closing: text.closing };
  if (!text || !isMistake(input.verdict)) return text;
  const answered = await addAnswer(text, input, search);
  // The same moves of the other side, and what fails only after the played move
  const same = BIG_REASON.test(text.opening) ? null : await compareSameMoves(input.move, input.before, input.after, search);
  // "threatens to win a pawn with Bxc4+" has told that already
  if (same && !new RegExp(`threatens to win [^.]* with \\S*${same.square}`).test(`${text.opening} ${text.closing}`)) return { opening: `${text.opening} ${same.played}`, closing: join([text.closing, same.better]) };
  const stop = answered === text ? await explainStop(text.closing, input.move.fenBefore, search) : null;
  return addOutcome(stop ? { ...text, closing: join([text.closing, stop]) } : answered, input);
}

/** What the reply leads to, for a mistake with a small reason: "White's best reply is a4, and later White wins the pawn on b5." */
function addOutcome(text: CodeText, { after, before, move }: Omit<ClosingInput, 'opening' | 'instead'>): CodeText {
  const [start, next] = [readFen(move.fenBefore), readFen(move.fenAfter)];
  const line = after.pvs[0]?.moves ?? [];
  const reply = next && readMove(next, line[0]);
  if (!start || !next || !reply || BIG_REASON.test(text.opening)) return text;
  const outcome = describeOutcome(start, before.pvs[0]?.moves ?? [], next, line);
  if (!outcome) return text;
  const san = makeSan(next, reply);
  const name = `${nameOf(next.turn)}'s best reply is ${san}`;
  // Both sides can play Nxd4, and the first sentence names the one of the player
  if (text.opening.replace(/^The move \S+/, '').includes(` ${san}`)) return { ...text, opening: `${text.opening} Later, ${outcome}.` };
  if (!text.closing.includes(name)) return { ...text, opening: `${text.opening} ${name}, and later ${outcome}.` };
  const from = text.closing.indexOf(name);
  const at = `${text.closing} `.indexOf('. ', from);
  return { ...text, closing: `${text.closing.slice(0, at)}, and later ${outcome}${text.closing.slice(at)}` };
}

/** After these, a pawn or a weak square a few moves later is not the point. */
const BIG_REASON = /mate|and later|takes? the pawn|loses|costs|gives up|wins|to win|takes the (?!pawn)|exchange|under attack|threat|traps|pins|at once|attack on the king|attacks the (?:queen|rook|bishop|knight)|a draw|promot|chance/;

/** "The move Nc3 is a blunder." with no word about why. */
const BARE_RE = /^(The move \S+ is an? \w+)\.(?= The better move| (?:White|Black) is| Now| The position|$)/;

async function addAnswer(text: CodeText, input: Omit<ClosingInput, 'opening' | 'instead'>, search: Search): Promise<CodeText> {
  const answer = await describeAnswer(input, `${text.opening} ${text.closing}`, search);
  if (!answer) return text;
  // "makes room for Nc6 ... with Nc6, because c6 is free" would tell it twice
  const room = / makes room for (\S+?)[, .]/.exec(text.closing)?.[1];
  const next = readFen(input.move.fenAfter);
  const reply = next && readMove(next, input.after.pvs[0]?.moves[0]);
  const isNew = reply && !`${text.opening} ${text.closing}`.includes(` ${makeSan(next, reply)}`);
  const opening = isNew ? text.opening.replace(BARE_RE, `$1 because it lets ${nameOf(next.turn)} play ${makeSan(next, reply)}.`) : text.opening;
  return { opening, closing: join([text.closing, room && answer.includes(` with ${room}, `) ? answer.replace(/, because \S+ is free/, '') : answer]) };
}

const join = (sentences: string[]): string => sentences.filter(Boolean).join(' ');

/** What the better move does against the same reply, unless the text tells that already. */
async function describeAnswer({ after, before, move }: Omit<ClosingInput, 'opening' | 'instead'>, said: string, search: Search): Promise<string | null> {
  const next = readFen(move.fenAfter);
  const reply = next && readMove(next, after.pvs[0]?.moves[0]);
  // Without any reason, what happens after the same reply is worth telling too
  if (!next || !reply || (!said.includes(` ${makeSan(next, reply)}`) && !BARE_RE.test(said)) || / so that | does not stop | stops the threat | out of [a-h]\d|checkmate|already under attack/.test(said)) return null;
  const answer = await findBestAnswer(move, before, after, search);
  // What the better move threatens is clear when the text has told what it does
  return answer?.includes(', if ') && !/The best move is \S+, (?:after which|which (?:keeps (?:White|Black|the position|more)|takes the pawn|gives better|develops|brings|connects))/.test(said) ? null : answer;
}

/** "which attacks the knight on b5": when it only goes back, the reply wins time and not the knight. */
function nameRetreat(opening: string, { after, move }: Omit<ClosingInput, 'opening' | 'instead'>): string {
  const next = readFen(move.fenAfter);
  const [from, to] = [move.uci.slice(0, 2), move.uci.slice(2, 4)];
  const role = next?.board.getRole(parseSquare(to)!);
  if (!next || !role || role === 'king' || after.pvs[0]?.moves[1] !== to + from) return opening;
  return opening.replace(new RegExp(`, which (?:threatens to win (?:the|a) ${role}(?: for \\S+ \\w+)? with \\S+x${to}\\+?|(?:attacks|uncovers an attack on) the ${role} on ${to})\\.`), `, which chases the ${role} back to ${from}.`);
}

/** For a good move, the opponent cannot take. After a mistake, the player cannot take after the best reply. */
async function findWarning({ after, before, move, verdict }: Omit<ClosingInput, 'opening' | 'instead'>, opening: string, search: Search): Promise<string | null> {
  const next = readFen(move.fenAfter);
  const [pv] = after.pvs;
  if (!next || !pv || next.isEnd() || pv.score.type === 'mate') return null;
  if (!isMistake(verdict)) return findRefutedCapture(next, after, search);
  const start = readFen(move.fenBefore);
  const [bestPv] = before.pvs;
  const best = start && readMove(start, bestPv?.moves[0]);
  const bestSan = start && best ? makeSan(start, best) : '';
  if (start && best && opening.includes(` ${bestSan}`)) {
    const isCapture = capturedRole(start, best) !== undefined;
    start.play(best);
    if (start.isEnd()) return null;
    const guard = isCapture ? pinnedGuard(start, best.to) : null;
    const warning = guard ?? (await findRefutedCapture(start, { pvs: [{ ...bestPv, moves: bestPv.moves.slice(1) }] }, search));
    return warning?.replace(/^If /, `After ${bestSan}, if `) ?? null;
  }
  const reply = readMove(next, pv.moves[0]);
  // The text has to name the reply first, or the reader looks at another board
  if (!reply || !opening.includes(makeSan(next, reply))) return null;
  next.play(reply);
  return next.isEnd() ? null : findRefutedCapture(next, { pvs: [{ ...pv, moves: pv.moves.slice(1) }] }, search);
}

async function writeReasonedText(input: Omit<ClosingInput, 'opening' | 'instead'>, search: Search): Promise<CodeText | null> {
  const { after, before, move, san, verdict } = input;
  if (!isMistake(verdict)) {
    const opening = await openGoodMove(san, move, after, search);
    return opening ? { opening, closing: writeClosing({ ...input, opening, instead: describeBest(move, before, after, true) }) ?? '' } : null;
  }
  const reason = await findReason(move, before, after, search);
  // What the better move guards says more than a small thing that it does
  if (reason?.kind === 'better') {
    const key = await findKeySquare(move, before, after, search);
    if (key && !key.isWeak && (reason.isMinor || key.text.startsWith('stops '))) return null;
    // So does a threat, unless the reason is an attack that everyone sees
    const proven = / (?:attacks|pins|traps) the (?:queen|rook|bishop|knight)/.test(reason.text) ? undefined : await proveBest(move, before, after, '', reason.instead ?? describeBest(move, before, after), search);
    if (proven && proven !== reason.instead && / (?:threatens|stops) /.test(proven)) return null;
  }
  const found = reason && openMistake(san, verdict, reason, move);
  if (!found) return null;
  const opening = nameRetreat(found, input);
  const instead = await proveBest(move, before, after, opening, reason.instead ?? describeBest(move, before, after), search);
  return { opening, closing: writeClosing({ ...input, opening, instead }) ?? '' };
}
