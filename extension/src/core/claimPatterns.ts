/**
 * Sentence patterns for the claim guard: how the model words each claim that `claimGuard.ts` checks.
 * Long patterns are joined from pieces. The pieces have no spaces or line breaks between them.
 */

const pattern = (flags: string, ...pieces: string[]): RegExp => new RegExp(pieces.join(''), flags);

const ROLE = '(pawn|knight|bishop|rook|queen|king)';

/** Any move, also a bare "e4". */
const SAN = String.raw`(?:[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|O-O(?:-O)?)`;
/** SAN that cannot be the name of a square. */
const MOVE_SAN = String.raw`(?:[a-h]x[a-h][1-8](?:=[QRBN])?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h][18]=[QRBN]|O-O(?:-O)?)`;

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

/** Not "gives up a pawn", "picks up a queen" or "ties down a knight". */
export const UP_RE = pattern(
  'gi',
  String.raw`(?<!\b(?:giv(?:e|es|ing|en)|gave|pick(?:s|ed|ing)?|end(?:s|ed|ing)?|set(?:s|ting)?|`,
  String.raw`(?:ti|pin|track|hunt|chas|hold|shut|clos|bring|open|lin|back|fre|us)(?:es|s|d|ed|ned|ing|ning|ying)?|tying|brought|held) )\b(up|ahead|down|`,
  String.raw`behind)(?: by)?(?: in)? ${AMOUNT}\b(?! (?:development|activity)\b)`,
);

/** "White is up a knight, but Black has two extra pawns": both can be true. */
export const CONTRAST_RE = /\b(?:but|while|although|though|despite|compensat\w*)\b/i;

/** "is up a pawn until Black recaptures": true in the middle of a trade, not after it. */
export const SHORT_LIVED_RE = pattern(
  'i',
  String.raw`\b(?:until (?:\w+ ){0,4}(?:(?:re)?captured?s?|retakes?|retaken|takes?|taken|regain(?:s|ed)?|wins?|won|`,
  String.raw`plays?|played|responds?|replies|reply)|for now|for a moment|momentarily|temporarily|briefly)\b`,
);

/** "is already up a pawn", not "already leads in development, so winning extra material". */
export const IS_NOW_RE = /\b(?:already|currently)\b[^,;]{0,45}\b(?:up|ahead|down|behind|extra|material)\b/i;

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
  String.raw`\b(white|black) (?:(?:has|holds|gets|keeps|enjoys) (?:a |the )?(?:slightly |clearly |much )?better (?:position|game|chances(?! (?:to|of|than|by|after|because|with)\b))|(?:has|holds|gets|keeps) the upper hand|`,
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

/** "b4 is a mistake", "This is a serious blunder". */
export const CALLED_BAD_RE = pattern(
  'i',
  String.raw`^((?:(?:the move |playing )?(${SAN})[+#]?|this|it|this move) (?:is|was) )`,
  String.raw`(?:an? )(?:(?:very|clear|serious|big|major|critical|costly|terrible|huge|severe|significant|slight|small|minor) )*(blunder|mistake)\b`,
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
  String.raw`(?:balanced|equal) (?:position|game|middlegame|endgame)|equal (?:winning )?chances)\b(?! (?:in )?(?:material|pieces|pawns|space|numbers)\b)|`,
  String.raw`\b(?:position|game) (?:is|remains|stays) (?:(?!winning|lost|losing|better|worse)\w+ )?(?:even|level)(?=[.,;]|$| (?:and|but|with|after)\b)|`,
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

/** "keeps White ahead", "White stays slightly ahead" */
export const AHEAD_RE = pattern(
  'i',
  String.raw`\b(?:(?:keep|leav|put)(?:s|es|ing|e) (white|black)|(white|black) (?:is|stays|remains)) (?:(?:still|slightly|clearly|well|far|just|comfortably) )*`,
  String.raw`ahead\b(?! (?:in(?! (?:this|the) (?:position|game|endgame|middlegame))|of|on|by|a|an|the|two|three)\b)`,
);

/** "This keeps White slightly better", "leaves Black in a winning position". But "makes White's position worse" only compares. */
export const KEEPS_BETTER_RE = pattern(
  'i',
  String.raw`\b(?!mak\w+ (?:white|black)'s)(?:keep|leav|mak|put)(?:s|es|ing|e) (white|black)(?:'s (?:position|game))? (?:(?:still|firmly|comfortably|only|just|slightly|clearly|much|completely|totally|in|with|on|a|the|very|far) )*`,
  String.raw`(better|worse|winning|losing|lost)\b(?! (?:placed|prepared|developed|coordinated|chances? (?:to|of|than|by|after|because|with)|control|activity|space|than|in (?:material|space|development)|material|space|structure|coordination|king|castling|defen[cs]\w+|attack\w*|the|a|an|pieces?|pawns?|time|tempo|contact)\b)`,
);

export const TAKES_OWN_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:then |simply |also |can |will )*(?:captures?|takes?|wins?) the `,
  String.raw`(?:([a-h][1-8]) (pawn|knight|bishop|rook|queen)|(pawn|knight|bishop|rook|queen) on ([a-h][1-8]))\b`,
);

/** "Rd2 throws away a winning advantage" talks about the position before the move. */
export const GONE_RE = pattern(
  'i',
  String.raw`\b(?:throw\w*|los(?:es?|ing|t)|giv(?:es?|ing) (?:up|away)|drop\w*|miss\w*|wast\w+|squander\w*|ruin\w*|`,
  String.raw`end(?:s|ing)?|had|was|from|instead|unlike|slip\w*|collaps\w+|forfeit\w*|destroy\w*|no longer|than the current)\b`,
);

export const HYPOTHETICAL_RE = /\b(if|tries|try|would|could|unless)\b/i;

export const EQUALIZE_RE = /\bequali[sz](?:e|es|ing)\b(?! (?:the )?(?:material|pressure|space|count)\b)/i;

/** "keeps the position more balanced than ...": closer to equal, not equal. */
export const MORE_BALANCED_RE = /\bmore (?:balanced|equal|even|level)\b/i;

/** "Balanced, but White holds a slight edge", "balanced with equal material": the sentence says itself that it is not exact. */
export const NEARLY_BALANCED_RE = /\b(?:slight(?:ly)?|small|edge|favou?rs?|pressure|(?:holds?|holding|has) an? advantage|with equal material)\b/i;

/** The side with the small edge in such a sentence. */
export const EDGE_OWNER_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:still |only )?(?:holds?|holding|has|having|keeps?|keeping) (?:an?|the|only an?) (?:\w+ )?(?:edge|advantage)\b|`,
  String.raw`\bfavou?rs (?:\w+ )?(white|black)\b(?!')|\b(?:edge|advantage) for (white|black)\b(?!')`,
);

/** "Black loses the advantage": it had one, and has none after the move. */
export const LOSES_ADVANTAGE_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:then |now |quickly |immediately )?(?:loses|gives up|throws away) (?:material and )?`,
  String.raw`(?:the|its|their|his|any|all) (?:\w+ )?advantage\b(?! (?:in|on|of)\b)`,
);

/** "keeps the position manageable": not when it is lost. */
export const MANAGEABLE_RE = /\b(?:keeps?|leaves?|makes?) the (?:position|game) (?:still )?(?:manageable|playable|defensible|holdable)\b/i;

/** Words that set one move against another inside a sentence. */
export const CLAUSE_RE = /,? \b(?:whereas|while|but|yet|although|even though|compared (?:to|with))\b /i;

/** "The extra material makes it hard for White": the side that does not have it. */
export const HARD_FOR_RE = /\b(?:hard|harder|difficult|tough|impossible) for (white|black)\b/i;

/** "... gives White a lasting advantage", "... ensures Black stays ahead". */
export const HELPS_SIDE_RE = /^[\w' -]{0,30}?\b(?:gives?|leaves?|keeps?|ensures?|means?|makes?|puts?|lets?) (white|black)\b(?!')/i;

/** "Other moves like Qe8", "Any other choice": moves that the engine lines need not show. */
export const OTHER_OPTION_RE = /^(?:(?:any|all|the|most) )?other (?:moves?|options?|choices?|captures?)\b|^for example, playing\b/i;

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
  String.raw`\b(?:(white|black)(?:'s)? )?${ROLE} on ([a-h][1-8]) (?:(?:is|was|becomes|remains|stays|now|currently|left|completely|still|also) )*`,
  String.raw`(undefended|unprotected|not (?:\w+ )?(?:defended|protected)|hanging)\b`,
);

/** "Black's queen is under attack", "leaves the bishop on h7 under attack". */
export const UNDER_ATTACK_RE = pattern(
  'gi',
  String.raw`\b(?:(white|black)(?:'s)? )?${ROLE}(?: on ([a-h][1-8]))? (?:(?:is|are|was|comes|now|currently|still|also|immediately) )*under (?:immediate |direct |heavy )?attack\b`,
);

/** "This check forces the black king to move", "The white king must move to d1". */
export const KING_MUST_MOVE_RE = pattern(
  'i',
  String.raw`\b(?:forc(?:es|ing|e) (?:the )?(?:(?:(white|black)(?:'s)?|enemy) )?king to (?:move|retreat|flee|step|([a-h][1-8]))\b`,
  String.raw`|(?:(white|black)(?:'s)? )?king (?:must|has to) (?:move|retreat|flee|step)(?: to ([a-h][1-8]))?\b)`,
);

/** "This move attacks the white king on h1", "captures the pawn while attacking the king". */
export const ATTACKS_KING_RE =
  /\b(?:attacks|(?:while|by)(?: also)? attacking) (?:the )?(?:(white|black)(?:'s)? |enemy )?king\b(?!'s| position| side)/i;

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

/** "Then the queen delivers checkmate on h4". */
export const MATES_ON_RE = pattern(
  'i',
  String.raw`(?:\b(king|queen|rook|bishop|knight|pawn) (?:then |can |will |now |also )*)?`,
  String.raw`\b(?:(?:deliver|give)(?:s|ing)? (?:immediate |instant |quick |a )*)?(?:check)?mates? on ([a-h][1-8])\b`,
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
  String.raw`\bthreat (?:of|to play) ((?:[a-h]x[a-h][1-8](?:=[QRBN])?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|`,
  String.raw`[a-h][18]=[QRBN]))`,
);

/** "for free", "a free piece", "wins a full rook": nothing may take back. */
export const FREE_RE = /\bfor free\b|\bfree (?:pawn|piece|knight|bishop|rook|queen|material)\b/i;

/** "White wins a knight", about the capture that White plays. */
export const MOVER_WINS_RE = {
  white: /^(?:so |then |now )?white (?:(?:then|now|simply|also|therefore) )?(?:wins|gains|gets)\b/i,
  black: /^(?:so |then |now )?black (?:(?:then|now|simply|also|therefore) )?(?:wins|gains|gets)\b/i,
};

/** "forces an even trade" */
export const EVEN_TRADE_RE = /\b(?:even|equal|fair) (?:trade|exchange)\b/i;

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
  String.raw`queen)\b(?! (?:first |also )?(?:is|keeps|gives|remains|seems|looks)\b)`,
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
export const SAME_MOVE_RE = /^(?:(?:although |while )?this|it|that|castling|the (?:move|capture))\b/i;

/** The first move in such a sentence is its subject: "The best move is Qe2, which ...". */
export const SUBJECT_MOVE_RE = pattern(
  'i',
  String.raw`^(?:the (?:best|better|correct|right) (?:move|choice|option)(?: for \w+)? is|the move|`,
  String.raw`(?:by )?(?:playing|choosing)) (?:\w+ )?(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|O-O)`,
);

/** "Although this move develops the queen, the best move is Be3": the next sentence goes on about Be3. */
export const BEST_MOVE_IS_RE = pattern('i', String.raw`\bthe (?:best|better|correct|right) (?:move|choice|option)(?: for \w+)? (?:is|was) (?:\w+ )?(${SAN})(?!\w)`);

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

/** "captures the undefended bishop on f5": the square of a piece that a move takes. */
export const TAKES_ON_RE = pattern(
  'i',
  String.raw`\b(?:captures|takes) (?:the |an? )(?:(?:white|black|undefended|loose|central|free|enemy|strong|dangerous|important|active) )*`,
  String.raw`(?:pawn|knight|bishop|rook|queen) on ([a-h][1-8])\b(?! (?:side|and)\b)`,
);

/** "While taking the rook looks tempting, White replies with Bxe4": another move than the SAN takes it. */
export const TAKING_AS_SUBJECT_RE = pattern(
  'i',
  String.raw`\b(?:taking|capturing) (?:the |an? )(?:(?:white|black|undefended|loose|central|free|enemy) )*(?:pawn|knight|bishop|`,
  String.raw`rook|queen)(?: on [a-h][1-8]| immediately| now| here)* (?:is|was|remains|looks|seems|appears|creates|allows|gives|leads|attacks)\b`,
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

/** "White can win at once with this pawn move": some move before it must be by that piece. */
export const THIS_PIECE_MOVE_RE = pattern(
  'i',
  String.raw`\b(?:this|that) (?:\w+ )?(pawn|knight|bishop|rook|queen|king) (?:move|push|capture|check|retreat|jump|step|sacrifice|thrust|maneuver)\b`,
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
  String.raw`\b(?:keep|maintain|preserve|retain|hold)(?:s|ing)? (?:the|an?|its|their|his|white's|black's) `,
  String.raw`(?:(?:small|slight|overall|current|initial) )?(?:advantage|lead|edge|upper hand)\b(?! in\b)`,
);

/** "gains a slight advantage", not "a slight advantage in development". */
export const SLIGHT_ADVANTAGE_RE = /\b(?:small|slight|tiny|minor|minimal) (?:edge|advantage)\b(?! (?:in|on|of)\b)/i;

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

/** "White must respond with h4", "Black must move the king to f7": seldom the only move, so "must" becomes "should". */
/** "Black must respond by taking it with the king", "White must recapture the rook". */
export const MUST_TAKE_RE = pattern(
  'gi',
  String.raw`\b(white|black) (?:must|has to|is forced to)(?= (?:\w+ )?(?:(?:respond|reply|answer) by (?:taking|capturing|recapturing)|(?:take|capture|recapture|retake)(?: (?:it|back|the|with)\b|[.,])))`,
);

/** "Capturing the d5 pawn is an inaccuracy": the first sentence is about the played move, also without its name. */
export const OPENS_WITH_MOVE_RE = /^(?:(?:re)?capturing|taking|castling|retreating|pushing|advancing|developing|trading|moving|sacrificing)\b/i;

/** "a solid choice", "a good practical decision" */
export const PRAISE_RE = /\b(?:solid|good|strong|sound|excellent|great|fine|reasonable|natural) (?:\w+ )?(?:choice|move|option|decision|defen[cs]e|reply|response)\b/i;

const SOLID_CHOICE = String.raw`\bis (?:still |also |actually )?(?:a|an|the) (?:very |perfectly )?(?:solid|good|strong|sound|excellent|great|fine|reasonable|natural) (?:\w+ )?(?:choice|move|option|decision)`;
/** "Ke7 is a solid choice in this endgame", "... for White", "... in this endgame where Black is ahead". */
export const EMPTY_PRAISE_RE = pattern('i', SOLID_CHOICE, String.raw`(?: for (?:white|black))?(?: (?:here|in (?:this|the) (?:\w+ )*(?:opening|middlegame|endgame|position|game)(?: position| phase)?))?(?=\.$| where )`);
/** "Ke7 is a solid choice that escapes the check": the words before "escapes" can go. */
export const PRAISE_FOR_RE = pattern('i', SOLID_CHOICE, String.raw` (?:that|because it) `);
/** "Although the best move is Bg7, Bd7 remains a good option." */
export const STILL_GOOD_RE = pattern(
  'i',
  String.raw`\b(?:(?:remains|is still|is also) (?:very )?(?:an? |the most )?(?:solid|good|strong|reasonable|fine|viable|practical|natural)(?: practical)?(?: (?:choice|option|move|alternative|response))?`,
  String.raw`(?: in (?:this|the) (?:\w+ )*(?:opening|middlegame|endgame|position))?|keeps the (?:position|game) (?:still )?(?:manageable|playable|defensible|holdable))(?=[.,])`,
);

/** "White responds with Nxf7", "Black should reply with Nf6". */
export const REPLIES_RE = /^(?:white|black) (?:then |should |can |will |must |now |simply )*(?:repl(?:y|ies)|responds?|answers?|plays?|continues?)\b/i;

export const MUST_PLAY_RE = pattern(
  'gi',
  String.raw`\b(white|black|the (?:(?:white|black) )?king) (?:must|has to|is forced to)(?= (?:\w+ )?`,
  String.raw`(?:respond|reply|answer|continue|recapture|retake|play|move|step|retreat|go|run|capture|take|block|bring|push|advance)\b`,
  String.raw`(?:(?!\b(?:after|because|if|when|while|but|before|or|from)\b)[^,;.]){0,40}? (${SAN})(?!\w))`,
);

/** "forces the black king to move to c8 to escape": the king can often go elsewhere. */
export const FORCES_TO_RE = pattern(
  'gi',
  String.raw`\b(forc(?:es|ing) the (?:(?:white|black) )?(knight|bishop|rook|queen|king) to )(?:move|retreat|step|go|run|flee) to `,
  String.raw`[a-h][1-8](?: to (?:escape|avoid)(?: (?:the )?(?:check|attack|threat)\b|(?=[.,;]|$)))?(?![\w-]*[ -](?:pawn|knight|bishop|rook|queen|king|square|file)\b|,? where\b)`,
);

/** "This exchange leaves White clearly better", also said of a plain capture. */
export const THIS_EXCHANGE_RE = /^This (?:exchange|trade|swap)(?= (?!(?:is|was)\b)[a-z]+s\b)/;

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
  String.raw`\b(?:white|black)(?: \w+){1,2} slightly (?:better|worse|ahead)\b(?! (?:in|on|at|off|placed|chances?|fighting|practical|winning|drawing)\b)|`,
  String.raw`\bslightly (?:better|worse)(?! (?:sequence|line|move|option|choice|version|result|outcome|try) for)(?: \w+)? for (?:white|black)\b`,
);

/** What a side has, with the lowest win chance that supports the words. */
export const STRONG_POSITION_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:\w+ )?(?:holds?|keeps?|has|maintains?|retains?|enjoys?) (?:a |an )?(?:very )?`,
  String.raw`(?:strong|solid|good|comfortable|excellent|playable) (?:position|game|endgame)\b`,
);
export const FAVORS_RE = pattern(
  'i',
  String.raw`(?<!\bmore )\b(?:favou?rable (?:position|endgame|game|middlegame|line) for|(?:position|game|evaluation|endgame|engine) (?:\w+ )?(?:favou?rs|is in favou?r of)) (white|black)\b|`,
  String.raw`\b(?:gives?|giving|leaves?|leaving) (white|black) (?:with )?(?:the )?better (?:chances|position|game|endgame)\b`,
);
/** "a knight and a pawn up", "up a pawn and a piece": each part counts on its own */
export const PIECE_AND_PAWN_RE = /\b(?:piece|knight|bishop|rook|queen|exchange) and (?:a |an |one |two )?(?:\w+ )?pawns?\b|\bpawns? and (?:a |an |the )?(?:\w+ )?(?:piece|knight|bishop|rook|queen|exchange)\b/i;

/** "a chance to turn the game in White's favor" did not happen */
export const NO_SHIFT_RE = /\b(?:miss\w*|chances?|opportunit\w+|gives? up|giving up|into)\b/i;
/** "This error shifts the balance in White's favor" */
export const SHIFTS_TO_RE = /\b(?:shift|swing|tip|turn|tilt)(?:s|ing)?\b[^.;]*? (?:in|to|into|toward) (white|black)'s favou?r\b/i;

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
  String.raw`\b(?:gives?|giving|leaves?|leaving) (white|black) (?:with )?(?:a |the )?(?:small|slight|tiny|minor|minimal) (?:edge|advantage|plus|pull)\b(?! in\b)|`,
  String.raw`\b(?:(white|black) (?:(?:still|now) )?has|(?:gives?|giving) (white|black)) (?:an|the) (?:edge|advantage)\b(?! (?:in|of|on)\b)|`,
  String.raw`\b(?:keeps|leaves|puts) (white|black) on top\b|\b(white|black) (?:stays|remains|is) on top\b(?! of\b)|`,
  String.raw`\badvantage belongs to (white|black)\b|\b(white|black) should (?:easily )?win(?: (?:(?:this|the) (?:position|game|endgame)|this|easily|from here))?(?=[.;,]|$)`,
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
  String.raw`(?:^(?:although )?this(?: (?:[\w-]+ ){0,2}(?:move|push|advance|capture|check|jump|retreat))?|^it|^the move|${SUBJECT_SAN})\+? (?:also |immediately |directly |now )?(attacks|hits|threatens|defends|protects) (?:both )?(?:the |a |an )?`,
  String.raw`(?:(?:undefended|loose|enemy|strong|active) )*(?:(white|black) )?(pawn|knight|bishop|rook|queen)(?: on ([a-h][1-8]))?\b(?!')`,
);

/** "The e5 pawn", for "the pawn on e5". */
export const SQUARE_FIRST_RE = /\b([a-h][1-8]) (pawn|knight|bishop|rook|queen)\b(?!')/gi;

/** The second piece in "attacks the bishop and the queen on d8." Only when the sentence or clause ends there. */
export const SECOND_TARGET_RE = pattern(
  'i',
  String.raw`^ and (?:also )?(?:the |a |an )?(?:(?:undefended|loose|enemy|strong|active) )*(?:(white|black) )?(knight|bishop|rook|queen)`,
  String.raw`(?: on ([a-h][1-8]))?(?=[.,;!]|$| (?:at the same time|at once|simultaneously|together|in one move)\b)`,
);

/** "Nf3 develops the knight, attacking the pawn on e5", "White plays Nf3 to attack the pawn on e5". */
export const MOVE_ATTACKS_LATER_RE = pattern(
  'i',
  String.raw`${SUBJECT_SAN}\+?((?: (?!\b(?:to|which|that)\b)[\w'-]+){0,8})(?:,? which (?:also )?(attacks|defends|protects)|`,
  String.raw`(?:, (?:while |and )?| while )(attacking|defending|protecting)| to (attack|defend|protect)) (?:both )?(?:the |a |an )?`,
  String.raw`(?:(?:undefended|loose|enemy|strong|active) )*(?:(white|black) )?(?:(pawn|knight|bishop|rook|queen) on ([a-h][1-8])|(knight|bishop|rook|queen)(?! (?:on|pawn)\b))\b(?!')`,
);

/** "This advance gains space and immediately attacks the bishop on b4": the attack is the second thing that the move does. */
export const MOVE_ALSO_ATTACKS_RE = pattern(
  'i',
  String.raw`(?:^(?:although )?this(?: (?:move|push|advance|capture|check|jump|retreat))?|^it|^the move|${SUBJECT_SAN})\+?((?: (?!\b(?:which|that|while)\b)[\w'-]+){1,8}),? and `,
  String.raw`(?:(?:also|immediately|directly|now) )*(attacks|hits|threatens|defends|protects) (?:both )?(?:the |a |an )?`,
  String.raw`(?:(?:undefended|loose|enemy|strong|active) )*(?:(white|black) )?(pawn|knight|bishop|rook|queen)(?: on ([a-h][1-8]))?\b(?!')`,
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

/** "capturing the rook with Re8+": a move that takes something has an x. */
export const TAKES_WITH_QUIET_RE = pattern(
  'i',
  String.raw`\b(?:captur(?:es?|ed|ing)|tak(?:es?|ing)) (?:the |an? )?(?:(?:white|black|undefended) )?${ROLE}(?: on [a-h][1-8])? with (?:the move )?`,
  String.raw`([KQRBN][a-h]?[1-8]?[a-h][1-8]|[a-h][1-8])\b(?! (?:pawn|knight|bishop|rook|queen|king)\b)`,
);
/** "Capturing the knight with the nose": only a piece can take. */
export const TAKES_WITH_THING_RE = pattern(
  'i',
  String.raw`\b(?:re)?(?:captur(?:es?|ed|ing)|tak(?:es?|ing)) (?:the |an? )?(?:(?:white|black|undefended) )?${ROLE}(?: on [a-h][1-8])? with (?:the|its|an?) (?!check\b|tempo\b|gain\b|other\b|same\b|idea\b|threat\b)`,
  String.raw`(?!(?:[\w'-]+[ -]){0,3}(?:pawn|knight|bishop|rook|queen|king|piece|check|move|tempo)s?\b)\w+`,
);
/** "misses a chance to win material" */
export const MISSES_WIN_RE = /\bmiss(?:es|ed|ing) (?:a|the|an) (?:\w+ )?(?:chance|opportunity) to (?:win|gain) material\b/i;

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

/** "White cannot save the bishop on b3", "White then recaptures using the bishop on b7": the piece must be White's. */
export const OWN_PIECE_RE = pattern(
  'gi',
  String.raw`(?<!the )\b(white|black) (?:(?:then|now|simply|will|can|cannot|could|must|should|to|also|immediately|safely) )*`,
  String.raw`(?:(?:saves?|loses?|moves?|retreats?|protects?|defends?)|(?:recaptures?|captures?|takes?)(?: \w+){0,3}? (?:with|using)) `,
  String.raw`(?:the |its )${ROLE} on ([a-h][1-8])\b(?! (?:from|against)\b)`,
);

/** "Black recaptures with the knight on f6". */
export const RETAKES_WITH_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:(?:then|now|simply|will|can|must|should|immediately) )*(?:recaptures?|(?:takes?|captures?) back|retakes?) `,
  String.raw`(?:(?:on [a-h][1-8]|the \w+) )?with (?:the |a |its |his |her |their )?${ROLE}(?: on ([a-h][1-8]))?\b`,
);

/** "Black has doubled pawns", "gives Black doubled pawns", "leaves White with an isolated pawn on the c-file". */
export const OWNS_PAWNS_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:(?:now|still|already|also) )?(?:(?:has|gets|with|keeps) |(?<=\b(?:gives|giving) \w+ ))(?:(?:a|an|two|the|its|dangerous|strong) )*`,
  String.raw`(doubled|isolated|passed) pawns?\b(?: on (?:the )?([a-h])(?:-file\b|[1-8]))?`,
);
export const PAWN_IS_RE = /\b(?:([a-h][1-8])[- ]pawn|pawn on ([a-h][1-8])) is (?:now |still )?(doubled|isolated|passed)\b/i;
export const FILE_IS_RE = /\b([a-h])-file is (?:(?:now|still|already|completely|fully) )*(open|closed)\b/i;

/** "Black still has both knights", "White has the bishop pair". */
export const BOTH_PIECES_RE = pattern(
  'i',
  String.raw`\b(white|black) (?:(?:now|still|also) )?(?:has|keeps|retains|gets|gains|wins|obtains|secures) (?:(?:both|two) (?:of (?:its|the) )?(knights|bishops|rooks)|the (?:bishop pair|pair of bishops|two bishops))\b`,
);
export const IS_PHASE_RE = /\b(?:this|it|the (?:game|position)) is (?:now |already |still )?(?:an?|in an?|in the) (?:\w+ )?(endgame|middlegame)\b/i;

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
  String.raw`(pawn|knight|bishop|rook|queen|piece)\b(?!')`,
);

/** "Bd5 develops a piece", also when Bd5 is a pawn or king move. */
/** "The best move is Bd8. This develops the bishop". */
export const THIS_DEVELOPS_RE = pattern(
  'i',
  String.raw`^(?:this|it|this move|the move)(?: simply| safely| also| quickly)* (?:develops|(?:prepares|helps|wants) to develop) (?:the |a |its )`,
  String.raw`(?:(?:white|black|light-squared|dark-squared|kingside|queenside|king's|queen's) )*(knight|bishop|rook|queen)\b`,
);

export const DEVELOPS_PIECE_RE = pattern('i', String.raw`(?:^|\. )(${SAN})\+? (?:simply |also )?develops (?:a |the |another )(?:minor )?piece\b`);

/** "h3 wins a pawn". */
export const WINS_PAWN_RE = /\b(?:(?:wins|gains|to win|to gain) (?:a|the) (?:\w+ )?pawn)\b(?! (?:break|move|storm|majority|structure))/i;

/** "attacks the pawn on e4 and the knight on f6", after SQUARE_FIRST_RE. */
export const TWO_TARGETS_RE = pattern(
  'i',
  String.raw`\b(?:attack|challeng|hit|pressur|threaten|target)\w* (?:both )?(?:the |a )?(?:(?:white|black|undefended|loose|enemy) )*`,
  String.raw`(pawn|knight|bishop|rook|queen) on ([a-h][1-8]) and (?:also )?(?:the |a )?(?:(?:white|black|undefended|loose|enemy) )*`,
  String.raw`(pawn|knight|bishop|rook|queen) on ([a-h][1-8])\b`,
);

/** "attacks both black knights at once" */
export const BOTH_TARGETS_RE = /\battack(?:s|ing) both (?:(?:white|black|enemy|undefended) )*(knight|bishop|rook)s\b/i;

/** "fails to capture the undefended bishop on d2": there must have been such a capture. */
export const MISSED_CAPTURE_RE = pattern(
  'i',
  String.raw`\b(?:fail(?:s|ed|ing) to (?:capture|take|win)|miss(?:es|ed|ing) (?:(?:the|a) chance to (?:capture|take|win)|capturing|taking|winning)) `,
  String.raw`(?:the |an? )(?:(?:white|black|undefended|loose|free|hanging|enemy) )*(pawn|knight|bishop|rook|queen) on ([a-h][1-8])\b`,
);

/** "escapes the check from the white rook" */
export const CHECK_FROM_RE = /\bcheck from (?:the |a )?(?:(white|black)(?:'s)? )?(pawn|knight|bishop|rook|queen)\b(?!')/i;

/** "threatens to capture the bishop with Bxe6+" */
export const CAPTURE_WITH_RE = pattern(
  'i',
  String.raw`\b(?:captur|tak)(?:e|es|ing) (?:the |an? )(?:(?:white|black|undefended|loose|central|enemy|strong|active) )*`,
  String.raw`(pawn|knight|bishop|rook|queen)(?: on [a-h][1-8])? with ([KQRBN]?[a-h]?[1-8]?x[a-h][1-8])`,
);

/** "Nxe5 to capture the undefended knight", "This captures the undefended bishop". */
export const TAKES_UNDEFENDED_RE = pattern(
  'i',
  String.raw`^(?:[^.]*?\b([KQRBN]?[a-h]?[1-8]?x[a-h][1-8])[+#]?,? (?:to |which )?|(?:this|it)(?: move| capture)? )(?:simply |immediately )?`,
  String.raw`(?:captures?|capturing|takes?|taking|wins?|winning) (?:the |an )undefended (?:(?:white|black) )?(pawn|knight|bishop|rook|queen)\b(?!')`,
);

/** "Black's rooks", "both black knights" */
export const PAIR_OF_PIECES_RE = /\b(white|black)(?:'s)? (?:two |both |active |connected |strong )?(knight|rook|queen)s\b/gi;

/** "The bishop on f3 is undefended, allowing Black to capture it." */
export const LETS_TAKE_IT_RE = pattern(
  'i',
  String.raw`\b(pawn|knight|bishop|rook|queen) on ([a-h][1-8]) (?:is|was|remains) (?:(?!\b(?:pawn|knight|bishop|rook|queen)\b)[^.])*\b(?:allow|let)(?:s|ing)? (white|black) (?:to )?(?:captur|tak|win)e? it\b`,
);

/** "saves the queen from being captured by the white bishop" */
export const ATTACKED_BY_RE = pattern(
  'i',
  String.raw`\b(pawn|knight|bishop|rook|queen)(?: on [a-h][1-8])? (?:(?:is|was|from|being|gets|now|immediately) )*(?:captured|taken|attacked) by `,
  String.raw`(?:the |a )?(white|black)(?:'s)? (pawn|knight|bishop|rook|queen|king)\b(?!')`,
);

/** "This puts the rook on a strong open file" */
export const ON_OPEN_FILE_RE = pattern(
  'i',
  String.raw`^(?:this|that|it)(?: rook| queen)?(?: move)? (?:puts|places|brings|moves) the (?:rook|queen|piece) (?:on|to|onto) (?:the|an?) (?:\w+ )?(?<!half-|semi-)open file\b`,
);

/** "Bb7 to challenge the bishop" */
export const CHALLENGES_RE = pattern(
  'i',
  String.raw`\b([KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8])[+#]? to (?:directly |immediately )?challenge (?:the |white's |black's )?`,
  String.raw`(?:(?:white|black|active|strong|central|enemy|advanced) )*(knight|bishop|rook|queen)s?\b(?!')`,
);

const TARGET_WORDS = String.raw`(?:the |a |an )?(?:(?:white|black|enemy|undefended|loose|active|strong|hanging) )*`;

/** "attacks the knight and rook", "attacking both the queen and the bishop at once". */
export const ATTACKS_PAIR_RE = pattern(
  'i',
  String.raw`\b(?:attacks|attacking|to attack) (?:both )?${TARGET_WORDS}(?:[a-h][1-8] )?(king|pawn|knight|bishop|rook|queen)(?: on [a-h][1-8])? and (?:also )?`,
  // Not "attacks the f7 pawn and the queen has to defend it"
  String.raw`${TARGET_WORDS}(knight|bishop|rook|queen)\b(?!'| pawn| (?:on [a-h][1-8] )?(?:has|is|was|can|cannot|must|will|may|does|needs|becomes?|stands?|loses|falls|gets|moves|remains|lacks)\b)`,
);

/** "creates pressure on the kingside", "to challenge White's queenside structure" */
export const WING_PRESSURE_RE = pattern(
  'i',
  String.raw`\b(?:(?:creat|build|appl|gain|put)\w* (?:\w+ ){0,3}(?:pressure|attack|threats?) on|`,
  String.raw`(?:challeng|attack|pressur|undermin)\w*) (?:the |white's |black's )?(?:\w+ )?(queenside|kingside)\b`,
);

/** Words that make the pressure come from another piece, or from the other side. */
export const NOT_THE_PAWN_RE = /\b(?:ignor\w*|opponent|lets?|letting|allow\w*|giv(?:es|ing)|bishop|knight|rook|queen|diagonal|fianchetto\w*|open(?:s|ing))\b/i;

/** "removes a key defender" */
export const REMOVES_DEFENDER_RE = /\b(?:remov|eliminat)(?:es|ing|e) (?:a|an|the) (?:(?:key|strong|important|main|active|white|black) )*defender\b/i;

/** "retreats the queen", "this knight retreat" */
export const RETREATS_RE = /\b(?:retreat(?:s|ing)? the\b|(?<=^this (?:\w+ ){0,2})retreat\b)/i;

/** "to challenge the center", "gains more central space" */
export const CENTER_CLAIM_RE = pattern(
  'i',
  String.raw`\b(?:(?:challeng|contest)(?:es|ing|e)|(?:fight|claim|gain|grab|tak|control)(?:s|ing|es|e)?(?: for)?) (?:(?:more|extra|some|the|key|strong|stronger|valuable|important) )*`,
  String.raw`(?:cent(?:er|re)|central (?:space|squares|control))\b`,
);

/** "misses the chance to", "fails to", "is too slow to" */
export const MISSED_RE = /\b(?:miss(?:es|ed|ing)?|fail(?:s|ed|ing)?|chance|too|unable|instead of|without)\b/i;

/** The end of "The best move is Nh6 to challenge the center." The rest of the sentence can stand without it. */
export const CENTER_TAIL_RE = pattern(
  'i',
  String.raw`,? (?:to|which) (?:challeng|contest|fight|claim|gain|grab|take|control)\w*(?: for)? `,
  String.raw`(?:(?:more|extra|some|the|key|strong|stronger|valuable|important) )*(?:cent(?:er|re)|central (?:space|squares|control))\.$`,
);

/** "improves king safety", "keeps the king safer" */
export const SAFER_KING_RE = pattern(
  'i',
  String.raw`\b(?:(?:improv|increas|boost)(?:es|ing) (?:(?:the|its|white's|black's) )*king(?:'s)? safety|keep(?:s|ing) (?:the|white's|black's) king safer)\b`,
);

/** "ignores the undefended knight on d3" */
export const IGNORES_PIECE_RE = /\bignor(?:es|ing) (?:the|a|an) (?:undefended|hanging|loose|free) (pawn|knight|bishop|rook|queen)(?: on ([a-h][1-8]))?\b/i;
/** "ignores the immediate threat", "ignores the immediate mate threat", "ignores the threat to the queen" */
export const IGNORES_THREAT_RE = pattern(
  'i',
  String.raw`\bignor(?:es|ing) (?:the|an?) (?:(?:immediate|dangerous|serious|direct|tactical|real) )*(?:(check|checkmate|mate)(?: threat)?|threat)\b`,
  String.raw`(?:(?! (?:of|from|on|against|by|to)\b)| to the (queen|rook|bishop|knight)\b(?! on\b)| of (${SAN}[+#]?))`,
);

/** "the tension between the e4 and d5 pawns" */
export const TENSION_RE = pattern(
  'i',
  String.raw`\btension between (?:the )?(?:pawns on )?(?:([a-h][1-8]) and (?:the )?([a-h][1-8])(?: pawns?)?|(?:\w+ )?pawns? on ([a-h][1-8]) and (?:the )?(?:(?:\w+ )?pawn on )?([a-h][1-8]))\b`,
);

/** "wins a pawn", "wins material" */
export const WINS_A_PAWN_RE = /\b(?:wins|winning) (?:a (?:clean |full |central )?pawn|material)\b/i;

/** "avoids losing a pawn", "avoids the immediate loss of material" */
export const AVOIDS_LOSS_RE = /\bavoid(?:s|ing) (?:losing|(?:the |an |any )?(?:immediate )?loss of) (?:a pawn|material)\b/i;
/** "improves the bishop without losing material" */
export const WITHOUT_LOSS_RE = /\bwithout (?:losing|loss of) (?:any )?material\b/i;
/** "allows Black to trade bishops" */
export const LETS_TRADE_RE = /\b(?:allow|let)(?:s|ing)? (white|black) (?:to )?(?:trade|exchange|swap) (?:off )?(?:the |a pair of )?(knight|bishop|rook)s\b/i;

/** "keeps White up a pawn", "maintaining an extra pawn", "stays ahead in material" */
export const KEEPS_LEAD_RE = pattern(
  'i',
  String.raw`\b(?:keep(?:s|ing)|leav(?:es|ing)|maintain(?:s|ing)|hold(?:s|ing) onto|stay(?:s|ing)|remain(?:s|ing)) (?:(white|black) )?(?:(?:clearly|still|the|an|their|an?) )*`,
  String.raw`(?:(?:up|ahead) (?=(?:a|two|three) )|(?=extra (?:pawn|knight|bishop|rook|piece)s?\b)|(?:ahead in )?(?=material\b(?: (?:advantage|edge|lead)|(?! \w+)(?<=ahead in material))))`,
  String.raw`((?:(?:a|two|three|extra) )*(?:pawns?|knights?|bishops?|rooks?|pieces?|material))\b`,
);

/** "lets Black take the advantage", "allows White to keep a winning advantage" */
export const GAINS_EDGE_RE = pattern(
  'i',
  String.raw`\b(?:lets?|letting|allows?|allowing) (white|black) (?:to )?((?:take|gain|get|seize|keep|maintain|retain)) (?:the|an?) (?:(?:clear|slight|small|strong|winning|decisive) )?advantage\b`,
);

/** "While Qb3 offers a slightly better position": a move that is called better than the one that was played. */
export const ALSO_BETTER_RE = pattern(
  'i',
  String.raw`^(?:while|although|though) (?:the move |playing )?(${SAN})[+#]? (?:is|offers|gives|would be|provides|leads to) (?:\w+ )?(?:a |an )?(?:slightly |technically )?(?:better|stronger|the best)\b`,
);

/** "Playing g4 leads to an attack where ...": what follows is not about the move itself. */
export const OTHER_SUBJECT_RE = /\b(?:where|leads? to|leading to|before|then|after which|prepar\w*|instead of|unlike|than)\b/i;

/** "Rf8 is a mistake because it fails to improve Black's position": every mistake does that */
export const BECAUSE_NOTHING_RE = pattern(
  'i',
  String.raw`^(.*?\b(?:is|was) an? (?:\w+ )?(?:inaccuracy|mistake|blunder|error)(?: here)?),? (?:because|since|as) (?:it|this move) (?:`,
  String.raw`fails to (?:improve (?:white's|black's|the|your) (?:position|pieces)|address the (?:immediate |tactical )*(?:threats?|needs of the position|opportunity)|`,
  String.raw`(?:seize|secure|maximi[sz]e|maintain|keep) (?:the|an?|white's|black's) (?:(?:lasting|clear|winning|best|better|strong) )?(?:advantage|initiative|position|win|edge|result))|`,
  String.raw`ignores the immediate threat)(?: effectively| immediately)?\.$`,
);
/** "a blunder because it allows White to trade queens": the trade can be even, and the harm something else */
export const BECAUSE_TRADE_RE = pattern(
  'i',
  String.raw`^(.*?\b(?:is|was) an? (?:\w+ )?(?:inaccuracy|mistake|blunder|error)(?: here)?),? (?:because|since|as) (?:it|this move) (?:allows|lets|permits|enables) `,
  String.raw`(?:(?:(white|black) )?(?:to )?(?:trade|exchange|swap)(?: off)?(?: (?:the|a))?(?: (?:pair of )?(?:queens?|rooks?|bishops?|knights?|pawns?|pieces?|minor pieces?))?`,
  String.raw`|(?:an?|the) (?:\w+ )?(?:trade|exchange)(?: of (?:queens|rooks|bishops|knights|pawns|pieces|minor pieces))?)(?: on [a-h][1-8]| with (?:${SAN})[+#]?| easily| immediately)?\.$`,
);
/** "a mistake because it lets Black play f6" */
export const BECAUSE_REPLY_RE = pattern(
  'i',
  String.raw`^((?:the move )?(${SAN})[+#]? (?:is|was) (?:a|an) (?:blunder|mistake|inaccuracy)) because it (?:allows|lets|permits) (?:white|black) (?:to )?`,
  String.raw`(?:(?:\w+ ){1,4}(?:with|by playing) )?(?:play |reply )?(${SAN})[+#]?(?![\w-])([^.]*)\.$`,
);

/** "keeps White up a pawn" where "puts" can replace the verb, "stays ahead in material" where "is now" can. */
export const KEEPS_UP_RE = /\b(keeps|keeping)(?= (?:white|black) (?:(?:clearly|still) )?(?:up|ahead)\b)/i;
export const STAYS_UP_RE = /\b(?:stays|remains)(?= (?:(?:clearly|still) )?(?:up|ahead)\b)/i;

/** "after this exchange", "After the exchange, Black ..." */
export const AFTER_EXCHANGE_RE = /\b(after )(?:this|the) (?:exchange|trade)\b(?! of\b)/i;

/** "wins a pawn", "avoids losing a pawn": the words that "material" can replace. */
export const A_PAWN_RE = /\b(wins|winning|losing) a pawn\b/i;
