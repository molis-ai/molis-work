import type { AgentConversationBoardFrame, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiBoardFollower } from "@molis-ai/molis-work-contracts/platform/ui";
import { readFrameEventStream } from "./frame-stream.js";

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
