/** What the scripts for the training data share: the items, and the checks of the extension. */
import fs from 'node:fs';
import { checkCoachText, checkNextText } from '../../src/core/coachCheck.js';
import type { CoachInput, CoachTask } from '../../src/core/coachNotes.js';
import type { Walk } from '../../src/core/walkthrough.js';
import type { EngineEval } from '../../src/types.js';

/** A position from a game, with the played move and what Stockfish says before and after it. */
export interface Position {
  id: string;
  fen: string;
  fen_after: string;
  move_uci: string;
  eval_before: EngineEval;
  eval_after: EngineEval;
}

/** One text to write: the task, the notes for the model, and what the checks need. */
export interface Item extends Position {
  task: CoachTask;
  notes: string;
  input: CoachInput;
  walks?: Walk[];
}

/** The texts of a model for one item, sorted by the checks of the extension. */
export interface Texts {
  id: string;
  task: CoachTask;
  notes: string;
  good: string[];
  bad: { t: string; p: string[]; g?: boolean }[];
}

export const readJson = <T,>(path: string): T => JSON.parse(fs.readFileSync(path, 'utf8')) as T;
export const readLines = <T,>(path: string): T[] => fs.readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as T);
export const writeLines = (path: string, rows: unknown[]): void => fs.writeFileSync(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));

/** What the extension has against a text. Empty when it may be shown. */
export function problemsOf({ input, task, walks }: Item, text: string): string[] {
  if (!/[.!?]$/.test(text)) return ['cut off'];
  return task === 'go_on' ? checkNextText(input, walks ?? [], text) : checkCoachText(input, text);
}

/** Runs the tasks of the extension on a llama-server. */
export async function ask(server: string, prompt: string, { temperature = 0, seed = 1, tokens = 100 }): Promise<string> {
  const body = JSON.stringify({ prompt, temperature, seed, n_predict: tokens, stop: ['<|im_end|>'], cache_prompt: true });
  const answer = await fetch(`${server}/completion`, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  const { content } = (await answer.json()) as { content: string };
  return content.replace(/\s+/g, ' ').trim();
}
