import type { PrologueTextResult } from "@molis-ai/molis-work-service-agent-host";
import { createHostObservation } from "../observation-host.js";
import { liveObservation } from "../observation-live.js";

/** A background memory call has no draft form. Its paid reply belongs to the run's work record. */
export function recordKeptMemoryReply(home: string, caller: { actor_id: string; project_id: string | null }, promptId: string,
  result: PrologueTextResult): void {
  const running = liveObservation(home);
  const observation = running ?? createHostObservation(home);
  try {
    observation.sink("agent").bind({ kind: "background", entry: "background", actor_id: caller.actor_id, project_id: caller.project_id }).record({
      fact: "agent.reply", outcome: "no_action", stage: result.kept ?? "structure_invalid",
      work: { run_id: result.run_ref.id }, detail: { prompt_id: promptId },
      evidence: [{ role: "reply", ref: { kind: "content", media_type: "text/plain", text: result.value } }],
    });
  } finally {
    if (!running) observation.close();
  }
}
