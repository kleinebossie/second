/**
 * The claim check of the side panel as a command line filter for the training code.
 *
 * Reads one JSON request per line on stdin and writes one JSON answer per line on stdout:
 *   {"fen","move_uci","eval_before","eval_after","facts","verdict","texts":[...]}
 *   {"results":[{"sentences":5,"dropped":["..."],"reasons":["material"]}]}  or  {"error":"..."}
 * `reasons` has one entry per dropped sentence. "context" means that the sentence only
 * made sense together with a dropped one.
 */

import { createInterface } from 'node:readline';
import type { EngineEval } from '../../../core/ts/src/facts.js';
import { type ClaimContext, createClaimGuard } from '../core/claimGuard.js';
import { SENTENCE_RE } from '../core/claimPatterns.js';

interface Request {
  fen: string;
  move_uci?: string | null;
  eval_before: EngineEval;
  eval_after?: EngineEval | null;
  facts: string[];
  verdict?: string | null;
  texts: string[];
}

function answer(line: string): object {
  const request = JSON.parse(line) as Request;
  const ctx: ClaimContext = {
    fen: request.fen,
    moveUci: request.move_uci ?? undefined,
    evalBefore: request.eval_before,
    evalAfter: request.eval_after,
    facts: request.facts,
    verdict: request.verdict,
  };
  const guard = createClaimGuard(ctx);
  if (!guard) throw new Error('The position or the engine lines could not be read');

  const results = request.texts.map((text) => {
    const sentences = (text.match(SENTENCE_RE) ?? []).map((s) => s.trim());
    const { dropped, reasons } = guard.check(text, true);
    return { sentences: sentences.length, dropped, reasons };
  });
  return { results };
}

async function main(): Promise<void> {
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    let out: object;
    try {
      out = answer(line);
    } catch (error) {
      out = { error: error instanceof Error ? error.message : String(error) };
    }
    process.stdout.write(`${JSON.stringify(out)}\n`);
  }
}

void main();
