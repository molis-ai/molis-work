import type { ExactRef, Runtime } from "@prologue/sdk";

/** How long a round's working resources stay readable after the round ends: someone may open a large output right then. */
export const ROUND_RESOURCE_WINDOW_MS = 10 * 60 * 1000;

export interface RoundResourceExpiry {
  /** The round is over: what it published for its own work gets the retention window, and one collection follows it. */
  expire(refs: readonly ExactRef<"resource">[]): Promise<void>;
  close(): void;
}

/**
 * A round publishes some resources only for its own work: a tool output too large to send whole, which the model pages
 * through while the round runs. They live in memory, nobody reads them once the round is over, and the runtime never
 * returns them by itself. When the round ends each gets a retention window, and once the window has passed one
 * collection returns them to the pool. Resources someone still holds a lease on stay. Stored resources (command
 * receipts, reviews) are not touched here: conversations and reviews read them later.
 *
 * There is no standing timer: one exists only while some window is still open.
 */
export function createRoundResourceExpiry(runtime: Pick<Runtime, "resources" | "collectResources" | "readClock">): RoundResourceExpiry {
  let latest = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let retried = false;
  const arm = (delayMs: number) => {
    timer = setTimeout(collect, Math.max(0, delayMs));
    timer.unref?.();
  };
  const collect = () => {
    timer = undefined;
    void (async () => {
      const failed = await runtime.collectResources().then(
        () => false,
        () => true,
      );
      if (closed || timer) return;
      // A collection that fails leaves the windows set and gets one more try a window later. If that one fails too,
      // nothing is armed until the next round ends (its expire arms again), so a broken store never keeps a timer going.
      if (failed) {
        if (!retried) {
          retried = true;
          arm(ROUND_RESOURCE_WINDOW_MS);
        }
        return;
      }
      retried = false;
      const now = (await runtime.readClock()).wallTimeMs;
      if (latest > now) arm(latest - now);
    })().catch(() => undefined);
  };
  return {
    async expire(refs) {
      if (closed || refs.length === 0) return;
      const now = (await runtime.readClock()).wallTimeMs;
      const at = now + ROUND_RESOURCE_WINDOW_MS;
      for (const ref of refs) {
        // One already returned, or never published because the pool was full, has nothing left to return.
        try {
          runtime.resources.expireAt(ref, at);
        } catch {
          continue;
        }
      }
      latest = Math.max(latest, at);
      retried = false;
      if (!timer) arm(at - now);
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
