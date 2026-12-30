/** Small functions without state. */

import type { MoveContext } from '../core/moveResolution.js';
import { SENTENCE_RE } from '../core/claimPatterns.js';
import type { EngineEval } from '../types.js';

/**
 * Coalesces rapid bursts of Stockfish UCI `info` progress callbacks (50+ lines per search)
 * into at most one DOM update per animation frame, while guaranteeing clean cancellation
 * before the final evaluation renders.
 */
export function createProgressCoalescer(
  renderFn: (partial: EngineEval) => void
): { push: (partial: EngineEval) => void; cancel: () => void } {
  let pendingPartial: EngineEval | null = null;
  let rafId: number | null = null;
  let cancelled = false;

  const flush = () => {
    rafId = null;
    if (cancelled || !pendingPartial) return;
    const next = pendingPartial;
    pendingPartial = null;
    renderFn(next);
  };

  return {
    push: (partial: EngineEval) => {
      if (cancelled) return;
      if (typeof requestAnimationFrame !== 'function') {
        renderFn(partial);
        return;
      }
      pendingPartial = partial;
      if (rafId === null) {
        rafId = requestAnimationFrame(flush);
      }
    },
    cancel: () => {
      cancelled = true;
      pendingPartial = null;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
  };
}

export function makePreEvalKey(moveCtx: Pick<MoveContext, 'fenBefore' | 'moveUci'> | null | undefined): string {
  if (!moveCtx?.fenBefore) return '';
  return `${moveCtx.fenBefore}\0${moveCtx.moveUci ?? ''}`;
}

export function isUnsupportedVariant(variant?: string): boolean {
  if (!variant) return false;
  const norm = variant.trim().toLowerCase();
  return norm !== '' && norm !== 'standard' && norm !== 'fromposition' && norm !== 'chess960';
}

/** Compares pieces, turn and castling. A site can write the rest of a FEN in another way. */
export const samePosition = (a: string | undefined, b: string): boolean =>
  a !== undefined && a.split(' ').slice(0, 3).join(' ') === b.split(' ').slice(0, 3).join(' ');

export function formatVariantLabel(variant: string): string {
  const clean = variant.trim().replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  if (!clean) return 'Non-standard';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function parseUciToEndpoints(uci?: string): { from: string; to: string } | null {
  if (!uci || uci.length < 4) return null;
  const clean = uci.trim().toLowerCase();
  const from = clean.slice(0, 2);
  const to = clean.slice(2, 4);
  if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) return null;
  return { from, to };
}

export function isFairPlayLock(pageType?: string): boolean {
  return pageType === 'game' || pageType === 'puzzle';
}

export function isNearBottom(el: HTMLElement, thresholdPx = 42): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= thresholdPx;
}

export function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

export function formatEta(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  // Round up so the estimate does not jump on every progress event.
  if (seconds <= 55) return `about ${Math.ceil(seconds / 5) * 5} s left`;
  return `about ${Math.ceil(seconds / 60)} min left`;
}

export function openExternalUrl(url: string): void {
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    chrome.tabs.create({ url });
  } else if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/** The model stops at a token limit. Leave out a last sentence that it could not finish, when there is a finished one before it. */
export function trimUnfinishedSentence(text: string): string {
  if (/[.!?…+#]["'”’)\]*]*$/.test(text)) return text;
  const sentences = text.match(SENTENCE_RE) ?? [];
  if (sentences.length < 2) return text;
  return text.slice(0, text.lastIndexOf(sentences[sentences.length - 1])).trim();
}
