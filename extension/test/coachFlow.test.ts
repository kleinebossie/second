import { describe, expect, it } from 'vitest';
import { findFalseLink, findFiller, findLostThread, findMixedSides, findNoSide, type Owners, type Side } from '../src/core/coachFlow.js';
import type { Walk } from '../src/core/walkthrough.js';

/** "e4 e5 Nf3", with White first. */
const line = (kind: Walk['kind'], text: string, sans: string, first: Side = 'White'): Walk => {
  const other: Side = first === 'White' ? 'Black' : 'White';
  return { kind, text, moves: sans.split(' ').map((san, i) => ({ san, side: i % 2 === 0 ? first : other })) };
};
const owners: Owners = new Map([['h4', new Set<Side>(['White'])], ['Kg8', new Set<Side>(['Black'])], ['Ke2', new Set<Side>(['White'])]]);

describe('how the text tells its notes', () => {
  it('finds a second move that is not of the same side', () => {
    expect(findMixedSides('White follows with h4 and Kg8.', owners)).toEqual(['side White and Kg8']);
    expect(findMixedSides('White follows with h4 and then Ke2.', owners)).toEqual([]);
    expect(findMixedSides('White is better after h4 and Kg8.', owners)).toEqual([]);
  });

  it('knows a square from a move', () => {
    const lines = [line('next', 'White takes the square b4 away from the bishop on f8 with a3, and Black takes space in the centre with d5.', 'a3 d5')];
    expect(findLostThread('White takes away b4 with a3, and Black grabs space with d5.', '', lines)).toEqual([]);
    expect(findLostThread('White plays a3, then b4 to chase the bishop.', '', lines)).toContain('plan as played b4');
  });

  it('finds remarks without chess in them, unless the notes make them', () => {
    expect(findFiller('This line leads to a messy structure.', '')).toEqual(['filler']);
    expect(findFiller('White is slightly better, so expect e5.', '')).toEqual(['filler']);
    expect(findFiller('White plays e5 to win the knight.', '')).toEqual([]);
    expect(findNoSide("It's winning. Black should play Qxe4+.")).toHaveLength(1);
    expect(findNoSide("It's winning for White.")).toEqual([]);
  });

  it.each([
    ['White would hit the queen with Rf2 if Black had played Ne7.', []],
    ['White hits the queen with Rf2.', ['lost instead']],
  ])('wants to know that the better move was not played: %s', (text, problems) => {
    expect(findLostThread(text, '', [line('instead', 'With Ne7 instead, White attacks the queen on d2 with Rf2.', 'Ne7 Rf2', 'Black')])).toEqual(problems);
  });

  it('wants a reason, every step of an exchange and no plan told as a move', () => {
    const walk = line('next', 'After c6, Black attacks the pawn on c6 with Rc1, and White plays Rc5, which prepares Kg3. Black trades rooks on c5 with Rxc5, and White takes back with dxc5.', 'c6 Rc1 Rc5 Rxc5 dxc5');
    expect(findLostThread('Black plays Rc1, White plays Rc5, Black plays Rxc5, White plays dxc5.', '', [walk])).toEqual(['bare list']);
    expect(findLostThread('Black hits the pawn with Rc1, White plays Rc5, Black plays Rxc5, White plays dxc5, and then White plays Kg3 and Kf4.', '', [walk])).toContain('bare list');
    expect(findLostThread('Black hits the pawn with Rc1, and after Rxc5, White takes with dxc5.', '', [walk])).toEqual(['lost step Rc5']);
    expect(findLostThread('White plays Rc5, then plays Kg3. Black trades with Rxc5 and dxc5.', '', [walk])).toEqual(['plan as played Kg3']);
  });

  it('knows an attack from a win, and a discovered attack from a direct one', () => {
    const walk = line('next', 'White uncovers an attack on the bishop on g4 with Nd4. Black attacks the knight on d4 with c5.', 'Nd4 c5');
    expect(findLostThread('White hits the bishop with Nd4, but Black attacks the knight with c5.', '', [walk])).toEqual(['lost discovery']);
    expect(findLostThread('White opens an attack on the bishop with Nd4, but c5 wins the knight.', '', [walk])).toEqual(['takes the knight']);
  });

  it('finds causes that are turned around', () => {
    expect(findFalseLink('Bxe6 is a blunder because it leaves doubled pawns.', 'The move Bxe6 is a blunder. The best move is Bd3.')).toEqual(['false cause']);
    expect(findFalseLink('Ne2 was better, preventing Qxa6.', 'The best move is Ne2. After Ne2, Qa6 loses the queen to Qxa6.')).toEqual(['false stop']);
    expect(findFalseLink('Rd5 would have been winning for them.', 'It is the best move, and other moves are worse: after Rd5, Black would be winning.')).toEqual(['worse move as a chance']);
  });
});
