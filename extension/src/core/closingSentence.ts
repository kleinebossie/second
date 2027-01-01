/** The end of an explanation: who stands better now, and what the best move was. Code writes it from the checked facts. */

import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import { makeSquare } from 'chessops/util';
import type { EngineEval } from '../types.js';
import { countMoves, capturedRole, isEnPrise, isNamed, takenAt } from './claimBoard.js';
import type { GamePly } from './gameReview.js';
import { type Purpose, type PurposeKind, purposesOf } from './movePurpose.js';
import { chanceOf, mateFor, readFen } from './moveReason.js';
import { pinnedGuard } from './tactics.js';
import { COMMON_REPLIES, ideaOf, namedGain, ONLY_PAWNS, readMove } from './purposeReason.js';
import { headsFor } from './smallPurpose.js';

type Side = 'White' | 'Black';
interface Standing {
  /** The move that leads to it. */
  san: string;
  who: Side | 'the position';
  word: string;
}

const LEVELS: Record<string, number> = { 'about equal': 0, 'slightly better': 1, 'clearly better': 2, winning: 3 };
/** A reply with a smaller purpose is only named. */
const MIN_REPLY_WEIGHT = 1.5;
/** The answer to a mistake is only worth a sentence when it does something. */
const MIN_ANSWER_WEIGHT = 1.8;
const SMALL_ANSWERS: PurposeKind[] = ['saves', 'defends', 'center', 'opens', 'trade'];
/** Two moves are equally good when they differ less than this in win chance. */
const SAME_CHANCE = 1;
/** Hundredths of a pawn. */
const BIG_GAP = 150;
/** With such a lead, every good move wins. */
const BIG_LEAD = 500;

function readStanding(facts: string[], pattern: RegExp): Standing | null {
  for (const fact of facts) {
    const found = pattern.exec(fact);
    if (found && found[3] in LEVELS) return { san: found[1], who: found[2] as Standing['who'], word: found[3] };
  }
  return null;
}

/** For a standing that is lower than the one before it. */
const lessThan = ({ word }: Standing): string => (word === 'slightly better' ? 'only slightly better' : word === 'clearly better' ? 'better, but not winning' : word);

const join = (sentences: (string | null)[]): string => sentences.filter(Boolean).join(' ');

export interface ClosingInput {
  move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>;
  san: string;
  verdict: string;
  before: EngineEval;
  after: EngineEval;
  /** The facts of the prompt, one sentence each. */
  facts: string[];
  /** The sentences that come before it. */
  opening: string;
  /** What the better move does: "Bd4 blocks the passed pawn on d5". */
  instead?: string;
}

function closeMistake({ facts, instead, opening }: ClosingInput, bestSan: string, me: Side, played: Standing | null, best: Standing | null, isShared: boolean): string {
  const opponent: Side = me === 'White' ? 'Black' : 'White';
  const rank = ({ who, word }: Standing): number => LEVELS[word] * (who === me ? 1 : -1);
  const isSame = played !== null && best !== null && rank(played) === rank(best);
  const better = isSame ? null : best;
  const stillAhead = played !== null && rank(played) > 0;

  let now: string | null = null;
  if (played && !opening.includes('allows mate')) {
    if (isSame) now = `${played.who === 'the position' ? 'The position' : played.who} is still ${played.word}.`;
    else if (played.who === 'the position') now = 'Now the position is about equal.';
    else now = `${played.who} is now ${played.who === me ? lessThan(played) : played.word}.`;
  }

  // Both sides can play e5. Then the text has to say whose move is meant
  const theBest = isShared ? `The best move for ${me} is` : 'The best move is';
  if (!isShared && opening.includes(` ${bestSan}`)) {
    if (!better) return join([now]);
    const { who, word } = better;
    const then = who === 'the position' ? 'the position would be about equal' : who === me ? `${me} would ${stillAhead ? 'still ' : ''}be ${word}` : `${opponent} would be ${lessThan(better)}`;
    return join([now, `With ${bestSan}, ${then}.`]);
  }

  const keeps = !better ? null : better.who === me ? `keeps ${me} ${better.word}` : better.who === 'the position' ? 'keeps the position about equal' : null;
  const idea = instead?.slice(instead.indexOf(' ') + 1) ?? null;
  if (idea?.startsWith('prepares ')) {
    const result = keeps ? `It ${keeps}.` : better ? `${opponent} is then ${lessThan(better)}.` : null;
    return join([now, `${theBest} ${bestSan}, to follow with ${idea.slice('prepares '.length)}.`, result]);
  }
  // "challenges the pawn on e5 and opens the centre" has an "and" already
  if (idea && keeps && / and (?:opens the centre|takes space) /.test(idea)) return join([now, `${theBest} ${bestSan}, which ${idea}.`, `It ${keeps}.`]);
  // "attacks the pawn on h4, stops the threat of Rxd5 and keeps the position about equal"
  const deeds = [keeps ? idea : idea?.replace(/, (stops the threat of \S+)$/, ' and $1'), keeps].filter(Boolean).join(idea?.includes(', ') && !idea.includes(', stops the threat') ? ', and ' : ' and ');
  if (deeds) return join([now, `${theBest} ${bestSan}, which ${deeds}${better?.who === opponent ? `, although ${opponent} is still ${better.word}` : ''}.`]);
  if (better) return join([now, `${theBest} ${bestSan}, after which ${opponent} is ${lessThan(better)}.`]);
  const avoids = facts.some((fact) => fact.startsWith('Unlike ') && fact.endsWith('avoids losing material.')) ? 'avoids losing material' : null;
  return join([now, `${theBest} ${bestSan}, which ${avoids ?? (stillAhead ? `keeps more of ${me}'s advantage` : 'gives better chances')}.`]);
}

export function describeReply(start: Chess, next: Chess, { after, before, move, opening }: Pick<ClosingInput, 'after' | 'move' | 'opening'> & Partial<Pick<ClosingInput, 'before'>>, isMistake: boolean): string | null {
  const line = after.pvs[0]?.moves ?? [];
  const reply = readMove(next, line[0]);
  const played = readMove(start, move.uci);
  if (!reply || !played) return null;
  const san = makeSan(next, reply);
  if (isNamed(opening, san, makeSan(start, played))) return null;
  if (countMoves(next) === 1) return `${next.turn === 'white' ? 'White' : 'Black'}'s best reply is ${san}, which is the only legal move.`;
  const keyOf = ({ kind, square }: Purpose): string => `${kind} ${square ?? ''}`;
  const own = new Set(purposesOf(start, played).map(keyOf));
  const isTakingBack = reply.to === played.to && capturedRole(start, played) !== undefined;
  if (isMistake && isTakingBack) return null;
  const idea = ideaOf(next, line, (purpose) => own.has(keyOf(purpose)) || (isMistake && COMMON_REPLIES.includes(purpose.kind)));
  if (isMistake && (!idea || idea.weight < MIN_ANSWER_WEIGHT)) {
    const after = next.clone();
    after.play(reply);
    const guard = after.isEnd() ? null : pinnedGuard(after, reply.to);
    const goesOn = guard ? null : headsFor(next, line);
    if (goesOn) return `${next.turn === 'white' ? 'White' : 'Black'}'s best reply is ${san}, to follow with ${goesOn.slice('prepares '.length)}.`;
    // With no other reason, a small one is better than none, if the better move does not allow it as well
    const isBare = /^The move \S+ is an? \w+\.$/.test(opening) && !before?.pvs[0]?.moves.includes(line[0]);
    const small = isBare && !guard ? ideaOf(next, line, (purpose) => own.has(keyOf(purpose)) || !SMALL_ANSWERS.includes(purpose.kind) || purpose.text.startsWith('trades pawns')) : null;
    if (small) return `${next.turn === 'white' ? 'White' : 'Black'}'s best reply is ${san}, which ${small.text}.`;
    return guard && `${next.turn === 'white' ? 'White' : 'Black'}'s best reply is ${san}. ${guard.replace('take back.', 'take it.')}`;
  }
  if (isTakingBack && (!idea || ['wins', 'takes', 'trade', 'develops'].includes(idea.kind))) return `${next.turn === 'white' ? 'White' : 'Black'}'s best reply is ${san}, which takes back.`;
  // Bxe6+ takes a pawn, but the point is that the queen falls next
  const gain = idea && /^takes the pawn on \w\d$/.test(idea.text) ? namedGain(next, line) : null;
  if (gain && !ONLY_PAWNS.test(gain) && !gain.includes(' and ')) return `${next.turn === 'white' ? 'White' : 'Black'}'s best reply is ${san}, which ${idea!.text} and wins ${gain}.`;
  const taken = capturedRole(next, reply);
  if (next.isCheck() && !taken && idea && idea.kind !== 'plan') {
    const block = purposesOf(next, reply).find(({ kind }) => kind === 'answers');
    const isMore = idea.kind !== 'answers' && !block?.text.includes(' trade') && !/^(?:gives check|offers)/.test(idea.text);
    if (block) return `${next.turn === 'white' ? 'White' : 'Black'}'s best reply is ${san}, which ${block.text}${isMore ? ` and ${idea.text}` : ''}.`;
  }
  const small = idea?.kind === 'trade' ? idea.text : `takes the ${taken} on ${makeSquare(takenAt(next, reply))}`;
  const isMated = mateFor(after, next.turn) < 0;
  const deed = isMated ? '' : !idea || idea.weight < MIN_REPLY_WEIGHT ? (taken ? `, which ${small}` : '') : idea.kind === 'plan' ? `, to follow with ${idea.text}` : `, which ${idea.text}`;
  return `${next.turn === 'white' ? 'White' : 'Black'}'s best reply is ${san}${deed}.`;
}

/** Why the second-best move fails: "Qxd6 would win the queen". */
function refuteSecond(fen: string, before: EngineEval, san: string): string | null {
  const start = readFen(fen);
  const [best, second] = before.pvs;
  const move = start && second && readMove(start, second.moves[0]);
  if (!move || makeSan(start, move) !== san) return null;
  const next = start.clone();
  next.play(move);
  const reply = next.isEnd() ? null : readMove(next, second.moves[1]);
  if (!reply) return null;
  const name = makeSan(next, reply);
  const mate = mateFor({ ...before, pvs: [second] }, next.turn);
  if (mate > 0) return mate === 1 ? `${name} would be checkmate` : `${next.turn === 'white' ? 'White' : 'Black'} would force checkmate, starting with ${name}`;
  // A trade that starts with a protected piece is hard to call a win
  if (capturedRole(next, reply) && !isEnPrise(next, reply.to)) return null;
  const taken = capturedRole(next, reply);
  const gain = namedGain(next, second.moves.slice(1));
  const played = readMove(start, best.moves[0]);
  if (!gain || !played || ONLY_PAWNS.test(gain)) return null;
  const after = start.clone();
  after.play(played);
  if (after.isEnd() || namedGain(after, best.moves.slice(1)) === gain) return null;
  // Kb3 attacks the knight, also when Black gives a rook for it later
  const hit = taken ? undefined : purposesOf(next, reply).find(({ kind }) => kind === 'attacks')?.square;
  if (hit !== undefined && next.board.getRole(hit) !== 'pawn') return `${name} would attack the ${next.board.getRole(hit)} on ${makeSquare(hit)}`;
  // The piece that falls now is what a reader sees, not what is left after a long line
  return taken && taken !== 'pawn' && !gain.includes('exchange') ? `${name} would take the ${taken}` : `${name} would win ${gain}`;
}

function closeGoodMove({ after, before, facts, instead, move, opening, san, verdict }: ClosingInput, bestSan: string, me: Side, played: Standing | null): string {
  const now = !played ? null : played.who === 'the position' ? 'The position is about equal.' : `${played.who} is ${played.word}.`;
  if (opening.includes('only legal move')) return now ?? '';
  const rank = ({ who, word }: Standing): number => LEVELS[word] * (who === me ? 1 : -1);
  if (verdict === 'Only move') {
    const second = readStanding(facts, /^After the second-best move (\S+), (the position|White|Black) would be (.*)\.$/);
    const isBad = played !== null && rank(played) < -1;
    if (isBad && second) {
      const why = refuteSecond(move.fenBefore, before, second.san);
      if (why) return `${played.who} is ${played.word}, but other moves are worse: after ${second.san}, ${why}.`;
      return `${played.who} is ${played.word}, but other moves are worse${rank(second) < rank(played) ? `: after ${second.san}, ${second.who} would be ${second.word}` : ''}.`;
    }
    if (!second || !played || rank(second) >= rank(played)) return 'It is the only good move.';
    const refuted = refuteSecond(move.fenBefore, before, second.san);
    if (refuted) return `It is the only good move: after ${second.san}, ${refuted}.`;
    return `It is the only good move: after ${second.san}, ${second.who} would be ${second.who === me ? lessThan(second) : second.word}.`;
  }
  if (verdict === 'Best' || bestSan === san) {
    if (!played) return 'It is the best move.';
    if (played.who === me) return `It is the best move and keeps ${me} ${played.word}.`;
    return played.who === 'the position' ? 'It is the best move and keeps the position about equal.' : `It is the best move, but ${played.who} is still ${played.word}.`;
  }
  if (opening.includes(` ${bestSan}`)) return join([now]);
  const side = me === 'White' ? 'white' : 'black';
  const [bestMate, playedMate] = [mateFor(before, side), mateFor(after, side)];
  if (playedMate < 0) return join([now, bestMate === playedMate ? null : `${bestSan} lasts longer.`]);
  if (bestMate === 1) return join([now, `Even faster is ${bestSan}, which is checkmate right away.`]);
  if (bestMate > 0 && (playedMate <= 0 || playedMate > bestMate + 1)) return join([now, `Even faster is ${bestSan}, which forces checkmate in ${bestMate} moves.`]);
  const [best, last] = [before.pvs[0]?.score, after.pvs[0]?.score];
  // In a lost position, a whole piece hardly changes the win chance
  const isBig = best?.type === 'cp' && last?.type === 'cp' && Math.abs(best.value - last.value) >= BIG_GAP && (me === 'White' ? last.value : -last.value) < BIG_LEAD;
  const isEqual = !isBig && chanceOf(best, side) - chanceOf(last, side) < SAME_CHANCE;
  if (!instead) return join([now, `${bestSan} is ${isEqual ? 'just as good' : isBig ? 'stronger' : 'a little stronger'}.`]);
  const other = /^\S+ prepares /.test(instead) ? instead.replace(' prepares ', ', to follow with ') : instead.replace(' ', ', which ');
  return join([now, `${isEqual ? 'Just as good' : isBig ? 'Stronger' : 'A little stronger'} is ${other}.`]);
}

/** Null when the position cannot be read. */
export function writeClosing(input: ClosingInput): string | null {
  const { facts, move, verdict, before } = input;
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const best = start && readMove(start, before.pvs[0]?.moves[0]);
  if (!start || !next || !best) return null;
  const me: Side = start.turn === 'white' ? 'White' : 'Black';
  const bestSan = makeSan(start, best);
  const playedStanding = readStanding(facts, /^After (\S+), (the position|White|Black) is (.*)\.$/);
  const bestStanding = readStanding(facts, /^After (\S+), (the position|White|Black) would be (.*)\.$/);
  const reply = readMove(next, input.after.pvs[0]?.moves[0]);
  const isShared = reply !== null && makeSan(next, reply) === bestSan && !/ misses | better move /.test(input.opening);
  if (['Inaccuracy', 'Mistake', 'Blunder'].includes(verdict)) {
    return join([describeReply(start, next, input, true), closeMistake(input, bestSan, me, playedStanding, bestStanding, isShared)]);
  }
  return join([describeReply(start, next, input, false), closeGoodMove(input, bestSan, me, playedStanding)]);
}
