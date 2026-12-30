/** Collects the text of one generation: takes out stop tokens, passes the rest on and measures the speed. */

export interface GenerationMetrics {
  tokens: number;
  tokensPerSec: number;
  ttftMs: number;
  totalMs: number;
  backend: 'webgpu' | 'cpu';
}

/** `logProb` tells how sure the model was of this token. */
export type TokenCallback = (token: string, logProb?: number) => void;

function nowHighResMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export const DEFAULT_STOP_TOKENS = ['<|im_end|>', '<|endoftext|>'];

function escapeRegexChars(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Returns the length of the longest suffix of `text` that is a non-empty prefix
 * of any stop token, so partial stop tokens split across stream chunks are held back.
 */
function trailingStopPrefixLength(text: string, stopTokens: readonly string[]): number {
  let maxMatch = 0;
  for (const token of stopTokens) {
    const limit = Math.min(text.length, token.length - 1);
    for (let len = limit; len >= 1; len--) {
      if (text.endsWith(token.slice(0, len))) {
        if (len > maxMatch) maxMatch = len;
        break;
      }
    }
  }
  return maxMatch;
}

export interface TokenStreamOptions {
  stopTokens: readonly string[];
  backend: () => GenerationMetrics['backend'];
  onToken: TokenCallback;
  onMetrics?: (metrics: GenerationMetrics) => void;
}

export class TokenStream {
  /** The model answered. It may still have sent nothing but a part of a stop token. */
  hasReceived = false;
  private text = '';
  private pending = '';
  private tokenCount = 0;
  private startMs = nowHighResMs();
  private firstTokenAtMs: number | null = null;
  private lastMetricsMs = 0;
  private readonly stopRe: RegExp | null;
  private readonly stopFirstChars: string[];

  constructor(private readonly options: TokenStreamOptions) {
    const { stopTokens } = options;
    this.stopRe = stopTokens.length > 0 ? new RegExp(stopTokens.map(escapeRegexChars).join('|'), 'g') : null;
    this.stopFirstChars = [...new Set(stopTokens.map((t) => t[0]))];
  }

  /** Forget everything, for a second attempt on the CPU. */
  restart(): void {
    this.hasReceived = false;
    this.text = '';
    this.pending = '';
    this.tokenCount = 0;
    this.startMs = nowHighResMs();
    this.firstTokenAtMs = null;
    this.lastMetricsMs = 0;
  }

  push(piece: string, logProb?: number): void {
    this.hasReceived = true;
    this.flush(piece, false, logProb);
  }

  /** Pass on what was held back because it could have been the start of a stop token. */
  end(): void {
    if (this.pending) this.flush('', true);
  }

  finish(): { text: string; metrics: GenerationMetrics } {
    const metrics = this.metrics(nowHighResMs());
    this.report(metrics);
    return { text: this.text.trim(), metrics };
  }

  private flush(raw: string, all: boolean, logProb?: number): void {
    this.pending += raw;
    const mayHoldStop = this.stopRe !== null && this.stopFirstChars.some((c) => this.pending.includes(c));
    if (mayHoldStop) this.pending = this.pending.replace(this.stopRe!, '');
    const held = all || !mayHoldStop ? 0 : trailingStopPrefixLength(this.pending, this.options.stopTokens);
    const safeLength = this.pending.length - held;
    if (safeLength <= 0) return;
    const token = this.pending.slice(0, safeLength);
    this.pending = this.pending.slice(safeLength);
    this.text += token;
    this.emit(token, logProb);
  }

  private emit(token: string, logProb?: number): void {
    const nowMs = nowHighResMs();
    this.firstTokenAtMs ??= nowMs;
    this.tokenCount++;
    this.options.onToken(token, logProb);
    if (this.tokenCount === 1 || this.tokenCount % 4 === 0 || nowMs - this.lastMetricsMs >= 150) {
      this.lastMetricsMs = nowMs;
      this.report(this.metrics(nowMs));
    }
  }

  private report(metrics: GenerationMetrics): void {
    try {
      this.options.onMetrics?.(metrics);
    } catch {
      // isolate metrics callback errors
    }
  }

  private metrics(nowMs: number): GenerationMetrics {
    const { firstTokenAtMs, startMs, tokenCount } = this;
    const totalMs = Math.max(0, Math.round(nowMs - startMs));
    const decodeSec = firstTokenAtMs !== null ? (nowMs - firstTokenAtMs) / 1000 : 0;
    const seconds = tokenCount > 1 && decodeSec > 0.01 ? decodeSec : Math.max(0.001, (nowMs - startMs) / 1000);
    return {
      tokens: tokenCount,
      tokensPerSec: tokenCount > 0 ? Number((tokenCount / seconds).toFixed(1)) : 0,
      ttftMs: firstTokenAtMs !== null ? Math.max(0, Math.round(firstTokenAtMs - startMs)) : totalMs,
      totalMs,
      backend: this.options.backend(),
    };
  }
}
