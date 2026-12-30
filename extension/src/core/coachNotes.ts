/** The notes that the language model puts into words. They are the text from code, sorted by what each sentence is for. */

import { formatQwenChatPrompt, SYSTEM_MESSAGE } from '../../../core/ts/src/prompt.js';

type NoteLabel = 'MAIN POINT' | 'REPLY (optional)' | 'BETTER MOVE' | 'EVALUATION';
export interface Note {
  label: NoteLabel;
  text: string;
}

export interface CoachInput {
  fenBefore: string;
  uci: string;
  san: string;
  side: 'White' | 'Black';
  bestSan: string | null;
  verdict: string;
  /** The whole text from code. */
  source: string;
  /** The facts of the prompt, one sentence each. */
  facts: string[];
}

const ORDER: NoteLabel[] = ['MAIN POINT', 'REPLY (optional)', 'BETTER MOVE', 'EVALUATION'];
const VERDICTS: Record<string, string> = {
  Best: 'the best move',
  'Only move': 'the only good move',
  Good: 'a fine move',
  Inaccuracy: 'an inaccuracy',
  Mistake: 'a mistake',
  Blunder: 'a blunder',
};
const REPLY_RE = /^(?:White|Black)'s best reply is/;
const BETTER_RE = /^(?:The best move is|A little stronger is|Just as good is|Even faster is|The better move|With \S+, |.{2,8} is (?:a little stronger|just as good))/;
const EVALUATION_RE = /^(?:It is|The move keeps|Now the position|The position is|(?:White|Black) (?:is|has|would))/;
const STANDING_RE = /^After (\S+), (?:(?:White|Black) is (?:winning|clearly better|slightly better)|the position is (?:about )?equal)\.$/;

export const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+(?=[A-Z0-9a-h])/).filter((sentence) => sentence.trim());

/** Who is better after the only good move. The text from code only tells it about the alternative. */
function standingNote({ facts, san, source }: CoachInput): string | null {
  if (!source.includes('only good move')) return null;
  const fact = facts.find((text) => STANDING_RE.exec(text)?.[1] === san);
  return fact?.replace('is equal', 'is about equal') ?? null;
}

function labelOf(sentence: string): NoteLabel | null {
  // A reply without a purpose teaches nothing
  if (REPLY_RE.test(sentence)) return /which|to follow|#/.test(sentence) ? 'REPLY (optional)' : null;
  if (BETTER_RE.test(sentence)) return sentence.startsWith('With') ? 'EVALUATION' : 'BETTER MOVE';
  return EVALUATION_RE.test(sentence) ? 'EVALUATION' : 'MAIN POINT';
}

export function notesOf(input: CoachInput): Note[] {
  const notes = sentencesOf(input.source).flatMap((text) => {
    const label = labelOf(text);
    return label ? [{ label, text }] : [];
  });
  const standing = standingNote(input);
  if (standing) notes.push({ label: 'EVALUATION', text: standing });
  // A reply next to a better move mixes up the players
  const hidesReply = input.verdict === 'Good' && notes.some(({ label }) => label === 'BETTER MOVE');
  return hidesReply ? notes.filter(({ label }) => label !== 'REPLY (optional)') : notes;
}

/** Everything that the model may use. Null for a verdict that it did not learn, such as checkmate. */
export function formatNotes(input: CoachInput): string | null {
  const verdict = VERDICTS[input.verdict];
  if (!verdict) return null;
  const notes = notesOf(input);
  const lines = ORDER.flatMap((label) => {
    const texts = notes.filter((note) => note.label === label).map(({ text }) => text);
    return texts.length > 0 ? [`${label}: ${texts.join(' ')}`] : [];
  });
  return [`${input.side} played ${input.san}, ${verdict}.`, ...lines].join('\n');
}

export const coachMessage = (notes: string): string => `task: say_it\n${notes}`;
export const formatCoachPrompt = (notes: string): string => formatQwenChatPrompt(coachMessage(notes), SYSTEM_MESSAGE);
