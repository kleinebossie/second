/** The longer explanation: the moves that Stockfish expects, and what each of them does. */

import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { makeSquare, makeUci } from 'chessops/util';
import type { EngineEval, EngineScore } from '../types.js';
import { capturedRole, followLine, type Line } from './claimBoard.js';
import type { GamePly } from './gameReview.js';
import { nameAt, type Purpose, type PurposeKind, purposesOf } from './movePurpose.js';
import { readFen } from './moveReason.js';
import { nameWin, openGoodMove, type Search } from './openingSentence.js';
import { readMove } from './purposeReason.js';
import { doubleAttack } from './tactics.js';

const MIN_WEIGHT = 1.7;
/** Moves after the ones that the short explanation tells already. */
const MAX_PLIES = 4;
/** With two lines, both are shorter. */
const MAX_PLIES_OF_TWO = 3;
/** Moves that only finish what the last one started. */
const MAX_EXTRA = 3;
/** A line does not end with one of these. */
const DULL: PurposeKind[] = ['saves', 'defends', 'air', 'develops', 'storm', 'castles', 'king walk', 'file', 'answers', 'offers', 'center'];
/** After one of these, the reader wants to see the answer. */
const OPEN_ENDS: PurposeKind[] = ['attacks', 'fork', 'pins', 'hits pinned', 'break', 'mate threat'];
const POINT = 2.6;
const SMALL_POINT = 1.7;
const IS_BAD = ['Inaccuracy', 'Mistake', 'Blunder'];

/** What a search shows about a move: a threat, or what it stops or prepares. */
const PROVEN_RE = /^(?:threatens|stops|wins|forces|makes a draw)\b/;
const FORCES_RE = /^forces checkmate/;
const PLAN_RE = /^(?:prepares|makes room|lets|moves .* away|covers|supports)\b/;

const sideOf = (pos: Chess): 'White' | 'Black' => (pos.turn === 'white' ? 'White' : 'Black');

interface Ply {
  san: string;
  deed: string | null;
  /** 0 when a line should not end with it. */
  weight: number;
  kind?: PurposeKind;
}

/** What the move is for. A capture takes something first, and in check the move answers the check. */
function mainPurpose(line: Line, i: number, told: Set<string>): Purpose | undefined {
  const [pos, move, next, second] = [line.all[i], line.moves[i], line.moves[i + 1], line.moves[i + 2]];
  const isTaken = next?.to === move.to;
  const isWonBack = second !== undefined && capturedRole(line.all[i + 2], second) !== undefined;
  const found = purposesOf(pos, move).filter(({ kind, weight, text }) => weight >= MIN_WEIGHT && !told.has(text) && !(kind === 'sacrifice' && isWonBack) && (!isTaken || ['wins', 'trade', 'break', 'opens'].includes(kind)));
  const isFork = found[0]?.kind === 'fork' && found[0].weight >= 3;
  const first = capturedRole(pos, move) && !isFork ? found.find(({ kind }) => kind === 'wins') : pos.isCheck() ? found.find(({ kind }) => kind === 'answers') : undefined;
  if (first) return first;
  if (found[0]?.kind === 'fork') return found[0];
  const target = [second?.to, next?.from].map((square) => (square === undefined || isTaken ? null : doubleAttack(pos, move, square))).find(Boolean);
  return target ? { kind: 'fork', weight: 3.4, text: target } : found[0];
}

/** In check, the move first of all answers the check. */
function answerCheck(pos: Chess, move: NormalMove): string | null {
  const taken = capturedRole(pos, move);
  if (!pos.isCheck() || taken) return null;
  return pos.board.getRole(move.from) === 'king' ? 'steps out of the check' : 'blocks the check';
}

/** The score after a number of moves of the line. Only the count to a mate changes. */
function scoreAfter({ all }: Line, score: EngineScore, plies: number): EngineScore {
  if (score.type !== 'mate') return score;
  const mating = score.value > 0 ? 'white' : 'black';
  const played = all.slice(0, plies).filter(({ turn }) => turn === mating).length;
  return { type: 'mate', value: score.value - Math.sign(score.value) * played };
}

/** What each quiet move of the line does, proven with short searches. */
async function explainLine(line: Line, score: EngineScore | undefined, from: number, search: Search): Promise<(string | null)[]> {
  if (!score) return [];
  const found = await Promise.all(
    line.moves.slice(0, from + MAX_PLIES).map(async (move, i) => {
      const [pos, next] = [line.all[i], line.all[i + 1]];
      if (i < from || !next || pos.isCheck() || next.isEnd() || capturedRole(pos, move)) return null;
      const san = makeSan(pos, move);
      const fenAfter = makeFen(next.toSetup());
      const after: EngineEval = { fen: fenAfter, depth: 0, source: 'local', pvs: [{ moves: line.moves.slice(i + 1).map(makeUci), score: scoreAfter(line, score, i + 1) }] };
      const text = await openGoodMove(san, { fenBefore: makeFen(pos.toSetup()), fenAfter, uci: makeUci(move) }, after, search);
      // A check puts off every threat
      if (san.endsWith('+') && text?.includes(' stops ')) return null;
      return text?.startsWith(`${san} `) && !text.includes('only legal move') ? nameWin(text.slice(san.length + 1).replace(/\.$/, '')).replace(/, which .*/, '') : null;
    })
  );
  // Every move of a mating line forces the mate, but once is enough
  const last = found.findLastIndex((text) => text !== null && FORCES_RE.test(text));
  return found.map((text, i) => {
    if (text === null || (i !== last && FORCES_RE.test(text))) return null;
    // A threat that comes anyway was not stopped
    const threat = /^stops .* with (\S+)$/.exec(text)?.[1];
    return threat && line.moves.some((move, j) => j > i && j < i + 6 && makeSan(line.all[j], move) === threat) ? null : text;
  });
}

/** "Attacks the knight on f4" already tells that the move threatens to take it. */
function addsTo(found: Purpose | undefined, proven: string, move: NormalMove): boolean {
  if (!found) return true;
  const target = /([a-h][1-8])\S*$/.exec(proven)?.[1];
  const isSame = (square?: number): boolean => square !== undefined && makeSquare(square) === target;
  if (proven.includes('checkmate')) return true;
  if (proven.startsWith('threatens')) return found.kind !== 'fork' && !isSame(found.square);
  if (proven.startsWith('stops')) return !(found.kind === 'saves' && isSame(move.from)) && !(found.kind === 'defends' && isSame(found.square)) && found.kind !== 'fork';
  return DULL.includes(found.kind) && !['saves', 'defends'].includes(found.kind);
}

function describePly(line: Line, i: number, told: Set<string>, proven?: string | null): Ply {
  const [pos, move, last] = [line.all[i], line.moves[i], line.moves[i - 1]];
  const san = makeSan(pos, move);
  const isTakingBack = last !== undefined && last.to === move.to && capturedRole(line.all[i - 1], last) !== undefined;
  if (isTakingBack) return { san, deed: 'takes back', weight: 0 };
  const answer = answerCheck(pos, move);
  const found = mainPurpose(line, i, told);
  if (answer && found?.kind !== 'answers') return { san, deed: answer, weight: 0, kind: 'answers' };
  if (proven && !told.has(proven) && addsTo(found, proven, move)) {
    told.add(proven);
    const weight = PROVEN_RE.test(proven) ? 3 : PLAN_RE.test(proven) ? SMALL_POINT : 0;
    return { san, deed: proven, weight, kind: proven.startsWith('threatens') ? 'attacks' : found?.kind };
  }
  const isTraded = line.moves[i + 1] === undefined || line.moves[i + 1].to === move.to;
  // Without a move that takes back it is no trade, and a check is more than a retreat
  const text = found?.kind === 'trade' && !isTraded ? `takes the ${nameAt(pos, move.to)}` : found?.kind === 'saves' && san.endsWith('+') ? 'gives check' : null;
  const purpose = found && text ? { ...found, text } : found;
  if (purpose) told.add(purpose.text);
  return { san, deed: purpose?.text.replace(/ that attacks .*$/, '') ?? null, weight: purpose && !DULL.includes(purpose.kind) ? purpose.weight : 0, kind: purpose?.kind };
}

/** A line does not stop in the middle of an exchange, and not on a threat when the next move answers it. */
function findEnd(line: Line, plies: (Ply | null)[], last: number): number {
  let end = last;
  const isCapture = (i: number): boolean => line.moves[i] !== undefined && capturedRole(line.all[i], line.moves[i]) !== undefined;
  const { kind, deed } = plies[last]!;
  if (deed && FORCES_RE.test(deed)) return last;
  if (kind && OPEN_ENDS.includes(kind) && plies[last + 1]?.deed) end += 1;
  // Whoever has stopped a threat then has to deal with the next one
  if (end === last && deed?.startsWith('stops') && (plies[last + 1]?.weight ?? 0) >= SMALL_POINT) end += 1;
  // Go on while something falls, but not through moves that nobody can explain
  while (plies[end + 1]?.deed && isCapture(end + 1)) end += 1;
  // Stepping out of a check says nothing by itself
  return end === last + 1 && plies[end]?.kind === 'answers' ? last : end;
}

/** Both sides can castle, so that name alone is not clear. */
const nameMove = (san: string, side: string, isShared = false): string => (san.startsWith('O-O') || isShared ? `${side}'s ${san}` : san);
const listMoves = (moves: string[]): string => (moves.length < 2 ? moves.join('') : `${moves.slice(0, -1).join(', ')} and ${moves.at(-1)}`);

/** A threat that the text has just named is not named again. */
function shortenAnswer(deed: string, last: string | null | undefined): string {
  const [, san, square] = /^stops .* with (\S*?([a-h][1-8])\S*)$/.exec(deed) ?? [];
  if (!san || !last) return deed;
  if (last.startsWith('threatens') && last.endsWith(` with ${san}`)) return 'stops that';
  return last.startsWith('attacks') && last.endsWith(` on ${square}`) ? 'answers that' : deed;
}

/** One line of moves in words, and who plays each move. */
export interface Walk {
  /** What happens after the played move, or after the better one. */
  kind: 'next' | 'instead';
  text: string;
  moves: { san: string; side: 'White' | 'Black' }[];
}

/** "After fxe4, White takes the knight on c6 with dxc6, and Black trades queens with Qxd1+." It ends with the last move that matters. */
function walk(line: Line, from: number, begin: { after?: string; with?: string; isShared?: boolean }, told: Set<string>, minPoint: number, proven: (string | null)[], kind: Walk['kind'] = 'next', count = MAX_PLIES): Walk | null {
  const plies = line.moves.slice(0, from + count + MAX_EXTRA).map((_move, i) => (i < from ? null : { ...describePly(line, i, told, proven[i]), side: sideOf(line.all[i]) }));
  const near = plies.slice(0, from + count);
  // Something that falls says more than a small plan
  const falls = near.findLastIndex((ply) => ply?.kind === 'wins');
  const point = minPoint < POINT && falls >= 0 ? falls : near.findLastIndex((ply) => ply !== null && ply.weight >= minPoint);
  if (point < 0) return null;
  const last = findEnd(line, plies, point);
  if (last === from && line.moves[from - 1] === undefined && plies[from]?.kind === 'wins' && kind === 'next') return null;
  const sentences: string[] = [];
  let named: string[] = [];
  let isPair = true;
  for (const [i, ply] of plies.slice(from, last + 1).entries()) {
    const { san, side } = ply!;
    const deed = ply!.deed && shortenAnswer(ply!.deed, plies[from + i - 1]?.deed);
    if (!deed) {
      named.push(nameMove(san, side));
      continue;
    }
    const step = /[,.]/.test(deed) || PLAN_RE.test(deed) ? `${side} plays ${san}, which ${deed}` : deed.includes(' with ') ? `${side} plays ${san} and ${deed}` : `${side} ${deed} with ${san}`;
    if (named.length === 0 && !isPair) {
      sentences.push(`${sentences.pop()!.slice(0, -1)}, and ${step}.`);
      isPair = true;
      continue;
    }
    const isFirst = sentences.length === 0;
    const after = isFirst && begin.after ? [nameMove(begin.after, sideOf(line.all[from]) === 'White' ? 'Black' : 'White', begin.isShared), ...named] : named;
    const start = [isFirst && begin.with ? `with ${begin.with} instead` : '', after.length > 0 ? `after ${listMoves(after)}` : ''].filter(Boolean).join(', ');
    sentences.push(start ? `${start[0].toUpperCase()}${start.slice(1)}, ${step}.` : `${step}.`);
    named = [];
    isPair = false;
  }
  const moves = line.moves.slice(0, last + 1).map((move, i) => ({ san: makeSan(line.all[i], move), side: sideOf(line.all[i]) }));
  return { kind, text: sentences.join(' '), moves };
}

export interface WalkInput {
  move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>;
  verdict: string;
  before: EngineEval;
  after: EngineEval;
  /** The short explanation. It is not told again. */
  shown: string;
}

const readTold = (shown: string): Set<string> => new Set([...shown.matchAll(/(?:which|and|it|to) ([a-z][^.,]*)/g)].map(([, text]) => text));

/** What short searches prove about the moves of the lines. */
interface Proof {
  next: (string | null)[];
  best: (string | null)[];
}
const NO_PROOF: Proof = { next: [], best: [] };

/** The best line of a position, and the first move of it to tell. */
function readPosition(fen: string, scores: EngineEval, shown: string) {
  const start = readFen(fen);
  const line = start && followLine(start, scores.pvs[0]?.moves ?? []);
  if (!line || line.moves.length < 3) return null;
  const [best, reply] = line.moves;
  const replySan = makeSan(line.all[1], reply);
  const isReplyTold = shown.includes(replySan);
  return { line, from: isReplyTold ? 2 : 1, after: isReplyTold ? replySan : makeSan(line.all[0], best) };
}

/** The best line of a position, from the reply on. */
export function walkPosition(fen: string, scores: EngineEval, shown: string, proof = NO_PROOF): Walk[] {
  const read = readPosition(fen, scores, shown);
  if (!read) return [];
  const { line, from, after } = read;
  const write = (minPoint: number): Walk | null => walk(line, from, { after }, readTold(shown), minPoint, proof.next);
  const found = write(POINT) ?? write(SMALL_POINT);
  return found ? [found] : [];
}

/** The same with short searches, which show what the quiet moves are for. */
export async function provePosition(fen: string, scores: EngineEval, shown: string, search: Search): Promise<Walk[]> {
  const read = readPosition(fen, scores, shown);
  if (!read) return [];
  return walkPosition(fen, scores, shown, { ...NO_PROOF, next: await explainLine(read.line, scores.pvs[0].score, read.from, search) });
}

function readLines({ move, verdict, before, after, shown }: WalkInput) {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  if (!start || !next) return null;
  const reply = followLine(next, after.pvs[0]?.moves ?? []);
  const best = followLine(start, before.pvs[0]?.moves ?? []);
  const [first] = reply.moves;
  const isReplyTold = first !== undefined && shown.includes(makeSan(next, first));
  // Once a piece is lost for nothing, the rest of that line teaches little
  const isOver = /\b(?:loses (?:the queen|a rook|a bishop|a knight)(?: and [^.]*)?[.,]|allows (?:mate|checkmate))/.test(shown) && isReplyTold;
  return { start, next, reply, best, isReplyTold, from: isReplyTold ? 1 : 0, isOver, hasBetter: IS_BAD.includes(verdict) && best.moves.length > 0 };
}

/** The sentences that make a short explanation longer. */
export function walkMove(input: WalkInput, proof = NO_PROOF): Walk[] {
  const lines = readLines(input);
  if (!lines) return [];
  const { start, next, reply, best, isReplyTold, from, isOver, hasBetter } = lines;
  const played = readMove(start, input.move.uci);
  const san = isReplyTold ? makeSan(next, reply.moves[0]) : '';
  const begin = isReplyTold ? { after: san, isShared: played !== null && san === makeSan(start, played) } : {};
  const writeNext = (minPoint: number, count?: number): Walk | null => (isOver ? null : walk(reply, from, begin, readTold(input.shown), minPoint, proof.next, 'next', count));
  const writeBest = (minPoint: number, count?: number): Walk | null => (hasBetter ? walk(best, 1, { with: makeSan(start, best.moves[0]) }, readTold(input.shown), minPoint, proof.best, 'instead', count) : null);
  // The reader first wants to see what the mistake leads to
  const punished = writeNext(POINT) ?? writeNext(SMALL_POINT);
  if (!punished) return [writeBest(POINT) ?? writeBest(SMALL_POINT)].filter((found) => found !== null);
  const instead = writeBest(POINT, MAX_PLIES_OF_TWO);
  const shorter = instead && (writeNext(POINT, MAX_PLIES_OF_TWO) ?? writeNext(SMALL_POINT, MAX_PLIES_OF_TWO));
  return [shorter ?? punished, instead].filter((found) => found !== null);
}

/** The same with short searches, which show what the quiet moves are for. */
export async function proveMove(input: WalkInput, search: Search): Promise<Walk[]> {
  const lines = readLines(input);
  if (!lines) return [];
  const [next, best] = await Promise.all([
    lines.isOver ? [] : explainLine(lines.reply, input.after.pvs[0]?.score, lines.from, search),
    lines.hasBetter ? explainLine(lines.best, input.before.pvs[0]?.score, 1, search) : [],
  ]);
  return walkMove(input, { next, best });
}

export const joinWalks = (walks: Walk[]): string => walks.map(({ text }) => text).join(' ');
