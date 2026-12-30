import { describe, expect, it } from 'vitest';
import { trimUnfinishedSentence } from '../src/core/explanationDraft';
describe('a text that hit the token limit', () => {
  it.each([
    ['Nf3 is good. It develops. The best', 'Nf3 is good. It develops.'],
    ['Nf3 is good. White wins with Rd8#', 'Nf3 is good. White wins with Rd8#'],
    ['3. e3 loses a', '3. e3 loses a'],
    ['The rook', 'The rook'],
  ])('%s', (text, shown) => expect(trimUnfinishedSentence(text)).toBe(shown));
});
