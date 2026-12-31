/**
 * Writes the notes for the short texts: one item for the move and one for the position.
 * npx tsx scripts/coach/notes.mts <positions.json> <items.json> [from] [to]
 */
import fs from 'node:fs';
import { makeSan } from 'chessops/san';
import { isNormal } from 'chessops/types';
import { parseUci } from 'chessops/util';
import { formatNotes } from '../../src/core/coachNotes.js';
import { readFen } from '../../src/core/moveReason.js';
import { writeCodeText } from '../../src/core/openingSentence.js';
import { writePositionText } from '../../src/core/positionText.js';
import { buildPromptForInference } from '../../src/core/promptBuilder.js';
import { type Item, type Position, readJson } from './items.mjs';
import { runAll, search, stopEngines } from './stockfish.mjs';

const [IN, OUT, from = '0', to = '1e9'] = process.argv.slice(2);
const factsIn = (message: string): string[] => message.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
const bestIn = (message: string): string | null => /^Best move: (\S+)\.$/m.exec(message)?.[1] ?? null;

async function noteMove(position: Position): Promise<Item | null> {
  const { eval_after: after, eval_before: before, fen, fen_after: fenAfter, move_uci: uci } = position;
  const start = readFen(fen)!;
  const move = parseUci(uci);
  if (!move || !isNormal(move)) return null;
  const message = buildPromptForInference({ task: 'explain_move', fen, moveUci: uci, evalBefore: before, evalAfter: after, level: 'club', detail: 'short' }).userMessage;
  const verdict = /^Verdict: (.*)\.$/m.exec(message)?.[1];
  if (!verdict) return null;
  const san = makeSan(start, move);
  const facts = factsIn(message);
  const text = await writeCodeText({ san, verdict, move: { fenBefore: fen, fenAfter, uci }, before, after, facts }, search);
  if (!text) return null;
  const input = { fenBefore: fen, uci, san, side: start.turn === 'white' ? 'White' : 'Black', bestSan: bestIn(message), verdict, source: `${text.opening} ${text.closing}`.trim(), facts } as Item['input'];
  const notes = formatNotes(input);
  return notes ? { ...position, task: 'say_it', notes, input } : null;
}

async function notePosition(position: Position): Promise<Item | null> {
  const { eval_before: scores, fen } = position;
  const message = buildPromptForInference({ task: 'explain_position', fen, evalBefore: scores, evalAfter: null, level: 'club', detail: 'short' }).userMessage;
  const facts = factsIn(message);
  const source = await writePositionText({ fen, scores, facts }, search);
  const san = bestIn(message);
  const uci = scores.pvs[0]?.moves[0];
  if (!source || !san || !uci) return null;
  const input = { fenBefore: fen, uci, san, side: readFen(fen)!.turn === 'white' ? 'White' : 'Black', bestSan: san, verdict: 'Best', source, facts, isPosition: true } as Item['input'];
  const notes = formatNotes(input);
  return notes ? { ...position, id: `${position.id}p`, task: 'say_position', notes, input } : null;
}

const positions = readJson<Position[]>(IN).slice(Number(from), Number(to));
const items = (await runAll(positions, 16, async (position) => [await noteMove(position), await notePosition(position)])).flat().filter((item) => item !== null);
fs.writeFileSync(OUT, JSON.stringify(items));
console.log(positions.length, 'positions,', items.length, 'items');
stopEngines();
