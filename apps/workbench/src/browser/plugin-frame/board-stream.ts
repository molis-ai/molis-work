import type { AgentConversationBoardFrame, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiBoardFollower } from "@molis-ai/molis-work-contracts/platform/ui";
import { readEventStream } from "../event-stream.js";

/** The page side of the Host's board stream (`/api/host/plugin-board-stream`): the newest board only; an older one arriving late is dropped. */
export function frameBoardFollower(path: string, fetchFrame: typeof fetch, lifetime: AbortSignal): UiBoardFollower {
  return {
    follow(session, receive, unreadable, done) {
      const controller = new AbortController(), signal = AbortSignal.any([controller.signal, lifetime]);
      const query = new URLSearchParams({ runtime: session.runtime_id, session: session.session_id });
      let version = -1;
      void (async () => {
        const response = await fetchFrame(`${path}?${query}`, { signal, headers: { accept: "text/event-stream" } });
        if (!response.ok || !response.body) return;
        await readEventStream(response.body, {
          message(data) {
            if (signal.aborted) return;
            const frame = JSON.parse(data) as AgentConversationBoardFrame;
            if (frame.type === "unreadable") { unreadable?.(); return; }
            const view: AgentConversationBoardView = frame.view;
            if (view.version < version) return;
            version = view.version;
            receive(view);
          },
        });
      })().catch(() => undefined).finally(() => { if (!controller.signal.aborted) done?.(); });
      return () => controller.abort();
    },
  };
}
