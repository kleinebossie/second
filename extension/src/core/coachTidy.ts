/** The panel already shows the verdict, so words of the model that only repeat it go away. */

const VERDICT =
  '(?:just |simply |definitely |clearly |also |perfectly |actually )?(?:the best (?:move|choice|option|way to play)(?: here| available)?|(?:a )?(?:fine|okay|reasonable|decent|good)(?: move| choice| option)?(?: here)?)';
const IT_IS = "(?:It's|It is|That's|This is)";
const LINK = '(?:but|though|although|even though|even if)';
const MIN_WORDS = 6;

/** "Kf4 gets out of check. It's the best move, but White is winning." becomes "Kf4 gets out of check, but White is winning." */
export function tidyCoachText(text: string): string {
  const tidy = text
    .replace(new RegExp(`(?<=[.!?]) ${IT_IS} ${VERDICT} (?:and|that) (keeps|leaves) `, 'g'), ' That $1 ')
    .replace(new RegExp(`\\. ${IT_IS} ${VERDICT},? (${LINK}) `, 'g'), ', $1 ')
    .replace(new RegExp(`(?<=[.!?]) ${IT_IS} ${VERDICT}\\.(?= |$)`, 'g'), '');
  // Two of these words in one sentence read badly
  const isClumsy = tidy.split(/(?<=[.!?])\s+/).some((sentence) => (sentence.match(new RegExp(`, ${LINK} `, 'g')) ?? []).length > 1);
  return isClumsy || tidy.split(/\s+/).length < MIN_WORDS ? text : tidy;
}

const HITS: Record<string, string> = { break: 'hit', breaks: 'hits', breaking: 'hitting' };

/** "c5 to break down that d4 pawn" becomes "c5 to hit that d4 pawn with a pawn break". */
function mendPawnBreak(text: string, notes: string): string {
  const square = / hits the pawn on (\w\d) with a pawn break/.exec(notes)?.[1];
  if (!square || / pawn break/.test(text)) return text;
  return text.replace(/ with a break\b/, ' with a pawn break').replace(new RegExp(`\\b(break|breaks|breaking)(?: (?:down|up|off|open|through|away))?(?: (?:at|against|on|from|into))? ((?:(?:that|the|White's|Black's) )?(?:pawn on ${square}|${square} pawn|${square}))\\b`), (_all, verb: string, target: string) => `${HITS[verb]} ${target} with a pawn break`);
}

/** Small slips of the model that have only one right form. The checks read the text after this. */
export const mendCoachText = (text: string, notes = ''): string =>
  mendPawnBreak(text, notes)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(threaten(?:s|ing)?) (?=(?:win|take|trap|grab)\b)/g, '$1 to ')
    .replace(/\b(giv(?:es?|ing)|gave) up a pair of bishops\b/g, '$1 up the pair of bishops')
    .replace(/\bcast(?:ing|el|le)ling\b/g, 'castling')
    .replace(/(?<=[a-z,] )(?:One|Two|Three|That|This|The)(?= [a-z])/g, (word) => word.toLowerCase())
    .replace(/\bif ((?:[KQRBN][a-h]?[1-8]?x?)?[a-h][1-8]\+?) plays\b/g, 'if $1 is played')
    .replace(/\bto win of the\b/g, 'to win the')
    .replace(/\buseless outpost\b/g, 'outpost');
