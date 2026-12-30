/** Reads the `info` lines of Stockfish. It scans the text once, because a search sends hundreds of them. */

import type { EngineScore } from '../types.js';

function isUciMoveSpan(line: string, start: number, end: number): boolean {
  const len = end - start;
  if (len !== 4 && len !== 5) return false;
  const f1 = line.charCodeAt(start);
  const r1 = line.charCodeAt(start + 1);
  const f2 = line.charCodeAt(start + 2);
  const r2 = line.charCodeAt(start + 3);
  if (
    f1 < 97 || f1 > 104 ||
    r1 < 49 || r1 > 56 ||
    f2 < 97 || f2 > 104 ||
    r2 < 49 || r2 > 56
  ) {
    return false;
  }
  if (len === 5) {
    const p = line.charCodeAt(start + 4);
    return p === 113 || p === 114 || p === 98 || p === 110; // q r b n
  }
  return true;
}

function parseIntSpan(line: string, start: number, end: number): number {
  if (start >= end) return NaN;
  let i = start;
  let sign = 1;
  const first = line.charCodeAt(i);
  if (first === 45) {
    sign = -1;
    i++;
  } else if (first === 43) {
    i++;
  }
  if (i >= end) return NaN;
  let val = 0;
  let hasDigit = false;
  for (; i < end; i++) {
    const d = line.charCodeAt(i) - 48;
    if (d < 0 || d > 9) break;
    val = val * 10 + d;
    hasDigit = true;
  }
  return hasDigit ? sign * val : NaN;
}

function spanEquals(line: string, start: number, end: number, target: string): boolean {
  const len = target.length;
  if (end - start !== len) return false;
  for (let i = 0; i < len; i++) {
    if (line.charCodeAt(start + i) !== target.charCodeAt(i)) return false;
  }
  return true;
}

export interface ParsedUciInfoLine {
  multiPvIndex: number;
  score: EngineScore;
  moves: string[];
  isBound: boolean;
  depth?: number;
  nps?: number;
}

export function parseUciInfoLineDetailed(
  line: string,
  isBlackToMove: boolean
): ParsedUciInfoLine | null {
  const len = line.length;
  let pos = 0;

  let multiPvIndex = 1;
  let scoreIsMate = false;
  let hasScore = false;
  let rawScoreVal = NaN;
  let isBound = false;
  let depth: number | undefined;
  let nps: number | undefined;
  let atPv = false;

  while (pos < len) {
    while (pos < len && line.charCodeAt(pos) <= 32) pos++;
    if (pos >= len) break;
    const start = pos;
    while (pos < len && line.charCodeAt(pos) > 32) pos++;
    const end = pos;
    const tokLen = end - start;
    const c0 = line.charCodeAt(start);

    if (tokLen === 5 && c0 === 100 && spanEquals(line, start, end, 'depth')) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos < len) {
        const aStart = pos;
        while (pos < len && line.charCodeAt(pos) > 32) pos++;
        const parsedDepth = parseIntSpan(line, aStart, pos);
        if (!Number.isNaN(parsedDepth) && parsedDepth >= 0) {
          depth = parsedDepth;
        }
      }
    } else if (tokLen === 3 && c0 === 110 && spanEquals(line, start, end, 'nps')) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos < len) {
        const aStart = pos;
        while (pos < len && line.charCodeAt(pos) > 32) pos++;
        const parsedNps = parseIntSpan(line, aStart, pos);
        if (!Number.isNaN(parsedNps) && parsedNps >= 0) {
          nps = parsedNps;
        }
      }
    } else if (tokLen === 7 && c0 === 109 && spanEquals(line, start, end, 'multipv')) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos < len) {
        const aStart = pos;
        while (pos < len && line.charCodeAt(pos) > 32) pos++;
        multiPvIndex = parseIntSpan(line, aStart, pos);
        if (Number.isNaN(multiPvIndex)) return null;
      }
    } else if (tokLen === 5 && c0 === 115 && spanEquals(line, start, end, 'score')) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos < len) {
        const tStart = pos;
        while (pos < len && line.charCodeAt(pos) > 32) pos++;
        const tEnd = pos;
        while (pos < len && line.charCodeAt(pos) <= 32) pos++;
        if (pos < len) {
          const vStart = pos;
          while (pos < len && line.charCodeAt(pos) > 32) pos++;
          const vEnd = pos;
          if (tEnd - tStart === 2 && line.charCodeAt(tStart) === 99 && line.charCodeAt(tStart + 1) === 112) {
            scoreIsMate = false;
          } else if (spanEquals(line, tStart, tEnd, 'mate')) {
            scoreIsMate = true;
          } else {
            return null;
          }
          rawScoreVal = parseIntSpan(line, vStart, vEnd);
          if (Number.isNaN(rawScoreVal)) return null;
          hasScore = true;
        }
      }
    } else if (
      tokLen === 10 &&
      ((c0 === 117 && spanEquals(line, start, end, 'upperbound')) ||
        (c0 === 108 && spanEquals(line, start, end, 'lowerbound')))
    ) {
      isBound = true;
    } else if (tokLen === 2 && c0 === 112 && line.charCodeAt(start + 1) === 118) {
      atPv = true;
      break;
    }
  }

  if (!hasScore) {
    return null;
  }

  // Convert side-to-move score to White score (avoiding -0 on cp 0 / mate 0)
  const scoreValue = isBlackToMove && rawScoreVal !== 0 ? -rawScoreVal : rawScoreVal;
  const score: EngineScore = {
    type: scoreIsMate ? 'mate' : 'cp',
    value: scoreValue,
  };

  const moves: string[] = [];
  if (atPv) {
    while (pos < len) {
      while (pos < len && line.charCodeAt(pos) <= 32) pos++;
      if (pos >= len) break;
      const start = pos;
      while (pos < len && line.charCodeAt(pos) > 32) pos++;
      if (isUciMoveSpan(line, start, pos)) {
        moves.push(line.slice(start, pos));
      } else {
        break;
      }
    }
  }

  return {
    multiPvIndex,
    score,
    moves,
    isBound,
    ...(depth !== undefined ? { depth } : {}),
    ...(nps !== undefined ? { nps } : {}),
  };
}

/**
 * Parses a UCI 'info' line and extracts multiPv, score, and moves.
 * Normalizes score to White perspective if isBlackToMove is true.
 */
export function parseUciInfoLine(
  line: string,
  isBlackToMove: boolean
): { multiPvIndex: number; score: EngineScore; moves: string[] } | null {
  const parsed = parseUciInfoLineDetailed(line, isBlackToMove);
  if (!parsed) return null;
  return {
    multiPvIndex: parsed.multiPvIndex,
    score: parsed.score,
    moves: parsed.moves,
  };
}
