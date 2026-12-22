/**
 * Claim guard for model text.
 *
 * The model writes good sentences and, now and then, a false one. Many of its claims can be
 * checked on the board: who is up a pawn, whether a move forks, whether a mate exists. This
 * module drops each sentence that the position and the engine lines contradict. It keeps every
 * claim that it cannot check, and it changes no words except "Nc6 plus", which becomes "Nc6+".
 */

import { attacks as attacksOf } from 'chessops/attacks';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan, parseSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import { type Color, isNormal, type Role, type Square } from 'chessops/types';
import { opposite, parseSquare, parseUci } from 'chessops/util';
import { type EngineEval, PIECE_VALUES, winChance } from '../../../core/ts/src/facts.js';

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
const NEGATED_RE = /\b(avoid|avoids|avoiding|without|prevent|prevents|preventing|stop|stops|stopping|no|not|never|cannot|instead of|risk|risks|threat|threats|threaten|threatens|could|would|might|neither|nor|nobody|fails?|\w+n't)\b/i;
const MAX_LINE_PLIES = 10;
/** A side with a win chance outside this band does not have a balanced game. */
const BALANCED_BAND: readonly [number, number] = [39, 61];

/** Return true when the words before a claim turn it around ("avoids losing a pawn"). */
function isNegated(sentence: string, claimIndex: number): boolean {
  return NEGATED_RE.test(sentence.slice(0, claimIndex));
}

const DENIED_RE =
  /(?:\b(?:no|not an?|without|never)|(?<!\b(?:cannot|can't|not|never|to) )\b(?:avoid|prevent|stop|sidestep|block|end)(?:s|ed|ing|ped|ping)?|\bto (?:avoid|prevent|stop|sidestep|block))\b(?: [\w']+){0,4} $/i;
/** Words that move a claim into the future: "hopes to place a knight on d5". */
const PLAN_RE = /\b(?:plans?|wants?|hopes?|aims?|prepar(?:e|es|ing)|ideas?|later|eventually|could|would|might|if|bring|place|put|reach|maneuver|reroute|goal)\b/i;
/** "no fork", "avoids a fork", "stops Black from forking": the sentence denies the motif. */
function isDenied(sentence: string, re: RegExp): boolean {
  const claim = re.exec(sentence);
  return Boolean(claim) && DENIED_RE.test(sentence.slice(0, claim!.index));
}

interface Line {
  /** Every position on the line, first the one before its first move. */
  all: Chess[];
  /** Positions where no exchange is under way. */
  quiet: Chess[];
}

function canCaptureOn(pos: Chess, square: Square): boolean {
  return [...pos.allDests().values()].some((dests) => dests.has(square));
}

/** Return true when one of the two sides could mate with one move, if it were its turn. */
function hasMateInOne(pos: Chess): boolean {
  const flipped = pos.clone();
  flipped.turn = opposite(pos.turn);
  return [pos, ...(pos.isCheck() ? [] : [flipped])].some((p) =>
    [...p.allDests()].some(([from, dests]) =>
      [...dests].some((to) => {
        const next = p.clone();
        const promotes = p.board.get(from)?.role === 'pawn' && (to < 8 || to >= 56);
        next.play({ from, to, ...(promotes ? { promotion: 'queen' as const } : {}) });
        return next.isCheckmate();
      })
    )
  );
}

function followLine(start: Chess, uciMoves: string[]): Line {
  const all = [start];
  const quiet: Chess[] = [];
  let pos = start;
  let finished = true;
  let lastTo: Square | undefined;
  for (const uci of uciMoves.slice(0, MAX_LINE_PLIES)) {
    const move = parseUci(uci);
    if (!move || !isNormal(move) || !pos.isLegal(move)) break;
    const next = pos.clone();
    next.play(move);
    const captures = pos.board.occupied.size() !== next.board.occupied.size();
    if (!captures && !pos.isCheck() && !next.isCheck()) quiet.push(pos);
    finished = !captures;
    lastTo = move.to;
    all.push(next);
    pos = next;
  }
  // A line can stop on a capture that nobody can take back
  if (finished || (lastTo !== undefined && !canCaptureOn(pos, lastTo))) quiet.push(pos);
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

const MINORS = ['knight', 'bishop'] as const;
const PIECES = ['knight', 'bishop', 'rook', 'queen'] as const;

/** Return true when "`side` is up <amount>" is a fair description of the position. */
function isUp(pos: Chess, side: Color, amount: string): boolean {
  if (balance(pos, side) <= 0) return false;
  const a = amount.toLowerCase();
  const net = (role: Role) => pos.board.pieces(side, role).size() - pos.board.pieces(opposite(side), role).size();
  const sum = (roles: readonly Role[], value: (role: Role) => number) =>
    roles.reduce((total, role) => total + value(role) * net(role), 0);
  const count = /\bthree\b/.test(a) ? 3 : /\btwo\b/.test(a) ? 2 : 1;
  if (/pawn/.test(a)) {
    return (count === 1 ? net('pawn') >= 1 : net('pawn') === count) && sum(PIECES, (r) => PIECE_VALUES[r]) >= 0;
  }
  if (/exchange/.test(a)) return net('rook') >= 1 && sum(MINORS, () => 1) <= -1;
  if (/minor/.test(a)) return sum(MINORS, () => 1) >= count;
  if (/piece/.test(a)) return sum(PIECES, () => 1) >= count || sum(PIECES, (r) => PIECE_VALUES[r]) >= 3 * count;
  const role = PIECES.find((r) => a.includes(r));
  return role ? net(role) >= count : true;
}

const AMOUNT = '((?:a |an |the |one |two |three )?(?:full |extra |clean |whole )*(?:minor |central )?(?:pawns?|pieces?|knights?|bishops?|rooks?|queens?|exchange|material))';
/** Not "gives up a pawn" or "picks up a queen". */
const UP_RE = new RegExp(`(?<!\\b(?:giv(?:e|es|ing|en)|gave|pick(?:s|ed|ing)?|end(?:s|ed|ing)?|set(?:s|ting)?) )\\b(up|ahead|down|behind)(?: by)?(?: in)? ${AMOUNT}\\b`, 'gi');
/** "a piece up", "two pawns down". */
const AMOUNT_UP_RE = /\b((?:an? |the |two |three )(?:full |whole |clean )?(?:pawns?|pieces?|knights?|bishops?|rooks?|queens?|exchange)) (up|ahead|down|behind)\b(?! (?:to|the|on|for)\b)/gi;
/** "Black is winning", "White is better". */
const STANDS_RE = /\b(white|black) (?:is|stands|remains) (?:now |still |already |completely |clearly |much |slightly |totally |simply )*(winning|better|losing|worse|lost)\b(?! (?:at|the(?! game)|a|an|to|by|off|in (?:material|space|development|time)|placed|prepared|developed|material|space|time)\b)/i;
const CLAIMED_VERDICT_RE = /^(?:the move |playing |capturing with |white's |black's )?((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?) (?:is|was) (?:(?:actually|really|clearly|still|simply|also|indeed|certainly|definitely) )?(?:an? |the )?(?:very |only |truly |really )?(good|solid|sound|great|strong|excellent|best|correct|fine|blunder|mistake|inaccuracy)\b/i;
/** "This is the best move": about the played move, unless the sentence before names the best one. */
const THIS_VERDICT_RE = /^(?:this|it|this move) (?:is|was) (?:(?:actually|really|clearly|still|simply|also|indeed) )?(?:an? |the )(?:very )?(good|solid|sound|great|strong|excellent|best|correct) (?:developing |natural |positional |attacking |defensive )?(?:move|choice|option)\b/i;
const CLAIMS_BEST_RE = /\bthe (?:best|correct) (?:move|choice|option)\b/i;
const EXTRA_RE = /\b(?:an? |the |its |their |two |with )*extra (pawns?|(?:minor )?pieces?|knights?|bishops?|rooks?|queens?|material)\b/gi;
const EQUAL_MATERIAL_RE = /\b(?:equal material|material (?:\w+ )?(?:is |remains |stays |stay |remain )?(?:\w+ )?(?:equal|balanced|even|level))\b/i;
const BALANCED_RE = /\b(?:(?:position|game)(?: \w+)? (?:balanced|equal)|(?:balanced|equal) (?:position|game|middlegame|endgame)|equal (?:winning )?chances)\b(?! in material)/i;
const ADVANTAGE_RE = /\b(winning|decisive|clear|massive|huge|dominant) (?:advantage|position|edge|lead)\b/i;
/** The lowest win chance that supports such words. */
const ADVANTAGE_MIN_CHANCE = { winning: 62, other: 58 };
/** "Rd2 throws away a winning advantage" talks about the position before the move. */
const GONE_RE = /\b(?:throw\w*|los(?:es?|ing|t)|giv(?:es?|ing) (?:up|away)|drop\w*|miss\w*|wast\w+|squander\w*|ruin\w*|end(?:s|ing)?|had|was|from|instead|unlike|slip\w*|no longer)\b/i;
const HYPOTHETICAL_RE = /\b(if|tries|try|would|could|unless)\b/i;
const EQUALIZE_RE = /\bequali[sz](?:e|es|ing)\b/i;
const MATE_RE = /\b(?:checkmat(?:e|es|ed|ing)|mate|mates|mated|mating)\b/i;
/** "threatens mate" can be true while the engine line has no mate in it. */
const MATE_THREAT_RE = /\b(?:threat\w*|if|could|would|might|may|unless|defends?|defending|allow\w*|risk\w*)\b/i;
const FORK_RE = /\b(?:fork|forks|forked|forking|double attack)\b/i;
const ANY_SAN_RE = /\b(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8]|[a-h][1-8])(?:=[QRBN])?/g;
const MOTIFS: Array<[RegExp, string]> = [
  [FORK_RE, 'fork'],
  [/\bskewer(?:s|ed|ing)?\b/i, 'skewer'],
  [/\bdiscovered (?:attack|check)\b/i, 'discovered'],
];
const PIN_RE = /\b(?:pin|pins|pinned|pinning)\b/i;
const PIECE_ON_RE = new RegExp(`\\b(?:(white|black)(?:'s)? )?${ROLE} on ([a-h][1-8])\\b`, 'gi');
const UNDEFENDED_RE = new RegExp(`\\bundefended (?:(white|black) )?${ROLE}(?: on ([a-h][1-8]))?\\b`, 'gi');
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five'];
/** The model sometimes spells out the check sign. */
const SPELLED_CHECK_RE = /\b([KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8](?:=[QRBN])?) plus\b(?! (?:the|a|an)\b)/g;
/** "loses material", "loses a piece": a lasting loss, not a trade. */
const LOSES_RE = /\b(?:loses|losing|lost) (?:material|a (?:full |whole |minor )?(?:piece|knight|bishop|rook|queen|pawn))\b/i;
/** "prepares to open the f-file" */
const FILE_PLAN_RE = /\b(?:prepar\w*|plans? to|wants?|hopes?|aims?|later|eventually|could|would|might|if|to open)\b/i;
/** The side right before "loses": "Black loses", "Black then simply loses". */
const LOSER_RE = /\b(white|black)(?: (?:is|will|then|now|also|simply|just|soon|quickly|immediately|has|be|ends|up|must|can|already|can't|afford|to)){0,3} $/i;
const FILE_RE = /\b([a-h])-file\b(?:[^.]*? (?:helps?|helping|favou?rs?|gives?|lets?|allows?|for) (?:the )?(white|black)\b)?/i;
const DELIVERS_MATE_RE =
  /((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?)[+#]?) (?:to deliver|delivers?|and delivers?|, delivering) (?:\w+ )?(?:check)?mate|(?:deliver|delivers|delivering) (?:\w+ )?(?:check)?mate with ((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?)[+#]?)/i;
const DRAWN_RE = /\bdrawn\b(?! (?:in|into|out|away|to|toward|towards|forward|from|back|by)\b)|\ba draw\b/i;
const MATE_IN_RE = /\bmate\w* in (?:just )?(one|two|three|four|five)\b/i;
const PLAYS_RE =
  /\b(white|black) (?:must |can |will |then |now |simply |likely |should )*(?:plays?|repl(?:y|ies) with|responds? with|delivers? (?:immediate )?(?:checkmate|check|mate) with|checks? with|continues? with) ((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?)/gi;
const CAPTURE_SAN_RE = /\b(?:[KQRBN][a-h]?[1-8]?|[a-h])x[a-h][1-8](?:=[QRBN])?[+#]?/g;
/** "captures the knight", not "captures the knight's defender" or "attacks the knight". */
const TAKES_RE =
  /\b(?:captures?|capturing|takes?|taking|wins?|winning) (?:the |an? )(?:(?:white|black|undefended|loose|central|full|free|enemy) )*(pawn|knight|bishop|rook|queen|piece)\b(?!')/i;
/** "creates a threat of Qb5+", "keeps the threat of Qh5 alive". */
const THREAT_SAN_RE = /\bthreat (?:of|to play) ((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8]))/i;
/** "for free", "a free piece", "wins a full rook": nothing may take back. */
const FREE_RE = /\bfor free\b|\bfree (?:pawn|piece|knight|bishop|rook|queen|material)\b/i;
/** "wins a piece": an even trade does not win one. */
const WINS_PIECE_RE = /\b(?:wins?|winning) (?:an? |the )?(?:full |whole |clean |minor )?(?:piece|knight|bishop|rook|queen)\b/i;
const WRONG_WING_RE = /(?<!-)\bO-O\b(?!-O)(?:(?!\b(?:away|attack\w*|from|against|while|and)\b)[^.])*\b(?:king|castl\w+)\b(?:(?!\b(?:away|attack\w*|from|against|while|and)\b)[^.])* (?:to|on) the queenside\b|\bO-O-O\b(?:(?!\b(?:away|attack\w*|from|against|while|and)\b)[^.])*\b(?:king|castl\w+)\b(?:(?!\b(?:away|attack\w*|from|against|while|and)\b)[^.])* (?:to|on) the kingside\b/;
/** "The black king is in check". */
const IN_CHECK_RE = /\b(white|black)(?:'s)?(?: king)? is (?:now |already |still )?in check\b/i;
/** "The knight on c6 attacks the queen". */
const ATTACKS_ROLE_RE = new RegExp(`\\b${ROLE} on ([a-h][1-8]) (?:now |also |directly |immediately |already )*attacks (?:the |a |an )?(?:(?:white|black|enemy|undefended|loose) )*${ROLE}\\b(?!')`, 'i');
const WINS_GAME_RE = /\bsecures? (?:the |a |an )?(?:easy |quick )?(?:win|victory)\b|\bforced win\b|\bwins? (?:the game|easily)\b|\bwinning easily\b|\beasy win\b|\b(?:completely|totally|clearly|easily|simply) (?:winning|won|lost|losing)\b/i;
/** "White wins the game", "Black has a forced mate", "this gives White an easy win". */
const WINNER_RE =
  /\b(white|black) (?:then |now |simply |also |quickly |still |immediately )?(?:(?:wins (?:the game|easily|quickly|by force)|checkmates|mates|delivers (?:check)?mate)\b|(?:has|gets|secures|gains) (?:a |an |the )?(?:forced |easy |quick |winning )*(?:win|victory|mate|checkmate)\b)|\bgives (white|black) (?:a |an )?(?:forced |easy |quick )*(?:win|victory|mate|checkmate)\b/i;
const GOOD_CHANCES_RE = /\b(?:good|strong|excellent|high|great) winning chances\b|\bwinning chances (?:very )?(?:high|strong|good)\b/i;
const BOTH_SIDES_RE = /\bchances for both (?:sides|players)\b/i;
const DEVELOPS_RE = /\b(([KQRBN]?)[a-h]?[1-8]?x?[a-h][1-8])[+#]?,? (?:which |safely |also |simply |quickly )*(?:develops|developing) (?:the |a |its |their )?(?:(?:white|black|light-squared|dark-squared|kingside|queenside|king's|queen's) )*(knight|bishop|rook|queen)\b/i;
/** "after losing the queen" talks about the played line. */
const AFTER_LOSS_RE = /\bafter (?:losing|the loss)\b/i;
const PINNED_TO_RE =
  /\bpin(?:s|ning)? (?:the |a )?(?:(?:white|black|undefended) )*(pawn|knight|bishop|rook|queen)(?: on [a-h][1-8])? (?:to|against) (?:the |its |their )?(?:(?:white|black|uncastled) )*(rook|queen|king)\b/i;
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
  const bestMove = pvBest?.moves?.[0] ? parseUci(pvBest.moves[0]) : undefined;
  const bestSan = bestMove && isNormal(bestMove) && before.isLegal(bestMove) ? makeSan(before, bestMove) : null;
  const settled = [before, ...played.quiet, ...best.quiet];
  /** The settled positions that a sentence talks about. A named move rules out the position before it. */
  function settledFor(sentence: string): Chess[] {
    if (!moveSan || !bestSan || bestSan === moveSan) return settled;
    const names = (san: string) => sentence.includes(san.replace(/[+#]$/, ''));
    const line = names(moveSan) === names(bestSan) ? (AFTER_LOSS_RE.test(sentence) ? played : null) : names(bestSan) ? best : played;
    const later = line?.quiet.filter((p) => p !== before) ?? [];
    return later.length > 0 ? later : settled;
  }
  const after = played.all[1] ?? before;
  const isGoodVerdict = ctx.verdict === 'Best' || ctx.verdict === 'Only move' || ctx.verdict === 'Good';
  const factText = ctx.facts.join('\n').toLowerCase();
  const scores = [pvAfter?.score, pvBest?.score].filter((s) => s !== undefined);
  const hasMate = after.isCheckmate() || scores.some((s) => s!.type === 'mate') || /\bcheckmate\b|#/.test(factText);
  /** A piece other than the one that moved gives check somewhere on the engine lines. */
  const hasDiscoveredCheck = [played, best].some((l) =>
    l.all.some((p, i) => {
      if (i === 0) return false;
      const previous = l.all[i - 1];
      const landed = p.board[previous.turn].diff(previous.board[previous.turn]);
      return p.ctx().checkers.diff(landed).nonEmpty();
    })
  );
  const mateDistances = scores.filter((s) => s!.type === 'mate').map((s) => Math.abs(Number(s!.value)));
  const chances = after.isStalemate() ? [50] : scores.map((s) => winChance(s!, mover === 'white'));
  const inBand = (c: number) => c >= BALANCED_BAND[0] && c <= BALANCED_BAND[1];
  const chanceAfter = pvAfter?.score ? winChance(pvAfter.score, mover === 'white') : undefined;
  const chanceBest = pvBest?.score ? winChance(pvBest.score, mover === 'white') : undefined;
  /** The win chances that a sentence talks about: after the best move, after the played one, or either. */
  function chancesFor(sentence: string): number[] {
    if (after.isStalemate()) return [50];
    if (GONE_RE.test(sentence)) return chances;
    const named = (san: string | null) => Boolean(san && sentence.includes(san.replace(/[+#]$/, '')));
    const both = [chanceAfter, chanceBest].filter((c) => c !== undefined) as number[];
    if (!moveSan || !bestSan || bestSan === moveSan || named(moveSan) === named(bestSan)) return both;
    const one = named(bestSan) ? chanceBest : chanceAfter;
    return one === undefined ? both : [one];
  }

  const materialFits = (sentence: string, side: Color | null, sign: number, amount: string): boolean =>
    settledFor(sentence).some((p) =>
      side ? isUp(p, sign > 0 ? side : opposite(side), amount) : isUp(p, 'white', amount) || isUp(p, 'black', amount)
    );

  /** Every move in the known positions that a SAN can stand for. */
  const captured = new Map<string, Set<Role>>();
  const sidesOf = (san: string): Set<Color> => {
    const sides = new Set<Color>();
    const roles = new Set<Role>();
    for (const p of positions) {
      const m = parseSan(p, san);
      if (!m || !isNormal(m)) continue;
      sides.add(p.turn);
      const target = p.board.get(m.to);
      if (target && target.color !== p.turn) roles.add(target.role);
      else if (/x/.test(san)) roles.add('pawn');
    }
    captured.set(san, roles);
    return sides;
  };

  /** Return false when the piece that plays this move has already left its first rank. */
  const leavesHome = (san: string): boolean => {
    const from = positions.flatMap((p) => {
      const m = parseSan(p, san);
      return m && isNormal(m) ? [m.from >> 3] : [];
    });
    return from.length === 0 || from.some((rank) => rank === 0 || rank === 7);
  };
  /** Return true when a move in the sentence attacks every piece that the sentence says it forks. */
  const namesRealFork = (sentence: string): boolean => {
    const said = [...sentence.slice(FORK_RE.exec(sentence)?.index ?? 0).matchAll(/\b(king|queen|rook|bishop|knight)s?\b/gi)].map((m) => m[1].toLowerCase() as Role);
    return [...sentence.matchAll(ANY_SAN_RE)].some(([san]) =>
      positions.some((p) => {
        const m = parseSan(p, san);
        if (!m || !isNormal(m)) return false;
        const next = p.clone();
        next.play(m);
        const targets = attacksOf(next.board.get(m.to)!, m.to, next.board.occupied).intersect(next.board[next.turn]).diff(next.board.pawn);
        return targets.size() >= 2 && said.every((role) => targets.intersect(next.board[role]).nonEmpty());
      })
    );
  };
  /** A threat must be a legal move right after the played or the best move. */
  const isThreat = (san: string): boolean =>
    [before, played.all[1], best.all[1]].some((p, i) => {
      if (!p || (i === 0 && moveSan)) return false;
      const flipped = p.clone();
      flipped.turn = opposite(p.turn);
      return parseSan(p, san) !== undefined || parseSan(flipped, san) !== undefined;
    });
  /** Return true when the engine line takes back right after this capture. */
  const isRetaken = (san: string, onlyEvenTrades = false): boolean =>
    [
      [ctx.moveUci, ...(pvAfter?.moves ?? [])],
      pvBest?.moves ?? [],
    ].some((line) => {
      let pos = before;
      for (const [i, uci] of line.slice(0, MAX_LINE_PLIES).entries()) {
        const m = uci ? parseUci(uci) : undefined;
        if (!m || !isNormal(m) || !pos.isLegal(m)) return false;
        if (makeSan(pos, m).replace(/[+#]$/, '') === san) {
          const taken = pos.board.get(m.to);
          const taker = pos.board.get(m.from);
          if (!taken || !taker || line[i + 1]?.slice(2, 4) !== uci!.slice(2, 4)) return false;
          return !onlyEvenTrades || (PIECE_VALUES[taken.role] ?? 0) - (PIECE_VALUES[taker.role] ?? 0) < 2;
        }
        const next = pos.clone();
        next.play(m);
        pos = next;
      }
      return false;
    });
  /** A capture that is taken back can still win a piece a few moves later. */
  const gainsMaterial = (): boolean =>
    [played, best].some((l) => {
      const end = l.all[l.all.length - 1];
      return end.isCheckmate() || l.quiet.some((p) => Math.abs(balance(p, mover) - balance(before, mover)) >= 2);
    });
  /** The best win chance that a side has in the positions the text is about. */
  const reaches = (sentence: string, side: Color | null, min: number): boolean =>
    chances.length === 0 ||
    chancesFor(sentence).some((c) => (side === null ? Math.max(c, 100 - c) : side === mover ? c : 100 - c) >= min);

  let nearMate: boolean | undefined;
  const mateIsNear = (): boolean => {
    nearMate ??= positions.some(hasMateInOne);
    return nearMate;
  };
  /** Return true when `side` ends up with less material than it had, or than it could have had. */
  const losesMaterial = (side: Color): boolean => {
    const own = side === mover;
    const reference = Math.max(...[before, ...(own ? best : played).quiet].map((p) => balance(p, side)));
    return (own ? played.quiet : [...played.quiet, ...best.quiet]).some((p) => balance(p, side) < reference);
  };

  /** Return the reason why a sentence is false, or null when nothing contradicts it. */
  function contradiction(sentence: string, previous: string): string | null {
    // After stalemate, only advice about the best move can still speak of winning
    if (after.isStalemate() && bestSan && sentence.includes(bestSan.replace(/[+#]$/, ''))) return null;
    for (const [re, word] of MOTIFS) {
      if (re.test(sentence) && !isDenied(sentence, re) && !factText.includes(word) && !(word === 'discovered' && hasDiscoveredCheck) && !(word === 'fork' && namesRealFork(sentence))) return word;
    }
    if (PIN_RE.test(sentence) && !/\b(?:can|could|may|might|would|if|later) (?:\w+ )?pin\b/i.test(sentence) && !isDenied(sentence, PIN_RE) && !/\bpins\b/.test(factText)) {
      const real = positions.some((p) => {
        const c = p.ctx();
        return c.king !== undefined && c.blockers.intersect(p.board[p.turn]).nonEmpty();
      });
      if (!real) return 'pin';
    }
    if (MATE_RE.test(sentence) && !hasMate && !isDenied(sentence, MATE_RE) && !(MATE_THREAT_RE.test(sentence) && mateIsNear())) return 'mate';

    const mateIn = MATE_IN_RE.exec(sentence);
    if (mateIn && mateDistances.length > 0 && !mateDistances.includes(NUMBERS.indexOf(mateIn[1].toLowerCase()))) return 'mate';

    // "White replies with Nd4" when only Black can play Nd4
    for (const m of sentence.matchAll(PLAYS_RE)) {
      const sides = sidesOf(m[2]);
      if (sides.size > 0 && !sides.has(m[1].toLowerCase() as Color)) return 'side';
    }
    // "Nxe4 wins a pawn" when it takes a knight
    const sans = [...sentence.matchAll(CAPTURE_SAN_RE)].map((m) => m[0].replace(/[+#]$/, ''));
    const taken = TAKES_RE.exec(sentence);
    if (taken && sans.length === 1 && !isNegated(sentence, taken.index)) {
      sidesOf(sans[0]);
      const roles = captured.get(sans[0])!;
      const said = taken[1].toLowerCase();
      const fits = said === 'piece' ? [...roles].some((r) => r !== 'pawn') : roles.has(said as Role);
      if (roles.size > 0 && !fits) return 'captured piece';
    }
    const threat = THREAT_SAN_RE.exec(sentence);
    if (threat && !isNegated(sentence, threat.index) && !isThreat(threat[1])) return 'threat';
    const free = FREE_RE.exec(sentence);
    if (free && sans.length === 1 && !isNegated(sentence, free.index) && isRetaken(sans[0])) return 'free';
    const winsPiece = WINS_PIECE_RE.exec(sentence);
    if (winsPiece && sans.length === 1 && !isNegated(sentence, winsPiece.index) && isRetaken(sans[0], true) && !gainsMaterial()) return 'even trade';
    if (WRONG_WING_RE.test(sentence)) return 'castling side';
    const inCheck = IN_CHECK_RE.exec(sentence);
    if (inCheck && !isNegated(sentence, inCheck.index) && !positions.some((p) => p.isCheck() && p.turn === inCheck[1].toLowerCase())) return 'check';
    const attacks = ATTACKS_ROLE_RE.exec(sentence);
    if (attacks && !HYPOTHETICAL_RE.test(sentence)) {
      const from = parseSquare(attacks[2].toLowerCase())!;
      const real = positions.some((p) => {
        const piece = p.board.get(from);
        if (piece?.role !== attacks[1].toLowerCase()) return false;
        const targets = attacksOf(piece, from, p.board.occupied).intersect(p.board[opposite(piece.color)]);
        return targets.intersect(p.board[attacks[3].toLowerCase() as Role]).nonEmpty();
      });
      if (!real) return 'attack';
    }
    const develops = DEVELOPS_RE.exec(sentence);
    if (develops && (develops[2].toLowerCase() !== (develops[3].toLowerCase() === 'knight' ? 'n' : develops[3][0].toLowerCase()) || !leavesHome(develops[1]))) {
      return 'develops';
    }
    const pinned = PINNED_TO_RE.exec(sentence);
    if (pinned) {
      const pair = `${pinned[1]} ${pinned[2]}`.toLowerCase();
      const known = ctx.facts.flatMap((f) => {
        const m = /pins the (\w+) on \w+ to the (\w+)/.exec(f);
        return m ? [`${m[1]} ${m[2]}`] : [];
      });
      if (known.length > 0 && !known.includes(pair)) return 'pin';
    }

    for (const m of sentence.matchAll(PIECE_ON_RE)) {
      if (PLAN_RE.test(sentence.slice(0, m.index))) continue;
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
    const delivers = DELIVERS_MATE_RE.exec(sentence);
    if (delivers) {
      const mates = positions.some((p) => {
        const m = parseSan(p, (delivers[1] ?? delivers[2]).replace(/[+#]$/, ''));
        if (!m) return false;
        const next = p.clone();
        next.play(m);
        return next.isCheckmate();
      });
      if (!mates) return 'mate';
    }
    if (DRAWN_RE.test(sentence) && chances.length > 0 && !chances.some((c) => c >= 40 && c <= 60)) return 'draw';
    const file = FILE_RE.exec(sentence);
    if (file && !FILE_PLAN_RE.test(sentence.slice(0, file.index))) {
      const before = [...sentence.slice(0, file.index).matchAll(/\b(white|black)\b/gi)].pop();
      const color = (file[2] ?? before?.[1])?.toLowerCase();
      const withPawn = /\bpawns?\b/i.test(sentence) && !/\bopen\b/i.test(sentence);
      const index = file[1].toLowerCase().charCodeAt(0) - 97;
      const present = !color || positions.some((p) =>
        [...p.board.rook.union(p.board.queen).union(withPawn ? p.board.pawn : SquareSet.empty())].some((sq) => (sq & 7) === index && p.board.get(sq)!.color === color)
      );
      if (!present) return 'file';
    }
    const loses = LOSES_RE.exec(sentence);
    if (loses && moveSan && !hasMate && played.quiet.length > 0 && !isNegated(sentence, loses.index)) {
      const words = sentence.slice(0, loses.index);
      const subject = LOSER_RE.exec(words)?.[1].toLowerCase() as Color | undefined;
      // Without a clear subject, the loss can be on either side when the sentence names one
      const sides: Color[] = subject ? [subject] : /\b(?:white|black)\b/i.test(words) ? ['white', 'black'] : [mover];
      if (!sides.some(losesMaterial)) return 'loss';
    }

    const trade = QUEEN_TRADE_RE.exec(sentence);
    if (trade && !HYPOTHETICAL_RE.test(sentence) && !isNegated(sentence, trade.index)) {
      // Losing the queen for a knight ends without queens too, but it is no trade
      const traded = [played, best].some((l) =>
        l.quiet.some((p) => p.board.queen.isEmpty() && Math.abs(balance(p, mover) - balance(before, mover)) < 3)
      );
      if (!traded) return 'queen trade';
    }
    for (const m of sentence.matchAll(UP_RE)) {
      const sign = /up|ahead/i.test(m[1]) ? 1 : -1;
      if (isNegated(sentence, m.index)) continue;
      if (!materialFits(sentence, sideNear(sentence, m.index), sign, m[2])) return 'material';
    }
    for (const m of sentence.matchAll(AMOUNT_UP_RE)) {
      if (isNegated(sentence, m.index)) continue;
      if (!materialFits(sentence, sideNear(sentence, m.index), /up|ahead/i.test(m[2]) ? 1 : -1, m[1])) return 'material';
    }
    const stands = STANDS_RE.exec(sentence);
    if (stands && !isNegated(sentence, stands.index) && !HYPOTHETICAL_RE.test(sentence)) {
      const side = stands[1].toLowerCase() as Color;
      const word = stands[2].toLowerCase();
      const good = word === 'winning' || word === 'better';
      const min = word === 'better' || word === 'worse' ? 50 : ADVANTAGE_MIN_CHANCE.winning;
      if (!reaches(sentence, good ? side : opposite(side), min)) return 'who is better';
    }
    const claimed = CLAIMED_VERDICT_RE.exec(sentence);
    if (claimed && moveSan && claimed[1].replace(/[+#]$/, '') === moveSan.replace(/[+#]$/, '')) {
      const saysBad = /blunder|mistake|inaccuracy/i.test(claimed[2]);
      if (saysBad ? isGoodVerdict : ctx.verdict === 'Blunder' || ctx.verdict === 'Mistake' || (wasBad && CLAIMS_BEST_RE.test(sentence))) return 'verdict';
    }
    const praised = THIS_VERDICT_RE.exec(sentence);
    if (praised && moveSan && wasBad && !(bestSan && `${previous} ${sentence}`.includes(bestSan.replace(/[+#]$/, '')))) {
      if (ctx.verdict !== 'Inaccuracy' || CLAIMS_BEST_RE.test(sentence)) return 'verdict';
    }
    for (const m of sentence.matchAll(EXTRA_RE)) {
      if (isNegated(sentence, m.index)) continue;
      const amount = /\btwo\b/i.test(m[0]) ? `two ${m[1]}` : m[1];
      if (!materialFits(sentence, sideNear(sentence, m.index), 1, amount)) return 'material';
    }
    const equal = EQUAL_MATERIAL_RE.exec(sentence);
    if (equal && !isNegated(sentence, equal.index) && !settledFor(sentence).some((p) => balance(p, 'white') === 0)) {
      return 'material';
    }
    const balanced = BALANCED_RE.exec(sentence);
    if (balanced && !isNegated(sentence, balanced.index) && !chancesFor(sentence).some(inBand)) return 'balance';
    const equalizes = EQUALIZE_RE.exec(sentence);
    if (equalizes && !isNegated(sentence, equalizes.index) && !chancesFor(sentence).some((c) => c >= 35 && c <= 65)) return 'balance';
    const advantage = ADVANTAGE_RE.exec(sentence);
    if (advantage && !isNegated(sentence, advantage.index) && chances.length > 0) {
      const min = /winning|decisive/i.test(advantage[1]) ? ADVANTAGE_MIN_CHANCE.winning : ADVANTAGE_MIN_CHANCE.other;
      if (!reaches(sentence, sideNear(sentence, advantage.index), min)) return 'advantage';
    }
    const wins = WINS_GAME_RE.exec(sentence);
    if (wins && !isNegated(sentence, wins.index) && !reaches(sentence, null, ADVANTAGE_MIN_CHANCE.winning)) return 'win';
    const winner = WINNER_RE.exec(sentence);
    if (winner && !isNegated(sentence, winner.index) && !HYPOTHETICAL_RE.test(sentence)) {
      if (!reaches(sentence, (winner[1] ?? winner[2]).toLowerCase() as Color, ADVANTAGE_MIN_CHANCE.winning)) return 'win';
    }
    const good = GOOD_CHANCES_RE.exec(sentence);
    if (good && !isNegated(sentence, good.index) && !reaches(sentence, sideNear(sentence, good.index), 50)) return 'chances';
    if (BOTH_SIDES_RE.test(sentence) && chances.length > 0 && !chancesFor(sentence).some(inBand)) return 'balance';
    return null;
  }

  const givesCheck = (san: string): boolean =>
    positions.some((p) => {
      const m = parseSan(p, san);
      if (!m) return false;
      const next = p.clone();
      next.play(m);
      return next.isCheck();
    });
  const fixCheckSigns = (sentence: string): string =>
    sentence.replace(SPELLED_CHECK_RE, (all, san: string) => (givesCheck(san) ? `${san}+` : all));

  const wasBad = ctx.verdict === 'Blunder' || ctx.verdict === 'Mistake' || ctx.verdict === 'Inaccuracy';
  const replyFact = ctx.facts.find((f) => /best reply is/.test(f))?.replace(/#\.$/, '#, which is checkmate.') ?? '';
  const replySan = /best reply is ([^\s,]+?)[+#]?[.,]/.exec(replyFact)?.[1] ?? null;

  /** Plain engine facts, used when the opening sentence of the model was false. */
  function engineLead(): string {
    if (!moveSan) return bestSan ? `The best move here is ${bestSan}.` : '';
    if (after.isCheckmate()) return `${moveSan} is checkmate.`;
    if (after.isStalemate()) return `${moveSan} is stalemate, so the game is a draw.`;
    const lead = wasBad
      ? `${moveSan} is ${/^[AEIOU]/.test(ctx.verdict!) ? 'an' : 'a'} ${ctx.verdict!.toLowerCase()}.`
      : ctx.verdict === 'Best' || ctx.verdict === 'Only move'
        ? `${moveSan} is the best move here.`
        : `${moveSan} is a good move.`;
    return replyFact ? `${lead} ${replyFact}` : lead;
  }

  const verdicts = new Map<string, string | null>();
  const reasonFor = (sentence: string, previous: string): string | null => {
    const key = `${previous}\n${sentence}`;
    let reason = verdicts.get(key);
    if (reason === undefined) {
      reason = contradiction(sentence, previous);
      verdicts.set(key, reason);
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
          const reason = reasonFor(sentence, sentences[i - 1]?.trim() ?? '');
          if (reason || (previousDropped && DEPENDENT_RE.test(sentence))) {
            dropped.push(sentence);
            previousDropped = true;
            const lead = isLead ? engineLead() : '';
            if (lead) kept.push(lead);
            // Do not lose the refutation together with a false remark about it
            else if (replySan && sentence.includes(replySan) && ![...paragraphs, ...kept].some((t) => t.includes(replySan))) {
              kept.push(replyFact);
            }
          } else {
            previousDropped = false;
            kept.push(fixCheckSigns(sentence));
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
