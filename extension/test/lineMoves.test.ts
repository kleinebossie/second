import { describe, expect, it } from 'vitest';
import { replayGame } from '../src/core/gameReview.js';
import { readLineMoves } from '../src/core/lineMoves.js';

const fensOf = (moves: string, fen?: string): string[] => {
  const last = replayGame(moves.split(' '), fen)!.at(-1)!;
  return [last.fenBefore, last.fenAfter];
};
const movesOf = (fens: string[], text: string) => readLineMoves(fens, text).filter((part) => part.move);

describe('readLineMoves', () => {
  const fens = fensOf('e4 e5 Nf3 Nc6 Bc4 Nf6');

  it('keeps the text, and starts after the played move or before it', () => {
    const reply = '4. Ng5 d5 5. exd5 Nxd5';
    expect(readLineMoves(fens, reply).map((part) => part.text).join('')).toBe(reply);
    expect(movesOf(fens, reply).map(({ text, move }) => [text, move!.from, move!.to])).toEqual([['Ng5', 'f3', 'g5'], ['d5', 'd7', 'd5'], ['exd5', 'e4', 'd5'], ['Nxd5', 'f6', 'd5']]);
    expect(movesOf(fens, '3... Bc5 4. O-O')).toHaveLength(2);
    expect(movesOf(fens, '3... Bc5 4. O-O')[0].move!.fen).toMatch(/^r1bqk1nr\/pppp1ppp\/2n5\/2b1p3/);
  });

  it('lets one side skip its turn in a threat', () => {
    const parts = movesOf(fens, '4. Ng5, then Nxf7 Qe7');
    expect(parts.map((part) => part.text)).toEqual(['Ng5', 'Nxf7', 'Qe7']);
    expect(parts[2].move!.fen).toMatch(/^r1b1kb1r\/ppppqNpp/);
  });

  it('reads a sentence around the line', () => {
    const parts = movesOf(fensOf('e4 e5 Qh5 Nc6 Bc4 Nf6'), '3... Nf6 allows mate in 1: 4. Qxf7#');
    expect(parts.map((part) => part.text)).toEqual(['Nf6', 'Qxf7#']);
  });

  it('stops at a move that is not possible, and at a line from somewhere else', () => {
    expect(movesOf(fens, '4. Ng5 Rxa1 5. d4')).toHaveLength(1);
    expect(movesOf(fens, '9. Ng5 d5')).toHaveLength(0);
    expect(movesOf([], 'No moves here')).toHaveLength(0);
  });
});
