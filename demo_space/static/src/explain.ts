/** Explains a move or a position in the same way as the extension: code finds and proves the text, and the model only says it in other words. */

import { checkCoachText, checkNextText } from '../../../extension/src/core/coachCheck.js';
import { type CoachInput, type CoachTask, coachMessage, formatCoachPrompt, formatNextNotes, formatNotes } from '../../../extension/src/core/coachNotes.js';
import { tidyCoachText } from '../../../extension/src/core/coachTidy.js';
import { type Search, writeCodeText } from '../../../extension/src/core/openingSentence.js';
import { writePositionText } from '../../../extension/src/core/positionText.js';
import { buildPromptForInference, type Verdict } from '../../../extension/src/core/promptBuilder.js';
import { joinWalks, proveMove, provePosition, type Walk } from '../../../extension/src/core/walkthrough.js';
import type { EngineEval } from '../../../extension/src/types.js';

export interface Question {
  fen: string;
  evalBefore: EngineEval;
  /** Not there when the text is about the position. */
  played?: { uci: string; san: string; fenAfter: string; evalAfter: EngineEval; verdict: Verdict };
}

/** One text of the model. */
export type Ask = (prompt: string, message: string, options: { maxTokens: number; temperature: number }) => Promise<string>;

const MAX_TOKENS = 100;
const MAX_NEXT_TOKENS = 140;
const MAX_TRIES = 4;
/** After this, a slow computer starts no new try. */
const RETRY_LIMIT_MS = 6000;

/** The text from code, and what the model needs to say it differently. Null when the position cannot be read. */
export async function writeFromCode({ fen, evalBefore, played }: Question, search: Search): Promise<CoachInput | null> {
  const { userMessage } = buildPromptForInference({
    task: played ? 'explain_move' : 'explain_position',
    fen,
    moveUci: played?.uci,
    evalBefore,
    evalAfter: played?.evalAfter ?? null,
    level: 'club',
    detail: 'short',
    verdict: played?.verdict,
  });
  const facts = userMessage.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
  const bestSan = /^Best move: (\S+)\.$/m.exec(userMessage)?.[1] ?? null;
  const side = fen.split(' ')[1] === 'b' ? 'Black' : 'White';
  const base = { fenBefore: fen, side, bestSan, facts } as const;
  if (!played) {
    const source = await writePositionText({ fen, scores: evalBefore, facts }, search);
    const uci = evalBefore.pvs[0]?.moves[0];
    return source ? { ...base, uci: uci ?? '', san: bestSan ?? '', verdict: 'Best', source, isPosition: true } : null;
  }
  const { uci, san, fenAfter, evalAfter, verdict } = played;
  const text = await writeCodeText({ san, verdict, move: { fenBefore: fen, fenAfter, uci }, before: evalBefore, after: evalAfter, facts }, search);
  return text && { ...base, uci, san, verdict, source: [text.opening, text.closing].filter(Boolean).join(' ') };
}

/** The moves that come next. Empty when there is nothing to add to the short text. */
export async function findWalks({ fen, evalBefore, played }: Question, shown: string, search: Search): Promise<Walk[]> {
  if (!played) return provePosition(fen, evalBefore, shown, search);
  const { uci, fenAfter, evalAfter, verdict } = played;
  return proveMove({ move: { fenBefore: fen, fenAfter, uci }, verdict, before: evalBefore, after: evalAfter, shown }, search);
}

export { joinWalks };

/** Asks again until a text matches the notes. Null when that never happens. */
async function askUntilRight(ask: Ask, task: CoachTask, notes: string, maxTokens: number, check: (text: string) => string[]): Promise<string | null> {
  const start = Date.now();
  for (let tries = 0; tries < MAX_TRIES && Date.now() - start < RETRY_LIMIT_MS; tries++) {
    const text = (await ask(formatCoachPrompt(notes, task), coachMessage(notes, task), { maxTokens, temperature: tries === 0 ? 0 : 0.7 })).replace(/\s+/g, ' ').trim();
    if (/[.!?]$/.test(text) && check(text).length === 0) return text;
  }
  return null;
}

export async function sayShort(ask: Ask, input: CoachInput): Promise<string | null> {
  const notes = input.bestSan ? formatNotes(input) : null;
  if (!notes) return null;
  const text = await askUntilRight(ask, input.isPosition ? 'say_position' : 'say_it', notes, MAX_TOKENS, (said) => checkCoachText(input, said));
  if (!text || input.isPosition) return text;
  const tidy = tidyCoachText(text);
  return checkCoachText(input, tidy).length === 0 ? tidy : text;
}

export function sayNext(ask: Ask, input: CoachInput, shown: string, walks: Walk[]): Promise<string | null> {
  const next = { ...input, source: shown };
  return askUntilRight(ask, 'go_on', formatNextNotes(next, walks), MAX_NEXT_TOKENS, (said) => checkNextText(next, walks, said));
}
