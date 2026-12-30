/**
 * Checks of the reasons that a text gives: what a move attacks, removes, holds or stops. Each one returns why
 * the sentence is false, or null. A sentence can mean several moves. It is false only when it fits none of them.
 */

import { ray } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Role, Square } from 'chessops/types';
import { opposite, parseSquare } from 'chessops/util';
import { balance, capturedRole, hasMateInOne, isEnPrise, isUndefended, isUp, type Line, type LineMove, plain, readSan, reaching } from './claimBoard.js';
import { chanceOf, sideOfClaim } from './claimChances.js';
import { movesNamed } from './claimMoves.js';
import {
  ALSO_BETTER_RE,
  ATTACKS_PAIR_RE,
  AVOIDS_LOSS_RE,
  CENTER_CLAIM_RE,
  GAINS_EDGE_RE,
  HYPOTHETICAL_RE,
  IGNORES_PIECE_RE,
  IGNORES_THREAT_RE,
  KEEPS_LEAD_RE,
  MISSED_RE,
  NAMED_MOVE_RE,
  NOT_THE_PAWN_RE,
  OTHER_SUBJECT_RE,
  PINNED_TO_RE,
  REMOVES_DEFENDER_RE,
  RETREATS_RE,
  SAFER_KING_RE,
  SAME_MOVE_RE,
  SIDE_NAME_RE,
  SKEWER_RE,
  TENSION_RE,
  WINS_A_PAWN_RE,
  WITHOUT_LOSS_RE,
  WING_PRESSURE_RE,
} from './claimPatterns.js';
import type { Claim, ClaimPosition, Reason } from './claimPosition.js';
import { isDenied, isNegated, isPlanned } from './claimWords.js';

/** An engine line shorter than this says little about what falls later. */
const MIN_LINE_PLIES = 6;

/** A side with this win chance has an advantage already. */
const HAS_EDGE_CHANCE = 60;

const PIECE_WORTH: Record<Role, number> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 100 };

/**
 * Every move that a claim at `index` can be about: the last one named before it, or for "this move" the one that
 * the text goes on about. Without a clear one, all moves of the sentence before it count.
 */
function movesAbout(k: ClaimPosition, claim: Claim, index: number): LineMove[] {
  const { sentence, previous, topic } = claim;
  const nearest = [...sentence.slice(0, index).matchAll(NAMED_MOVE_RE)].pop();
  const between = sentence.slice(nearest ? nearest.index + nearest[0].length : 0, index);
  if (OTHER_SUBJECT_RE.test(between)) return [];
  const isPronoun = SAME_MOVE_RE.test(sentence);
  const moves = nearest
    ? movesNamed(k, nearest[0], claim)
    : !isPronoun
      ? []
      : topic
        ? [topic]
        : [...previous.matchAll(NAMED_MOVE_RE)].flatMap(([san]) => movesNamed(k, san, claim));
  // "Nh4 allows Black to challenge the center": that is about a move of Black
  const side = [...between.matchAll(SIDE_NAME_RE)].pop()?.[1].toLowerCase();
  return side && moves.some((m) => m.from.turn !== side) ? [] : moves;
}

/** Return true when there are moves to check and the claim fits none of them. */
const fitsNone = (moves: LineMove[], fits: (m: LineMove) => boolean): boolean => moves.length > 0 && !moves.some(fits);

/** "attacks the knight and rook at the same time" when the move attacks only one of them. */
function attacksOnlyOne(k: ClaimPosition, claim: Claim): boolean {
  const pair = ATTACKS_PAIR_RE.exec(claim.sentence);
  if (!pair || HYPOTHETICAL_RE.test(claim.sentence) || isNegated(claim.sentence, pair.index)) return false;
  const roles = [pair[1], pair[2]].map((r) => r.toLowerCase() as Role);
  const moves = movesAbout(k, claim, pair.index);
  // The same move can fork in another line. The text means the one that Stockfish plays.
  const inLine = moves.filter((m) => [...k.lineMoves.values()].some((l) => l.move.to === m.move.to && l.from.board.occupied.equals(m.from.board.occupied)));
  return fitsNone(inLine.length > 0 ? inLine : moves, ({ from, to }) =>
    roles.every((role) => (role === 'king' ? to.isCheck() : [...to.board.pieces(to.turn, role)].some((sq) => reaching(to, from.turn, sq).nonEmpty())))
  );
}

/** "a5, which creates pressure on the kingside": a pawn on one wing does nothing on the other. */
function pressesOtherWing(k: ClaimPosition, original: Claim): boolean {
  // A pawn does not prepare anything on the other wing either
  const claim = { ...original, sentence: original.sentence.replace(/\b(?:by )?prepar(?:es|ing) to /i, 'to ') };
  const press = WING_PRESSURE_RE.exec(claim.sentence);
  if (!press || HYPOTHETICAL_RE.test(claim.sentence) || isNegated(claim.sentence, press.index)) return false;
  // "misses the attack on the kingside", "lets Black build an attack", "opens the diagonal for the bishop"
  const before = claim.sentence.slice(0, press.index);
  if (MISSED_RE.test(before) || NOT_THE_PAWN_RE.test(before)) return false;
  const isQueenside = press[1].toLowerCase() === 'queenside';
  return fitsNone(movesAbout(k, claim, press.index), ({ move, from }) => {
    const file = move.to & 7;
    return move.promotion !== undefined || from.board.getRole(move.from) !== 'pawn' || (isQueenside ? file < 5 : file > 2);
  });
}

/** "removes a key defender" when the captured piece defended nothing and stood far from its king. */
function removesNoDefender(k: ClaimPosition, claim: Claim): boolean {
  const removes = REMOVES_DEFENDER_RE.exec(claim.sentence);
  if (!removes || isNegated(claim.sentence, removes.index)) return false;
  const captures = movesAbout(k, claim, removes.index).filter((m) => capturedRole(m.from, m.move) !== undefined);
  return fitsNone(captures, ({ move, from }) => {
    const owner = opposite(from.turn);
    // En passant
    if (!from.board.get(move.to)) return true;
    const held = [...from.board[owner]].filter((sq) => sq !== move.to && reaching(from, owner, sq).has(move.to));
    return held.length > 0 || distance(from.board.kingOf(owner)!, move.to) <= 2;
  });
}

const distance = (a: Square, b: Square): number => Math.max(Math.abs((a & 7) - (b & 7)), Math.abs((a >> 3) - (b >> 3)));

/** "This knight retreat" about a move that goes forward. */
function goesForward(k: ClaimPosition, claim: Claim): boolean {
  const retreats = RETREATS_RE.exec(claim.sentence);
  if (!retreats || HYPOTHETICAL_RE.test(claim.sentence) || isNegated(claim.sentence, retreats.index)) return false;
  return fitsNone(movesAbout(k, claim, retreats.index), ({ move, from }) => {
    const steps = (move.to >> 3) - (move.from >> 3);
    return (from.turn === 'white' ? steps : -steps) <= 0;
  });
}

const CENTER = SquareSet.fromSquare(27).with(28).with(35).with(36);

/** "Nh4 to challenge the center" when the move has nothing to do with d4, e4, d5 or e5. */
function missesCenter(k: ClaimPosition, claim: Claim): boolean {
  const center = CENTER_CLAIM_RE.exec(claim.sentence);
  // "Nh3 misses the chance to fight for the center"
  if (!center || MISSED_RE.test(claim.sentence.slice(0, center.index)) || HYPOTHETICAL_RE.test(claim.sentence) || isNegated(claim.sentence, center.index) || isPlanned(claim.sentence, center.index)) return false;
  return fitsNone(movesAbout(k, claim, center.index), ({ move, from, to }) => {
    if (CENTER.has(move.to) || CENTER.has(move.from)) return true;
    // b6 and g6 make room for a bishop that looks at the center
    if (from.board.getRole(move.from) === 'pawn' && [1, 6].includes(move.to & 7) && Math.abs(move.to - move.from) === 8) return true;
    const side = from.turn;
    return [...CENTER].some((sq) => {
      const now = reaching(to, side, sq);
      // Also when it opens a line for another piece, drives off or takes a piece that held the center
      return now.has(move.to) || now.diff(reaching(from, side, sq)).nonEmpty() || reaching(from, to.turn, sq).diff(reaching(to, to.turn, sq)).nonEmpty() ||
        [...to.board[to.turn]].some((t) => reaching(to, side, t).has(move.to) && reaching(to, to.turn, sq).has(t));
    });
  });
}

/** "improves king safety" about a move far from the own king that takes, blocks and drives off nothing. */
function ignoresKing(k: ClaimPosition, claim: Claim): boolean {
  const safer = SAFER_KING_RE.exec(claim.sentence);
  if (!safer || HYPOTHETICAL_RE.test(claim.sentence) || isNegated(claim.sentence, safer.index)) return false;
  return fitsNone(movesAbout(k, claim, safer.index), ({ move, from, to }) => {
    const side = from.turn;
    const king = to.board.kingOf(side)!;
    const near = (sq: Square) => distance(king, sq) <= 2;
    if (from.board.getRole(move.from) === 'king' || from.isCheck() || capturedRole(from, move) || near(move.to)) return true;
    const ring = [...SquareSet.full()].filter((sq) => distance(king, sq) <= 1);
    return ring.some((sq) => reaching(to, side, sq).has(move.to)) ||
      ring.some((sq) => from.kingAttackers(sq, to.turn, from.board.occupied).diff(to.kingAttackers(sq, to.turn, to.board.occupied)).nonEmpty());
  });
}

/** The position as if the other side could move. */
function passed(p: Chess): Chess {
  const next = p.clone();
  next.turn = opposite(p.turn);
  next.epSquare = undefined;
  return next;
}

/** "ignores the immediate threat" when there was none before the move: it made the threat possible itself. */
function hadNoThreat(k: ClaimPosition, claim: Claim): boolean {
  const { before, mover, moveSan, bestSan, played, wasBad } = k;
  const ignores = IGNORES_THREAT_RE.exec(claim.sentence);
  if (!ignores || !moveSan || !wasBad || moveSan === bestSan || isNegated(claim.sentence, ignores.index)) return false;
  // "Ignores a dangerous check" can mean the check that comes next, "the immediate check" cannot
  if (/\bcheck$/i.test(ignores[1] ?? '')) return !before.isCheck() && !(/ dangerous /i.test(ignores[0]) && played.all[2]?.isCheck());
  if (before.isCheck()) return false;
  const threatening = passed(before);
  if (ignores[3]) {
    const threatened = readSan(threatening, plain(ignores[3]));
    if (!threatened) return true;
    const next = threatening.clone();
    next.play(threatened);
    return /#|mate/i.test(claim.sentence) && !next.isCheckmate();
  }
  if (/mate$/i.test(ignores[1] ?? '')) {
    // A mate in two or more can be a threat that this check does not see
    const isMateNow = played.all[2]?.isCheckmate() ?? false;
    return isMateNow && !hasMateInOne(threatening);
  }
  const target = ignores[2]?.toLowerCase() as Role | undefined;
  const pieces = [...before.board[mover]];
  if (target) return pieces.every((sq) => before.board.getRole(sq) !== target || reaching(before, threatening.turn, sq).isEmpty());
  if (hasMateInOne(threatening) || pieces.some((sq) => isEnPrise(threatening, sq))) return false;
  const reply = played.moves[1];
  if (!reply) return false;
  const san = plain(makeSan(played.all[1], reply));
  const sooner = readSan(threatening, san);
  if (!sooner) return true;
  const next = threatening.clone();
  next.play(sooner);
  // The reply was possible before, but it lost the piece
  return isEnPrise(next, sooner.to);
}

/** "ignores the undefended knight on d3": then the reply takes it, or the best move did. */
function ignoresNoPiece(k: ClaimPosition, claim: Claim): boolean {
  const ignores = IGNORES_PIECE_RE.exec(claim.sentence);
  if (!ignores || !k.moveSan || k.moveSan === k.bestSan || isNegated(claim.sentence, ignores.index)) return false;
  const role = ignores[1].toLowerCase() as Role;
  const square = ignores[2] ? parseSquare(ignores[2].toLowerCase()) : undefined;
  const falls = ({ all, moves }: Line, first: number) =>
    moves.slice(first, first + 3).some((move, i) => (i % 2 === 0) && capturedRole(all[first + i], move) === role && (square === undefined || move.to === square));
  return !falls(k.played, 1) && !falls(k.best, 0);
}

/** "the tension between the e4 and d5 pawns" when both are of one side. */
function hasNoTension(k: ClaimPosition, claim: Claim): boolean {
  const tension = TENSION_RE.exec(claim.sentence);
  if (!tension) return false;
  const [a, b] = [tension[1] ?? tension[3], tension[2] ?? tension[4]].map((sq) => parseSquare(sq.toLowerCase())!);
  const near = [k.before, k.after, k.best.all[1] ?? k.before];
  const both = near.filter((p) => p.board.pawn.has(a) && p.board.pawn.has(b));
  return both.length > 0 && both.every((p) => p.board.white.has(a) === p.board.white.has(b));
}

/** The line that starts with the move a claim is about. */
function lineAbout(k: ClaimPosition, claim: Claim, index: number): Line | undefined {
  const { sentence, topic } = claim;
  const isNamed = sentence.slice(0, index).search(NAMED_MOVE_RE) >= 0;
  // "White takes with Nxd5. This capture wins a pawn": without a clear move, nobody knows which line it means
  if (!isNamed && (!topic || (/^this capture\b/i.test(sentence) && !capturedRole(topic.from, topic.move)))) return undefined;
  const starts = movesAbout(k, claim, index).filter((m) => m.from === k.before);
  const lines = [k.played, k.best].filter((l) => l.moves[0] && starts.some(({ move }) => l.moves[0].from === move.from && l.moves[0].to === move.to));
  // The played line comes first when both start with the same move
  return lines.length > 1 && k.moveSan !== k.bestSan ? undefined : lines[0];
}

/** "This move wins a pawn" when no pawn falls and nothing is won, "avoids losing a pawn" when nothing was lost. */
function winsOrSavesNothing(k: ClaimPosition, claim: Claim): boolean {
  const { sentence } = claim;
  const { before, best, bestSan, factText, mover, moveSan, played } = k;
  if (k.hasMate || HYPOTHETICAL_RE.test(sentence)) return false;
  const start = balance(before, mover);
  const isLong = (l: Line) => l.moves.length >= MIN_LINE_PLIES;
  const wins = WINS_A_PAWN_RE.exec(sentence);
  if (wins && !/\bwins\b/.test(factText) && !isNegated(sentence, wins.index)) {
    const line = lineAbout(k, claim, wins.index);
    if (line && isLong(line)) {
      const takesPawn = line.moves.some((m, i) => line.all[i].turn === mover && capturedRole(line.all[i], m) === 'pawn');
      const isAhead = [...line.quiet, ...line.all.slice(-1)].some((p) => balance(p, mover) > start);
      if (!isAhead && (!takesPawn || /material/i.test(wins[0]))) return true;
    }
  }
  const last = (l: Line) => balance(l.quiet[l.quiet.length - 1] ?? before, mover);
  const without = WITHOUT_LOSS_RE.exec(sentence);
  const safe = without ? lineAbout(k, claim, without.index) : undefined;
  if (safe && isLong(safe) && last(safe) < start) return true;
  const avoids = AVOIDS_LOSS_RE.exec(sentence);
  if (!avoids || !moveSan || !bestSan || moveSan === bestSan || /\bavoids losing\b|\bloses\b/.test(factText)) return false;
  if (!isLong(played) || !isLong(best)) return false;
  const worst = (l: Line) => Math.min(...[...l.quiet, ...l.all.slice(-1)].map((p) => balance(p, mover)));
  // Neither the played move loses something, or the best move loses as much
  return worst(played) >= start || last(best) < Math.min(start, last(played) + 1);
}

/** The piece behind is worth taking: a king, something worth more than the attacker, or a piece without a defender. */
function paysOff(p: Chess, from: Square, front: Square, behind: Square): boolean {
  const role = p.board.getRole(behind)!;
  if (role === 'king' || PIECE_WORTH[role] > PIECE_WORTH[p.board.getRole(from)!]) return true;
  const open = p.clone();
  open.board.take(front);
  return isUndefended(open, behind);
}

/** Every line of a bishop, rook or queen through one enemy piece to another. */
function linesThrough(p: Chess): Array<{ from: Square; front: Square; behind: Square }> {
  return [...p.board.bishop.union(p.board.rook).union(p.board.queen)].flatMap((from) => {
    const side = p.board.get(from)!.color;
    const enemy = p.board[opposite(side)];
    return [...enemy].flatMap((front) => {
      if (!p.kingAttackers(front, side, p.board.occupied).has(from)) return [];
      return [...enemy]
        .filter((behind) => behind !== front && ray(from, front).has(behind) && !p.kingAttackers(behind, side, p.board.occupied).has(from) &&
          p.kingAttackers(behind, side, p.board.occupied.without(front)).has(from))
        .map((behind) => ({ from, front, behind }));
    });
  });
}

/** "pins the bishop to the rook", "skewers the rook" when nothing is lost once the front piece moves. */
function pinsNothing(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const isAnywhere = (fits: (p: Chess, l: { from: Square; front: Square; behind: Square }) => boolean): boolean =>
    [...k.positions, ...claim.named.map((m) => m.to)].some((p) => linesThrough(p).some((l) => fits(p, l)));
  const pin = PINNED_TO_RE.exec(sentence);
  if (pin && !/\bpins\b/.test(k.factText) && !isDenied(sentence, PINNED_TO_RE)) {
    const [front, behind] = [pin[1], pin[3]].map((r) => r.toLowerCase());
    const isReal = isAnywhere((p, l) => p.board.getRole(l.front) === front && p.board.getRole(l.behind) === behind && paysOff(p, l.from, l.front, l.behind));
    if (!isReal) return 'pin';
  }
  if (SKEWER_RE.test(sentence) && !k.factText.includes('skewer') && !isDenied(sentence, SKEWER_RE)) {
    const isReal = isAnywhere((p, l) => {
      const [front, behind] = [l.front, l.behind].map((sq) => PIECE_WORTH[p.board.getRole(sq)!]);
      return front >= behind && behind > 1 && paysOff(p, l.from, l.front, l.behind) && (front > PIECE_WORTH[p.board.getRole(l.from)!] || isUndefended(p, l.front));
    });
    if (!isReal) return 'skewer';
  }
  return null;
}

/** "keeps White up a pawn" when White is not up a pawn afterwards. */
function keepsNoLead(k: ClaimPosition, claim: Claim): boolean {
  const { sentence } = claim;
  const lead = KEEPS_LEAD_RE.exec(sentence);
  if (!lead || k.hasMate || HYPOTHETICAL_RE.test(sentence) || isNegated(sentence, lead.index)) return false;
  // The facts call a knight for two pawns "a pawn" too
  if (/\bwins a pawn\b/.test(k.factText)) return false;
  const line = lineAbout(k, claim, lead.index);
  const side = (lead[1]?.toLowerCase() as Color | undefined) ?? sideOfClaim(k, claim, lead.index + lead[0].length);
  if (!line || !side || line.moves.length < MIN_LINE_PLIES) return false;
  const later = [...line.quiet.filter((p) => p !== k.before), line.all[1]];
  return later.every((p) => !isUp(p, side, lead[2] ?? 'material', /extra/i.test(lead[0])));
}

/** "lets Black take the advantage" when Black had it already, or does not get it. */
function givesNoEdge(k: ClaimPosition, { sentence }: Claim): boolean {
  const gains = GAINS_EDGE_RE.exec(sentence);
  if (!gains || !k.moveSan || HYPOTHETICAL_RE.test(sentence) || isNegated(sentence, gains.index)) return false;
  const side = gains[1].toLowerCase() as Color;
  const [was, is] = [k.chanceBest, k.chanceAfter].map((c) => chanceOf(k, side, c));
  if (side === k.mover || was === undefined || is === undefined || k.bestSan === k.moveSan) return false;
  const isKept = /\b(?:keep|maintain|retain)\w*$/i.test(gains[2]);
  return isKept ? was < 50 : was >= HAS_EDGE_CHANCE || is < 50;
}

/** "While Qb3 offers a slightly better position, cxd5 ..." when the played move is the best one. */
function praisesOther(k: ClaimPosition, { sentence }: Claim): boolean {
  const other = ALSO_BETTER_RE.exec(sentence)?.[1];
  if (!other || !k.moveSan || k.moveSan !== k.bestSan) return false;
  return plain(other) !== plain(k.moveSan) && readSan(k.before, plain(other)) !== undefined;
}

/** Return why a reason in the sentence is false, or null. */
export function checkReasons(k: ClaimPosition, claim: Claim): Reason | null {
  if (attacksOnlyOne(k, claim)) return 'attacks';
  if (removesNoDefender(k, claim)) return 'defends';
  if (pressesOtherWing(k, claim)) return 'attacks';
  if (goesForward(k, claim)) return 'piece';
  if (missesCenter(k, claim)) return 'center';
  if (ignoresKing(k, claim)) return 'king safety';
  if (hadNoThreat(k, claim)) return 'threat';
  if (ignoresNoPiece(k, claim)) return 'captured piece';
  if (hasNoTension(k, claim)) return 'pawns';
  if (winsOrSavesNothing(k, claim) || keepsNoLead(k, claim)) return 'material';
  if (givesNoEdge(k, claim) || praisesOther(k, claim)) return 'advantage';
  return pinsNothing(k, claim);
}
