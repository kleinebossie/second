/**
 * Gives the ideas in the text from code the names that players use: an outpost, a tempo, a pawn storm.
 *
 * Every idea is proven before it gets here, and this is the last step, so no other rule has to know these words. A term
 * that says more than the plain words did is checked on the board first.
 */

import { kingAttacks, pawnAttacks } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import type { NormalMove, Role, Square } from 'chessops/types';
import { makeSquare, opposite, squareFile } from 'chessops/util';
import type { EngineEval } from '../types.js';
import { findChases } from './chase.js';
import { balance, capturedRole, followLine, hasMateInOne, isEnPrise, type Line, plain } from './claimBoard.js';
import { attackersOf, CENTER, nameAt, roleAt, seenFrom, withTurn } from './movePurpose.js';
import { backwardPawns, isolatedPawns, rowFor } from './pawnFeatures.js';
import { readFen } from './moveReason.js';

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\=]/g, '\\$&');

type Rename = [from: string | RegExp, to: string];

/** One move of a line, with the move that answers it. */
interface Deed {
  before: Chess;
  after: Chess;
  move: NormalMove;
  answer?: NormalMove;
  /** From this move on. */
  line: Line;
  /** It takes what has just taken something on the same square. */
  isRecapture: boolean;
  /** The second move of a side in the line. */
  isLater: boolean;
  /** Material that the side still has won a few moves later, in pawns. */
  gain: number;
}

/** These words always mean the same as the term. */
const ALWAYS: Rename[] = [
  [/puts the knight on a strong square where no pawn can chase it/g, 'puts the knight on an outpost where no pawn can chase it'],
  [/gives the king room to move/g, 'gives the king some luft'],
  [/gives up the (\w+) to open up the king/g, 'sacrifices the $1 to open up the king'],
  [/gives up the pair of bishops/g, 'gives up the bishop pair'],
  [/puts the knight on the edge of the board/g, 'puts the knight on the rim'],
  [/brings the knight back from the edge of the board/g, 'brings the knight back from the rim'],
  [/\bmoves the (same )?(knight|bishop|queen) again while /g, 'wastes a tempo by moving the $1$2 again while '],
  [/attacks the ((?:queen|rook|bishop|knight|pawn) on \w\d) together with the ((?:queen|rook|bishop) on \w\d)/g, 'lines up a battery with the $2 against the $1'],
  [/which takes back\b/g, 'which recaptures'],
];

const isPiece = (role: Role | undefined): boolean => role !== undefined && role !== 'pawn' && role !== 'king';

/** True when the answer attacks the piece that came to `square`. */
function hitsBack(after: Chess, answer: NormalMove, square: Square): boolean {
  const answered = after.clone();
  answered.play(answer);
  return !answered.isEnd() && isEnPrise(withTurn(answered, after.turn), square);
}

/** The piece that the move hits, and that has to run away right after it. */
function findChased({ before, after, move, answer }: Deed): Square | undefined {
  if (!answer || after.isCheck() || isEnPrise(after, move.to)) return undefined;
  // A queen that faces a queen offers a trade
  if (roleAt(after, answer.from) === roleAt(after, move.to)) return undefined;
  const isFresh = !seenFrom(before, move.from).has(answer.from);
  const isGone = isPiece(roleAt(after, answer.from)) && seenFrom(after, move.to).has(answer.from) && answer.to !== move.to;
  if (!isGone) return undefined;
  // A pawn kicks a piece anyway. For a tempo, the answer may not take something or hit back
  if (roleAt(before, move.from) !== 'pawn' && (capturedRole(after, answer) || hitsBack(after, answer, move.to))) return undefined;
  // It was in danger, so it does not just go somewhere else
  return isFresh && isEnPrise(withTurn(after, before.turn), answer.from) ? answer.from : undefined;
}

/** "g5 kicks the bishop on h4", "Nf6 develops with tempo by hitting the queen on d5" */
function nameChase(deed: Deed): Rename[] {
  const chased = findChased(deed);
  if (chased === undefined) return [];
  const { before, after, move } = deed;
  const role = roleAt(before, move.from);
  const target = `the ${nameAt(after, chased)}`;
  const isFirstMove = ['knight', 'bishop'].includes(role) && rowFor(move.from, before.turn) === 0 && before.fullmoves <= 18;
  const gain = (chased + move.to) % 2 ? `hits ${target} with tempo` : `gains a tempo on ${target}`;
  const deedText = role === 'pawn' ? `kicks ${target}` : isFirstMove ? `develops with tempo by hitting ${target}` : gain;
  const taken = `threatens to win (?:a|the) ${roleAt(after, chased)} with \\S*x${makeSquare(chased)}\\+?`;
  return [[new RegExp(`(?<!out of danger and )(?:attacks ${target}|${taken}(?=[.,]| and))(?! and (?:the\\b|uncovers|opens)| together| that)`, 'g'), deedText]];
}

/** A piece that can leave is attacked. "Threatens to win a rook" is for a rook that cannot get away. */
const nameAttack = ({ line }: Deed): Rename[] => findChases(line).map(({ san, role, deed }) => {
  const [prize, take] = [`(?:a|the) ${role}(?: for (?:a|the|two|three) \\w+)?`, `${escapeRe(plain(san))}\\+?`];
  return [new RegExp(`threatens (?:to win ${prize} with ${take}|${take}, which would win ${prize})(?=[.,]| and (?!a |the |two ))`, 'g'), deed.replace('uncovers an attack on', 'opens a discovered attack on')];
});

/** The attacked piece goes away. */
const nameEscape = ({ before, after, move }: Deed): Rename[] =>
  isPiece(roleAt(before, move.from)) && isEnPrise(withTurn(before, after.turn), move.from) && !isEnPrise(after, move.to) && !(before.isCheck() || hasMateInOne(withTurn(before, after.turn))) ? [['stops that threat', `moves the ${roleAt(before, move.from)} out of danger`]] : [];

/** "d5 hits the pawn on e4 with a pawn break": a push in or next to the centre. */
function nameBreak({ before, after, move }: Deed): Rename[] {
  if (roleAt(before, move.from) !== 'pawn' || capturedRole(before, move) || before.fullmoves < 4 || isEnPrise(after, move.to)) return [];
  const hits = [...pawnAttacks(before.turn, move.to).intersect(after.board.pieces(after.turn, 'pawn'))];
  const isCentral = (square: Square): boolean => CENTER.includes(square) || CENTER.includes(move.to);
  return hits.filter(isCentral).map((square) => [`challenges the pawn on ${makeSquare(square)}`, `hits the pawn on ${makeSquare(square)} with a pawn break`]);
}

/** "takes the hanging pawn on e5" */
function nameHanging({ before, move, isRecapture, gain }: Deed): Rename[] {
  const role = capturedRole(before, move);
  // In the Petrov, both sides take a pawn that nobody protects, and nothing is won
  if (!role || isRecapture || gain < (role === 'pawn' ? 1 : 2) || !before.board.has(move.to) || attackersOf(before, move.to, opposite(before.turn)).length > 0) return [];
  const name = `${role} on ${makeSquare(move.to)}`;
  return [[new RegExp(`takes the (?:unprotected )?${name}(?! that| with|[^.]* material is even again)`, 'g'), `${role === 'pawn' ? 'takes' : 'picks up'} the hanging ${name}`]];
}

/** A bishop on the long diagonal, from the square where the knight pawn stood. */
function nameFianchetto({ before, move }: Deed): Rename[] {
  const isHome = squareFile(move.to) === 1 || squareFile(move.to) === 6;
  const isOwnWing = Math.abs(squareFile(move.to) - squareFile(move.from)) === 1;
  return roleAt(before, move.from) === 'bishop' && rowFor(move.from, before.turn) === 0 && rowFor(move.to, before.turn) === 1 && isHome && isOwnWing ? [['develops the bishop', 'fianchettoes the bishop']] : [];
}

/** More than one pawn goes at the king, or the own king is on the other wing and has nothing to fear from it. */
function nameStorm({ before, move }: Deed): Rename[] {
  const [mine, theirs] = [before.board.kingOf(before.turn)!, before.board.kingOf(opposite(before.turn))!].map(squareFile);
  const isFar = Math.abs(mine - theirs) >= 3;
  const others = [...before.board.pieces(before.turn, 'pawn')].filter((square) => square !== move.from && rowFor(square, before.turn) >= 3);
  const isGoing = others.some((square) => Math.abs(squareFile(square) - theirs) <= 2 && ![3, 4].includes(squareFile(square)));
  if (!isFar && !isGoing) return [];
  return [[/pushes a pawn towards the (white|black) king/g, isGoing ? 'keeps the pawn storm going against the $1 king' : 'starts a pawn storm against the $1 king']];
}

function nameBlockade({ before, move }: Deed): Rename[] {
  const isBlocker = ['king', 'knight', 'bishop'].includes(roleAt(before, move.from));
  return isBlocker ? [[/blocks the passed pawn on/g, 'blockades the passed pawn on']] : [];
}

/** "the backward pawn on d6" says what is weak about it. */
function nameWeakPawn({ after }: Deed): Rename[] {
  const kinds = [[isolatedPawns(after, after.turn), 'isolated'], [backwardPawns(after, after.turn), 'backward']] as const;
  return kinds.flatMap(([squares, word]) => squares.map((square): Rename => [`the weak pawn on ${makeSquare(square)}`, `the ${word} pawn on ${makeSquare(square)}`]));
}

/** The move leaves a pawn that is isolated or backward: "leaves a backward pawn on d3". */
function nameOwnWeakPawn({ after, before }: Deed): Rename[] {
  return backwardPawns(after, before.turn).map((square): Rename => [`leaves a weak pawn on ${makeSquare(square)}`, `leaves a backward pawn on ${makeSquare(square)}`]);
}

/** With queens gone, the king can come out. A king that only walks out of check is not active. */
const nameKing = ({ before }: Deed): Rename[] => (before.board.queen.isEmpty() && !before.isCheck() ? [['brings the king towards the centre', 'activates the king']] : []);

/** A rook or a queen on the first row of a king that its own pawns shut in. */
function nameBackRank({ after, before }: Deed): Rename[] {
  const king = after.board.kingOf(after.turn)!;
  const front = [...kingAttacks(king)].filter((square) => rowFor(square, after.turn) === 1);
  const isShut = rowFor(king, after.turn) === 0 && front.every((square) => after.board[after.turn].has(square));
  const row = before.turn === 'white' ? 8 : 1;
  return isShut ? [[new RegExp(`threatens checkmate with ([QR]\\S*${row}#)`, 'g'), 'threatens back-rank mate with $1']] : [];
}

/** Every trade helps the side with more material. */
const nameTradeDown = ({ before, after, move }: Deed): Rename[] => (capturedRole(before, move) === 'queen' && balance(before, before.turn) >= 3 && balance(after, before.turn) >= 3 ? [[/trades queens(?! while| to)/g, 'trades queens while ahead in material']] : []);

const RULES = [nameAttack, nameChase, nameEscape, nameBreak, nameHanging, nameFianchetto, nameStorm, nameBlockade, nameWeakPawn, nameOwnWeakPawn, nameKing, nameBackRank, nameTradeDown];

const rename = (text: string, renames: Rename[]): string => renames.reduce((said, [from, to]) => (typeof from === 'string' ? said.replaceAll(from, to) : said.replace(from, to)), text);

/** So many moves of both sides together show whether a piece was really free. */
const GAIN_PLIES = 4;

/** A move of a line and the next one of the same side. */
function readDeeds(start: Chess, uciMoves: string[], first = 0): Deed[] {
  const { all, moves } = followLine(start, uciMoves.slice(0, first + 2 + GAIN_PLIES));
  const isCapture = (i: number): boolean => i >= 0 && capturedRole(all[i], moves[i]) !== undefined;
  const gainFrom = (i: number): number => balance(all[Math.min(i + GAIN_PLIES, all.length - 1)], all[i].turn) - balance(all[i], all[i].turn);
  return [first, first + 2].flatMap((i) =>
    moves[i] && !all[i + 1].isEnd() ? [{ before: all[i], after: all[i + 1], move: moves[i], answer: moves[i + 1], line: { all: all.slice(i), moves: moves.slice(i), quiet: [] }, isRecapture: isCapture(i - 1) && moves[i - 1].to === moves[i].to, gain: gainFrom(i), isLater: i > first }] : []);
}

/** Only the words behind the name of a move are about that move. A repeat is the same move later or in another line, where another piece can answer it. */
function renameAfter(text: string, deed: Deed, isRepeat: boolean): string {
  const rules = isRepeat ? RULES.filter((rule) => rule !== nameChase) : RULES;
  const san = plain(makeSan(deed.before, deed.move));
  const spot = new RegExp(`(?<![\\w])${escapeRe(san)}(?!\\w)`);
  return text.split(/(?<=[.!?]) /).map((sentence) => {
    const at = spot.exec(sentence)?.index;
    return at === undefined ? sentence : sentence.slice(0, at) + rename(sentence.slice(at), rules.flatMap((rule) => rule(deed)));
  }).join(' ');
}

export interface TermsInput {
  move: { fenBefore: string; uci: string };
  before: EngineEval;
  after: EngineEval;
}

/** The text with the names of its ideas. */
export function nameIdeas(text: string, { move, before, after }: TermsInput): string {
  const start = readFen(move.fenBefore);
  const said = rename(text, ALWAYS);
  if (!start) return said;
  const line = [move.uci, ...(after.pvs[0]?.moves ?? [])];
  const deeds = [...readDeeds(start, line), ...readDeeds(start, before.pvs[0]?.moves ?? []), ...readDeeds(start, line, 1)];
  const keyOf = (deed: Deed): string => `${deed.before.turn} ${plain(makeSan(deed.before, deed.move))}`;
  const firsts = deeds.filter(({ isLater }) => !isLater).map(keyOf);
  return deeds.reduce((renamed, deed) => renameAfter(renamed, deed, deed.isLater && firsts.includes(keyOf(deed))), said);
}
