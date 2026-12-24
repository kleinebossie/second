/**
 * Sentence patterns for the claim guard: how the model words each claim that `claimGuard.ts` checks.
 * Long patterns are joined from pieces. The pieces have no spaces or line breaks between them.
 */

const pattern = (flags: string, ...pieces: string[]): RegExp => new RegExp(pieces.join(''), flags);

const ROLE = '(pawn|knight|bishop|rook|queen|king)';

/** Any move, also a bare "e4". */
const SAN = String.raw`(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|O-O(?:-O)?)`;
/** SAN that cannot be the name of a square. */
const MOVE_SAN = String.raw`(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][18]=[QRBN]|O-O(?:-O)?)`;

/** A dot after a move number, as in "3. Bb5" or "2... Nc6", does not end a sentence. */
export const SENTENCE_RE = /[^\s][\s\S]*?(?:(?<!(?:^|\s)\d+\.*)[.!?]+(?=\s|$)|$)/g;

/** These openings lean on the sentence before them, so they fall with it. */
export const DEPENDENT_RE = pattern(
  'i',
  String.raw`^(this|that|these|those|it|such|the (pin|fork|skewer|resulting|discovered|threat|exchange|trade))\b`,
);

export const NEGATED_RE = pattern(
  'i',
  String.raw`\b(avoid|avoids|avoiding|without|prevent|prevents|preventing|stop|stops|stopping|no|not|never|cannot|`,
  String.raw`instead of|risk|risks|threat|threats|threaten|threatens|could|would|might|neither|nor|nobody|fails?|`,
  String.raw`yet to|\w+n't)\b`,
);

/** "avoids the fork and keeps White up a pawn": the second verb is no longer denied. */
export const NEGATION_END_RE = pattern(
  'i',
  String.raw`^.*(?:\b(?:and|but) (?:\w+ )?(?:keeps|leaves|maintains|holds|stays|remains|gives)\b|`,
  String.raw`\bwhile (?:\w+ )?(?:keeping|leaving|maintaining|holding|staying|remaining|giving)\b)`,
);

/** "There is no black knight left", "Without a white queen": at most three words apart. */
export const ABSENT_BEFORE_RE = pattern(
  'i',
  String.raw`\b(?:no|not|never|without|lacks?|lacking|missing|neither|nor|loss of|lost|los(?:es|ing)|\w+n't)`,
  String.raw`(?: [\w'-]+){0,3} $`,
);

/** "The black queen is gone", "the knight on c6 is no longer there". */
export const ABSENT_AFTER_RE = pattern(
  'i',
  String.raw`^(?: on [a-h][1-8])? (?:is|are|was|were|has|have) (?:(?:now|already|also|both|been|long) )*(?:gone|`,
  String.raw`absent|missing|off|no longer|not (?:there|on|present)|captured|traded|exchanged|lost)\b`,
);

export const DENIED_RE = pattern(
  'i',
  String.raw`(?:\b(?:no|not an?|without|never)|`,
  String.raw`(?<!\b(?:cannot|can't|not|never|to) )\b(?:avoid|prevent|stop|sidestep|block|end)(?:s|ed|ing|ped|ping)?|`,
  String.raw`\bto (?:avoid|prevent|stop|sidestep|block))\b(?: [\w']+){0,4} $`,
);

/** Words that move a claim into the future: "hopes to place a knight on d5". */
export const PLAN_RE = pattern(
  'i',
  String.raw`\b(?:plans?|wants?|hopes?|aims?|prepar(?:e|es|ing)|ideas?|later|eventually|could|would|might|if|bring|`,
  String.raw`place|put|reach|maneuver|reroute|goal)\b`,
);

/** "White places a knight on e5 later" */
export const SOON_RE = /\b(?:later|next|soon|eventually|in the future)\b/i;

/** Only "the exchange" takes "the": a king "behind the pawns" is not down material. */
const AMOUNT = [
  String.raw`((?:a |an |the (?=(?:full )?exchange)|one |two |three )?(?:full |extra |clean |whole )*(?:minor |`,
  String.raw`central )?(?:pawns?|pieces?|knights?|bishops?|rooks?|queens?|exchange|material))`,
].join('');

/** Not "gives up a pawn" or "picks up a queen". */
export const UP_RE = pattern(
  'gi',
  String.raw`(?<!\b(?:giv(?:e|es|ing|en)|gave|pick(?:s|ed|ing)?|end(?:s|ed|ing)?|set(?:s|ting)?) )\b(up|ahead|down|`,
  String.raw`behind)(?: by)?(?: in)? ${AMOUNT}\b`,
);

/** "White is up a knight, but Black has two extra pawns": both can be true. */
export const CONTRAST_RE = /\b(?:but|while|although|though|despite|compensat\w*)\b/i;

/** "is up a pawn until Black recaptures": true in the middle of a trade, not after it. */
export const SHORT_LIVED_RE = pattern(
  'i',
  String.raw`\b(?:until (?:\w+ ){0,4}(?:(?:re)?captured?s?|retakes?|retaken|takes?|taken|regain(?:s|ed)?|wins?|won|`,
  String.raw`plays?|played|responds?|replies|reply)|for now|for a moment|momentarily|temporarily|briefly)\b`,
);

/** "a piece up", "two pawns down". */
export const AMOUNT_UP_RE = pattern(
  'gi',
  String.raw`\b((?:an? |the (?=exchange)|two |three )(?:full |whole |clean )?(?:pawns?|pieces?|knights?|bishops?|`,
  String.raw`rooks?|queens?|exchange)) (up|ahead|down|behind)\b(?! (?:to|the|on|for)\b)`,
);

/** "Black is winning", "White is better". */
export const STANDS_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:is|stands|remains) (?:now |still |already |completely |clearly |much |slightly |`,
  String.raw`totally |simply )*(winning|better|losing|worse|lost)\b`,
  String.raw`(?! (?:at|the(?! game)|a|an|to|by|off|in (?:material|space|development|time)|placed|prepared|developed|`,
  String.raw`material|space|time|control|back|ground|tempo|contact|pawns?|pieces?|both|two|one|its|their|his|her|white's|black's|`,
  String.raw`more|access|central|key|important)\b)`,
);

/** "White has the better position", "Black is in full control". */
export const STANDS_BETTER_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:(?:has|holds|gets|keeps|enjoys) (?:a |the )?(?:slightly |clearly |much )?better (?:position|game|chances)|(?:has|holds|gets|keeps) the upper hand|`,
  String.raw`(?:is|stays|remains) in (?:full|complete|total) control(?! (?:of|over)\b))\b`,
);

export const CLAIMED_VERDICT_RE = pattern(
  'i',
  String.raw`^(?:the move |playing |capturing with |white's |black's )?`,
  String.raw`(${SAN}[+#]?) (?:is|was) `,
  String.raw`(?:(?:actually|really|clearly|still|simply|also|indeed|certainly|definitely) )?(?:an? |the )?(?:very |`,
  String.raw`only |truly |really )?(good|solid|sound|great|strong|excellent|best|correct|fine|blunder|mistake|`,
  String.raw`inaccuracy|bad|terrible|poor|weak|awful|horrible|losing)\b(?! (?:for|met|answered|known|with|reply|response|answer|recapture)\b)`,
);

/** "This is the best move": about the played move, unless the sentence before names the best one. */
export const THIS_VERDICT_RE = pattern(
  'i',
  String.raw`^(?:this|it|this move) (?:is|was) (?:(?:actually|really|clearly|still|simply|also|indeed) )?(?:an? |`,
  String.raw`the )(?:very )?(good|solid|sound|great|strong|excellent|best|correct) (?:developing |natural |`,
  String.raw`positional |attacking |defensive )?(?:move|choice|option)\b`,
);

export const CLAIMS_BEST_RE = /\bthe (?:best|correct) (?:move|choice|option)\b/i;

export const EXTRA_RE = pattern(
  'gi',
  String.raw`\b(?:an? |the |its |their |two |three |with )*extra (pawns?|(?:minor )?pieces?|knights?|bishops?|rooks?|`,
  String.raw`queens?|material)\b`,
);

export const EQUAL_MATERIAL_RE = pattern(
  'i',
  String.raw`\b(?:equal material|material (?:\w+ )?(?:is |remains |stays |stay |remain )?(?:\w+ )?(?:equal|balanced|`,
  String.raw`even|level))\b`,
);

/** "The position remains equal": after the move of the sentence before. */
export const STAYS_RE = /^(?:the (?:position|game)|(?:white|black)) (?:still )?(?:remains|stays|is still|keeps)\b/i;
export const OTHER_LINE_RE = /\b(?:best|better|instead|correct|miss\w*|unlike|if|would|could|should|was|had)\b/i;

export const BALANCED_RE = pattern(
  'i',
  String.raw`\b(?:(?:position|game)(?: \w+)? (?:balanced|equal)|`,
  String.raw`(?:balanced|equal) (?:position|game|middlegame|endgame)|equal (?:winning )?chances)\b(?! in material)|`,
  String.raw`\b(?:position|game) (?:is|remains|stays) (?:\w+ )?(?:even|level)(?=[.,;]|$| (?:and|but|with|after)\b)|`,
  String.raw`\bneither side has (?:an|any) (?:advantage|edge)\b`,
);

export const ADVANTAGE_RE = pattern(
  'i',
  String.raw`\b(?:(winning|decisive|clear|massive|huge|dominant) (?:advantage|position|edge|lead)|(winning) (?:line|endgame|ending|game)|`,
  String.raw`(?:strong|good|solid|big|serious|significant) (?:advantage|edge|lead)(?! in\b))\b`,
);

/** "more space, which is a strong advantage" */
export const OTHER_ADVANTAGE_RE = /\b(?:space|develop\w*|tempo|time)\b|\b(?:is|as) a (?:\w+ )?strong\b/i;

/** "This keeps the extra pawn": without a side in the sentence, the one who plays the move is meant. */
export const KEEPS_RE = /\b(?:secur|keep|maintain|preserv|creat|gain|win|lead|forc|guarante|ensur)(?:s|ing|es)?\b(?! to a? lost)/i;

export const HOLDS_MATERIAL_RE = pattern(
  'i',
  String.raw`\b(?:holds?|has|have|keeps?|maintains?|retains?|gains?|remains with|with|convert) (?:a |an |the |their |its )?(?:\w+ )?`,
  String.raw`(?:material (?:advantage|edge|lead)|(?:advantage|edge|lead) in material)\b|\b(?:has|have|holds?|with) more material\b`,
);

export const AHEAD_RE = /\b(?:keeps|leaves|puts) (white|black) ahead\b(?! (?:in|of|on|by)\b)/i;

export const TAKES_OWN_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:then |simply |also |can |will )*(?:captures?|takes?|wins?) the `,
  String.raw`(?:([a-h][1-8]) (pawn|knight|bishop|rook|queen)|(pawn|knight|bishop|rook|queen) on ([a-h][1-8]))\b`,
);

/** "Rd2 throws away a winning advantage" talks about the position before the move. */
export const GONE_RE = pattern(
  'i',
  String.raw`\b(?:throw\w*|los(?:es?|ing|t)|giv(?:es?|ing) (?:up|away)|drop\w*|miss\w*|wast\w+|squander\w*|ruin\w*|`,
  String.raw`end(?:s|ing)?|had|was|from|instead|unlike|slip\w*|no longer)\b`,
);

export const HYPOTHETICAL_RE = /\b(if|tries|try|would|could|unless)\b/i;

export const EQUALIZE_RE = /\bequali[sz](?:e|es|ing)\b/i;

export const MATE_RE = /\b(?:checkmat(?:e|es|ed|ing)|mate|mates|mated|mating)\b/i;

/** "threatens mate" can be true while the engine line has no mate in it. */
export const MATE_THREAT_RE = /\b(?:threat\w*|if|could|would|might|may|unless|defends?|defending|allow\w*|risk\w*)\b/i;

export const FORK_RE = /\b(?:fork|forks|forked|forking|double attack)\b/i;

export const SKEWER_RE = /\bskewer(?:s|ed|ing)?\b/i;

export const PIN_RE = /\b(?:pin|pins|pinned|pinning)\b/i;

export const PIECE_ON_RE = new RegExp(`\\b(?:(white|black)(?:'s)? )?${ROLE} on ([a-h][1-8])\\b`, 'gi');

export const UNDEFENDED_RE = new RegExp(`\\bundefended (?:(white|black) )?${ROLE}(?: on ([a-h][1-8]))?\\b`, 'gi');

/** "The knight on c6 is undefended", "leaves the pawn on e5 hanging". */
export const LEFT_UNDEFENDED_RE = pattern(
  'gi',
  String.raw`\b(?:(white|black) )?${ROLE} on ([a-h][1-8]) (?:(?:is|was|becomes|remains|stays|now|currently|left|completely|still|also) )*`,
  String.raw`(undefended|unprotected|not (?:\w+ )?(?:defended|protected)|hanging)\b`,
);

/** The model sometimes spells out the check sign. */
export const SPELLED_CHECK_RE = /\b([KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8](?:=[QRBN])?) plus\b(?! (?:the|a|an)\b)/g;

/** "loses material", "loses a piece": a lasting loss, not a trade. */
export const LOSES_RE = pattern(
  'i',
  String.raw`\b(?:loses|losing|lost) (?:material|a (?:full |whole |minor )?(?:piece|knight|bishop|rook|queen|pawn))\b`,
);

/** "prepares to open the f-file" */
export const FILE_PLAN_RE = pattern(
  'i',
  String.raw`\b(?:prepar\w*|plans? to|wants?|hopes?|aims?|later|eventually|could|would|might|may|can|will|if|to open|`,
  String.raw`use|future|potential|long-term|los(?:es?|ing|t)|fight\w*|contest\w*|challeng\w*)\b`,
);

/** The side right before "loses": "Black loses", "Black then simply loses". */
export const LOSER_RE = pattern(
  'i',
  String.raw`\b(white|black)(?: (?:is|will|then|now|also|simply|just|soon|quickly|immediately|has|be|ends|up|must|`,
  String.raw`can|already|can't|afford|to)){0,3} $`,
);

export const FILE_RE = pattern(
  'i',
  String.raw`\b([a-h])-file\b(?:[^.]*? (?:helps?|helping|favou?rs?|gives?|lets?|allows?|for) (?:the )?(white|`,
  String.raw`black)\b)?`,
);

export const DELIVERS_MATE_RE = pattern(
  'i',
  String.raw`(?<!\b(?:on|to|from|at|via) )(${SAN}[+#]?) (?:to deliver|delivers?|`,
  String.raw`and delivers?|, delivering) (?:\w+ )?(?:check)?mate|^(${SAN}[+#]?) is (?:\w+ )?(?:check)?mate\b|`,
  String.raw`(?:deliver|delivers|delivering) (?:\w+ )?(?:check)?mate with `,
  String.raw`(${SAN}[+#]?)`,
);

export const DRAWN_RE = pattern(
  'i',
  String.raw`\bdrawn\b(?! (?:or lost|in|into|out|away|to|toward|towards|forward|from|back|by)\b)|`,
  String.raw`(?<!\b(?:for|of) )\ba draw\b(?! (?:is|was|seems|looks) (?:no longer|not|never|impossible|out of)\b)`,
);

export const MATE_IN_RE = /\bmate\w* in (?:just )?(one|two|three|four|five)\b/i;

export const PLAYS_RE = pattern(
  'gi',
  String.raw`\b(white|black) (?:must |can |will |then |now |simply |likely |should )*`,
  String.raw`(?:(?:also )?has the option to [\w ]+ (?:by playing|with)|plays?|repl(?:y|ies) with|responds? with|`,
  String.raw`delivers? (?:immediate )?(?:checkmate|check|mate) with|checks? with|continues? with) `,
  String.raw`(${SAN}[+#]?)`,
);

export const CAPTURE_SAN_RE = /\b(?:[KQRBN][a-h]?[1-8]?|[a-h])x[a-h][1-8](?:=[QRBN])?[+#]?/g;

/** "Black can capture the queen", "allows White to take the knight back". */
export const SIDE_TAKES_RE = pattern(
  'gi',
  String.raw`\b(white|black) (?:can |to |then |now |simply |also |will |just |immediately |easily )*(?:captures?|takes?) the `,
  String.raw`(?:(?:white|black|undefended|loose|central|free|enemy|strong|dangerous|important|active) )*(pawn|knight|bishop|rook|queen)\b(?!')`,
);

/** "captures the knight", not "captures the knight's defender" or "attacks the knight". */
export const TAKES_RE = pattern(
  'i',
  String.raw`\b(?:captures?|capturing|takes?|taking|wins?|winning|removes?|removing) (?:the |an? )`,
  String.raw`(?:(?:white|black|undefended|loose|central|full|free|enemy|strong|dangerous|important|active) )*(pawn|`,
  String.raw`knight|bishop|rook|queen|piece)\b(?!'| from\b)`,
);

/** "creates a threat of Qb5+", "keeps the threat of Qh5 alive". */
export const THREAT_SAN_RE = pattern(
  'i',
  String.raw`\bthreat (?:of|to play) ((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|`,
  String.raw`[a-h][18]=[QRBN]))`,
);

/** "for free", "a free piece", "wins a full rook": nothing may take back. */
export const FREE_RE = /\bfor free\b|\bfree (?:pawn|piece|knight|bishop|rook|queen|material)\b/i;

/** "wins a piece": an even trade does not win one. */
export const WINS_PIECE_RE = pattern(
  'i',
  String.raw`\b(?:wins?|winning) (?:an? |the )?(?:(?:full|whole|clean|minor|central|white|black|strong|active|enemy) )*`,
  String.raw`(?:piece|knight|bishop|rook|queen)\b`,
);

/** "White replies with axb4 to win material". */
export const WINS_MATERIAL_RE = /\b(?:wins?|winning) (?:\w+ )?material\b/i;

export const WRONG_WING_RE = pattern(
  '',
  String.raw`(?<!-)\bO-O\b(?!-O)(?:(?!\b(?:away|attack\w*|from|against|while|and)\b)[^.]){0,80}\b(?:king|castl\w+)\b`,
  String.raw`(?:(?!\b(?:away|attack\w*|from|against|while|and)\b)[^.]){0,80} (?:to|on) the queenside\b|`,
  String.raw`\bO-O-O\b(?:(?!\b(?:away|attack\w*|from|against|while|and)\b)[^.]){0,80}\b(?:king|castl\w+)\b`,
  String.raw`(?:(?!\b(?:away|attack\w*|from|against|while|and)\b)[^.]){0,80} (?:to|on) the kingside\b`,
);

/** "storm the king on the kingside" is about the king of the other side. */
export const HUNTS_KING_RE = /\b(?:storm|attack|enemy|opponent|opposing|target|hunt|expos)\w*/i;

/** "The king is now safe behind the pawns on the queenside". */
export const KING_WING_RE = pattern(
  'i',
  String.raw`\b(?:(white|black)(?:'s)? )?king is (?:now |already |still )?(?:very )?(?:safe|secure)\b[^.,]* on the `,
  String.raw`(queenside|kingside)\b`,
);

/** "The black king is in check". */
export const IN_CHECK_RE = /\b(white|black)(?:'s)?(?: king)? is (?:now |already |still )?in check\b/i;

/** "The knight on c6 attacks the queen". */
export const PIECE_REACHES_RE = pattern(
  'gi',
  String.raw`\b${ROLE} on ([a-h][1-8]) (?:now |also |directly |immediately |already )*(attacks|defends|protects) `,
  String.raw`(?:the |a |an )?(?:(?:white|black|enemy|undefended|loose) )*${ROLE}(?: on ([a-h][1-8]))?\b(?!')`,
);

export const WINS_GAME_RE = pattern(
  'i',
  String.raw`\b(?:secures?|forces?|guarantees?|ensures?) (?:the |a |an )?(?:easy |quick |clear )?(?:win|victory)\b|`,
  String.raw`\bforced win\b|(?<!\bchances? to )\bwins? (?:the game|easily)\b|\bwinning easily\b|\beasy win\b|`,
  String.raw`\b(?:completely|totally|clearly|easily|simply) (?:winning|won|lost|losing)\b`,
);

/** "White wins the game", "Black has a forced mate", "this gives White an easy win". */
export const WINNER_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:then |now |simply |also |quickly |still |immediately )?`,
  String.raw`(?:(?:wins (?:the game|easily|quickly|by force)|checkmates|mates|delivers (?:check)?mate)\b|`,
  String.raw`(?:has|gets|secures|gains|holds|keeps) (?:a |an |the )?(?:forced |easy |quick |winning )*(?:win|victory|mate|`,
  String.raw`checkmate)\b)|\bgives (white|black) (?:a |an )?(?:forced |easy |quick )*(?:win|victory|mate|checkmate)\b`,
);

export const GOOD_CHANCES_RE = pattern(
  'i',
  String.raw`\b(?:good|strong|excellent|high|great) winning chances\b|`,
  String.raw`\bwinning chances (?:very )?(?:high|strong|good)\b`,
);

export const BOTH_SIDES_RE = /\bchances for both (?:sides|players)\b/i;

export const DEVELOPS_RE = pattern(
  'i',
  String.raw`\b(([KQRBN]?)[a-h]?[1-8]?x?[a-h][1-8])[+#]?,? (?:which |safely |also |simply |quickly )*(?:develops|`,
  String.raw`developing) (?:the |a |its |their )?`,
  String.raw`(?:(?:white|black|light-squared|dark-squared|kingside|queenside|king's|queen's) )*(knight|bishop|rook|`,
  String.raw`queen)\b`,
);

/** "after losing the queen" talks about the played line. */
export const AFTER_LOSS_RE = /\bafter (?:losing|the loss)\b/i;

export const PINNED_TO_RE = pattern(
  'i',
  String.raw`\bpin(?:s|ning)? (?:(?:traps|holds|locks) )?(?:the |a )?(?:(?:white|black|undefended|[a-h][1-8]) )*`,
  String.raw`(pawn|knight|bishop|rook|queen)(?: on [a-h][1-8])? (?:to|against) (?:the |its |their )?`,
  String.raw`(?:(?:own|uncastled|[a-h][1-8]) )*(?:(white|black) )?(?:uncastled )?(rook|queen|king)\b`,
);

/** "pins the knight on f3", "pins the a2 pawn". */
export const PINNED_PIECE_RE = pattern(
  'i',
  String.raw`\bpin(?:s|ning)? (?:against |on |traps |holds |locks )?(?:the |a )?(?:(?:white|black|undefended) )*`,
  String.raw`(?:([a-h][1-8]) )?(pawn|knight|bishop|rook|queen)(?: on ([a-h][1-8]))?\b`,
);

/** "The f7 pawn is pinned to the king", "the knight on c6 is pinned". */
export const IS_PINNED_RE = pattern(
  'i',
  String.raw`\b(?:([a-h][1-8]) )?(pawn|knight|bishop|rook|queen)(?: on ([a-h][1-8]))? (?:is|was|are|remains|becomes|stays) `,
  String.raw`(?:(?:now|still|also|already|absolutely) )*pinned(?: (?:to|against) (?:the |its |their )?(?:own )?(?:(white|black) )?(rook|queen|king))?\b`,
);

/** "This move", "It also": the sentence goes on about the move named before it. */
export const SAME_MOVE_RE = /^(?:this|it|that|castling|the (?:move|capture))\b/i;

/** The first move in such a sentence is its subject: "The best move is Qe2, which ...". */
export const SUBJECT_MOVE_RE = pattern(
  'i',
  String.raw`^(?:the (?:best|better|correct|right) (?:move|choice|option)(?: for \w+)? is|the move|`,
  String.raw`(?:by )?(?:playing|choosing)) (?:\w+ )?(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|O-O)`,
);

/** "White" as a player, not "the white queen". */
export const SIDE_NAME_RE = /\b(white|black)\b(?!(?:'s)? (?:[\w-]+ )?(?:pawn|knight|bishop|rook|queen|king|piece)s?\b)/gi;

/** After these words "e4" is a square and not the pawn move. */
const SQUARE_WORDS = [
  String.raw`\b(?:on|to|from|for|over|via|at|around|(?:control|grip|weakness|occupation) (?:of|on)|controls?|controlling|covers?|`,
  String.raw`covering|guards?|guarding|attacks?|attacking|defends?|defending|protects?|protecting|supports?|supporting|`,
  String.raw`occup(?:y|ies|ying)|eyes|eyeing|targets?|targeting|weakens?|weakening|uses?|using)`,
  String.raw`(?: the)?(?: [a-h][1-8](?:,| and|, and))? `,
].join('');

/** The move at the start of a claim. In "the bishop on g5 gives check", g5 is a square. */
const SUBJECT_SAN = String.raw`(?:\b(${MOVE_SAN})|(?<!${SQUARE_WORDS})\b([a-h][1-8]))`;

export const NAMED_MOVE_RE = pattern(
  'g',
  String.raw`(?:\b${MOVE_SAN}|(?<!${SQUARE_WORDS})\b[a-h][1-8])`,
  String.raw`(?![\w-]*[ -](?:pawn|knight|bishop|rook|queen|king|square|file)\b)`,
);

/** "This move captures the queen", "Taking the queen is the best choice". */
export const TAKES_AGAIN_RE = pattern(
  'i',
  String.raw`^(?:this|it|that|the (?:move|capture))(?: move| capture| simply| immediately| also)* (?:captures|takes) `,
  String.raw`(?:the |an? )(?:(?:white|black|undefended|loose|central|free|enemy|strong|dangerous|important|active) )*`,
  String.raw`(pawn|knight|bishop|rook|queen)\b(?!')`,
);

export const TAKING_IS_BEST_RE = pattern(
  'i',
  String.raw`^(?:taking|capturing) (?:the |an? )(?:(?:white|black|undefended|loose|central|free|enemy) )*(pawn|`,
  String.raw`knight|bishop|rook|queen) (?:(?:is|remains) (?:clearly |simply )?the best|`,
  String.raw`(?:now |here |immediately )?secures)\b`,
);

/** "keeps the threat of Qe5+ alive", "threatens Qh5+". */
export const MOVE_THREAT_RE = pattern(
  'i',
  String.raw`\b(?:(?:creat|keep|set|maintain|preserv|pos|mak|add)(?:s|es|ing|ting)?\b[^.]*\bthreats?(?: of| to play|`,
  String.raw` like)?|threatens(?: to play)?) (${MOVE_SAN})(?![\w=])`,
);

/** "This aggressive pawn push" */
export const PAWN_MOVE_RE = /^this (?:\w+ )?pawn (?:push|move|advance|thrust|break|capture)\b/i;

/** "prepares to castle", "helps White castle", "Black can castle", "White will castle next". */
export const CAN_CASTLE_RE = pattern(
  'i',
  String.raw`\b(?:prepar\w+ (?:\w+ )?(?:for |to )?|(?:helps?|lets?|allows?) (?:(white|black) )?(?:to )?|ready to |`,
  String.raw`plans? to |wants? to |(?:should|must|needs? to|has to) |can (?:(?:now|then|still|also|soon|safely) )*|will (?:(?:now|then|soon|also) )*)`,
  String.raw`(?:castle|castling)\b`,
);

/** "supports the d5 pawn", "protects the knight on c3". */
export const SUPPORTS_RE = pattern(
  'i',
  String.raw`\b(?:supports?|protects?|defends?|supporting|protecting|defending) (?:the |its |their )?`,
  String.raw`(?:([a-h][1-8]) (pawn|knight|bishop|rook|queen)|(pawn|knight|bishop|rook|queen) on ([a-h][1-8]))\b(?!')`,
);

export const COLORED_PIECE_RE = pattern(
  'gi',
  String.raw`\b(white|black)(?:'s)? (?:(?:undefended|loose|active|remaining) )*(knight|bishop|rook|queen)`,
  String.raw`(?: and (knight|bishop|rook|queen))?\b`,
);

export const SQUARE_PIECE_RE = pattern(
  'gi',
  String.raw`\b(?:(white|black)(?:'s)? )?(?:(?:undefended|loose) )?([a-h][1-8])[- ]${ROLE}\b`,
);

export const QUEEN_TRADE_RE = pattern(
  'i',
  String.raw`\b(?:trade|trades|trading|exchange|exchanges|exchanging) (?:of )?(?:the )?queens\b|`,
  String.raw`\bqueen (?:trade|exchange)\b|\bqueens (?:come|go|are|came) off\b|\b(?:white|black) traded queens\b`,
);
/** An offer or a refusal says that the queens can be traded, not that they are. */
export const TRADE_OPTION_RE = /\b(?:offer|declin|refus|invit|propos|seek)\w*\b/i;

/** "keeps the advantage", "maintains Black's lead": there must be one to keep. */
export const KEEPS_ADVANTAGE_RE = pattern(
  'i',
  String.raw`\b(?:keep|maintain|preserve|retain|hold)(?:s|ing)? (?:the|an|its|their|his|white's|black's) `,
  String.raw`(?:(?:small|slight|overall|current|initial) )?(?:advantage|lead|edge|upper hand)\b(?! in\b)`,
);

/** "turns a winning position into a lost one", "throws away a winning position". */
export const HAD_WIN_RE = pattern(
  'i',
  String.raw`\b(?:turn(?:s|ing|ed)?|convert(?:s|ing|ed)?|chang(?:es|ing|ed)) (?:a|the|an) (winning|won|better|equal|balanced|drawn) `,
  String.raw`(?:position|game|endgame|middlegame) into\b`,
);

/** "lets Black equalize": the side that is allowed to do it was worse before. */
export const LETS_EQUALIZE_RE = /\b(?:lets?|letting|allows?|allowing) (white|black) (?:to )?equali[sz]e\b/i;

/** Hope for a side that the engine may have given up on. */
export const HOPE_RE = pattern(
  'i',
  String.raw`\b(?:(?:winning |drawing )?chances alive|(?:solid|realistic|real|decent) (?:winning |drawing )?chances|`,
  String.raw`chances of (?:winning|drawing)|(?:stays?|remains?|keeps?) (?:\w+ )?in the game|`,
  String.raw`(?:position|game) (?:stays|remains|is still) playable)\b`,
);

/** "Black fights for equality". */
export const FIGHTS_RE = /\bfight(?:s|ing)? for (?:a draw|equality)\b/i;

/** "drops the winning chances sharply". */
export const BIG_DROP_RE = pattern(
  'i',
  String.raw`\b(?:reduc|lower|decreas|drop|cut|hurt|damag)\w* (?:[\w']+ ){0,3}(?:chances|advantage) (significantly|drastically|sharply|dramatically|heavily)\b|`,
  String.raw`\b(significantly|drastically|sharply|dramatically|heavily) (?:reduc|lower|decreas|drop|cut|hurt|damag)\w* (?:[\w']+ ){0,3}(?:chances|advantage)\b`,
);

/** "White must respond with h4": the best reply is seldom the only one, so "must" becomes "should". */
export const MUST_PLAY_RE = pattern(
  'gi',
  String.raw`\b(white|black|the (?:white|black) king) (?:must|has to|is forced to)(?= (?:\w+ )?`,
  String.raw`(?:(?:respond|reply|answer|continue) with|play|move to|move the king to) (?:the move )?(${SAN}))`,
);

/**
 * "White will likely develop the bishop to d6", "Black can fight back with checks like Rh6+".
 * A bare "e4" is a move only right after "play", "push" or "with": Black can also fight for e4.
 */
export const SIDE_MOVES_RE = pattern(
  'gi',
  String.raw`\b(white|black)\b(?!')(?: (?:will|can|could|may|might|must|should|also|then|now|likely|simply|has to|later|still|next|to))* `,
  String.raw`(?:plays?|continues?|follows?|push(?:es)?|develops?|moves?|brings?|puts?|places?|fights?|checks?|responds?|repl(?:y|ies))\b`,
  String.raw`(?:(?!\b(?:white|black|against|stop\w*|prevent\w*|avoid\w*|allow\w*|let\w*|meet\w*|after|because|if|when|while|but|`,
  String.raw`before|to|defend\w*|from|and)\b)[^,;.]){0,40}? `,
  String.raw`((?<=\b(?:plays?|push(?:es)?|with) )[a-h][1-8]|${MOVE_SAN}|(?:pawn|knight|bishop|rook|queen|king) to [a-h][1-8])`,
  String.raw`(?![\w-]*[ -](?:pawn|knight|bishop|rook|queen|king|square|file)\b)`,
);

/** "The follow-up plan involves developing the bishop to c3": the plan of the side that plays the move. */
export const OWN_PLAN_RE = /\b(?:follow-up plan|the plan|next step|follow-up) (?:\w+ )?(?:involves?|includes?|is|will be)\b/i;
export const PLAN_MOVE_RE = pattern('g', String.raw`(${SAN}|(?:pawn|knight|bishop|rook|queen|king) to [a-h][1-8])\b`);

/** "Ne6+ to disrupt the white king": a side does not do that to itself. */
export const AGAINST_OWN_RE = pattern(
  'gi',
  String.raw`\b(${SAN})\+? (?:to|and|which) (?:\w+ )?(?:checks?|attacks?|disrupts?|threatens?|harass(?:es)?|chases?|pressures?) `,
  String.raw`(?:the )?(white|black)\b`,
);

/** "captures the white knight with Nxc5". */
export const TAKES_COLOR_RE = pattern(
  'gi',
  String.raw`\b(?:captur\w+|tak\w+|win\w*) (?:of )?(?:the )?(white|black) (?:pawn|knight|bishop|rook|queen)(?: on [a-h][1-8])? with (${SAN})`,
);

export const TRADE_KIND_RE = /\b(?:trad(?:es?|ing)|exchang(?:es?|ing)|swap(?:s|ping)?) (?:off )?(?:the |a pair of )?(knight|bishop|rook)s\b/i;
export const ROOK_LIFT_RE = /\brook lift\b/i;
/** "This connects the rooks", not a plan to connect them. */
export const CONNECTS_ROOKS_RE = pattern(
  'i',
  String.raw`(?:\bconnects|\b(?:has|have) connected|, connecting) (?:the |his |her |their |its |white's |black's )?rooks\b`,
  String.raw`(?! (?:after|later|once|when|soon|next|in|with)\b)`,
);
export const BOTH_UNCASTLED_RE = /\bboth (?:sides|players|kings) (?:have not (?:yet )?|haven't (?:yet )?|have yet to |are (?:still |yet )?un)castled?\b/i;

/** "keeps the king safe", "moves the king to safety". */
export const KING_SAFE_RE = /\bking (?:safe|safer|secure|to safety)\b/i;

/** "from a winning position to a drawn state". */
export const SHIFT_RE = pattern(
  'i',
  String.raw`\bfrom (?:a |an )?(?:\w+ )?(win|winning|won|draw|drawn|equal|balanced|loss|lost|losing)\b(?:(?! to )[^.;]){0,40} to `,
  String.raw`(?:a |an )?(?:\w+ )?(win|winning|won|draw|drawn|equal|balanced|loss|lost|losing)\b`,
);

/** "Black goes from a winning position to ...": the side that the change is about. */
export const SHIFT_SIDE_RE = pattern(
  'i',
  String.raw`\b(white|black)(?:'s (?:position|game))? (?:\w+ )?(?:goes|went|falls|fell|slips|slides|drops|moves|shifts|`,
  String.raw`swings|jumps|turns|changes|improves) $`,
);

/** "Black becomes winning after this capture": not when that side was winning already. */
export const BECOMES_RE = pattern(
  'i',
  String.raw`\b(?:white|black|position|game|side) becomes? (?:much |clearly |completely |even |now )?(?:winning|stronger|better)\b`,
  String.raw`(?! (?:on|in|at|than)\b)`,
);

/** "gets a much better position". A move or a piece can also be "much better" than another one. */
export const MUCH_BETTER_RE = pattern(
  'i',
  String.raw`\b(?:white|black|position|game|side) (?:is|stands|remains|stays|looks) (?:now |still )?much (?:better|safer|stronger|healthier)\b`,
  String.raw`(?! (?:on|in|at)\b)|\bmuch (?:better|safer|stronger|healthier) (?:position|game|endgame|ending|result|outcome)\b`,
);

/** "White is slightly better", "slightly better for Black", not "Nc6 is slightly better than f6". */
export const SLIGHTLY_RE = pattern(
  'i',
  String.raw`\b(?:white|black)(?: \w+){1,2} slightly (?:better|worse|ahead)\b(?! (?:in|on|at|off|placed)\b)|`,
  String.raw`\bslightly (?:better|worse)(?: \w+)? for (?:white|black)\b`,
);

/** What a side has, with the lowest win chance that supports the words. */
export const STRONG_POSITION_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:\w+ )?(?:holds?|keeps?|has|maintains?|retains?|enjoys?) (?:a |an )?(?:very )?`,
  String.raw`(?:strong|solid|good|comfortable|excellent|playable) (?:position|game|endgame)\b`,
);
export const FAVORS_RE = pattern(
  'i',
  String.raw`\b(?:favou?rable (?:position|endgame|game|middlegame|line) for|(?:position|game|evaluation|endgame|engine) (?:\w+ )?(?:favou?rs|is in favou?r of)) (white|black)\b|`,
  String.raw`\b(?:gives?|giving|leaves?|leaving) (white|black) (?:with )?(?:the )?better (?:chances|position|game|endgame)\b`,
);
/** "The position is winning for White", "White's position is lost", "Black faces a losing position". */
export const POSITION_FOR_RE = pattern(
  'i',
  String.raw`\b(?:position|game|endgame|middlegame) is (?:\w+ )?(winning|better|lost|losing|worse) for (white|black)\b|`,
  String.raw`\b(white|black)'s (?:position|game|endgame) is (?:\w+ )?(winning|better|lost|losing|worse)\b(?! than\b)|`,
  String.raw`\b(white|black) (?:has|faces|gets|is in) (?:a |the )?(?:\w+ )?(losing|lost|worse) (?:position|game|endgame)\b`,
);

/** "Black has a small edge", "this keeps Black on top". */
export const SMALL_EDGE_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:(?:still|now) )?(?:has|keeps|gets|holds|enjoys) (?:a |the )?(?:\w+ )?(?:small|slight|tiny|minor|minimal) (?:edge|advantage|plus|pull)\b(?! in\b)|`,
  String.raw`\b(?:keeps|leaves|puts) (white|black) on top\b|\b(white|black) (?:stays|remains|is) on top\b(?! of\b)|`,
  String.raw`\badvantage belongs to (white|black)\b|\b(white|black) should win (?:this|the) (?:position|game|endgame)\b`,
);
export const STRUGGLES_RE = /\b(white|black) (?:\w+ )?(?:struggles? to|is struggling)\b/i;

/** "This is a losing move": about the played move, like THIS_VERDICT_RE. */
export const THIS_IS_BAD_RE = pattern(
  'i',
  String.raw`^(?:this|it|this move) (?:is|was) (?:(?:actually|really|clearly|simply|also) )?(?:a|an) (?:very |really |serious |big )?`,
  String.raw`(?:(?:losing|bad|terrible|poor|weak|awful|horrible) (?:move|choice|option)|blunder|mistake)\b`,
);

/** "The best move is Nc3", "Black's best reply is Qh4": the engine lines name both. */
export const BEST_MOVE_RE = pattern(
  'i',
  String.raw`^(?:however, |instead, |but )?(?:the|(?:white|black)'s) (?:best|correct|right) (?:move|choice|option)(?: here| for (?:white|black)| in this position)? `,
  String.raw`(?:is|was|would be|would have been|remains) (?:to play |playing |the move )?(${SAN})`,
);
export const BEST_REPLY_RE = pattern(
  'i',
  String.raw`\b(?:the|(?:white|black)'s) best (?:reply|response|answer)(?: (?:here|now|for (?:white|black)))? (?:is|would be) (?:to play |playing |the move )?(${SAN})`,
);

/** "Bc4 gives check", "Qh5+ puts the black king in check". */
export const GIVES_CHECK_RE = pattern(
  'i',
  String.raw`(?:^this|^it|^the move|${SUBJECT_SAN}) (?:also |immediately |now )?(?:(?:gives|delivers) (?:a |an )?(?:immediate |discovered )?check|`,
  String.raw`(?:puts|places) (?:the )?(?:\w+ )?king in check|checks (?:the )?(?:\w+ )?king|`,
  String.raw`(?:(?:attacks|hits|captures|takes|develops)(?: \w+){1,4},? )?with (?:a )?check)\b(?!mate)`,
);

/** "Nf3+": the move must be a check. */
export const CHECK_SIGN_RE = pattern('g', String.raw`\b(${SAN})\+(?!\w)`);

/** "Bc4 attacks the black queen on d8", "Nf3 defends the pawn on e5". */
export const MOVE_ATTACKS_RE = pattern(
  'i',
  String.raw`(?:^this|^it|^the move|${SUBJECT_SAN})\+? (?:also |immediately |directly |now )?(attacks|hits|threatens|defends|protects) (?:the |a |an )?`,
  String.raw`(?:(?:undefended|loose|enemy|strong|active) )*(?:(white|black) )?(pawn|knight|bishop|rook|queen)(?: on ([a-h][1-8]))?\b(?!')`,
);

/** "Nf3 develops the knight, attacking the pawn on e5", "White plays Nf3 to attack the pawn on e5". */
export const MOVE_ATTACKS_LATER_RE = pattern(
  'i',
  String.raw`${SUBJECT_SAN}\+?((?: (?!\b(?:to|which|that)\b)[\w'-]+){0,8})(?:,? which (?:also )?(attacks|defends|protects)|`,
  String.raw`(?:, (?:while |and )?| while )(attacking|defending|protecting)| to (attack|defend|protect)) (?:the |a |an )?`,
  String.raw`(?:(?:undefended|loose|enemy|strong|active) )*(?:(white|black) )?(?:(pawn|knight|bishop|rook|queen) on ([a-h][1-8])|(knight|bishop|rook|queen)(?! (?:on|pawn)\b))\b(?!')`,
);

/** "Black castled queenside", "White has already castled". */
export const HAS_CASTLED_RE = /\b(white|black) (?:has |is )?(?:already |just |now )*castled\b(?: (kingside|queenside))?/i;

/** "After the second-best move Be4, White would be slightly better": the move that the sentence is about. */
export const AFTER_MOVE_RE = pattern('i', String.raw`(?:^(?:after|with|playing)|\bafter) (?:the (?:\S+ )?move )?(${SAN})`);

/** "Bc4 captures the pawn": wrong when the move takes nothing. */
export const MOVE_CAPTURES_RE = pattern(
  'i',
  String.raw`(?:\b([KQRBN][a-h]?[1-8]?[a-h][1-8]|O-O(?:-O)?)|^([a-h][1-8]))\+? (?:also |simply |now )?(?:captures|takes) (?:the |an? )(?:[\w-]+ )?`,
  String.raw`(?:pawn|knight|bishop|rook|queen|piece)\b(?!')`,
);

/** "The white king is on e1", "the knight still stands on f6". */
export const STANDS_ON_RE = pattern(
  'gi',
  String.raw`\b(?:(white|black)(?:'s)? )?${ROLE} (?:(?:still|now|already|currently) )?(?:is|stands|sits|stays|remains) (?:(?:still|now|already|currently) )?`,
  String.raw`on ([a-h][1-8])\b`,
);

/** "The rook on f1 is attacked by the queen", "the pawn on e5 is defended by the knight on c6". */
export const REACHED_BY_RE = pattern(
  'i',
  String.raw`\b${ROLE} on ([a-h][1-8]) is (?:(?:now|still|also|already|only) )*(attacked|defended|protected) by (?:the |a |an )?`,
  String.raw`(?:(white|black)(?:'s)? )?${ROLE}(?: on ([a-h][1-8]))?\b(?!')`,
);

/** "Black has not castled yet". */
export const NOT_CASTLED_RE = /\b(white|black)(?:'s king)? (?:has not|hasn't|has yet to|is still un|is un)(?: yet)? ?castled?\b(?! (?:king|queen)side)/i;
export const CASTLES_RE = /\b(white|black) (?:(?:then|now|also|simply|will|can) )*castles? (kingside|queenside)\b/i;

/** "Black recaptures with the knight on f6". */
export const RETAKES_WITH_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:(?:then|now|simply|will|can|must|should|immediately) )*(?:recaptures?|(?:takes?|captures?) back|retakes?) `,
  String.raw`(?:(?:on [a-h][1-8]|the \w+) )?with (?:the |a |its |his |her |their )?${ROLE}(?: on ([a-h][1-8]))?\b`,
);

/** "Black has doubled pawns", "leaves White with an isolated pawn on the c-file". */
export const OWNS_PAWNS_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:(?:now|still|already|also) )?(?:has|gets|with|keeps) (?:(?:a|an|two|the|its|dangerous|strong) )*`,
  String.raw`(doubled|isolated|passed) pawns?\b(?: on (?:the )?([a-h])(?:-file\b|[1-8]))?`,
);
export const PAWN_IS_RE = /\b(?:([a-h][1-8])[- ]pawn|pawn on ([a-h][1-8])) is (?:now |still )?(doubled|isolated|passed)\b/i;
export const FILE_IS_RE = /\b([a-h])-file is (?:(?:now|still|already|completely|fully) )*(open|closed)\b/i;

/** "Black still has both knights", "White has the bishop pair". */
export const BOTH_PIECES_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:(?:now|still|also) )?(?:has|keeps|retains) (?:(?:both|two) (?:of (?:its|the) )?(knights|bishops|rooks)|the (?:bishop pair|pair of bishops|two bishops))\b`,
);
export const IS_ENDGAME_RE = /\b(?:this|it|the (?:game|position)) is (?:now |already )?(?:an?|in an|in the) (?:\w+ )?endgame\b/i;

/** "with pawns on d5 and e5", "the knights on c3 and f3". */
export const PIECES_ON_RE = /\b(?:(white|black)(?:'s)? )?(pawn|knight|bishop|rook)s on ([a-h][1-8]) and ([a-h][1-8])\b/i;
export const OPPOSITE_BISHOPS_RE = /\bopposite[- ]colou?red bishops\b/i;

/** "Ne4+ to check the queen": only a king can be in check. */
export const CHECKS_PIECE_RE = /\b(?:checks|checking|to check) (?:the |a )?(?:(?:white|black) )?(?:pawn|knight|bishop|rook|queen)\b(?!'|s\b)/i;

/** "Qxh7#": the move must be mate. */
export const MATE_SIGN_RE = pattern('g', String.raw`\b(${SAN})#`);

/** "Qh5 drops a rook", "Qh5 loses the queen". */
export const DROPS_RE = pattern(
  'i',
  String.raw`^(?:playing |the move )?(${SAN})\+? (?:is an? \w+ (?:that|because it) )?(?:simply |just |also )?(?:loses|drops|hangs|blunders) `,
  String.raw`(?:the |an? )(?:(?:full|whole|undefended) )?(knight|bishop|rook|queen)\b(?!')`,
);

/** "White will win the queen", "Black wins a piece". */
export const SIDE_WINS_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:(?:then|now|simply|will|also) )*wins? (?:the |an? )(?:(?:full|whole|white|black|undefended) )?`,
  String.raw`(knight|bishop|rook|queen|piece)\b(?!')`,
);

/** "Bd5 develops a piece", also when Bd5 is a pawn or king move. */
export const DEVELOPS_PIECE_RE = pattern('i', String.raw`(?:^|\. )(${SAN})\+? (?:simply |also )?develops (?:a |the |another )(?:minor )?piece\b`);

/** "h3 wins a pawn". */
export const WINS_PAWN_RE = /\bwins (?:a|the) (?:\w+ )?pawn\b/i;
