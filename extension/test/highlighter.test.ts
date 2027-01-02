import { describe, it, expect } from 'vitest';
import { meaningOf } from '../src/core/glossary.js';
import {
  tokenizeCommentary,
  formatCommentaryHtml,
  formatParagraphInnerHtml,
  formatMoveWithNumber,
  plyFromFen,
  extractSanFromMoveToken,
} from '../src/sidepanel/highlighter.js';

describe('Semantic Chess Token Highlighter', () => {
  it('highlights numbered moves, unnumbered moves, squares, and pieces accurately', () => {
    const sample =
      'Moving the knight to 24... Nd4 is a critical tactical mistake that surrenders the initiative.\n\n' +
      'While jumping into the center appears active, it abandons the defense of the f7 square. ' +
      'White refutes this immediately with 25. Bxd5!, unleashing an unstoppable double attack against ' +
      'the black king and the undefended rook on a8.';

    const tokens = tokenizeCommentary(sample);
    const moves = tokens.filter((t) => t.kind === 'move').map((t) => t.value);
    const squares = tokens.filter((t) => t.kind === 'square').map((t) => t.value);
    const pieces = tokens.filter((t) => t.kind === 'piece').map((t) => t.value);

    expect(moves).toEqual(['24... Nd4', '25. Bxd5!']);
    expect(squares).toEqual(['f7', 'a8']);
    expect(pieces).toEqual(['knight', 'king', 'rook']);
  });

  it('distinguishes numbered pawn advances and move pairs from standalone square references', () => {
    const sample = 'After 1. e4 e5, control of e4 and d5 is contested by both pawns.';
    const tokens = tokenizeCommentary(sample);

    const moves = tokens.filter((t) => t.kind === 'move').map((t) => t.value);
    const squares = tokens.filter((t) => t.kind === 'square').map((t) => t.value);
    const pieces = tokens.filter((t) => t.kind === 'piece').map((t) => t.value);

    expect(moves).toEqual(['1. e4', 'e5']);
    expect(squares).toEqual(['e4', 'd5']);
    expect(pieces).toEqual(['pawns']);
  });

  it('highlights castling (letter O and digit 0) with check/mate suffixes, promotions, and checks', () => {
    const sample =
      'Black castles with O-O-O#, or 12... O-O+, or 0-0, while White plays exd5, e2xe4, e8=Q+, and Qxf7#.';
    const tokens = tokenizeCommentary(sample);
    const moves = tokens.filter((t) => t.kind === 'move').map((t) => t.value);

    expect(moves).toEqual(['O-O-O#', '12... O-O+', '0-0', 'exd5', 'e2xe4', 'e8=Q+', 'Qxf7#']);
  });

  it('handles Unicode ellipsis, en-dash in long algebraic, and hyphenated board squares', () => {
    const sample = 'After 24… Nd4, White plays Qd1–h5+ or e2–e4 to target the f7-square and f7-pawn.';
    const tokens = tokenizeCommentary(sample);
    const moves = tokens.filter((t) => t.kind === 'move').map((t) => t.value);
    const squares = tokens.filter((t) => t.kind === 'square').map((t) => t.value);

    expect(moves).toEqual(['24… Nd4', 'Qd1–h5+', 'e2–e4']);
    expect(squares).toEqual(['f7', 'f7']);
  });

  it('does not falsely highlight opening names like King’s Indian, Kings Indian, or Queen’s Gambit as pieces', () => {
    const sample =
      "In the King's Indian Defense, Kings Indian, and Queen’s Gambit, the white king and black queen remain safe, while Nf3abc is untouched.";
    const tokens = tokenizeCommentary(sample);
    const pieces = tokens.filter((t) => t.kind === 'piece').map((t) => t.value);
    const moves = tokens.filter((t) => t.kind === 'move').map((t) => t.value);

    expect(pieces).toEqual(['king', 'queen']);
    expect(moves).toEqual([]);
  });

  it('does not highlight tactical motif phrases or file names', () => {
    const sample = 'This tactical mistake allows a double attack along the c-file.';
    const html = formatCommentaryHtml(sample);

    expect(html).not.toContain('tok-move');
    expect(html).not.toContain('tok-square');
    expect(html).not.toContain('tok-piece');
    expect(html).toBe(
      '<p class="commentary-para">This tactical mistake allows a double attack along the c-file.</p>'
    );
  });

  it('escapes HTML entities to prevent XSS injection and handles empty/whitespace inputs', () => {
    const malicious = '<script>alert("xss")</script> on f7 with 24... Nd4';
    const html = formatCommentaryHtml(malicious);

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<span class="tok-square" data-square="f7">f7</span>');
    expect(html).toContain('<span class="tok-move" data-move="24... Nd4">24... Nd4</span>');

    expect(formatCommentaryHtml('')).toBe('');
    expect(formatCommentaryHtml('   \n  ')).toBe('');
  });

  it('numbers moves from the FEN for custom start positions', () => {
    const fen = (side: string, n: string) => `8/8/8/8/8/8/8/K1k5 ${side} - - 0 ${n}`;
    expect(formatMoveWithNumber('Nd5', plyFromFen(fen('w', '11')))).toBe('11. Nd5');
    expect(formatMoveWithNumber('Nd5', plyFromFen(fen('b', '11')))).toBe('11... Nd5');
    expect(plyFromFen(fen('w', 'x'))).toBeUndefined();
    expect(plyFromFen(undefined)).toBeUndefined();
  });

  it('formats moves with ply numbers accurately in formatMoveWithNumber', () => {
    expect(formatMoveWithNumber(undefined, 10)).toBe('--');
    expect(formatMoveWithNumber('   ', 10)).toBe('--');
    expect(formatMoveWithNumber('e4', 1)).toBe('1. e4');
    expect(formatMoveWithNumber('e5', 2)).toBe('1... e5');
    expect(formatMoveWithNumber('Nd4', 48)).toBe('24... Nd4');
    expect(formatMoveWithNumber('Bxd5!', 49)).toBe('25. Bxd5!');
    expect(formatMoveWithNumber('24… Nd4', 48)).toBe('24... Nd4');
    expect(formatMoveWithNumber('Nf3')).toBe('Nf3');
  });

  it('does not misclassify diagonals or full-file spans like a1-h8, h1-a8, or a1-a8 as moves', () => {
    const sample = 'Control of the a1-h8 diagonal, h1-a8, and the a1-a8 file decides the game.';
    const tokens = tokenizeCommentary(sample);
    const moves = tokens.filter((t) => t.kind === 'move').map((t) => t.value);
    const squares = tokens.filter((t) => t.kind === 'square').map((t) => t.value);

    expect(moves).toEqual([]);
    expect(squares).toEqual(['a1', 'h8', 'h1', 'a8', 'a1', 'a8']);
  });

  it('does not merge a Black ellipsis move with a following square into a move pair', () => {
    const sample = 'After 24... Nd4 e4 is weak and vulnerable.';
    const tokens = tokenizeCommentary(sample);
    const moves = tokens.filter((t) => t.kind === 'move').map((t) => t.value);
    const squares = tokens.filter((t) => t.kind === 'square').map((t) => t.value);

    expect(moves).toEqual(['24... Nd4']);
    expect(squares).toEqual(['e4']);
  });

  it('splits digit-castling move pairs and preserves newlines between paired moves', () => {
    const tokens = tokenizeCommentary('12. 0-0 Nf6 is solid.');
    const moves = tokens.filter((t) => t.kind === 'move').map((t) => t.value);
    expect(moves).toEqual(['12. 0-0', 'Nf6']);

    const htmlWithNewline = formatCommentaryHtml('1. e4\ne5');
    expect(htmlWithNewline).toBe(
      '<p class="commentary-para"><span class="tok-move" data-move="1. e4">1. e4</span><br><span class="tok-move" data-move="e5">e5</span></p>'
    );
  });

  it('excludes multi-word opening names without leaking trailing piece names', () => {
    const sample =
      "In the King's Knight Opening, King's Pawn Game, and Queen's Gambit Declined, the king's pawn on f7 is critical.";
    const tokens = tokenizeCommentary(sample);
    const pieces = tokens.filter((t) => t.kind === 'piece').map((t) => t.value);
    const squares = tokens.filter((t) => t.kind === 'square').map((t) => t.value);

    expect(pieces).toEqual(['king', 'pawn']);
    expect(squares).toEqual(['f7']);
  });

  it('does not hijack following standalone squares after a White move on spaces or newlines', () => {
    const proseSpace = tokenizeCommentary('After 24. Nd4 f7 is weak.');
    expect(proseSpace.filter((t) => t.kind === 'move').map((t) => t.value)).toEqual(['24. Nd4']);
    expect(proseSpace.filter((t) => t.kind === 'square').map((t) => t.value)).toEqual(['f7']);

    const proseNewline = tokenizeCommentary('After 1. e4\nd5 is weak.');
    expect(proseNewline.filter((t) => t.kind === 'move').map((t) => t.value)).toEqual(['1. e4']);
    expect(proseNewline.filter((t) => t.kind === 'square').map((t) => t.value)).toEqual(['d5']);
  });

  it('preserves piece highlights in prose phrases like The King’s Attack and strips inline Markdown/blank paragraphs', () => {
    const prose = tokenizeCommentary("The King's Attack and White's Queen's Defense crumble.");
    expect(prose.filter((t) => t.kind === 'piece').map((t) => t.value)).toEqual(['King', 'Queen']);

    const html = formatCommentaryHtml('\n\nPlay **24... Nd4** to target `f7`.\n\n');
    expect(html).toBe(
      '<p class="commentary-para">Play <span class="tok-move" data-move="24... Nd4">24... Nd4</span> to target <span class="tok-square" data-square="f7">f7</span>.</p>'
    );

    const pushes = tokenizeCommentary('Compare a2-a4 and h7-h5 against the a1-h8 diagonal.');
    expect(pushes.filter((t) => t.kind === 'move').map((t) => t.value)).toEqual(['a2-a4', 'h7-h5']);
    expect(pushes.filter((t) => t.kind === 'square').map((t) => t.value)).toEqual(['a1', 'h8']);
  });

  it('formats a single paragraph inner HTML cleanly for incremental streaming', () => {
    const inner = formatParagraphInnerHtml('Play **24... Nd4** targeting `f7`.');
    expect(inner).toBe(
      'Play <span class="tok-move" data-move="24... Nd4">24... Nd4</span> targeting <span class="tok-square" data-square="f7">f7</span>.'
    );
  });

  it('extracts clean SAN strings from annotated and numbered move tokens', () => {
    expect(extractSanFromMoveToken('24... Nd4')).toBe('Nd4');
    expect(extractSanFromMoveToken('24… Bxd5!')).toBe('Bxd5');
    expect(extractSanFromMoveToken('25. Qxc6+?')).toBe('Qxc6+');
    expect(extractSanFromMoveToken('12. 0-0-0#')).toBe('O-O-O#');
    expect(extractSanFromMoveToken('0-0')).toBe('O-O');
    expect(extractSanFromMoveToken('Qd1–h5+')).toBe('Qd1-h5+');
    expect(extractSanFromMoveToken('')).toBe('');
  });

  it('reliably disambiguates bare pawn moves (d4, e4) from square references using context and legality', () => {
    const screenshotSample =
      'The move d4 is a good choice that immediately challenges Black\'s central control. ' +
      'By placing a pawn on d4, you attack the e5 pawn alongside the knight on f3, creating a direct tension in the center. ' +
      'This setup forces Black to respond carefully, as the best reply is e4 to maintain balance.\n\n' +
      'While Be2 is technically the best move to develop the bishop, d4 is a solid alternative that keeps the position dynamic.';

    const tokens = tokenizeCommentary(screenshotSample, {
      legalPawnMoves: new Set(['d4', 'e4', 'a3', 'h3']),
      legalPawnMovesBefore: new Set(['d4', 'a3', 'h3']),
      legalPawnMovesAfter: new Set(['e4']),
    });

    const moves = tokens.filter((t) => t.kind === 'move').map((t) => ({
      value: t.value,
      phase: t.movePhase,
    }));
    const squares = tokens.filter((t) => t.kind === 'square').map((t) => t.value);

    expect(moves).toEqual([
      { value: 'd4', phase: 'before' },
      { value: 'e4', phase: 'after' },
      { value: 'Be2', phase: undefined },
      { value: 'd4', phase: 'before' },
    ]);
    expect(squares).toEqual(['d4', 'e5', 'f3']);

    // Illegal bare pawn coordinates stay squares even in move-like phrasing
    const illegalCheck = tokenizeCommentary('The move e4 is tempting, while on d4 sits a knight.', {
      legalPawnMoves: new Set(['d4']),
      legalPawnMovesBefore: new Set(['d4']),
      legalPawnMovesAfter: new Set([]),
    });
    expect(illegalCheck.filter((t) => t.kind === 'move')).toEqual([]);
    expect(illegalCheck.filter((t) => t.kind === 'square').map((t) => t.value)).toEqual(['e4', 'd4']);
  });

  it('emits interactive keyboard accessibility attributes inline when interactive option is enabled', () => {
    const html = formatCommentaryHtml('Play 25. Bxd5! targeting f7.', { interactive: true });
    expect(html).toContain(
      '<span class="tok-move" data-move="25. Bxd5!" tabindex="0" role="button">25. Bxd5!</span>'
    );
    expect(html).toContain(
      '<span class="tok-square" data-square="f7" tabindex="0" role="button">f7</span>'
    );
  });
  it('marks a harder term once, and the move in front of the name of an opening', () => {
    const text = 'c5 hits the pawn on d4 with a pawn break. The pawn break opens the c-file, and Nf3 gains a tempo.\n\nLater, a pawn break follows.';
    const html = formatCommentaryHtml(text, { interactive: true });
    expect(html.match(/class="tok-term"/g)).toHaveLength(2);
    expect(html).toContain('data-term="pawn break" tabindex="0" role="button">pawn break</span>');
    expect(formatCommentaryHtml(text)).not.toContain('tok-term');
    expect(tokenizeCommentary('He trades the exchange, and White is up the exchange.').filter((t) => t.kind === 'term').map((t) => t.value)).toEqual(['the exchange']);
    expect(tokenizeCommentary('g4 is just as good.')[0].kind).toBe('move');
    expect(tokenizeCommentary('e6 would be the French Defense.', { legalPawnMoves: new Set(['e6']) })[0]).toMatchObject({ kind: 'move', value: 'e6' });
  });

  it('can explain every term that it marks', () => {
    for (const term of ['outpost', 'tempo', 'luft', 'fianchettoes', 'half-open e-file', 'outside passed pawn', 'passed pawn', "isolated queen's pawn", 'the exchange', 'blockades', 'opposite-coloured bishops', 'back-rank mate']) {
      expect(meaningOf(term), term).toMatch(/^[A-Z][^{}]*\.$/);
    }
  });
});
