/**
 * Claim guard for model text.
 *
 * The model writes good sentences and, now and then, a false one. Many of its claims can be
 * checked on the board: who is up a pawn, whether a move forks, whether a mate exists. This
 * module drops each sentence that the position and the engine lines contradict. It keeps every
 * claim that it cannot check, and it changes no words except "Nc6 plus", which becomes "Nc6+".
 */

import { attacks as attacksOf, ray } from 'chessops/attacks';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan, parseSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import { type Color, isNormal, type NormalMove, type Role, type Square } from 'chessops/types';
import { opposite, parseSquare, parseUci } from 'chessops/util';
import { type EngineEval, PIECE_VALUES, winChance } from '../../../core/ts/src/facts.js';
import {
  ABSENT_AFTER_RE,
  ABSENT_BEFORE_RE,
  ADVANTAGE_RE,
  AFTER_LOSS_RE,
  AGAINST_OWN_RE,
  AHEAD_RE,
  AMOUNT_UP_RE,
  ANY_SAN_RE,
  ATTACKS_ROLE_RE,
  BALANCED_RE,
  BECOMES_RE,
  BIG_DROP_RE,
  BOTH_SIDES_RE,
  BOTH_UNCASTLED_RE,
  CAN_CASTLE_RE,
  CAPTURE_SAN_RE,
  CLAIMED_VERDICT_RE,
  CLAIMS_BEST_RE,
  COLORED_PIECE_RE,
  CONNECTS_ROOKS_RE,
  DELIVERS_MATE_RE,
  DENIED_RE,
  DEPENDENT_RE,
  DEVELOPS_RE,
  DRAWN_RE,
  EQUALIZE_RE,
  EQUAL_MATERIAL_RE,
  EXTRA_RE,
  FAVORS_RE,
  FIGHTS_RE,
  FILE_PLAN_RE,
  FILE_RE,
  FORK_RE,
  FREE_RE,
  GONE_RE,
  GOOD_CHANCES_RE,
  HAD_WIN_RE,
  HOLDS_MATERIAL_RE,
  HOPE_RE,
  HYPOTHETICAL_RE,
  IN_CHECK_RE,
  KEEPS_ADVANTAGE_RE,
  KEEPS_RE,
  KING_SAFE_RE,
  KING_WING_RE,
  LETS_EQUALIZE_RE,
  LOSER_RE,
  LOSES_RE,
  MATE_IN_RE,
  MATE_RE,
  MATE_THREAT_RE,
  MOVE_THREAT_RE,
  MUCH_BETTER_RE,
  MUST_PLAY_RE,
  NAMED_MOVE_RE,
  NEGATED_RE,
  NEGATION_END_RE,
  OTHER_ADVANTAGE_RE,
  OWN_PLAN_RE,
  PAWN_MOVE_RE,
  PIECE_ON_RE,
  PINNED_PIECE_RE,
  PINNED_TO_RE,
  PIN_RE,
  PLAN_MOVE_RE,
  PLAN_RE,
  PLAYS_RE,
  QUEEN_TRADE_RE,
  ROOK_LIFT_RE,
  SAME_MOVE_RE,
  SENTENCE_RE,
  SHIFT_RE,
  SHORT_LIVED_RE,
  SIDE_MOVES_RE,
  SLIGHTLY_RE,
  SPELLED_CHECK_RE,
  SQUARE_PIECE_RE,
  STANDS_RE,
  STRONG_POSITION_RE,
  STRUGGLES_RE,
  SUBJECT_MOVE_RE,
  SUPPORTS_RE,
  TAKES_AGAIN_RE,
  TAKES_COLOR_RE,
  TAKES_OWN_RE,
  TAKES_RE,
  TAKING_IS_BEST_RE,
  THIS_VERDICT_RE,
  THREAT_SAN_RE,
  TRADE_KIND_RE,
  UNDEFENDED_RE,
  UP_RE,
  WINNER_RE,
  WINS_GAME_RE,
  WINS_MATERIAL_RE,
  WINS_PIECE_RE,
  WRONG_WING_RE,
} from './claimPatterns.js';

export interface ClaimContext {
  fen: string;
  /** The move to explain. Leave it out when the text explains a position. */
  moveUci?: string;
  evalBefore: EngineEval;
  evalAfter?: EngineEval | null;
  facts: string[];
  verdict?: string | null;
}

export interface GuardResult {
  text: string;
  dropped: string[];
}

/** A move of an engine line, with the position around it. */
interface LineMove {
  move: NormalMove;
  from: Chess;
  to: Chess;
}

export interface ClaimGuard {
  /** Check the finished sentences of a text. Set `final` when no more text will come. */
  check(text: string, final: boolean): GuardResult;
}

const MAX_LINE_PLIES = 10;
const SAN_ROLES = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', '': 'pawn' } as const;
/** A side with a win chance outside this band does not have a balanced game. */
const BALANCED_BAND: readonly [number, number] = [41, 59];

/** True when the sentence says that a piece is not there, so the board cannot contradict it. */
function isAbsent(sentence: string, piece: RegExpMatchArray): boolean {
  return (
    ABSENT_BEFORE_RE.test(sentence.slice(0, piece.index)) ||
    ABSENT_AFTER_RE.test(sentence.slice(piece.index! + piece[0].length))
  );
}

/** Return true when the words before a claim turn it around ("avoids losing a pawn"). */
function isNegated(sentence: string, claimIndex: number): boolean {
  return NEGATED_RE.test(sentence.slice(0, claimIndex).replace(NEGATION_END_RE, ''));
}

/** "no fork", "avoids a fork", "stops Black from forking": the sentence denies the motif. */
function isDenied(sentence: string, re: RegExp): boolean {
  const claim = re.exec(sentence);
  return Boolean(claim) && DENIED_RE.test(sentence.slice(0, claim!.index));
}

interface Line {
  /** Every position on the line, first the one before its first move. */
  all: Chess[];
  /** Positions where no exchange is under way. */
  quiet: Chess[];
}

function canCaptureOn(pos: Chess, square: Square): boolean {
  return [...pos.allDests().values()].some((dests) => dests.has(square));
}

/** Return true when one of the two sides could mate with one move, if it were its turn. */
function hasMateInOne(pos: Chess): boolean {
  const flipped = pos.clone();
  flipped.turn = opposite(pos.turn);
  return [pos, ...(pos.isCheck() ? [] : [flipped])].some((p) =>
    [...p.allDests()].some(([from, dests]) =>
      [...dests].some((to) => {
        const next = p.clone();
        const promotes = p.board.get(from)?.role === 'pawn' && (to < 8 || to >= 56);
        next.play({ from, to, ...(promotes ? { promotion: 'queen' as const } : {}) });
        return next.isCheckmate();
      })
    )
  );
}

/** Like parseSan, but "Qxd8" must capture something: parseSan also accepts it as a plain Qd8. */
function readSan(pos: Chess, san: string): NormalMove | undefined {
  const m = parseSan(pos, san);
  if (!m || !isNormal(m)) return undefined;
  const enPassant = pos.board.get(m.from)?.role === 'pawn' && m.to === pos.epSquare;
  return san.includes('x') && !pos.board.get(m.to) && !enPassant ? undefined : m;
}

function followLine(start: Chess, uciMoves: string[]): Line {
  const all = [start];
  const quiet: Chess[] = [];
  let pos = start;
  let finished = true;
  let lastTo: Square | undefined;
  for (const uci of uciMoves.slice(0, MAX_LINE_PLIES)) {
    const move = parseUci(uci);
    if (!move || !isNormal(move) || !pos.isLegal(move)) break;
    const next = pos.clone();
    next.play(move);
    const captures = pos.board.occupied.size() !== next.board.occupied.size();
    if (!captures && !pos.isCheck() && !next.isCheck()) quiet.push(pos);
    finished = !captures;
    lastTo = move.to;
    all.push(next);
    pos = next;
  }
  // A line can stop on a capture that nobody can take back
  if (finished || (lastTo !== undefined && !canCaptureOn(pos, lastTo))) quiet.push(pos);
  return { all, quiet };
}

/** A move without its check sign. */
function plain(san: string): string {
  return san.replace(/[+#]$/, '');
}

/** Material balance in pawns, positive when `side` has more. */
function balance(pos: Chess, side: Color): number {
  let sum = 0;
  for (const role of ['pawn', 'knight', 'bishop', 'rook', 'queen'] as const) {
    sum += PIECE_VALUES[role] * (pos.board.pieces(side, role).size() - pos.board.pieces(opposite(side), role).size());
  }
  return sum;
}

function isUndefended(pos: Chess, sq: Square): boolean {
  const piece = pos.board.get(sq);
  return Boolean(piece) && pos.kingAttackers(sq, piece!.color, pos.board.occupied).isEmpty();
}

/** The side that a phrase talks about: the last one named before it, else the first after it. */
function sideNear(sentence: string, index: number): Color | null {
  const side = /\b(white|black)\b(?!('s)? (pawn|knight|bishop|rook|queen|king|piece)s?\b)/gi;
  const before = [...sentence.slice(0, index).matchAll(side)].pop();
  const found = before ?? /\b(white|black)\b(?!('s)? (pawn|knight|bishop|rook|queen|king|piece)s?\b)/i.exec(sentence.slice(index));
  return found ? (found[1].toLowerCase() as Color) : null;
}

const MINORS = ['knight', 'bishop'] as const;
const PIECES = ['knight', 'bishop', 'rook', 'queen'] as const;

/** Return true when "`side` is up <amount>" is a fair description of the position. */
function isUp(pos: Chess, side: Color, amount: string): boolean {
  if (balance(pos, side) <= 0) return false;
  const a = amount.toLowerCase();
  const net = (role: Role) => pos.board.pieces(side, role).size() - pos.board.pieces(opposite(side), role).size();
  const sum = (roles: readonly Role[], value: (role: Role) => number) =>
    roles.reduce((total, role) => total + value(role) * net(role), 0);
  const count = /\bthree\b/.test(a) ? 3 : /\btwo\b/.test(a) ? 2 : 1;
  if (/pawn/.test(a)) {
    return (count === 1 ? net('pawn') >= 1 : net('pawn') === count) && sum(PIECES, (r) => PIECE_VALUES[r]) >= 0;
  }
  if (/exchange/.test(a)) return net('rook') >= 1 && sum(MINORS, () => 1) <= -1;
  if (/minor/.test(a)) return sum(MINORS, () => 1) >= count;
  if (/piece/.test(a)) return sum(PIECES, () => 1) >= count || sum(PIECES, (r) => PIECE_VALUES[r]) >= 3 * count;
  const role = PIECES.find((r) => a.includes(r));
  return role ? net(role) >= count : true;
}

/** Around +0.4 pawns: less than that is an equal game. */
const BETTER_MIN_CHANCE = 54;
/** Below this win chance a side has nothing left to "keep alive". */
const HOPE_MIN_CHANCE = 15;
/** A move that costs less than this does not hurt the win chances "significantly". */
const BIG_DROP = 6;
/** The lowest win chance that supports such words. */
const ADVANTAGE_MIN_CHANCE = { winning: 62, other: 58 };
const MOTIFS: Array<[RegExp, string]> = [
  [FORK_RE, 'fork'],
  [/\bskewer(?:s|ed|ing)?\b/i, 'skewer'],
  [/\bdiscovered (?:attack|check)\b/i, 'discovered'],
];
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five'];

export function createClaimGuard(ctx: ClaimContext): ClaimGuard | null {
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
      const san = makeSan(all[i], m).replace(/[+#]$/, '');
      if (!lineMoves.has(san)) lineMoves.set(san, { move: m, from: all[i], to: all[i + 1] });
    }
  }
  const bestMove = pvBest?.moves?.[0] ? parseUci(pvBest.moves[0]) : undefined;
  const bestSan = bestMove && isNormal(bestMove) && before.isLegal(bestMove) ? makeSan(before, bestMove) : null;
  const settled = [before, ...played.quiet, ...best.quiet];
  /** The settled positions that a sentence talks about. A named move rules out the position before it. */
  function settledFor(sentence: string): Chess[] {
    if (!moveSan || !bestSan || bestSan === moveSan) return settled;
    const names = (san: string) => sentence.includes(san.replace(/[+#]$/, ''));
    const line = names(moveSan) === names(bestSan) ? (AFTER_LOSS_RE.test(sentence) ? played : null) : names(bestSan) ? best : played;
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
  /** The line that "this move" in the current sentence belongs to. */
  let topicLine: 'played' | 'best' | null = null;
  /** The win chances that a sentence talks about: after the best move, after the played one, or either. */
  function chancesFor(sentence: string): number[] {
    if (after.isStalemate()) return [50];
    if (GONE_RE.test(sentence)) return chances;
    const named = (san: string | null) => Boolean(san && sentence.includes(san.replace(/[+#]$/, '')));
    if (topicLine && !named(moveSan) && !named(bestSan)) {
      const own = topicLine === 'best' ? chanceBest : chanceAfter;
      if (own !== undefined) return [own];
    }
    const both = [chanceAfter, chanceBest].filter((c) => c !== undefined) as number[];
    if (!moveSan || !bestSan || bestSan === moveSan || named(moveSan) === named(bestSan)) return both;
    const one = named(bestSan) ? chanceBest : chanceAfter;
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

  /** Every move in the known positions that a SAN can stand for. */
  const captured = new Map<string, Set<Role>>();
  const sidesOf = (san: string): Set<Color> => {
    const sides = new Set<Color>();
    const roles = new Set<Role>();
    for (const p of positions) {
      const m = readSan(p, san);
      if (!m) continue;
      sides.add(p.turn);
      if (/x/.test(san)) roles.add(p.board.get(m.to)?.role ?? 'pawn');
    }
    captured.set(san, roles);
    return sides;
  };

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
  /** Return true when the side that played `topic` has a piece that reaches the square of `san` after it. */
  const canFollow = (topic: { from: Chess; to: Chess }, san: string): boolean => {
    const [, letter, file, target] = /^([KQRBN]?)([a-h]?)[1-8]?x?([a-h][1-8])$/.exec(san) ?? [];
    if (!target) return true;
    const side = topic.from.turn;
    const role = SAN_ROLES[letter as keyof typeof SAN_ROLES];
    return [...topic.to.board.pieces(side, role)].some(
      (from) =>
        (!file || (from & 7) === file.charCodeAt(0) - 97) &&
        attacksOf({ role, color: side }, from, topic.to.board.occupied).has(parseSquare(target)!)
    );
  };
  /** Return true when `san` is the move that leads from one position to the next. */
  const movesInto = (from: Chess, to: Chess, san: string): boolean => {
    const m = readSan(from, san);
    if (!m) return false;
    const next = from.clone();
    next.play(m);
    return next.board.occupied.equals(to.board.occupied) && next.board.white.equals(to.board.white);
  };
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
        if (makeSan(pos, m).replace(/[+#]$/, '') === san) {
          const taken = pos.board.get(m.to);
          const taker = pos.board.get(m.from);
          if (!taken || !taker || line[i + 1]?.slice(2, 4) !== uci!.slice(2, 4)) return false;
          return !onlyEvenTrades || (PIECE_VALUES[taken.role] ?? 0) - (PIECE_VALUES[taker.role] ?? 0) < 2;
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
  const reaches = (sentence: string, side: Color | null, min: number): boolean =>
    chances.length === 0 ||
    chancesFor(sentence).some((c) => (side === null ? Math.max(c, 100 - c) : side === mover ? c : 100 - c) >= min);

  /** The side of a claim. Without one in the sentence, "this keeps ..." is about the side that plays the move. */
  const sideOfClaim = (sentence: string, index: number, topic: { from: Chess } | undefined): Color | null => {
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

  /** Forks, pins, skewers and mates. */
  function checkMotifs(sentence: string, previous: string): string | null {
    for (const [re, word] of MOTIFS) {
      if (!re.test(sentence) || isDenied(sentence, re) || factText.includes(word)) continue;
      if (word === 'discovered' && hasDiscoveredCheck) continue;
      const named = /\bthis (?:fork|double attack)\b/i.test(sentence) ? previous : sentence;
      if (word === 'fork' && namesRealFork(named, previous)) continue;
      return word;
    }
    const laterPin = /\b(?:can|could|may|might|would|if|later) (?:\w+ )?pin\b/i.test(sentence);
    if (PIN_RE.test(sentence) && !laterPin && !isDenied(sentence, PIN_RE) && !/\bpins\b/.test(factText)) {
      // "This pin" stands or falls with the sentence that names it
      const refersBack = /\bthis pin\b/i.test(sentence) && !PINNED_PIECE_RE.test(sentence) && PIN_RE.test(previous);
      if (!refersBack && !pinIsReal(sentence)) return 'pin';
    }
    if (MATE_RE.test(sentence) && !hasMate && !isDenied(sentence, MATE_RE)) {
      if (!MATE_THREAT_RE.test(sentence) || !mateIsNear()) return 'mate';
    }

    const mateIn = MATE_IN_RE.exec(sentence);
    if (mateIn && mateDistances.length > 0 && !mateDistances.includes(NUMBERS.indexOf(mateIn[1].toLowerCase()))) return 'mate';
    return null;
  }

  /** What a move takes, threatens, supports or wins. */
  function checkMoves(sentence: string, topicSan: string | null, topic: LineMove | undefined): string | null {
    // "White replies with Nd4" when only Black can play Nd4
    for (const m of sentence.matchAll(PLAYS_RE)) {
      const sides = sidesOf(m[2]);
      if (sides.size > 0 && !sides.has(m[1].toLowerCase() as Color)) return 'side';
    }
    const isOnlyOther = (words: string, side: Color): boolean => {
      const sides = playersOf(words);
      return sides.size > 0 && !sides.has(side);
    };
    if ([...sentence.matchAll(SIDE_MOVES_RE)].some((m) => isOnlyOther(m[2], m[1].toLowerCase() as Color))) return 'side';
    if (OWN_PLAN_RE.test(sentence) && !/\b(?:white|black)\b/i.test(sentence)) {
      if ([...sentence.matchAll(PLAN_MOVE_RE)].some((m) => isOnlyOther(m[1], mover))) return 'side';
    }
    if ([...sentence.matchAll(AGAINST_OWN_RE)].some((m) => isOnlyOther(m[1], opposite(m[2].toLowerCase() as Color)))) return 'side';
    if ([...sentence.matchAll(TAKES_COLOR_RE)].some((m) => isOnlyOther(m[2], opposite(m[1].toLowerCase() as Color)))) return 'side';
    // "Nxe4 wins a pawn" when it takes a knight
    const sans = [...sentence.matchAll(CAPTURE_SAN_RE)].map((m) => m[0].replace(/[+#]$/, ''));
    const taken = TAKES_RE.exec(sentence);
    if (taken && sans.length === 1 && !isNegated(sentence, taken.index)) {
      sidesOf(sans[0]);
      const roles = captured.get(sans[0])!;
      const said = taken[1].toLowerCase();
      const fits =
        said === 'piece'
          ? [...roles].some((r) => r !== 'pawn')
          : roles.has(said as Role) || (/^win\w* a pawn/i.test(taken[0]) && /\b(?:wins|losing) a pawn\b/.test(factText));
      if (roles.size > 0 && !fits) return 'captured piece';
    }
    const own = TAKES_OWN_RE.exec(sentence);
    if (own && !isNegated(sentence, own.index)) {
      const sq = parseSquare((own[2] ?? own[5]).toLowerCase())!;
      const role = (own[3] ?? own[4]).toLowerCase();
      const owners = positions.flatMap((p) => (p.board.get(sq)?.role === role ? [p.board.get(sq)!.color] : []));
      if (owners.length > 0 && owners.every((c) => c === own[1].toLowerCase())) return 'side';
    }
    if (topic && PAWN_MOVE_RE.test(sentence) && topic.from.board.get(topic.move.from)?.role !== 'pawn') return 'piece';
    const supports = SUPPORTS_RE.exec(sentence);
    // "The move dxe4 allows White to play c3, which defends ...": that is about c3
    const nearest = supports ? [...sentence.slice(0, supports.index).matchAll(NAMED_MOVE_RE)].pop()?.[0] : undefined;
    const isAboutTopic = !nearest || nearest === topicSan;
    if (supports && topic && isAboutTopic && !isNegated(sentence, supports.index) && SAME_MOVE_RE.test(sentence)) {
      const piece = topic.to.board.get(parseSquare((supports[1] ?? supports[4]).toLowerCase())!);
      if (piece?.role === (supports[2] ?? supports[3]).toLowerCase() && piece.color !== topic.from.turn) return 'side';
    }
    const takesAgain = SAME_MOVE_RE.test(sentence) && sans.length === 0 ? TAKES_AGAIN_RE.exec(sentence) : null;
    const takesBest = bestSan && !topicSan ? TAKING_IS_BEST_RE.exec(sentence) : null;
    const taker = takesAgain ? topicSan : takesBest ? bestSan!.replace(/[+#]$/, '') : null;
    if (taker) {
      const role = (takesAgain ?? takesBest)![1].toLowerCase() as Role;
      const { move: m, from } = lineMoves.get(taker)!;
      const target = from.board.get(m.to);
      if (/x/.test(taker) ? (target?.role ?? 'pawn') !== role : takesBest) return 'captured piece';
    }
    const threat = THREAT_SAN_RE.exec(sentence);
    if (threat && !isNegated(sentence, threat.index) && !isThreat(threat[1])) return 'threat';
    const follow = MOVE_THREAT_RE.exec(sentence);
    if (follow && topic?.from === before && sideNear(sentence, follow.index) !== opposite(mover)) {
      if (!canFollow(topic, follow[1])) return 'threat';
    }
    const castles = CAN_CASTLE_RE.exec(sentence);
    if (castles && !DENIED_RE.test(sentence.slice(0, castles.index))) {
      const clause = sentence.slice(0, castles.index).split(/[,;]|\b(?:and|but|while)\b/i).pop()!;
      const byMove = !/\b(?:white|black)\b/i.test(clause) && /^\s*(?:this|it|that|the move)\b/i.test(clause);
      const side =
        (castles[1]?.toLowerCase() as Color | undefined) ??
        (byMove ? topic?.from.turn : (sideNear(sentence, castles.index) ?? topic?.from.turn));
      if (side && before.castles.castlingRights.intersect(before.board[side]).isEmpty()) return 'castling rights';
    }
    const free = FREE_RE.exec(sentence);
    const winsPiece = WINS_PIECE_RE.exec(sentence);
    const takesNow = sans.length === 0 && SAME_MOVE_RE.test(sentence) && topicSan?.includes('x');
    const winner = sans.length === 1 ? sans[0] : takesNow ? topicSan : null;
    const kind = TRADE_KIND_RE.exec(sentence)?.[1].toLowerCase();
    const trader = kind && winner ? lineMoves.get(winner) : undefined;
    if (trader && !isNegated(sentence, TRADE_KIND_RE.exec(sentence)!.index)) {
      const roles = [trader.move.from, trader.move.to].map((sq) => trader.from.board.get(sq)?.role);
      if (roles.some((role) => role !== kind)) return 'trade';
    }
    if (free && winner && !isNegated(sentence, free.index) && isRetaken(winner)) return 'free';
    const wins = winsPiece ?? WINS_MATERIAL_RE.exec(sentence);
    if (wins && winner && !isNegated(sentence, wins.index) && isRetaken(winner, true) && !gainsMaterial(winner)) return 'even trade';
    return null;
  }

  /** Which pieces stand where, and what they attack or defend. */
  function checkBoard(sentence: string, topic: LineMove | undefined): string | null {
    if (ROOK_LIFT_RE.test(sentence) && !isDenied(sentence, ROOK_LIFT_RE) && !HYPOTHETICAL_RE.test(sentence)) {
      const lifts = [...lineMoves.values()].some(({ move: m, from }) => {
        const piece = from.board.get(m.from);
        const rank = (sq: Square) => (piece?.color === 'white' ? sq >> 3 : 7 - (sq >> 3));
        return piece?.role === 'rook' && (m.from & 7) === (m.to & 7) && rank(m.from) < 2 && rank(m.to) > 1 && rank(m.to) < 5;
      });
      if (!lifts) return 'rook lift';
    }
    if (CONNECTS_ROOKS_RE.test(sentence) && !PLAN_RE.test(sentence) && !isDenied(sentence, CONNECTS_ROOKS_RE)) {
      const connected = positions.some((p) =>
        [...p.board.rook].some((sq) => {
          const rook = p.board.get(sq)!;
          return attacksOf(rook, sq, p.board.occupied).intersect(p.board.pieces(rook.color, 'rook')).nonEmpty();
        })
      );
      if (!connected) return 'rooks';
    }
    if (BOTH_UNCASTLED_RE.test(sentence) && !(before.board.kingOf('white') === 4 && before.board.kingOf('black') === 60)) return 'castling side';
    if (KING_SAFE_RE.test(sentence) && topic && !HYPOTHETICAL_RE.test(sentence)) {
      // The next move of the line is a check that costs the side of this king a piece
      const side = topic.from.turn;
      const line = [played, best].find((l) => l.all.includes(topic.to));
      const next = line?.all[line.all.indexOf(topic.to) + 1];
      const named = sideNear(sentence, 0);
      const own = !new RegExp(`\\b${opposite(side)}(?:'s)? king\\b`, 'i').test(sentence) && named !== opposite(side);
      const costs = line?.quiet.some((p) => line.all.indexOf(p) > line.all.indexOf(topic.to) && balance(topic.to, side) - balance(p, side) >= 3);
      if (own && next?.isCheck() && (costs || line!.all[line!.all.length - 1].isCheckmate())) return 'king safety';
    }
    if (WRONG_WING_RE.test(sentence)) return 'castling side';
    const wing = KING_WING_RE.exec(sentence);
    if (wing && !HYPOTHETICAL_RE.test(sentence)) {
      const side = (wing[1]?.toLowerCase() as Color | undefined) ?? mover;
      const onWing = (sq: Square) => (wing[2].toLowerCase() === 'queenside' ? (sq & 7) < 4 : (sq & 7) > 3);
      if (!positions.some((p) => onWing(p.board.kingOf(side)!))) return 'castling side';
    }
    const inCheck = IN_CHECK_RE.exec(sentence);
    if (inCheck && !isNegated(sentence, inCheck.index)) {
      if (!positions.some((p) => p.isCheck() && p.turn === inCheck[1].toLowerCase())) return 'check';
    }
    const attacks = ATTACKS_ROLE_RE.exec(sentence);
    if (attacks && !HYPOTHETICAL_RE.test(sentence)) {
      const from = parseSquare(attacks[2].toLowerCase())!;
      const real = positions.some((p) => {
        const piece = p.board.get(from);
        if (piece?.role !== attacks[1].toLowerCase()) return false;
        const targets = attacksOf(piece, from, p.board.occupied).intersect(p.board[opposite(piece.color)]);
        return targets.intersect(p.board[attacks[3].toLowerCase() as Role]).nonEmpty();
      });
      if (!real) return 'attack';
    }
    const develops = DEVELOPS_RE.exec(sentence);
    if (develops) {
      const moved = SAN_ROLES[develops[2].toUpperCase() as keyof typeof SAN_ROLES];
      if (moved !== develops[3].toLowerCase() || !leavesHome(develops[1])) return 'develops';
    }
    const pinned = PINNED_TO_RE.exec(sentence);
    if (pinned) {
      const pair = `${pinned[1]} ${pinned[3]}`.toLowerCase();
      const known = ctx.facts.flatMap((f) => {
        const m = /pins the (\w+) on \w+ to the (\w+)/.exec(f);
        return m ? [`${m[1]} ${m[2]}`] : [];
      });
      if (known.length > 0 && !known.includes(pair) && !pinIsReal(sentence)) return 'pin';
    }

    for (const m of sentence.matchAll(PIECE_ON_RE)) {
      if (PLAN_RE.test(sentence.slice(0, m.index)) || isAbsent(sentence, m)) continue;
      const sq = parseSquare(m[3].toLowerCase())!;
      const role = m[2].toLowerCase() as Role;
      const color = m[1]?.toLowerCase();
      const found = positions.some((p) => {
        const piece = p.board.get(sq);
        return piece?.role === role && (!color || piece.color === color);
      });
      if (!found) return 'piece';
    }
    for (const m of sentence.matchAll(SQUARE_PIECE_RE)) {
      if (PLAN_RE.test(sentence.slice(0, m.index)) || isAbsent(sentence, m)) continue;
      const sq = parseSquare(m[2].toLowerCase())!;
      const found = positions.some((p) => {
        const piece = p.board.get(sq);
        return piece?.role === m[3].toLowerCase() && (!m[1] || piece.color === m[1].toLowerCase());
      });
      if (!found) return 'piece';
    }
    for (const m of sentence.matchAll(COLORED_PIECE_RE)) {
      if (isAbsent(sentence, m)) continue;
      const color = m[1].toLowerCase() as Color;
      for (const role of [m[2], m[3]]) {
        if (role && positions.every((p) => p.board.pieces(color, role.toLowerCase() as Role).isEmpty())) return 'piece';
      }
    }
    for (const m of sentence.matchAll(UNDEFENDED_RE)) {
      const color = m[1]?.toLowerCase();
      const role = m[2].toLowerCase() as Role;
      const sq = m[3] ? parseSquare(m[3].toLowerCase()) : undefined;
      // A named piece is undefended now, not after the exchanges that follow, and it is not the piece that takes it
      const near = sq === undefined ? positions : [before, played.all[1] ?? before, best.all[1] ?? before];
      const owner = sq !== undefined && before.board.get(sq)?.role === role ? before.board.get(sq)!.color : undefined;
      const found = near.some((p) =>
        [...p.board[role]].some((s) => {
          const own = p.board.get(s)!.color;
          return (sq === undefined || s === sq) && (!color || own === color) && (!owner || own === owner) && isUndefended(p, s);
        })
      );
      if (!found) return 'undefended';
    }
    const delivers = DELIVERS_MATE_RE.exec(sentence);
    if (delivers) {
      const mates = positions.some((p) => {
        const m = parseSan(p, (delivers[1] ?? delivers[2]).replace(/[+#]$/, ''));
        if (!m) return false;
        const next = p.clone();
        next.play(m);
        return next.isCheckmate();
      });
      if (!mates) return 'mate';
    }
    if (DRAWN_RE.test(sentence) && chances.length > 0 && !chances.some((c) => c >= 40 && c <= 60)) return 'draw';
    const file = FILE_RE.exec(sentence);
    const open = /(?<!\b(?:half|semi)[- ])\bopen ([a-h])-file\b/i.exec(sentence);
    if (open && !HYPOTHETICAL_RE.test(sentence) && !isNegated(sentence, open.index)) {
      const pawns = SquareSet.fromFile(open[1].toLowerCase().charCodeAt(0) - 97);
      if (!positions.some((p) => p.board.pawn.intersect(pawns).isEmpty())) return 'file';
    }
    if (file && !FILE_PLAN_RE.test(sentence.slice(0, file.index))) {
      const before = [...sentence.slice(0, file.index).matchAll(/\b(white|black)\b/gi)].pop();
      const color = (file[2] ?? before?.[1])?.toLowerCase();
      const withPawn = /\bpawns?\b/i.test(sentence) && !/\bopen\b/i.test(sentence);
      const index = file[1].toLowerCase().charCodeAt(0) - 97;
      // "opens the e-file for the white rook": the rook does not have to be there yet
      const opens = /(?<!\b(?:the|an) )\b(?:opens|opening|opened) (?:up )?(?:the |a )?$/i.test(sentence.slice(0, file.index));
      const present = positions.some((p) => {
        if (opens && !opensFile(p, index, color as Color | undefined)) return false;
        if (!color) return true;
        const pieces = p.board.rook.union(p.board.queen).union(withPawn ? p.board.pawn : SquareSet.empty());
        return [...pieces].some((sq) => (opens || (sq & 7) === index) && p.board.get(sq)!.color === color);
      });
      if (!present) return 'file';
    }
    return null;
  }

  /** Who wins, loses or holds material. */
  function checkMaterial(sentence: string, topic: LineMove | undefined): string | null {
    const loses = LOSES_RE.exec(sentence);
    if (loses && moveSan && !hasMate && played.quiet.length > 0 && !isNegated(sentence, loses.index)) {
      const words = sentence.slice(0, loses.index);
      const subject = LOSER_RE.exec(words)?.[1].toLowerCase() as Color | undefined;
      // Without a clear subject, the loss can be on either side when the sentence names one
      const sides: Color[] = subject ? [subject] : /\b(?:white|black)\b/i.test(words) ? ['white', 'black'] : [mover];
      // The facts compare longer lines than this check does
      if (!(sides.includes(mover) && /\bavoids losing\b/.test(factText)) && !sides.some(losesMaterial)) return 'loss';
    }

    const trade = QUEEN_TRADE_RE.exec(sentence);
    if (trade && !HYPOTHETICAL_RE.test(sentence) && !isNegated(sentence, trade.index)) {
      // Losing the queen for a knight ends without queens too, but it is no trade
      const traded = [played, best].some((l) =>
        l.quiet.some((p) => p.board.queen.isEmpty() && Math.abs(balance(p, mover) - balance(before, mover)) < 3)
      );
      if (!traded) return 'queen trade';
    }
    for (const m of sentence.matchAll(UP_RE)) {
      const sign = /up|ahead/i.test(m[1]) ? 1 : -1;
      if (isNegated(sentence, m.index)) continue;
      if (!materialFits(sentence, sideNear(sentence, m.index), sign, m[2])) return 'material';
    }
    for (const m of sentence.matchAll(AMOUNT_UP_RE)) {
      if (isNegated(sentence, m.index)) continue;
      if (!materialFits(sentence, sideNear(sentence, m.index), /up|ahead/i.test(m[2]) ? 1 : -1, m[1])) return 'material';
    }
    for (const m of sentence.matchAll(EXTRA_RE)) {
      if (isNegated(sentence, m.index)) continue;
      if (/\b(?:wins?|winning|gains?|gaining) $/i.test(sentence.slice(0, m.index)) && gainsMaterial()) continue;
      const amount = /\btwo\b/i.test(m[0]) ? `two ${m[1]}` : m[1];
      const side = sideOfClaim(sentence, m.index, topic);
      // A knight for two pawns wins "a pawn" in the facts
      if (amount === 'pawn' && side !== opposite(mover) && /\bwins a pawn\b/.test(factText)) continue;
      if (!materialFits(sentence, side, 1, amount)) return 'material';
    }
    const holds = HOLDS_MATERIAL_RE.exec(sentence);
    if (holds && !isNegated(sentence, holds.index)) {
      const side = sideOfClaim(sentence, holds.index + holds[0].length, topic);
      if (!materialFits(sentence, side, 1, 'material')) return 'material';
    }
    const equal = EQUAL_MATERIAL_RE.exec(sentence);
    if (equal && !isNegated(sentence, equal.index) && !settledFor(sentence).some((p) => balance(p, 'white') === 0)) {
      return 'material';
    }
    return null;
  }

  /** Who is better, and how good the move is. */
  function checkChances(sentence: string, previous: string, topic: LineMove | undefined): string | null {
    const stands = STANDS_RE.exec(sentence);
    if (stands && !isNegated(sentence, stands.index) && !HYPOTHETICAL_RE.test(sentence)) {
      const side = stands[1].toLowerCase() as Color;
      const word = stands[2].toLowerCase();
      const good = word === 'winning' || word === 'better';
      const min = word === 'better' || word === 'worse' ? BETTER_MIN_CHANCE : ADVANTAGE_MIN_CHANCE.winning;
      if (!reaches(sentence, good ? side : opposite(side), min)) return 'who is better';
    }
    const claimed = CLAIMED_VERDICT_RE.exec(sentence);
    if (claimed && moveSan && claimed[1].replace(/[+#]$/, '') === moveSan.replace(/[+#]$/, '')) {
      const saysBad = /blunder|mistake|inaccuracy/i.test(claimed[2]);
      const isBad = ctx.verdict === 'Blunder' || ctx.verdict === 'Mistake';
      if (saysBad ? isGoodVerdict : isBad || (wasBad && CLAIMS_BEST_RE.test(sentence))) return 'verdict';
    }
    const praised = THIS_VERDICT_RE.exec(sentence);
    if (praised && moveSan && wasBad && !(bestSan && `${previous} ${sentence}`.includes(bestSan.replace(/[+#]$/, '')))) {
      if (ctx.verdict !== 'Inaccuracy' || CLAIMS_BEST_RE.test(sentence)) return 'verdict';
    }
    const ahead = AHEAD_RE.exec(sentence);
    if (ahead && !isNegated(sentence, ahead.index)) {
      const side = ahead[1].toLowerCase() as Color;
      if (!reaches(sentence, side, 50) && !materialFits(sentence, side, 1, 'material')) return 'who is better';
    }
    const balanced = BALANCED_RE.exec(sentence);
    if (balanced && !isNegated(sentence, balanced.index) && !chancesFor(sentence).some(inBand)) return 'balance';
    const equalizes = EQUALIZE_RE.exec(sentence);
    if (equalizes && !isNegated(sentence, equalizes.index) && !chancesFor(sentence).some((c) => c >= 35 && c <= 65)) return 'balance';
    const lets = LETS_EQUALIZE_RE.exec(sentence);
    if (lets && !isNegated(sentence, lets.index) && lets[1].toLowerCase() === opposite(mover) && chanceBest !== undefined && chanceAfter !== undefined) {
      if (chanceBest < 50 || !inBand(chanceAfter)) return 'balance';
    }
    const had = HAD_WIN_RE.exec(sentence);
    if (had && chanceBest !== undefined) {
      const wasWinning = /^w/i.test(had[1]);
      if (wasWinning ? chanceBest < ADVANTAGE_MIN_CHANCE.winning : /better/i.test(had[1]) ? chanceBest < 50 : !inBand(chanceBest)) return 'win';
    }
    const keeps = KEEPS_ADVANTAGE_RE.exec(sentence);
    if (keeps && !isNegated(sentence, keeps.index) && !OTHER_ADVANTAGE_RE.test(sentence)) {
      const owner = /\b(white|black)'s\b/i.exec(keeps[0])?.[1].toLowerCase() as Color | undefined;
      if (!reaches(sentence, owner ?? sideOfClaim(sentence, keeps.index + keeps[0].length, topic), BETTER_MIN_CHANCE)) return 'advantage';
    }
    const hope = HOPE_RE.exec(sentence);
    if (hope && !isNegated(sentence, hope.index)) {
      const side = sideNear(sentence, hope.index) ?? sideNear(sentence, hope.index + hope[0].length) ?? mover;
      if (!reaches(sentence, side, HOPE_MIN_CHANCE)) return 'chances';
    }
    const fights = FIGHTS_RE.exec(sentence);
    if (fights) {
      const side = sideNear(sentence, fights.index) ?? mover;
      const own = chancesFor(sentence).map((c) => (side === mover ? c : 100 - c));
      if (own.length > 0 && !own.some((c) => c >= HOPE_MIN_CHANCE && c <= 55)) return 'chances';
    }
    const drop = BIG_DROP_RE.exec(sentence);
    if (drop && chanceBest !== undefined && chanceAfter !== undefined && chanceBest - chanceAfter < BIG_DROP) return 'chances';
    const advantage = ADVANTAGE_RE.exec(sentence);
    const strength = advantage?.[1] ?? advantage?.[2];
    if (advantage && !isNegated(sentence, advantage.index) && chances.length > 0 && (strength || !OTHER_ADVANTAGE_RE.test(sentence))) {
      const min = /winning|decisive/i.test(strength ?? '') ? ADVANTAGE_MIN_CHANCE.winning : ADVANTAGE_MIN_CHANCE.other;
      if (!reaches(sentence, sideOfClaim(sentence, advantage.index, topic), min)) return 'advantage';
    }
    const wins = WINS_GAME_RE.exec(sentence);
    if (wins && !isNegated(sentence, wins.index)) {
      const named = /\bfor (white|black)\b/i.exec(sentence)?.[1].toLowerCase() as Color | undefined;
      const winnerSide = named && /\blos(?:t|ing)$/i.test(wins[0]) ? opposite(named) : named;
      const byMove = /^\w*(?:secure|force|guarantee|ensure)/i.test(wins[0]);
      const side = winnerSide ?? (byMove ? (sideNear(sentence, wins.index) ?? topic?.from.turn) : undefined);
      if (!reaches(sentence, side ?? null, ADVANTAGE_MIN_CHANCE.winning)) return 'win';
    }
    const victor = WINNER_RE.exec(sentence);
    if (victor && !isNegated(sentence, victor.index) && !HYPOTHETICAL_RE.test(sentence)) {
      if (!reaches(sentence, (victor[1] ?? victor[2]).toLowerCase() as Color, ADVANTAGE_MIN_CHANCE.winning)) return 'win';
    }
    return checkWording(sentence) ?? checkOutlook(sentence);
  }

  /** The win chance of a side after the best move and after the played one. */
  const chanceOf = (side: Color, c: number | undefined): number | undefined => (c === undefined || side === mover ? c : 100 - c);

  /** How the win chances change, and how strong the words for it are. */
  function checkWording(sentence: string): string | null {
    if (chanceBest === undefined || chanceAfter === undefined) return null;
    const shift = SHIFT_RE.exec(sentence);
    if (shift) {
      const side = (/\bfor (white|black)\b/i.exec(sentence.slice(shift.index))?.[1].toLowerCase() as Color | undefined) ?? mover;
      const fits = (word: string, c: number) =>
        /^w/i.test(word) ? c >= BETTER_MIN_CHANCE : /^l/i.test(word) ? c <= 100 - BETTER_MIN_CHANCE : c >= 35 && c <= 65;
      if (!fits(shift[1], chanceOf(side, chanceBest)!) || !fits(shift[2], chanceOf(side, chanceAfter)!)) return 'win';
    }
    const leader = Math.max(chanceBest, 100 - chanceBest);
    if (BECOMES_RE.test(sentence) && !wasBad && leader >= 70 && Math.abs(chanceBest - chanceAfter) < BIG_DROP) return 'win';
    if (MUCH_BETTER_RE.test(sentence) && chanceBest < 30 && chanceBest - chanceAfter < 10 && !/\bwas\b/i.test(sentence)) {
      if (sideNear(sentence, 0) !== opposite(mover)) return 'chances';
    }
    const slightly = SLIGHTLY_RE.exec(sentence);
    if (slightly && !isNegated(sentence, slightly.index) && chancesFor(sentence).every((c) => Math.max(c, 100 - c) > 75)) return 'who is better';
    return null;
  }

  /** Whose position is good. */
  function checkOutlook(sentence: string): string | null {
    const sideIn = (m: RegExpExecArray) => (m[1] ?? m[2]).toLowerCase() as Color;
    const strong = STRONG_POSITION_RE.exec(sentence);
    if (strong && !isNegated(sentence, strong.index) && !reaches(sentence, sideIn(strong), 35)) return 'who is better';
    const favors = FAVORS_RE.exec(sentence);
    // "gives White better chances" compares two moves of the same side
    if (favors && !isNegated(sentence, favors.index) && (favors[1] || sideIn(favors) !== mover) && !reaches(sentence, sideIn(favors), 48)) return 'who is better';
    const struggles = STRUGGLES_RE.exec(sentence);
    if (struggles && !HYPOTHETICAL_RE.test(sentence) && !reaches(sentence, opposite(sideIn(struggles)), 40)) return 'who is better';
    const good = GOOD_CHANCES_RE.exec(sentence);
    if (good && !isNegated(sentence, good.index) && !reaches(sentence, sideNear(sentence, good.index), 50)) return 'chances';
    if (BOTH_SIDES_RE.test(sentence) && chances.length > 0 && !chancesFor(sentence).some(inBand)) return 'balance';
    return null;
  }

  /** Return the reason why a sentence is false, or null when nothing contradicts it. */
  function contradiction(sentence: string, previous: string, topicSan: string | null): string | null {
    // After stalemate, only advice about the best move can still speak of winning
    if (after.isStalemate() && bestSan && sentence.includes(bestSan.replace(/[+#]$/, ''))) return null;
    const topic = topicSan ? lineMoves.get(topicSan) : undefined;
    topicLine = null;
    if (topic && moveSan && bestSan && bestSan !== moveSan && SAME_MOVE_RE.test(sentence)) {
      topicLine = topic.from === before ? (topicSan === plain(bestSan) ? 'best' : 'played') : best.all.includes(topic.from) ? 'best' : 'played';
    }
    // "If White plays Ka5 instead, Black wins": the engine lines say nothing about a third move
    const names = (san: string | null) => Boolean(san && sentence.includes(plain(san)));
    const isOtherMove = /^if\b|\bany other move\b/i.test(sentence) && !names(moveSan) && !names(bestSan);
    return (
      checkMotifs(sentence, previous) ??
      checkMoves(sentence, topicSan, topic) ??
      checkBoard(sentence, topic) ??
      checkMaterial(sentence, topic) ??
      (isOtherMove ? null : checkChances(sentence, previous, topic))
    );
  }

  const givesCheck = (san: string): boolean =>
    positions.some((p) => {
      const m = parseSan(p, san);
      if (!m) return false;
      const next = p.clone();
      next.play(m);
      return next.isCheck();
    });
  const fixCheckSigns = (sentence: string): string =>
    sentence.replace(SPELLED_CHECK_RE, (all, san: string) => (givesCheck(san) ? `${san}+` : all));
  /** The best reply is a choice, unless it is the only legal move. */
  const hasChoice = [...after.allDests().values()].reduce((total, dests) => total + dests.size(), 0) > 1;
  const softenMust = (sentence: string): string =>
    sentence.replace(MUST_PLAY_RE, (all, who: string, san: string) =>
      hasChoice && replySan && plain(san).replace(/^K?(?=[a-h][1-8]$)/, /king/i.test(who) ? 'K' : '$&') === replySan ? `${who} should` : all
    );

  const wasBad = ctx.verdict === 'Blunder' || ctx.verdict === 'Mistake' || ctx.verdict === 'Inaccuracy';
  const replyFact = ctx.facts.find((f) => /best reply is/.test(f))?.replace(/#\.$/, '#, which is checkmate.') ?? '';
  const replySan = /best reply is ([^\s,]+?)[+#]?[.,]/.exec(replyFact)?.[1] ?? null;

  /** Reasons that mean the sentence was wrong about who is better. */
  const OUTLOOK_REASONS = new Set(['who is better', 'balance', 'advantage', 'win', 'chances', 'draw']);
  /** Who really stands better after the move that the false sentence was about. */
  const standingFact = (sentence: string, topic: string | null): string => {
    const isBest = Boolean(bestSan && bestSan !== moveSan && (sentence.includes(plain(bestSan)) || topic === plain(bestSan)));
    if (isBest && moveSan && sentence.includes(plain(moveSan))) return '';
    const san = isBest ? bestSan : moveSan;
    return ctx.facts.find((f) => san && f.startsWith(`After ${san}, `) && /\b(?:is|would be) (?:winning|clearly better|slightly better|about equal)\.$/.test(f)) ?? '';
  };

  /** Plain engine facts, used when the opening sentence of the model was false. */
  function engineLead(): string {
    if (!moveSan) return bestSan ? `The best move here is ${bestSan}.` : '';
    if (after.isCheckmate()) return `${moveSan} is checkmate.`;
    if (after.isStalemate()) return `${moveSan} is stalemate, so the game is a draw.`;
    const lead = wasBad
      ? `${moveSan} is ${/^[AEIOU]/.test(ctx.verdict!) ? 'an' : 'a'} ${ctx.verdict!.toLowerCase()}.`
      : ctx.verdict === 'Best' || ctx.verdict === 'Only move'
        ? `${moveSan} is the best move here.`
        : `${moveSan} is a good move.`;
    return replyFact ? `${lead} ${replyFact}` : lead;
  }

  const verdicts = new Map<string, string | null>();
  const reasonFor = (sentence: string, previous: string, topic: string | null): string | null => {
    const key = `${topic}\n${previous}\n${sentence}`;
    let reason = verdicts.get(key);
    if (reason === undefined) {
      reason = contradiction(sentence, previous, topic);
      verdicts.set(key, reason);
    }
    return reason;
  };

  /** The engine move that a sentence is about, and the one that "this move" means in the next sentence. */
  const topicOf = (sentence: string, last: string | null): { topic: string | null; next: string | null } => {
    const named = [...new Set([...sentence.matchAll(NAMED_MOVE_RE)].map((m) => m[0]))];
    const isSubject = SUBJECT_MOVE_RE.test(sentence);
    const topic = SAME_MOVE_RE.test(sentence) && !isSubject ? last : isSubject || named.length === 1 ? (named[0] ?? null) : null;
    const known = topic !== null && lineMoves.has(topic) ? topic : null;
    return { topic: known, next: named.every((san) => san === known) ? known : null };
  };

  return {
    check(text, final) {
      const dropped: string[] = [];
      let isLead = true;
      const paragraphs: string[] = [];
      const parts = text.split(/\n{2,}/);
      parts.forEach((part, partIndex) => {
        const kept: string[] = [];
        let previousDropped = false;
        let last: string | null = null;
        const sentences = part.match(SENTENCE_RE) ?? [];
        sentences.forEach((raw, i) => {
          const sentence = raw.trim();
          if (!sentence) return;
          // The last sentence of a live stream can still change
          const isOpen = !final && partIndex === parts.length - 1 && i === sentences.length - 1;
          if (isOpen) return;
          const { topic, next } = topicOf(sentence, last);
          last = next;
          const reason = reasonFor(sentence, sentences[i - 1]?.trim() ?? '', topic);
          if (reason || (previousDropped && DEPENDENT_RE.test(sentence))) {
            dropped.push(sentence);
            const lead = isLead ? engineLead() : '';
            // Do not lose the refutation together with a false remark about it
            const isReplyLost = replySan && sentence.includes(replySan) && ![...paragraphs, ...kept].some((t) => t.includes(replySan));
            const standing = reason && OUTLOOK_REASONS.has(reason) ? standingFact(sentence, topic) : '';
            const isStandingKnown = [...paragraphs, ...kept].some((t) => t.includes(standing));
            const substitute = lead || (isReplyLost ? replyFact : isStandingKnown ? '' : standing);
            if (substitute) kept.push(substitute);
            // "This capture" still has a move to point at when the replacement ends with it
            const pointsAt = [...substitute.matchAll(NAMED_MOVE_RE)].pop()?.[0].replace(/[+#]$/, '');
            previousDropped = !(pointsAt && last === pointsAt);
          } else {
            previousDropped = false;
            kept.push(softenMust(fixCheckSigns(sentence)));
          }
          isLead = false;
        });
        if (kept.length > 0) paragraphs.push(kept.join(' '));
      });
      let out = paragraphs.join('\n\n');
      if (final && dropped.length > 0 && wasBad && bestSan && bestSan !== moveSan && !out.includes(bestSan.replace(/[+#]$/, ''))) {
        out += ` The best move is ${bestSan}.`;
      }
      return { text: out, dropped };
    },
  };
}
