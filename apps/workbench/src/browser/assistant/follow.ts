import type { View } from "./types.js";

interface FollowEntry {
  id: string; controller: AbortController; stream: { close(): void } | null;
  onVisibility: (() => void) | null; timer: number; inFlight: boolean; queued: boolean;
  dirty: boolean; lost: boolean; stopped: boolean;
}

/** Coalesce updates from the shell stream. A stopped entry can never publish to its successor. */
export const createFollower = (input: { read(id: string, signal: AbortSignal): Promise<View>; current(): string | null; show(view: View): boolean; followed(view: View): boolean; onMissing?(id: string, error: unknown): void }) => {
  let active: FollowEntry | null = null;
  const stop = () => {
    if (!active) return;
    const current = active;
    active = null;
    current.stopped = true;
    if (current.timer) { clearTimeout(current.timer); current.timer = 0; }
    if (current.onVisibility) { document.removeEventListener("visibilitychange", current.onVisibility); current.onVisibility = null; }
    current.controller.abort();
    try { current.stream?.close?.(); } catch { /* already closed */ }
  };
  const schedule = (entry: FollowEntry) => {
    if (entry.stopped || active !== entry || input.current() !== entry.id) return;
    if (document.hidden) { entry.dirty = true; return; }
    entry.dirty = false;
    if (entry.inFlight) { entry.queued = true; return; }
    if (entry.timer) return;
    entry.timer = window.setTimeout(() => {
      entry.timer = 0;
      void refresh(entry);
    }, 120);
  };
  const refresh = async (entry: FollowEntry) => {
    if (entry.stopped || active !== entry || input.current() !== entry.id) return;
    if (document.hidden) { entry.dirty = true; return; }
    entry.inFlight = true;
    try {
      const next = await input.read(entry.id, entry.controller.signal);
      if (entry.stopped || active !== entry || input.current() !== entry.id) return;
      // A newer view came in while this read was on its way (an action's answer, say): read once more, so what is in front is at least
      // as new as both, and decide whether to keep following from that read.
      if (!input.show(next)) { entry.queued = true; return; }
      if (!input.followed(next)) { stop(); return; }
    } catch (error) {
      if (entry.stopped || entry.controller.signal.aborted) return;
      const status = (error as { status?: number })?.status;
      if (status === 401 || status === 403 || status === 404) {
        input.onMissing?.(entry.id, error);
        stop();
        return;
      }
    } finally {
      entry.inFlight = false;
      if (entry.queued && !entry.stopped && active === entry && input.current() === entry.id) {
        entry.queued = false;
        if (document.hidden) entry.dirty = true;
        else schedule(entry);
      }
    }
  };
  return {
    stop,
    follow(id: string) {
      if (active && active.id === id) return;
      stop();
      const entry: FollowEntry = { id, controller: new AbortController(), stream: null, onVisibility: null, timer: 0, inFlight: false, queued: false, dirty: false, lost: false, stopped: false };
      active = entry;
      entry.onVisibility = () => {
        if (!document.hidden && entry.dirty) { entry.dirty = false; schedule(entry); }
      };
      document.addEventListener("visibilitychange", entry.onVisibility);
      entry.stream = globalThis.molisWorkSubscribeShellEvents?.({
        frame: (frame) => {
          if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "assistant") || (frame.kind === "attention" && frame.partition_id === null)) {
            schedule(entry);
          }
        },
        status: (state) => {
          if (state === "lost") entry.lost = true;
          else if (state === "open" && entry.lost) { entry.lost = false; schedule(entry); }
        },
      }) ?? null;
    },
  };
};
