/**
 * Semantic Chess Token Highlighter for Second Coach Commentary.
 *
 * Highlights strictly four token categories in the coach commentary:
 * 1. Moves (`tok-move`): Warm ochre (#e5c07b) monospace with fine dashed underline.
 *    Handles numbered SAN moves (e.g., `24... Nd4`, `24… Nd4`, `25. Bxd5!`, `1. e4`),
 *    castling (`O-O`, `O-O-O`, `0-0`, `0-0-0` with optional `+#!?`),
 *    long algebraic (`Qd1-h5`, `e2-e4`), and standalone SAN tokens.
 * 2. Squares (`tok-square`): Slate chalk (#cbd5e1) monospace with pronounced 1.5px solid underline.
 *    Matches algebraic board coordinates (`a1` through `h8`).
 * 3. Pieces (`tok-piece`): Crisp semibold white (#ffffff) for chess piece names
 *    (`king`, `queen`, `rook`, `bishop`, `knight`, `pawn`, and plurals), excluding
 *    opening names like "King's Indian" or "Queen's Gambit".
 * 4. Terms (`tok-term`): a faint dotted underline under the first use of a harder chess term (`outpost`, `pawn storm`).
 *
 * Also provides pure helper functions for Variation 6A header formatting.
 */

import { meaningOf, TERM_PATTERN } from '../core/glossary.js';

type TokenKind = 'text' | 'move' | 'square' | 'piece' | 'term';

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
  /** When true, emit interactive keyboard attributes directly in rendered HTML. */
  interactive?: boolean;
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

/**
 * Ply number of the next move according to the FEN, so custom start positions keep their own move numbers.
 */
export function plyFromFen(fenBefore?: string): number | undefined {
  const fields = fenBefore?.trim().split(/\s+/) ?? [];
  const fullMove = Number(fields[5]);
  if (!Number.isInteger(fullMove) || fullMove < 1) return undefined;
  return (fullMove - 1) * 2 + (fields[1] === 'b' ? 2 : 1);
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

// Capture group indices: 1=move, 2=square, 3=opening, 4=term, 5=piece
// Using indexed capture groups avoids allocating a match.groups object on every regex match.
const TOKEN_REGEX = new RegExp(
  '(?<![A-Za-z0-9_])(?:' +
    // Group 1: Chess Moves (White move with optional Black reply, Black ellipsis single move, or unnumbered move)
    '(' +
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
    // Group 2: Board Squares (e.g. f7, a8, d4; allows f7-pawn, f7-square, a1-h8)
    '([a-h][1-8])(?![A-Za-z0-9_+#!?=])' +
    '|' +
    // Group 3: Capitalized opening names consumed as plain text so trailing piece words don't leak
    `(${OPENING_PHRASE})(?![A-Za-z0-9_])` +
    '|' +
    // Group 4: Chess terms, before the pieces because of "pawn storm"
    `(${TERM_PATTERN})(?![A-Za-z0-9_-])` +
    '|' +
    // Group 5: Chess Pieces
    `(${PIECE_WORD})(?![A-Za-z0-9_])` +
  ')',
  'g'
);

const WHITE_PAIR_SPLIT_REGEX = /^(\d+\.(?!\.)\s*\S+)(\s+)(\S+)$/;

/**
 * Strips simple inline Markdown delimiters (`**bold**`, `__bold__`, `` `code` ``)
 * that small local models occasionally emit, keeping commentary strictly unboxed.
 */
function stripInlineMarkdown(text: string): string {
  if (!text.includes('`') && !text.includes('**') && !text.includes('__')) {
    return text;
  }
  return text
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1');
}

function isBarePawnCandidate(val: string): boolean {
  if (val.length !== 2) return false;
  const f = val.charCodeAt(0);
  const r = val.charCodeAt(1);
  return f >= 97 && f <= 104 && r >= 50 && r <= 55; // [a-h][2-7]
}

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

// "e6 would be the French Defense"
const OPENING_AFTER_RE = /^\s+would\s+be\s+(?:the\s+)?[A-Z]/;

// Move-evaluating predicates immediately after a bare coordinate (e.g., "d4 is a solid alternative", "d4 is best").
const MOVE_PREDICATE_AFTER_RE =
  /^\s+(?:is|was|would\s+be)\s+(?:(?:a|an|the)\s+(?:very\s+|much\s+|far\s+|slightly\s+)?(?:good|great|best|strong|solid|sound|playable|sharp|active|dynamic|natural|flexible|quiet|patient|prophylactic|forcing|accurate|inaccurate|dubious|risky|premature|passive|slow|weak|poor|bad|terrible|losing|winning|better|worse|superior|inferior|reasonable|decent|fine|valid|viable|logical|principled|thematic|standard|main|top|only|forced|tactical|positional|aggressive|ambitious|bold|calm|careful|clever|useful|practical|interesting|tempting)\s+(?:move|choice|option|alternative|reply|response|idea|continuation|try|plan|way|push|advance|blunder|mistake|inaccuracy|error|oversight)|(?:a|an|the)\s+(?:move|choice|option|alternative|reply|response|idea|continuation|blunder|mistake|inaccuracy|error|oversight)\b|(?:just as good|a little stronger|best|better|stronger|strongest|solid|sound|playable|accurate|inaccurate|dubious|risky|premature|forcing|forced|the\s+best|the\s+only|the\s+top|even\s+better|much\s+better)\b)/i;

// Active chess-move verbs immediately after a bare coordinate (e.g., "d4 challenges...", "e4 forces...").
const MOVE_VERB_AFTER_RE =
  /^\s+(?:(?:immediately|directly|cleanly|safely|quickly|effectively|actually|simply|just|instead|also|still|only|merely)\s+)?(?:challenges?|opens?|grabs?|claims?|seizes?|strikes?|creates?|generates?|forces?|allows?|lets?|permits?|threatens?|develops?|gains?|wins?|loses?|blunders?|hangs?|misses?|keeps?|maintains?|preserves?|gives?|prepares?|sets?\s+up|initiates?|launches?|provokes?|prevents?|stops?|blocks?|avoids?|trades?|exchanges?|pushes?|advances?|captures?|takes?|undermines?|destroys?|breaks?|fights?|contests?|solves?|improves?|activates?|frees?|liberates?|cedes?|surrenders?|abandons?|neglects?|ignores?|overlooks?|walks?\s+into|runs?\s+into|invites?|falls?\s+into|meets?)\b/i;

function findLastSentenceBreak(str: string): number {
  for (let i = str.length - 1; i >= 0; i--) {
    const c = str.charCodeAt(i);
    if (c === 46 || c === 33 || c === 63 || c === 10) { // . ! ? \n
      return i;
    }
  }
  return -1;
}

function findFirstSentenceBreak(str: string): number {
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 46 || c === 33 || c === 63 || c === 10) { // . ! ? \n
      return i;
    }
  }
  return -1;
}

function sliceNearbyBefore(tokens: CommentaryToken[], index: number, maxChars = 72): string {
  let acc = '';
  for (let i = index - 1; i >= 0 && acc.length < maxChars; i--) {
    const tok = tokens[i];
    const val = tok.value;
    if (tok.kind === 'text') {
      const stopIdx = findLastSentenceBreak(val);
      if (stopIdx !== -1) {
        acc = val.slice(stopIdx + 1) + acc;
        break;
      }
    }
    acc = val + acc;
  }
  return acc;
}

function sliceNearbyAfter(tokens: CommentaryToken[], index: number, maxChars = 72): string {
  let acc = '';
  for (let i = index + 1; i < tokens.length && acc.length < maxChars; i++) {
    const tok = tokens[i];
    const val = tok.value;
    if (tok.kind === 'text') {
      const stopIdx = findFirstSentenceBreak(val);
      if (stopIdx !== -1) {
        acc += val.slice(0, stopIdx);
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
    if (tok.kind !== 'square' || !isBarePawnCandidate(tok.value)) {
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
      OPENING_AFTER_RE.test(nextText) ||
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
  let hasBarePawnCandidate = false;

  TOKEN_REGEX.lastIndex = 0;
  let match = TOKEN_REGEX.exec(cleanText);

  while (match !== null) {
    const matchIndex = match.index;
    if (matchIndex > lastIndex) {
      tokens.push({
        kind: 'text',
        value: cleanText.slice(lastIndex, matchIndex),
      });
    }

    const moveMatch = match[1];
    if (moveMatch !== undefined) {
      // Split White move pairs (`1. e4 e5`, `12. 0-0 Nf6`, `1. e4\ne5`) while preserving whitespace
      const pairMatch = moveMatch.match(WHITE_PAIR_SPLIT_REGEX);
      if (pairMatch) {
        tokens.push({ kind: 'move', value: pairMatch[1] });
        tokens.push({ kind: 'text', value: pairMatch[2] });
        tokens.push({ kind: 'move', value: pairMatch[3] });
      } else {
        tokens.push({ kind: 'move', value: moveMatch });
      }
    } else if (match[2] !== undefined) {
      const sq = match[2];
      if (!hasBarePawnCandidate && isBarePawnCandidate(sq)) {
        hasBarePawnCandidate = true;
      }
      tokens.push({ kind: 'square', value: sq });
    } else if (match[3] !== undefined) {
      tokens.push({ kind: 'text', value: match[3] });
    } else if (match[4] !== undefined) {
      tokens.push({ kind: 'term', value: match[4] });
    } else if (match[5] !== undefined) {
      tokens.push({ kind: 'piece', value: match[5] });
    }

    lastIndex = TOKEN_REGEX.lastIndex;
    match = TOKEN_REGEX.exec(cleanText);
  }

  if (lastIndex < cleanText.length) {
    tokens.push({
      kind: 'text',
      value: cleanText.slice(lastIndex),
    });
  }

  return hasBarePawnCandidate ? disambiguateBarePawnTokens(tokens, options) : tokens;
}

/**
 * Tokenizes raw commentary text into structured tokens for testing and rendering.
 */
export function tokenizeCommentary(text: string, options?: HighlightOptions): CommentaryToken[] {
  if (!text) return [];
  return tokenizeCleanCommentary(stripInlineMarkdown(text), options);
}

/** Without a title: its box would cover the text and the small board. */
const INTERACTIVE_ATTRS = ' tabindex="0" role="button"';

/** `told` holds the terms that are marked already, so that the underline comes once. */
function renderTokensToHtml(tokens: CommentaryToken[], interactive = false, told = new Set<string>()): string {
  let html = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const escapedRaw = escapeHtml(tok.value);
    const escaped = escapedRaw.includes('\n') ? escapedRaw.replace(/\n/g, '<br>') : escapedRaw;
    switch (tok.kind) {
      case 'move': {
        const phaseAttr = tok.movePhase ? ` data-move-phase="${tok.movePhase}"` : '';
        const interAttr = interactive ? INTERACTIVE_ATTRS : '';
        html += `<span class="tok-move" data-move="${escapedRaw}"${phaseAttr}${interAttr}>${escaped}</span>`;
        break;
      }
      case 'square': {
        const interAttr = interactive ? INTERACTIVE_ATTRS : '';
        html += `<span class="tok-square" data-square="${escapedRaw}"${interAttr}>${escaped}</span>`;
        break;
      }
      case 'term': {
        const meaning = meaningOf(tok.value);
        const isMarked = interactive && meaning !== null && !told.has(meaning);
        if (isMarked) told.add(meaning);
        html += isMarked ? `<span class="tok-term" data-term="${escapedRaw}"${INTERACTIVE_ATTRS}>${escaped}</span>` : escaped;
        break;
      }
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
 * Formats a single commentary paragraph into highlighted inner HTML.
 */
export function formatParagraphInnerHtml(
  rawParagraph: string,
  options?: HighlightOptions
): string {
  const cleaned = stripInlineMarkdown(rawParagraph);
  const normalized = cleaned.includes('\r') ? cleaned.replace(/\r\n/g, '\n') : cleaned;
  const trimmed = normalized.trim();
  if (!trimmed) return '';
  return renderTokensToHtml(
    tokenizeCleanCommentary(trimmed, options),
    Boolean(options?.interactive)
  );
}

/**
 * Formats raw model commentary into safe HTML with semantic `<span class="tok-*">` wrappers
 * and clean paragraph spacing.
 */
export function formatCommentaryHtml(text: string, options?: HighlightOptions): string {
  if (!text || !text.trim()) return '';

  const stripped = stripInlineMarkdown(text);
  const normalized = stripped.includes('\r') ? stripped.replace(/\r\n/g, '\n') : stripped;
  const paragraphs = normalized.split(/\n{2,}/);
  const interactive = Boolean(options?.interactive);

  const told = new Set<string>();
  let html = '';
  for (let i = 0; i < paragraphs.length; i++) {
    const para = paragraphs[i].trim();
    if (para.length === 0) continue;
    html += `<p class="commentary-para">${renderTokensToHtml(tokenizeCleanCommentary(para, options), interactive, told)}</p>`;
  }
  return html;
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
