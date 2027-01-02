/**
 * Sentences around the explanation: the name of the opening, and the bigger plan when both the move and the best move
 * are quiet. They are added to the finished text, so the language model never sees them and cannot change them.
 */

import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { Color, NormalMove, Role, Square } from 'chessops/types';
import { makeSquare, opposite, squareFile, squareRank } from 'chessops/util';
import { knightAttacks, pawnAttacks } from 'chessops/attacks';
import type { EngineEval } from '../types.js';
import { balance, capturedRole, followLine, isEnPrise, isUncastled } from './claimBoard.js';
import { readFen } from './moveReason.js';
import { attackersOf, withTurn } from './movePurpose.js';
import { openingAt } from './openingNames.js';
import { backwardPawns, fileSquares, isolatedPawns, isStrongSquare, passedPawns, piecesAtHome, rowFor } from './pawnFeatures.js';
import { PLAN_SENTENCES, type PlanId } from './planSentences.js';
import { readMove } from './purposeReason.js';

export interface Frame {
  /** Comes before the explanation. */
  start?: string;
  /** Comes after it. */
  end?: string;
  /** The opening or the plan that it tells. One game tells each of them once. */
  topic?: string;
}

/** What the sentence about a plan is about. */
interface Plan {
  id: PlanId;
  side?: Color;
  square?: Square;
  file?: number;
  wing?: 'kingside' | 'queenside';
}

/** With more words than this, the explanation has enough to tell. */
const MAX_WORDS = 32;
/** From here on, a side is winning. Hundredths of a pawn. */
const WINNING = 400;
const LEVEL = 200;
const MUCH_WORSE = 120;

const count = (pos: Chess, side: Color, ...roles: Role[]): number => roles.reduce((total, role) => total + pos.board.pieces(side, role).size(), 0);
const SIDES = ['white', 'black'] as const;
const both = (test: (side: Color) => boolean): boolean => SIDES.every(test);
const hasQueens = (pos: Chess): boolean => both((side) => count(pos, side, 'queen') > 0);
const isEndgame = (pos: Chess): boolean => pos.board.queen.isEmpty() && both((side) => count(pos, side, 'rook', 'bishop', 'knight') <= 2);
const cpFor = (scores: EngineEval, side: Color): number | null => {
  const score = scores.pvs[0]?.score;
  return score?.type === 'cp' ? (side === 'white' ? score.value : -score.value) : null;
};

/** The side of the board where a king has found a place. */
function wingOfKing(pos: Chess, side: Color): 'kingside' | 'queenside' | null {
  const king = pos.board.kingOf(side)!;
  if (rowFor(king, side) > 1 || isUncastled(pos, side)) return null;
  return squareFile(king) >= 6 ? 'kingside' : squareFile(king) <= 2 ? 'queenside' : null;
}

function findOppositeCastling(pos: Chess): Plan[] {
  const [white, black] = SIDES.map((side) => wingOfKing(pos, side));
  return hasQueens(pos) && white && black && white !== black && pos.fullmoves <= 30 && both((side) => count(pos, side, 'rook', 'bishop', 'knight') >= 3) ? [{ id: 'oppositeCastling' }] : [];
}

/** The king lost the right to castle on its own squares, while the other king is safe. */
function findKingInCenter(pos: Chess): Plan[] {
  return SIDES.filter((side) => {
    const king = pos.board.kingOf(side)!;
    const isStuck = [3, 4].includes(squareFile(king)) && rowFor(king, side) <= 1 && pos.castles.castlingRights.intersect(pos.board[side]).isEmpty();
    return isStuck && hasQueens(pos) && wingOfKing(pos, opposite(side)) && count(pos, opposite(side), 'rook', 'bishop', 'knight') >= 3;
  }).map((side) => ({ id: 'kingInCenter', side }));
}

function findIsolatedQueenPawn(pos: Chess): Plan[] {
  if (!hasQueens(pos) || pos.fullmoves > 25) return [];
  return SIDES.flatMap((side) => {
    const isOpen = pos.board.pieces(opposite(side), 'pawn').intersect(fileSquares(3)).isEmpty();
    const square = isolatedPawns(pos, side).find((pawn) => squareFile(pawn) === 3 && rowFor(pawn, side) === 3);
    const isSingle = pos.board.pieces(side, 'pawn').intersect(fileSquares(3)).size() === 1;
    return isOpen && isSingle && Math.abs(balance(pos, side)) < 2 && square !== undefined && !passedPawns(pos, side).includes(square) && count(pos, side, 'bishop', 'knight') >= 2 ? [{ id: 'isolatedQueenPawn' as const, side, square }] : [];
  });
}

/** Both centre pawns of both sides stand against each other. */
function findLockedCenter(pos: Chess): Plan[] {
  const [white, black] = SIDES.map((side) => pos.board.pieces(side, 'pawn'));
  const fronts = [3, 4].map((file) => [...white.intersect(fileSquares(file))].find((pawn) => black.has(pawn + 8)));
  if (fronts.some((pawn) => pawn === undefined)) return [];
  // A pawn that can still take one of them opens the centre, also en passant
  const isTense = fronts.some((pawn) => pawnAttacks('white', pawn!).intersects(black) || pawnAttacks('black', pawn! + 8).intersects(white));
  if (isTense || pos.epSquare !== undefined) return [];
  const [d, e] = fronts.map((pawn) => squareRank(pawn!));
  if (Math.abs(d - e) !== 1 || !hasQueens(pos) || pos.fullmoves > 30) return [];
  const white_ = e > d ? 'kingside' : 'queenside';
  const mover = opposite(pos.turn);
  const wing = mover === 'white' ? white_ : white_ === 'kingside' ? 'queenside' : 'kingside';
  return [{ id: 'chain', side: mover, wing }, { id: 'lockedCenter' }];
}

function findEndgame(pos: Chess, scores: EngineEval): Plan[] {
  const pieces = (side: Color): Record<'rook' | 'bishop' | 'other', number> => ({ rook: count(pos, side, 'rook'), bishop: count(pos, side, 'bishop'), other: count(pos, side, 'queen', 'knight') });
  const [white, black] = SIDES.map(pieces);
  if (white.other + black.other > 0 || !both((side) => count(pos, side, 'pawn') > 0)) return [];
  const { rook, bishop } = { rook: white.rook + black.rook, bishop: white.bishop + black.bishop };
  if (rook + bishop === 0) return [{ id: 'pawnEndgame' }];
  if (white.rook !== black.rook || white.bishop !== black.bishop) return [];
  if (bishop === 0 && rook <= 4) return [{ id: 'rookEndgame' }];
  const [one, two] = [...pos.board.bishop].map((square) => (squareFile(square) + squareRank(square)) % 2);
  const isClose = Math.abs(cpFor(scores, 'white') ?? WINNING) < LEVEL;
  return rook === 0 && bishop === 2 && one !== two && isClose ? [{ id: 'oppositeBishopsEnd' }] : [];
}

/** A passed pawn far from every other pawn, when only the kings can stop each other. */
function findOutsidePasser(pos: Chess): Plan[] {
  if (!isEndgame(pos)) return [];
  return SIDES.flatMap((side) => {
    const square = passedPawns(pos, side).find((pawn) => {
      const others = [...pos.board.pawn.without(pawn)];
      const king = pos.board.kingOf(opposite(side))!;
      return others.length >= 2 && others.every((other) => Math.abs(squareFile(other) - squareFile(pawn)) >= 3) && Math.abs(squareFile(king) - squareFile(pawn)) <= 4;
    });
    return square === undefined ? [] : [{ id: 'outsidePasser' as const, side, square }];
  });
}

function findAheadTrade(pos: Chess, scores: EngineEval): Plan[] {
  return SIDES.filter((side) => balance(pos, side) >= 3 && (cpFor(scores, side) ?? 0) >= WINNING && count(pos, opposite(side), 'queen', 'rook', 'bishop', 'knight') >= 2).map((side) => ({ id: 'aheadTrade', side }));
}

function findBishopPair(pos: Chess): Plan[] {
  const hasPair = (side: Color): boolean => {
    const colors = [...pos.board.pieces(side, 'bishop')].map((square) => (squareFile(square) + squareRank(square)) % 2);
    return colors.includes(0) && colors.includes(1);
  };
  return SIDES.filter((side) => hasPair(side) && count(pos, opposite(side), 'bishop') < 2 && count(pos, opposite(side), 'bishop', 'knight') >= 1 && Math.abs(balance(pos, side)) < 2).map((side) => ({ id: 'bishopPair', side }));
}

/** The only open file, with no rook or queen on it yet. */
function findOpenFile(pos: Chess): Plan[] {
  const open = [0, 1, 2, 3, 4, 5, 6, 7].filter((file) => pos.board.pawn.intersect(fileSquares(file)).isEmpty());
  const isFree = open.length === 1 && open[0] >= 2 && open[0] <= 5 && pos.board.rooksAndQueens().intersect(fileSquares(open[0])).isEmpty();
  return isFree && both((side) => count(pos, side, 'rook') > 0 && piecesAtHome(pos, side).length <= 2) ? [{ id: 'openFile', file: open[0] }] : [];
}

function findDevelopment(pos: Chess): Plan[] {
  const out = (side: Color): number => count(pos, side, 'bishop', 'knight') - piecesAtHome(pos, side).length;
  return SIDES.filter((side) => pos.fullmoves >= 5 && pos.fullmoves <= 15 && out(side) - out(opposite(side)) >= 2 && isUncastled(pos, opposite(side)) && Math.abs(balance(pos, side)) < 3).map((side) => ({ id: 'development', side }));
}

function findBackwardPawn(pos: Chess): Plan[] {
  return SIDES.flatMap((side) => {
    // A piece in front of it keeps the rooks away
    const isInView = (pawn: Square): boolean => [...fileSquares(squareFile(pawn)).intersect(pos.board[opposite(side)])].every((other) => rowFor(other, opposite(side)) <= rowFor(pawn, opposite(side)));
    const square = backwardPawns(pos, opposite(side)).find(isInView);
    return square !== undefined && count(pos, side, 'rook') > 0 && pos.fullmoves >= 8 ? [{ id: 'backwardPawn' as const, side, square }] : [];
  });
}

/** A square for a knight that is one or two jumps away. */
function findOutpost(pos: Chess): Plan[] {
  if (isEndgame(pos)) return [];
  return SIDES.flatMap((side) => {
    const own = withTurn(pos, side);
    const isSafe = (square: Square): boolean => !pos.board[side].has(square) && !pawnAttacks(side, square).intersects(pos.board.pieces(opposite(side), 'pawn')) && attackersOf(pos, square, opposite(side)).length === 0;
    const isHole = (square: Square): boolean => rowFor(square, side) >= 4 && isStrongSquare(own, square, side) && !pos.board.occupied.has(square);
    for (const knight of pos.board.pieces(side, 'knight')) {
      if (isStrongSquare(own, knight, side)) continue;
      const near = [...knightAttacks(knight)];
      const square = near.find(isHole) ?? near.filter(isSafe).flatMap((step) => [...knightAttacks(step)]).find(isHole);
      if (square !== undefined) return [{ id: 'outpost' as const, side, square }];
    }
    return [];
  });
}

/** What both sides play for, the most telling first. */
function findPlans(pos: Chess, scores: EngineEval): Plan[] {
  return [
    ...findOutsidePasser(pos),
    ...findEndgame(pos, scores),
    ...findOppositeCastling(pos),
    ...findKingInCenter(pos),
    ...findLockedCenter(pos),
    ...findIsolatedQueenPawn(pos),
    ...findOutpost(pos),
    ...findDevelopment(pos),
    ...findBackwardPawn(pos),
    ...findOpenFile(pos),
    ...findBishopPair(pos),
    ...findAheadTrade(pos, scores),
  ];
}

const capitalize = (word: string): string => word[0].toUpperCase() + word.slice(1);

/** These are good news for the side that they are about, so that side may not be much worse. */
const GOOD_NEWS: PlanId[] = ['outpost', 'development', 'bishopPair', 'backwardPawn', 'chain', 'outsidePasser'];

/** The explanation tells this already, or the other side has bigger things on the board. */
function isOutOfPlace({ id, side, square, file }: Plan, scores: EngineEval, source: string): boolean {
  const names = [square === undefined ? '' : makeSquare(square), file === undefined ? '' : `${'abcdefgh'[file]}-file`].filter(Boolean);
  if (names.some((name) => source.includes(name))) return true;
  const winner = side && id === 'kingInCenter' ? opposite(side) : side;
  return winner !== undefined && (GOOD_NEWS.includes(id) || id === 'kingInCenter') && (cpFor(scores, winner) ?? 0) < -MUCH_WORSE;
}

/** The same position always gets the same words. */
function sayPlan({ id, side = 'white', square, file, wing }: Plan, pos: Chess): string {
  const sentences = PLAN_SENTENCES[id];
  const words: Record<string, string> = {
    Side: capitalize(side),
    Other: capitalize(opposite(side)),
    side,
    other: opposite(side),
    square: square === undefined ? '' : makeSquare(square),
    file: file === undefined ? '' : 'abcdefgh'[file],
    wing: wing ?? '',
  };
  return sentences[(pos.fullmoves + pos.board.occupied.size()) % sentences.length].replace(/\{(\w+)\}/g, (_all, name: string) => words[name]);
}

/** No capture, no check and no promotion. */
function isQuiet(pos: Chess, move: NormalMove): boolean {
  const next = pos.clone();
  next.play(move);
  return capturedRole(pos, move) === undefined && !move.promotion && !next.isCheck();
}

const nameOfOpening = (pos: Chess, fen: string): string | null => (pos.fullmoves <= 20 ? (openingAt(fen)?.name ?? null) : null);

export interface FrameInput {
  /** The text is about the position, and `uci` is the best move. */
  isPosition: boolean;
  move: { fenBefore: string; fenAfter: string; uci: string };
  verdict: string;
  before: EngineEval;
  after?: EngineEval | null;
  /** The explanation itself. */
  source: string;
  /** The topics that other moves of this game have told already. */
  told?: ReadonlySet<string>;
}

/** "This is the Ruy Lopez." when the move brings a name that the position did not have, and "Bb5 would be the Ruy Lopez." */
function frameOpening({ isPosition, move, before, told }: FrameInput, start: Chess, next: Chess, best: NormalMove | undefined): Frame {
  const was = nameOfOpening(start, move.fenBefore);
  const name = isPosition ? was : nameOfOpening(next, move.fenAfter);
  const isNew = name && (isPosition || name !== was) && !told?.has(name);
  const frame: Frame = isNew ? { start: `This is ${name}.`, topic: name } : {};
  if (isPosition) return frame;
  if (!best || before.pvs[0].moves[0] === move.uci) return frame;
  const other = start.clone();
  other.play(best);
  const wanted = openingAt(makeFen(other.toSetup()));
  // Later on, the game is in that opening already. "Nf3 would be the King's Knight Opening" says nothing
  const isChoice = wanted && !/^the (?:King|Queen)'s (?:Pawn|Knight) /.test(wanted.name) && (wanted.isVariation || start.fullmoves <= 2) && ![was, name].includes(wanted.name);
  return isChoice ? { ...frame, end: `${makeSan(start, best)} would be ${wanted.name}.` } : frame;
}

/** A check or a capture that comes before the side takes back: "Bxf7+ is a zwischenzug: White takes back on d4 a move later." */
function findZwischenzug(start: Chess, line: string[], source: string): string | null {
  const { all, moves } = followLine(start, line.slice(0, 4));
  const [first, between, , back] = moves;
  if (!back || capturedRole(start, first) === undefined || between.to === first.to || back.to !== first.to) return null;
  const isForcing = all[2].isCheck() || capturedRole(all[1], between) !== undefined;
  // In check there is no time to take back, and then the move is no choice
  if (!isForcing || all[1].isCheck() || !isEnPrise(all[1], first.to)) return null;
  const san = makeSan(all[1], between);
  return source.includes(` ${san}`) ? `${san} is a zwischenzug: ${capitalize(all[1].turn)} takes back on ${makeSquare(first.to)} a move later.` : null;
}

/** What belongs around an explanation. Empty when there is nothing to add. */
export function frameOf(input: FrameInput): Frame {
  const { isPosition, move, before, after, source, told, verdict } = input;
  const [start, next] = [readFen(move.fenBefore), readFen(move.fenAfter)];
  const played = start && readMove(start, move.uci);
  if (!start || !next || !played || next.isEnd()) return {};
  const best = readMove(start, before.pvs[0]?.moves[0]) ?? undefined;
  const frame = frameOpening(input, start, next, best);
  const trick = findZwischenzug(start, [move.uci, ...((isPosition ? before.pvs[0]?.moves.slice(1) : after?.pvs[0]?.moves) ?? [])], source) ?? findZwischenzug(start, before.pvs[0]?.moves ?? [], source);
  if (trick && !frame.end) return { ...frame, end: trick };
  const isShort = source.split(/\s+/).length <= MAX_WORDS && !/^(?:Mistake|Blunder|Miss)/.test(verdict);
  const scores = isPosition ? before : after;
  const isCalm = best && isQuiet(start, played) && isQuiet(start, best) && !start.isCheck() && before.pvs[0].score.type === 'cp' && scores?.pvs[0]?.score.type === 'cp';
  if (!scores || !isShort || !isCalm || frame.start || frame.end || BIG_REASON.test(source)) return frame;
  const pos = isPosition ? start : next;
  const plan = findPlans(pos, scores).find((found) => !told?.has(found.id) && !isOutOfPlace(found, scores, source));
  return plan ? { end: sayPlan(plan, pos), topic: plan.id } : frame;
}

/** Something happens right away, so the plan can wait. */
const BIG_REASON = /mate|hanging|loses|costs|\bwins?\b|fork|\bpins?\b|skewer|traps|discovered|a draw|promot/;

/** The text with its frame. In a longer text, the frame stays around the first part. */
export function addFrame(text: string, frame?: Frame | null): string {
  const [first, ...rest] = text.split('\n\n');
  return [[frame?.start, first, frame?.end].filter(Boolean).join(' '), ...rest].join('\n\n');
}

/** The text that was there before `addFrame`. */
export function dropFrame(text: string, frame?: Frame | null): string {
  const [first, ...rest] = text.split('\n\n');
  const { start = '', end = '' } = frame ?? {};
  const isFramed = first.startsWith(start) && first.endsWith(end);
  return isFramed ? [first.slice(start.length, first.length - end.length).trim(), ...rest].join('\n\n') : text;
}
