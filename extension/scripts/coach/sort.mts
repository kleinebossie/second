/**
 * Sorts texts with the checks of the extension: the drafts of the teacher ({id, drafts}), or older texts again after the checks have changed.
 * npx tsx scripts/coach/sort.mts <items.json> <drafts.jsonl> <texts.jsonl>
 */
import { type Item, problemsOf, readJson, readLines, type Texts, writeLines } from './items.mjs';

const [ITEMS, IN, OUT] = process.argv.slice(2);
const items = new Map(readJson<Item[]>(ITEMS).map((item) => [item.id, item]));
const rows: Texts[] = [];
const count = { good: 0, bad: 0 };
for (const row of readLines<Partial<Texts> & { id: string; drafts?: string[] }>(IN)) {
  const item = items.get(row.id);
  if (!item || (row.notes && row.notes !== item.notes)) continue;
  const sorted: Texts = { id: item.id, task: item.task, notes: item.notes, good: [], bad: [] };
  for (const text of row.drafts ?? [...row.good!, ...row.bad!.map(({ t }) => t)]) {
    const problems = problemsOf(item, text);
    if (problems.length) sorted.bad.push({ t: text, p: problems, g: row.bad?.some(({ g, t }) => g && t === text) });
    else sorted.good.push(text);
  }
  count.good += sorted.good.length;
  count.bad += sorted.bad.length;
  rows.push(sorted);
}
writeLines(OUT, rows);
console.log(rows.length, 'items,', count.good, 'texts pass,', count.bad, 'do not');
