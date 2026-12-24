/** Checks of what the moves in a sentence do. Each one returns why the sentence is false, or null. */

import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Role, Square } from 'chessops/types';
import { opposite, parseSquare } from 'chessops/util';
import {
  balance,
  canFollow,
  capturedRole,
  isUncastled,
  type Line,
  type LineMove,
  plain,
  playSan,
  reaching,
  readSan,
} from './claimBoard.js';
import { gainsMaterial } from './claimMaterial.js';
import { isRetaken, isThreat, movesNamed, playersOf, rolesTakenBy, sidesOf } from './claimMoves.js';
import {
  AGAINST_OWN_RE,
  BEST_MOVE_RE,
  BEST_REPLY_RE,
  CAPTURE_SAN_RE,
  CHECK_SIGN_RE,
  CHECKS_PIECE_RE,
  DROPS_RE,
  FREE_RE,
  GIVES_CHECK_RE,
  HAS_CASTLED_RE,
  HYPOTHETICAL_RE,
  MATE_SIGN_RE,
  MOVE_ATTACKS_LATER_RE,
  MOVE_ATTACKS_RE,
  MOVE_CAPTURES_RE,
  MOVE_THREAT_RE,
  NAMED_MOVE_RE,
  OWN_PLAN_RE,
  PAWN_MOVE_RE,
  PLAN_MOVE_RE,
  PLAYS_RE,
  SAME_MOVE_RE,
  SIDE_MOVES_RE,
  SIDE_NAME_RE,
  SIDE_TAKES_RE,
  SIDE_WINS_RE,
  SUPPORTS_RE,
  TAKES_AGAIN_RE,
  TAKES_COLOR_RE,
  TAKES_OWN_RE,
  TAKES_RE,
  TAKING_IS_BEST_RE,
  THREAT_SAN_RE,
  TRADE_KIND_RE,
  WINS_MATERIAL_RE,
  WINS_PAWN_RE,
  WINS_PIECE_RE,
} from './claimPatterns.js';
import type { Claim, ClaimPosition, Reason } from './claimPosition.js';
import { firstSide, isNegated, isPlanned, sideNear } from './claimWords.js';

interface Attack {
  /** Undefined for "this move". */
  san: string | undefined;
  verb: 'attack' | 'threaten' | 'defend' | 'protect';
  color: Color | undefined;
  role: Role;
  square: Square | undefined;
}

/** Read "Nf3 attacks the pawn on e5" and "Nf3 develops the knight, attacking the pawn on e5". */
function readAttack(sentence: string): Attack | null {
  const read = (san: string | undefined, verb: string, color: string | undefined, role: string, square: string | undefined): Attack => ({
    san,
    verb: verb.toLowerCase().replace(/(?:s|ing)$/, '').replace('hit', 'attack') as Attack['verb'],
    color: color?.toLowerCase() as Color | undefined,
    role: role.toLowerCase() as Role,
    square: square ? parseSquare(square.toLowerCase()) : undefined,
  });
  const direct = MOVE_ATTACKS_RE.exec(sentence);
  if (direct) return read(direct[1] ?? direct[2], direct[3], direct[4], direct[5], direct[6]);
  const later = MOVE_ATTACKS_LATER_RE.exec(sentence);
  // "Nf3 stops Black from ..., attacking the pawn on e5" can be about another piece
  const hasOtherSubject = /\b(?:white|black|forc\w*|allow\w*|let\w*|prepar\w*|stop\w*|prevent\w*|\w+n't|not)\b/i;
  if (!later || isPlanned(sentence, later.index) || hasOtherSubject.test(later[3])) return null;
  return read(later[1] ?? later[2], later[4] ?? later[5] ?? later[6], later[7], later[8] ?? later[10], later[9]);
}

/** A piece can threaten along a line that is still blocked. */
const aims = (p: Chess, side: Color, sq: Square): boolean => p.kingAttackers(sq, side, SquareSet.empty()).nonEmpty();

/** Return true when a move reaches such a piece, opens the line of one that does, or takes away an attacker of it. */
function reachesPiece({ from, to }: LineMove, { verb, role, square }: Attack): boolean {
  const attackersOf = (p: Chess, sq: Square) => p.kingAttackers(sq, to.turn, p.board.occupied);
  // In Chess960 the king can castle to the square of its rook
  const isNew = (origin: Square, sq: Square) =>
    !reaching(from, from.turn, sq).has(origin) || from.board.getRole(origin) !== to.board.getRole(origin);
  const isHostile = verb === 'attack' || verb === 'threaten';
  return [...to.board.pieces(isHostile ? to.turn : from.turn, role)].some(
    (sq) =>
      (square === undefined || sq === square) &&
      ([...reaching(to, from.turn, sq)].some((origin) => isNew(origin, sq)) ||
        (verb === 'threaten' && aims(to, from.turn, sq)) ||
        (!isHostile && attackersOf(from, sq).diff(attackersOf(to, sq)).nonEmpty()))
  );
}

/** Claims that the engine lines or the board after one named move settle at once. */
export function checkNamedMove(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { after, before, bestSan, isGoodVerdict, lineMoves, moveSan, mover, positions, replySan } = k;
  const bestClaim = BEST_MOVE_RE.exec(sentence)?.[1];
  const said = bestClaim && bestSan ? readSan(before, plain(bestClaim)) : undefined;
  // "The best move is Nf6" can be about the reply
  if (said && plain(bestClaim!) !== replySan) {
    const san = makeSan(before, said);
    if (san !== bestSan && !(isGoodVerdict && san === moveSan)) return 'best move';
  }
  const replyClaim = BEST_REPLY_RE.exec(sentence)?.[1];
  if (replyClaim && replySan) {
    const known = lineMoves.get(plain(replyClaim));
    if (plain(replyClaim) !== replySan && known?.from.turn !== opposite(mover)) return 'best move';
  }
  const check = GIVES_CHECK_RE.exec(sentence);
  if (check && !HYPOTHETICAL_RE.test(sentence)) {
    const later = movesNamed(k, check[1] ?? check[2], claim);
    if (later.length > 0 && !later.some((m) => m.to.isCheck())) return 'check';
  }
  for (const m of HYPOTHETICAL_RE.test(sentence) || /\b(?:threat|later|follow)/i.test(sentence) ? [] : sentence.matchAll(CHECK_SIGN_RE)) {
    const later = movesNamed(k, m[1], claim);
    if (later.length > 0 && !later.some(({ to }) => to.isCheck())) return 'check';
  }
  if (CHECKS_PIECE_RE.test(sentence)) return 'check';
  for (const [, san] of HYPOTHETICAL_RE.test(sentence) ? [] : sentence.matchAll(MATE_SIGN_RE)) {
    // "White threatens Qxh7#" is a move for later
    const later = [...positions, ...claim.named.map((m) => m.to)].flatMap((p) => playSan(p, san, true) ?? []);
    if (later.length > 0 && !later.some(({ to }) => to.isCheckmate())) return 'mate';
  }
  const attack = readAttack(sentence);
  if (attack && !HYPOTHETICAL_RE.test(sentence)) {
    const { san, verb, color } = attack;
    const later = movesNamed(k, san, claim).filter(({ to }) => !color || (verb === 'attack' || verb === 'threaten' ? to.turn : opposite(to.turn)) === color);
    if (later.length > 0 && !later.some((m) => reachesPiece(m, attack))) return verb === 'threaten' ? 'threat' : `${verb}s`;
  }
  const castled = HAS_CASTLED_RE.exec(sentence);
  if (castled && !HYPOTHETICAL_RE.test(sentence)) {
    const side = castled[1].toLowerCase() as Color;
    const wing = castled[2]?.toLowerCase();
    const isThere = (p: Chess) => {
      const file = p.board.kingOf(side)! & 7;
      return !isUncastled(p, side) && (wing === 'kingside' ? file > 3 : wing === 'queenside' ? file < 4 : true);
    };
    const near = /\balready\b/i.test(castled[0]) ? [before, after] : positions;
    if (!near.some(isThere)) return 'castling side';
  }
  return null;
}

/** Which side plays a move, or owns the piece that it is about. */
export function checkSides(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence, topicSan, topic } = claim;
  const { mover, positions } = k;
  // "White replies with Nd4" when only Black can play Nd4
  for (const m of sentence.matchAll(PLAYS_RE)) {
    const sides = sidesOf(k, m[2]);
    if (sides.size > 0 && !sides.has(m[1].toLowerCase() as Color)) return 'side';
  }
  const isOnlyOther = (words: string, side: Color): boolean => {
    const sides = playersOf(k, words);
    return sides.size > 0 && !sides.has(side);
  };
  if ([...sentence.matchAll(SIDE_MOVES_RE)].some((m) => isOnlyOther(m[2], m[1].toLowerCase() as Color))) return 'side';
  if (OWN_PLAN_RE.test(sentence) && !/\b(?:white|black)\b/i.test(sentence)) {
    if ([...sentence.matchAll(PLAN_MOVE_RE)].some((m) => isOnlyOther(m[1], mover))) return 'side';
  }
  if ([...sentence.matchAll(AGAINST_OWN_RE)].some((m) => isOnlyOther(m[1], opposite(m[2].toLowerCase() as Color)))) return 'side';
  if ([...sentence.matchAll(TAKES_COLOR_RE)].some((m) => isOnlyOther(m[2], opposite(m[1].toLowerCase() as Color)))) return 'side';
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
  return null;
}

/**
 * Return true when a claim at `index` is about the move `san`. It is not in "Nxe5 is a blunder because
 * Black can capture the queen", "Bxc6 is a mistake because d4 wins material" or "Unlike Bxc6, ...".
 */
function isDoneBy(k: ClaimPosition, sentence: string, san: string, index: number): boolean {
  const at = sentence.indexOf(san);
  const lead = sentence.slice(0, at);
  if (/\b(?:unlike|instead of|rather than|than|against|avoids?|prevents?|stops?) $/i.test(lead)) return false;
  if (at > index && /\b(?:if|because of|allows?|following|after) $/i.test(lead)) return false;
  const between = at < index ? sentence.slice(at + san.length, index) : '';
  if (between.search(NAMED_MOVE_RE) >= 0) return false;
  const words = at < index ? between : sentence.slice(0, index);
  const side = [...words.matchAll(SIDE_NAME_RE)].pop()?.[1].toLowerCase() as Color | undefined;
  const known = k.namesakes.has(san) ? undefined : k.lineMoves.get(san)?.from.turn;
  const players = known ? new Set([known]) : sidesOf(k, san);
  return !side || players.size === 0 || players.has(side);
}

/** Return true when a capture then attacks a `role`, or when the same side takes one later on the engine lines. */
function winsNext(k: ClaimPosition, claim: Claim, san: string, role: Role): boolean {
  return movesNamed(k, san, claim).some(({ move, from, to }) => {
    const attacked = [...to.board.pieces(to.turn, role)].some((sq) => reaching(to, from.turn, sq).has(move.to));
    const later = [...k.lineMoves].some(
      ([name, m]) => name !== san && m.from.turn === from.turn && capturedRole(m.from, m.move) === role
    );
    return later || attacked;
  });
}

/** Return true when a side has a capture of a `role` somewhere on the engine lines, also when it is not its turn. */
function canTake(k: ClaimPosition, side: Color, role: Role): boolean {
  return k.positions.some((p) => {
    const own = p.clone();
    own.turn = side;
    return [...own.allDests()].some(([from, dests]) => [...dests].some((to) => capturedRole(own, { from, to }) === role));
  });
}

/** "The best line with dxc4 wins material": the facts compare longer lines than this check does. */
const isKnownWin = (k: ClaimPosition, san: string): boolean => k.factText.includes(`with ${plain(san).toLowerCase()} wins `);

/** What a move takes, and whether it wins something. */
export function checkCaptures(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence, topicSan, topic } = claim;
  const { bestSan, factText, lineMoves } = k;
  // "Nxe4 wins a pawn" when it takes a knight
  const sans = [...sentence.matchAll(CAPTURE_SAN_RE)].map((m) => plain(m[0]));
  const quiet = MOVE_CAPTURES_RE.exec(sentence);
  if (quiet && !HYPOTHETICAL_RE.test(sentence) && sidesOf(k, quiet[1] ?? quiet[2]).size > 0 && rolesTakenBy(k, quiet[1] ?? quiet[2]).size === 0) {
    return 'captured piece';
  }
  const taken = TAKES_RE.exec(sentence);
  if (taken && sans.length === 1 && !isNegated(sentence, taken.index) && isDoneBy(k, sentence, sans[0], taken.index)) {
    const roles = rolesTakenBy(k, sans[0]);
    const said = taken[1].toLowerCase();
    const fits =
      said === 'piece'
        ? [...roles].some((r) => r !== 'pawn')
        : roles.has(said as Role) || (/^win\w* a pawn/i.test(taken[0]) && /\b(?:wins|losing) a pawn\b/.test(factText));
    // "Nxc7+ forks the king and the rook, winning the rook": the second piece falls later
    const winsLater = said === 'piece' ? gainsMaterial(k, sans[0], null, 2) : said !== 'pawn' && winsNext(k, claim, sans[0], said as Role);
    if (roles.size > 0 && !fits && !(/^win/i.test(taken[0]) && winsLater)) return 'captured piece';
  }
  for (const m of HYPOTHETICAL_RE.test(sentence) ? [] : sentence.matchAll(SIDE_TAKES_RE)) {
    if (isPlanned(sentence, m.index) || isNegated(sentence, m.index)) continue;
    if (!canTake(k, m[1].toLowerCase() as Color, m[2].toLowerCase() as Role)) return 'captured piece';
  }
  const takesAgain = SAME_MOVE_RE.test(sentence) && sans.length === 0 ? TAKES_AGAIN_RE.exec(sentence) : null;
  const takesBest = bestSan && !topicSan ? TAKING_IS_BEST_RE.exec(sentence) : null;
  const taker = takesAgain ? topicSan : takesBest ? plain(bestSan!) : null;
  if (taker) {
    const role = (takesAgain ?? takesBest)![1].toLowerCase() as Role;
    const { move: m, from } = (takesAgain ? topic : lineMoves.get(taker))!;
    const target = from.board.get(m.to);
    if (/x/.test(taker) ? (target?.role ?? 'pawn') !== role : takesBest || /^(?:this|the move)\b/i.test(sentence)) return 'captured piece';
  }
  const free = FREE_RE.exec(sentence);
  // Both sides can take on the same square with the same kind of piece
  const side = firstSide(sentence);
  const winsPiece = WINS_PIECE_RE.exec(sentence);
  const takesNow = sans.length === 0 && SAME_MOVE_RE.test(sentence) && topicSan?.includes('x');
  const claimAt = (free ?? winsPiece ?? WINS_MATERIAL_RE.exec(sentence) ?? TRADE_KIND_RE.exec(sentence))?.index;
  const isOwnClaim = sans.length === 1 && claimAt !== undefined && isDoneBy(k, sentence, sans[0], claimAt);
  const winner = isOwnClaim ? sans[0] : takesNow ? topicSan : null;
  const kind = TRADE_KIND_RE.exec(sentence)?.[1].toLowerCase();
  const trader = kind && winner ? lineMoves.get(winner) : undefined;
  if (trader && !isNegated(sentence, TRADE_KIND_RE.exec(sentence)!.index)) {
    const roles = [trader.move.from, trader.move.to].map((sq) => trader.from.board.get(sq)?.role);
    if (roles.some((role) => role !== kind)) return 'trade';
  }
  if (free && winner && !isNegated(sentence, free.index) && isRetaken(k, winner, side)) return 'free';
  const wins = winsPiece ?? WINS_MATERIAL_RE.exec(sentence);
  if (wins && winner && !isKnownWin(k, winner) && !isNegated(sentence, wins.index) && isRetaken(k, winner, side, true) && !gainsMaterial(k, winner, side, winsPiece ? 2 : 1)) return 'even trade';
  return null;
}

/** Moves that a side threatens to play next. */
export function checkThreats(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence, topicSan, topic } = claim;
  const { before, mover } = k;
  const threat = THREAT_SAN_RE.exec(sentence);
  if (threat && !isNegated(sentence, threat.index) && !isThreat(k, threat[1])) return 'threat';
  const follow = MOVE_THREAT_RE.exec(sentence);
  if (follow && topic?.from === before && topicSan !== follow[1] && sideNear(sentence, follow.index) !== opposite(mover)) {
    if (!canFollow(topic, follow[1])) return 'threat';
  }
  return null;
}

/** An engine line shorter than this says little about what falls later. */
const MIN_LINE_PLIES = 6;

/** Pieces and material that a side is said to win or lose, against what falls on the engine lines. */
export function checkWinnings(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  if (HYPOTHETICAL_RE.test(sentence) || k.hasMate) return null;
  const lineOf = (san: string) => [k.played, k.best].find((l) => l.moves[0] && plain(makeSan(k.before, l.moves[0])) === plain(san));
  const falls = (line: Line, owner: Color, role: string): boolean =>
    line.moves.some((move, i) => {
      const taken = capturedRole(line.all[i], move);
      return line.all[i].turn !== owner && taken !== undefined && (role === 'piece' ? taken !== 'pawn' : taken === role);
    });
  const drops = DROPS_RE.exec(sentence);
  const dropLine = drops ? lineOf(drops[1]) : undefined;
  if (dropLine && dropLine.moves.length >= MIN_LINE_PLIES) {
    // A rook that is traded is lost, but it was not dropped
    const isTraded = !/\bloses\b/i.test(drops![0]) && dropLine.quiet.every((p) => balance(p, k.mover) >= balance(k.before, k.mover));
    if (isTraded || !falls(dropLine, k.mover, drops![2].toLowerCase())) return 'loss';
  }
  const wins = SIDE_WINS_RE.exec(sentence);
  if (wins && !/\bpromot/i.test(sentence) && !isNegated(sentence, wins.index) && !isPlanned(sentence, wins.index)) {
    const loser = opposite(wins[1].toLowerCase() as Color);
    const lines = [k.played, k.best].filter((l) => l.moves.length > 0);
    const isLong = lines.every((l) => l.moves.length >= MIN_LINE_PLIES);
    if (isLong && !lines.some((l) => falls(l, loser, wins[2].toLowerCase()))) return 'captured piece';
  }
  const gains = WINS_MATERIAL_RE.exec(sentence) ?? WINS_PAWN_RE.exec(sentence);
  const san = gains ? [...sentence.slice(0, gains.index).matchAll(NAMED_MOVE_RE)].map((m) => m[0]) : [];
  const line = san.length === 1 && sentence.startsWith(san[0]) ? lineOf(san[0]) : undefined;
  if (line && !isKnownWin(k, san[0]) && line.moves.length >= MIN_LINE_PLIES && !isNegated(sentence, gains!.index)) {
    // "wins a pawn" after giving something for it
    if (!/material/i.test(gains![0]) && falls(line, opposite(k.mover), 'pawn')) return null;
    if ([...line.quiet, ...line.all.slice(-1)].every((p) => balance(p, k.mover) <= balance(k.before, k.mover))) return 'material';
  }
  return null;
}
