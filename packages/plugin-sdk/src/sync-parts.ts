/** Run up to four parts at once, refilling each slot as soon as it becomes free. */
export async function transferSyncParts(
  count: number,
  transfer: (part: number, signal: AbortSignal) => Promise<void>,
  parent?: AbortSignal,
): Promise<void> {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  let next = 0;

  async function worker() {
    while (!signal.aborted && next < count) {
      try {
        await transfer(next++, signal);
      } catch (error) {
        controller.abort(error);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, count) }, worker));
  signal.throwIfAborted();
}
