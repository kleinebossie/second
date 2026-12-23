/** Checks of material and of who stands better. Each one returns why the sentence is false, or null. */

import type { Color } from 'chessops/types';
import { opposite } from 'chessops/util';
import { balance, plain } from './claimBoard.js';
import { chanceOf, chancesFor, hasChance, inBand, sideOfClaim } from './claimChances.js';
import { gainsMaterial, losesMaterial, materialFits, settledFor } from './claimMaterial.js';
import {
  ADVANTAGE_RE,
  AHEAD_RE,
  AMOUNT_UP_RE,
  BALANCED_RE,
  BECOMES_RE,
  BIG_DROP_RE,
  BOTH_SIDES_RE,
  CLAIMED_VERDICT_RE,
  CLAIMS_BEST_RE,
  DRAWN_RE,
  EQUAL_MATERIAL_RE,
  EQUALIZE_RE,
  EXTRA_RE,
  FAVORS_RE,
  FIGHTS_RE,
  GOOD_CHANCES_RE,
  HAD_WIN_RE,
  HOLDS_MATERIAL_RE,
  HOPE_RE,
  HYPOTHETICAL_RE,
  KEEPS_ADVANTAGE_RE,
  LETS_EQUALIZE_RE,
  LOSER_RE,
  LOSES_RE,
  MUCH_BETTER_RE,
  NAMED_MOVE_RE,
  OTHER_ADVANTAGE_RE,
  POSITION_FOR_RE,
  QUEEN_TRADE_RE,
  SHIFT_RE,
  SHIFT_SIDE_RE,
  SLIGHTLY_RE,
  SMALL_EDGE_RE,
  STANDS_BETTER_RE,
  STANDS_RE,
  STRONG_POSITION_RE,
  STRUGGLES_RE,
  THIS_IS_BAD_RE,
  THIS_VERDICT_RE,
  TRADE_OPTION_RE,
  UP_RE,
  WINNER_RE,
  WINS_GAME_RE,
} from './claimPatterns.js';
import type { Claim, ClaimPosition, Reason } from './claimPosition.js';
import { firstSide, isNegated, isPlanned, namesMove, sideNear } from './claimWords.js';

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

/** "Black is up a rook and a pawn", when the facts say so. */
const isKnownBalance = (k: ClaimPosition, sentence: string): boolean =>
  k.facts.some((f) => {
    const known = /^(?:White|Black) is up (?:an? |the |two |three ).+?(?=(?: in material)?\.$)/.exec(f)?.[0];
    return known !== undefined && sentence.includes(known);
  });

/** Who wins, loses or holds material. */
export function checkMaterial(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { before, best, factText, hasMate, moveSan, mover, played } = k;
  const loses = LOSES_RE.exec(sentence);
  if (loses && moveSan && !hasMate && played.quiet.length > 0 && !isNegated(sentence, loses.index)) {
    const words = sentence.slice(0, loses.index);
    const subject = LOSER_RE.exec(words)?.[1].toLowerCase() as Color | undefined;
    // Without a clear subject, the loss can be on either side when the sentence names one
    const sides: Color[] = subject ? [subject] : /\b(?:white|black)\b/i.test(words) ? ['white', 'black'] : [mover];
    // The facts compare longer lines than this check does
    if (!(sides.includes(mover) && /\bavoids losing\b/.test(factText)) && !sides.some((side) => losesMaterial(k, side))) return 'loss';
  }

  const trade = QUEEN_TRADE_RE.exec(sentence);
  const isWish = HYPOTHETICAL_RE.test(sentence) || TRADE_OPTION_RE.test(sentence);
  if (trade && !isWish && !isNegated(sentence, trade.index) && !isPlanned(sentence, trade.index)) {
    // Losing the queen for a knight ends without queens too, but it is no trade
    const traded = [played, best].some((l) =>
      l.quiet.some((p) => p.board.queen.isEmpty() && Math.abs(balance(p, mover) - balance(before, mover)) < 3)
    );
    if (!traded) return 'queen trade';
  }
  for (const m of sentence.matchAll(UP_RE)) {
    const sign = /up|ahead/i.test(m[1]) ? 1 : -1;
    if (isNegated(sentence, m.index) || isKnownBalance(k, sentence)) continue;
    if (!materialFits(k, sentence, sideNear(sentence, m.index), sign, m[2])) return 'material';
  }
  for (const m of sentence.matchAll(AMOUNT_UP_RE)) {
    if (isNegated(sentence, m.index)) continue;
    if (!materialFits(k, sentence, sideNear(sentence, m.index), /up|ahead/i.test(m[2]) ? 1 : -1, m[1])) return 'material';
  }
  for (const m of sentence.matchAll(EXTRA_RE)) {
    if (isNegated(sentence, m.index)) continue;
    if (/\b(?:wins?|winning|gains?|gaining) $/i.test(sentence.slice(0, m.index)) && gainsMaterial(k)) continue;
    const amount = `${/\b(?:two|three)\b/i.exec(m[0])?.[0] ?? ''} ${m[1]}`.trim();
    const side = sideOfClaim(k, claim, m.index);
    // A knight for two pawns wins "a pawn" in the facts
    if (amount === 'pawn' && side !== opposite(mover) && /\bwins a pawn\b/.test(factText)) continue;
    if (!materialFits(k, sentence, side, 1, amount, /pawn/.test(amount))) return 'material';
  }
  const holds = HOLDS_MATERIAL_RE.exec(sentence);
  if (holds && !isNegated(sentence, holds.index)) {
    const side = sideOfClaim(k, claim, holds.index + holds[0].length);
    if (!materialFits(k, sentence, side, 1, 'material')) return 'material';
  }
  const equal = EQUAL_MATERIAL_RE.exec(sentence);
  if (equal && !isNegated(sentence, equal.index) && !settledFor(k, sentence).some((p) => balance(p, 'white') === 0)) {
    return 'material';
  }
  return null;
}

/** A sentence that names another move can be the one that "this is a mistake" goes on about. */
const otherMoveIn = (k: ClaimPosition, sentence: string): boolean =>
  [...sentence.matchAll(NAMED_MOVE_RE)].some(([san]) => san !== plain(k.moveSan ?? ''));

/** How good the played move is called. */
export function checkVerdict(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence, previous, topic } = claim;
  const { before, bestSan, isGoodVerdict, moveSan, verdict, wasBad } = k;
  const claimed = CLAIMED_VERDICT_RE.exec(sentence);
  if (claimed && moveSan && plain(claimed[1]) === plain(moveSan)) {
    const saysBad = /blunder|mistake|inaccuracy|bad|terrible|poor|weak|awful|horrible|losing/i.test(claimed[2]);
    const isBad = verdict === 'Blunder' || verdict === 'Mistake';
    if (saysBad ? isGoodVerdict : isBad || (wasBad && CLAIMS_BEST_RE.test(sentence))) return 'verdict';
  }
  const isPlayed = !topic || topic.from === before;
  if (isGoodVerdict && isPlayed && THIS_IS_BAD_RE.test(sentence) && !otherMoveIn(k, previous)) return 'verdict';
  const praised = THIS_VERDICT_RE.exec(sentence);
  if (praised && moveSan && wasBad && !namesMove(`${previous} ${sentence}`, bestSan)) {
    if (verdict !== 'Inaccuracy' || CLAIMS_BEST_RE.test(sentence)) return 'verdict';
  }
  return null;
}

/** Who is winning, better or equal. */
export function checkStanding(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { chances } = k;
  const stands = STANDS_RE.exec(sentence);
  if (stands && !isNegated(sentence, stands.index) && !HYPOTHETICAL_RE.test(sentence)) {
    const side = stands[1].toLowerCase() as Color;
    const word = stands[2].toLowerCase();
    const good = word === 'winning' || word === 'better';
    const isSlight = /\bslightly\b/i.test(stands[0]);
    const min = isSlight ? SLIGHT_MIN_CHANCE : word === 'better' || word === 'worse' ? BETTER_MIN_CHANCE : ADVANTAGE_MIN_CHANCE.winning;
    if (!hasChance(k, claim, good ? side : opposite(side), min)) return 'who is better';
  }
  const better = STANDS_BETTER_RE.exec(sentence);
  if (better && !isNegated(sentence, better.index) && !HYPOTHETICAL_RE.test(sentence)) {
    const min = /\bcontrol$/i.test(better[0]) ? 50 : /\bslightly\b/i.test(better[0]) ? SLIGHT_MIN_CHANCE : BETTER_MIN_CHANCE;
    if (!hasChance(k, claim, better[1].toLowerCase() as Color, min)) return 'who is better';
  }
  const ahead = AHEAD_RE.exec(sentence);
  if (ahead && !isNegated(sentence, ahead.index)) {
    const side = ahead[1].toLowerCase() as Color;
    if (!hasChance(k, claim, side, 50) && !materialFits(k, sentence, side, 1, 'material')) return 'who is better';
  }
  const balanced = BALANCED_RE.exec(sentence);
  if (balanced && !isNegated(sentence, balanced.index) && !chancesFor(k, claim).some(inBand)) return 'balance';
  const drawn = DRAWN_RE.exec(sentence);
  if (drawn && !isNegated(sentence, drawn.index) && chances.length > 0 && !chances.some((c) => c >= 40 && c <= 60)) return 'draw';
  return null;
}

/** Advantages, and wins that a move is said to secure. */
export function checkAdvantage(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { chances } = k;
  const keeps = KEEPS_ADVANTAGE_RE.exec(sentence);
  if (keeps && !isNegated(sentence, keeps.index) && !OTHER_ADVANTAGE_RE.test(sentence)) {
    const owner = /\b(white|black)'s\b/i.exec(keeps[0])?.[1].toLowerCase() as Color | undefined;
    if (!hasChance(k, claim, owner ?? sideOfClaim(k, claim, keeps.index + keeps[0].length), BETTER_MIN_CHANCE)) return 'advantage';
  }
  const advantage = ADVANTAGE_RE.exec(sentence);
  const strength = advantage?.[1] ?? advantage?.[2];
  if (advantage && !isNegated(sentence, advantage.index) && chances.length > 0 && (strength || !OTHER_ADVANTAGE_RE.test(sentence))) {
    const min = /winning|decisive/i.test(strength ?? '') ? ADVANTAGE_MIN_CHANCE.winning : ADVANTAGE_MIN_CHANCE.other;
    if (!hasChance(k, claim, sideOfClaim(k, claim, advantage.index), min)) return 'advantage';
  }
  const wins = WINS_GAME_RE.exec(sentence);
  if (wins && !isNegated(sentence, wins.index)) {
    const named = /\bfor (white|black)\b/i.exec(sentence)?.[1].toLowerCase() as Color | undefined;
    const winnerSide = named && /\blos(?:t|ing)$/i.test(wins[0]) ? opposite(named) : named;
    const byMove = /^\w*(?:secure|force|guarantee|ensure)/i.test(wins[0]);
    const side = winnerSide ?? (byMove ? sideOfClaim(k, claim, wins.index + wins[0].length) : undefined);
    if (!hasChance(k, claim, side ?? null, ADVANTAGE_MIN_CHANCE.winning)) return 'win';
  }
  const victor = WINNER_RE.exec(sentence);
  if (victor && !isNegated(sentence, victor.index) && !HYPOTHETICAL_RE.test(sentence)) {
    if (!hasChance(k, claim, (victor[1] ?? victor[2]).toLowerCase() as Color, ADVANTAGE_MIN_CHANCE.winning)) return 'win';
  }
  return null;
}

/** How the win chances change, and how strong the words for it are. */
export function checkChanges(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { chanceAfter, chanceBest, mover, wasBad } = k;
  const equalizes = EQUALIZE_RE.exec(sentence);
  if (equalizes && !isNegated(sentence, equalizes.index) && !chancesFor(k, claim).some((c) => c >= 35 && c <= 65)) return 'balance';
  const lets = LETS_EQUALIZE_RE.exec(sentence);
  const isAboutOpponent = lets?.[1].toLowerCase() === opposite(mover);
  if (lets && isAboutOpponent && !isNegated(sentence, lets.index) && chanceBest !== undefined && chanceAfter !== undefined) {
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
    if (!hasChance(k, claim, side, HOPE_MIN_CHANCE)) return 'chances';
  }
  const fights = FIGHTS_RE.exec(sentence);
  if (fights && !isNegated(sentence, fights.index)) {
    const side = sideNear(sentence, fights.index) ?? mover;
    const own = chancesFor(k, claim).map((c) => (side === mover ? c : 100 - c));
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
    if (!fits(shift[1], chanceOf(k, side, chanceBest)!) || !fits(shift[2], chanceOf(k, side, chanceAfter)!)) return 'win';
  }
  const leader = Math.max(chanceBest, 100 - chanceBest);
  if (BECOMES_RE.test(sentence) && !wasBad && leader >= 70 && Math.abs(chanceBest - chanceAfter) < BIG_DROP) return 'win';
  if (MUCH_BETTER_RE.test(sentence) && chanceBest < 30 && chanceBest - chanceAfter < 10 && !/\bwas\b/i.test(sentence)) {
    if (firstSide(sentence) !== opposite(mover)) return 'chances';
  }
  const slightly = SLIGHTLY_RE.exec(sentence);
  if (slightly && !/\bthan\b/i.test(sentence) && !isNegated(sentence, slightly.index)) {
    if (chancesFor(k, claim).every((c) => Math.max(c, 100 - c) > 75)) return 'who is better';
  }
  return null;
}

/** Whose position is good. */
export function checkOutlook(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { chances, mover } = k;
  const sideIn = (m: RegExpExecArray) => m.slice(1).find(Boolean)!.toLowerCase() as Color;
  const strong = STRONG_POSITION_RE.exec(sentence);
  if (strong && !isNegated(sentence, strong.index) && !hasChance(k, claim, sideIn(strong), 35)) return 'who is better';
  const favors = FAVORS_RE.exec(sentence);
  // "gives White better chances" compares two moves of the same side
  if (favors && !isNegated(sentence, favors.index) && (favors[1] || sideIn(favors) !== mover)) {
    if (!hasChance(k, claim, sideIn(favors), 48)) return 'who is better';
  }
  const placed = POSITION_FOR_RE.exec(sentence);
  if (placed && !isNegated(sentence, placed.index) && !HYPOTHETICAL_RE.test(sentence)) {
    const [side, word] = [placed[2] ?? placed[3] ?? placed[5], placed[1] ?? placed[4] ?? placed[6]].map((x) => x.toLowerCase());
    const min = /better|worse/.test(word) ? BETTER_MIN_CHANCE : ADVANTAGE_MIN_CHANCE.winning;
    if (!hasChance(k, claim, /winning|better/.test(word) ? (side as Color) : opposite(side as Color), min)) return 'who is better';
  }
  const edge = SMALL_EDGE_RE.exec(sentence);
  if (edge && !isNegated(sentence, edge.index) && !hasChance(k, claim, sideIn(edge), 50)) return 'who is better';
  const struggles = STRUGGLES_RE.exec(sentence);
  if (struggles && !HYPOTHETICAL_RE.test(sentence) && !hasChance(k, claim, opposite(sideIn(struggles)), 40)) return 'who is better';
  const good = GOOD_CHANCES_RE.exec(sentence);
  if (good && !isNegated(sentence, good.index) && !hasChance(k, claim, sideNear(sentence, good.index), 50)) return 'chances';
  if (BOTH_SIDES_RE.test(sentence) && chances.length > 0 && !chancesFor(k, claim).some(inBand)) return 'balance';
  return null;
}
