/**
 * Watches a generation on WebGPU. A GPU driver that hangs never answers, so nothing would
 * ever end the generation: not the model, and not Stop.
 */

export interface GpuWatchdogOptions {
  /** Aborts when the user stops the generation. */
  signal: AbortSignal;
  firstTokenTimeoutMs: number;
  stallTimeoutMs: number;
  /** How long a stopped generation may take to end before the worker counts as wedged. */
  stopGraceMs: () => number;
  hasStarted: () => boolean;
  /** Sets the function to call for each piece of text, or null to stop. */
  setOnActivity: (listener: (() => void) | null) => void;
  /** Ends the wedged worker, which also frees its video memory. */
  onWedged: () => Promise<void>;
  run: () => Promise<void>;
}

export async function runWithGpuWatchdog(options: GpuWatchdogOptions): Promise<void> {
  const { firstTokenTimeoutMs, signal, stallTimeoutMs } = options;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let hasSettled = false;
  let fail!: (err: Error) => void;
  const failed = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });

  const clearWatchdog = () => {
    if (watchdogTimer !== null) clearTimeout(watchdogTimer);
    watchdogTimer = null;
  };
  const startWatchdog = (ms: number, isFine: () => boolean, describe: (seconds: number) => string) => {
    clearWatchdog();
    if (signal.aborted || ms <= 0) return;
    watchdogTimer = setTimeout(() => {
      watchdogTimer = null;
      if (!signal.aborted && !isFine()) fail(new Error(describe(Math.max(1, Math.round(ms / 1000)))));
    }, ms);
  };
  const endWedgedWorker = async () => {
    // Wait for the full teardown before this generation settles, so that the next one never starts on
    // an instance that is being torn down.
    await options.onWedged();
    fail(new Error('Generation aborted'));
  };
  const onStop = () => {
    clearWatchdog();
    if (hasSettled || graceTimer !== null) return;
    const graceMs = options.stopGraceMs();
    if (graceMs <= 0) {
      void endWedgedWorker();
      return;
    }
    graceTimer = setTimeout(() => {
      graceTimer = null;
      if (!hasSettled) void endWedgedWorker();
    }, graceMs);
  };

  signal.addEventListener('abort', onStop, { once: true });
  startWatchdog(
    firstTokenTimeoutMs,
    options.hasStarted,
    (s) => `WebGPU generation timed out after ${s}s before the first token (the GPU driver may have reset).`
  );
  options.setOnActivity(() =>
    startWatchdog(
      stallTimeoutMs,
      () => false,
      (s) => `WebGPU generation stalled after ${s}s without new tokens (the GPU driver may hang).`
    )
  );
  const task = options.run().finally(() => {
    hasSettled = true;
  });
  void task.catch(() => {});
  try {
    await Promise.race([task, failed]);
  } finally {
    options.setOnActivity(null);
    clearWatchdog();
    if (graceTimer !== null) clearTimeout(graceTimer);
    signal.removeEventListener('abort', onStop);
  }
}
