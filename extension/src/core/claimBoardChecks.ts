/** Checks of what stands on the board. Each one returns why the sentence is false, or null. */

import { attacks as attacksOf } from 'chessops/attacks';
import { parseSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Role, Square } from 'chessops/types';
import { opposite, parseSquare } from 'chessops/util';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';
import { balance, isUncastled, isUndefended, plain, reaching, SAN_ROLES } from './claimBoard.js';
import { forkIsReal, leavesHome, mateIsNear, opensFile, pinIsReal, skewerIsReal } from './claimMoves.js';
import {
  BOTH_UNCASTLED_RE,
  CAN_CASTLE_RE,
  COLORED_PIECE_RE,
  CONNECTS_ROOKS_RE,
  DELIVERS_MATE_RE,
  DENIED_RE,
  DEVELOPS_PIECE_RE,
  DEVELOPS_RE,
  FILE_PLAN_RE,
  FILE_RE,
  FORK_RE,
  HUNTS_KING_RE,
  HYPOTHETICAL_RE,
  IN_CHECK_RE,
  KING_SAFE_RE,
  KING_WING_RE,
  LEFT_UNDEFENDED_RE,
  MATE_IN_RE,
  MATE_RE,
  MATE_THREAT_RE,
  PIECE_ON_RE,
  PIECE_REACHES_RE,
  PIN_RE,
  PINNED_PIECE_RE,
  PINNED_TO_RE,
  PLAN_RE,
  ROOK_LIFT_RE,
  SKEWER_RE,
  SQUARE_PIECE_RE,
  UNDEFENDED_RE,
  WRONG_WING_RE,
} from './claimPatterns.js';
import type { Claim, ClaimPosition, Reason } from './claimPosition.js';
import { firstSide, isAbsent, isDenied, isNegated, isPlanned, sideNear } from './claimWords.js';

const MOTIFS: Array<[RegExp, Reason]> = [
  [FORK_RE, 'fork'],
  [SKEWER_RE, 'skewer'],
  [/\bdiscovered (?:attack|check)\b/i, 'discovered'],
];

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five'];

/** Forks, pins, skewers and mates. */
export function checkMotifs(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence, previous } = claim;
  const { factText, hasDiscoveredCheck, hasMate, mateDistances } = k;
  for (const [re, word] of MOTIFS) {
    if (!re.test(sentence) || isDenied(sentence, re) || factText.includes(word)) continue;
    if (word === 'discovered' && hasDiscoveredCheck) continue;
    if (word === 'fork' && (forkIsReal(k, claim) || (/\bthis (?:fork|double attack)\b/i.test(sentence) && FORK_RE.test(previous)))) continue;
    if (word === 'skewer' && (skewerIsReal(k, claim) || (/\bthis skewer\b/i.test(sentence) && SKEWER_RE.test(previous)))) continue;
    return word;
  }
  const laterPin = /\b(?:can|could|may|might|would|if|later) (?:\w+ )?pin\b/i.test(sentence);
  if (PIN_RE.test(sentence) && !laterPin && !isDenied(sentence, PIN_RE) && !/\bpins\b/.test(factText)) {
    // "This pin" stands or falls with the sentence that names it
    const refersBack = /\bthis pin\b/i.test(sentence) && !PINNED_PIECE_RE.test(sentence) && PIN_RE.test(previous);
    if (!refersBack && !pinIsReal(k, claim)) return 'pin';
  }
  if (MATE_RE.test(sentence) && !hasMate && !isDenied(sentence, MATE_RE)) {
    if (!MATE_THREAT_RE.test(sentence) || !mateIsNear(k)) return 'mate';
  }

  const mateIn = MATE_IN_RE.exec(sentence);
  if (mateIn && mateDistances.length > 0 && !mateDistances.includes(NUMBERS.indexOf(mateIn[1].toLowerCase()))) return 'mate';
  return null;
}

/** Castling, king safety and checks. */
export function checkKings(k: ClaimPosition, claim: Claim): Reason | null {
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
    const named = firstSide(sentence);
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

/** "A rook lift is possible", "White can prepare a rook lift": no line has to show it. */
const isOption = (sentence: string): boolean =>
  HYPOTHETICAL_RE.test(sentence) || PLAN_RE.test(sentence) || /\b(?:possible|can|may|allow\w*|chance|option)\b/i.test(sentence);

/** Rook lifts and connected rooks. */
export function checkRooks(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { lineMoves, positions } = k;
  if (ROOK_LIFT_RE.test(sentence) && !isDenied(sentence, ROOK_LIFT_RE) && !isOption(sentence)) {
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
export function checkPieces(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { before, best, facts, played, positions } = k;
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
    // "The pawn on g2 protects the king" from what comes along the file
    if (!real && target.toLowerCase() !== 'king') return verb.toLowerCase() as Reason;
  }
  const develops = DEVELOPS_RE.exec(sentence);
  if (develops) {
    const moved = SAN_ROLES[develops[2].toUpperCase() as keyof typeof SAN_ROLES];
    if (moved !== develops[3].toLowerCase() || !leavesHome(k, develops[1])) return 'develops';
  }
  const piece = DEVELOPS_PIECE_RE.exec(sentence);
  if (piece && !/^[NBRQ]/.test(piece[1])) return 'develops';
  const pinned = PINNED_TO_RE.exec(sentence);
  if (pinned) {
    const pair = `${pinned[1]} ${pinned[3]}`.toLowerCase();
    const known = facts.flatMap((f) => {
      const m = /pins the (\w+) on \w+ to the (\w+)/.exec(f);
      return m ? [`${m[1]} ${m[2]}`] : [];
    });
    if (known.length > 0 && !known.includes(pair) && !pinIsReal(k, claim)) return 'pin';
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
      const m = parseSan(p, plain(delivers[1] ?? delivers[2] ?? delivers[3]));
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
export function checkFiles(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { positions } = k;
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
      if (opens && !opensFile(k, p, index, color as Color | undefined)) return false;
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
