import type { EngineEval, EngineScore, Verdict } from "./facts.js";

/**
 * Grade a move that lets the opponent force mate, as Lichess does.
 * Win chance barely moves in lost positions, so the drop alone calls these moves Good.
 * If the opponent already had a forced mate, return null.
 */
export function allowedMateVerdict(
  scoreBefore: EngineScore,
  evalAfter: EngineEval | null | undefined,
  isWhite: boolean
): Verdict | null {
  const scoreAfter = evalAfter?.pvs?.[0]?.score;
  const opponentMates = (score: EngineScore): boolean =>
    score.type === "mate" && (isWhite ? score.value < 0 : score.value > 0);
  if (!scoreAfter || opponentMates(scoreBefore) || !opponentMates(scoreAfter)) {
    return null;
  }
  // A forced mate for the mover counts as winning, whatever its distance.
  const whiteCp = scoreBefore.type === "mate" ? (isWhite ? 10000 : -10000) : scoreBefore.value;
  const ownCp = isWhite ? whiteCp : -whiteCp;
  if (ownCp < -999) return "Inaccuracy";
  if (ownCp < -700) return "Mistake";
  return "Blunder";
}
