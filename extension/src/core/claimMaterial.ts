/** Who has more material, in the positions that a sentence can mean. */

import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import type { Color } from 'chessops/types';
import { opposite } from 'chessops/util';
import { balance, isEnPrise, isUp, type LineMove, movesInto, plain } from './claimBoard.js';
import { followNamed } from './claimMoves.js';
import { AFTER_LOSS_RE, CONTRAST_RE, IS_NOW_RE, PIECE_AND_PAWN_RE, SHORT_LIVED_RE } from './claimPatterns.js';
import type { ClaimPosition } from './claimPosition.js';
import { namesMove } from './claimWords.js';

/** The settled positions that a sentence talks about. A named move rules out the position before it. */
export function settledFor(k: ClaimPosition, sentence: string): Chess[] {
  const isSideMove = (m: LineMove) => !k.positions.includes(m.from) || !k.lineMoves.has(plain(makeSan(m.from, m.move)));
  const aside = followNamed(k, sentence).filter((m) => isSideMove(m) && !isEnPrise(m.to, m.move.to));
  return [...settledOnLines(k, sentence), ...aside.map((m) => m.to)];
}

function settledOnLines(k: ClaimPosition, sentence: string): Chess[] {
  const { before, best, bestSan, moveSan, played, settled } = k;
  if (!moveSan || !bestSan || bestSan === moveSan) return settled;
  const namesBest = namesMove(sentence, bestSan);
  if (AFTER_LOSS_RE.test(sentence) && played.quiet.length > 0) return played.quiet.slice(-1);
  const line = namesMove(sentence, moveSan) === namesBest ? null : namesBest ? best : played;
  const later = line?.quiet.filter((p) => p !== before) ?? [];
  return later.length > 0 ? later : settled;
}

/** Return true when "`side` is up <amount>" (sign 1) or "down <amount>" (sign -1) fits a position the sentence can mean. */
export function materialFits(k: ClaimPosition, sentence: string, side: Color | null, sign: number, amount: string, isExtra = false): boolean {
  const { positions } = k;
  const onlyCount = isExtra || CONTRAST_RE.test(sentence) || PIECE_AND_PAWN_RE.test(sentence);
  // "White is already up two pawns, but Qxc6+ ...": before the move or right after it
  const isNow = !isExtra && IS_NOW_RE.test(sentence);
  return (isNow ? [k.before, k.after] : SHORT_LIVED_RE.test(sentence) ? positions : settledFor(k, sentence)).some((p) =>
    side
      ? isUp(p, sign > 0 ? side : opposite(side), amount, onlyCount)
      : isUp(p, 'white', amount, onlyCount) || isUp(p, 'black', amount, onlyCount)
  );
}

/**
 * A capture that is taken back can still win a piece a few moves later. With `san`, only the line
 * that plays it counts, from the position before it and for the side that plays it.
 */
export function gainsMaterial(k: ClaimPosition, san?: string, side?: Color | null, min = san ? 1 : 2): boolean {
  const { best, played } = k;
  return [played, best].some((l) => {
    const start = san ? l.all.findIndex((p, i) => i + 1 < l.all.length && (!side || p.turn === side) && movesInto(p, l.all[i + 1], san)) : 0;
    if (start < 0) return false;
    const from = l.all[start];
    const later = l.all.slice(start + 1);
    if (later.length > 0 && later[later.length - 1].isCheckmate()) return true;
    return later.some((p) => {
      const gain = balance(p, from.turn) - balance(from, from.turn);
      return l.quiet.includes(p) && (san ? gain : Math.abs(gain)) >= min;
    });
  });
}

/** Return true when `side` ends up with at least `min` less material than it had, or than it could have had. */
export function losesMaterial(k: ClaimPosition, side: Color, min = 1): boolean {
  const { before, best, mover, played } = k;
  const own = side === mover;
  const reference = Math.max(...[before, ...(own ? best : played).quiet].map((p) => balance(p, side)));
  return (own ? played.quiet : [...played.quiet, ...best.quiet]).some((p) => balance(p, side) <= reference - min);
}
