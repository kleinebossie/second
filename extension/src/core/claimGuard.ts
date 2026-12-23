/**
 * Claim guard for model text.
 *
 * The model writes good sentences and, now and then, a false one. Many of its claims can be
 * checked on the board: who is up a pawn, whether a move forks, whether a mate exists. This
 * module drops each sentence that the position and the engine lines contradict, and keeps every
 * claim that it cannot check. It changes or adds words in three cases:
 * - an engine fact replaces a dropped opening sentence, reply or evaluation, and names the best
 *   move at the end when no sentence is left that does;
 * - "White must play Nf3" becomes "White should play Nf3" for a best reply that is not the only legal move;
 * - "Nc6 plus" becomes "Nc6+".
 *
 * claimPosition.ts reads the position and the engine lines. claimMoves.ts, claimMaterial.ts and
 * claimChances.ts answer questions about them. claimMoveChecks.ts, claimBoardChecks.ts,
 * claimStructureChecks.ts and claimChanceChecks.ts hold the checks, and claimChecks.ts runs them. claimPatterns.ts holds the
 * wording, claimWords.ts and claimBoard.ts the small helpers.
 */

import { parseSan } from 'chessops/san';
import { plain } from './claimBoard.js';
import { findContradiction } from './claimChecks.js';
import {
  DEPENDENT_RE,
  MUST_PLAY_RE,
  NAMED_MOVE_RE,
  SAME_MOVE_RE,
  SENTENCE_RE,
  SPELLED_CHECK_RE,
  SUBJECT_MOVE_RE,
} from './claimPatterns.js';
import { type ClaimContext, type Reason, readPosition } from './claimPosition.js';
import { namesMove } from './claimWords.js';

export type { ClaimContext };

export interface GuardResult {
  text: string;
  dropped: string[];
}

export interface ClaimGuard {
  /** Check the finished sentences of a text. Set `final` when no more text will come. */
  check(text: string, final: boolean): GuardResult;
}

export function createClaimGuard(ctx: ClaimContext): ClaimGuard | null {
  const position = readPosition(ctx);
  if (!position) return null;
  const { after, bestSan, lineMoves, moveSan, positions, replyFact, replySan, wasBad } = position;

  const givesCheck = (san: string): boolean =>
    positions.some((p) => {
      const m = parseSan(p, san);
      if (!m) return false;
      const next = p.clone();
      next.play(m);
      return next.isCheck();
    });
  const fixCheckSigns = (sentence: string): string =>
    sentence.replace(SPELLED_CHECK_RE, (all, san: string) => (givesCheck(san) ? `${san}+` : all));
  /** The best reply is a choice, unless it is the only legal move. */
  const hasChoice = [...after.allDests().values()].reduce((total, dests) => total + dests.size(), 0) > 1;
  const softenMust = (sentence: string): string =>
    sentence.replace(MUST_PLAY_RE, (all, who: string, san: string) =>
      hasChoice && replySan && plain(san).replace(/^K?(?=[a-h][1-8]$)/, /king/i.test(who) ? 'K' : '$&') === replySan ? `${who} should` : all
    );


  /** Reasons that mean the sentence was wrong about who is better. */
  const OUTLOOK_REASONS = new Set<Reason>(['who is better', 'balance', 'advantage', 'win', 'chances', 'draw']);
  /** Who really stands better after the move that the false sentence was about. */
  const standingFact = (sentence: string, topic: string | null): string => {
    const isBest = Boolean(bestSan && bestSan !== moveSan && (namesMove(sentence, bestSan) || topic === plain(bestSan)));
    if (isBest && namesMove(sentence, moveSan)) return '';
    const san = isBest ? bestSan : moveSan;
    const isStanding = /\b(?:is|would be) (?:winning|clearly better|slightly better|about equal)\.$/;
    return ctx.facts.find((f) => san && f.startsWith(`After ${san}, `) && isStanding.test(f)) ?? '';
  };

  /** Plain engine facts, used when the opening sentence of the model was false. */
  function engineLead(): string {
    if (!moveSan) return bestSan ? `The best move here is ${bestSan}.` : '';
    if (after.isCheckmate()) return `${moveSan} is checkmate.`;
    if (after.isStalemate()) return `${moveSan} is stalemate, so the game is a draw.`;
    if (!ctx.verdict) return replyFact;
    const lead = wasBad
      ? `${moveSan} is ${/^[AEIOU]/.test(ctx.verdict!) ? 'an' : 'a'} ${ctx.verdict!.toLowerCase()}.`
      : ctx.verdict === 'Best' || ctx.verdict === 'Only move'
        ? `${moveSan} is the best move here.`
        : `${moveSan} is a good move.`;
    return replyFact ? `${lead} ${replyFact}` : lead;
  }

  const verdicts = new Map<string, Reason | null>();
  const reasonFor = (sentence: string, previous: string, topic: string | null): Reason | null => {
    const key = `${topic}\n${previous}\n${sentence}`;
    let reason = verdicts.get(key);
    if (reason === undefined) {
      reason = findContradiction(position, sentence, previous, topic);
      verdicts.set(key, reason);
    }
    return reason;
  };

  /** The engine move that a sentence is about, and the one that "this move" means in the next sentence. */
  const topicOf = (sentence: string, last: string | null): { topic: string | null; next: string | null } => {
    const named = [...new Set([...sentence.matchAll(NAMED_MOVE_RE)].map((m) => m[0]))];
    const isSubject = SUBJECT_MOVE_RE.test(sentence);
    const topic = SAME_MOVE_RE.test(sentence) && !isSubject ? last : isSubject || named.length === 1 ? (named[0] ?? null) : null;
    const known = topic !== null && lineMoves.has(topic) ? topic : null;
    return { topic: known, next: named.every((san) => san === known) ? known : null };
  };

  return {
    check(text, final) {
      const dropped: string[] = [];
      let isLead = true;
      const paragraphs: string[] = [];
      const parts = text.split(/\n{2,}/);
      parts.forEach((part, partIndex) => {
        const kept: string[] = [];
        let previousDropped = false;
        let last: string | null = null;
        const sentences = part.match(SENTENCE_RE) ?? [];
        sentences.forEach((raw, i) => {
          const sentence = raw.trim();
          if (!sentence) return;
          // The last sentence of a live stream can still change
          const isOpen = !final && partIndex === parts.length - 1 && i === sentences.length - 1;
          if (isOpen) return;
          const { topic, next } = topicOf(sentence, last);
          last = next;
          const reason = reasonFor(sentence, sentences[i - 1]?.trim() ?? '', topic);
          if (reason || (previousDropped && DEPENDENT_RE.test(sentence))) {
            dropped.push(sentence);
            const lead = isLead ? engineLead() : '';
            // Do not lose the refutation together with a false remark about it
            const isReplyLost = replySan && namesMove(sentence, replySan) && ![...paragraphs, ...kept].some((t) => namesMove(t, replySan));
            const standing = reason && OUTLOOK_REASONS.has(reason) ? standingFact(sentence, topic) : '';
            const isStandingKnown = [...paragraphs, ...kept].some((t) => t.includes(standing));
            const substitute = lead || (isReplyLost ? replyFact : isStandingKnown ? '' : standing);
            if (substitute) kept.push(substitute);
            // "This capture" still has a move to point at when the replacement ends with it
            const pointsAt = [...substitute.matchAll(NAMED_MOVE_RE)].pop()?.[0];
            previousDropped = !(pointsAt && last === pointsAt);
          } else {
            previousDropped = false;
            kept.push(softenMust(fixCheckSigns(sentence)));
          }
          isLead = false;
        });
        // The model can still name the best move itself, after a false opening sentence
        if (!moveSan && dropped.length > 0 && kept[0] === engineLead() && partIndex === 0) {
          if (kept.slice(1).some((t) => namesMove(t, bestSan)) && !DEPENDENT_RE.test(kept[1])) kept.shift();
        }
        if (kept.length > 0) paragraphs.push(kept.join(' '));
      });
      let out = paragraphs.join('\n\n');
      if (final && dropped.length > 0 && wasBad && bestSan && bestSan !== moveSan && !namesMove(out, bestSan)) {
        out += ` The best move is ${bestSan}.`;
      }
      return { text: out, dropped };
    },
  };
}
