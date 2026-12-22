/** The pending call, or the signal's reason as soon as it is aborted. */
export function untilAborted<T>(pending: Promise<T>, signal: AbortSignal, fallbackReason?: () => unknown): Promise<T> {
  pending.catch(() => undefined);
  const reason = () => signal.reason ?? (fallbackReason ? fallbackReason() : signal.reason);
  if (signal.aborted) return Promise.reject(reason());
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(reason());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([pending, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}
