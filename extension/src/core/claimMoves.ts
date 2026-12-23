/** What the moves of a sentence do in one position: who can play them, what they take, attack, pin or threaten. */

import { attacks as attacksOf, ray } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeSan, parseSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import { type Color, isNormal, type Role } from 'chessops/types';
import { opposite, parseSquare } from 'chessops/util';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';
import { capturedRole, hasMateInOne, type LineMove, plain, playSan, readSan } from './claimBoard.js';
import {
  ANY_SAN_RE,
  FORK_RE,
  IS_PINNED_RE,
  NAMED_MOVE_RE,
  PINNED_PIECE_RE,
  PINNED_TO_RE,
} from './claimPatterns.js';
import type { Claim, ClaimPosition } from './claimPosition.js';

/** The sides that can play a SAN somewhere in the known positions. */
export function sidesOf(k: ClaimPosition, san: string): Set<Color> {
  const { positions } = k;
  return new Set(positions.filter((p) => readSan(p, san)).map((p) => p.turn));
}

/** The sides that can play "Bd6" or "bishop to d6" somewhere in the known positions. */
export function playersOf(k: ClaimPosition, words: string): Set<Color> {
  const { positions } = k;
  const spelled = /^(\w+) to ([a-h][1-8])$/i.exec(words);
  if (!spelled) return sidesOf(k, words);
  const to = parseSquare(spelled[2].toLowerCase())!;
  const role = spelled[1].toLowerCase() as Role;
  const sides = new Set<Color>();
  for (const p of positions) {
    if ([...p.allDests()].some(([from, dests]) => dests.has(to) && p.board.get(from)?.role === role)) sides.add(p.turn);
  }
  return sides;
}

/** Side lines that a sentence names are short. This stops a long list of moves from branching without end. */
const MAX_NAMED_MOVES = 60;

/** Play the moves that a sentence names, one after the other, from every known position. */
export function followNamed(k: ClaimPosition, sentence: string): LineMove[] {
  const reached: LineMove[] = [];
  for (const [san] of sentence.matchAll(NAMED_MOVE_RE)) {
    if (reached.length > MAX_NAMED_MOVES) break;
    reached.push(...[...k.positions, ...reached.map((m) => m.to)].flatMap((p) => playSan(p, san) ?? []));
  }
  return reached;
}

/** Every move that a claim can mean: the one that "this" points at, or every move that the SAN can stand for. */
export function movesNamed(k: ClaimPosition, san: string | undefined, claim: Claim): LineMove[] {
  if (!san) return claim.topic ? [claim.topic] : [];
  return [...k.positions, ...claim.named.map((m) => m.to)].flatMap((p) => playSan(p, plain(san)) ?? []);
}

/** The pieces that a SAN takes in the known positions. */
export function rolesTakenBy(k: ClaimPosition, san: string): Set<Role> {
  const { positions } = k;
  return new Set(
    positions.flatMap((p) => {
      const m = readSan(p, san);
      return (m && capturedRole(p, m)) ?? [];
    })
  );
}

/** Return true when the engine line takes back right after this capture. */
export function isRetaken(k: ClaimPosition, san: string, onlyEvenTrades = false): boolean {
  return [k.played, k.best].some(({ all, moves }) => {
    const i = moves.findIndex((move, n) => plain(makeSan(all[n], move)) === san);
    if (i < 0) return false;
    const taken = capturedRole(all[i], moves[i]);
    const taker = all[i].board.getRole(moves[i].from);
    if (!taken || !taker || moves[i + 1]?.to !== moves[i].to) return false;
    return !onlyEvenTrades || PIECE_VALUES[taken] - PIECE_VALUES[taker] < 2;
  });
}

/** A threat must be a legal move right after the played or the best move. */
export function isThreat(k: ClaimPosition, san: string): boolean {
  const { before, best, moveSan, played } = k;
  return [before, played.all[1], best.all[1]].some((p, i) => {
    if (!p || (i === 0 && moveSan)) return false;
    const flipped = p.clone();
    flipped.turn = opposite(p.turn);
    return parseSan(p, san) !== undefined || parseSan(flipped, san) !== undefined;
  });
}

/** Return true when a side could mate with one move somewhere on the engine lines. */
export function mateIsNear(k: ClaimPosition): boolean {
  return k.positions.some(hasMateInOne);
}

/** Return false when the piece that plays this move has already left its first rank. */
export function leavesHome(k: ClaimPosition, san: string): boolean {
  const { positions } = k;
  const from = positions.flatMap((p) => {
    const m = parseSan(p, san);
    return m && isNormal(m) ? [m.from >> 3] : [];
  });
  return from.length === 0 || from.some((rank) => rank === 0 || rank === 7);
}

/** Return true when a move in the sentence attacks every piece that the sentence says it forks. */
export function namesRealFork(k: ClaimPosition, sentence: string, previous: string): boolean {
  const { positions } = k;
  const [claim] = sentence.slice(FORK_RE.exec(sentence)?.index ?? 0).split(/\b(?:while|and (?:wins?|winning|captur\w+|tak\w+))\b/i);
  const said = [...claim.matchAll(/\b(king|queen|rook|bishop|knight|pawn)s?\b/gi)].map((m) => m[1].toLowerCase() as Role);
  const named = [...sentence.matchAll(ANY_SAN_RE)];
  // "This capture forks ...": the last move of the sentence before it
  const forks = named.length === 0 && /^this\b/i.test(sentence) ? [...previous.matchAll(ANY_SAN_RE)].slice(-1) : named;
  return forks.some(([san]) =>
    positions.some((p) => {
      const m = readSan(p, san);
      if (!m) return false;
      const next = p.clone();
      next.play(m);
      const attacked = attacksOf(next.board.get(m.to)!, m.to, next.board.occupied).intersect(next.board[next.turn]);
      const targets = said.includes('pawn') ? attacked : attacked.diff(next.board.pawn);
      return targets.size() >= 2 && said.every((role) => targets.intersect(next.board[role]).nonEmpty());
    })
  );
}

/** Return true when a line piece holds a `front` piece on the way to a more valuable piece behind it. */
export function pinIsReal(k: ClaimPosition, { sentence }: Claim): boolean {
  const pair = PINNED_TO_RE.exec(sentence);
  const piece = PINNED_PIECE_RE.exec(sentence);
  const passive = piece ? null : IS_PINNED_RE.exec(sentence);
  const front = (pair?.[1] ?? piece?.[2] ?? passive?.[2])?.toLowerCase() as Role | undefined;
  const behind = (pair?.[3] ?? passive?.[5])?.toLowerCase() as Role | undefined;
  const behindColor = (pair?.[2] ?? passive?.[4])?.toLowerCase();
  const square = piece?.[1] ?? piece?.[3] ?? passive?.[1] ?? passive?.[3];
  // "White could play Bg5 to pin the knight": the move is not on the board yet, and it can be a plan
  const planned = [...sentence.matchAll(NAMED_MOVE_RE)].flatMap(([san]) => k.positions.flatMap((p) => playSan(p, san, true)?.to ?? []));
  return [...k.positions, ...planned].some((p) =>
    [...p.board.bishop.union(p.board.rook).union(p.board.queen)].some((from) => {
      const slider = p.board.get(from)!;
      if (behindColor === slider.color) return false;
      const enemy = p.board[opposite(slider.color)];
      const seen = attacksOf(slider, from, p.board.occupied);
      return [...seen.intersect(enemy)].some((sq) => {
        const held = p.board.get(sq)!.role;
        if (front ? held !== front : held === 'pawn') return false;
        if (square && sq !== parseSquare(square.toLowerCase())) return false;
        const next = attacksOf(slider, from, p.board.occupied.without(sq)).diff(seen).intersect(ray(from, sq)).intersect(enemy);
        return [...next].some((target) => {
          const role = p.board.get(target)!.role;
          return behind ? role === behind : role === 'king' || PIECE_VALUES[role] > PIECE_VALUES[held];
        });
      });
    })
  );
}

/** No pawn of `side` is on the file, and since the first position a pawn left it, or a piece left it to a rook or queen. */
export function opensFile(k: ClaimPosition, p: Chess, file: number, side: Color | undefined): boolean {
  const { before } = k;
  const pawns = (q: Chess, color?: Color) =>
    (color ? q.board.pieces(color, 'pawn') : q.board.pawn).intersect(SquareSet.fromFile(file)).size();
  const heavy = p.board.rook.union(p.board.queen).intersect(side ? p.board[side] : p.board.occupied);
  const pieceLeft = before.board.occupied.diff(p.board.occupied).intersect(SquareSet.fromFile(file)).nonEmpty();
  if (pawns(p) >= pawns(before) && !(pieceLeft && heavy.intersect(SquareSet.fromFile(file)).nonEmpty())) return false;
  return side ? pawns(p, side) === 0 : pawns(p, 'white') === 0 || pawns(p, 'black') === 0;
}
