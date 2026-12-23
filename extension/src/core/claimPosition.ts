/** Everything the claim check knows about one position: the board, both engine lines and the win chances. */

import { attacks as attacksOf, ray } from 'chessops/attacks';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan, parseSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import { type Color, isNormal, type NormalMove, type Role } from 'chessops/types';
import { opposite, parseSquare, parseUci } from 'chessops/util';
import { type EngineEval, PIECE_VALUES, winChance } from '../../../core/ts/src/facts.js';
import {
  balance,
  capturedRole,
  followLine,
  hasMateInOne,
  isUp,
  type LineMove,
  MAX_LINE_PLIES,
  movesInto,
  plain,
  readSan,
} from './claimBoard.js';
import {
  AFTER_LOSS_RE,
  ANY_SAN_RE,
  FORK_RE,
  GONE_RE,
  HAD_WIN_RE,
  KEEPS_RE,
  PINNED_PIECE_RE,
  PINNED_TO_RE,
  SHORT_LIVED_RE,
} from './claimPatterns.js';
import { namesMove, sideNear } from './claimWords.js';

export interface ClaimContext {
  fen: string;
  /** The move to explain. Leave it out when the text explains a position. */
  moveUci?: string;
  evalBefore: EngineEval;
  evalAfter?: EngineEval | null;
  facts: string[];
  verdict?: string | null;
}

/** One sentence of the model, with what it is about. */
export interface Claim {
  sentence: string;
  previous: string;
  /** The engine move that "this move" means, without a check sign. */
  topicSan: string | null;
  topic: LineMove | undefined;
  /** The line that this move belongs to, when the played and the best move differ. */
  line: 'played' | 'best' | null;
}

/** A side with a win chance outside this band does not have a balanced game. */
const BALANCED_BAND: readonly [number, number] = [41, 59];

export type ClaimPosition = NonNullable<ReturnType<typeof readPosition>>;

/** Read the position and the engine lines. Return null when they do not fit together. */
export function readPosition(ctx: ClaimContext) {
  const setup = parseFen(ctx.fen);
  if (setup.isErr) return null;
  const start = Chess.fromSetup(setup.value);
  if (start.isErr) return null;
  const before = start.value;
  const move = ctx.moveUci ? parseUci(ctx.moveUci) : undefined;
  if (ctx.moveUci && (!move || !isNormal(move) || !before.isLegal(move))) return null;

  const mover = before.turn;
  const moveSan = move ? makeSan(before, move) : null;
  const pvAfter = ctx.evalAfter?.pvs?.[0];
  const pvBest = ctx.evalBefore.pvs?.[0];
  const played = followLine(before, ctx.moveUci ? [ctx.moveUci, ...(pvAfter?.moves ?? [])] : []);
  const best = followLine(before, pvBest?.moves ?? []);
  const positions = [...played.all, ...best.all];
  /** The moves of both engine lines by their SAN, the earliest first, with the position around each one. */
  const lineMoves = new Map<string, LineMove>();
  const bothLines = [
    { all: played.all, moves: [ctx.moveUci!, ...(pvAfter?.moves ?? [])] },
    { all: best.all, moves: pvBest?.moves ?? [] },
  ];
  for (let i = 0; i < MAX_LINE_PLIES; i++) {
    for (const { all, moves } of bothLines) {
      if (i + 1 >= all.length) continue;
      const m = parseUci(moves[i]) as NormalMove;
      const san = plain(makeSan(all[i], m));
      if (!lineMoves.has(san)) lineMoves.set(san, { move: m, from: all[i], to: all[i + 1] });
    }
  }
  const bestMove = pvBest?.moves?.[0] ? parseUci(pvBest.moves[0]) : undefined;
  const bestSan = bestMove && isNormal(bestMove) && before.isLegal(bestMove) ? makeSan(before, bestMove) : null;
  const settled = [before, ...played.quiet, ...best.quiet];
  /** The settled positions that a sentence talks about. A named move rules out the position before it. */
  function settledFor(sentence: string): Chess[] {
    if (!moveSan || !bestSan || bestSan === moveSan) return settled;
    const namesBest = namesMove(sentence, bestSan);
    const line = namesMove(sentence, moveSan) === namesBest ? (AFTER_LOSS_RE.test(sentence) ? played : null) : namesBest ? best : played;
    const later = line?.quiet.filter((p) => p !== before) ?? [];
    return later.length > 0 ? later : settled;
  }
  const after = played.all[1] ?? before;
  const isGoodVerdict = ctx.verdict === 'Best' || ctx.verdict === 'Only move' || ctx.verdict === 'Good';
  const factText = ctx.facts.join('\n').toLowerCase();
  const scores = [pvAfter?.score, pvBest?.score].filter((s) => s !== undefined);
  const hasMate = after.isCheckmate() || scores.some((s) => s!.type === 'mate') || /\bcheckmate\b|#/.test(factText);
  /** A piece other than the one that moved gives check somewhere on the engine lines. */
  const hasDiscoveredCheck = [played, best].some((l) =>
    l.all.some((p, i) => {
      if (i === 0) return false;
      const previous = l.all[i - 1];
      const landed = p.board[previous.turn].diff(previous.board[previous.turn]);
      return p.ctx().checkers.diff(landed).nonEmpty();
    })
  );
  const mateDistances = scores.filter((s) => s!.type === 'mate').map((s) => Math.abs(Number(s!.value)));
  // "mate 0" does not say who won: the side to move is mated
  const chanceIn = (pos: Chess, score: EngineEval['pvs'][number]['score']): number =>
    pos.isCheckmate() ? (pos.turn === mover ? 0 : 100) : winChance(score, mover === 'white');
  const inBand = (c: number) => c >= BALANCED_BAND[0] && c <= BALANCED_BAND[1];
  const chanceAfter = pvAfter?.score ? chanceIn(after, pvAfter.score) : undefined;
  const chanceBest = pvBest?.score ? chanceIn(before, pvBest.score) : undefined;
  const chances = after.isStalemate() ? [50] : ([chanceAfter, chanceBest].filter((c) => c !== undefined) as number[]);
  /** The win chances that a sentence talks about: after the best move, after the played one, or either. */
  function chancesFor({ sentence, line }: Claim): number[] {
    const isAboutBefore = GONE_RE.test(sentence) || HAD_WIN_RE.test(sentence);
    if (after.isStalemate()) return isAboutBefore && chanceBest !== undefined ? [50, chanceBest] : [50];
    if (isAboutBefore) return chances;
    const namesPlayed = namesMove(sentence, moveSan);
    const namesBest = namesMove(sentence, bestSan);
    if (line && !namesPlayed && !namesBest) {
      const own = line === 'best' ? chanceBest : chanceAfter;
      if (own !== undefined) return [own];
    }
    const both = [chanceAfter, chanceBest].filter((c) => c !== undefined) as number[];
    if (!moveSan || !bestSan || bestSan === moveSan || namesPlayed === namesBest) return both;
    const one = namesBest ? chanceBest : chanceAfter;
    return one === undefined ? both : [one];
  }

  const materialFits = (sentence: string, side: Color | null, sign: number, amount: string): boolean =>
    (SHORT_LIVED_RE.test(sentence) ? positions : settledFor(sentence)).some((p) =>
      side ? isUp(p, sign > 0 ? side : opposite(side), amount) : isUp(p, 'white', amount) || isUp(p, 'black', amount)
    );

  /** No pawn of `side` is on the file, and since the first position a pawn left it, or a piece left it to a rook or queen. */
  const opensFile = (p: Chess, file: number, side: Color | undefined): boolean => {
    const pawns = (q: Chess, color?: Color) =>
      (color ? q.board.pieces(color, 'pawn') : q.board.pawn).intersect(SquareSet.fromFile(file)).size();
    const heavy = p.board.rook.union(p.board.queen).intersect(side ? p.board[side] : p.board.occupied);
    const pieceLeft = before.board.occupied.diff(p.board.occupied).intersect(SquareSet.fromFile(file)).nonEmpty();
    if (pawns(p) >= pawns(before) && !(pieceLeft && heavy.intersect(SquareSet.fromFile(file)).nonEmpty())) return false;
    return side ? pawns(p, side) === 0 : pawns(p, 'white') === 0 || pawns(p, 'black') === 0;
  };

  /** The sides that can play a SAN somewhere in the known positions. */
  const sidesOf = (san: string): Set<Color> => new Set(positions.filter((p) => readSan(p, san)).map((p) => p.turn));
  /** The pieces that a SAN takes in the known positions. */
  const rolesTakenBy = (san: string): Set<Role> =>
    new Set(
      positions.flatMap((p) => {
        const m = readSan(p, san);
        return (m && capturedRole(p, m)) ?? [];
      })
    );

  /** The sides that can play "Bd6" or "bishop to d6" somewhere in the known positions. */
  const playersOf = (words: string): Set<Color> => {
    const spelled = /^(\w+) to ([a-h][1-8])$/i.exec(words);
    if (!spelled) return sidesOf(words);
    const to = parseSquare(spelled[2].toLowerCase())!;
    const role = spelled[1].toLowerCase() as Role;
    const sides = new Set<Color>();
    for (const p of positions) {
      if ([...p.allDests()].some(([from, dests]) => dests.has(to) && p.board.get(from)?.role === role)) sides.add(p.turn);
    }
    return sides;
  };

  /** Return false when the piece that plays this move has already left its first rank. */
  const leavesHome = (san: string): boolean => {
    const from = positions.flatMap((p) => {
      const m = parseSan(p, san);
      return m && isNormal(m) ? [m.from >> 3] : [];
    });
    return from.length === 0 || from.some((rank) => rank === 0 || rank === 7);
  };
  /** Return true when a move in the sentence attacks every piece that the sentence says it forks. */
  const namesRealFork = (sentence: string, previous: string): boolean => {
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
  };
  /** Return true when a line piece holds a `front` piece on the way to a more valuable piece behind it. */
  const pinIsReal = (sentence: string): boolean => {
    const pair = PINNED_TO_RE.exec(sentence);
    const piece = PINNED_PIECE_RE.exec(sentence);
    const front = (pair?.[1] ?? piece?.[2])?.toLowerCase() as Role | undefined;
    const behind = pair?.[3].toLowerCase() as Role | undefined;
    const behindColor = pair?.[2]?.toLowerCase();
    const square = piece?.[1] ?? piece?.[3];
    return positions.some((p) =>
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
  };
  /** A threat must be a legal move right after the played or the best move. */
  const isThreat = (san: string): boolean =>
    [before, played.all[1], best.all[1]].some((p, i) => {
      if (!p || (i === 0 && moveSan)) return false;
      const flipped = p.clone();
      flipped.turn = opposite(p.turn);
      return parseSan(p, san) !== undefined || parseSan(flipped, san) !== undefined;
    });
  /** Return true when the engine line takes back right after this capture. */
  const isRetaken = (san: string, onlyEvenTrades = false): boolean =>
    [
      [ctx.moveUci, ...(pvAfter?.moves ?? [])],
      pvBest?.moves ?? [],
    ].some((line) => {
      let pos = before;
      for (const [i, uci] of line.slice(0, MAX_LINE_PLIES).entries()) {
        const m = uci ? parseUci(uci) : undefined;
        if (!m || !isNormal(m) || !pos.isLegal(m)) return false;
        if (plain(makeSan(pos, m)) === san) {
          const taken = capturedRole(pos, m);
          const taker = pos.board.get(m.from);
          if (!taken || !taker || line[i + 1]?.slice(2, 4) !== uci!.slice(2, 4)) return false;
          return !onlyEvenTrades || (PIECE_VALUES[taken] ?? 0) - (PIECE_VALUES[taker.role] ?? 0) < 2;
        }
        const next = pos.clone();
        next.play(m);
        pos = next;
      }
      return false;
    });
  /**
   * A capture that is taken back can still win a piece a few moves later. With `san`, only the line
   * that plays it counts, from the position before it and for the side that plays it.
   */
  const gainsMaterial = (san?: string): boolean =>
    [played, best].some((l) => {
      const start = san ? l.all.findIndex((p, i) => i + 1 < l.all.length && movesInto(p, l.all[i + 1], san)) : 0;
      if (start < 0) return false;
      const from = l.all[start];
      const later = l.all.slice(start + 1);
      if (later.length > 0 && later[later.length - 1].isCheckmate()) return true;
      return later.some((p) => {
        const gain = balance(p, from.turn) - balance(from, from.turn);
        return l.quiet.includes(p) && (san ? gain : Math.abs(gain)) >= 2;
      });
    });
  /** The best win chance that a side has in the positions the text is about. */
  const reaches = (claim: Claim, side: Color | null, min: number): boolean =>
    chances.length === 0 ||
    chancesFor(claim).some((c) => (side === null ? Math.max(c, 100 - c) : side === mover ? c : 100 - c) >= min);

  /** The side of a claim. Without one in the sentence, "this keeps ..." is about the side that plays the move. */
  const sideOfClaim = ({ sentence, topic }: Claim, index: number): Color | null => {
    const named = sideNear(sentence, index);
    if (named || /\b(?:white|black)\b/i.test(sentence) || !KEEPS_RE.test(sentence.slice(0, index))) return named;
    return topic?.from.turn ?? (/^(?:playing|taking|capturing|unlike)\b/i.test(sentence) ? mover : null);
  };

  let nearMate: boolean | undefined;
  const mateIsNear = (): boolean => {
    nearMate ??= positions.some(hasMateInOne);
    return nearMate;
  };
  /** Return true when `side` ends up with less material than it had, or than it could have had. */
  const losesMaterial = (side: Color): boolean => {
    const own = side === mover;
    const reference = Math.max(...[before, ...(own ? best : played).quiet].map((p) => balance(p, side)));
    return (own ? played.quiet : [...played.quiet, ...best.quiet]).some((p) => balance(p, side) < reference);
  };

  /** Every known move that a claim can mean: the one that "this" points at, or every move that the SAN can stand for. */
  const movesNamed = (san: string | undefined, topic: LineMove | undefined): LineMove[] => {
    if (!san) return topic ? [topic] : [];
    return positions.flatMap((p) => {
      const m = readSan(p, plain(san));
      if (!m) return [];
      const next = p.clone();
      next.play(m);
      return [{ move: m, from: p, to: next }];
    });
  };

  const wasBad = ctx.verdict === 'Blunder' || ctx.verdict === 'Mistake' || ctx.verdict === 'Inaccuracy';
  /** The win chance of a side after the best move and after the played one. */
  const chanceOf = (side: Color, c: number | undefined): number | undefined => (c === undefined || side === mover ? c : 100 - c);

  const replyFact = ctx.facts.find((f) => /best reply is/.test(f))?.replace(/#\.$/, '#, which is checkmate.') ?? '';
  const replySan = /best reply is ([^\s,]+?)[+#]?[.,]/.exec(replyFact)?.[1] ?? null;

  return {
    facts: ctx.facts,
    verdict: ctx.verdict ?? null,
    before,
    move,
    mover,
    moveSan,
    played,
    best,
    positions,
    lineMoves,
    bestMove,
    bestSan,
    settledFor,
    after,
    isGoodVerdict,
    factText,
    hasMate,
    hasDiscoveredCheck,
    mateDistances,
    inBand,
    chanceAfter,
    chanceBest,
    chances,
    chancesFor,
    materialFits,
    opensFile,
    rolesTakenBy,
    sidesOf,
    playersOf,
    leavesHome,
    namesRealFork,
    pinIsReal,
    isThreat,
    isRetaken,
    gainsMaterial,
    reaches,
    sideOfClaim,
    mateIsNear,
    losesMaterial,
    movesNamed,
    wasBad,
    replyFact,
    replySan,
    chanceOf,
  };
}
