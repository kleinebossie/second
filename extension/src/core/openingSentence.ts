/** The first sentence of an explanation. Code writes it from a checked reason, and the language model only continues it. */

import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { Color, NormalMove, Square } from 'chessops/types';
import { makeSquare, opposite } from 'chessops/util';
import type { EngineEval } from '../types.js';
import { balance, capturedRole, readSan } from './claimBoard.js';
import { type ClosingInput, writeClosing } from './closingSentence.js';
import type { GamePly } from './gameReview.js';
import { type PurposeKind, purposesOf, withTurn } from './movePurpose.js';
import { chanceOf, findMoveReason, mateFor, type MoveReason, readFen } from './moveReason.js';
import { findPurposeReason, ideaOf, namedGain, readMove } from './purposeReason.js';
import { departed, doubleAttack, isTrapped, pinnedGuard, wasHanging } from './tactics.js';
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
}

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
    if (pos.turn === side && role) captures.push({ index, san, target: `the ${role} on ${makeSquare(move.to)}`, isLater: start.board.getRole(move.to) !== role, isBack: last === move.to, origin: origins.get(move.to) ?? move.to, square: move.to });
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
  const named = isOne ? [...fresh, ...captures].find(({ target }) => target.startsWith(`the ${role} `)) : undefined;
  return named ?? fresh.at(-1) ?? captures.at(-1);
}

/** The double attack in a line that wins the captured piece: at the first move, or after one forced reply. */
function findDoubleAttack(start: Chess, sans: string[], main: Capture): { index: number; text: string } | null {
  const pos = start.clone();
  for (const [index, san] of sans.slice(0, Math.min(3, main.index)).entries()) {
    const move = readSan(pos, san);
    if (!move) return null;
    // A piece that moves in between is only followed from the first position
    const text = index === 0 ? doubleAttack(pos, move, main.origin) : index === 2 && !main.isLater ? doubleAttack(pos, move, main.square) : null;
    if (text) return { index, text };
    pos.play(move);
  }
  return null;
}

/** "loses a rook. After Nc7+, White can take the rook on a8 with Nxa8" */
function describeLoss(start: Chess, played: NormalMove, next: Chess, sans: string[], text: string): string {
  const takenOn = capturedRole(start, played) ? played.to : undefined;
  const winner = next.turn;
  const promotion = sans.findIndex((san, i) => i % 2 === 0 && san.includes('='));
  if (text.includes('promote') && promotion >= 0) {
    return `${text}. ${promotion > 0 ? `After ${sans[0]}, ` : ''}${nameOf(winner)} gets a new queen with ${sans[promotion]}`;
  }
  const captures = capturesOf(next, sans, winner, takenOn);
  const main = mainCapture(captures, text);
  if (!main) return `${text} after ${sans[0]}`;
  const double = findDoubleAttack(next, sans, main);
  if (double) return `${text}. ${double.index > 0 ? `${nameOf(winner)} plays ${sans[0]} first, and then ` : ''}${sans[double.index]} ${double.text}`;
  const reply = readSan(next, sans[0]);
  if (reply && main.index > 0 && !capturedRole(next, reply)) {
    const after = next.clone();
    after.play(reply);
    if (isTrapped(after, main.origin)) return `${text}. ${sans[0]} traps the ${after.board.getRole(main.origin)} on ${makeSquare(main.origin)}`;
  }
  // Often the other side gives it up on another square, so the capture itself proves nothing
  if (main.isLater) return `${text} after ${sans[0]}`;
  if (main.index === 0 && reply) {
    if (wasHanging(start, played, reply)) return `${text}. ${main.target.replace('the', 'The')} was already under attack, and ${nameOf(winner)} takes it with ${main.san}`;
    const now = departed(start, played, reply);
    return `${text}. ${nameOf(winner)} takes ${main.target} with ${main.san}${now ? `, ${now}` : ''}`;
  }
  if (captures[0].index === 0) return `${text}. ${nameOf(winner)} plays ${sans[0]} first and then takes ${main.target} with ${main.san}`;
  return `${text}. After ${sans[0]}, ${nameOf(winner)} can take ${main.target} with ${main.san}`;
}

function describeMissedWin(start: Chess, sans: string[], text: string): string {
  const main = mainCapture(capturesOf(start, sans, start.turn), text);
  if (!main || main.index === 0) return `${text} with ${sans[0]}`;
  const double = findDoubleAttack(start, sans, main);
  if (double) return `${text} with ${double.index > 0 ? `${sans[0]}, followed by ` : ''}${sans[double.index]}, which ${double.text}`;
  const role = main.target.split(' ')[1];
  return `${text} with ${sans[0]}, followed by ${main.san}${text.includes(role) ? '' : `, which takes ${main.target}`}`;
}

/** The reason as a part of a sentence that starts with the move, without a period at the end. */
function describeReason(reason: MoveReason, move: PlayedMove): string | null {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const played = start && readMove(start, move.uci);
  if (!start || !next || !played) return null;
  const { kind, text } = reason;
  const sans = movesIn(reason.line);
  if (['lets', 'spoils', 'better', 'ignores'].includes(kind)) return text;
  if (kind === 'loses') return describeLoss(start, played, next, sans, text);
  if (kind === 'allows mate' || kind === 'misses mate') return `${text}, starting with ${sans[0]}`;
  const goal = (name: string): string => (name === 'mate' ? `checkmate with ${sans.at(-1)}` : name === 'to promote' ? 'to promote a pawn' : `${name} with ${sans[1]}`);
  if (kind === 'threat') return `lets ${nameOf(next.turn)} play ${sans[0]}, which threatens ${goal(/threat (to .*)$/.exec(text)?.[1] ?? 'mate')}`;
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
  return `${start}. The better move ${better[1]} ${said.includes(', with the idea of ') ? 'prepares ' : ''}${better[2]}.`;
}

/** Win chance that a stopped or a new threat has to be worth. */
const MIN_CHANCE = 12;
const MAX_MATE = 3;
const MIN_SIMPLE_WEIGHT = 1.2;
/** These need no search: they hold on the board right after the move. */
const PROVEN: PurposeKind[] = ['wins', 'trade', 'saves', 'defends', 'develops', 'castles', 'pins', 'blocks', 'offers'];

/** What a normal move does: it takes something, gets out of check or develops. Null when there is nothing to tell. */
function openSimpleMove(san: string, start: Chess, played: NormalMove, reply: NormalMove | null, next: Chess): string | null {
  const mover = nameOf(start.turn);
  const legal = [...start.allDests().values()].reduce((count, squares) => count + squares.size(), 0);
  if (legal === 1) return start.isCheck() ? `${san} is the only legal move, because ${mover} is in check.` : `${san} is the only legal move.`;
  const captured = capturedRole(start, played);
  if (captured) {
    const isTakenBack = reply?.to === played.to;
    const isLevel = !isTakenBack && balance(start, start.turn) < 0 && balance(next, start.turn) === 0;
    const guard = isTakenBack ? null : pinnedGuard(next, played.to);
    const hit = isTakenBack || isLevel ? undefined : purposesOf(start, played).find(({ kind, weight }) => ['attacks', 'fork'].includes(kind) && weight >= 2.8);
    return `${san} takes the ${captured} on ${makeSquare(played.to)}${hit ? ` and ${hit.text}` : ''}${isTakenBack ? `, and ${nameOf(next.turn)} takes back with ${makeSan(next, reply)}` : isLevel ? ', so material is even again' : ''}.${guard ? ` ${guard}` : ''}`;
  }
  if (start.isCheck()) return `${san} gets out of check.`;
  const [purpose] = purposesOf(start, played);
  return purpose && purpose.weight >= MIN_SIMPLE_WEIGHT ? `${san} ${purpose.text}.` : null;
}

/** What a good move wins, stops, threatens or does, as a full sentence. Null when it only makes a normal move. */
async function findDeed(san: string, move: PlayedMove, after: EngineEval, search: Search): Promise<string | null> {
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
  if (mateIn > 0) return mateIn <= MAX_MATE ? `${san} forces checkmate in ${mateIn} more ${mateIn === 1 ? 'move' : 'moves'}.` : null;

  const gain = namedGain(start, line);
  // A piece that takes back wins nothing
  const isTakingBack = start.halfmoves === 0 && played !== null && capturedRole(start, played) !== undefined;
  if (gain) return isTakingBack ? null : gain === 'a new queen' ? null : `${san} wins ${gain}.`;

  const withoutMove = withTurn(start, opponent);
  const threat = start.isCheck() ? null : await searchFrom(withoutMove);
  const [threatPv] = threat?.pvs ?? [];
  const threatMove = threatPv && readMove(withoutMove, threatPv.moves[0]);
  if (threat && threatMove && threatPv.moves[0] !== pv.moves[0] && chance - chanceOf(threatPv.score, mover) >= MIN_CHANCE) {
    const name = makeSan(withoutMove, threatMove);
    const mate = mateFor(threat, opponent);
    if (mate > 0 && mate <= MAX_MATE) return `${san} stops the threat of checkmate with ${name}.`;
    const loss = namedGain(withoutMove, threatPv.moves);
    if (loss) return `${san} stops ${nameOf(opponent)}'s threat of ${name}${loss === 'a new queen' ? '' : `, which would win ${loss}`}.`;
  }

  const again = withTurn(next, mover);
  // A piece that is taken right away threatens nothing
  const isTaken = pv.moves[0]?.slice(2, 4) === move.uci.slice(2, 4);
  const plan = next.isCheck() || isTaken ? null : await searchFrom(again);
  const [planPv] = plan?.pvs ?? [];
  const planMove = planPv && readMove(again, planPv.moves[0]);
  if (plan && planMove) {
    const name = makeSan(again, planMove);
    const mate = mateFor(plan, mover);
    if (mate > 0 && mate <= MAX_MATE) return `${san} threatens checkmate, starting with ${name}.`;
    const win = namedGain(again, planPv.moves);
    if (win && chanceOf(planPv.score, mover) - chance >= MIN_CHANCE) return `${san} threatens ${name}${win === 'a new queen' ? '' : `, which would win ${win}`}.`;
  }
  const idea = ideaOf(start, line, ({ kind }) => ['wins', 'air', 'develops', 'castles', 'plan'].includes(kind));
  return idea && idea.kind !== 'plan' && idea.weight >= 1.9 ? `${san} ${idea.text}.` : null;
}

/** The first sentence about a good move. */
export async function openGoodMove(san: string, move: PlayedMove, after: EngineEval, search: Search): Promise<string | null> {
  const start = readFen(move.fenBefore);
  const deed = await findDeed(san, move, after, search);
  if (deed) return start?.isCheck() && !deed.includes('checkmate in') ? deed.replace(`${san} `, `${san} gets out of check and `) : deed;
  const next = readFen(move.fenAfter);
  const played = start && readMove(start, move.uci);
  return start && next && played ? openSimpleMove(san, start, played, readMove(next, after.pvs[0]?.moves[0]), next) : null;
}

/** Why a move is a mistake: what the lines of Stockfish show, then a threat, then what the moves are for. */
export async function findReason(move: PlayedMove, before: EngineEval, after: EngineEval, search: Search): Promise<MoveReason | null> {
  return findMoveReason(move, before, after) ?? (await findThreatReason(move, before, after, search)) ?? findPurposeReason(move, before, after, search);
}

/** What the best move does, as far as the board alone proves it: "Nd6 moves the knight out of danger". */
function describeBest(move: PlayedMove, before: EngineEval): string | undefined {
  const start = readFen(move.fenBefore);
  const line = before.pvs[0]?.moves ?? [];
  const best = start && readMove(start, line[0]);
  const played = start && readMove(start, move.uci);
  if (!start || !best || !played) return undefined;
  const own = new Set(purposesOf(start, played).map(({ kind }) => kind));
  const idea = ideaOf(start, line, ({ kind }) => own.has(kind) || !PROVEN.includes(kind));
  return idea && idea.kind !== 'plan' ? `${makeSan(start, best)} ${idea.text}` : undefined;
}

export interface CodeText {
  /** Why the move is good or bad. */
  opening: string;
  /** Who stands better, and the best move. */
  closing: string;
}

const isMistake = (verdict: string): boolean => ['Inaccuracy', 'Mistake', 'Blunder'].includes(verdict);

/** Code finds no reason: tell only what Stockfish shows. In that case a language model makes up a reason. */
function writePlainText(input: Omit<ClosingInput, 'opening' | 'instead'>): CodeText | null {
  const { before, move, san, verdict } = input;
  if (isMistake(verdict)) {
    const opening = `The move ${san} is ${verdict === 'Inaccuracy' ? 'an' : 'a'} ${verdict.toLowerCase()}.`;
    const closing = writeClosing({ ...input, opening, instead: describeBest(move, before) });
    return closing ? { opening, closing } : null;
  }
  const closing = writeClosing({ ...input, opening: '' });
  if (!closing) return null;
  if (verdict === 'Good') return { opening: `${san} is a reasonable move.`, closing };
  const name = verdict === 'Only move' ? 'the only good move' : 'the best move';
  const rest = closing
    .replace(`It is ${name} and keeps`, 'The move keeps')
    .replace(new RegExp(`It is ${name}(?:: a|, but )(\\w)`), (_all, letter: string) => (name === 'the best move' ? letter.toUpperCase() : `A${letter}`))
    .replace(`It is ${name}.`, '')
    .trim();
  return { opening: `${san} is ${name}.`, closing: rest };
}

/** An explanation without a language model. It takes one or two short searches. Null when there is no engine line. */
export async function writeCodeText(input: Omit<ClosingInput, 'opening' | 'instead'>, search: Search): Promise<CodeText | null> {
  return (await writeReasonedText(input, search)) ?? writePlainText(input);
}

async function writeReasonedText(input: Omit<ClosingInput, 'opening' | 'instead'>, search: Search): Promise<CodeText | null> {
  const { after, before, move, san, verdict } = input;
  if (!isMistake(verdict)) {
    const opening = await openGoodMove(san, move, after, search);
    return opening ? { opening, closing: writeClosing({ ...input, opening }) ?? '' } : null;
  }
  const reason = await findReason(move, before, after, search);
  const opening = reason && openMistake(san, verdict, reason, move);
  return opening ? { opening, closing: writeClosing({ ...input, opening, instead: reason.instead ?? describeBest(move, before) }) ?? '' } : null;
}
