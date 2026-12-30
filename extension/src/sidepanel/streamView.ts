/** Shows a text in the reading area while the model writes it. */

import type { MoveContext } from '../core/moveResolution.js';
import { ui } from './elements.js';
import { isNearBottom } from './helpers.js';
import { formatParagraphInnerHtml } from './highlighter.js';
import { getHighlightOptionsForMove, renderCommentary } from './view.js';

export interface StreamView {
  add(token: string): void;
  /** Everything the model wrote so far, unchecked. */
  received(): string;
  /** No more updates after this. */
  stop(): void;
  /** Shows the final text, without the caret. */
  finish(text: string): void;
}

export function createStreamView(
  moveCtx: MoveContext,
  options: { check: (text: string) => string; isCurrent: () => boolean }
): StreamView {
  const highlight = getHighlightOptionsForMove(moveCtx);
  const paragraphs: HTMLParagraphElement[] = [];
  let received = '';
  /** The last checked text, and what of it is on screen. */
  let shown = '';
  let drawn = '';
  /** Paragraphs that are complete, and where the text after them starts. They are not drawn again. */
  let doneCount = 0;
  let doneLength = 0;
  let hasStarted = false;
  let hasStopped = false;
  let frame: number | null = null;
  let isWaitingForFrame = false;
  let caret: HTMLSpanElement | null = null;

  const removeCaret = () => {
    caret?.remove();
    caret = null;
  };
  const addCaret = (parent: HTMLElement) => {
    caret = document.createElement('span');
    caret.className = 'streaming-caret';
    caret.setAttribute('aria-hidden', 'true');
    parent.appendChild(caret);
  };
  const clear = () => {
    ui.outputText.innerHTML = '';
    paragraphs.length = 0;
    doneCount = 0;
    doneLength = 0;
  };
  const drawParagraph = (index: number, text: string): HTMLParagraphElement => {
    let el = paragraphs[index];
    if (!el) {
      el = document.createElement('p');
      el.className = 'commentary-para';
      paragraphs[index] = el;
      ui.outputText.appendChild(el);
    }
    el.innerHTML = formatParagraphInnerHtml(text, highlight);
    return el;
  };

  const draw = (raw: string, withCaret: boolean): void => {
    const text = raw.replace(/\r\n/g, '\n').trimStart();
    if (!text) return;
    // The final text can be shorter than what is on screen
    if (!hasStarted || doneLength > text.length) clear();
    hasStarted = true;
    drawn = text.trimEnd();
    removeCaret();

    const tail = text.slice(doneLength);
    let cursor = 0;
    for (const gap of tail.matchAll(/\n{2,}/g)) {
      const part = tail.slice(cursor, gap.index).trim();
      if (part) drawParagraph(doneCount++, part);
      cursor = gap.index + gap[0].length;
    }
    doneLength += cursor;

    const open = tail.slice(cursor).trim();
    if (open) {
      const el = drawParagraph(doneCount, open);
      if (withCaret) addCaret(el);
    } else {
      while (paragraphs.length > doneCount) paragraphs.pop()?.remove();
      if (withCaret && paragraphs.length > 0) addCaret(paragraphs[paragraphs.length - 1]);
    }
  };

  const keepAtBottom = (update: () => void) => {
    const shouldStick = isNearBottom(ui.proseScrollContainer);
    update();
    if (shouldStick) ui.proseScrollContainer.scrollTop = ui.proseScrollContainer.scrollHeight;
  };

  const update = () => {
    isWaitingForFrame = false;
    frame = null;
    if (hasStopped || !options.isCurrent() || !received.trim()) return;
    const visible = options.check(received);
    if (visible === shown) return;
    shown = visible;
    keepAtBottom(() => draw(visible, true));
  };

  return {
    add(token) {
      received += token;
      if (isWaitingForFrame || hasStopped) return;
      isWaitingForFrame = true;
      if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(update);
      else update();
    },
    received: () => received,
    stop() {
      hasStopped = true;
      isWaitingForFrame = false;
      if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      frame = null;
    },
    finish(text) {
      keepAtBottom(() => {
        if (!hasStarted) renderCommentary(text, moveCtx);
        else if (text !== drawn) draw(text, false);
        removeCaret();
      });
    },
  };
}
