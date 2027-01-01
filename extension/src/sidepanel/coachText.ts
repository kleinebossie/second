/** Lets the model put the text from code into natural words. Code proves every text before it is shown. */

import type { ModelRunner } from '../runtime/modelRunner.js';
import type { GenerationMetrics } from '../runtime/tokenStream.js';
import { checkCoachText, checkNextText } from '../core/coachCheck.js';
import { type CoachInput, type CoachTask, coachMessage, formatCoachPrompt, formatNextNotes, formatNotes } from '../core/coachNotes.js';
import { mendCoachText, tidyCoachText } from '../core/coachTidy.js';
import type { CodeText } from '../core/openingSentence.js';
import type { Walk } from '../core/walkthrough.js';
import { SYSTEM_MESSAGE } from '../../../core/ts/src/prompt.js';
import { type ExplanationRun, isCurrentRun, joinCodeText, type TextBasis } from './explanationRun.js';

/** A reader should not wait longer than this for nicer words. The text from code is ready before it. */
const COACH_LIMIT_MS = 8000;
/** A slow computer needs most of its time before the first word. A text that has begun may still be finished. */
const FINISH_LIMIT_MS = 6000;
/** After this many texts in a row that came too late, the reader gets the text from code without the wait. */
const MAX_LATE = 2;
/** After this, a slow computer may finish its text, but it does not start another one. */
const RETRY_LIMIT_MS = 4000;
const MAX_TOKENS = 100;
const MAX_NEXT_TOKENS = 140;
/** The first try uses the best words. Every later one needs other words. */
const RETRY_TEMPERATURE = 0.7;
const MAX_TRIES = 4;

let lateInARow = 0;

export interface CoachText {
  text: string;
  prompt: string;
  metrics?: GenerationMetrics;
}

function readInput(run: ExplanationRun, { facts, request, verdict }: TextBasis, bestUci: string | undefined, source: string): CoachInput | null {
  const { fenBefore, moveUci, moveSan } = run.moveCtx;
  const side = fenBefore.split(' ')[1] === 'b' ? ('Black' as const) : ('White' as const);
  const bestSan = /^Best move: (\S+)\.$/m.exec(request.userMessage ?? '')?.[1] ?? null;
  if (run.isPositionMode) return bestSan && bestUci ? { fenBefore, uci: bestUci, san: bestSan, side, bestSan, verdict: 'Best', source, facts, isPosition: true } : null;
  return moveUci && moveSan && verdict ? { fenBefore, uci: moveUci, san: moveSan, side, bestSan, verdict: verdict.verdict, source, facts } : null;
}

/** Asks again until a text matches the notes. Null when the model fails, is too slow or never gets it right. */
async function ask(run: ExplanationRun, runner: ModelRunner, task: CoachTask, notes: string, maxTokens: number, check: (text: string) => string[]): Promise<CoachText | null> {
  if (lateInARow >= MAX_LATE && !run.needsModel) return null;
  const prompt = formatCoachPrompt(notes, task);
  const start = Date.now();
  let hasBegun = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A model that hangs can also take long to stop, so nobody waits for that
  const late = new Promise<null>((resolve) => {
    const giveUp = () => {
      resolve(null);
      if (!isCurrentRun(run)) return;
      lateInARow++;
      runner.stop();
    };
    timer = setTimeout(() => {
      if (hasBegun) timer = setTimeout(giveUp, FINISH_LIMIT_MS);
      else giveUp();
    }, COACH_LIMIT_MS);
  });
  try {
    for (let tries = 0; tries < MAX_TRIES && Date.now() - start < RETRY_LIMIT_MS; tries++) {
      const temperature = tries === 0 ? run.temperature : RETRY_TEMPERATURE;
      hasBegun = false;
      const writing = runner.generate(prompt, () => (hasBegun = true), { maxTokens, temperature, userMessage: coachMessage(notes, task), systemMessage: SYSTEM_MESSAGE });
      const result = await Promise.race([writing, late]);
      if (!result || !isCurrentRun(run)) return null;
      lateInARow = 0;
      const text = mendCoachText(result.text);
      if (/[.!?]$/.test(text) && check(text).length === 0) return { text, prompt, metrics: result.metrics };
    }
  } catch (err) {
    console.debug('No text from the model:', err);
    run.modelError = err;
    run.isStandIn = true;
  } finally {
    clearTimeout(timer);
  }
  return null;
}

/** The short text about the move or the position. */
export async function writeCoachText(run: ExplanationRun, runner: ModelRunner, basis: TextBasis, bestUci: string | undefined, code: CodeText): Promise<CoachText | null> {
  const input = readInput(run, basis, bestUci, joinCodeText(code));
  const notes = input && formatNotes(input);
  // "Qb8+ forces checkmate: after Nxb8, Rd8# is mate." The model only makes that worse, and needs all its tries.
  if (!notes || / forces checkmate: after /.test(input.source)) return null;
  const coach = await ask(run, runner, input.isPosition ? 'say_position' : 'say_it', notes, MAX_TOKENS, (text) => checkCoachText(input, text));
  if (!coach || input.isPosition) return coach;
  const tidy = tidyCoachText(coach.text);
  return checkCoachText(input, tidy).length === 0 ? { ...coach, text: tidy } : coach;
}

/** What comes after the short text. */
export async function writeCoachNext(run: ExplanationRun, runner: ModelRunner, basis: TextBasis, bestUci: string | undefined, shown: string, walks: Walk[]): Promise<string | null> {
  const input = readInput(run, basis, bestUci, shown);
  if (!input) return null;
  const coach = await ask(run, runner, 'go_on', formatNextNotes(input, walks), MAX_NEXT_TOKENS, (text) => checkNextText(input, walks, text));
  return coach?.text ?? null;
}
