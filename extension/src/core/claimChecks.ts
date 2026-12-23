/** The checks of the claim guard. Each one returns why a sentence is false, or null. */

import { attacks as attacksOf } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeSan, parseSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Role, Square } from 'chessops/types';
import { opposite, parseSquare } from 'chessops/util';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';
import {
  balance,
  canFollow,
  capturedRole,
  isUncastled,
  isUndefended,
  type LineMove,
  plain,
  reaching,
  readSan,
  SAN_ROLES,
} from './claimBoard.js';
import {
  ADVANTAGE_RE,
  AFTER_MOVE_RE,
  AGAINST_OWN_RE,
  AHEAD_RE,
  AMOUNT_UP_RE,
  BALANCED_RE,
  BECOMES_RE,
  BEST_MOVE_RE,
  BEST_REPLY_RE,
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
  DEVELOPS_RE,
  DRAWN_RE,
  EQUAL_MATERIAL_RE,
  EQUALIZE_RE,
  EXTRA_RE,
  FAVORS_RE,
  FIGHTS_RE,
  FILE_PLAN_RE,
  FILE_RE,
  FORK_RE,
  FREE_RE,
  GIVES_CHECK_RE,
  GOOD_CHANCES_RE,
  HAD_WIN_RE,
  HAS_CASTLED_RE,
  HOLDS_MATERIAL_RE,
  HOPE_RE,
  HUNTS_KING_RE,
  HYPOTHETICAL_RE,
  IN_CHECK_RE,
  KEEPS_ADVANTAGE_RE,
  KING_SAFE_RE,
  KING_WING_RE,
  LEFT_UNDEFENDED_RE,
  LETS_EQUALIZE_RE,
  LOSER_RE,
  LOSES_RE,
  MATE_IN_RE,
  MATE_RE,
  MATE_THREAT_RE,
  MOVE_ATTACKS_RE,
  MOVE_CAPTURES_RE,
  MOVE_THREAT_RE,
  MUCH_BETTER_RE,
  NAMED_MOVE_RE,
  OTHER_ADVANTAGE_RE,
  OWN_PLAN_RE,
  PAWN_MOVE_RE,
  PIECE_ON_RE,
  PIECE_REACHES_RE,
  PIN_RE,
  PINNED_PIECE_RE,
  PINNED_TO_RE,
  PLAN_MOVE_RE,
  PLAN_RE,
  PLAYS_RE,
  QUEEN_TRADE_RE,
  ROOK_LIFT_RE,
  SAME_MOVE_RE,
  SHIFT_RE,
  SHIFT_SIDE_RE,
  SIDE_MOVES_RE,
  SLIGHTLY_RE,
  SQUARE_PIECE_RE,
  STANDS_BETTER_RE,
  STANDS_RE,
  STRONG_POSITION_RE,
  STRUGGLES_RE,
  SUPPORTS_RE,
  TAKES_AGAIN_RE,
  TAKES_COLOR_RE,
  TAKES_OWN_RE,
  TAKES_RE,
  TAKING_IS_BEST_RE,
  THIS_VERDICT_RE,
  THREAT_SAN_RE,
  TRADE_KIND_RE,
  TRADE_OPTION_RE,
  UNDEFENDED_RE,
  UP_RE,
  WINNER_RE,
  WINS_GAME_RE,
  WINS_MATERIAL_RE,
  WINS_PIECE_RE,
  WRONG_WING_RE,
} from './claimPatterns.js';
import type { Claim, ClaimPosition } from './claimPosition.js';
import { isAbsent, isDenied, isNegated, isPlanned, namesMove, sideNear } from './claimWords.js';

/** Around +0.4 pawns: less than that is an equal game. */
const BETTER_MIN_CHANCE = 54;
/** Around +0.1 pawns: enough to call a side "slightly" better. */
const SLIGHT_MIN_CHANCE = 51;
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

/** Forks, pins, skewers and mates. */
function checkMotifs(k: ClaimPosition, claim: Claim): string | null {
  const { sentence, previous } = claim;
  const { factText, hasDiscoveredCheck, hasMate, mateDistances, mateIsNear, namesRealFork, pinIsReal } = k;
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

/** Claims that the engine lines or the board after one named move settle at once. */
function checkNamedMove(k: ClaimPosition, claim: Claim): string | null {
  const { sentence, topic } = claim;
  const { after, before, bestSan, isGoodVerdict, lineMoves, movesNamed, moveSan, mover, positions, replySan } = k;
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
    const later = movesNamed(check[1] ?? check[2], topic);
    if (later.length > 0 && !later.some((m) => m.to.isCheck())) return 'check';
  }
  const attack = MOVE_ATTACKS_RE.exec(sentence);
  if (attack && !HYPOTHETICAL_RE.test(sentence)) {
    const [, san, pawnMove, verb, color, role, square] = attack;
    const isAttack = verb.toLowerCase() === 'attacks';
    const later = movesNamed(san ?? pawnMove, topic).filter(
      ({ to }) => !color || (isAttack ? to.turn : opposite(to.turn)) === color.toLowerCase()
    );
    // The move itself must reach the piece, or open the line of a piece that does
    const reaches = ({ from, to }: LineMove) =>
      [...to.board.pieces(isAttack ? to.turn : from.turn, role.toLowerCase() as Role)].some(
        (sq) =>
          (!square || sq === parseSquare(square.toLowerCase())) &&
          reaching(to, from.turn, sq).diff(reaching(from, from.turn, sq)).nonEmpty()
      );
    if (later.length > 0 && !later.some(reaches)) return verb.toLowerCase();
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
function checkSides(k: ClaimPosition, claim: Claim): string | null {
  const { sentence, topicSan, topic } = claim;
  const { mover, playersOf, positions, sidesOf } = k;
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

/** What a move takes, and whether it wins something. */
/** Return true when a capture then attacks a `role`, or when the same side takes one later on the engine lines. */
function winsNext(k: ClaimPosition, san: string, role: Role): boolean {
  return k.movesNamed(san, undefined).some(({ move, from, to }) => {
    const attacked = [...to.board.pieces(to.turn, role)].some((sq) => reaching(to, from.turn, sq).has(move.to));
    const later = [...k.lineMoves].some(
      ([name, m]) => name !== san && m.from.turn === from.turn && capturedRole(m.from, m.move) === role
    );
    return later || attacked;
  });
}

function checkCaptures(k: ClaimPosition, claim: Claim): string | null {
  const { sentence, topicSan } = claim;
  const { bestSan, factText, gainsMaterial, isRetaken, lineMoves, rolesTakenBy, sidesOf } = k;
  // "Nxe4 wins a pawn" when it takes a knight
  const sans = [...sentence.matchAll(CAPTURE_SAN_RE)].map((m) => plain(m[0]));
  const quiet = MOVE_CAPTURES_RE.exec(sentence);
  if (quiet && !HYPOTHETICAL_RE.test(sentence) && sidesOf(quiet[1]).size > 0 && rolesTakenBy(quiet[1]).size === 0) {
    return 'captured piece';
  }
  const taken = TAKES_RE.exec(sentence);
  if (taken && sans.length === 1 && !isNegated(sentence, taken.index)) {
    const roles = rolesTakenBy(sans[0]);
    const said = taken[1].toLowerCase();
    const fits =
      said === 'piece'
        ? [...roles].some((r) => r !== 'pawn')
        : roles.has(said as Role) || (/^win\w* a pawn/i.test(taken[0]) && /\b(?:wins|losing) a pawn\b/.test(factText));
    // "Nxc7+ forks the king and the rook, winning the rook": the second piece falls later
    const winsLater = /^win/i.test(taken[0]) && (said === 'piece' ? gainsMaterial(sans[0]) : said !== 'pawn' && winsNext(k, sans[0], said as Role));
    if (roles.size > 0 && !fits && !winsLater) return 'captured piece';
  }
  const takesAgain = SAME_MOVE_RE.test(sentence) && sans.length === 0 ? TAKES_AGAIN_RE.exec(sentence) : null;
  const takesBest = bestSan && !topicSan ? TAKING_IS_BEST_RE.exec(sentence) : null;
  const taker = takesAgain ? topicSan : takesBest ? plain(bestSan!) : null;
  if (taker) {
    const role = (takesAgain ?? takesBest)![1].toLowerCase() as Role;
    const { move: m, from } = lineMoves.get(taker)!;
    const target = from.board.get(m.to);
    if (/x/.test(taker) ? (target?.role ?? 'pawn') !== role : takesBest || /^(?:this|the move)\b/i.test(sentence)) return 'captured piece';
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

/** Moves that a side threatens to play next. */
function checkThreats(k: ClaimPosition, claim: Claim): string | null {
  const { sentence, topicSan, topic } = claim;
  const { before, isThreat, mover } = k;
  const threat = THREAT_SAN_RE.exec(sentence);
  if (threat && !isNegated(sentence, threat.index) && !isThreat(threat[1])) return 'threat';
  const follow = MOVE_THREAT_RE.exec(sentence);
  if (follow && topic?.from === before && topicSan !== follow[1] && sideNear(sentence, follow.index) !== opposite(mover)) {
    if (!canFollow(topic, follow[1])) return 'threat';
  }
  return null;
}

/** Castling, king safety and checks. */
function checkKings(k: ClaimPosition, claim: Claim): string | null {
  const { sentence, topic } = claim;
  const { before, best, mover, played, positions } = k;
  const castles = CAN_CASTLE_RE.exec(sentence);
  if (castles && !DENIED_RE.test(sentence.slice(0, castles.index))) {
    const clause = sentence.slice(0, castles.index).split(/[,;]|\b(?:and|but|while)\b/i).pop()!;
    const byMove = !/\b(?:white|black)\b/i.test(clause) && /^\s*(?:this|it|that|the move)\b/i.test(clause);
    const side =
      (castles[1]?.toLowerCase() as Color | undefined) ??
      (byMove ? topic?.from.turn : (sideNear(sentence, castles.index) ?? topic?.from.turn));
    if (side && before.castles.castlingRights.intersect(before.board[side]).isEmpty()) return 'castling rights';
  }
  if (BOTH_UNCASTLED_RE.test(sentence) && !(isUncastled(before, 'white') && isUncastled(before, 'black'))) return 'castling side';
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
  const wrongWing = WRONG_WING_RE.exec(sentence);
  if (wrongWing && !HUNTS_KING_RE.test(sentence)) {
    // "After O-O-O, the black king on the kingside ..." is fine when that king has castled there
    const named = /\b(white|black)(?:'s)? king\b/i.exec(wrongWing[0])?.[1].toLowerCase() as Color | undefined;
    const isCastled = (file: number) => (/kingside/i.test(wrongWing[0]) ? file > 5 : file < 3);
    if (!named || !positions.some((p) => isCastled(p.board.kingOf(named)! & 7))) return 'castling side';
  }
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
  return null;
}

/** Rook lifts and connected rooks. */
function checkRooks(k: ClaimPosition, claim: Claim): string | null {
  const { sentence } = claim;
  const { lineMoves, positions } = k;
  if (ROOK_LIFT_RE.test(sentence) && !isDenied(sentence, ROOK_LIFT_RE) && !HYPOTHETICAL_RE.test(sentence)) {
    const lifts = [...lineMoves.values()].some(({ move: m, from }) => {
      const piece = from.board.get(m.from);
      const rank = (sq: Square) => (piece?.color === 'white' ? sq >> 3 : 7 - (sq >> 3));
      return piece?.role === 'rook' && (m.from & 7) === (m.to & 7) && rank(m.from) < 2 && rank(m.to) > 1 && rank(m.to) < 5;
    });
    if (!lifts) return 'rook lift';
  }
  if (CONNECTS_ROOKS_RE.test(sentence) && !PLAN_RE.test(sentence) && !isNegated(sentence, sentence.search(CONNECTS_ROOKS_RE))) {
    const connected = positions.some((p) =>
      [...p.board.rook].some((sq) => {
        const rook = p.board.get(sq)!;
        return attacksOf(rook, sq, p.board.occupied).intersect(p.board.pieces(rook.color, 'rook')).nonEmpty();
      })
    );
    if (!connected) return 'rooks';
  }
  return null;
}

/** Which pieces stand where, and what they attack, hold or defend. */
function checkPieces(k: ClaimPosition, claim: Claim): string | null {
  const { sentence } = claim;
  const { before, best, facts, leavesHome, pinIsReal, played, positions } = k;
  for (const [, role, square, verb, target, targetSquare] of HYPOTHETICAL_RE.test(sentence) ? [] : sentence.matchAll(PIECE_REACHES_RE)) {
    const from = parseSquare(square.toLowerCase())!;
    const real = positions.some((p) => {
      const piece = p.board.get(from);
      if (piece?.role !== role.toLowerCase()) return false;
      const side = verb.toLowerCase() === 'attacks' ? opposite(piece.color) : piece.color;
      return [...p.board.pieces(side, target.toLowerCase() as Role)].some(
        (sq) => (!targetSquare || sq === parseSquare(targetSquare.toLowerCase())) && reaching(p, piece.color, sq).has(from)
      );
    });
    if (!real) return verb.toLowerCase();
  }
  const develops = DEVELOPS_RE.exec(sentence);
  if (develops) {
    const moved = SAN_ROLES[develops[2].toUpperCase() as keyof typeof SAN_ROLES];
    if (moved !== develops[3].toLowerCase() || !leavesHome(develops[1])) return 'develops';
  }
  const pinned = PINNED_TO_RE.exec(sentence);
  if (pinned) {
    const pair = `${pinned[1]} ${pinned[3]}`.toLowerCase();
    const known = facts.flatMap((f) => {
      const m = /pins the (\w+) on \w+ to the (\w+)/.exec(f);
      return m ? [`${m[1]} ${m[2]}`] : [];
    });
    if (known.length > 0 && !known.includes(pair) && !pinIsReal(sentence)) return 'pin';
  }

  for (const m of sentence.matchAll(PIECE_ON_RE)) {
    if (isPlanned(sentence, m.index) || isAbsent(sentence, m)) continue;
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
    if (isPlanned(sentence, m.index) || isAbsent(sentence, m)) continue;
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
    const isTaken = /x[a-h][1-8]|\b(?:tak|captur|win)\w*/i.test(sentence);
    const owner = isTaken && sq !== undefined && before.board.get(sq)?.role === role ? before.board.get(sq)!.color : undefined;
    const found = near.some((p) =>
      [...p.board[role]].some((s) => {
        const own = p.board.get(s)!.color;
        return (sq === undefined || s === sq) && (!color || own === color) && (!owner || own === owner) && isUndefended(p, s);
      })
    );
    if (!found) return 'undefended';
  }
  for (const m of HYPOTHETICAL_RE.test(sentence) || /\bpin/i.test(sentence) ? [] : sentence.matchAll(LEFT_UNDEFENDED_RE)) {
    const sq = parseSquare(m[3].toLowerCase())!;
    const isHanging = /hanging/i.test(m[4]);
    const near = /\b(?:after|once|then|when)\b/i.test(sentence) ? positions : [before, played.all[1] ?? before, best.all[1] ?? before];
    const found = near.some((p) => {
      const piece = p.board.get(sq);
      if (piece?.role !== m[2].toLowerCase() || (m[1] && piece.color !== m[1].toLowerCase())) return false;
      if (isUndefended(p, sq)) return true;
      // A defended piece still hangs when something cheaper attacks it
      const attackers = [...p.kingAttackers(sq, opposite(piece.color), p.board.occupied)];
      return isHanging && attackers.some((a) => PIECE_VALUES[p.board.getRole(a)!] < PIECE_VALUES[piece.role]);
    });
    if (!found) return 'undefended';
  }
  const delivers = DELIVERS_MATE_RE.exec(sentence);
  if (delivers) {
    const mates = positions.some((p) => {
      const m = parseSan(p, plain(delivers[1] ?? delivers[2]));
      if (!m) return false;
      const next = p.clone();
      next.play(m);
      return next.isCheckmate();
    });
    if (!mates) return 'mate';
  }
  return null;
}

/** Open files, and who has a rook or queen on them. */
function checkFiles(k: ClaimPosition, claim: Claim): string | null {
  const { sentence } = claim;
  const { opensFile, positions } = k;
  const file = FILE_RE.exec(sentence);
  const open = /(?<!\b(?:half|semi)[- ])\bopen ([a-h])-file\b/i.exec(sentence);
  if (open && !HYPOTHETICAL_RE.test(sentence) && !isNegated(sentence, open.index)) {
    const pawns = SquareSet.fromFile(open[1].toLowerCase().charCodeAt(0) - 97);
    if (!positions.some((p) => p.board.pawn.intersect(pawns).isEmpty())) return 'file';
  }
  if (file && !FILE_PLAN_RE.test(sentence)) {
    const before = [...sentence.slice(0, file.index).matchAll(/\b(white|black)\b/gi)].pop();
    const color = (file[2] ?? before?.[1])?.toLowerCase();
    const withPawn = /\bpawns?\b/i.test(sentence) && !/\bopen\b/i.test(sentence);
    const index = file[1].toLowerCase().charCodeAt(0) - 97;
    // "opens the e-file for the white rook": the rook does not have to be there yet
    const opens = /(?<!\b(?:the|an) )\b(?:opens|opening|opened) (?:up )?(?:the |a )?$/i.test(sentence.slice(0, file.index));
    const present = positions.some((p) => {
      if (opens && !opensFile(p, index, color as Color | undefined)) return false;
      if (!color) return true;
      const own = p.board[color as Color].intersect(SquareSet.fromFile(index));
      if (/\bking\b/i.test(sentence) && own.intersect(p.board.king).nonEmpty()) return true;
      if (/\b(?:half|semi)[- ]open\b/i.test(sentence)) return own.intersect(p.board.pawn).isEmpty();
      const pieces = p.board.rook.union(p.board.queen).union(withPawn ? p.board.pawn : SquareSet.empty());
      return [...pieces].some((sq) => (opens || (sq & 7) === index) && p.board.get(sq)!.color === color);
    });
    if (!present) return 'file';
  }
  return null;
}

/** Who wins, loses or holds material. */
function checkMaterial(k: ClaimPosition, claim: Claim): string | null {
  const { sentence } = claim;
  const { before, best, factText, gainsMaterial, hasMate, losesMaterial, materialFits, moveSan, mover, played, settledFor, sideOfClaim } = k;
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
  if (trade && !HYPOTHETICAL_RE.test(sentence) && !isNegated(sentence, trade.index) && !TRADE_OPTION_RE.test(sentence)) {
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
    const side = sideOfClaim(claim, m.index);
    // A knight for two pawns wins "a pawn" in the facts
    if (amount === 'pawn' && side !== opposite(mover) && /\bwins a pawn\b/.test(factText)) continue;
    if (!materialFits(sentence, side, 1, amount)) return 'material';
  }
  const holds = HOLDS_MATERIAL_RE.exec(sentence);
  if (holds && !isNegated(sentence, holds.index)) {
    const side = sideOfClaim(claim, holds.index + holds[0].length);
    if (!materialFits(sentence, side, 1, 'material')) return 'material';
  }
  const equal = EQUAL_MATERIAL_RE.exec(sentence);
  if (equal && !isNegated(sentence, equal.index) && !settledFor(sentence).some((p) => balance(p, 'white') === 0)) {
    return 'material';
  }
  return null;
}

/** How good the played move is called. */
function checkVerdict(k: ClaimPosition, claim: Claim): string | null {
  const { sentence, previous } = claim;
  const { bestSan, isGoodVerdict, moveSan, verdict, wasBad } = k;
  const claimed = CLAIMED_VERDICT_RE.exec(sentence);
  if (claimed && moveSan && plain(claimed[1]) === plain(moveSan)) {
    const saysBad = /blunder|mistake|inaccuracy/i.test(claimed[2]);
    const isBad = verdict === 'Blunder' || verdict === 'Mistake';
    if (saysBad ? isGoodVerdict : isBad || (wasBad && CLAIMS_BEST_RE.test(sentence))) return 'verdict';
  }
  const praised = THIS_VERDICT_RE.exec(sentence);
  if (praised && moveSan && wasBad && !namesMove(`${previous} ${sentence}`, bestSan)) {
    if (verdict !== 'Inaccuracy' || CLAIMS_BEST_RE.test(sentence)) return 'verdict';
  }
  return null;
}

/** Who is winning, better or equal. */
function checkStanding(k: ClaimPosition, claim: Claim): string | null {
  const { sentence } = claim;
  const { chances, chancesFor, inBand, materialFits, reaches } = k;
  const stands = STANDS_RE.exec(sentence);
  if (stands && !isNegated(sentence, stands.index) && !HYPOTHETICAL_RE.test(sentence)) {
    const side = stands[1].toLowerCase() as Color;
    const word = stands[2].toLowerCase();
    const good = word === 'winning' || word === 'better';
    const isSlight = /\bslightly\b/i.test(stands[0]);
    const min = isSlight ? SLIGHT_MIN_CHANCE : word === 'better' || word === 'worse' ? BETTER_MIN_CHANCE : ADVANTAGE_MIN_CHANCE.winning;
    if (!reaches(claim, good ? side : opposite(side), min)) return 'who is better';
  }
  const better = STANDS_BETTER_RE.exec(sentence);
  if (better && !isNegated(sentence, better.index) && !HYPOTHETICAL_RE.test(sentence)) {
    const min = /\bcontrol$/i.test(better[0]) ? 50 : /\bslightly\b/i.test(better[0]) ? SLIGHT_MIN_CHANCE : BETTER_MIN_CHANCE;
    if (!reaches(claim, better[1].toLowerCase() as Color, min)) return 'who is better';
  }
  const ahead = AHEAD_RE.exec(sentence);
  if (ahead && !isNegated(sentence, ahead.index)) {
    const side = ahead[1].toLowerCase() as Color;
    if (!reaches(claim, side, 50) && !materialFits(sentence, side, 1, 'material')) return 'who is better';
  }
  const balanced = BALANCED_RE.exec(sentence);
  if (balanced && !isNegated(sentence, balanced.index) && !chancesFor(claim).some(inBand)) return 'balance';
  const drawn = DRAWN_RE.exec(sentence);
  if (drawn && !isNegated(sentence, drawn.index) && chances.length > 0 && !chances.some((c) => c >= 40 && c <= 60)) return 'draw';
  return null;
}

/** Advantages, and wins that a move is said to secure. */
function checkAdvantage(k: ClaimPosition, claim: Claim): string | null {
  const { sentence, topic } = claim;
  const { chances, reaches, sideOfClaim } = k;
  const keeps = KEEPS_ADVANTAGE_RE.exec(sentence);
  if (keeps && !isNegated(sentence, keeps.index) && !OTHER_ADVANTAGE_RE.test(sentence)) {
    const owner = /\b(white|black)'s\b/i.exec(keeps[0])?.[1].toLowerCase() as Color | undefined;
    if (!reaches(claim, owner ?? sideOfClaim(claim, keeps.index + keeps[0].length), BETTER_MIN_CHANCE)) return 'advantage';
  }
  const advantage = ADVANTAGE_RE.exec(sentence);
  const strength = advantage?.[1] ?? advantage?.[2];
  if (advantage && !isNegated(sentence, advantage.index) && chances.length > 0 && (strength || !OTHER_ADVANTAGE_RE.test(sentence))) {
    const min = /winning|decisive/i.test(strength ?? '') ? ADVANTAGE_MIN_CHANCE.winning : ADVANTAGE_MIN_CHANCE.other;
    if (!reaches(claim, sideOfClaim(claim, advantage.index), min)) return 'advantage';
  }
  const wins = WINS_GAME_RE.exec(sentence);
  if (wins && !isNegated(sentence, wins.index)) {
    const named = /\bfor (white|black)\b/i.exec(sentence)?.[1].toLowerCase() as Color | undefined;
    const winnerSide = named && /\blos(?:t|ing)$/i.test(wins[0]) ? opposite(named) : named;
    const byMove = /^\w*(?:secure|force|guarantee|ensure)/i.test(wins[0]);
    const side = winnerSide ?? (byMove ? (sideNear(sentence, wins.index) ?? topic?.from.turn) : undefined);
    if (!reaches(claim, side ?? null, ADVANTAGE_MIN_CHANCE.winning)) return 'win';
  }
  const victor = WINNER_RE.exec(sentence);
  if (victor && !isNegated(sentence, victor.index) && !HYPOTHETICAL_RE.test(sentence)) {
    if (!reaches(claim, (victor[1] ?? victor[2]).toLowerCase() as Color, ADVANTAGE_MIN_CHANCE.winning)) return 'win';
  }
  return null;
}

/** How the win chances change, and how strong the words for it are. */
function checkChanges(k: ClaimPosition, claim: Claim): string | null {
  const { sentence } = claim;
  const { chanceAfter, chanceBest, chanceOf, chancesFor, inBand, mover, reaches, wasBad } = k;
  const equalizes = EQUALIZE_RE.exec(sentence);
  if (equalizes && !isNegated(sentence, equalizes.index) && !chancesFor(claim).some((c) => c >= 35 && c <= 65)) return 'balance';
  const lets = LETS_EQUALIZE_RE.exec(sentence);
  if (lets && !isNegated(sentence, lets.index) && lets[1].toLowerCase() === opposite(mover) && chanceBest !== undefined && chanceAfter !== undefined) {
    if (chanceBest < 50 || !inBand(chanceAfter)) return 'balance';
  }
  const had = HAD_WIN_RE.exec(sentence);
  if (had && chanceBest !== undefined) {
    const wasWinning = /^w/i.test(had[1]);
    if (wasWinning ? chanceBest < ADVANTAGE_MIN_CHANCE.winning : /better/i.test(had[1]) ? chanceBest < 50 : !inBand(chanceBest)) return 'win';
  }
  const hope = HOPE_RE.exec(sentence);
  if (hope && !isNegated(sentence, hope.index)) {
    const side = sideNear(sentence, hope.index) ?? sideNear(sentence, hope.index + hope[0].length) ?? mover;
    if (!reaches(claim, side, HOPE_MIN_CHANCE)) return 'chances';
  }
  const fights = FIGHTS_RE.exec(sentence);
  if (fights && !isNegated(sentence, fights.index)) {
    const side = sideNear(sentence, fights.index) ?? mover;
    const own = chancesFor(claim).map((c) => (side === mover ? c : 100 - c));
    if (own.length > 0 && !own.some((c) => c >= HOPE_MIN_CHANCE && c <= 55)) return 'chances';
  }
  const drop = BIG_DROP_RE.exec(sentence);
  if (drop && chanceBest !== undefined && chanceAfter !== undefined && chanceBest - chanceAfter < BIG_DROP) return 'chances';
  if (chanceBest === undefined || chanceAfter === undefined) return null;
  const shift = SHIFT_RE.exec(sentence);
  if (shift) {
    const named = /\bfor (white|black)\b/i.exec(sentence.slice(shift.index)) ?? SHIFT_SIDE_RE.exec(sentence.slice(0, shift.index));
    const side = (named?.[1].toLowerCase() as Color | undefined) ?? mover;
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
  if (slightly && !/\bthan\b/i.test(sentence) && !isNegated(sentence, slightly.index) && chancesFor(claim).every((c) => Math.max(c, 100 - c) > 75)) return 'who is better';
  return null;
}


/** Whose position is good. */
function checkOutlook(k: ClaimPosition, claim: Claim): string | null {
  const { sentence } = claim;
  const { chances, chancesFor, inBand, mover, reaches } = k;
  const sideIn = (m: RegExpExecArray) => (m[1] ?? m[2]).toLowerCase() as Color;
  const strong = STRONG_POSITION_RE.exec(sentence);
  if (strong && !isNegated(sentence, strong.index) && !reaches(claim, sideIn(strong), 35)) return 'who is better';
  const favors = FAVORS_RE.exec(sentence);
  // "gives White better chances" compares two moves of the same side
  if (favors && !isNegated(sentence, favors.index) && (favors[1] || sideIn(favors) !== mover) && !reaches(claim, sideIn(favors), 48)) return 'who is better';
  const struggles = STRUGGLES_RE.exec(sentence);
  if (struggles && !HYPOTHETICAL_RE.test(sentence) && !reaches(claim, opposite(sideIn(struggles)), 40)) return 'who is better';
  const good = GOOD_CHANCES_RE.exec(sentence);
  if (good && !isNegated(sentence, good.index) && !reaches(claim, sideNear(sentence, good.index), 50)) return 'chances';
  if (BOTH_SIDES_RE.test(sentence) && chances.length > 0 && !chancesFor(claim).some(inBand)) return 'balance';
  return null;
}

/** Find what a sentence is about. `topicSan` is the engine move that it goes on about. */
function readClaim(k: ClaimPosition, sentence: string, previous: string, topicSan: string | null): Claim {
  const { before, best, bestSan, lineMoves, moveSan } = k;
  const topic = topicSan ? lineMoves.get(topicSan) : undefined;
  let line: Claim['line'] = null;
  if (topic && moveSan && bestSan && bestSan !== moveSan && SAME_MOVE_RE.test(sentence)) {
    const isBest = topic.from === before ? topicSan === plain(bestSan) : best.all.includes(topic.from);
    line = isBest ? 'best' : 'played';
  }
  return { sentence, previous, topicSan, topic, line };
}

/** "If White plays Ka5 instead, Black wins": the engine lines say nothing about a third move. */
function isAboutOtherMove(k: ClaimPosition, sentence: string): boolean {
  if (namesMove(sentence, k.moveSan) || namesMove(sentence, k.bestSan)) return false;
  if (/^if\b|\bany other move\b/i.test(sentence)) return true;
  const other = AFTER_MOVE_RE.exec(sentence)?.[1];
  return other !== undefined && !k.lineMoves.has(plain(other)) && readSan(k.before, plain(other)) !== undefined;
}

const BOARD_CHECKS = [checkMotifs, checkNamedMove, checkSides, checkCaptures, checkThreats, checkKings, checkRooks, checkPieces, checkFiles, checkMaterial];
const CHANCE_CHECKS = [checkVerdict, checkStanding, checkAdvantage, checkChanges, checkOutlook];

/** Return the reason why a sentence is false, or null when nothing contradicts it. */
export function findContradiction(
  k: ClaimPosition,
  sentence: string,
  previous: string,
  topicSan: string | null
): string | null {
  if (k.facts.includes(sentence)) return null;
  // After stalemate, only advice about the best move can still speak of winning
  if (k.after.isStalemate() && namesMove(sentence, k.bestSan)) return null;
  const claim = readClaim(k, sentence, previous, topicSan);
  const checks = isAboutOtherMove(k, sentence) ? BOARD_CHECKS : [...BOARD_CHECKS, ...CHANCE_CHECKS];
  for (const check of checks) {
    const reason = check(k, claim);
    if (reason) return reason;
  }
  return null;
}
