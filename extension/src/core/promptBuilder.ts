/**
 * Prompt Builder wrapper for Second Chrome Extension.
 * Connects directly to the shared TypeScript core.
 */

import {
  buildUserMessage,
  buildPromptMessages,
  formatQwenChatPrompt,
  SYSTEM_MESSAGE,
  ChatMessage,
} from '../../../core/ts/src/prompt.js';
import {
  extractFacts,
  classifyVerdict,
  EngineEval,
  EnginePv,
  EngineScore,
  Verdict,
} from '../../../core/ts/src/facts.js';

export {
  buildUserMessage,
  buildPromptMessages,
  formatQwenChatPrompt,
  extractFacts,
  classifyVerdict,
  SYSTEM_MESSAGE,
};
export type { ChatMessage, EngineEval, EnginePv, EngineScore, Verdict };

export interface ExplanationRequest {
  task?: 'explain_move' | 'explain_position';
  fen: string;
  moveUci?: string;
  evalBefore: EngineEval;
  evalAfter?: EngineEval | null;
  level?: 'beginner' | 'club';
  detail?: 'short' | 'long';
  /** The verdict on screen. The prompt names the same one. */
  verdict?: Verdict;
}

function getFenSideToMove(fen?: string | null): 'w' | 'b' | null {
  if (!fen) return null;
  const turn = fen.trim().split(/\s+/)[1];
  return turn === 'w' || turn === 'b' ? turn : null;
}

/**
 * Normalizes terminal checkmate scores (`score.type === 'mate' && score.value === 0`)
 * into signed decisive mate scores (`+1` for White win, `-1` for Black win) based on
 * the checkmated side to move. `core/ts/src/facts.ts:scoreToWhiteCp` maps `mate 0` to
 * `0.0` cp (50% win chance), which would otherwise misclassify delivering checkmate as a
 * Blunder or emit `100% → 50%` winning chances in the LLM prompt.
 */
function normalizeMateZeroEval(
  evalObj: EngineEval | null | undefined,
  fallbackSideToMove: 'w' | 'b' | null
): EngineEval | null | undefined {
  if (!evalObj || !Array.isArray(evalObj.pvs) || evalObj.pvs.length === 0) {
    return evalObj;
  }
  const hasMateZero = evalObj.pvs.some(
    (pv) => pv?.score?.type === 'mate' && Math.trunc(pv.score.value) === 0
  );
  if (!hasMateZero) {
    return evalObj;
  }

  const sideToMove = getFenSideToMove(evalObj.fen) ?? fallbackSideToMove;
  if (!sideToMove) {
    return evalObj;
  }
  // Side to move on a checkmated position has lost: White mated -> -1, Black mated -> +1
  const decisiveMateValue = sideToMove === 'w' ? -1 : 1;

  return {
    ...evalObj,
    pvs: evalObj.pvs.map((pv) =>
      pv?.score?.type === 'mate' && Math.trunc(pv.score.value) === 0
        ? { ...pv, score: { type: 'mate' as const, value: decisiveMateValue } }
        : pv
    ),
  };
}

/**
 * Builds the complete prompt string ready for wllama inference.
 */
export function buildPromptForInference(req: ExplanationRequest): {
  prompt: string;
  userMessage: string;
  systemMessage: string;
} {
  const task = req.task ?? (req.moveUci ? 'explain_move' : 'explain_position');
  const level = req.level ?? 'club';
  const detail = req.detail ?? 'short';

  const sideBefore = getFenSideToMove(req.fen);
  const sideAfterFallback = sideBefore === 'w' ? 'b' : sideBefore === 'b' ? 'w' : null;
  const normalizedBefore = normalizeMateZeroEval(req.evalBefore, sideBefore) ?? req.evalBefore;
  const normalizedAfter = normalizeMateZeroEval(req.evalAfter, sideAfterFallback);

  const message = buildUserMessage(
    task,
    level,
    detail,
    req.fen,
    normalizedBefore,
    normalizedAfter,
    req.moveUci
  );
  // The panel also counts a missed mate, which the verdict of the shared core does not know
  const userMessage = req.verdict ? message.replace(/^Verdict: .*$/m, `Verdict: ${req.verdict}.`) : message;

  // Use pre-closed <think> tags for direct answer streaming
  const prompt = formatQwenChatPrompt(userMessage, SYSTEM_MESSAGE);

  return {
    prompt,
    userMessage,
    systemMessage: SYSTEM_MESSAGE,
  };
}
