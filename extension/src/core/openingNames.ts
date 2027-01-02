/** The names of openings. The list is big, so it holds hashes of positions and not the positions. */

import { OPENING_DATA } from './openingData.js';

let names: Map<string, string> | null = null;

/** FNV-1a. Must be the same as in scripts/openings.mjs. */
function hash(text: string): string {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return value.toString(36);
}

function readNames(): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of OPENING_DATA.split('\n')) {
    const [name, keys] = line.split('|');
    for (const key of keys.split(' ')) found.set(key, name);
  }
  return found;
}

/** "Alekhine Defense" gets an article, "Anderssen's Opening" does not. */
const withArticle = (name: string): string => (/^(?!King|Queen|Bishop|Knight)\w+'s? /.test(name) ? name : `the ${name}`);

const IS_NOUN = /(?:Variation|Gambit|Defense|Attack|System|Counterattack|Countergambit)$/;
/** These need no family: "the Evans Gambit Accepted", "the Accelerated Dragon", "the Giuoco Piano". */
const IS_KNOWN = /(?:Gambit (?:Accepted|Declined|Deferred)|\w+ Dragon|Giuoco Pian\w+|London System|(?:Evans|Smith-Morra|Halloween|Stafford|Budapest|Muzio|Staunton) Gambit|(?:Albin|Falkbeer) Countergambit|(?:Fried Liver|Max Lange|Grand Prix) Attack|Traxler Counterattack)$/;

/** "the Najdorf Variation of the Sicilian Defense", from "Sicilian Defense: Najdorf Variation". */
function sayOpening(name: string): string {
  const [family, variation] = name.split(': ');
  if (!variation) return withArticle(family);
  // "the Scotch Gambit of the Scotch Game", "the London System of the Queen's Pawn Game"
  if (IS_KNOWN.test(variation) || (/^(?:King|Queen)'s Pawn Game$/.test(family) && /(?:System|Attack|Gambit)$/.test(variation)) || (IS_NOUN.test(variation) && variation.includes(family.split(' ')[0]))) return withArticle(variation);
  const kind = /^(?:Open|Closed|Symmetrical)(?: Variation)?$/.exec(variation)?.[0].split(' ')[0];
  if (kind) return `the ${kind} ${family.replace(/ (?:Defense|Opening)$/, '')}`;
  const part = IS_NOUN.test(variation) ? variation : `${variation} Variation`;
  return / /.test(variation) && part !== variation && !/^(?:Three|Four|Two) Knights$/.test(variation) ? withArticle(family) : `${withArticle(part)} of ${withArticle(family)}`;
}

/** "the Ruy Lopez", when this position has a name of its own. */
export function openingAt(fen: string): { name: string; isVariation: boolean } | null {
  names ??= readNames();
  const full = names.get(hash(fen.split(' ').slice(0, 3).join(' ')));
  return full ? { name: sayOpening(full), isVariation: full.includes(': ') } : null;
}
