/**
 * Plain-language summary of what Stockfish already computed for the selected move or position.
 * Every sentence is built from engine numbers. No language model output is used or imitated.
 */

import { formatEngineScore, formatMultiPvLines, type MoveVerdictResult } from '../core/analysisInsights.js';
import type { MoveContext } from '../core/moveResolution.js';
import type { EngineEval } from '../types.js';

export interface EngineBrief {
  /** What the engine thinks of the move or position. */
  summary: string;
  /** The move the engine prefers, and the strongest reply to the played move. */
  detail: string;
}

const VERDICT_SENTENCES: Record<string, string> = {
  Best: 'is the best move',
  'Only move': 'is the only good move',
  Good: 'is a good move',
  Inaccuracy: 'is an inaccuracy',
  Mistake: 'is a mistake',
  Blunder: 'is a blunder',
};

export function sideToMoveLabel(fen?: string | null): string {
  return fen?.trim().split(/\s+/)[1] === 'b' ? 'Black to move' : 'White to move';
}

function describePosition(evalObj: EngineEval, fen: string): string {
  const score = formatEngineScore(evalObj, fen);
  if (score === '#') return 'This position is checkmate.';
  const mate = score.match(/^([+-])M(\d+)$/);
  if (mate) return `${mate[1] === '+' ? 'White' : 'Black'} can force mate in ${mate[2]}.`;
  const pawns = Number(score);
  if (Math.abs(pawns) < 0.5) return `The position is about equal (${score}).`;
  return `${pawns > 0 ? 'White' : 'Black'} is better (${score}).`;
}

export function buildEngineBrief(params: {
  moveCtx: MoveContext;
  moveLabel: string;
  evalBefore: EngineEval | null;
  evalAfter: EngineEval | null;
  verdict: MoveVerdictResult | null;
}): EngineBrief | null {
  const { moveCtx, moveLabel, evalBefore, evalAfter, verdict } = params;
  if (!evalBefore?.pvs?.length) return null;
  const best = formatMultiPvLines(moveCtx.fenBefore, evalBefore, 1)[0];

  if (!moveCtx.moveUci) {
    return {
      summary: describePosition(evalBefore, moveCtx.fenBefore),
      detail: best ? `The best move is ${best.firstSan}.` : '',
    };
  }

  if (!evalAfter || !verdict) return null;
  if (verdict.verdict === 'Checkmate') return { summary: `${moveLabel} is checkmate.`, detail: '' };
  const verdictSentence = VERDICT_SENTENCES[verdict.verdict];
  if (!verdictSentence) return null;

  const { scoreBeforeText: before, scoreAfterText: after } = verdict;
  const change =
    before === after
      ? `The evaluation stays at ${after}.`
      : `The evaluation goes from ${before} to ${after}.`;

  const details: string[] = [];
  const playedBest = best?.firstUci.toLowerCase() === moveCtx.moveUci.toLowerCase();
  if (best && !playedBest) details.push(`Stockfish prefers ${best.firstSan}.`);
  const reply = moveCtx.fenAfter ? formatMultiPvLines(moveCtx.fenAfter, evalAfter, 1)[0] : undefined;
  if (reply) details.push(`The strongest reply is ${reply.firstSan}.`);

  return { summary: `${moveLabel} ${verdictSentence}. ${change}`, detail: details.join(' ') };
}
