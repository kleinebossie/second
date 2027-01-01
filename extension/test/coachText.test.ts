import { describe, expect, it } from 'vitest';
import { checkCoachText, checkNextText } from '../src/core/coachCheck.js';
import { type CoachInput, formatCoachPrompt, formatNextNotes, formatNotes, PROMPT_START } from '../src/core/coachNotes.js';
import { mendCoachText, tidyCoachText } from '../src/core/coachTidy.js';
import type { Walk } from '../src/core/walkthrough.js';
import texts from './helpers/coachTexts.json' with { type: 'json' };

// Bf4 leaves the pawn on e4 to the bishop on f5
const MOVE: CoachInput = {
  fenBefore: 'rn1qkbnr/ppp1pppp/8/5b2/3PP3/8/PP3PPP/RNBQKBNR w KQkq - 0 4',
  uci: 'c1f4',
  san: 'Bf4',
  side: 'White',
  bestSan: 'Bd3',
  verdict: 'Mistake',
  source: 'The move Bf4 is a mistake because it loses a pawn. The pawn on e4 was already under attack, and Black takes it with Bxe4. The best move is Bd3, which protects the pawn on e4 and keeps White slightly better.',
  facts: [],
};

describe('notes for the model', () => {
  it('sorts the text from code by what each sentence is for', () => {
    expect(formatNotes(MOVE)).toBe(
      [
        'White played Bf4, a mistake.',
        'MAIN POINT: The move Bf4 is a mistake because it loses a pawn. The pawn on e4 was already under attack, and Black takes it with Bxe4.',
        'BETTER MOVE: The best move is Bd3, which protects the pawn on e4 and keeps White slightly better.',
      ].join('\n')
    );
  });

  it('knows who plays a move that the other side cannot answer', () => {
    const source = 'The move Nb5 is a mistake. It blocks the pawn on b4, so White cannot answer a5 with b5. Black is now slightly better. The best move is Bg5, which pins the knight on f6 to the queen and keeps White slightly better.';
    const input: CoachInput = { ...MOVE, fenBefore: 'r1bqk2r/ppp2ppp/1bn2n2/3p4/1P1P1B2/P1N1P3/5PPP/R2QKBNR w KQkq - 1 9', uci: 'c3b5', san: 'Nb5', bestSan: 'Bg5', source };
    const better = 'Black is slightly better now, but Bg5 was a better choice to pin the f6 knight against the queen and keep White slightly better.';
    expect(checkCoachText(input, `Nb5 blocks that b4 pawn, which means White can't even play b5 in answer to a5. ${better}`)).toEqual([]);
    expect(checkCoachText(input, `Nb5 blocks that b4 pawn, which means White can't even play a5. ${better}`)).toContain('subject White a5');
  });

  it('leaves out a reply without a purpose, and every reply next to a better move', () => {
    const good = { ...MOVE, verdict: 'Good' };
    expect(formatNotes({ ...good, source: "Bf4 develops the bishop. Black's best reply is e6." })).not.toContain('REPLY');
    const source = "Bf4 develops the bishop. Black's best reply is Bxe4, which takes the pawn on e4.";
    expect(formatNotes({ ...good, source })).toContain('REPLY (optional)');
    expect(formatNotes({ ...good, source: `${source} Bd3 is just as good.` })).not.toContain('REPLY');
  });

  it('makes the reply the main point when a mistake has no other reason', () => {
    // Real game: the queen goes to a4 and then gives check on a7
    const source = "The move exd4 is a blunder. White's best reply is Qa4, to follow with Qa7+. White is now winning. The best move is e4, which attacks the bishop on d3.";
    const input: CoachInput = { ...MOVE, fenBefore: '1k1r1b1r/1bp1qppp/1p3n2/1N1pp3/1P1P4/P2BP3/3P1PPP/R1BQ1RK1 b - - 0 13', uci: 'e5d4', san: 'exd4', side: 'Black', bestSan: 'e4', verdict: 'Blunder', source };
    expect(formatNotes(input)).toContain("MAIN POINT: The move exd4 is a blunder. White's best reply is Qa4, to follow with Qa7+.\n");
    expect(checkCoachText(input, 'Black just blundered with exd4. e4 was much stronger because it attacks the bishop on d3. White is now winning.')).toContain('lost Qa4');
    expect(checkCoachText(input, 'After exd4, White can play Qa4 and follow up with Qa7+, so White is now winning. Black should have played e4 to attack the bishop on d3.')).toEqual([]);
    expect(formatNotes({ ...input, source: source.replace('Qa4, to follow with Qa7+', 'Qa4, which is the only legal move') })).toContain('REPLY (optional)');
    expect(checkCoachText({ ...input, source: source.replace('Qa4, to follow with Qa7+', 'f3, which challenges the pawn on e4') }, 'Black just blundered with exd4. e4 was much stronger because it attacks the bishop on d3. White is now winning.')).toContain('lost f3');
  });

  it('knows that both sides can play f6', () => {
    const source = 'The move Ne5 is a blunder because it lets Black play f6, which attacks the knight on e5. Now the position is about equal. The best move is f5, which threatens to win the queen with f6 and keeps White winning.';
    const input: CoachInput = { ...MOVE, fenBefore: 'r4rk1/pbn1qppp/4p3/1p6/1PNN1P2/P1P3QP/6P1/4RRK1 w - - 0 24', uci: 'c4e5', san: 'Ne5', bestSan: 'f5', verdict: 'Blunder', source };
    expect(checkCoachText(input, 'Black can just play f6 to attack that knight because White played Ne5. The position is equal now, but White should have played f5 to threaten the queen with f6.')).toEqual([]);
  });

  it('keeps the king in an attack on the king', () => {
    const source = 'The move exd4 is a blunder because it does not stop Qa4, which joins the knight on b5 in the attack on the king. White is now winning. The best move is e4, which threatens to win a bishop with exd3, although White is still slightly better.';
    const input: CoachInput = { ...MOVE, fenBefore: '1k1r1b1r/1bp1qppp/1p3n2/1N1pp3/1P1P4/P2BP3/3P1PPP/R1BQ1RK1 b - - 0 13', uci: 'e5d4', san: 'exd4', side: 'Black', bestSan: 'e4', verdict: 'Blunder', source };
    expect(checkCoachText(input, 'exd4 is a blunder because it does not stop Qa4, which joins the knight on b5. White is winning now, but e4 was better to threaten win the bishop with exd3.')).toEqual(expect.arrayContaining(['lost the king', 'grammar']));
    expect(checkCoachText(input, 'exd4 is a blunder because it does not stop Qa4, which joins the knight on b5 in the attack on the king. White is winning now, but e4 was better to threaten the bishop with exd3.')).toEqual([]);
  });

  it('knows that the reply is about the move that was played', () => {
    const source = "The move Rxc2 is a blunder. White's best reply is Ra1, which takes the open a-file and prepares Ra8+. Black is now only slightly better. The best move is Bxc2, which keeps Black winning.";
    const input: CoachInput = { ...MOVE, fenBefore: '6k1/3n1p1p/4p3/8/3B4/2PbKP2/1rB3PP/2R5 b - - 8 28', uci: 'b2c2', san: 'Rxc2', side: 'Black', bestSan: 'Bxc2', verdict: 'Blunder', source };
    expect(checkCoachText(input, 'Rxc2 is a blunder. White should play Ra1 to take the a-file and prepare Ra8+, which would leave Black only slightly better. Bxc2 was the better way to keep the win.')).toEqual([]);
    expect(checkCoachText(input, 'Rxc2 is a blunder. White can play Ra1 to take the a-file and prepare Ra8+. Bxc2 would leave Black only slightly better.')).toContain('standing of the other move Black slightly better');
  });

  it('mends slips that have one right form', () => {
    expect(mendCoachText('e4 was better to threaten win the bishop\n with exd3.')).toBe('e4 was better to threaten to win the bishop with exd3.');
    expect(mendCoachText('It prevents Black from castingling, to win of the pawn.')).toBe('It prevents Black from castling, to win the pawn.');
    expect(mendCoachText('Bd3 is better, because if f6 plays, Qc2 hits h7.')).toBe('Bd3 is better, because if f6 is played, Qc2 hits h7.');
    expect(mendCoachText('Ba3 lets Two pawns fall after Rb1.')).toBe('Ba3 lets two pawns fall after Rb1.');
    expect(mendCoachText('Black gives up a pair of bishops with Bxf3.')).toBe('Black gives up the pair of bishops with Bxf3.');
    expect(mendCoachText('White threatens to win a pawn and takes on e5.')).toBe('White threatens to win a pawn and takes on e5.');
  });

  it('keeps the point of a check that wins nothing', () => {
    const source = 'The move Kg1 is an inaccuracy. White is now better, but not winning. The best move is Qh7+, to follow with Rh3. It keeps White winning.';
    const input: CoachInput = { ...MOVE, fenBefore: 'r1b3k1/6b1/2pq1rp1/p2p1pN1/1p1P1P2/2P4Q/PP2NPP1/R4K1R w - - 0 22', uci: 'f1g1', san: 'Kg1', bestSan: 'Qh7+', verdict: 'Inaccuracy', source };
    expect(checkCoachText(input, 'Kg1 is an inaccuracy. Qh7+ was better because it keeps White winning. White is now better, but not winning.')).toContain('lost Rh3');
    expect(checkCoachText(input, 'Kg1 is an inaccuracy. Qh7+ was better to follow up with Rh3. White is now better, but not winning.')).toEqual([]);
  });

  it('has no notes for a verdict that the model did not learn', () => {
    expect(formatNotes({ ...MOVE, verdict: 'Checkmate' })).toBeNull();
    expect(checkCoachText({ ...MOVE, verdict: 'Checkmate' }, 'White mates.')).toEqual(['no notes']);
  });

  it('starts every prompt with the same words', () => {
    for (const task of ['say_it', 'say_position', 'go_on'] as const) expect(formatCoachPrompt('NOTES', task).startsWith(PROMPT_START.replace('say_it\n', ''))).toBe(true);
    expect(formatCoachPrompt('NOTES').startsWith(PROMPT_START)).toBe(true);
  });

  it('writes the prompt of the training data', () => {
    expect(formatCoachPrompt('NOTES')).toBe(
      '<|im_start|>system\nYou are Second, a chess assistant. You explain chess positions and moves clearly using the provided facts.<|im_end|>\n<|im_start|>user\ntask: say_it\nNOTES<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'
    );
  });
});

describe('check of what the model says', () => {
  it('accepts natural words for the same facts', () => {
    const text = "Black's bishop was already hitting the e4 pawn, and Bf4 just leaves it there, so Bxe4 wins a pawn. Bd3 would have protected it and kept White slightly better.";
    expect(checkCoachText(MOVE, text)).toEqual([]);
  });

  it.each([
    ['another square', 'Bf4 loses the pawn on d4 to Bxe4. Bd3 protects it.', 'square'],
    ['another move', 'Bf4 loses a pawn to Qxd4 after Bxe4. Bd3 protects it.', 'move'],
    ['a claim that is not in the notes', 'Bf4 pins the bishop, but Bxe4 takes the attacked pawn and it is lost. Bd3 protects it.', 'claim pin'],
    ['no better move', 'Bf4 loses the pawn on e4, which was under attack, to Bxe4.', 'lost best move'],
    ['a move of the other player', 'Black plays Bd3 to protect the pawn on e4. It was under attack and lost after Bxe4.', 'side Black Bd3'],
    ['another evaluation', 'Bf4 loses the attacked pawn on e4 to Bxe4. Bd3 protects it, and Black is slightly better.', 'side Black slightly better'],
    ['an edge for the wrong side', 'Bf4 loses the attacked pawn on e4 to Bxe4. Bd3 protects it, and Black keeps a reasonable edge.', 'side Black ahead'],
    ['the reader as a player', 'You lose the attacked pawn on e4 to Bxe4. Bd3 protects it.', 'says you'],
  ])('finds %s', (_name, text, problem) => {
    expect(checkCoachText(MOVE, text)).toContain(problem);
  });

  it('knows that the better move was not played, and by whom it could be', () => {
    expect(checkCoachText(MOVE, 'Bf4 is a mistake because it lets Black play Bd3 to protect the attacked pawn on e4, which is lost after Bxe4.')).toContain('side Black play Bd3');
    expect(checkCoachText(MOVE, 'Bxe4 wins the attacked pawn on e4 after Bf4, so White plays Bd3 to protect it.')).toEqual(['better move as played']);
    expect(checkCoachText(MOVE, 'Bxe4 wins the attacked pawn on e4 after Bf4. If White plays Bd3, it is protected.')).toEqual([]);
  });

  it('knows that a check is on the king', () => {
    const input = { ...MOVE, verdict: 'Good', bestSan: 'Bf4', source: 'Bf4 gets out of check. It is the best move and keeps White winning.' };
    expect(checkCoachText(input, 'Bf4 gets the king out of check and keeps White winning.')).toEqual([]);
  });

  it('does not call a move fine when checkmate follows', () => {
    const lost = { ...MOVE, verdict: 'Good', bestSan: 'Bf4', source: "After Bf4, checkmate follows in 3 more moves. Black's best reply is Bxe4." };
    expect(checkCoachText(lost, 'Bf4 is fine, but checkmate follows in 3 more moves.')).toEqual(['fine before mate']);
    expect(checkCoachText(lost, 'Checkmate follows in 3 more moves after Bf4.')).toEqual([]);
  });

  it('tells a slight lead from a clear one', () => {
    const clear = { ...MOVE, source: MOVE.source.replace('slightly better', 'clearly better, not slightly') };
    expect(checkCoachText(clear, 'Bf4 loses the attacked pawn on e4 to Bxe4. Bd3 protects it, and White is slightly better.')).toEqual(['side White slightly better']);
  });

  it('knows whose moves show why the better move works', () => {
    const source = 'The move Bf6 is a mistake. It lets White play Ba3, which threatens to win the exchange with Bxf8. White is now clearly better. The best move is Bf5, which develops the bishop, although White is still slightly better. After Bf5, Ba3 loses a bishop to Bxa3.';
    const input: CoachInput = { ...MOVE, fenBefore: 'r1bq1rk1/1pp1bppp/p1n5/8/2BP4/2P2N2/P4PPP/R1BQR1K1 b - - 1 11', uci: 'e7f6', san: 'Bf6', side: 'Black', bestSan: 'Bf5', source };
    expect(formatNotes(input)).toContain('White is still slightly better. After Bf5, Ba3 loses');
    expect(checkCoachText(input, 'Bf6 lets White play Ba3, which threatens to win the exchange with Bxf8. Bf5 develops the bishop, and then Black can play Bxa3 after Ba3.')).toEqual([]);
    expect(checkCoachText(input, 'Bf6 lets White play Ba3, which threatens to win the exchange with Bxf8. Bf5 develops the bishop, and White plays Bxa3.')).toContain('side White Bxa3');
    // Here the opponent loses the bishop, so the player's own move is no danger
    expect(checkCoachText(input, 'Bf6 lets White play Ba3, which threatens to win the exchange with Bxf8. Bf5 develops the bishop, and after Bf5, Ba3 loses a bishop to Bxa3.')).toEqual([]);
    expect(checkCoachText(input, 'Bf6 lets White play Ba3, which threatens to win the exchange with Bxf8. Bf5 develops the bishop, and if White plays Ba3, Bxa3 wins it.')).toEqual([]);
  });

  it('does not turn a move that is just as good into a better one', () => {
    const input: CoachInput = { ...MOVE, verdict: 'Good', source: 'Bf4 develops the bishop. White is slightly better. Just as good is Bd3, which protects the pawn on e4.' };
    expect(checkCoachText(input, 'Bf4 develops the bishop, but Bd3 is a better way to protect e4. White is slightly better.')).toEqual(['only as good']);
    expect(checkCoachText(input, 'Bf4 develops the bishop. Bd3 is just as good and protects e4. White is slightly better.')).toEqual([]);
  });

  it('accepts only words that exist', () => {
    const text = 'Bf4 loses the attacked pawn on e4 to Bxe4. Bd3 would have protected it and kept White slightly better.';
    expect(checkCoachText(MOVE, text)).toEqual([]);
    expect(checkCoachText(MOVE, text.replace('attacked pawn', 'attacked roon'))).toContain('word roon');
    expect(checkCoachText(MOVE, text.replace('protected it', 'keepSaving it'))).toContain('word keepSaving');
    expect(checkCoachText(MOVE, text.replace('on e4 to', 'on 4 to'))).toContain('no square');
  });

  it('knows which standing belongs to the move that was not played', () => {
    const input: CoachInput = { ...MOVE, source: `${MOVE.source.slice(0, -1)}. White is losing.`.replace('keeps White slightly better', 'would have kept White winning') };
    expect(checkCoachText(input, 'Bf4 loses the pawn on e4 to Bxe4. Bd3 would have kept White clearly better.')).toContain('standing of the other move White clearly better');
    expect(checkCoachText(input, 'Bf4 loses the attacked pawn on e4 to Bxe4. Protecting it with Bd3 would have kept White winning.')).toEqual([]);
  });

  it.each(texts.map(({ text, problem, input }) => [problem ?? 'fine', text, input] as const))('%s: %s', (problem, text, input) => {
    const problems = checkCoachText(input as CoachInput, text);
    if (problem === 'fine') expect(problems).toEqual([]);
    else expect(problems.length).toBeGreaterThan(0);
  });
});

describe('text about a position', () => {
  const position: CoachInput = {
    ...MOVE,
    uci: 'f1d3',
    san: 'Bd3',
    verdict: 'Best',
    source: "White is slightly better. The best move is Bd3, which protects the pawn on e4. Black's best reply is Bxd3, which trades bishops on d3.",
    isPosition: true,
  };

  it('writes notes in which nothing is played yet', () => {
    expect(formatNotes(position)).toBe(
      [
        'White is to move.',
        'WHO IS BETTER: White is slightly better.',
        'BEST MOVE: The best move is Bd3, which protects the pawn on e4.',
        "REPLY (optional): Black's best reply is Bxd3, which trades bishops on d3.",
      ].join('\n')
    );
  });

  it.each([
    ['good words', "White is slightly better here. Bd3 is the move, because it protects the pawn on e4.", []],
    ['a move that is told as played', 'White played Bd3 and protects the pawn on e4. White is slightly better.', ['told as played']],
    ['no best move', 'White is slightly better, but the pawn on e4 needs protection.', ['lost best move']],
  ])('judges %s', (_name, text, problems) => {
    expect(checkCoachText(position, text)).toEqual(problems);
  });
});

describe('text that goes on after the short one', () => {
  const walks: Walk[] = [
    { kind: 'next', text: 'After Bxe4, White attacks the bishop on e4 with Nc3, and Black attacks the pawn on g2 with Bc6.', moves: [{ san: 'Bxe4', side: 'Black' }, { san: 'Nc3', side: 'White' }, { san: 'Bc6', side: 'Black' }] },
    { kind: 'instead', text: 'With Bd3 instead, Black trades bishops with Bxd3.', moves: [{ san: 'Bd3', side: 'White' }, { san: 'Bxd3', side: 'Black' }] },
  ];
  const GOOD = 'White can hit the bishop with Nc3, but Black simply attacks the g2 pawn with Bc6. After Bd3 instead, Black would trade bishops with Bxd3.';

  it('tells the model what is said already', () => {
    const lines = formatNextNotes(MOVE, walks).split('\n');
    expect(lines.map((line) => line.split(':')[0])).toEqual(['White played Bf4, a mistake.', 'ALREADY SAID', 'WHAT COMES NEXT', 'WITH THE BETTER MOVE']);
    expect(formatNextNotes({ ...MOVE, isPosition: true }, walks)).toMatch(/^White is to move\./);
  });

  it.each([
    ['accepts natural words', GOOD, null],
    ['wants the last move of every line', GOOD.replace(' with Bc6', ''), 'lost Bc6'],
    ['wants the moves in order', 'Black attacks the g2 pawn with Bc6 and White hits the bishop with Nc3. After Bd3 instead, Black would trade bishops with Bxd3.', 'order Nc3 Bc6'],
    ['knows who plays a move', GOOD.replace('White can hit', 'Black can hit'), 'side Black with Nc3'],
    ['finds a new claim', GOOD.replace('simply attacks', 'pins'), 'claim pin'],
  ])('%s', (_name, text, problem) => {
    const problems = checkNextText(MOVE, walks, text);
    if (problem === null) expect(problems).toEqual([]);
    else expect(problems).toContain(problem);
  });
});

describe('words that only repeat the verdict', () => {
  it.each([
    ["Kf4 gets the king out of check. It's the best move, but White is still winning.", 'Kf4 gets the king out of check, but White is still winning.'],
    ["Rb3 protects f3. It's fine. Rh1 is a little stronger, but Black is still winning.", 'Rb3 protects f3. Rh1 is a little stronger, but Black is still winning.'],
    ["White takes the pawn on g5 with Bxg5. It's the best move and keeps White clearly better.", 'White takes the pawn on g5 with Bxg5. That keeps White clearly better.'],
  ])('%s', (text, tidy) => {
    expect(tidyCoachText(text)).toBe(tidy);
  });

  it.each([
    "White has to take the bishop. It's the only good move, because Nd2 loses.",
    "Nf5 lets Black attack the knight with g6. It's a mistake, but the position is about equal.",
    "Bg4 pins the knight, though White can move. It's a fine move, but a6 is just as good, though slower.",
    "Kd1 it is. It's the best move.",
  ])('keeps: %s', (text) => {
    expect(tidyCoachText(text)).toBe(text);
  });
});
