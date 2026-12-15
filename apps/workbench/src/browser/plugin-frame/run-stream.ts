import { applyAgentRunFrame, type AgentRunStreamFrame, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiRunFollower } from "@molis-ai/molis-work-contracts/platform/ui";
import { readEventStream } from "../event-stream.js";

/** The page side of the Host's run stream (`/api/host/plugin-run-stream`): frames are applied to the view the page already has. */
export function frameRunFollower(path: string, fetchFrame: typeof fetch, lifetime: AbortSignal): UiRunFollower {
  return {
    follow(session, run, receive, done) {
      const controller = new AbortController(), signal = AbortSignal.any([controller.signal, lifetime]);
      const query = new URLSearchParams({ runtime: session.runtime_id, session: session.session_id, run: run.run_id });
      let view: AgentRunView | undefined, ended = false;
      void (async () => {
        const response = await fetchFrame(`${path}?${query}`, { signal, headers: { accept: "text/event-stream" } });
        if (!response.ok || !response.body) return;
        await readEventStream(response.body, {
          message(data) {
            if (signal.aborted) return;
            const frame = JSON.parse(data) as AgentRunStreamFrame;
            if (frame.type === "end") { ended = true; return; }
            view = applyAgentRunFrame(view, frame);
            if (view) receive(view);
          },
        });
      })().catch(() => undefined).finally(() => { if (!controller.signal.aborted) done?.(ended); });
      return () => controller.abort();
    },
  };
}
