/** Puts the sentences of the language model into an explanation, after the check on false claims. */

import type { ClaimGuard } from './claimGuard.js';
import { DEPENDENT_RE, SENTENCE_RE } from './claimPatterns.js';
import type { CodeText } from './openingSentence.js';

/**
 * Mean natural logarithm of the token probabilities, so about 82% per token. A model that makes something up hesitates
 * between words. Without the sentences below this, half of the texts with a false claim are gone.
 */
const MIN_LOG_PROB = -0.2;
const MAX_EXTRA = { short: 1, long: 3 };
const ENDS_RE = /[.!?]["')]?$/;
/** What the sentences from code tell already. */
const REPEATS_RE =
  /\b(?:winning|better|equal|advantage|ahead|losing|lost|strong|remains?|chances|solid|best (?:move|choice)|only (?:good|correct)|good (?:move|choice|option))\b/i;

export interface ExplanationDraft {
  /** Adds what the model wrote. `logProb` tells how sure it was. */
  add(token: string, logProb?: number): void;
  isEmpty(): boolean;
  /** The checked text so far, or the final one. */
  read(isComplete: boolean): string;
  /** There is enough text, so the model can stop. */
  isFull(): boolean;
}

/** The model stops at a token limit. Leave out a last sentence that it could not finish, when there is a finished one before it. */
export function trimUnfinishedSentence(text: string): string {
  if (/[.!?…+#]["'”’)\]*]*$/.test(text)) return text;
  const sentences = text.match(SENTENCE_RE) ?? [];
  if (sentences.length < 2) return text;
  return text.slice(0, text.lastIndexOf(sentences[sentences.length - 1])).trim();
}

/** The model writes the whole text. */
export function createModelDraft(guard: ClaimGuard): ExplanationDraft {
  let received = '';
  return {
    add(token) {
      received += token;
    },
    isEmpty: () => received === '',
    read: (isComplete) => guard.check(isComplete ? trimUnfinishedSentence(received.trim()) : received, isComplete).text,
    isFull: () => false,
  };
}

/** Code writes the text, and the model adds a few sentences that say something new and that it is sure about. */
export function createExtendedDraft(options: { code: CodeText; bestSan: string | null; detail: 'short' | 'long'; guard: ClaimGuard }): ExplanationDraft {
  const { bestSan, code, detail, guard } = options;
  const max = MAX_EXTRA[detail];
  const tokens: { start: number; end: number; logProb: number }[] = [];
  let received = '';

  const isSure = (start: number, end: number): boolean => {
    const inside = tokens.filter((token) => token.end > start && token.start < end);
    const sum = inside.reduce((total, token) => total + token.logProb, 0);
    return inside.length === 0 || sum / inside.length > MIN_LOG_PROB;
  };
  const isNew = (sentence: string): boolean => !REPEATS_RE.test(sentence) && !(bestSan && sentence.includes(bestSan));

  const extras = (isComplete: boolean): string[] => {
    const all = [...received.matchAll(SENTENCE_RE)];
    const kept: string[] = [];
    for (const [i, { 0: sentence, index }] of all.entries()) {
      if (kept.length >= max) break;
      const isOpen = !isComplete && i === all.length - 1;
      // "This move" points at a sentence that can be gone
      const isLoose = i > 0 && DEPENDENT_RE.test(sentence);
      if (isOpen || isLoose || !ENDS_RE.test(sentence) || !isNew(sentence) || !isSure(index, index + sentence.length)) continue;
      const checked = guard.check(`${code.opening} ${sentence}`, true);
      if (checked.dropped.length === 0) kept.push(checked.text.slice(code.opening.length).trim());
    }
    return kept;
  };

  return {
    add(token, logProb) {
      if (logProb !== undefined) tokens.push({ start: received.length, end: received.length + token.length, logProb });
      received += token;
    },
    isEmpty: () => received === '',
    read: (isComplete) => [code.opening, ...extras(isComplete), code.closing].filter(Boolean).join(' '),
    isFull: () => extras(false).length >= max,
  };
}
