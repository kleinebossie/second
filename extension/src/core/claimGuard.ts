/**
 * Claim guard for model text.
 *
 * The model writes good sentences and, now and then, a false one. Many of its claims can be
 * checked on the board: who is up a pawn, whether a move forks, whether a mate exists. This
 * module drops each sentence that the position and the engine lines contradict. It never
 * rewrites a sentence, and it keeps every claim that it cannot check.
 */

import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { isNormal, type Color, type Role, type Square } from 'chessops/types';
import { opposite, parseSquare, parseUci } from 'chessops/util';
import { PIECE_VALUES, winChance, type EngineEval } from '../../../core/ts/src/facts.js';

export interface ClaimContext {
  fen: string;
  /** The move to explain. Leave it out when the text explains a position. */
  moveUci?: string;
  evalBefore: EngineEval;
  evalAfter?: EngineEval | null;
  facts: string[];
  verdict?: string | null;
}

export interface GuardResult {
  text: string;
  dropped: string[];
}

export interface ClaimGuard {
  /** Check the finished sentences of a text. Set `final` when no more text will come. */
  check(text: string, final: boolean): GuardResult;
}

const ROLE = '(pawn|knight|bishop|rook|queen|king)';
/** A dot after a move number, as in "3. Bb5" or "2... Nc6", does not end a sentence. */
const SENTENCE_RE = /[^\s][\s\S]*?(?:(?<!(?:^|\s)\d+\.*)[.!?]+(?=\s|$)|$)/g;
/** These openings lean on the sentence before them, so they fall with it. */
const DEPENDENT_RE = /^(this|that|these|those|it|such|the (pin|fork|skewer|resulting|discovered|threat|exchange|trade))\b/i;
const NEGATED_RE = /\b(avoid|avoids|avoiding|without|prevent|prevents|preventing|stop|stops|stopping|no|not|never|cannot|instead of|risk|risks|threat|threats|threaten|threatens|could|would|might)\b/i;
const MAX_LINE_PLIES = 10;
/** A side with a win chance outside this band does not have a balanced game. */
const BALANCED_BAND: readonly [number, number] = [32, 68];

/** Return true when the words before a claim turn it around ("avoids losing a pawn"). */
function isNegated(sentence: string, claimIndex: number): boolean {
  return NEGATED_RE.test(sentence.slice(0, claimIndex));
}

interface Line {
  /** Every position on the line, first the one before its first move. */
  all: Chess[];
  /** Positions where no exchange is under way. */
  quiet: Chess[];
}

function followLine(start: Chess, uciMoves: string[]): Line {
  const all = [start];
  const quiet: Chess[] = [];
  let pos = start;
  let finished = true;
  for (const uci of uciMoves.slice(0, MAX_LINE_PLIES)) {
    const move = parseUci(uci);
    if (!move || !isNormal(move) || !pos.isLegal(move)) break;
    const next = pos.clone();
    next.play(move);
    const captures = pos.board.occupied.size() !== next.board.occupied.size();
    if (!captures && !pos.isCheck() && !next.isCheck()) quiet.push(pos);
    finished = !captures;
    all.push(next);
    pos = next;
  }
  if (finished) quiet.push(pos);
  return { all, quiet };
}

/** Material balance in pawns, positive when `side` has more. */
function balance(pos: Chess, side: Color): number {
  let sum = 0;
  for (const role of ['pawn', 'knight', 'bishop', 'rook', 'queen'] as const) {
    sum += PIECE_VALUES[role] * (pos.board.pieces(side, role).size() - pos.board.pieces(opposite(side), role).size());
  }
  return sum;
}

function isUndefended(pos: Chess, sq: Square): boolean {
  const piece = pos.board.get(sq);
  return Boolean(piece) && pos.kingAttackers(sq, piece!.color, pos.board.occupied).isEmpty();
}

/** The side that a phrase talks about: the last one named before it, else the first after it. */
function sideNear(sentence: string, index: number): Color | null {
  const before = [...sentence.slice(0, index).matchAll(/\b(white|black)\b(?!('s)? (pawn|knight|bishop|rook|queen|king|piece)s?\b)/gi)].pop();
  const found = before ?? /\b(white|black)\b(?!('s)? (pawn|knight|bishop|rook|queen|king|piece)s?\b)/i.exec(sentence.slice(index));
  return found ? (found[1].toLowerCase() as Color) : null;
}

/** Range of balances, in pawns, that make "up <amount>" a fair description. */
function amountRange(amount: string | undefined): [number, number] {
  const a = (amount ?? '').toLowerCase();
  if (/two pawns|two extra pawns/.test(a)) return [2, 2.5];
  if (/two/.test(a)) return [5, 99];
  if (/pawns/.test(a)) return [2, 99];
  if (/pawn/.test(a)) return [1, 1.5];
  if (/exchange/.test(a)) return [1, 3];
  if (/knight|bishop|minor/.test(a)) return [2, 4];
  if (/rook/.test(a)) return [4, 6];
  if (/queen/.test(a)) return [5, 99];
  if (/piece/.test(a)) return [2, 99];
  return [0.5, 99];
}

const AMOUNT = '((?:a |an |the |one |two |three )?(?:full |extra |clean |whole )*(?:minor |central )?(?:pawns?|pieces?|knights?|bishops?|rooks?|queens?|exchange|material))';
const UP_RE = new RegExp(`\\b(up|ahead|down|behind)(?: by)?(?: in)? ${AMOUNT}\\b`, 'gi');
const EXTRA_RE = /\b(?:an? |the |its |their |two |with )*extra (pawns?|(?:minor )?pieces?|knights?|bishops?|rooks?|queens?|material)\b/gi;
const EQUAL_MATERIAL_RE = /\b(?:equal material|material (?:\w+ )?(?:is |remains |stays |stay |remain )?(?:\w+ )?(?:equal|balanced|even|level))\b/i;
const BALANCED_RE = /\b(?:(?:position|game)(?: \w+)? (?:balanced|equal)|(?:balanced|equal) (?:position|game|middlegame|endgame)|equal (?:winning )?chances)\b(?! in material)/i;
const ADVANTAGE_RE = /\b(winning|decisive|clear|massive|huge|dominant) (?:advantage|position|edge|lead)\b/i;
/** The lowest win chance that supports such words. */
const ADVANTAGE_MIN_CHANCE = { winning: 62, other: 58 };
const HYPOTHETICAL_RE = /\b(if|tries|try|would|could|unless)\b/i;
const EQUALIZE_RE = /\bequali[sz](?:e|es|ing)\b/i;
const MATE_RE = /\b(?:checkmate|mates|mated|mating|forced mate)\b/i;
const MOTIFS: Array<[RegExp, string]> = [
  [/\b(?:fork|forks|forked|forking|double attack)\b/i, 'fork'],
  [/\bskewer(?:s|ed|ing)?\b/i, 'skewer'],
  [/\bdiscovered (?:attack|check)\b/i, 'discovered'],
];
const PIN_RE = /\b(?:pin|pins|pinned|pinning)\b/i;
const PIECE_ON_RE = new RegExp(`\\b(?:(white|black)(?:'s)? )?${ROLE} on ([a-h][1-8])\\b`, 'gi');
const UNDEFENDED_RE = new RegExp(`\\bundefended (?:(white|black) )?${ROLE}(?: on ([a-h][1-8]))?\\b`, 'gi');
const QUEEN_TRADE_RE = /\b(?:trade|trades|trading|exchange|exchanges|exchanging) (?:of )?(?:the )?queens\b|\bqueen (?:trade|exchange)\b/i;

export function createClaimGuard(ctx: ClaimContext): ClaimGuard | null {
  const setup = parseFen(ctx.fen);
  if (setup.isErr) return null;
  const start = Chess.fromSetup(setup.value);
  if (start.isErr) return null;
  const before = start.value;
  const move = ctx.moveUci ? parseUci(ctx.moveUci) : undefined;
  if (ctx.moveUci && (!move || !isNormal(move) || !before.isLegal(move))) return null;

  const mover = before.turn;
  const moveSan = move ? makeSan(before, move) : null;
  const pvAfter = ctx.evalAfter?.pvs?.[0];
  const pvBest = ctx.evalBefore.pvs?.[0];
  const played = followLine(before, ctx.moveUci ? [ctx.moveUci, ...(pvAfter?.moves ?? [])] : []);
  const best = followLine(before, pvBest?.moves ?? []);
  const positions = [...played.all, ...best.all];
  // The root counts as settled only when nothing hangs on the move itself
  const settled = [before, ...played.quiet, ...best.quiet];
  const after = played.all[1] ?? before;
  const factText = ctx.facts.join('\n').toLowerCase();
  const scores = [pvAfter?.score, pvBest?.score].filter((s) => s !== undefined);
  const hasMate = after.isCheckmate() || scores.some((s) => s!.type === 'mate') || /\bcheckmate\b|#/.test(factText);
  const chances = scores.map((s) => winChance(s!, mover === 'white'));
  const inBand = (c: number) => c >= BALANCED_BAND[0] && c <= BALANCED_BAND[1];
  const isBalanced = chances.length === 0 || chances.some(inBand);

  const materialFits = (side: Color | null, sign: number, [lo, hi]: [number, number]): boolean =>
    settled.some((p) => {
      const b = side ? balance(p, side) * sign : Math.abs(balance(p, 'white'));
      return b >= lo && b <= hi;
    });

  /** Return the reason why a sentence is false, or null when nothing contradicts it. */
  function contradiction(sentence: string): string | null {
    for (const [re, word] of MOTIFS) {
      if (re.test(sentence) && !factText.includes(word)) return word;
    }
    if (PIN_RE.test(sentence) && !/\bpins\b/.test(factText)) {
      const real = positions.some((p) => {
        const c = p.ctx();
        return c.king !== undefined && c.blockers.intersect(p.board[p.turn]).nonEmpty();
      });
      if (!real) return 'pin';
    }
    if (MATE_RE.test(sentence) && !hasMate) return 'mate';

    for (const m of sentence.matchAll(PIECE_ON_RE)) {
      const sq = parseSquare(m[3].toLowerCase())!;
      const role = m[2].toLowerCase() as Role;
      const color = m[1]?.toLowerCase();
      const found = positions.some((p) => {
        const piece = p.board.get(sq);
        return piece?.role === role && (!color || piece.color === color);
      });
      if (!found) return 'piece';
    }
    for (const m of sentence.matchAll(UNDEFENDED_RE)) {
      const color = m[1]?.toLowerCase();
      const role = m[2].toLowerCase() as Role;
      const sq = m[3] ? parseSquare(m[3].toLowerCase()) : undefined;
      const found = positions.some((p) =>
        [...p.board[role]].some(
          (s) => (sq === undefined || s === sq) && (!color || p.board.get(s)!.color === color) && isUndefended(p, s)
        )
      );
      if (!found) return 'undefended';
    }
    const trade = QUEEN_TRADE_RE.exec(sentence);
    if (trade && !HYPOTHETICAL_RE.test(sentence) && !isNegated(sentence, trade.index)) {
      const traded = [played, best].some((l) => l.all.some((p) => p.board.queen.isEmpty()));
      if (!traded) return 'queen trade';
    }
    for (const m of sentence.matchAll(UP_RE)) {
      const sign = /up|ahead/i.test(m[1]) ? 1 : -1;
      if (isNegated(sentence, m.index)) continue;
      if (!materialFits(sideNear(sentence, m.index), sign, amountRange(m[2]))) return 'material';
    }
    for (const m of sentence.matchAll(EXTRA_RE)) {
      if (isNegated(sentence, m.index)) continue;
      const amount = /\btwo\b/i.test(m[0]) ? `two ${m[1]}` : m[1];
      if (!materialFits(sideNear(sentence, m.index), 1, amountRange(amount))) return 'material';
    }
    const equal = EQUAL_MATERIAL_RE.exec(sentence);
    if (equal && !isNegated(sentence, equal.index) && !settled.some((p) => balance(p, 'white') === 0)) {
      return 'material';
    }
    const balanced = BALANCED_RE.exec(sentence) ?? EQUALIZE_RE.exec(sentence);
    if (balanced && !isNegated(sentence, balanced.index) && !isBalanced) return 'balance';
    const advantage = ADVANTAGE_RE.exec(sentence);
    if (advantage && !isNegated(sentence, advantage.index) && chances.length > 0) {
      const min = /winning|decisive/i.test(advantage[1]) ? ADVANTAGE_MIN_CHANCE.winning : ADVANTAGE_MIN_CHANCE.other;
      const side = sideNear(sentence, advantage.index);
      const reached = chances.some((c) => (side === null ? Math.max(c, 100 - c) : side === mover ? c : 100 - c) >= min);
      if (!reached) return 'advantage';
    }
    return null;
  }

  const wasBad = ctx.verdict === 'Blunder' || ctx.verdict === 'Mistake' || ctx.verdict === 'Inaccuracy';
  const bestMove = pvBest?.moves?.[0] ? parseUci(pvBest.moves[0]) : undefined;
  const bestSan = bestMove && isNormal(bestMove) && before.isLegal(bestMove) ? makeSan(before, bestMove) : null;
  const replyFact = ctx.facts.find((f) => /best reply is/.test(f)) ?? '';

  /** Plain engine facts, used when the opening sentence of the model was false. */
  function engineLead(): string {
    if (!moveSan) return bestSan ? `The best move here is ${bestSan}.` : '';
    if (after.isCheckmate()) return `${moveSan} is checkmate.`;
    const lead = wasBad
      ? `${moveSan} is ${/^[AEIOU]/.test(ctx.verdict!) ? 'an' : 'a'} ${ctx.verdict!.toLowerCase()}.`
      : ctx.verdict === 'Best' || ctx.verdict === 'Only move'
        ? `${moveSan} is the best move here.`
        : `${moveSan} is a good move.`;
    return replyFact ? `${lead} ${replyFact}` : lead;
  }

  const verdicts = new Map<string, string | null>();
  const reasonFor = (sentence: string): string | null => {
    let reason = verdicts.get(sentence);
    if (reason === undefined) {
      reason = contradiction(sentence);
      verdicts.set(sentence, reason);
    }
    return reason;
  };

  return {
    check(text, final) {
      const dropped: string[] = [];
      let isLead = true;
      const paragraphs: string[] = [];
      const parts = text.split(/\n{2,}/);
      parts.forEach((part, partIndex) => {
        const kept: string[] = [];
        let previousDropped = false;
        const sentences = part.match(SENTENCE_RE) ?? [];
        sentences.forEach((raw, i) => {
          const sentence = raw.trim();
          if (!sentence) return;
          // The last sentence of a live stream can still change
          const isOpen = !final && partIndex === parts.length - 1 && i === sentences.length - 1;
          if (isOpen) return;
          const reason = reasonFor(sentence);
          if (reason || (previousDropped && DEPENDENT_RE.test(sentence))) {
            dropped.push(sentence);
            previousDropped = true;
            const lead = isLead ? engineLead() : '';
            if (lead) kept.push(lead);
          } else {
            previousDropped = false;
            kept.push(sentence);
          }
          isLead = false;
        });
        if (kept.length > 0) paragraphs.push(kept.join(' '));
      });
      let out = paragraphs.join('\n\n');
      if (final && dropped.length > 0 && wasBad && bestSan && bestSan !== moveSan && !out.includes(bestSan.replace(/[+#]$/, ''))) {
        out += ` The best move is ${bestSan}.`;
      }
      return { text: out, dropped };
    },
  };
}
