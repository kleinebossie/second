/** Changes how wllama downloads the model. It uses the global fetch and has no options for this. */

import { MODEL_URL } from './modelShards.js';

/** A connection that stays silent this long is broken. wllama then tries again from the bytes it has. */
const SILENCE_LIMIT_MS = 30_000;

/** Fails when no answer comes in time. A lost connection gives no error by itself, only silence. */
async function inTime<T>(answer: Promise<T>, onSilence: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Failed to fetch: the connection sent nothing for 30 seconds'));
      onSilence();
    }, SILENCE_LIMIT_MS);
  });
  try {
    return await Promise.race([answer, silence]);
  } finally {
    clearTimeout(timer);
  }
}

/** The same bytes. The clock only runs while the reader waits for them, so a slow disk does not count. */
function guardBody(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const cancel = (reason?: unknown) => reader.cancel(reason).catch(() => {});
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await inTime(reader.read(), cancel);
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel,
    },
    { highWaterMark: 0 }
  );
}

async function fetchModel(original: typeof fetch, input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const stop = new AbortController();
  const { signal } = init;
  const onAbort = () => stop.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  signal?.addEventListener('abort', onAbort, { once: true });
  // With the default cache mode, Chrome keeps a second full copy (510 MB) in its HTTP cache
  const response = await inTime(original(input, { ...init, signal: stop.signal, cache: 'no-store' }), () => stop.abort());
  if (!response.body) return response;
  const { status, statusText, headers } = response;
  return new Response(guardBody(response.body), { status, statusText, headers });
}

export function guardModelDownload(): void {
  const original = globalThis.fetch as typeof fetch & { guardsModel?: boolean };
  if (typeof original !== 'function' || original.guardsModel) return;
  const wrapped: typeof original = (input, init) => (input === MODEL_URL ? fetchModel(original, input, init) : original(input, init));
  wrapped.guardsModel = true;
  globalThis.fetch = wrapped;
}
