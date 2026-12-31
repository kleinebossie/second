/**
 * Lets a model write several texts for each item, and sorts them with the checks of the extension. The first text has temperature 0.
 * npx tsx scripts/coach/sample.mts <items.json> <texts.jsonl> [server] [texts per item] [temperature]
 */
import { formatCoachPrompt } from '../../src/core/coachNotes.js';
import { ask, type Item, problemsOf, readJson, type Texts, writeLines } from './items.mjs';

const [IN, OUT, server = 'http://127.0.0.1:8099', count = '5', heat = '0.9'] = process.argv.slice(2);
const items = readJson<Item[]>(IN);
const rows: Texts[] = [];
let at = 0;

async function work(): Promise<void> {
  while (at < items.length) {
    const item = items[at++];
    const row: Texts = { id: item.id, task: item.task, notes: item.notes, good: [], bad: [] };
    const seen = new Set<string>();
    for (let k = 0; k < Number(count); k++) {
      const text = await ask(server, formatCoachPrompt(item.notes, item.task), { temperature: k === 0 ? 0 : Number(heat), seed: k + 1, tokens: item.task === 'go_on' ? 140 : 100 });
      if (seen.has(text)) continue;
      seen.add(text);
      const problems = problemsOf(item, text);
      if (problems.length) row.bad.push({ t: text, p: problems, g: k === 0 });
      else row.good.push(text);
    }
    rows.push(row);
  }
}

await Promise.all(Array.from({ length: 16 }, work));
writeLines(OUT, rows);
for (const task of new Set(items.map((item) => item.task))) {
  const own = rows.filter((row) => row.task === task);
  const first = own.filter(({ bad }) => !bad.some(({ g }) => g)).length;
  console.log(task, own.length, 'items, first text passes', `${((100 * first) / own.length).toFixed(1)}%`);
}
