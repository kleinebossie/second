/** Half moves without a capture or pawn move after which a search can reach the 50-move draw. */
const NEAR_DRAW_CLOCK = 80;

/**
 * True when the move clock can change the evaluation of a position. Everywhere else, two positions
 * that differ only in the clock have the same score.
 */
export function isNearFiftyMoveDraw(fen: string): boolean {
  return Number(fen.trim().split(/\s+/)[4]) >= NEAR_DRAW_CLOCK;
}
