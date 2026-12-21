import type { RealtimeBridge, RealtimeEvent } from "@molis-ai/molis-work-contracts/platform/realtime";
import { applyAgentRunFrame, freezeAgentRunView, type AgentConversationBoardFrame, type AgentConversationBoardView, type AgentRunStreamFrame, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiBoardFollower, UiRunFollower } from "@molis-ai/molis-work-contracts/platform/ui";
import { readEventStream } from "../browser-utils.js";
import type { FrameScope } from "./types.js";

/** Opens an SSE stream over the frame fetch bridge and releases unread bodies on refusal or abort. */
export async function readFrameEventStream(
  fetchFrame: typeof fetch,
  url: string,
  signal: AbortSignal,
  message: (data: string) => void,
): Promise<void> {
  const response = await fetchFrame(url, { signal, headers: { accept: "text/event-stream" } });
  if (!response.body) return;
  if (!response.ok || signal.aborted) {
    // Across the frame bridge, an unread error response still owns both ends of the request.
    await response.body.cancel();
    return;
  }
  await readEventStream(response.body, { message });
}

/** The page side of the Host's board stream (`/api/host/plugin-board-stream`): the newest board only; an older one arriving late is dropped. */
export function frameBoardFollower(path: string, fetchFrame: typeof fetch, lifetime: AbortSignal): UiBoardFollower {
  return {
    follow(session, receive, unreadable, done) {
      if (lifetime.aborted) return () => {};
      const controller = new AbortController(), signal = AbortSignal.any([controller.signal, lifetime]);
      const query = new URLSearchParams({ runtime: session.runtime_id, session: session.session_id });
      let version = -1;
      void (async () => {
        try {
          await readFrameEventStream(fetchFrame, `${path}?${query}`, signal, data => {
            if (signal.aborted) return;
            const frame = JSON.parse(data) as AgentConversationBoardFrame;
            if (frame.type === "unreadable") { unreadable?.(); return; }
            const view: AgentConversationBoardView = frame.view;
            if (view.version < version) return;
            version = view.version;
            receive(view);
          });
        } catch { /* A refused or interrupted stream is reported by done(). */ }
        finally {
          if (!signal.aborted && !lifetime.aborted) {
            try { done?.(); } catch { /* The page has already lost this listener. */ }
          }
        }
      })();
      return () => controller.abort();
    },
  };
}

interface RunSubscriber {
  receive(view: AgentRunView): void;
  done?(ended: boolean): void;
}
interface RunSubscription {
  controller: AbortController;
  listeners: Set<RunSubscriber>;
  view?: AgentRunView;
}

/** One upstream per round in this page. A replacement page always obtains its own grant and initial view. */
export function frameRunFollower(path: string, fetchFrame: typeof fetch, lifetime: AbortSignal): UiRunFollower {
  const live = new Map<string, RunSubscription>();
  lifetime.addEventListener("abort", () => {
    for (const stream of live.values()) stream.controller.abort();
    live.clear();
  }, { once: true });

  const disconnect = (key: string, stream: RunSubscription, listener: RunSubscriber) => {
    if (!stream.listeners.delete(listener) || stream.listeners.size) return;
    if (live.get(key) === stream) live.delete(key);
    stream.controller.abort();
  };
  const deliver = (key: string, stream: RunSubscription, listener: RunSubscriber, view: AgentRunView) => {
    if (stream.controller.signal.aborted || !stream.listeners.has(listener)) return;
    try { listener.receive(view); }
    catch {
      // A broken consumer loses only its own subscription.
      disconnect(key, stream, listener);
      if (lifetime.aborted) return;
      try { listener.done?.(false); } catch { /* The page has already lost this listener. */ }
    }
  };
  const open = async (key: string, stream: RunSubscription) => {
    const signal = stream.controller.signal;
    let ended = false;
    try {
      await readFrameEventStream(fetchFrame, `${path}?${key}`, signal, data => {
        if (signal.aborted || ended) return;
        const frame = JSON.parse(data) as AgentRunStreamFrame;
        if (frame.type === "end") { ended = true; return; }
        const view = applyAgentRunFrame(stream.view, frame);
        if (!view) return;
        stream.view = freezeAgentRunView(view);
        for (const listener of [...stream.listeners]) deliver(key, stream, listener, view);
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
      const stream: RunSubscription = current ?? { controller: new AbortController(), listeners: new Set() };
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

/** Reuse the capability-bound fetch port for downstream events and ordered upstream messages. */
export function frameRealtime(path: string, fetchFrame: typeof fetch, lifetime: AbortSignal): RealtimeBridge {
  return {
    open(room, after, receive) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, lifetime]);
      const stream = crypto.randomUUID();
      let writing = Promise.resolve();
      const disconnect = () => {
        if (signal.aborted) return;
        controller.abort();
        receive({ type: "disconnected" });
      };
      const query = new URLSearchParams({ stream, room, after: String(after) });
      void (async () => {
        const response = await fetchFrame(path + "?" + query, { signal, headers: { accept: "text/event-stream" } });
        if (!response.ok) {
          if (!signal.aborted && (response.status === 403 || response.status === 401))
            receive({ type: "error", code: response.status === 401 ? "UNAUTHORIZED" : "TEAM_ACCESS_DENIED" });
          return;
        }
        if (response.body) await readEventStream(response.body, {
          message(data) { if (!signal.aborted) receive(JSON.parse(data) as RealtimeEvent); },
        });
      })().then(disconnect, disconnect);
      return {
        send(message) {
          signal.throwIfAborted();
          writing = writing.then(async () => {
            const response = await fetchFrame(path + "?stream=" + stream, {
              method: "POST", signal, body: JSON.stringify(message), headers: { "content-type": "application/json" },
            });
            if (response.status === 413 || response.status === 400) {
              if (!signal.aborted) receive({ type: "error", code: "INVALID_REALTIME_FRAME", ...(message.type === "op" ? { id: message.id } : {}) });
              return;
            }
            if (!response.ok) throw new Error("Room unavailable");
            const result = await response.json() as { code?: string };
            if (result.code && !signal.aborted) receive({ type: "error", code: result.code, ...(message.type === "op" ? { id: message.id } : {}) });
          }).catch(disconnect);
        },
        close() { controller.abort(); },
      };
    },
  };
}

/** EventSource over the same restricted fetch channel; the child never opens a network connection. */
export function pageEventSource(scope: FrameScope, origin: string): typeof EventSource {
  return class PageEventSource extends EventTarget implements EventSource {
    static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSED = 2;
    readonly CONNECTING = 0; readonly OPEN = 1; readonly CLOSED = 2;
    readonly url: string; readonly withCredentials = false;
    readyState: number = 0;
    onopen: EventSource["onopen"] = null; onerror: EventSource["onerror"] = null; onmessage: EventSource["onmessage"] = null;
    override addEventListener: EventSource["addEventListener"] = super.addEventListener.bind(this) as EventSource["addEventListener"];
    override removeEventListener: EventSource["removeEventListener"] = super.removeEventListener.bind(this) as EventSource["removeEventListener"];
    private controller?: AbortController;
    private retry?: ReturnType<typeof setTimeout>;
    private delay = 1000;
    private lastId = "";
    constructor(url: string | URL) {
      super(); this.url = new URL(String(url), origin).href;
      scope.own(() => this.close()); void this.connect();
    }
    close(): void { this.readyState = this.CLOSED; clearTimeout(this.retry); this.controller?.abort(); }
    private emit(event: Event) {
      this.dispatchEvent(event);
      if (event.type === "open") this.onopen?.call(this, event);
      else if (event.type === "error") this.onerror?.call(this, event);
      else if (event.type === "message") this.onmessage?.call(this, event as MessageEvent);
    }
    private async connect() {
      this.controller = new AbortController();
      try {
        const response = await fetch(this.url, { signal: this.controller.signal, headers: { accept: "text/event-stream", ...(this.lastId ? { "last-event-id": this.lastId } : {}) } });
        if (response.status !== 200 || !response.headers.get("content-type")?.startsWith("text/event-stream") || !response.body) {
          this.close(); this.emit(new Event("error")); return;
        }
        this.readyState = this.OPEN; this.emit(new Event("open"));
        await readEventStream(response.body, {
          message: (data, name) => this.emit(new MessageEvent(name, { data, lastEventId: this.lastId, origin })),
          id: id => { this.lastId = id; },
          retry: delay => { this.delay = delay; },
        });
      } catch { /* Disconnection is reported below; closing intentionally does not reconnect. */ }
      if (this.readyState === this.CLOSED || !scope.alive) return;
      this.readyState = this.CONNECTING; this.emit(new Event("error"));
      this.retry = setTimeout(() => { void this.connect(); }, this.delay);
    }
  };
}
