/** Who stands better, in the positions that a sentence can mean. */

import type { Color } from 'chessops/types';
import { CLAUSE_RE, GONE_RE, HAD_WIN_RE, KEEPS_RE, OTHER_LINE_RE, STAYS_RE } from './claimPatterns.js';
import type { Claim, ClaimPosition } from './claimPosition.js';
import { firstSide, namesMove, sideNear } from './claimWords.js';

/** A side with a win chance outside this band does not have a balanced game. */
const BALANCED_BAND: readonly [number, number] = [41, 59];

/** The win chances that a sentence talks about: after the best move, after the played one, or either. */
export function chancesFor(k: ClaimPosition, { sentence, previous, line }: Claim): number[] {
  const { after, bestSan, chanceAfter, chanceBest, chances, moveSan } = k;
  const isAboutBefore = GONE_RE.test(sentence) || HAD_WIN_RE.test(sentence);
  if (after.isStalemate()) return isAboutBefore && chanceBest !== undefined ? [50, chanceBest] : [50];
  if (isAboutBefore) return chances;
  const namesPlayed = namesMove(sentence, moveSan);
  const namesBest = namesMove(sentence, bestSan);
  if (line && !namesPlayed && !namesBest) {
    const own = line === 'best' ? chanceBest : chanceAfter;
    if (own !== undefined) return [own];
  }
  // "Rd8 is a blunder. The position remains equal.": after Rd8
  const isAboutLast = STAYS_RE.test(sentence) && !namesPlayed && !namesBest && !OTHER_LINE_RE.test(`${previous} ${sentence}`);
  const isAfterPlayed = isAboutLast && namesMove(previous, moveSan) && !namesMove(previous, bestSan);
  if (isAfterPlayed && chanceAfter !== undefined) return [chanceAfter];
  const both = [chanceAfter, chanceBest].filter((c) => c !== undefined) as number[];
  if (!moveSan || !bestSan || bestSan === moveSan || namesPlayed === namesBest) return both;
  const one = namesBest ? chanceBest : chanceAfter;
  return one === undefined ? both : [one];
}

/** The win chances for the clause at `index`. "Taking keeps it equal, whereas Qb6 loses": only the second half is about Qb6. */
export function chancesAt(k: ClaimPosition, claim: Claim, index: number): number[] {
  let start = 0;
  for (const clause of claim.sentence.split(CLAUSE_RE)) {
    const at = claim.sentence.indexOf(clause, start);
    start = at + clause.length;
    if (index > start) continue;
    const isOther = clause.length < claim.sentence.length && !namesMove(clause, k.moveSan) && !namesMove(clause, k.bestSan);
    const isNamed = namesMove(claim.sentence, k.moveSan) || namesMove(claim.sentence, k.bestSan);
    return isOther && isNamed ? k.chances : chancesFor(k, claim);
  }
  return chancesFor(k, claim);
}

/** The best win chance that a side has in the positions the text is about, or its clause at `at`. */
export function hasChance(k: ClaimPosition, claim: Claim, side: Color | null, min: number, at?: number): boolean {
  const { chances, mover } = k;
  if (chances.length === 0) return true;
  const own = at === undefined ? chancesFor(k, claim) : chancesAt(k, claim, at);
  return own.some((c) => (side === null ? Math.max(c, 100 - c) : side === mover ? c : 100 - c) >= min);
}

/** Return true when this win chance is that of a balanced game. */
export function inBand(chance: number): boolean {
  return chance >= BALANCED_BAND[0] && chance <= BALANCED_BAND[1];
}

/** Turn a win chance of the side that moved into the one of `side`. */
export function chanceOf(k: ClaimPosition, side: Color, chance: number | undefined): number | undefined {
  return chance === undefined || side === k.mover ? chance : 100 - chance;
}

/** The side of a claim. Without one in the sentence, "this keeps ..." is about the side that plays the move. */
export function sideOfClaim(k: ClaimPosition, { sentence, topic }: Claim, index: number): Color | null {
  const { mover } = k;
  const named = sideNear(sentence, index);
  // "This keeps the winning position without allowing Black any chances": a side after the claim settles nothing
  if (named || firstSide(sentence) || !KEEPS_RE.test(sentence.slice(0, index))) return named;
  return topic?.from.turn ?? (/^(?:playing|taking|capturing|unlike)\b/i.test(sentence) ? mover : null);
}
