/** The longer explanation: the moves that Stockfish expects, and what each of them does. */

import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { makeSquare, makeUci } from 'chessops/util';
import type { EngineEval, EngineScore } from '../types.js';
import { balance, capturedRole, followLine, isNamed, type Line, takenAt } from './claimBoard.js';
import type { GamePly } from './gameReview.js';
import { nameAt, type Purpose, type PurposeKind, purposesOf, roleAt, seenFrom } from './movePurpose.js';
import { readFen } from './moveReason.js';
import { nameWin, openGoodMove, type Search } from './openingSentence.js';
import { preparesPush } from './smallPurpose.js';
import { addsTo, comesAnyway, DULL, readMove } from './purposeReason.js';
import { doubleAttack } from './tactics.js';

const MIN_WEIGHT = 1.7;
/** Moves after the ones that the short explanation tells already. */
const MAX_PLIES = 4;
/** With two lines, both are shorter. */
const MAX_PLIES_OF_TWO = 3;
/** Moves that only finish what the last one started. */
const MAX_EXTRA = 4;
/** No text goes on for longer than this to show what falls. */
const MAX_STEPS = 6;
/** After one of these, the reader wants to see the answer. */
const OPEN_ENDS: PurposeKind[] = ['attacks', 'fork', 'pins', 'hits pinned', 'break', 'mate threat'];
const POINT = 2.6;
const SMALL_POINT = 1.7;
/** An attack on a piece, or more. */
const BIG_POINT = 2.8;
const IS_BAD = ['Inaccuracy', 'Mistake', 'Blunder'];

/** What a search shows about a move: a threat, or what it stops or prepares. */
const PROVEN_RE = /^(?:threatens|stops|wins|forces|makes a draw)\b/;
const FORCES_RE = /^forces checkmate/;
const PLAN_RE = /^(?:prepares|makes room|lets|gets the \w+ away|moves .* away|covers|supports)\b/;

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
  const found = purposesOf(pos, move).filter(({ kind, square, weight, text }) => weight >= MIN_WEIGHT && !told.has(text) && !(text.startsWith('keeps ') && second?.from === move.to) && !(kind === 'defends' && next !== undefined && next.to === square && capturedRole(line.all[i + 1], next)) && !(kind === 'sacrifice' && (isWonBack || !isTaken)) && (!isTaken || ['wins', 'trade', 'break', 'opens'].includes(kind)));
  const isFork = found[0]?.kind === 'fork' && found[0].weight >= 3;
  const first = capturedRole(pos, move) && !isFork ? found.find(({ kind }) => kind === 'wins') : pos.isCheck() ? found.find(({ kind }) => kind === 'answers') : undefined;
  if (first) return first;
  // A pawn that nobody takes back is what a reader sees first
  if (capturedRole(pos, move) === 'pawn' && next && !isTaken && !isFork && found[0]?.kind !== 'mate threat') return { kind: 'wins', weight: 1.9, text: `takes the ${nameAt(pos, takenAt(pos, move))}`, square: move.to };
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
      // A check puts off every threat, and it says more than an open way
      if (san.endsWith('+') && / (?:stops|opens the way|makes room) /.test(text ?? '')) return null;
      // Qxd1 Nf6+ does not win the queen: she falls in the trade that is still going on
      const before = line.moves[i - 1];
      if (before && capturedRole(line.all[i - 1], before) && /^\S+ wins /.test(text ?? '')) return null;
      // A move that was there already needs no preparation
      const idea = / prepares (\S+?)[,.]/.exec(text ?? '')?.[1];
      const later = line.moves[i + 2];
      if (idea && later && pos.isLegal(later) && makeSan(pos, later) === idea && preparesPush(pos, line.moves.slice(i).map(makeUci)) === null) return null;
      return text?.startsWith(`${san} `) && !text.includes('only legal move') ? nameWin(text.slice(san.length + 1).replace(/\.$/, '')).replace(/, (?:which|because) .*/, '').replace(/\. After .*$/, '') : null;
    })
  );
  // Every move of a mating line forces the mate, but once is enough
  const last = found.findLastIndex((text) => text !== null && FORCES_RE.test(text));
  return found.map((text, i) => {
    return text === null || text.endsWith(' more room') || (i !== last && FORCES_RE.test(text)) || comesAnyway(line, i, text) ? null : text;
  });
}

/** Whether the side to move still misses something from the captures on this square. In N x N, d x N, B x d, the last one wins a pawn. */
function isBehind(line: Line, i: number): boolean {
  let first = i;
  while (first > 0 && line.moves[first - 1].to === line.moves[i].to && capturedRole(line.all[first - 1], line.moves[first - 1]) !== undefined) first -= 1;
  const side = line.all[i].turn;
  return first === 0 || balance(line.all[i], side) < balance(line.all[first], side);
}

/** Nf5 attacks the queen and the bishop, exf5 takes it, and Qxe7 takes the bishop. */
function hitsBeforeItFalls({ all, moves }: Line, i: number): string | null {
  const [move, next, second] = [moves[i], moves[i + 1], moves[i + 2]];
  if (!second || next.to !== move.to || !all[i + 1].board.has(second.to) || !all[i + 2].board.has(second.to) || second.to === move.to) return null;
  const pos = all[i + 1];
  const own = pos.board.getRole(move.to);
  const hits = [...seenFrom(pos, move.to).intersect(pos.board[pos.turn])].filter((square) => !['pawn', 'king'].includes(roleAt(pos, square)) && (square === second.to || roleAt(pos, square) === 'queen'));
  if (own === 'pawn' || !hits.includes(second.to) || hits.length < 2) return null;
  return `attacks ${hits.slice(0, 2).map((square) => `the ${nameAt(pos, square)}`).join(' and ')} at once`;
}

function describePly(line: Line, i: number, told: Set<string>, proven?: string | null): Ply {
  const [pos, move, last] = [line.all[i], line.moves[i], line.moves[i - 1]];
  const san = makeSan(pos, move);
  const isTakingBack = last !== undefined && last.to === move.to && capturedRole(line.all[i - 1], last) !== undefined;
  if (isTakingBack && isBehind(line, i)) return { san, deed: 'takes back', weight: 0 };
  const answer = answerCheck(pos, move);
  const found = mainPurpose(line, i, told);
  if (answer && found?.kind !== 'answers') return { san, deed: answer, weight: 0, kind: 'answers' };
  if (proven && !told.has(proven) && addsTo(found, proven)) {
    told.add(proven);
    const weight = PROVEN_RE.test(proven) ? 3 : PLAN_RE.test(proven) ? SMALL_POINT : 0;
    return { san, deed: proven, weight, kind: proven.startsWith('threatens') ? 'attacks' : found?.kind };
  }
  // A piece that has taken something before is not traded any more
  const hasTaken = line.moves.some((other, j) => j < i && j % 2 === i % 2 && other.to === move.from && ![undefined, 'pawn'].includes(capturedRole(line.all[j], other)) && line.moves[j + 1]?.to !== other.to);
  const bait = capturedRole(pos, move) === undefined && !san.endsWith('+') ? hitsBeforeItFalls(line, i) : null;
  if (bait) return { san, deed: bait, weight: 3, kind: 'fork' };
  const isTraded = !hasTaken && (line.moves[i + 1] === undefined || line.moves[i + 1].to === move.to);
  // Without a move that takes back it is no trade, and a check is more than a retreat
  const text = found?.kind === 'trade' && !isTraded ? `takes the ${nameAt(pos, takenAt(pos, move))}` : found?.kind === 'saves' && san.endsWith('+') ? 'gives check' : null;
  const purpose = found && text ? { ...found, text } : found;
  if (san.endsWith('#')) return { san, deed: 'gives checkmate', weight: 4, kind: 'mate threat' };
  const reply = line.moves[i + 1];
  const loser = line.all[i + 1];
  if (san.endsWith('+') && !purpose && reply && [...loser.allDests()].every(([from, squares]) => squares.isEmpty() || loser.board.getRole(from) === 'king') && loser.castles.castlingRights.intersects(loser.board[loser.turn])) return { san, deed: `gives check and stops ${sideOf(loser)} from castling`, weight: 2.6, kind: 'answers' };
  // Two knights can fall on the same square
  if (purpose && !capturedRole(pos, move)) told.add(purpose.text);
  const taken = capturedRole(pos, move);
  // "attacks the bishop on d4 with Rxd8" hides the rook that falls, and "opens the way" hides the check
  if (purpose && ((taken && taken !== 'pawn' && /^(?:attacks|uncovers|pins|opens|adds) /.test(purpose.text)) || (san.endsWith('+') && /^(?:opens|makes room|gives|adds) (?!check)/.test(purpose.text)))) return { san, deed: taken ? `takes the ${taken} on ${makeSquare(takenAt(pos, move))}` : 'gives check', weight: purpose.weight, kind: taken ? 'wins' : 'answers' };
  const plain = taken ? `takes the ${taken} on ${makeSquare(takenAt(pos, move))}` : null;
  return { san, deed: purpose?.text.replace(/ that (?:attacks|gives) .*$/, '') ?? plain, weight: purpose && (!DULL.includes(purpose.kind) || purpose.text.includes(' and attacks ')) ? purpose.weight : 0, kind: purpose?.text.includes(' and attacks ') && purpose.kind === 'saves' ? 'attacks' : purpose?.kind };
}

/** A line does not stop in the middle of an exchange, and not on a threat when the next move answers it. */
function findEnd(line: Line, plies: (Ply | null)[], last: number, from: number, isAlone: boolean): number {
  let end = last;
  const isCapture = (i: number): boolean => line.moves[i] !== undefined && capturedRole(line.all[i], line.moves[i]) !== undefined;
  const { kind, deed } = plies[last]!;
  if ((deed && FORCES_RE.test(deed)) || plies[last]?.san.endsWith('#')) return last;
  if (kind && OPEN_ENDS.includes(kind) && plies[last + 1]?.deed) end += 1;
  // Whoever has stopped a threat then has to deal with the next one
  if (end === last && deed?.startsWith('stops') && (plies[last + 1]?.weight ?? 0) >= SMALL_POINT) end += 1;
  // Go on while something falls, but not through moves that nobody can explain
  const finish = (): void => {
    while (plies[end + 1]?.deed && isCapture(end + 1)) end += 1;
  };
  finish();
  // A piece that falls right after it is what the line was about
  const isPiece = (i: number): boolean => line.moves[i] !== undefined && ![undefined, 'pawn'].includes(capturedRole(line.all[i], line.moves[i]));
  // An attack that ends in a capture on that square is shown until the capture
  const target = line.moves[end + 2];
  const isWon = target !== undefined && /^(?:moves .* and )?attacks /.test(plies[end]?.deed ?? '') && plies[end]?.deed?.endsWith(` on ${makeSquare(target.to)}`);
  if (end - from < MAX_STEPS - 2 && !isPiece(end) && (isPiece(end + 2) || isWon) && (isWon || plies[end + 1]?.deed) && plies[end + 2]?.kind === 'wins') {
    end += 2;
    finish();
  }
  // "prepares Ba5" waits for Ba5, and after a check the next move matters
  const prepared = / ?(?:prepares|makes room for) (\S+)$/.exec(plies[end]?.deed ?? '')?.[1];
  const isOpen = (prepared !== undefined && plies[end + 2]?.san === prepared) || (plies[end]?.san.endsWith('+') && !isCapture(end) && plies[end + 2]?.deed);
  if (isOpen && end - from < MAX_STEPS - 2) {
    end += 2;
    finish();
  }
  // The answer attacks two things at once
  if (plies[end + 1]?.kind === 'fork' && plies[end + 1]!.weight >= 3 && end - from < MAX_STEPS - 1) {
    end += 1;
    finish();
  }
  // The next move makes the point of the line, and then its answer matters too
  const following = plies[end + 1];
  if (isAlone && end - from < MAX_STEPS - 3 && following?.deed && following.weight >= BIG_POINT && following.kind && [...OPEN_ENDS, 'wins'].includes(following.kind)) {
    end += plies[end + 2]?.deed && following.kind !== 'wins' ? 2 : 1;
    finish();
  }
  // Stepping out of a check says nothing by itself
  return end === last + 1 && plies[end]?.kind === 'answers' ? last : end;
}

/** The reader is not left with a check, an attack or a piece that falls next. A line runs on to a quiet move, or stops at an earlier win. */
function settle(line: Line, plies: (Ply | null)[], end: number, from: number, max: number): number {
  const isOpen = (i: number): boolean => {
    const next = line.moves[i + 1];
    const { san, kind } = plies[i]!;
    if (!next || san.endsWith('#')) return false;
    const falls = capturedRole(line.all[i + 1], next);
    return san.endsWith('+') || (kind !== undefined && OPEN_ENDS.includes(kind)) || (falls !== undefined && (falls !== 'pawn' || next.to === line.moves[i].to));
  };
  if (!isOpen(end)) return end;
  for (let i = end + 1; i <= max && plies[i]?.deed; i += 1) if (!isOpen(i)) return i;
  // A win that the other side makes up for is no place to stop
  const isLasting = (i: number): boolean => !line.moves.some((move, j) => j > i && j <= end + 2 && j % 2 !== i % 2 && ![undefined, 'pawn'].includes(capturedRole(line.all[j], move)));
  for (let i = end - 1; i > from; i -= 1) if (plies[i]?.kind === 'wins' && plies[i]!.weight >= POINT && !isOpen(i) && isLasting(i)) return i;
  return end;
}

const otherOf = (side: 'White' | 'Black'): 'White' | 'Black' => (side === 'White' ? 'Black' : 'White');

/** Every move has a side, also when nobody can say what it is for. */
function describeStep(side: string, san: string, deed: string | null): string {
  if (!deed) return `${side} ${san.endsWith('+') ? 'gives check with' : 'plays'} ${san}`;
  if (/[,.]| and (?:prepares|wins) /.test(deed) || PLAN_RE.test(deed)) return `${side} plays ${san}, which ${deed}`;
  return deed.includes(' with ') ? `${side} plays ${san} and ${deed}` : `${side} ${deed} with ${san}`;
}

/** A threat that the text has just named is not named again. */
function shortenAnswer(deed: string, last: string | null | undefined): string {
  const [, san, square] = /^stops .* with (\S*?([a-h][1-8])\S*)$/.exec(deed) ?? [];
  if (!san || !last) return deed;
  if (last.startsWith('threatens') && last.endsWith(` with ${san}`)) return 'stops that';
  return /^(?:moves .* and )?attacks /.test(last) && last.endsWith(` on ${square}`) ? 'answers that' : deed;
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
  // After "forces checkmate" there is nothing left to tell
  const forced = plies.findIndex((ply) => ply?.deed && FORCES_RE.test(ply.deed));
  const final = plies.findIndex((ply) => ply?.san.endsWith('#'));
  const mate = final >= 0 ? final : forced;
  // Whoever is mated has no plan any more
  for (const [i, ply] of plies.entries()) {
    if (ply && final >= 0 && i % 2 !== final % 2 && capturedRole(line.all[i], line.moves[i]) === undefined && ply.kind !== 'answers') ply.deed = null;
    if (ply && final > i && ply.deed && FORCES_RE.test(ply.deed)) ply.deed = null;
  }
  const near = plies.slice(0, mate >= 0 ? mate + 1 : from + count);
  // Something that falls says more than a small plan
  const falls = near.findLastIndex((ply) => ply?.kind === 'wins');
  const isPoint = (ply: Ply | null): boolean => ply !== null && ply.weight >= minPoint;
  // An attack that the next move answers changes little, so a line only ends there when it has nothing else
  const isParried = (i: number): boolean => ['attacks', 'break'].includes(plies[i]?.kind ?? '') && /^(?:moves the \w+ out of danger|stops|protects)/.test(plies[i + 1]?.deed ?? '');
  const lasting = near.findLastIndex((ply, i) => isPoint(ply) && !isParried(i));
  const point = mate >= 0 ? mate : minPoint < POINT && falls >= 0 ? falls : lasting >= 0 ? lasting : near.findIndex(isPoint);
  if (point < 0) return null;
  const end = findEnd(line, plies, point, from, count === MAX_PLIES);
  if (end === from && line.moves[from - 1] === undefined && plies[from]?.kind === 'wins' && kind === 'next') return null;
  const last = settle(line, plies, end, from, from + (count === MAX_PLIES ? MAX_STEPS : MAX_STEPS - 2));
  const sentences: string[] = [];
  for (const [i, ply] of plies.slice(from, last + 1).entries()) {
    const { deed, san, side } = ply!;
    const step = describeStep(side, san, deed && shortenAnswer(deed, plies[from + i - 1]?.deed));
    // Two moves make one sentence
    if (i % 2 === 1) sentences.push(`${sentences.pop()!.slice(0, -1)}, and ${step}.`);
    else if (i > 0) sentences.push(`${step}.`);
    else {
      const start = begin.with ? `With ${begin.with} instead` : begin.after ? `After ${begin.isShared || begin.after.startsWith('O-O') ? `${otherOf(side)}'s ` : ''}${begin.after}` : '';
      sentences.push(start ? `${start}, ${step}.` : `${step}.`);
    }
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

/** The short explanation sometimes goes on after the reply: "Then Qxa1+ takes the rook on a1." */
function countTold({ all, moves }: Line, from: number, shown: string): number {
  return moves[from] !== undefined && shown.includes(` Then ${makeSan(all[from], moves[from])} `) ? from + 1 : from;
}

/** The best line of a position, and the first move of it to tell. */
function readPosition(fen: string, scores: EngineEval, shown: string) {
  const start = readFen(fen);
  const line = start && followLine(start, scores.pvs[0]?.moves ?? []);
  if (!line || line.moves.length < 3) return null;
  const [best, reply] = line.moves;
  const replySan = makeSan(line.all[1], reply);
  const isReplyTold = isNamed(shown, replySan, makeSan(line.all[0], best));
  const from = isReplyTold ? countTold(line, 2, shown) : 1;
  return { line, from, after: makeSan(line.all[from - 1], line.moves[from - 1]) };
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
  const played = readMove(start, move.uci);
  const isReplyTold = first !== undefined && isNamed(shown, makeSan(next, first), played ? makeSan(start, played) : '');
  // Once a piece is lost for nothing, the rest of that line teaches little
  const isOver = /\b(?:loses (?:the queen|a rook|a bishop|a knight)(?: and [^.]*)?[.,]|allows (?:mate|checkmate))/.test(shown) && isReplyTold;
  return { start, next, reply, best, isReplyTold, from: isReplyTold ? countTold(reply, 1, shown) : 0, isOver, hasBetter: IS_BAD.includes(verdict) && best.moves.length > 0 };
}

/** The sentences that make a short explanation longer. */
export function walkMove(input: WalkInput, proof = NO_PROOF): Walk[] {
  const lines = readLines(input);
  if (!lines) return [];
  const { start, reply, best, isReplyTold, from, isOver, hasBetter } = lines;
  const played = readMove(start, input.move.uci);
  const san = isReplyTold ? makeSan(reply.all[from - 1], reply.moves[from - 1]) : '';
  const begin = isReplyTold ? { after: san, isShared: played !== null && san === makeSan(start, played) } : {};
  const writeNext = (minPoint: number, count?: number): Walk | null => (isOver ? null : walk(reply, from, begin, readTold(input.shown), minPoint, proof.next, 'next', count));
  const writeBest = (minPoint: number, count?: number): Walk | null => (hasBetter ? walk(best, 1, { with: makeSan(start, best.moves[0]) }, readTold(input.shown), minPoint, proof.best, 'instead', count) : null);
  // The reader first wants to see what the mistake leads to
  const punished = writeNext(POINT) ?? writeNext(SMALL_POINT);
  if (!punished) return [writeBest(POINT) ?? writeBest(SMALL_POINT)].filter((found) => found !== null);
  const instead = writeBest(POINT, MAX_PLIES_OF_TWO);
  const shorter = instead && (writeNext(POINT, MAX_PLIES_OF_TWO) ?? writeNext(SMALL_POINT, MAX_PLIES_OF_TWO));
  const told = shorter ?? punished;
  // "White plays b4. With b4 instead, ..." puzzles the reader when the same move comes a little later
  const isPlayedLater = instead && told.moves.some(({ san, side }) => side === sideOf(start) && san === makeSan(start, best.moves[0]));
  return (isPlayedLater ? [writeBest(POINT)] : [told, instead]).filter((found) => found !== null);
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
