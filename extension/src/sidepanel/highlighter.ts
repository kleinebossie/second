/**
 * Semantic Chess Token Highlighter for Second Coach Commentary.
 *
 * Highlights strictly three token categories in the coach commentary stream:
 * 1. Moves (`tok-move`): Warm ochre (#e5c07b) monospace with fine dashed underline.
 *    Handles numbered SAN moves (e.g., `24... Nd4`, `24… Nd4`, `25. Bxd5!`, `1. e4`),
 *    castling (`O-O`, `O-O-O`, `0-0`, `0-0-0` with optional `+#!?`),
 *    long algebraic (`Qd1-h5`, `e2-e4`), and standalone SAN tokens.
 * 2. Squares (`tok-square`): Slate chalk (#cbd5e1) monospace with pronounced 1.5px solid underline.
 *    Matches algebraic board coordinates (`a1` through `h8`).
 * 3. Pieces (`tok-piece`): Crisp semibold white (#ffffff) for chess piece names
 *    (`king`, `queen`, `rook`, `bishop`, `knight`, `pawn`, and plurals), excluding
 *    opening names like "King's Indian" or "Queen's Gambit".
 *
 * Also provides pure helper functions for Variation 6A header formatting.
 */

export type TokenKind = 'text' | 'move' | 'square' | 'piece';

export interface CommentaryToken {
  kind: TokenKind;
  value: string;
  movePhase?: 'before' | 'after';
}

export interface HighlightOptions {
  /** All legal bare quiet pawn-push SANs (e.g. `d4`, `e4`) across fenBefore & fenAfter. */
  legalPawnMoves?: ReadonlySet<string>;
  /** Legal bare pawn pushes in fenBefore (played move / alternatives). */
  legalPawnMovesBefore?: ReadonlySet<string>;
  /** Legal bare pawn pushes in fenAfter (opponent replies). */
  legalPawnMovesAfter?: ReadonlySet<string>;
}

const HTML_ESCAPE_TEST_RE = /[&<>"']/;
const HTML_ESCAPE_RE = /[&<>"']/g;
const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escapes raw text for safe HTML insertion using a single-pass fast path.
 */
export function escapeHtml(str: string): string {
  if (!HTML_ESCAPE_TEST_RE.test(str)) return str;
  return str.replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * Formats a move with its ply number (e.g. `24... Nd4` or `25. Bxd5`) when ply is known.
 */
export function formatMoveWithNumber(moveSan?: string, activePly?: number): string {
  if (!moveSan || !moveSan.trim()) return '--';
  const cleaned = moveSan.trim().replace(/\u2026/g, '...');
  if (/^\d+\./.test(cleaned)) {
    return cleaned;
  }
  if (activePly && activePly > 0) {
    const moveNumber = Math.ceil(activePly / 2);
    const isWhite = activePly % 2 === 1;
    return `${moveNumber}${isWhite ? '.' : '...'} ${cleaned}`;
  }
  return cleaned;
}

// White move number prefix (e.g. `24.`, `1. `) vs Black ellipsis prefix (`24...`, `24…`)
const WHITE_MOVE_NUM_PREFIX = '(?:\\d+\\.(?!\\.)\\s*)';
const BLACK_MOVE_NUM_PREFIX = '(?:\\d+(?:\\.\\.\\.|\\u2026)\\s*)';

// Castling (letter O or digit 0) with optional check/mate/annotation suffixes
const CASTLE_BODY = '(?:O-O(?:-O)?|0-0(?:-0)?)[+#!?]*';

// Piece SAN or Long Algebraic move: e.g. `Nd4`, `Bxd5!`, `Qd1-h5`, `Qd1–h5`, `Rae8+`, `Nbd7`
const PIECE_MOVE_BODY = '[KQRBN][a-h]?[1-8]?(?:[-–—x]?[a-h][1-8])(?:=[QRBN])?[+#!?]*';

// Unambiguous pawn move:
// - capture (`exd5`, `e2xe4`)
// - same-file long algebraic push with valid 1-2 rank pawn step (`e2-e4`, `e2–e4`, `a7-a8=Q`)
//   (avoids false positives on diagonals like `a1-h8` or full-file spans like `a1-a8`)
// - promotion (`e8=Q+`) or check/annotated (`e4+`, `d5!`)
const PAWN_LONG_PUSH = `(?:${['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  .map(
    (f) =>
      `${f}(?:2[-–—]${f}[134]|3[-–—]${f}[24]|4[-–—]${f}[35]|5[-–—]${f}[46]|6[-–—]${f}[57]|7[-–—]${f}[568])`
  )
  .join('|')})(?:=[QRBN])?[+#!?]*`;
const UNAMBIGUOUS_PAWN_BODY =
  `(?:[a-h][1-8]?x[a-h][1-8](?:=[QRBN])?[+#!?]*|${PAWN_LONG_PUSH}|[a-h][1-8]=[QRBN][+#!?]*|[a-h][1-8][+#!?]+)`;

// Simple pawn push when preceded by a move number (`1. e4`, `24... d5`)
const NUMBERED_PAWN_BODY = '[a-h][1-8](?:=[QRBN])?[+#!?]*';

// Single move body (for White or Black numbered moves)
const ANY_MOVE_BODY = `(?:${CASTLE_BODY}|${PIECE_MOVE_BODY}|${UNAMBIGUOUS_PAWN_BODY}|${NUMBERED_PAWN_BODY})`;

// Second half of a White+Black move pair (`1. e4 e5`):
// Always allow unambiguous replies (castling, piece moves, captures, promotions, checks/annotations).
// Only treat a bare coordinate as Black's pawn reply when it is on ranks 2-6 (Black pawns cannot
// quietly advance to ranks 1, 7, or 8 without capture/promotion) and is not followed by prose words
// indicating a square reference (e.g. "After 24. Nd4 f7 is weak" or "After 1. e4\nd5 is weak").
const SQUARE_PROSE_FOLLOW =
  '(?:is|was|are|were|becomes?|remains?|looks?|seems?|gets?|stays?|falls?|stands?|sits?|lies?|square|squares|pawn|pawns|outpost|hole|weakness|diagonal|file|rank|and\\s+[a-h][1-8]|or\\s+[a-h][1-8]|on|at|for|with|to|from)';
const BLACK_BARE_PAWN_REPLY = `[a-h][2-6](?!\\s+${SQUARE_PROSE_FOLLOW}\\b)`;
const BLACK_REPLY_BODY = `(?:${CASTLE_BODY}|${PIECE_MOVE_BODY}|${UNAMBIGUOUS_PAWN_BODY}|${BLACK_BARE_PAWN_REPLY})`;

const PIECE_WORD = '(?:[Kk]ings?|[Qq]ueens?|[Rr]ooks?|[Bb]ishops?|[Kk]nights?|[Pp]awns?)';
const CAPITALIZED_PIECE_WORD = '(?:Kings?|Queens?|Rooks?|Bishops?|Knights?|Pawns?)';
const OPENING_CORE_NOUN = '(?:Indian|Gambit|Opening|Game|System|Countergambit|Counter-?gambit)';
const OPENING_TRAIL = '(?:Indian|Gambit|Defense|Defence|Attack|Opening|Game|Variation|System|Accepted|Declined|Countergambit|Counter-?gambit)';
const OPENING_PHRASE =
  `${CAPITALIZED_PIECE_WORD}(?:\\s*['\\u2019]s)?\\s+(?:${OPENING_CORE_NOUN}|${CAPITALIZED_PIECE_WORD}(?:\\s*['\\u2019]s)?\\s+${OPENING_TRAIL})(?:\\s+${OPENING_TRAIL})*`;

const TOKEN_REGEX = new RegExp(
  '(?<![A-Za-z0-9_])(?:' +
    // Group: Chess Moves (White move with optional Black reply, Black ellipsis single move, or unnumbered move)
    '(?<move>' +
      WHITE_MOVE_NUM_PREFIX +
      ANY_MOVE_BODY +
      '(?:\\s+' + BLACK_REPLY_BODY + ')?' +
      '|' +
      BLACK_MOVE_NUM_PREFIX +
      ANY_MOVE_BODY +
      '|' +
      '(?:' +
        CASTLE_BODY +
        '|' +
        PIECE_MOVE_BODY +
        '|' +
        UNAMBIGUOUS_PAWN_BODY +
      ')' +
    ')(?![A-Za-z0-9_])' +
    '|' +
    // Group: Board Squares (e.g. f7, a8, d4; allows f7-pawn, f7-square, a1-h8)
    '(?<square>[a-h][1-8])(?![A-Za-z0-9_+#!?=])' +
    '|' +
    // Group: Capitalized opening names consumed as plain text so trailing piece words don't leak
    `(?<opening>${OPENING_PHRASE})(?![A-Za-z0-9_])` +
    '|' +
    // Group: Chess Pieces
    `(?<piece>${PIECE_WORD})(?![A-Za-z0-9_])` +
  ')',
  'g'
);

const WHITE_PAIR_SPLIT_REGEX = /^(\d+\.(?!\.)\s*\S+)(\s+)(\S+)$/;

/**
 * Strips simple inline Markdown delimiters (`**bold**`, `__bold__`, `` `code` ``)
 * that small local models occasionally emit, keeping commentary strictly unboxed.
 */
export function stripInlineMarkdown(text: string): string {
  if (!text.includes('`') && !text.includes('**') && !text.includes('__')) {
    return text;
  }
  return text
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1');
}

const BARE_PAWN_CANDIDATE_RE = /^[a-h][2-7]$/;

// Explicit move-introducing phrases immediately before a bare coordinate (checked BEFORE square rules
// so phrases like "the move d4" or "the best reply is e4" are not rejected by the leading article "the").
const EXPLICIT_MOVE_BEFORE_RE =
  /(?:^|[\s([{"'—–-])(?:(?:the\s+|this\s+|a\s+|an\s+|best\s+|main\s+|only\s+|top\s+|strongest\s+|natural\s+|critical\s+|solid\s+|good\s+|quiet\s+|immediate\s+|direct\s+)*(?:move|moves|push|pushes|advance|advances|reply|replies|response|responses|continuation|alternative|option|choice|line)\s+(?:is\s+|was\s+|would\s+be\s+)?|(?:play|plays|played|playing|push|pushes|pushed|pushing|advance|advances|advanced|advancing|reply|replies|replied|replying|respond(?:s|ed|ing)?\s+with|continue(?:s|d|ing)?\s+with|follow(?:s|ed|ing)?\s+(?:up\s+)?with|meet(?:s|ing)?\s+(?:it\s+|this\s+)?with|met\s+(?:by|with)|answer(?:s|ed|ing)?\s+with|counter(?:s|ed|ing)?\s+with|strike(?:s|ing)?\s+with|break(?:s|ing)?\s+with|instead\s+of|rather\s+than|better\s+than|prefer(?:s|red|ring)?|opt(?:s|ed|ing)?\s+for|choose|chose|choosing|try|tries|tried|trying|consider(?:s|ed|ing)?|suggest(?:s|ed|ing)?|recommend(?:s|ed|ing)?|like|such\s+as|after|before|against|then)\s+(?:is\s+|was\s+|would\s+be\s+)?|with\s+)$/i;

// Reply / opponent-response cues indicating the move belongs to `fenAfter` rather than `fenBefore`.
const REPLY_PHASE_BEFORE_RE =
  /\b(?:reply|replies|replied|replying|response|responses|respond(?:s|ed|ing)?\s+with|met\s+(?:by|with)|meets?\s+(?:it\s+|this\s+)?with|follow(?:s|ed|ing)?\s+(?:up\s+)?with|answer(?:s|ed|ing)?\s+with|counter(?:s|ed|ing)?\s+with|continuation|continue(?:s|d|ing)?\s+with|then)\s+(?:is\s+|was\s+|would\s+be\s+)?$/i;

// Hard square exclusions immediately before a bare coordinate (e.g., "on d4", "the e5 pawn", "control of e4 and d5").
const HARD_SQUARE_BEFORE_RE =
  /(?:[-–—]\s*$|(?:\b(?:on|at|from|onto|into|toward|towards|over|around|near|behind|above|below|across|through|for|of|to|the|a|an|this|that|your|its|their|white['’]?s|black['’]?s|square|squares|control(?:s|ling|led)?|defend(?:s|ing|ed)?|protect(?:s|ing|ed)?|guard(?:s|ing|ed)?|attack(?:s|ing|ed)?|target(?:s|ing|ed)?|eye(?:s|ing)?|occup(?:y|ies|ying|ied)|vacat(?:e|es|ing|ed)|weaken(?:s|ing|ed)?|reach(?:es|ing|ed)?|cover(?:s|ing|ed)?|contest(?:s|ing|ed)?)\s+(?:[a-h][1-8]\s+(?:and|or)\s+)?$))/i;

// Hard square exclusions immediately after a bare coordinate (e.g., "e5 pawn", "d4 square", "e4 is weak").
const HARD_SQUARE_AFTER_RE =
  /^(?:\s*[-–—]\s*[a-h][1-8]|\s*[-–—]?\s*(?:square|squares|pawn|pawns|knight|knights|bishop|bishops|rook|rooks|queen|queens|king|kings|piece|pieces|outpost|hole|weakness|diagonal|file|rank|point|spot|center|centre)\b|\s+(?:is|was|are|were|becomes?|remains?|looks?|seems?|gets?|stays?)\s+(?:now\s+|still\s+|very\s+|too\s+|completely\s+|left\s+)?(?:weak|vulnerable|undefended|unprotected|hanging|guarded|protected|defended|controlled|covered|occupied|empty|vacant|open|closed|blocked|available|critical|key|important|exposed|loose|soft|safe|unsafe|secure|target(?:ed)?|attacked|under\s+attack|contested)\b)/i;

// Move-evaluating predicates immediately after a bare coordinate (e.g., "d4 is a solid alternative", "d4 is best").
const MOVE_PREDICATE_AFTER_RE =
  /^\s+(?:is|was|would\s+be)\s+(?:(?:a|an|the)\s+(?:very\s+|much\s+|far\s+|slightly\s+)?(?:good|great|best|strong|solid|sound|playable|sharp|active|dynamic|natural|flexible|quiet|patient|prophylactic|forcing|accurate|inaccurate|dubious|risky|premature|passive|slow|weak|poor|bad|terrible|losing|winning|better|worse|superior|inferior|reasonable|decent|fine|valid|viable|logical|principled|thematic|standard|main|top|only|forced|tactical|positional|aggressive|ambitious|bold|calm|careful|clever|useful|practical|interesting|tempting)\s+(?:move|choice|option|alternative|reply|response|idea|continuation|try|plan|way|push|advance|blunder|mistake|inaccuracy|error|oversight)|(?:a|an|the)\s+(?:move|choice|option|alternative|reply|response|idea|continuation|blunder|mistake|inaccuracy|error|oversight)\b|(?:best|better|stronger|strongest|solid|sound|playable|accurate|inaccurate|dubious|risky|premature|forcing|forced|the\s+best|the\s+only|the\s+top|even\s+better|much\s+better)\b)/i;

// Active chess-move verbs immediately after a bare coordinate (e.g., "d4 challenges...", "e4 forces...").
const MOVE_VERB_AFTER_RE =
  /^\s+(?:(?:immediately|directly|cleanly|safely|quickly|effectively|actually|simply|just|instead|also|still|only|merely)\s+)?(?:challenges?|opens?|grabs?|claims?|seizes?|strikes?|creates?|generates?|forces?|allows?|lets?|permits?|threatens?|develops?|gains?|wins?|loses?|blunders?|hangs?|misses?|keeps?|maintains?|preserves?|gives?|prepares?|sets?\s+up|initiates?|launches?|provokes?|prevents?|stops?|blocks?|avoids?|trades?|exchanges?|pushes?|advances?|captures?|takes?|undermines?|destroys?|breaks?|fights?|contests?|solves?|improves?|activates?|frees?|liberates?|cedes?|surrenders?|abandons?|neglects?|ignores?|overlooks?|walks?\s+into|runs?\s+into|invites?|falls?\s+into|meets?)\b/i;

function sliceNearbyBefore(tokens: CommentaryToken[], index: number, maxChars = 72): string {
  let acc = '';
  for (let i = index - 1; i >= 0 && acc.length < maxChars; i--) {
    const val = tokens[i].value;
    const stopIdx = Math.max(val.lastIndexOf('.'), val.lastIndexOf('!'), val.lastIndexOf('?'), val.lastIndexOf('\n'));
    if (stopIdx !== -1 && tokens[i].kind === 'text') {
      acc = val.slice(stopIdx + 1) + acc;
      break;
    }
    acc = val + acc;
  }
  return acc;
}

function sliceNearbyAfter(tokens: CommentaryToken[], index: number, maxChars = 72): string {
  let acc = '';
  for (let i = index + 1; i < tokens.length && acc.length < maxChars; i++) {
    const val = tokens[i].value;
    if (tokens[i].kind === 'text') {
      const stopMatch = val.search(/[.!?\n]/);
      if (stopMatch !== -1) {
        acc += val.slice(0, stopMatch);
        break;
      }
    }
    acc += val;
  }
  return acc;
}

function isCoordinatedWithPrecedingMove(tokens: CommentaryToken[], index: number): boolean {
  if (index < 2) return false;
  const prev = tokens[index - 1];
  const beforePrev = tokens[index - 2];
  if (prev.kind !== 'text' || beforePrev.kind !== 'move') return false;
  return /^\s*(?:or|\/|,)\s*$/i.test(prev.value);
}

function disambiguateBarePawnTokens(
  tokens: CommentaryToken[],
  options?: HighlightOptions
): CommentaryToken[] {
  const legalAll = options?.legalPawnMoves;
  const legalBefore = options?.legalPawnMovesBefore;
  const legalAfter = options?.legalPawnMovesAfter;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.kind !== 'square' || !BARE_PAWN_CANDIDATE_RE.test(tok.value)) {
      continue;
    }

    // When board legality is known, never promote an impossible pawn push to a move
    if (legalAll && !legalAll.has(tok.value)) {
      continue;
    }

    const prevText = sliceNearbyBefore(tokens, i);
    const nextText = sliceNearbyAfter(tokens, i);

    // Explicit square suffixes ("e5 pawn", "d4 square", "e4 is weak", "a1-h8") always stay square
    if (HARD_SQUARE_AFTER_RE.test(nextText)) {
      continue;
    }

    const explicitMoveBefore = EXPLICIT_MOVE_BEFORE_RE.test(prevText);
    if (!explicitMoveBefore && HARD_SQUARE_BEFORE_RE.test(prevText)) {
      continue;
    }

    const isMove =
      explicitMoveBefore ||
      MOVE_PREDICATE_AFTER_RE.test(nextText) ||
      MOVE_VERB_AFTER_RE.test(nextText) ||
      isCoordinatedWithPrecedingMove(tokens, i);

    if (!isMove) {
      continue;
    }

    let movePhase: 'before' | 'after' | undefined;
    if (REPLY_PHASE_BEFORE_RE.test(prevText)) {
      movePhase = 'after';
    } else if (legalAfter?.has(tok.value) && !legalBefore?.has(tok.value)) {
      movePhase = 'after';
    } else if (legalBefore?.has(tok.value) && !legalAfter?.has(tok.value)) {
      movePhase = 'before';
    }

    tokens[i] = movePhase
      ? { kind: 'move', value: tok.value, movePhase }
      : { kind: 'move', value: tok.value };
  }

  return tokens;
}

function tokenizeCleanCommentary(
  cleanText: string,
  options?: HighlightOptions
): CommentaryToken[] {
  if (!cleanText) return [];

  const tokens: CommentaryToken[] = [];
  let lastIndex = 0;

  TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = TOKEN_REGEX.exec(cleanText)) !== null) {
    const matchIndex = match.index;
    if (matchIndex > lastIndex) {
      tokens.push({
        kind: 'text',
        value: cleanText.slice(lastIndex, matchIndex),
      });
    }

    const groups = match.groups;
    if (groups?.move !== undefined) {
      const moveMatch = groups.move;
      // Split White move pairs (`1. e4 e5`, `12. 0-0 Nf6`, `1. e4\ne5`) while preserving whitespace
      const pairMatch = moveMatch.match(WHITE_PAIR_SPLIT_REGEX);
      if (pairMatch) {
        tokens.push({ kind: 'move', value: pairMatch[1] });
        tokens.push({ kind: 'text', value: pairMatch[2] });
        tokens.push({ kind: 'move', value: pairMatch[3] });
      } else {
        tokens.push({ kind: 'move', value: moveMatch });
      }
    } else if (groups?.square !== undefined) {
      tokens.push({ kind: 'square', value: groups.square });
    } else if (groups?.opening !== undefined) {
      tokens.push({ kind: 'text', value: groups.opening });
    } else if (groups?.piece !== undefined) {
      tokens.push({ kind: 'piece', value: groups.piece });
    }

    lastIndex = TOKEN_REGEX.lastIndex;
  }

  if (lastIndex < cleanText.length) {
    tokens.push({
      kind: 'text',
      value: cleanText.slice(lastIndex),
    });
  }

  return disambiguateBarePawnTokens(tokens, options);
}

/**
 * Tokenizes raw commentary text into structured tokens for testing and rendering.
 */
export function tokenizeCommentary(text: string, options?: HighlightOptions): CommentaryToken[] {
  if (!text) return [];
  return tokenizeCleanCommentary(stripInlineMarkdown(text), options);
}

function renderTokensToHtml(tokens: CommentaryToken[]): string {
  let html = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const escapedRaw = escapeHtml(tok.value);
    const escaped = escapedRaw.includes('\n') ? escapedRaw.replace(/\n/g, '<br>') : escapedRaw;
    switch (tok.kind) {
      case 'move': {
        const phaseAttr = tok.movePhase ? ` data-move-phase="${tok.movePhase}"` : '';
        html += `<span class="tok-move" data-move="${escapedRaw}"${phaseAttr}>${escaped}</span>`;
        break;
      }
      case 'square':
        html += `<span class="tok-square" data-square="${escapedRaw}">${escaped}</span>`;
        break;
      case 'piece':
        html += `<span class="tok-piece">${escaped}</span>`;
        break;
      default:
        html += escaped;
        break;
    }
  }
  return html;
}

/**
 * Formats a single commentary paragraph into highlighted inner HTML for incremental streaming.
 */
export function formatParagraphInnerHtml(
  rawParagraph: string,
  options?: HighlightOptions
): string {
  const cleaned = stripInlineMarkdown(rawParagraph).replace(/\r\n/g, '\n').trim();
  if (!cleaned) return '';
  return renderTokensToHtml(tokenizeCleanCommentary(cleaned, options));
}

/**
 * Formats raw model commentary into safe HTML with semantic `<span class="tok-*">` wrappers
 * and clean paragraph spacing.
 */
export function formatCommentaryHtml(text: string, options?: HighlightOptions): string {
  if (!text || !text.trim()) return '';

  const normalized = stripInlineMarkdown(text).replace(/\r\n/g, '\n');
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  return paragraphs
    .map(
      (para) =>
        `<p class="commentary-para">${renderTokensToHtml(tokenizeCleanCommentary(para, options))}</p>`
    )
    .join('');
}

/**
 * Normalizes a highlighted commentary move token (e.g. `"24... Nd4"`, `"25. Bxd5!"`,
 * `"0-0+"`, `"Qd1–h5"`) into a clean SAN or long-algebraic move string ready for
 * `resolveSanToSquares()`.
 */
export function extractSanFromMoveToken(rawMove: string): string {
  if (!rawMove) return '';
  let cleaned = rawMove.trim();
  // Strip leading move number prefixes like `24...`, `24…`, `25.`
  cleaned = cleaned.replace(/^\d+(?:\.{1,3}|\u2026)\s*/, '');
  // Normalize digit castling (0-0 / 0-0-0) to standard O-O / O-O-O
  cleaned = cleaned.replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O');
  // Normalize Unicode en/em dashes in long algebraic (`Qd1–h5` -> `Qd1-h5`)
  cleaned = cleaned.replace(/[\u2013\u2014]/g, '-');
  // Strip trailing annotation symbols (`!?`) while keeping check/mate if needed (or strip all)
  cleaned = cleaned.replace(/[!?]+$/, '');
  return cleaned.trim();
}

/**
 * Enhances `.tok-move` and `.tok-square` elements inside a rendered commentary container
 * so they are keyboard-focusable and clearly indicate board-hover interactivity.
 */
export function enhanceInteractiveTokens(container: ParentNode): void {
  const moves = container.querySelectorAll<HTMLElement>('.tok-move[data-move]');
  for (let i = 0; i < moves.length; i++) {
    const el = moves[i];
    if (!el.hasAttribute('tabindex')) {
      el.setAttribute('tabindex', '0');
    }
    if (!el.hasAttribute('role')) {
      el.setAttribute('role', 'button');
    }
    if (!el.hasAttribute('title')) {
      el.setAttribute('title', 'Hover or focus to highlight on board');
    }
  }
  const squares = container.querySelectorAll<HTMLElement>('.tok-square[data-square]');
  for (let i = 0; i < squares.length; i++) {
    const el = squares[i];
    if (!el.hasAttribute('tabindex')) {
      el.setAttribute('tabindex', '0');
    }
    if (!el.hasAttribute('role')) {
      el.setAttribute('role', 'button');
    }
    if (!el.hasAttribute('title')) {
      el.setAttribute('title', 'Hover or focus to highlight square on board');
    }
  }
}
