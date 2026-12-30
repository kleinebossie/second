import { describe, expect, it } from 'vitest';
import type { ClaimGuard } from '../src/core/claimGuard.js';
import { createExtendedDraft, createModelDraft } from '../src/core/explanationDraft.js';

const code = { opening: 'The move Rd2 is a blunder because it loses a rook.', closing: 'White is now winning. The best move is Rd1, which keeps the position about equal.' };
const guardAgainst = (word: string): ClaimGuard => ({ check: (text) => ({ text, dropped: text.includes(word) ? [word] : [], reasons: [] }) });
const trustAll = guardAgainst('\0');
const extend = (detail: 'short' | 'long' = 'short', guard = trustAll) => createExtendedDraft({ code, bestSan: 'Rd1', detail, guard });
const write = (draft: ReturnType<typeof extend>, text: string, logProb?: number) => {
  for (const token of text.match(/\s*\S+/g) ?? []) draft.add(token, logProb);
};

describe('text from code with sentences from the model', () => {
  it('is complete before the model says anything', () => {
    const draft = extend();
    expect(draft.read(false)).toBe(`${code.opening} ${code.closing}`);
    expect(draft.isEmpty()).toBe(true);
  });

  it('puts a sure sentence in the middle, once it is finished', () => {
    const draft = extend();
    write(draft, ' The queen attacks', -0.05);
    expect(draft.read(false)).toBe(`${code.opening} ${code.closing}`);
    write(draft, ' the rook. More', -0.05);
    expect(draft.read(false)).toBe(`${code.opening} The queen attacks the rook. ${code.closing}`);
  });

  it.each([
    ['the model was not sure about', ' The queen attacks the rook.', -0.5],
    ['repeat who stands better', ' This leaves White winning.', -0.05],
    ['name the best move again', ' With Rd1 the rook is safe.', -0.05],
    ['the board proves false', ' The knight is pinned.', -0.05],
    ['are not finished', ' The queen attacks', -0.05],
  ])('leaves out sentences that %s', (_why, text, logProb) => {
    const draft = extend('short', guardAgainst('pinned'));
    write(draft, text, logProb);
    expect(draft.read(true)).toBe(`${code.opening} ${code.closing}`);
  });

  it('leaves out a sentence that points at one that is gone', () => {
    const draft = extend('long');
    write(draft, ' The knight is on the edge.', -0.5);
    write(draft, ' This makes it slow. The queen attacks the rook.', -0.05);
    expect(draft.read(true)).toBe(`${code.opening} The queen attacks the rook. ${code.closing}`);
  });

  it('is full after one extra sentence, or three in a long text', () => {
    for (const [detail, count] of [['short', 1], ['long', 3]] as const) {
      const draft = extend(detail);
      write(draft, ' The queen attacks the rook.'.repeat(count - 1), -0.1);
      expect(draft.isFull()).toBe(false);
      write(draft, `${' The queen attacks the rook.'.repeat(3)} The`, -0.1);
      expect(draft.isFull()).toBe(true);
      expect(draft.read(true)).toBe(`${code.opening}${' The queen attacks the rook.'.repeat(count)} ${code.closing}`);
    }
  });
});

describe('text from the model alone', () => {
  it('keeps everything that the claim check keeps', () => {
    const draft = createModelDraft(trustAll);
    draft.add('One is true.\n\nTwo is true. Three is', -3);
    expect(draft.read(false)).toBe('One is true.\n\nTwo is true. Three is');
    expect(draft.read(true)).toBe('One is true.\n\nTwo is true.');
    expect(draft.isFull()).toBe(false);
  });
});
