/** Reads what a sentence says: which side, which move, and whether it denies or plans something. */

import type { Color } from 'chessops/types';
import { plain } from './claimBoard.js';
import {
  ABSENT_AFTER_RE,
  ABSENT_BEFORE_RE,
  DENIED_RE,
  NAMED_MOVE_RE,
  NEGATED_RE,
  NEGATION_END_RE,
  PLAN_RE,
  SOON_RE,
} from './claimPatterns.js';

/** True when the sentence says that a piece is not there, so the board cannot contradict it. */
export function isAbsent(sentence: string, piece: RegExpMatchArray): boolean {
  return (
    ABSENT_BEFORE_RE.test(sentence.slice(0, piece.index)) ||
    ABSENT_AFTER_RE.test(sentence.slice(piece.index! + piece[0].length))
  );
}

/** "hopes to place a knight on d5", "places a knight on d5 later": the board does not show it yet. */
export function isPlanned(sentence: string, claimIndex: number): boolean {
  const before = sentence.slice(0, claimIndex);
  const after = sentence.slice(claimIndex);
  // "A knight on d5 would be strong" names no piece that is there
  if (/(?:^|\s)(?:an?|another) $/i.test(before) && /\b(?:would|could|might)\b/i.test(after)) return true;
  return PLAN_RE.test(before) || SOON_RE.test(after);
}

/** Return true when the words before a claim turn it around ("avoids losing a pawn"). */
export function isNegated(sentence: string, claimIndex: number): boolean {
  return NEGATED_RE.test(sentence.slice(0, claimIndex).replace(NEGATION_END_RE, ''));
}

/** "no fork", "avoids a fork", "stops Black from forking": the sentence denies the motif. */
export function isDenied(sentence: string, re: RegExp): boolean {
  const claim = re.exec(sentence);
  return Boolean(claim) && DENIED_RE.test(sentence.slice(0, claim!.index));
}

/** Return true when a sentence names this move. In "controls e4", e4 is a square and not the pawn move. */
export function namesMove(sentence: string, san: string | null): boolean {
  return san !== null && [...sentence.matchAll(NAMED_MOVE_RE)].some((m) => m[0] === plain(san));
}

/** The side that a phrase talks about: the last one named before it, else the first after it. */
export function sideNear(sentence: string, index: number): Color | null {
  const side = /\b(white|black)\b(?!('s)? (pawn|knight|bishop|rook|queen|king|piece)s?\b)/gi;
  const before = [...sentence.slice(0, index).matchAll(side)].pop();
  const found = before ?? /\b(white|black)\b(?!('s)? (pawn|knight|bishop|rook|queen|king|piece)s?\b)/i.exec(sentence.slice(index));
  return found ? (found[1].toLowerCase() as Color) : null;
}
