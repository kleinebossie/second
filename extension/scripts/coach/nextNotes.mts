/**
 * Writes the notes for the longer texts. They go on after a short text that passed the checks.
 * npx tsx scripts/coach/nextNotes.mts <items.json> <texts.jsonl> <next items.json>
 */
import fs from 'node:fs';
import { formatNextNotes } from '../../src/core/coachNotes.js';
import { proveMove, provePosition } from '../../src/core/walkthrough.js';
import { type Item, readJson, readLines, type Texts } from './items.mjs';
import { runAll, search, stopEngines } from './stockfish.mjs';

const [ITEMS, TEXTS, OUT] = process.argv.slice(2);
const items = new Map(readJson<Item[]>(ITEMS).map((item) => [item.id, item]));

const found = await runAll(readLines<Texts>(TEXTS), 12, async ({ good: [shown], id }): Promise<Item | null> => {
  const item = items.get(id);
  if (!item || !shown || item.task === 'go_on') return null;
  const { eval_after: after, eval_before: before, fen, fen_after: fenAfter, input, move_uci: uci } = item;
  const walks = input.isPosition ? await provePosition(fen, before, shown, search) : await proveMove({ move: { fenBefore: fen, fenAfter, uci }, verdict: input.verdict, before, after, shown }, search);
  if (!walks.length) return null;
  const next = { ...input, source: shown };
  return { ...item, id: `${id}n`, task: 'go_on', notes: formatNextNotes(next, walks), input: next, walks };
});
const next = found.filter((item) => item !== null);
fs.writeFileSync(OUT, JSON.stringify(next));
console.log(next.length, 'items for longer texts');
stopEngines();
