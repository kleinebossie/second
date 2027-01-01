/** The notes that the language model puts into words. They are the text from code, sorted by what each sentence is for. */

import { formatQwenChatPrompt, SYSTEM_MESSAGE } from '../../../core/ts/src/prompt.js';
import type { Walk } from './walkthrough.js';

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
  /** No move is played yet, so the text is about the position. `san` is the best move then. */
  isPosition?: boolean;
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
const BETTER_RE = /^(?:The best move (?:for (?:White|Black) )?is|(?:A little s|S)tronger is|Just as good is|Even faster is|It keeps |The better move|With \S+, |.{2,8} is (?:(?:a little )?stronger|just as good))/;
const EVALUATION_RE = /^(?:It is|The move keeps|Now the position|The position is|(?:White|Black) (?:is|has|would))/;
const STANDING_RE = /^After (\S+), (?:(?:White|Black) is (?:winning|clearly better|slightly better)|the position is (?:about )?equal)\.$/;

export const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+(?=[A-Z0-9a-h])/).filter((sentence) => sentence.trim());

/** Who is better after the only good move. The text from code only tells it about the alternative. */
function standingNote({ facts, san, source }: CoachInput): string | null {
  if (!source.includes('only good move')) return null;
  const fact = facts.find((text) => STANDING_RE.exec(text)?.[1] === san);
  return fact?.replace('is equal', 'is about equal') ?? null;
}

function labelOf(sentence: string, input?: CoachInput): NoteLabel | null {
  // "After Qd7, exf5 allows Qxf7#."
  if (input && input.bestSan !== input.san && sentence.startsWith(`After ${input.bestSan}, `)) return 'BETTER MOVE';
  // A reply without a purpose teaches nothing
  if (REPLY_RE.test(sentence)) return /which|to follow|and later|#/.test(sentence) ? 'REPLY (optional)' : null;
  if (BETTER_RE.test(sentence)) return sentence.startsWith('With') ? 'EVALUATION' : 'BETTER MOVE';
  return EVALUATION_RE.test(sentence) ? 'EVALUATION' : 'MAIN POINT';
}

/** "The move Qg4 is a mistake." and nothing about why. */
const isWithoutReason = (notes: Note[]): boolean => /^The move \S+ is an? (?:inaccuracy|mistake|blunder)\.$/.test(notes.filter(({ label }) => label === 'MAIN POINT').map(({ text }) => text).join(' '));

export function notesOf(input: CoachInput): Note[] {
  const notes = sentencesOf(input.source).flatMap((text) => {
    const label = labelOf(text, input);
    return label ? [{ label, text }] : [];
  });
  // Without another reason, what the other side can do now is the reason
  const reply = notes.find(({ label, text }) => label === 'REPLY (optional)' && !text.endsWith('the only legal move.'));
  if (reply && isWithoutReason(notes)) reply.label = 'MAIN POINT';
  const standing = standingNote(input);
  if (standing) notes.push({ label: 'EVALUATION', text: standing });
  // A reply next to a better move mixes up the players
  const hidesReply = input.verdict === 'Good' && notes.some(({ label }) => label === 'BETTER MOVE');
  return hidesReply ? notes.filter(({ label }) => label !== 'REPLY (optional)') : notes;
}

/** "White is up a pawn. The best move is Rd1, which takes the open d-file." No move is played yet. */
function formatPositionNotes({ side, source }: CoachInput): string {
  const sentences = sentencesOf(source);
  const pick = (test: (text: string) => boolean): string => sentences.filter(test).join(' ');
  const isReply = (text: string): boolean => REPLY_RE.test(text);
  const isMove = (text: string): boolean => !isReply(text) && /\bmove\b|checkmate|^Then /.test(text);
  const lines = [
    ['WHO IS BETTER', pick((text) => !isReply(text) && !isMove(text))],
    ['BEST MOVE', pick(isMove)],
    ['REPLY (optional)', pick((text) => isReply(text) && labelOf(text) !== null)],
  ];
  return [`${side} is to move.`, ...lines.filter(([, text]) => text).map(([label, text]) => `${label}: ${text}`)].join('\n');
}

/** What the model may use to go on after the short text. */
export const formatNextNotes = (input: CoachInput, walks: Walk[]): string =>
  [
    input.isPosition ? `${input.side} is to move.` : `${input.side} played ${input.san}, ${VERDICTS[input.verdict] ?? 'a move'}.`,
    `ALREADY SAID: ${input.source}`,
    ...walks.map(({ kind, text }) => `${kind === 'next' ? 'WHAT COMES NEXT' : 'WITH THE BETTER MOVE'}: ${text}`),
  ].join('\n');

/** Everything that the model may use. Null for a verdict that it did not learn, such as checkmate. */
export function formatNotes(input: CoachInput): string | null {
  if (input.isPosition) return formatPositionNotes(input);
  const verdict = VERDICTS[input.verdict];
  if (!verdict) return null;
  const notes = notesOf(input);
  const lines = ORDER.flatMap((label) => {
    const texts = notes.filter((note) => note.label === label).map(({ text }) => text);
    return texts.length > 0 ? [`${label}: ${texts.join(' ')}`] : [];
  });
  // In a lost position the only move is not a good one
  const name = input.verdict === 'Only move' && input.source.includes('other moves are worse') ? VERDICTS.Best : verdict;
  return [`${input.side} played ${input.san}, ${name}.`, ...lines].join('\n');
}

/** A short text about a move, one about a position, or what comes after the short text. */
export type CoachTask = 'say_it' | 'say_position' | 'go_on';
export const coachMessage = (notes: string, task: CoachTask = 'say_it'): string => `task: ${task}\n${notes}`;
export const formatCoachPrompt = (notes: string, task: CoachTask = 'say_it'): string => formatQwenChatPrompt(coachMessage(notes, task), SYSTEM_MESSAGE);
/** Every prompt starts with these words. Only the name of the task at the end can differ. */
export const PROMPT_START = formatCoachPrompt('').split('<|im_end|>\n<|im_start|>assistant')[0];
