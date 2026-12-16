import { applyAgentRunFrame, freezeAgentRunView, type AgentRunStreamFrame, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiRunFollower } from "@molis-ai/molis-work-contracts/platform/ui";
import { readEventStream } from "../event-stream.js";

interface Subscriber {
  receive(view: AgentRunView): void;
  done?(ended: boolean): void;
}
interface Subscription {
  controller: AbortController;
  listeners: Set<Subscriber>;
  view?: AgentRunView;
}

/** One upstream per round in this page. A replacement page always obtains its own grant and initial view. */
export function frameRunFollower(path: string, fetchFrame: typeof fetch, lifetime: AbortSignal): UiRunFollower {
  const live = new Map<string, Subscription>();
  lifetime.addEventListener("abort", () => {
    for (const stream of live.values()) stream.controller.abort();
    live.clear();
  }, { once: true });

  const disconnect = (key: string, stream: Subscription, listener: Subscriber) => {
    if (!stream.listeners.delete(listener) || stream.listeners.size) return;
    if (live.get(key) === stream) live.delete(key);
    stream.controller.abort();
  };
  const deliver = (key: string, stream: Subscription, listener: Subscriber, view: AgentRunView) => {
    if (stream.controller.signal.aborted || !stream.listeners.has(listener)) return;
    try { listener.receive(view); }
    catch {
      // A broken consumer loses only its own subscription.
      disconnect(key, stream, listener);
      if (lifetime.aborted) return;
      try { listener.done?.(false); } catch { /* The page has already lost this listener. */ }
    }
  };
  const open = async (key: string, stream: Subscription) => {
    const signal = stream.controller.signal;
    let ended = false;
    try {
      const response = await fetchFrame(`${path}?${key}`, { signal, headers: { accept: "text/event-stream" } });
      if (!response.body) return;
      if (!response.ok || signal.aborted) {
        // Across the frame bridge, an unread error response still owns both ends of the request.
        await response.body.cancel();
        return;
      }
      await readEventStream(response.body, {
        message(data) {
          if (signal.aborted || ended) return;
          const frame = JSON.parse(data) as AgentRunStreamFrame;
          if (frame.type === "end") { ended = true; return; }
          const view = applyAgentRunFrame(stream.view, frame);
          if (!view) return;
          stream.view = freezeAgentRunView(view);
          for (const listener of [...stream.listeners]) deliver(key, stream, listener, view);
        },
      });
    } catch { /* A refused or interrupted stream is reported by done(false). */ }
    finally {
      if (live.get(key) === stream) live.delete(key);
      for (const listener of stream.listeners) {
        if (signal.aborted || lifetime.aborted) break;
        try { listener.done?.(ended); } catch { /* Continue notifying the other subscribers. */ }
      }
      stream.listeners.clear();
    }
  };
  return {
    follow(session, run, receive, done) {
      if (lifetime.aborted) return () => {};
      const key = new URLSearchParams({ runtime: session.runtime_id, session: session.session_id, run: run.run_id }).toString();
      const current = live.get(key);
      const stream: Subscription = current ?? { controller: new AbortController(), listeners: new Set() };
      const listener = { receive, done };
      stream.listeners.add(listener);
      if (!current) {
        live.set(key, stream);
        void open(key, stream);
      } else if (stream.view) {
        const latest = stream.view;
        queueMicrotask(() => { if (stream.view === latest) deliver(key, stream, listener, latest); });
      }
      return () => disconnect(key, stream, listener);
    },
  };
}
