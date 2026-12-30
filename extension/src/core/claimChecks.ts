/** Decides whether the position contradicts a sentence. */

import { type LineMove, plain, readSan } from './claimBoard.js';
import { checkFiles, checkKings, checkMotifs, checkPieces, checkRooks } from './claimBoardChecks.js';
import {
  checkAdvantage,
  checkChanges,
  checkMaterial,
  checkOutlook,
  checkStanding,
  checkVerdict,
} from './claimChanceChecks.js';
import { checkDetails } from './claimDetailChecks.js';
import { checkCaptures, checkEvenTrade, checkNamedMove, checkSides, checkThreats, checkWinnings } from './claimMoveChecks.js';
import { followNamed } from './claimMoves.js';
import { AFTER_MOVE_RE, SAME_MOVE_RE, SIDE_NAME_RE } from './claimPatterns.js';
import type { Claim, ClaimPosition, Reason } from './claimPosition.js';
import { checkReasons } from './claimReasonChecks.js';
import { checkArmies, checkCastled, checkPawns, checkPlaces, checkRetakes } from './claimStructureChecks.js';
import { namesMove } from './claimWords.js';

/** The line move behind a SAN. When both sides play it, the side that the text names decides. */
function findTopic(k: ClaimPosition, san: string, text: string): LineMove | undefined {
  const first = k.lineMoves.get(san);
  const second = k.namesakes.get(san);
  if (!second) return first;
  const side = [...text.slice(0, text.lastIndexOf(san)).matchAll(SIDE_NAME_RE)].pop()?.[1].toLowerCase();
  return [first, second].find((m) => m?.from.turn === side);
}

/** Find what a sentence is about. `topicSan` is the engine move that it goes on about. */
function readClaim(k: ClaimPosition, sentence: string, previous: string, topicSan: string | null): Claim {
  const { before, best, bestSan, moveSan } = k;
  const topic = topicSan ? findTopic(k, topicSan, `${previous} ${sentence}`) : undefined;
  let line: Claim['line'] = null;
  if (topic && moveSan && bestSan && bestSan !== moveSan && SAME_MOVE_RE.test(sentence)) {
    const isBest = topic.from === before ? topicSan === plain(bestSan) : best.all.includes(topic.from);
    line = isBest ? 'best' : 'played';
  }
  return { sentence, previous, topicSan: topic ? topicSan : null, topic, named: followNamed(k, sentence), line };
}

/** "If White plays Ka5 instead, Black wins": the engine lines say nothing about a third move. */
function isAboutOtherMove(k: ClaimPosition, sentence: string): boolean {
  if (namesMove(sentence, k.moveSan) || namesMove(sentence, k.bestSan)) return false;
  if (/^if\b|\bany other move\b/i.test(sentence)) return true;
  const other = AFTER_MOVE_RE.exec(sentence)?.[1];
  return other !== undefined && !k.lineMoves.has(plain(other)) && readSan(k.before, plain(other)) !== undefined;
}

const BOARD_CHECKS = [
  checkMotifs,
  checkNamedMove,
  checkSides,
  checkCaptures,
  checkEvenTrade,
  checkWinnings,
  checkThreats,
  checkKings,
  checkRooks,
  checkPieces,
  checkFiles,
  checkPlaces,
  checkCastled,
  checkRetakes,
  checkPawns,
  checkArmies,
  checkMaterial,
  checkDetails,
  checkReasons,
];

const CHANCE_CHECKS = [checkVerdict, checkStanding, checkAdvantage, checkChanges, checkOutlook];

/** Return the reason why a sentence is false, or null when nothing contradicts it. */
export function findContradiction(
  k: ClaimPosition,
  sentence: string,
  previous: string,
  topicSan: string | null
): Reason | null {
  if (k.facts.includes(sentence)) return null;
  // After stalemate, only advice about the best move can still speak of winning
  if (k.after.isStalemate() && namesMove(sentence, k.bestSan)) return null;
  const claim = readClaim(k, sentence, previous, topicSan);
  const checks = isAboutOtherMove(k, sentence) ? BOARD_CHECKS : [...BOARD_CHECKS, ...CHANCE_CHECKS];
  for (const check of checks) {
    const reason = check(k, claim);
    if (reason) return reason;
  }
  return null;
}
