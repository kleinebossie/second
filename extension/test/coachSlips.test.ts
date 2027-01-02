import { describe, expect, it } from 'vitest';
import type { CoachInput } from '../src/core/coachNotes.js';
import { findNextSlips, findShortSlips } from '../src/core/coachSlips.js';
import type { Walk } from '../src/core/walkthrough.js';

/** Sentences of the model that reviewers called wrong, with the notes behind them. */
const inputOf = (part: Partial<CoachInput>): CoachInput => ({ fenBefore: '', uci: '', san: 'Qb4+', side: 'Black', bestSan: 'Qxf2+', verdict: 'Good', source: '', facts: [], ...part }) as CoachInput;

describe('slips in the short text', () => {
  it.each<[string, string, Partial<CoachInput>]>([
    ['played as a wish', 'Black wants to give a check with Qb4+, but White is still winning.', {}],
    ['played as better', 'Black would have been clearly better if they had played Bxf5.', { san: 'Bxf5', bestSan: 'gxf5' }],
    ['blocks the check', 'Go for c4 to step out of check.', { san: 'c4', bestSan: 'c4', isPosition: true }],
    ['each other', 'After Nxh5, both the c4 and f4 bishops are targeting each other.', { san: 'Qxh5', side: 'White', source: 'After Nxh5, Black attacks the bishops on c4 and f4 at the same time, and White can only save one.' }],
    ['leaves it there', 'White can play Be3 to attack the rook, and if Black leaves it there, White picks up a7 with Bxa7.', { san: 'Rd4', side: 'Black', source: 'The move Rd4 is a mistake because it lets White play Be3, which attacks the rook on d4. When the rook leaves, White wins the pawn on a7 behind it with Bxa7.' }],
    ['threat as gain', 'White can win a bishop for a pawn with Rxc7.', { san: 'Rxc7', side: 'White', source: 'Rxc7 threatens Bg7+, which would win a bishop for a pawn.' }],
    ['lost Nd5', 'White can then reply with Qb5 to target the queen and bishop.', { source: "White's best reply is Qb5, to follow with Nd5, which attacks the queen on f6 and the bishop on b6 at once." }],
    ['odd words', 'Black should play Qg4 to pick up a pawn, even if Qxh5 follows.', {}],
    ['has a tag', 'Qb4+ gives a check. </think> Qb4+ gives a check.', {}],
    ['in danger', 'Qe2 puts the queen in danger.', { san: 'Qe2', source: 'Qe2 moves the queen out of danger.' }],
    ['takes its own', 'Black plays Bxh2+ to open up the king by taking that bishop.', { source: 'It lets Black play Bxh2+, which gives up the bishop to open up the king.' }],
    ['mate as check', 'Black can play f6 to stop the mate with Qc8+.', { source: 'f6 stops the threat of checkmate with Qc8#.' }],
    ['two moves', 'Black takes on d6 with Rxd6, then White takes back with Bxd6 and follows up with Qxd6+.', { source: 'Rxd6 takes the pawn on d6, and White takes back with Bxd6. Then Qxd6+ takes the bishop there.' }],
    ['which move', 'Black misses Nb4. Instead, Bb4 is a blunder, and Black would be better with that move.', { san: 'Bb4', bestSan: 'Nb4' }],
    ['attack turned around', 'White takes the knight on d5 to harass the rook on c3.', { san: 'Nxd5', source: 'Nxd5 takes the knight on d5 that attacks the rook on c3.' }],
    ['mistake that helps', 'g6 is a blunder that keeps Black winning.', { san: 'g6', bestSan: 'Nb4' }],
    ['later as now', "White's isolated pawn is a real problem now.", { san: 'b3', side: 'White', source: 'The move b3 is a mistake because it lets Black play c5. Later, White is left with an isolated pawn on d4.' }],
    ['later as now', 'After a6, White controls the center with pawns on c4 and d4.', { san: 'a6', side: 'Black', source: 'The move a6 is an inaccuracy. Later, White controls the centre with the pawns on c4 and d4.' }],
    ['no condition for Be2', 'Black should have played Qxe6, which would have allowed Be2 to fork the queen and rook.', { san: 'Rxe6', side: 'Black', bestSan: 'Qxe6', source: 'After Qxe6, if White plays Qd3, Be2 forks the queen on d3 and the rook on f1.' }],
    ['own pieces', "Black's best response is Nxf2 to fork their own rooks.", { san: 'Bxc7', side: 'White', source: "Black's best reply is Nxf2." }],
    ['reply of the wrong side', "White's best response is cxd5.", { san: 'Bf4', side: 'White', source: "Black's best reply is cxd5, which takes the pawn on d5." }],
    ['take back turned around', "Since the h3 pawn can't take back, the rook on h1 will be falling.", { source: 'It lets Black play h5, which attacks the pawn on g4. The pawn on h3 cannot take back, because the rook on h1 would fall.' }],
    ['take back in the wrong line', "Black can play c5, and the a6 pawn can't take back because the rook would fall. a4 was better.", { san: 'Qxd4', side: 'White', bestSan: 'a4', source: 'The move Qxd4 is a blunder. It lets Black play c5. The best move is a4, which attacks the pawn on b5. The pawn on a6 cannot take back, because the rook on a8 would fall.' }],
    ['that loses', "Black's better off playing Rhd8. That would've lost a rook to Rxd1+.", { san: 'h5', bestSan: 'Rhd8', source: 'After Rhd8, Rd1 loses a rook to Rxd1+.' }],
    ['who wins', "Black can't take it with Qxd6 because it wins the queen.", { san: 'c5', bestSan: 'Bc6', source: 'After Rd6, Black cannot take the rook on d6 with Qxd6, because Qxd6 wins the queen.' }],
    ['who protects', 'Rae1 was better because it protects the queen.', { san: 'Rfe1', side: 'White', bestSan: 'Rae1', source: 'After Rae1, White can take the knight, because the rook on f1 protects the queen on f4.' }],
    ['answer turned around', 'Nb5 blocks that b4 pawn, and White can answer a5 with b5.', { san: 'Nb5', side: 'White', bestSan: 'Bg5', source: 'The move Nb5 is a mistake. It blocks the pawn on b4, so White cannot answer a5 with b5. Black is now slightly better.' }],
    ['best reply doubted', "White can challenge the f5 pawn with g4, but it's not the most accurate.", { san: 'b6', bestSan: 'h6', source: "White's best reply is g4, which challenges the pawn on f5." }],
    ['protected once', "White's d4 pawn is now unprotected.", { san: 'Qxf3', side: 'White', source: 'It leaves the pawn on d4 without enough protection.' }],
    ['lost the pawns', "White's best response is a3.", { san: 'O-O-O', bestSan: 'O-O', source: "White's best reply is a3, and later White pushes the pawns towards the black king." }],
    ['stays what it was not', 'Bb4+ just lets White stay winning after Nc3.', { san: 'Bb4+', side: 'Black', source: 'The move Bb4+ is a blunder. White is now winning.' }],
    ['order turned around', 'Black should have played e5, which would allow d4 only after e4 hits the knight.', { san: 'Nf6', side: 'Black', bestSan: 'e5' }],
    ['pawn on the last row', 'Nxc7+ is a fork that grabs the rook and pawn on a8.', { san: 'Qe2', side: 'White' }],
    ['odd words', 'White will take with Qxd8+ after the rook is gone.', { san: 'Rh7', side: 'Black' }],
    ['wrong castling', "White's long castle just hangs the bishop.", { san: 'O-O', side: 'White' }],
    ['standing of best', 'd5 was better to stop that fork, but White is still winning.', { san: 'Bg7', side: 'Black', bestSan: 'd5', source: 'The best move is d5, although White is still clearly better.' }],
    ['best is not best', "White's best response is Nxd5, but it's not the strongest.", { san: 'Nd5', side: 'Black', bestSan: 'e5', source: "White's best reply is Nxd5." }],
    ['lost what', 'After Bd5, the queen is attacked and will be lost.', { san: 'Qxe4', side: 'White', bestSan: 'Qc3', source: 'The move Qxe4 is a blunder because it loses a rook for a pawn after Bd5. Bd5 attacks the queen on e4.' }],
    ['grammar', "White trades knights and leaves Black with doubled pawns that can't castle later.", { san: 'Na6', side: 'Black' }],
    ['who loses', 'White should have played d4, which keeps White clearly better and loses the exchange after Ree2.', { san: 'Bxa6', bestSan: 'd4' }],
    ['before its own move', 'Black should play Qg4 to grab a pawn before Qxh5 comes in.', { san: 'Qg4', source: 'The best move is Qg4, which wins a pawn, because Qxh5 comes next.' }],
    ['only survives', 'Take the knight with Nxe5 to stay in the game.', { san: 'Nxe5', source: 'White is up a pawn, but Black is winning.' }],
    ['who loses', 'White should have played d4 to hit c5, which would lose the exchange after Bxe2.', { san: 'Bxa6', side: 'White', bestSan: 'd4', source: 'The best move is d4, which attacks the pawn on c5. After d4, Ree2 loses the exchange to Bxe2.' }],
    ['side of Rxb2', 'Black can play Rf2+, and then White can just take on b2 with Rxb2.', { san: 'Kh2', side: 'White', bestSan: 'Rf1', source: 'It lets Black play Rf2+, which gives check and then takes the pawn on b2 with Rxb2 now that the king has left g1.' }],
    ['loss as chance', 'By playing Rg8, Black misses a chance to grab a pawn.', { san: 'Rg8', bestSan: 'Qg4', source: 'The move Rg8 is an inaccuracy because it loses a pawn.' }],
    ['from where', 'White can play c3 and chase the queen away from b6.', { san: 'Qd4', bestSan: 'Qa5', source: 'It lets White play c3, which chases the queen back to b6.' }],
    ['White is not worse', 'Nc6 would have been better to keep White only slightly worse.', { san: 'c6', bestSan: 'Nc6', source: 'The best move is Nc6, although White is still slightly better.' }],
    ['attack turned around', 'Black takes with Rxb3 since the queen was already targeting it.', { san: 'Bxd5', side: 'White', source: 'The queen on b3 was already under attack, and Black takes it with Rxb3.' }],
    ['grammar', 'If Black takes with Nxb8, White plays Rd8# is the end of it.', { san: 'Qb8+', side: 'White' }],
    ['grammar', 'If Black takes with Nxb8, White follows up with Rd8# is the end of the game.', { san: 'Qb8+', side: 'White' }],
    ['check is no mate', 'If Black tries Nxe4, Bxf7+ is mate.', { san: 'Nf6', source: "White's best reply is Qb3, which threatens checkmate, starting with Bxf7+." }],
    ['check is no mate', 'If Black tries Nxe4, Bxf7+ leads to immediate mate.', { san: 'Nf6', source: "White's best reply is Qb3, which threatens checkmate, starting with Bxf7+." }],
    ['odd words', 'Qd7 would have stopped the threat and kept White only clearly better.', { san: 'Nf6' }],
    ['blames the development', 'Developing those two minor pieces while playing b5 is a mistake.', { san: 'b5', source: 'The move b5 is an inaccuracy. It does not help development while 2 minor pieces are still at home.' }],
    ['starts with another', 'White misses a mate in 4 with Qd5 starting Ka4.', { san: 'Ka4', side: 'White', source: 'Ka4 misses a mate in 4, starting with Qd5.' }],
    ['lost Qa6', 'White should play Ne2, which would lose the queen after Qxa6.', { san: 'Ne2', side: 'White', source: 'The best move is Ne2. After Qa6, Black loses the queen and a knight to Qxa6.' }],
    ['allows, not stops', 'White should play Ne2, forbidding Qxa6 from taking the queen.', { san: 'Ne2', side: 'White', source: 'The best move is Ne2. After Qa6, Black loses the queen and a knight to Qxa6.' }],
    ['Kxf2 takes another piece', "That's why Rxf2 is the only good choice to take the queen with Kxf2.", { san: 'Rxf2', source: 'Rxf2 takes the queen on f2, and White takes back with Kxf2.' }],
    ['attacks its own c2', 'White takes the knight with Nxd4 to harass that c2 pawn.', { san: 'Nxd4', side: 'White', source: 'Nxd4 takes the knight on d4 that attacks the pawn on c2, and Black takes back with Bxd4.' }],
    ['better or losing', 'Nd7 was better to challenge that knight, which would have kept White better instead of losing.', { san: 'Qg7', bestSan: 'Nd7' }],
    ['stays what it was not', 'Qa5+ is an inaccuracy, allowing White to stay clearly better.', { san: 'Qa5+', bestSan: 'Nd7', source: 'The best move is Nd7, which keeps the position about equal.' }],
    ['White had the lead', 'Black missed Kxg7, but Rc8 lets White take the lead and win.', { san: 'Rc8', bestSan: 'Kxg7', source: 'White is now winning. With Kxg7, White would be better, but not winning.' }],
    ['not in the notes', 'Developing two minor pieces while playing Ng4 is difficult.', { san: 'Ng4', source: 'Ng4 does not help development.' }],
  ])('finds %s', (problem, text, input) => {
    expect(findShortSlips(text, inputOf(input))).toContain(problem);
  });

  it('accepts the same words when they are right', () => {
    expect(findShortSlips('Go for Kf1 to step out of check.', inputOf({ san: 'Kf1', isPosition: true }))).toEqual([]);
    expect(findShortSlips('Black wanted to give a check with Qb4+.', inputOf({}))).toEqual([]);
    expect(findShortSlips('It lets White play d6 and follow up with Rd2.', inputOf({ source: "White's best reply is d6, to follow with Rd2." }))).toEqual([]);
  });
});

describe('slips in the longer text', () => {
  const walkOf = (text: string, ...sans: string[]): Walk => ({ kind: 'next', text, moves: sans.map((san, i) => ({ san, side: i % 2 ? 'Black' : 'White' })) });
  const file = walkOf('White moves the queen out of danger with Qh4, and Black takes the open d-file with Rd8.', 'Qh4', 'Rd8');
  const back = walkOf('White takes the pawn on f7 with Rxf7, and Black takes the queen on d7 with Rxd7.', 'Rxf7', 'Rxd7');
  const stop = walkOf('Black plays f6 and stops the threat of checkmate with Qc8#, and White wins a knight with Qc8+.', 'f6', 'Qc8+');
  const gap = walkOf('Black attacks the bishop on d5 with c6, and White attacks the knight on e5 with d4. Black takes the bishop on d5 with cxd5.', 'c6', 'd4', 'cxd5');
  const push = walkOf('White pushes a pawn towards the black king with h4, and Black plays Qd6 and offers a queen trade with Qd6.', 'h4', 'Qd6');

  const king = walkOf('White plays f3, which makes room for Kf2, and Black plays Qd8.', 'f3', 'Qd8');
  const offer = walkOf('White blocks the check and offers a queen trade with Qd2, and Black attacks the queen on d2 with Ne4. White trades queens with Qxc3.', 'Qd2', 'Ne4', 'Qxc3');

  const tuck = walkOf('White attacks the pinned knight on f3 with Ne5, and Black tucks the king away on h1 with Kh1.', 'Ne5', 'Kh1');
  const save = walkOf('White moves the queen out of danger with Qb3, and Black takes the bishop on h6 with Nxh6.', 'Qb3', 'Nxh6');
  const trade = walkOf('White offers a queen trade with Qg3, and Black trades queens with Qxg3+. White takes back with Kxg3.', 'Qg3', 'Qxg3+', 'Kxg3');
  const pin = walkOf('White blocks the pawn on c4 with c5, and Black pins the knight on c6 to the king with Bb5.', 'c5', 'Bb5');

  it.each<[string, string, Walk]>([
    ['it is not the bishop', 'White plays Qb3 to save the queen, but Black just takes it with Nxh6.', save],
    ['no check', 'White plays Qg3+ to offer a trade, and Black trades with Qxg3+.', trade],
    ['wrong order', 'White offers a queen trade with Qg3, and Black trades with Qxg3+ after Kxg3.', trade],
    ['tucks what', 'White hits the knight with Ne5, and Black plays Kh1 to tuck it away.', tuck],
    ['which knight', 'White plays c5, then Black follows up with Bb5 to pin that knight.', pin],
    ['which pawn', 'White plays c5 to block that pawn, and Black plays Bb5.', pin],
    ['blocks what', 'White blocks it with c5, and Black plays Bb5.', pin],
    ['takes a move', 'White takes Rxf7 with Rxf7, and Black plays Rxd7.', back],
    ['grammar', 'White can plays Rxf7, and Black takes the queen with Rxd7.', back],
    ['told twice', 'White plays Rxf7, and Black plays Rxd7 before Black plays Rxd7.', back],
    ['room for the other', 'White plays f3, giving Black room to move the king, and Black plays Qd8.', king],
    ['wrong offer', 'White blocks with Qd2 and Black plays Ne4, then White offers a queen trade with Qxc3.', offer],
    ['wrong order', 'White plays Qd2. Then White plays Qxc3 after Black plays Ne4.', offer],
    ['told twice', 'White plays Qd2 and Black plays Ne4, then White plays Qxc3. White plays Qd2, Black plays Ne4 and White plays Qxc3.', offer],
    ['takes nothing', 'White plays Qh4 and Black takes with Rd8.', file],
    ['to a move', 'White moves the queen to Qh4, then Black plays Rd8.', file],
    ['empty aim', 'White plays Qh4 to keep the pressure, then Black plays Rd8.', file],
    ['takes back nothing', 'White takes on f7 with Rxf7, and Black takes back with Rxd7.', back],
    ['wrong stop', 'Black plays f6. White then plays Qc8+ to win a knight and stop the mate on c8.', stop],
    ['left out d4', 'Black plays c6 and later takes the bishop with cxd5.', gap],
    ['attacks the king', 'White pushes h4 to attack the king, and Black plays Qd6.', push],
    ['trade is only offered', 'White pushes h4 and Black trades queens with Qd6.', push],
    ['castles twice', 'White castles O-O and Black plays Qd6.', push],
    ['same side twice', 'Black takes with Nxe5, Black plays dxe5.', walkOf('White takes the pawn on e5 with Nxe5, and Black takes back with dxe5.', 'Nxe5', 'dxe5')],
    ['takes another', 'White goes for the c5 pawn, which Black takes with Qxg5.', walkOf('White attacks the pawn on c5 with b4, and Black takes the pawn on g5 with Qxg5.', 'b4', 'Qxg5')],
    ['steps out of what', 'White plays b4, and Black steps out with Kf8.', walkOf('White gives a check with Bb4+, and Black steps out of the check with Kf8.', 'Bb4+', 'Kf8')],
    ['leading to a move', 'White plays Rd1, leading to Bh4.', walkOf('White plays Rd1, and Black plays Bh4.', 'Rd1', 'Bh4')],
    ['two moves', 'White takes with Qxg6+ using Qf7.', walkOf('White takes the pawn on g6 with Qxg6+. Black blocks the check with Qf7.', 'Qxg6+', 'Qf7')],
    ['king gives check', 'Black tries to check again with Kb8.', walkOf('White gives check with Rg7+, and Black steps out of the check with Kb8.', 'Rg7+', 'Kb8')],
    ['no move f5', 'White takes on e5 with Bxe5, and Black plays f5.', walkOf('White takes the knight on e5 with Bxe5, and Black takes back with fxe5.', 'Bxe5', 'fxe5')],
    ['wins the price', 'White plays Kh3 and threatens Rd5 to win a pawn.', walkOf('White plays Kh3 and threatens to win a rook for a pawn with Rd5.', 'Kh3')],
    ['invented try', 'White stops it with Qf3 when Black tries to push c5.', walkOf('White stops Black from playing c5 with Qf3.', 'Qf3')],
  ])('finds %s', (problem, text, walk) => {
    expect(findNextSlips(text, '', [walk])).toContain(problem);
  });

  it('finds who drives a piece away', () => {
    expect(findNextSlips('White can play Bh6 to drive the bishop away, and Black plays Re8.', '', [walkOf('White moves the bishop out of danger and attacks the rook on f8 with Bh6. Black plays Re8.', 'Bh6', 'Re8')])).toContain('drives away its own bishop');
  });

  it('accepts the same words when they are right', () => {
    expect(findNextSlips('White saves the queen with Qh4, then Black takes the open d-file with Rd8.', '', [file])).toEqual([]);
    expect(findNextSlips('Black stops the mate with f6, but White wins a knight with Qc8+.', '', [stop])).toEqual([]);
    expect(findNextSlips('White plays Qb3 but leaves the bishop, and Black just takes it with Nxh6.', '', [save])).toEqual([]);
    expect(findNextSlips('White hits c4 with c5, and Black plays Bb5 to pin that knight on c6.', '', [pin])).toEqual([]);
    expect(findNextSlips('White takes back with Rxf7, and Black takes the queen with Rxd7.', 'Black played Bxf7+.', [back])).toEqual([]);
  });
});
