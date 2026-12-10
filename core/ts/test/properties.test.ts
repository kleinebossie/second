import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildUserMessage,
  classifyVerdict,
  roundPct,
  scoreToWhiteCp,
  VALID_DETAILS,
  VALID_LEVELS,
  VALID_TASKS,
  winChanceSide,
  winChanceWhite,
} from "../src/index.js";

const STARTING_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const VALID_VERDICTS = new Set([
  "Best",
  "Only move",
  "Good",
  "Inaccuracy",
  "Mistake",
  "Blunder",
]);

describe("Core TypeScript property-based invariants", () => {
  it("winChanceSide satisfies symmetry and [0, 100] bounds for all centipawns", () => {
    fc.assert(
      fc.property(fc.integer({ min: -20000, max: 20000 }), (cp) => {
        const score = { type: "cp" as const, value: cp };
        const w = winChanceSide(score, true);
        const b = winChanceSide(score, false);
        expect(Number.isFinite(w)).toBe(true);
        expect(Number.isFinite(b)).toBe(true);
        expect(w).toBeGreaterThanOrEqual(0);
        expect(w).toBeLessThanOrEqual(100);
        expect(w + b).toBeCloseTo(100, 9);
        expect(roundPct(w)).toBeGreaterThanOrEqual(0);
        expect(roundPct(w)).toBeLessThanOrEqual(100);
      }),
      { numRuns: 200 }
    );
  });

  it("winChanceWhite is monotonically non-decreasing in centipawns", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        fc.integer({ min: -10000, max: 10000 }),
        (a, b) => {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          expect(winChanceWhite({ type: "cp", value: lo })).toBeLessThanOrEqual(
            winChanceWhite({ type: "cp", value: hi })
          );
        }
      ),
      { numRuns: 200 }
    );
  });

  it("mate scores strictly order shorter mates ahead of longer mates", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 200 }),
        (m1, m2) => {
          const [shortM, longM] = m1 <= m2 ? [m1, m2] : [m2, m1];
          const pShort = scoreToWhiteCp({ type: "mate", value: shortM });
          const pLong = scoreToWhiteCp({ type: "mate", value: longM });
          const nShort = scoreToWhiteCp({ type: "mate", value: -shortM });
          expect(pShort).toBeGreaterThanOrEqual(pLong);
          expect(pLong).toBeGreaterThan(0);
          expect(nShort).toBeLessThan(0);
        }
      ),
      { numRuns: 150 }
    );
  });

  it("classifyVerdict always produces a valid Verdict across arbitrary eval drops", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -2000, max: 2000 }),
        fc.integer({ min: -2000, max: 2000 }),
        fc.integer({ min: -2000, max: 2000 }),
        fc.boolean(),
        (cpBefore, cpSecond, cpAfter, playTop) => {
          const evalBefore = {
            fen: STARTING_FEN,
            pvs: [
              { score: { type: "cp" as const, value: cpBefore }, moves: ["e2e4"] },
              { score: { type: "cp" as const, value: cpSecond }, moves: ["d2d4"] },
            ],
          };
          const evalAfter = {
            fen: STARTING_FEN,
            pvs: [{ score: { type: "cp" as const, value: cpAfter }, moves: ["e7e5"] }],
          };
          const move = playTop ? "e2e4" : "d2d4";
          const verdict = classifyVerdict(evalBefore, evalAfter, move);
          expect(VALID_VERDICTS.has(verdict)).toBe(true);
        }
      ),
      { numRuns: 200 }
    );
  });

  it("buildUserMessage rejects any task, level, or detail outside the closed domain", () => {
    const ev = {
      fen: STARTING_FEN,
      pvs: [{ score: { type: "cp" as const, value: 15 }, moves: ["e2e4"] }],
    };
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }).filter((s) => !(VALID_TASKS as readonly string[]).includes(s)),
        (badTask) => {
          expect(() => buildUserMessage(badTask, "club", "short", STARTING_FEN, ev)).toThrow();
        }
      ),
      { numRuns: 50 }
    );
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }).filter((s) => !(VALID_LEVELS as readonly string[]).includes(s)),
        (badLevel) => {
          expect(() => buildUserMessage("explain_position", badLevel, "short", STARTING_FEN, ev)).toThrow();
        }
      ),
      { numRuns: 50 }
    );
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }).filter((s) => !(VALID_DETAILS as readonly string[]).includes(s)),
        (badDetail) => {
          expect(() => buildUserMessage("explain_position", "club", badDetail, STARTING_FEN, ev)).toThrow();
        }
      ),
      { numRuns: 50 }
    );
  });
});
