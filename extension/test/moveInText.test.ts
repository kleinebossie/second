import { describe, expect, it } from 'vitest';
import { resolveSanToSquares } from '../src/core/analysisInsights.js';
import { findMoveInText, type TextMoment } from '../src/core/moveInText.js';

const moment = (fenBefore: string, san: string, linesBefore: string[][] = [], linesAfter: string[][] = []): TextMoment => {
  const { fenAfter, uci } = resolveSanToSquares(fenBefore, san)!;
  return { fenBefore, fenAfter, moveUci: uci, linesBefore, linesAfter };
};
const squares = (found: ReturnType<typeof findMoveInText>) => found && `${found.from}${found.to}${found.fen ? ' later' : ''}`;

describe('findMoveInText', () => {
  // Both sides can take on d5 with a knight
  const both = 'r1bqkb1r/ppp1pppp/5n2/3p4/8/2N2N2/PPPPPPPP/R1BQKB1R w KQkq - 0 5';

  it('takes the piece of the side that the text means, when both can make the move', () => {
    const played = moment(both, 'Nxd5');
    expect(squares(findMoveInText(played, 'Nxd5', "Black's pawn on d5 is gone after "))).toBe('c3d5');
    expect(squares(findMoveInText(played, 'Nxd5', "Black's pawn on d5 is gone after Nxd5, which Black will meet with "))).toBe('f6d5');
  });

  it('takes a move that the text does not recommend as the answer of the other side', () => {
    const fen = 'rnbqkb1r/pppppppp/5n2/8/8/2N5/PPPPPPPP/R1BQKBNR b KQkq - 0 2';
    const played = moment(fen, 'Nd5', [['e7e5', 'e2e4']]);
    expect(squares(findMoveInText(played, 'Nxd5', 'White can just take with '))).toBe('c3d5');
  });

  it('follows the notation: only one of the two is a capture', () => {
    const fen = '4k3/8/8/8/4n3/5N2/8/4K3 w - - 0 1';
    const played = moment(fen, 'Ng5');
    expect(squares(findMoveInText(played, 'Nxg5', 'You can just take that knight with '))).toBe('e4g5');
    expect(squares(findMoveInText(played, 'Ng5', "White's "))).toBe('f3g5');
  });

  it('shows a threat of the piece that just moved on the board itself', () => {
    const played = moment('4k3/8/8/2b5/8/8/3B4/4K3 w - - 0 1', 'Be3');
    expect(squares(findMoveInText(played, 'Bxc5', 'Be3 threatens '))).toBe('e3c5');
  });

  it('gives the later position for a move that is not possible yet', () => {
    // From a real game: 12... Nfe4 13. Qxg7+ Kxg7
    const fen = 'r4rk1/pp2ppbp/3p1np1/q1nP4/3Q2b1/2N2N2/PPPBBPPP/2KR3R b - - 4 12';
    const played = moment(fen, 'Qb6', [['f6e4', 'd4g7', 'g8g7', 'c3e4', 'a5a2']]);
    expect(squares(findMoveInText(played, 'Nfe4', 'Black missed a huge opportunity with '))).toBe('f6e4');
    const found = findMoveInText(played, 'Kxg7', 'Black missed a huge opportunity with Nfe4 and ');
    expect(squares(found)).toBe('g8g7 later');
    expect(found!.fen).toMatch(/^r4r2\/pp2ppkp/);
    expect(findMoveInText(played, 'Rh7', '')).toBeNull();
  });

  it('follows the line that the text is about', () => {
    // 1. e4 e5 2. Nf3 Nf6 3. Nxe5 Nxe4 4. Qe2 Nf6. A knight takes on d8 in both lines
    const moment = {
      fenBefore: 'rnbqkb1r/pppp1ppp/8/4N3/4n3/8/PPPPQPPP/RNB1KB1R b KQkq - 1 4',
      fenAfter: 'rnbqkb1r/pppp1ppp/5n2/4N3/8/8/PPPPQPPP/RNB1KB1R w KQkq - 2 5',
      moveUci: 'e4f6',
      linesBefore: [['d7d6', 'e5f7', 'e8f7', 'e2e4'], ['a7a6', 'e5f7', 'a6a5', 'f7d8']],
      linesAfter: [['e5c6', 'f8e7', 'c6d8']],
    };
    expect(findMoveInText(moment, 'Nxd8', 'After Nf6, White plays Nc6+ and then ')).toMatchObject({ from: 'c6', to: 'd8' });
    expect(findMoveInText(moment, 'Nxd8', 'Nf6 allows Nc6+. White then wins the queen with ')).toMatchObject({ from: 'c6', to: 'd8' });
    expect(findMoveInText(moment, 'Nxd8', 'On a6, White has Nxf7 and then ')).toMatchObject({ from: 'f7', to: 'd8' });
  });
});
