// Writes src/core/openingData.ts from the opening names of Lichess (github.com/lichess-org/chess-openings, public domain).
// Usage: node scripts/openings.mjs <folder with a.tsv to e.tsv>
import fs from 'node:fs';
import path from 'node:path';
import { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';

/** Must be the same as in src/core/openingNames.ts. */
function hash(text) {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return value.toString(36);
}

/** The names of variations that club players know. Of any other variation only the opening is told. */
const KNOWN = new RegExp(`^(?:${[
  'Najdorf', 'Dragon', 'Accelerated Dragon', 'Hyperaccelerated Dragon', 'Sveshnikov', 'Scheveningen', 'Taimanov', 'Kan', 'Classical', 'Alapin', 'Smith-Morra', 'Grand Prix', 'Closed', 'Open', 'Yugoslav', 'Richter-Rauzer', 'Sozin',
  'Wing Gambit', "O'Kelly", 'Rossolimo', 'Canal', 'Mar\\S*czy', 'Advance', 'Exchange', 'Tarrasch', 'Winawer', 'Rubinstein', 'Steinitz', 'Milner-Barry', 'Fantasy', 'Two Knights', 'Three Knights', 'Four Knights', 'Panov',
  'Berlin', 'Marshall', 'Morphy Defense', 'Schliemann', 'Cozio', 'Arkhangelsk', 'Fried Liver', 'Traxler', 'Evans', 'Giuoco', 'Max Lange', 'Hungarian Defense', 'Blackburne-Kost', 'Scotch', 'Vienna', 'Stafford', 'Cochrane', 'Halloween', 'Falkbeer', 'Muzio', 'Kieseritzky', 'Fischer Defense',
  'London', 'Accelerated London', 'Jobava', 'Albin', 'Englund', 'Stonewall', 'Leningrad', 'Staunton', 'Four Pawns', 'S\\S*misch', 'Averbakh', 'Petrosian', 'Fianchetto', 'Modern Variation', 'Mar del Plata', 'Meran', 'Cambridge Springs', 'Lasker', 'Ragozin', 'Chigorin', 'Botvinnik', 'Orthodox', 'Austrian', 'Czech',
  'Portuguese', 'Icelandic', 'Hanham', 'Lion', 'Symmetrical', "King's English", 'Reversed Sicilian', 'Budapest', 'Gring', 'G\\S*ring', 'Danish', 'Semi-Tarrasch', 'Torre', 'Colle', 'Tartakower', 'Capablanca', 'English Attack',
].join('|')})`);

/** "Sicilian Defense: Najdorf Variation, English Attack" is the English Attack, and "Zukertort Opening: The Walrus" is just the Zukertort Opening. */
function shorten(full) {
  const [family, rest = ''] = full.replace(', with Max Lange Defense', '').replace('Nyezhmetdinov-', '').split(': ');
  const parts = rest.split(', ');
  const name = (KNOWN.test(parts[1]) && /^(?:Sveshnikov|Fried|Traxler|Yugoslav|Marshall|English Attack|Max Lange)/.test(parts[1]) && parts[1]) || (KNOWN.test(parts[0]) && parts[0]);
  return name ? `${family}: ${name}` : family;
}

const names = new Map();
const seen = new Map();
for (const file of ['a', 'b', 'c', 'd', 'e']) {
  const rows = fs.readFileSync(path.join(process.argv[2], `${file}.tsv`), 'utf8').trim().split('\n').slice(1);
  for (const row of rows) {
    const [, full, pgn] = row.split('\t');
    const pos = Chess.default();
    for (const san of pgn.split(' ').filter((word) => !/^\d+\.+$/.test(word))) pos.play(parseSan(pos, san));
    const key = hash(makeFen(pos.toSetup()).split(' ').slice(0, 3).join(' '));
    const name = shorten(full);
    if (seen.has(key) && seen.get(key) !== name) console.warn(`two names for one position: ${seen.get(key)} / ${name}`);
    if (seen.has(key)) continue;
    seen.set(key, name);
    names.set(name, [...(names.get(name) ?? []), key]);
  }
}
const lines = [...names].map(([name, keys]) => `${name}|${keys.join(' ')}`);
const text = `/** Made by scripts/openings.mjs from the opening names of Lichess, which are in the public domain. A name, then the hashes of its positions. */
export const OPENING_DATA = ${JSON.stringify(lines.join('\n'))};
`;
fs.writeFileSync(new URL('../src/core/openingData.ts', import.meta.url), text);
console.log(`${names.size} names, ${seen.size} positions, ${Math.round(text.length / 1024)} kB`);
