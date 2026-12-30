/**
 * Claim guard for model text.
 *
 * The model writes good sentences and, now and then, a false one. Many of its claims can be
 * checked on the board: who is up a pawn, whether a move forks, whether a mate exists. This
 * module drops each sentence that the position and the engine lines contradict, and keeps every
 * claim that it cannot check. It changes or adds words in three cases:
 * - an engine fact replaces a dropped opening sentence, reply or evaluation, and names the best
 *   move at the end when no sentence is left that does;
 * - words that say too much, or a reason that explains nothing, are taken away or made weaker: "White must
 *   play Nf3" becomes "White should play Nf3" when there are other legal moves (claimRewrites.ts);
 * - "Nc6 plus" becomes "Nc6+".
 *
 * claimPosition.ts reads the position and the engine lines. claimMoves.ts, claimMaterial.ts and
 * claimChances.ts answer questions about them. claimMoveChecks.ts, claimBoardChecks.ts,
 * claimStructureChecks.ts, claimChanceChecks.ts, claimDetailChecks.ts and claimReasonChecks.ts hold the checks, and
 * claimChecks.ts runs them. claimPatterns.ts holds the wording, claimWords.ts and claimBoard.ts the small helpers.
 */

import { plain } from './claimBoard.js';
import { findContradiction } from './claimChecks.js';
import {
  BEST_MOVE_IS_RE,
  CENTER_TAIL_RE,
  DEPENDENT_RE,
  NAMED_MOVE_RE,
  OPENS_WITH_MOVE_RE,
  REPLIES_RE,
  SAME_MOVE_RE,
  SENTENCE_RE,
  SUBJECT_MOVE_RE,
} from './claimPatterns.js';
import { type ClaimContext, type Reason, readPosition } from './claimPosition.js';
import { createRewriter } from './claimRewrites.js';
import { namesMove } from './claimWords.js';

export type { ClaimContext };

export interface GuardResult {
  text: string;
  dropped: string[];
  /** Why each dropped sentence went. `context` means that it leaned on a dropped sentence. */
  reasons: (Reason | 'context')[];
}

export interface ClaimGuard {
  /** Check the finished sentences of a text. Set `final` when no more text will come. */
  check(text: string, final: boolean): GuardResult;
}

export function createClaimGuard(ctx: ClaimContext): ClaimGuard | null {
  const position = readPosition(ctx);
  if (!position) return null;
  const { after, bestSan, lineMoves, moveSan, isLostAnyway, mover, replyFact, replySan, wasBad } = position;

  const rewrite = createRewriter(position);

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
    const lead = isLostAnyway
      ? `${moveSan} changes little: ${mover === 'white' ? 'White' : 'Black'} was already losing.`
      : wasBad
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
    const isAboutPlayed = last === null && named.length === 0 && moveSan !== null && OPENS_WITH_MOVE_RE.test(sentence);
    const same = isAboutPlayed ? plain(moveSan) : SAME_MOVE_RE.test(sentence) ? last : undefined;
    const topic = same !== undefined && !isSubject ? same : isSubject || named.length === 1 ? (named[0] ?? null) : null;
    const known = topic !== null && lineMoves.has(topic) ? topic : null;
    const announced = plain(BEST_MOVE_IS_RE.exec(sentence)?.[1] ?? '');
    if (named.length === 1 && named[0] === announced && lineMoves.has(announced)) return { topic: known, next: announced };
    return { topic: known, next: named.every((san) => san === known) ? known : null };
  };

  /** "The best move is Nh6 to challenge the center": only the end is false. Return the rest, or null. */
  const withoutFalseEnd = (sentence: string, previous: string, topic: string | null, reason: Reason | null): string | null => {
    if (reason !== 'center' || !CENTER_TAIL_RE.test(sentence)) return null;
    const rest = sentence.replace(CENTER_TAIL_RE, '.');
    // Not "misses the chance to fight for the center"
    const last = [...rest.matchAll(NAMED_MOVE_RE)].pop();
    const isWhole = last !== undefined && /^[+#]?\.$/.test(rest.slice(last.index + last[0].length));
    return isWhole && !reasonFor(rest, previous, topic) ? rest : null;
  };

  return {
    check(text, final) {
      const dropped: string[] = [];
      const reasons: GuardResult['reasons'] = [];
      let isLead = true;
      const paragraphs: string[] = [];
      const parts = text.split(/\n{2,}/);
      parts.forEach((part, partIndex) => {
        const kept: string[] = [];
        let previousDropped = false;
        let last: string | null = null;
        const sentences = part.match(SENTENCE_RE) ?? [];
        sentences.forEach((raw, i) => {
          let sentence = raw.trim();
          if (!sentence) return;
          // The last sentence of a live stream can still change
          const isOpen = !final && partIndex === parts.length - 1 && i === sentences.length - 1;
          if (isOpen) return;
          const { topic, next } = topicOf(sentence, last);
          last = next;
          const previous = sentences[i - 1]?.trim() ?? '';
          let reason = reasonFor(sentence, previous, topic);
          const rest = withoutFalseEnd(sentence, previous, topic, reason);
          if (rest) [sentence, reason] = [rest, null];
          if (reason || (previousDropped && DEPENDENT_RE.test(sentence))) {
            dropped.push(sentence);
            reasons.push(reason ?? 'context');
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
            kept.push(ctx.facts.includes(sentence) ? sentence : rewrite(sentence, previous, topic));
          }
          isLead = false;
        });
        // The model can still name the best move itself, after a false opening sentence
        if (!moveSan && dropped.length > 0 && kept[0] === engineLead() && partIndex === 0) {
          if (kept.slice(1).some((t) => namesMove(t, bestSan)) && !DEPENDENT_RE.test(kept[1])) kept.shift();
        }
        // The model tells the reply itself after all
        if (replyFact && kept[0]?.endsWith(` ${replyFact}`) && kept[1] && REPLIES_RE.test(kept[1]) && namesMove(kept[1], replySan)) {
          kept[0] = kept[0].slice(0, -replyFact.length - 1);
        }
        if (kept.length > 0) paragraphs.push(kept.join(' '));
      });
      let out = paragraphs.join('\n\n');
      if (final && dropped.length > 0 && wasBad && bestSan && bestSan !== moveSan && !namesMove(out, bestSan)) {
        out += ` The best move is ${bestSan}.`;
      }
      return { text: out, dropped, reasons };
    },
  };
}
