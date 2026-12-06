import { mergeInvalidateTargets } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";

type Notice = Omit<RefreshEvent, "signal">;
type Handler = (event: RefreshEvent) => void | Promise<void>;

/** The installation's page port owns this lifetime. Work queued while hidden is delivered once when visible. */
export function createRefreshHandlers(signal: AbortSignal, subscribed: (active: boolean) => void, failed: (error: unknown) => void) {
  type Entry = { handler: Handler; lifetime: AbortController; pending?: Notice; busy: boolean };
  const entries = new Set<Entry>();
  let visible = true, revoked = false;
  const drain = async (entry: Entry) => {
    if (entry.busy || !visible || !entry.pending || entry.lifetime.signal.aborted) return;
    entry.busy = true;
    try {
      while (visible && entry.pending && !entry.lifetime.signal.aborted) {
        const event = entry.pending;
        entry.pending = undefined;
        try { await entry.handler({ ...event, signal: entry.lifetime.signal }); }
        catch (error) { if (!entry.lifetime.signal.aborted) failed(error); }
      }
    } finally { entry.busy = false; }
  };
  const off = (entry: Entry) => {
    if (!entries.delete(entry)) return;
    entry.pending = undefined;
    entry.lifetime.abort();
    if (!entries.size) subscribed(false);
  };
  const revoke = () => {
    revoked = true;
    for (const entry of entries) off(entry);
  };
  signal.addEventListener("abort", revoke, { once: true });
  return {
    onRefresh(handler: Handler) {
      if (revoked || signal.aborted) return () => {};
      const entry: Entry = { handler, lifetime: new AbortController(), busy: false };
      entries.add(entry);
      if (entries.size === 1) subscribed(true);
      return () => off(entry);
    },
    receive(event: Notice) {
      for (const entry of entries) {
        const previous = entry.pending;
        entry.pending = previous ? { trigger: event.trigger, ...(previous.target && event.target
          ? { target: mergeInvalidateTargets(previous.target, event.target) } : {}) } : event;
        void drain(entry);
      }
    },
    setVisible(value: boolean) { visible = value; if (visible) for (const entry of entries) void drain(entry); },
    revoke,
  };
}
