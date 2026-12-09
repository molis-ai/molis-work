/**
 * Following a live work in the bottom bar via the shared leader-elected `/api/events` SSE stream (zero long-polling,
 * zero hidden-tab timer requests). On an `"assistant"` platform frame, a Home-wide `attention` frame, a `reset`, or
 * stream recovery after a disconnect, performs one coalesced `GET /api/assistant/works/:id` read while visible.
 */
export const ASSISTANT_FOLLOW_FACTORY_SCRIPT = String.raw`(input) => {
  let active = null;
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
  const schedule = (entry) => {
    if (entry.stopped || active !== entry || input.current() !== entry.id) return;
    if (document.hidden) { entry.dirty = true; return; }
    entry.dirty = false;
    if (entry.inFlight) { entry.queued = true; return; }
    if (entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = 0;
      void refresh(entry);
    }, 120);
  };
  const refresh = async (entry) => {
    if (entry.stopped || active !== entry || input.current() !== entry.id) return;
    if (document.hidden) { entry.dirty = true; return; }
    entry.inFlight = true;
    try {
      const next = await molisWorkRequest(input.route("/api/assistant/works/" + encodeURIComponent(entry.id)), { signal: entry.controller.signal });
      if (entry.stopped || active !== entry || input.current() !== entry.id) return;
      input.show(next);
      if (!input.followed(next)) { stop(); return; }
    } catch (error) {
      if (entry.stopped || entry.controller.signal.aborted) return;
      if (error?.status === 404 || error?.status === 403) {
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
    follow(id) {
      if (active && active.id === id) return;
      stop();
      const entry = { id, controller: new AbortController(), stream: null, onVisibility: null, timer: 0, inFlight: false, queued: false, dirty: false, lost: false, stopped: false };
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
}`;
