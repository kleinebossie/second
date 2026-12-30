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
  SIDE_NAME_RE,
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

const PIECE = '(?:pawn|knight|bishop|rook|queen|king|piece)s?';

/** "a clear advantage to White", "a winning position for Black". */
const RECEIVER_RE = new RegExp(
  `^(?:(?!\\b(?:and|but|while|after|because|which|thanks|due|next|compared|close|by|with|without|against)\\b)[\\w' -]){0,45}?\\b(?:for|to|where) (white|black)\\b(?!'|s? ${PIECE}\\b)`,
  'i'
);

/** "An extra pawn gives White ...", and "With an extra pawn, White ...". */
const GIVEN_AFTER_RE = /^[\w' -]{0,45}?\b(?:gives?|leaves?|makes?|puts?|means?) (white|black)\b/i;
const OPENING_RE = /^(?:with|having|being|up|down|despite|although|ahead|already|behind)\b/i;
const MAIN_CLAUSE_RE = /^[\w' -]{0,45}, (white|black)\b(?!')/i;

/** The other side is the object here: "against Black", "limits White", "Black's move gives ...". */
const OBJECT_RE = /\b(?:against|from|without|limit\w*|restrict\w*|attack\w*|punish\w*|stop\w*|prevent\w*|by|of|on|over|hurts?|forc\w+) $/i;
const OWNED_RE = /^'s (?:(?:position|game|side|army|chances)\b|(?:[\w-]+ ){0,2}$)/i;

/** The side that a phrase at `index` is about. Return null when the sentence does not say it. */
export function sideNear(sentence: string, index: number): Color | null {
  const lead = sentence.slice(0, index);
  const rest = sentence.slice(index);
  const receiver = RECEIVER_RE.exec(rest);
  if (receiver) return receiver[1].toLowerCase() as Color;
  const subject = [...lead.matchAll(SIDE_NAME_RE)].reverse().find((m) => {
    const after = lead.slice(m.index + m[0].length);
    return !OBJECT_RE.test(lead.slice(0, m.index)) && (!after.startsWith("'") || OWNED_RE.test(after));
  });
  const later = subject ? null : (GIVEN_AFTER_RE.exec(rest) ?? (OPENING_RE.test(sentence) ? MAIN_CLAUSE_RE.exec(rest) : null));
  const found = subject ?? later;
  return found ? (found[1].toLowerCase() as Color) : null;
}

/** The first side that a sentence names. */
export function firstSide(sentence: string): Color | null {
  const found = [...sentence.matchAll(SIDE_NAME_RE)][0];
  return found ? (found[1].toLowerCase() as Color) : null;
}
