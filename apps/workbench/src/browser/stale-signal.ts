/** How long a burst of "it changed" waits before the one reread it causes. */
const SETTLE_MS = 250;

/**
 * "Something about `topic` changed; read it again." One same-origin document says it, every other one that listens rereads through its own
 * authorized request. The message carries nothing: whatever a sender puts in it is never read, so a sender can at most cause a reread, and a
 * burst of them causes one (a message during a reread asks for one more after it).
 */
export function staleSignal(topic: string) {
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`molis-work:stale:${topic}`) : null;
  return {
    notify(): void {
      channel?.postMessage(null);
    },
    onStale(reread: () => Promise<unknown>): () => void {
      if (!channel) return () => {};
      let timer: ReturnType<typeof setTimeout> | undefined, running = false, again = false;
      const run = () => {
        timer = undefined;
        if (running) { again = true; return; }
        running = true;
        void reread().catch(() => { /* The reader reports its own failure. */ }).finally(() => {
          running = false;
          if (again) { again = false; schedule(); }
        });
      };
      const schedule = () => { timer ??= setTimeout(run, SETTLE_MS); };
      channel.addEventListener("message", schedule);
      return () => {
        channel.removeEventListener("message", schedule);
        clearTimeout(timer);
      };
    },
    /** Leaves the topic: no more sending or hearing on this handle. */
    close(): void {
      channel?.close();
    },
  };
}
