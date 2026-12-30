const queues = new Map<string, Promise<unknown>>();

/** Runs one read and write at a time, also when panels in two windows save at the same moment. */
export async function withStorageLock(name: string, task: () => Promise<void>): Promise<void> {
  const locks = globalThis.navigator?.locks;
  if (locks) {
    await locks.request(name, task);
    return;
  }
  const run = (queues.get(name) ?? Promise.resolve()).then(task);
  queues.set(name, run.catch(() => {}));
  await run;
}
