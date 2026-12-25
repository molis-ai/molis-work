/** What `ask` answers in that time. One that heeds its signal ends with it; one that does not is left behind, so it holds neither the round nor the person's way out of it. */
export async function within<T>(ms: number, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(ms), answer = ask(signal);
  answer.catch(() => undefined);
  return Promise.race([answer, new Promise<never>((_, late) => { signal.addEventListener("abort", () => late(signal.reason), { once: true }); })]);
}
