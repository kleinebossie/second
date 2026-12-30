/** Checks of small details: who gives a check, what a named capture takes, how many pieces there are. */

import { pawnAttacks } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Role, Square } from 'chessops/types';
import { opposite, parseSquare } from 'chessops/util';
import { capturedRole, type LineMove, plain, reaching } from './claimBoard.js';
import { movesNamed, rolesTakenBy } from './claimMoves.js';
import {
  ATTACKED_BY_RE,
  CAPTURE_WITH_RE,
  CHALLENGES_RE,
  CHECK_FROM_RE,
  HYPOTHETICAL_RE,
  LETS_TAKE_IT_RE,
  ON_OPEN_FILE_RE,
  OWN_PIECE_RE,
  PAIR_OF_PIECES_RE,
  SAME_MOVE_RE,
  TAKES_UNDEFENDED_RE,
} from './claimPatterns.js';
import type { Claim, ClaimPosition, Reason } from './claimPosition.js';

/** "prevents the knight from being attacked by the bishop", "avoids any check from the rook": no engine line shows that. */
const isPrevented = (sentence: string, index: number): boolean =>
  /\b(?:prevent|stop)\w*\b[^,;]*$|\bavoid\w* (?:an?|any|further|future|another) (?:\w+ )?$/i.test(sentence.slice(0, index));

/** The positions on the engine lines, and those after the moves that the sentence names. */
const known = (k: ClaimPosition, claim: Claim): Chess[] => [...k.positions, ...claim.named.map((m) => m.to)];

/** "escapes the check from the rook" when a knight gives the check. */
function isWrongChecker(k: ClaimPosition, claim: Claim): boolean {
  const check = CHECK_FROM_RE.exec(claim.sentence);
  if (!check || isPrevented(claim.sentence, check.index)) return false;
  const checks = known(k, claim).filter((p) => p.isCheck());
  const role = check[2].toLowerCase() as Role;
  const isGivenBy = (p: Chess) => (!check[1] || opposite(p.turn) === check[1].toLowerCase()) && p.ctx().checkers.intersect(p.board[role]).nonEmpty();
  return checks.length > 0 && !checks.some(isGivenBy);
}

/** "captures the bishop with Bxe6+" when a pawn stands there, also as a threat. */
function isWrongCapture(k: ClaimPosition, { sentence }: Claim): boolean {
  const capture = CAPTURE_WITH_RE.exec(sentence);
  if (!capture) return false;
  const roles = rolesTakenBy(k, plain(capture[2]));
  return roles.size > 0 && !roles.has(capture[1].toLowerCase() as Role);
}

/** "captures the undefended knight" when the other side can take back at once. */
function isTakenBack(k: ClaimPosition, claim: Claim): boolean {
  const { sentence, topic } = claim;
  const takes = TAKES_UNDEFENDED_RE.exec(sentence);
  if (!takes || HYPOTHETICAL_RE.test(sentence)) return false;
  const role = takes[2].toLowerCase();
  const sans = takes[1] ? [takes[1]] : [];
  const captures = sans.length > 0 ? movesNamed(k, sans[0], claim) : topic && SAME_MOVE_RE.test(sentence) ? [topic] : [];
  const fitting = captures.filter((m) => capturedRole(m.from, m.move) === role);
  const canTakeBack = ({ move, to }: LineMove) => [...to.allDests().values()].some((dests) => dests.has(move.to));
  return fitting.length > 0 && fitting.every(canTakeBack);
}

/** "Black's rooks" when Black has one rook. */
function hasFewerPieces(k: ClaimPosition, claim: Claim): boolean {
  return [...claim.sentence.matchAll(PAIR_OF_PIECES_RE)].some(([, side, role]) =>
    known(k, claim).every((p) => p.board.pieces(side.toLowerCase() as Color, role.toLowerCase() as Role).size() < 2)
  );
}

/** "The bishop on f3 is undefended, allowing Black to capture it" when it is Black's own bishop. */
function takesOwnPiece(k: ClaimPosition, claim: Claim): boolean {
  const take = LETS_TAKE_IT_RE.exec(claim.sentence);
  if (!take) return false;
  const sq = parseSquare(take[2].toLowerCase())!;
  const owners = known(k, claim).flatMap((p) => (p.board.getRole(sq) === take[1].toLowerCase() ? [p.board.get(sq)!.color] : []));
  return owners.length > 0 && owners.every((c) => c === take[3].toLowerCase());
}

/** "saves the queen from being captured by the white bishop" when only a knight attacks it. */
function isWrongAttacker(k: ClaimPosition, claim: Claim): boolean {
  const attack = ATTACKED_BY_RE.exec(claim.sentence);
  if (!attack || isPrevented(claim.sentence, attack.index)) return false;
  const [target, side, attacker] = [attack[1].toLowerCase() as Role, attack[2].toLowerCase() as Color, attack[3].toLowerCase() as Role];
  return !known(k, claim).some((p) =>
    [...p.board.pieces(opposite(side), target)].some((sq) => reaching(p, side, sq).intersect(p.board[attacker]).nonEmpty())
  );
}

/** "This rook move puts the piece on a strong open file" when a pawn still stands on that file. */
function isClosedFile(k: ClaimPosition, { sentence, topic }: Claim): boolean {
  if (!topic || !ON_OPEN_FILE_RE.test(sentence)) return false;
  const role = topic.from.board.getRole(topic.move.from);
  if (role !== 'rook' && role !== 'queen') return false;
  const file = SquareSet.fromFile(topic.move.to & 7);
  return ![topic.from, topic.to, ...k.positions].some((p) => p.board.pawn.intersect(file).isEmpty());
}

/** Nothing that a piece of `side` on this square attacks, defends against or looks at through other pieces. */
const looksAt = (p: Chess, side: Color, from: Square, target: Square): boolean =>
  reaching(p, side, target).has(from) || p.kingAttackers(target, side, SquareSet.empty()).has(from);

/** "Nd2 to challenge the bishop" when the knight on d2 does not even look at that bishop. */
function challengesNothing(k: ClaimPosition, claim: Claim): boolean {
  const { sentence } = claim;
  const challenge = CHALLENGES_RE.exec(sentence);
  if (!challenge || HYPOTHETICAL_RE.test(sentence)) return false;
  const role = challenge[2].toLowerCase() as Role;
  const moves = movesNamed(k, plain(challenge[1]), claim);
  return moves.length > 0 && !moves.some(({ move, from, to }) => {
    const side = from.turn;
    const mover = from.board.getRole(move.from);
    // A rook often swings over first, for example Rg1 and then Rg3
    if (mover === 'rook') return true;
    // A pawn often needs one more step, for example h4 and then h5
    const next = move.to + (side === 'white' ? 8 : -8);
    return [...to.board.pieces(to.turn, role)].some((sq) =>
      looksAt(to, side, move.to, sq) ||
      (mover === 'pawn' && pawnAttacks(side, next).has(sq)) ||
      // It can also open a line for another piece
      reaching(to, side, sq).diff(reaching(from, side, sq)).nonEmpty()
    );
  });
}

/** "White cannot save the bishop on b3" when that bishop is Black's. */
function isOthersPiece(k: ClaimPosition, claim: Claim): boolean {
  return [...claim.sentence.matchAll(OWN_PIECE_RE)].some((m) => {
    const [side, role, square] = [m[1].toLowerCase(), m[2].toLowerCase(), parseSquare(m[3].toLowerCase())!];
    const owners = known(k, claim).map((p) => p.board.get(square)).filter((piece) => piece?.role === role);
    return owners.length > 0 && owners.every((piece) => piece!.color !== side);
  });
}

/** Return why a detail of the sentence is false, or null. */
export function checkDetails(k: ClaimPosition, claim: Claim): Reason | null {
  if (isWrongChecker(k, claim)) return 'check';
  if (isWrongCapture(k, claim)) return 'captured piece';
  if (isTakenBack(k, claim)) return 'undefended';
  if (hasFewerPieces(k, claim)) return 'piece';
  if (takesOwnPiece(k, claim) || isOthersPiece(k, claim)) return 'side';
  if (isWrongAttacker(k, claim) || challengesNothing(k, claim)) return 'attacks';
  if (isClosedFile(k, claim)) return 'file';
  return null;
}
