/** Lets the model put the text from code into natural words. Code proves every text before it is shown. */

import type { ModelRunner } from '../runtime/modelRunner.js';
import type { GenerationMetrics } from '../runtime/tokenStream.js';
import { checkCoachText } from '../core/coachCheck.js';
import { coachMessage, formatCoachPrompt, formatNotes } from '../core/coachNotes.js';
import { tidyCoachText } from '../core/coachTidy.js';
import type { CodeText } from '../core/openingSentence.js';
import { SYSTEM_MESSAGE } from '../../../core/ts/src/prompt.js';
import { type ExplanationRun, isCurrentRun, joinCodeText, type TextBasis } from './explanationRun.js';

/** A reader should not wait longer than this for nicer words. The text from code is ready before it. */
const COACH_LIMIT_MS = 5000;
const MAX_TOKENS = 100;
/** The second try needs other words than the first one. */
const RETRY_TEMPERATURE = 0.7;

export interface CoachText {
  text: string;
  prompt: string;
  metrics?: GenerationMetrics;
}

/** Null when the model is too slow, or when what it says does not match the notes. */
export async function writeCoachText(run: ExplanationRun, runner: ModelRunner, { facts, request, verdict }: TextBasis, code: CodeText): Promise<CoachText | null> {
  const { fenBefore, moveUci: uci, moveSan: san } = run.moveCtx;
  if (run.isPositionMode || !uci || !san || !verdict) return null;
  const input = {
    fenBefore,
    uci,
    san,
    side: fenBefore.split(' ')[1] === 'b' ? ('Black' as const) : ('White' as const),
    bestSan: /^Best move: (\S+)\.$/m.exec(request.userMessage ?? '')?.[1] ?? null,
    verdict: verdict.verdict,
    source: joinCodeText(code),
    facts,
  };
  const notes = formatNotes(input);
  if (!notes) return null;

  const prompt = formatCoachPrompt(notes);
  let isLate = false;
  const timer = setTimeout(() => {
    isLate = true;
    if (isCurrentRun(run)) runner.stop();
  }, COACH_LIMIT_MS);
  try {
    for (const temperature of [run.temperature, RETRY_TEMPERATURE]) {
      const result = await runner.generate(prompt, () => {}, { maxTokens: MAX_TOKENS, temperature, userMessage: coachMessage(notes), systemMessage: SYSTEM_MESSAGE });
      if (isLate || !isCurrentRun(run)) return null;
      const text = result.text.replace(/\s+/g, ' ').trim();
      if (!/[.!?]$/.test(text) || checkCoachText(input, text).length > 0) continue;
      const tidy = tidyCoachText(text);
      return { text: checkCoachText(input, tidy).length === 0 ? tidy : text, prompt, metrics: result.metrics };
    }
  } catch (err) {
    console.debug('No text from the model:', err);
  } finally {
    clearTimeout(timer);
  }
  return null;
}
