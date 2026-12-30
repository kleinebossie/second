/** Checks of what stands on the board. Each one returns why the sentence is false, or null. */

import { attacks as attacksOf, kingAttacks } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { parseSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Role, Square } from 'chessops/types';
import { opposite, parseSquare } from 'chessops/util';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';
import { balance, isUncastled, isUndefended, plain, reaching, SAN_ROLES } from './claimBoard.js';
import { discoveredIsReal, forkIsReal, leavesHome, mateIsNear, opensFile, pinIsReal, skewerIsReal } from './claimMoves.js';
import {
  ATTACKS_KING_RE,
  BOTH_UNCASTLED_RE,
  CAN_CASTLE_RE,
  COLORED_PIECE_RE,
  CONNECTS_ROOKS_RE,
  DELIVERS_MATE_RE,
  DENIED_RE,
  DEVELOPS_PIECE_RE,
  DEVELOPS_RE,
  THIS_DEVELOPS_RE,
  FILE_PLAN_RE,
  FILE_RE,
  FORK_RE,
  HUNTS_KING_RE,
  HYPOTHETICAL_RE,
  IN_CHECK_RE,
  KING_MUST_MOVE_RE,
  KING_SAFE_RE,
  KING_WING_RE,
  LEFT_UNDEFENDED_RE,
  MATE_IN_RE,
  MATE_RE,
  MATES_ON_RE,
  MATE_THREAT_RE,
  PIECE_ON_RE,
  PIECE_REACHES_RE,
  PIN_RE,
  PINNED_PIECE_RE,
  NAMED_MOVE_RE,
  PINNED_TO_RE,
  PLAN_RE,
  ROOK_LIFT_RE,
  SKEWER_RE,
  SQUARE_PIECE_RE,
  UNDEFENDED_RE,
  UNDER_ATTACK_RE,
  WRONG_WING_RE,
} from './claimPatterns.js';
import type { Claim, ClaimPosition, Reason } from './claimPosition.js';
import { firstSide, isAbsent, isDenied, isNegated, isPlanned, namesMove, sideNear } from './claimWords.js';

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
    if (word === 'discovered' && (hasDiscoveredCheck || discoveredIsReal(k, claim))) continue;
    if (word === 'fork' && (/\bthreat\w*(?: to| of)? (?:an? |the )?(?:\w+ )?fork\b/i.test(sentence) || (/\bdouble attack\b/i.test(sentence) && discoveredIsReal(k, claim)))) continue;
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
  const mustMove = KING_MUST_MOVE_RE.exec(sentence);
  if (mustMove && !HYPOTHETICAL_RE.test(sentence) && !isNegated(sentence, mustMove.index)) {
    const side = (mustMove[1] ?? mustMove[3])?.toLowerCase();
    const square = mustMove[2] ?? mustMove[4];
    const goesTo = (p: Chess, to: Square) => (!side || p.turn === side) && (!square || to === parseSquare(square.toLowerCase()));
    const inLine = [played, best].some((l) =>
      // Not castling
      l.moves.some((m, i) => l.all[i].board.getRole(m.from) === 'king' && Math.abs((m.from & 7) - (m.to & 7)) < 2 && goesTo(l.all[i], m.to))
    );
    const onlyKingMoves = [...positions, ...claim.named.map((m) => m.to)].some((p) => {
      const moves = [...p.allDests()].filter(([, to]) => to.nonEmpty());
      return p.isCheck() && moves.length === 1 && [...moves[0][1]].some((to) => goesTo(p, to)) && p.board.getRole(moves[0][0]) === 'king';
    });
    if (!inLine && !onlyKingMoves) return 'king safety';
    // "This check forces the king to move", but another piece can take or block
    const at = /^(?:this|the|it)\b[^,;]*$/i.test(sentence.slice(0, mustMove.index)) ? topic?.to : claim.named.find((m) => m.to.isCheck())?.to;
    if (/^forc/i.test(mustMove[0]) && at?.isCheck()) {
      const hasOther = [...at.allDests()].some(([from, to]) => to.nonEmpty() && at.board.getRole(from) !== 'king');
      if (hasOther) return 'king safety';
    }
  }
  const attack = ATTACKS_KING_RE.exec(sentence);
  if (attack && !HYPOTHETICAL_RE.test(sentence) && !isNegated(sentence, attack.index)) {
    const isCheck = /^ (?:on [a-h][1-8]|directly)/i.test(sentence.slice(attack.index + attack[0].length));
    const real = [...positions, ...claim.named.map((m) => m.to)].some((p) =>
      (['white', 'black'] as const).some((side) => {
        if (attack[1] && side !== attack[1].toLowerCase()) return false;
        const king = p.board.kingOf(side)!;
        // Without a square it can mean an attack next to the king
        const targets = isCheck ? [king] : [king, ...kingAttacks(king)];
        return targets.some((sq) => p.kingAttackers(sq, opposite(side), p.board.occupied).diff(p.board.king).nonEmpty());
      })
    );
    if (!real) return 'check';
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
      return piece?.role === 'rook' && (m.from & 7) === (m.to & 7) && rank(m.from) < 3 && rank(m.to) > 1 && rank(m.to) < 6;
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
  for (const m of HYPOTHETICAL_RE.test(sentence) ? [] : sentence.matchAll(PIECE_REACHES_RE)) {
    // "Capturing the rook on h8 also attacks the bishop": the capture attacks it, not the rook
    if (/\b(?:capturing|taking|winning|trading) (?:the |a |an )?(?:\w+ )?$/i.test(sentence.slice(0, m.index))) continue;
    const [, role, square, verb, target, targetSquare] = m;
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
  const thisDevelops = THIS_DEVELOPS_RE.exec(sentence);
  if (thisDevelops && claim.topic) {
    const { from, move } = claim.topic;
    const role = from.board.getRole(move.from);
    const isCastling = role === 'king' && thisDevelops[1].toLowerCase() === 'rook';
    const rank = move.from >> 3;
    // "It prepares to develop the knight", but no knight is at home any more
    const isLater = !/^\S+(?: move)?(?: \w+ly| also)* develops/i.test(sentence);
    const home = claim.topic.to.board.pieces(from.turn, thisDevelops[1].toLowerCase() as Role).intersect(SquareSet.backrank(from.turn));
    const isOther = !isCastling && (role !== thisDevelops[1].toLowerCase() || (rank !== 0 && rank !== 7));
    if (isOther && (!isLater || home.isEmpty())) return 'develops';
  }
  const piece = DEVELOPS_PIECE_RE.exec(sentence);
  if (piece && !/^[NBRQ]/.test(piece[1])) return 'develops';
  const pins = /^(?:this|it|that)\b/i.test(sentence) && claim.named.length === 0 ? PINNED_PIECE_RE.exec(sentence) : null;
  const heldOn = pins?.[1] ?? pins?.[3];
  if (heldOn && /^pin(?:s|ning)\b/i.test(pins![0])) {
    // "Black plays Nd3. This reply attacks the rook while pinning the f7 pawn", which is a black pawn
    const last = [...claim.previous.matchAll(NAMED_MOVE_RE)].pop()?.[0] ?? '';
    // "g4 is a blunder. This capture pins ..." is about the reply, which has no name here
    const isUnnamed = /^(?:this|that) capture\b/i.test(sentence) && !last.includes('x');
    const pinner = isUnnamed ? undefined : claim.topic ?? (last === plain(k.moveSan ?? '') ? undefined : k.lineMoves.get(last));
    if (pinner && pinner.to.board.get(parseSquare(heldOn.toLowerCase())!)?.color === pinner.from.turn) return 'pin';
  }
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
    // "Nxe5 attacks the undefended knight": the one that it attacks now
    const isAttack = sq === undefined && /\battack(?:s|ing)? (?:the |an )?$/i.test(sentence.slice(0, m.index));
    // Both sides can have a move with this name
    const attacked = isAttack ? (claim.topic?.to ?? (namesMove(sentence, k.moveSan) && !namesMove(sentence, k.bestSan === k.moveSan ? null : k.bestSan) ? played.all[1] : undefined)) : undefined;
    const near = attacked ? [attacked] : sq === undefined ? positions : [before, played.all[1] ?? before, best.all[1] ?? before];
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
    // "Nxd5 leaves the knight on g5 undefended", but that is White's own knight, and nothing defended it before
    const other = /\bleav(?:es|ing) (?:the |a |an )?$/i.test(sentence.slice(0, m.index)) ? claim.topic?.from.board.get(sq) : undefined;
    if (other && other.color !== claim.topic!.from.turn && other.role === m[2].toLowerCase() && isUndefended(claim.topic!.from, sq)) return 'undefended';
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
  for (const m of HYPOTHETICAL_RE.test(sentence) ? [] : sentence.matchAll(UNDER_ATTACK_RE)) {
    if (isNegated(sentence, m.index)) continue;
    const sq = m[3] ? parseSquare(m[3].toLowerCase()) : undefined;
    const found = [...positions, ...claim.named.map((move) => move.to)].some((p) =>
      [...p.board[m[2].toLowerCase() as Role]].some((s) => {
        const { color } = p.board.get(s)!;
        return (sq === undefined || s === sq) && (!m[1] || color === m[1].toLowerCase()) && reaching(p, opposite(color), s).nonEmpty();
      })
    );
    if (!found) return 'attacks';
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
  const matesOn = MATES_ON_RE.exec(sentence);
  if (matesOn && !/\b(?:threat\w*|if|could|would|might|may|unless)\b/i.test(sentence) && !isNegated(sentence, matesOn.index)) {
    const square = parseSquare(matesOn[2].toLowerCase())!;
    const role = matesOn[1]?.toLowerCase();
    const arrivals = [...positions, ...claim.named.map((m) => m.to)].flatMap((p) =>
      [...p.allDests()].flatMap(([from, dests]) => {
        if (!dests.has(square) || (role && p.board.getRole(from) !== role)) return [];
        const next = p.clone();
        next.play({ from, to: square, promotion: p.board.getRole(from) === 'pawn' && (square < 8 || square > 55) ? 'queen' : undefined });
        return [next];
      })
    );
    // Without any such move, the mate can come after the end of the engine line
    const isShown = arrivals.length > 0 || positions.some((p) => p.isCheckmate());
    if (isShown && !arrivals.some((p) => p.isCheckmate())) return 'mate';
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
    // "White responds with Bxd4, but Black retains control of the d-file": after that reply, not before it
    const reply = /\b(?:retains?|keeps?|maintains?|still has)\b/i.test(sentence.slice(0, file.index)) ? claim.named.at(-1)?.to : undefined;
    const line = reply && [k.played, k.best].find((l) => l.all.includes(reply));
    const meant = line ? line.all.slice(line.all.indexOf(reply)) : positions;
    const present = meant.some((p) => {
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
