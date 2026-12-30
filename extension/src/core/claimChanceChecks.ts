/** Checks of material and of who stands better. Each one returns why the sentence is false, or null. */

import type { Color } from 'chessops/types';
import { opposite } from 'chessops/util';
import { balance, capturedRole, type Line, plain } from './claimBoard.js';
import { chanceOf, chancesAt, chancesFor, hasChance, inBand, sideOfClaim } from './claimChances.js';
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
  EMPTY_PRAISE_RE,
  EQUAL_MATERIAL_RE,
  EDGE_OWNER_RE,
  EQUALIZE_RE,
  EXTRA_RE,
  FAVORS_RE,
  NO_SHIFT_RE,
  SHIFTS_TO_RE,
  FIGHTS_RE,
  GOOD_CHANCES_RE,
  HAD_WIN_RE,
  HARD_FOR_RE,
  HELPS_SIDE_RE,
  HOLDS_MATERIAL_RE,
  HOPE_RE,
  HYPOTHETICAL_RE,
  KEEPS_ADVANTAGE_RE,
  KEEPS_BETTER_RE,
  LETS_EQUALIZE_RE,
  LOSER_RE,
  LOSES_ADVANTAGE_RE,
  LOSES_RE,
  MANAGEABLE_RE,
  MORE_BALANCED_RE,
  MUCH_BETTER_RE,
  NAMED_MOVE_RE,
  NEARLY_BALANCED_RE,
  OTHER_ADVANTAGE_RE,
  OTHER_OPTION_RE,
  POSITION_FOR_RE,
  PRAISE_FOR_RE,
  PRAISE_RE,
  QUEEN_TRADE_RE,
  SHIFT_RE,
  SHIFT_SIDE_RE,
  SLIGHT_ADVANTAGE_RE,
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

/** A game with a lower win chance than this is lost for that side. */
const LOST_CHANCE = 10;

/** A move that costs less than this does not hurt the win chances "significantly". */
const BIG_DROP = 6;
/** About 0.1 pawns away from an equal position. */
const LEVEL = 1;
/** From this win chance on, an advantage is neither slight nor gone. */
const STILL_WINNING = 85;

/** The lowest win chance that supports such words. */
const ADVANTAGE_MIN_CHANCE = { winning: 62, other: 58 };

/** "Black is up a rook and a pawn", when the facts say so. */
const isKnownBalance = (k: ClaimPosition, sentence: string): boolean =>
  k.facts.some((f) => {
    const known = /^(?:White|Black) is up (?:an? |the |two |three ).+?(?=(?: in material)?\.$)/.exec(f)?.[0];
    return known !== undefined && sentence.includes(known);
  });

/** "The king is safe behind three pawns": no pawns are missing. */
const isShelter = (sentence: string, claim: string): boolean =>
  /^behind pawns$/i.test(claim) || (/^behind (?:two|three) pawns$/i.test(claim) && /\bking\b/i.test(sentence));

/** Who has "the extra material": the sentence can name that side after it, or only the one that suffers. */
function ownerOfExtra(k: ClaimPosition, claim: Claim, end: number): Color | null {
  const rest = claim.sentence.slice(end);
  const helped = HELPS_SIDE_RE.exec(rest)?.[1].toLowerCase() as Color | undefined;
  if (helped) return helped;
  const harmed = HARD_FOR_RE.exec(rest)?.[1].toLowerCase() as Color | undefined;
  if (harmed) return opposite(harmed);
  // "White has more space, but the extra rook outweighs this"
  return /\b(?:but|from|as|yet) $/i.test(claim.sentence.slice(0, end).replace(/the [\w ]*$/i, '')) ? null : sideOfClaim(k, claim, end);
}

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
    if (!(sides.includes(mover) && /\bavoids losing\b/.test(factText)) && !sides.some((side) => losesMaterial(k, side, /pawn|material/i.test(loses[0]) ? 1 : 2))) return 'loss';
  }

  const trade = QUEEN_TRADE_RE.exec(sentence);
  const isWish = HYPOTHETICAL_RE.test(sentence) || TRADE_OPTION_RE.test(sentence);
  if (trade && !isWish && !isNegated(sentence, trade.index) && !isPlanned(sentence, trade.index)) {
    // Losing the queen for a knight ends without queens too, but it is no trade
    const takesQueen = (l: Line, i: number) => Boolean(l.moves[i]) && capturedRole(l.all[i], l.moves[i]) === 'queen';
    const traded = [played, best].some(
      (l) =>
        l.quiet.some((p) => p.board.queen.isEmpty() && Math.abs(balance(p, mover) - balance(before, mover)) < 3) ||
        l.moves.some((m, i) => takesQueen(l, i) && takesQueen(l, i + 1) && l.moves[i + 1].to === m.to)
    );
    if (!traded) return 'queen trade';
  }
  for (const m of sentence.matchAll(UP_RE)) {
    const sign = /up|ahead/i.test(m[1]) ? 1 : -1;
    if (isNegated(sentence, m.index) || isKnownBalance(k, sentence) || isShelter(sentence, m[0])) continue;
    if (!materialFits(k, sentence, sideNear(sentence, m.index), sign, m[2])) return 'material';
  }
  for (const m of sentence.matchAll(AMOUNT_UP_RE)) {
    if (isNegated(sentence, m.index)) continue;
    if (!materialFits(k, sentence, sideNear(sentence, m.index), /up|ahead/i.test(m[2]) ? 1 : -1, m[1])) return 'material';
  }
  for (const m of sentence.matchAll(EXTRA_RE)) {
    if (isNegated(sentence, m.index)) continue;
    const lead = sentence.slice(0, m.index);
    // "takes the extra pawn", "fights against the extra pawn": it is one of the other side
    if (/\b(?:takes?|taking|captures?|capturing|targets?|targeting|attacks?|attacking|against) $/i.test(lead) && /^the /i.test(m[0])) continue;
    const amount = `${/\b(?:two|three)\b/i.exec(m[0])?.[0] ?? ''} ${m[1]}`.trim();
    if (/\b(?:wins?|winning|gains?|gaining) $/i.test(lead) && gainsMaterial(k, undefined, null, amount === 'pawn' ? 1 : 2)) continue;
    const owner = /\b(white|black)'s $/i.exec(lead)?.[1].toLowerCase() as Color | undefined;
    const side = owner ?? (/^the /i.test(m[0]) ? ownerOfExtra(k, claim, m.index + m[0].length) : sideOfClaim(k, claim, m.index));
    // A knight for two pawns wins "a pawn" in the facts
    if (amount === 'pawn' && side !== opposite(mover) && /\bwins a pawn\b/.test(factText)) continue;
    if (!materialFits(k, sentence, side, 1, amount, /pawn/.test(amount))) return 'material';
  }
  const holds = HOLDS_MATERIAL_RE.exec(sentence);
  if (holds && !/\bno\b/i.test(holds[0]) && !isNegated(sentence, holds.index)) {
    const side = sideOfClaim(k, claim, holds.index + holds[0].length);
    if (!materialFits(k, sentence, side, 1, 'material')) return 'material';
  }
  const evens = /\bequali[sz](?:e|es|ing) (?:the )?material\b/i.exec(sentence);
  if (evens && !isNegated(sentence, evens.index) && ![...played.quiet, ...best.quiet, ...k.settled].some((p) => balance(p, 'white') === 0)) return 'material';
  const equal = EQUAL_MATERIAL_RE.exec(sentence);
  if (equal && !isNegated(sentence, equal.index) && !settledFor(k, sentence).some((p) => balance(p, 'white') === 0)) {
    return 'material';
  }
  return null;
}

/** A sentence that names another move can be the one that "this is a mistake" goes on about. */
const otherMoveIn = (k: ClaimPosition, sentence: string): boolean =>
  [...sentence.matchAll(NAMED_MOVE_RE)].some(([san]) => san !== plain(k.moveSan ?? ''));

/** Empty praise is no reason to drop the sentence: it only gets other words. */
const isPraised = ({ bestSan, moveSan }: ClaimPosition, sentence: string): boolean =>
  PRAISE_RE.test(sentence) && !EMPTY_PRAISE_RE.test(sentence) && !PRAISE_FOR_RE.test(sentence) && (namesMove(sentence, moveSan) || THIS_VERDICT_RE.test(sentence)) && !namesMove(sentence, bestSan);

/** How good the played move is called. */
export function checkVerdict(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence, previous, topic } = claim;
  const { before, bestSan, isGoodVerdict, missedMate, moveSan, verdict, wasBad } = k;
  const claimed = CLAIMED_VERDICT_RE.exec(sentence);
  if (claimed && moveSan && plain(claimed[1]) === plain(moveSan)) {
    const saysBad = /blunder|mistake|inaccuracy|bad|terrible|poor|weak|awful|horrible|losing/i.test(claimed[2]);
    const isBad = verdict === 'Blunder' || verdict === 'Mistake' || missedMate;
    if (saysBad ? isGoodVerdict : isBad || (wasBad && CLAIMS_BEST_RE.test(sentence))) return 'verdict';
  }
  // The verdict only says that a lost position did not get much worse
  if (k.isLostAnyway && isPraised(k, sentence)) return 'verdict';
  const isPlayed = !topic || topic.from === before;
  if (isGoodVerdict && isPlayed && THIS_IS_BAD_RE.test(sentence) && !otherMoveIn(k, previous)) return 'verdict';
  const praised = THIS_VERDICT_RE.exec(sentence);
  if (praised && moveSan && wasBad && !namesMove(`${previous} ${sentence}`, bestSan)) {
    if (verdict !== 'Inaccuracy' || missedMate || CLAIMS_BEST_RE.test(sentence)) return 'verdict';
  }
  return null;
}

/** Return true when "balanced" fits, for as far as the sentence means it. */
function isBalanced(k: ClaimPosition, claim: Claim, index: number): boolean {
  const { chanceAfter, chanceBest } = k;
  const own = chancesAt(k, claim, index);
  if (own.some(inBand)) return true;
  const owner = EDGE_OWNER_RE.exec(claim.sentence);
  const isOwn = !owner || hasChance(k, claim, owner.slice(1).find(Boolean)!.toLowerCase() as Color, 50);
  if (isOwn && NEARLY_BALANCED_RE.test(claim.sentence) && own.some((c) => c >= 37 && c <= 63)) return true;
  if (!MORE_BALANCED_RE.test(claim.sentence) || chanceBest === undefined || chanceAfter === undefined) return false;
  return Math.abs(chanceBest - 50) < Math.min(20, Math.abs(chanceAfter - 50));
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
  const keeps = KEEPS_BETTER_RE.exec(sentence);
  // With the verb, so that "avoids losing material and keeps" is not negated
  if (keeps && !isNegated(sentence, keeps.index + keeps[0].indexOf(' ')) && !HYPOTHETICAL_RE.test(sentence) && !isAboutUnknownMove(k, sentence)) {
    const side = keeps[1].toLowerCase() as Color;
    const word = keeps[2].toLowerCase();
    const min = /\bslightly\b/i.test(keeps[0]) ? SLIGHT_MIN_CHANCE : word === 'better' || word === 'worse' ? BETTER_MIN_CHANCE : ADVANTAGE_MIN_CHANCE.winning;
    if (!hasChance(k, claim, word === 'better' || word === 'winning' ? side : opposite(side), min, keeps.index)) return 'who is better';
  }
  const ahead = AHEAD_RE.exec(sentence);
  if (ahead && !isNegated(sentence, ahead.index + ahead[0].indexOf(' '))) {
    const side = (ahead[1] ?? ahead[2]).toLowerCase() as Color;
    if (!hasChance(k, claim, side, 50) && !materialFits(k, sentence, side, 1, 'material')) return 'who is better';
  }
  const balanced = BALANCED_RE.exec(sentence);
  if (balanced && !isAboutUnknownMove(k, sentence) && !isNegated(sentence, balanced.index) && !isBalanced(k, claim, balanced.index)) return 'balance';
  const drawn = DRAWN_RE.exec(sentence);
  if (drawn && !isNegated(sentence, drawn.index) && chances.length > 0 && !chances.some((c) => c >= 40 && c <= 60)) return 'draw';
  return null;
}

/** "Other moves like Qe8 let White win": no engine line shows those, unless it is the played or the best move. */
const isAboutUnknownMove = (k: ClaimPosition, sentence: string): boolean =>
  OTHER_OPTION_RE.test(sentence) && /[a-h][1-8]/.test(sentence) && !namesMove(sentence, k.moveSan) && !namesMove(sentence, k.bestSan);

/** Advantages, and wins that a move is said to secure. */
export function checkAdvantage(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  const { chances } = k;
  if (isAboutUnknownMove(k, sentence)) return null;
  const keeps = KEEPS_ADVANTAGE_RE.exec(sentence);
  if (keeps && !isNegated(sentence, keeps.index) && !OTHER_ADVANTAGE_RE.test(sentence.slice(0, keeps.index))) {
    const min = /\b(?:small|slight)\b/i.test(keeps[0]) ? SLIGHT_MIN_CHANCE : BETTER_MIN_CHANCE;
    const owner = /\b(white|black)'s\b/i.exec(keeps[0])?.[1].toLowerCase() as Color | undefined;
    if (!hasChance(k, claim, owner ?? sideOfClaim(k, claim, keeps.index + keeps[0].length), min)) return 'advantage';
  }
  const advantage = ADVANTAGE_RE.exec(sentence);
  const strength = advantage?.[1] ?? advantage?.[2];
  if (advantage && !isNegated(sentence, advantage.index) && chances.length > 0 && (strength || !OTHER_ADVANTAGE_RE.test(sentence))) {
    const min = /winning|decisive/i.test(strength ?? '') ? ADVANTAGE_MIN_CHANCE.winning : ADVANTAGE_MIN_CHANCE.other;
    if (!hasChance(k, claim, sideOfClaim(k, claim, advantage.index), min, advantage.index)) return 'advantage';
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
  const { chanceAfter, chanceBest, chances, mover, wasBad } = k;
  const equalizes = EQUALIZE_RE.exec(sentence);
  const lets = LETS_EQUALIZE_RE.exec(sentence);
  const isAboutOpponent = lets?.[1].toLowerCase() === opposite(mover);
  // "allows Black to equalize and take control"
  const isMore = isAboutOpponent && /\bequali[sz]e (?:and|or) (?:even )?(?:gain|get|take|seize)\b/i.test(sentence);
  if (isMore && chanceBest !== undefined && chanceAfter !== undefined) return chanceBest > 50 && chanceAfter < 50 ? null : 'balance';
  const isDeniedByRather = equalizes && /\brather than\b[^,.]*$/i.test(sentence.slice(0, equalizes.index));
  if (equalizes && !isDeniedByRather && !isNegated(sentence, equalizes.index) && !chancesFor(k, claim).some((c) => c >= 35 && c <= 65)) return 'balance';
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
  const manageable = MANAGEABLE_RE.exec(sentence);
  // The sentence that gives the reason for the move is worth more than this word costs
  const isReworded = k.isLostAnyway && namesMove(sentence, k.moveSan);
  if (manageable && !isReworded && !/^the move\b/i.test(sentence) && !isNegated(sentence, manageable.index) && chancesFor(k, claim).every((c) => Math.min(c, 100 - c) < LOST_CHANCE)) return 'chances';
  const lost = LOSES_ADVANTAGE_RE.exec(sentence);
  if (lost && lost[1].toLowerCase() === mover && !isNegated(sentence, lost.index) && !HYPOTHETICAL_RE.test(sentence) && chanceBest !== undefined) {
    // It had none to lose, or it still has nearly all of it
    if (chanceBest < 52 || (chanceAfter !== undefined && chanceAfter > STILL_WINNING && chanceBest - chanceAfter < BIG_DROP)) return 'advantage';
  }
  const slight = SLIGHT_ADVANTAGE_RE.exec(sentence);
  if (slight && !isNegated(sentence, slight.index) && !isAboutUnknownMove(k, sentence)) {
    // "turns a slight advantage into a winning one": before the move counts too
    if (chances.length > 0 && chances.every((c) => Math.max(c, 100 - c) > STILL_WINNING)) return 'advantage';
    // Nobody is better at 0.0
    if (chances.length > 0 && chances.every((c) => Math.abs(c - 50) < LEVEL)) return 'advantage';
  }
  const drop = BIG_DROP_RE.exec(sentence);
  if (drop && chanceBest !== undefined && chanceAfter !== undefined && chanceBest - chanceAfter < BIG_DROP) return 'chances';
  if (chanceBest === undefined || chanceAfter === undefined) return null;
  const shift = SHIFT_RE.exec(sentence);
  if (shift) {
    const [first, second] = [...sentence.slice(shift.index).matchAll(/\bfor (white|black)\b|\b(white|black) (?=wins?\b)/gi)].map((m) => (m[1] ?? m[2]).toLowerCase() as Color);
    const named = SHIFT_SIDE_RE.exec(sentence.slice(0, shift.index))?.[1].toLowerCase() as Color | undefined;
    const side = first ?? named ?? mover;
    const fits = (word: string, c: number) =>
      /^w/i.test(word) ? c >= BETTER_MIN_CHANCE : /^l/i.test(word) ? c <= 100 - BETTER_MIN_CHANCE : c >= 35 && c <= 65;
    if (!fits(shift[1], chanceOf(k, side, chanceBest)!) || !fits(shift[2], chanceOf(k, second ?? side, chanceAfter)!)) return 'win';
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
  const shifts = SHIFTS_TO_RE.exec(sentence);
  if (shifts && !isNegated(sentence, shifts.index) && !NO_SHIFT_RE.test(sentence) && !HYPOTHETICAL_RE.test(sentence) && !namesMove(sentence, k.bestSan) && claim.line !== 'best') {
    // A mistake helps the other side
    if ((k.wasBad && sideIn(shifts) === mover) || !hasChance(k, claim, sideIn(shifts), 48)) return 'who is better';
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
