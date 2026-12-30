/** The longer explanation: the moves that Stockfish expects, and what each of them does. */

import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import type { EngineEval } from '../types.js';
import { capturedRole, followLine, type Line } from './claimBoard.js';
import type { GamePly } from './gameReview.js';
import { type Purpose, type PurposeKind, purposesOf } from './movePurpose.js';
import { readFen } from './moveReason.js';
import { doubleAttack } from './tactics.js';

const MIN_WEIGHT = 1.7;
/** Moves after the ones that the short explanation tells already. */
const MAX_PLIES = 4;
/** Moves that only finish what the last one started. */
const MAX_EXTRA = 3;
/** A line does not end with one of these. */
const DULL: PurposeKind[] = ['saves', 'defends', 'air', 'develops', 'storm', 'castles', 'king walk', 'file', 'answers', 'offers', 'center'];
/** After one of these, the reader wants to see the answer. */
const OPEN_ENDS: PurposeKind[] = ['attacks', 'fork', 'pins', 'hits pinned', 'break', 'mate threat'];
const POINT = 2.6;
const SMALL_POINT = 1.7;
const IS_BAD = ['Inaccuracy', 'Mistake', 'Blunder'];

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

function describePly(line: Line, i: number, told: Set<string>): Ply {
  const [pos, move, last] = [line.all[i], line.moves[i], line.moves[i - 1]];
  const san = makeSan(pos, move);
  const isTakingBack = last !== undefined && last.to === move.to && capturedRole(line.all[i - 1], last) !== undefined;
  if (isTakingBack) return { san, deed: 'takes back', weight: 0 };
  const purpose = mainPurpose(line, i, told);
  if (purpose) told.add(purpose.text);
  return { san, deed: purpose?.text.replace(/ that attacks .*$/, '') ?? null, weight: purpose && !DULL.includes(purpose.kind) ? purpose.weight : 0, kind: purpose?.kind };
}

/** A line does not stop in the middle of an exchange, and not on a threat when the next move answers it. */
function findEnd(line: Line, plies: (Ply | null)[], last: number): number {
  let end = last;
  const isCapture = (i: number): boolean => line.moves[i] !== undefined && capturedRole(line.all[i], line.moves[i]) !== undefined;
  const { kind } = plies[last]!;
  if (kind && OPEN_ENDS.includes(kind) && plies[last + 1]?.deed) end += 1;
  while (plies[end + 1] && isCapture(end + 1) && (line.moves[end + 1].to === line.moves[end].to || (isCapture(end) && end - last < 2))) end += 1;
  return end;
}

/** Both sides can castle, so that name alone is not clear. */
const nameMove = (san: string, side: string): string => (san.startsWith('O-O') ? `${side}'s ${san}` : san);
const listMoves = (moves: string[]): string => (moves.length < 2 ? moves.join('') : `${moves.slice(0, -1).join(', ')} and ${moves.at(-1)}`);

/** One line of moves in words, and who plays each move. */
export interface Walk {
  /** What happens after the played move, or after the better one. */
  kind: 'next' | 'instead';
  text: string;
  moves: { san: string; side: 'White' | 'Black' }[];
}

/** "After fxe4, White takes the knight on c6 with dxc6, and Black trades queens with Qxd1+." It ends with the last move that matters. */
function walk(line: Line, from: number, begin: { after?: string; with?: string }, told: Set<string>, minPoint: number, kind: Walk['kind'] = 'next'): Walk | null {
  const plies = line.moves.slice(0, from + MAX_PLIES + MAX_EXTRA).map((_move, i) => (i < from ? null : { ...describePly(line, i, told), side: sideOf(line.all[i]) }));
  const point = plies.slice(0, from + MAX_PLIES).findLastIndex((ply) => ply !== null && ply.weight >= minPoint);
  if (point < 0) return null;
  const last = findEnd(line, plies, point);
  const sentences: string[] = [];
  let named: string[] = [];
  let isPair = true;
  for (const ply of plies.slice(from, last + 1)) {
    const { deed, san, side } = ply!;
    if (!deed) {
      named.push(nameMove(san, side));
      continue;
    }
    const step = `${side} ${deed} with ${san}`;
    if (named.length === 0 && !isPair) {
      sentences.push(`${sentences.pop()!.slice(0, -1)}, and ${step}.`);
      isPair = true;
      continue;
    }
    const isFirst = sentences.length === 0;
    const after = isFirst && begin.after ? [nameMove(begin.after, sideOf(line.all[from]) === 'White' ? 'Black' : 'White'), ...named] : named;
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

/** The best line of a position, from the reply on. */
export function walkPosition(fen: string, scores: EngineEval, shown: string): Walk[] {
  const start = readFen(fen);
  const line = start && followLine(start, scores.pvs[0]?.moves ?? []);
  if (!line || line.moves.length < 3) return [];
  const [best, reply] = line.moves;
  const replySan = makeSan(line.all[1], reply);
  const isReplyTold = shown.includes(replySan);
  const after = isReplyTold ? replySan : makeSan(line.all[0], best);
  const write = (minPoint: number): Walk | null => walk(line, isReplyTold ? 2 : 1, { after }, readTold(shown), minPoint);
  const found = write(POINT) ?? write(SMALL_POINT);
  return found ? [found] : [];
}

/** The sentences that make a short explanation longer, or an empty text. */
export function walkMove({ move, verdict, before, after, shown }: WalkInput): Walk[] {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  if (!start || !next) return [];
  const told = readTold(shown);
  const reply = followLine(next, after.pvs[0]?.moves ?? []);
  const best = followLine(start, before.pvs[0]?.moves ?? []);
  const [first] = reply.moves;
  const isReplyTold = first !== undefined && shown.includes(makeSan(next, first));
  // Once a piece is lost for nothing, the rest of that line teaches little
  const isOver = /\b(?:loses (?:the queen|a rook|a bishop|a knight)(?: and [^.]*)?[.,]|allows (?:mate|checkmate))/.test(shown) && isReplyTold;
  const writeNext = (minPoint: number): Walk | null => (isOver ? null : walk(reply, isReplyTold ? 1 : 0, isReplyTold ? { after: makeSan(next, first) } : {}, new Set(told), minPoint));
  const writeBest = (minPoint: number): Walk | null => (IS_BAD.includes(verdict) && best.moves[0] ? walk(best, 1, { with: makeSan(start, best.moves[0]) }, new Set(told), minPoint, 'instead') : null);
  // The reader first wants to see what the mistake leads to
  const punished = writeNext(POINT) ?? writeNext(SMALL_POINT);
  const instead = writeBest(POINT) ?? (punished ? null : writeBest(SMALL_POINT));
  return [punished, instead].filter((found) => found !== null);
}

export const joinWalks = (walks: Walk[]): string => walks.map(({ text }) => text).join(' ');
