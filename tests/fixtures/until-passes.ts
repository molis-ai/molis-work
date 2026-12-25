import { setTimeout as sleep } from "node:timers/promises";

/**
 * Checks again and again until `check` neither throws nor rejects, and gives what it returned.
 * Used in place of the test context's `waitFor`: on Node 24.15, when its time runs out while an asynchronous check is
 * still under way, that one goes on checking for ever. The test process then never exits, and why it failed is lost.
 * This one stops, and says what the last check found.
 */
export async function untilPasses<T>(check: () => T | Promise<T>, { timeout = 1_000, interval = 50 }: { timeout?: number; interval?: number } = {}): Promise<T> {
  const over = new AbortController();
  const late = sleep(timeout, "late" as const, { signal: over.signal }).catch(() => "late" as const);
  let last: unknown;
  try {
    for (;;) {
      const tried = Promise.resolve().then(check).then(value => ({ value }), (error: unknown) => { last = error; return "again" as const; });
      const answer = await Promise.race([tried, late]);
      if (answer !== "late" && answer !== "again") return answer.value;
      if (answer === "late" || await Promise.race([sleep(interval, "again" as const), late]) === "late") {
        throw new Error(`Still not so after ${timeout} ms: ${last instanceof Error ? last.message : last === undefined ? "the check did not answer" : String(last)}`, { cause: last });
      }
    }
  } finally { over.abort(); }
}
