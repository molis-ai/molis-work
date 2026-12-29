import { DatabaseSync } from "node:sqlite";
import { AssistantOutcomes } from "../../apps/local-host/dist/assistant/assistant-outcomes.js";
import { HostAssistantStore as AssistantStore } from "../../apps/local-host/dist/assistant/assistant-host-store.js";
import type { StoredRoundResult } from "../../apps/local-host/dist/assistant/assistant-store.js";
import type { ActionDefinition, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";

/** One call that succeeded: the action as declared, what it was asked and what it really answered. */
export type MadeStep = readonly [definition: ActionDefinition<never, unknown> | ActionDefinition, input: unknown, output: unknown];

/**
 * One conversation's records in the Assistant's own store, written by its own recording. `round` puts the given calls in a round of their own
 * and answers with what that round keeps; `recorded` is the version the conversation holds of an object.
 */
export function madeRecorder() {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const outcomes = new AssistantOutcomes(store, {} as never, "web-user", () => new Date(0), { jobs: { follow: async () => {} } } as never);
  const project_id = "made", work = store.create({ actor_id: "web-user", title: "Made", scope: project_id, origin: null, project_ref: { project_id } } as never);
  let rounds = 0, calls = 0;
  return {
    round(...steps: readonly MadeStep[]): StoredRoundResult[] {
      const run_id = `run-${++rounds}`;
      steps.forEach(([definition, input, output], index) => {
        const view = { ...definition, provider: { provider_id: "owner", kind: "plugin", title: "Owner" }, availability: { available: true } } as unknown as ActionView;
        outcomes.recordResult(work, view, input, output, false, { run_id, call_id: `call-${++calls}` });
        // The first step succeeds a moment before its round is recorded, as it can.
        if (index === 0) store.addRound(work.work_id, { run_id, text: "", materials: [], context: null, started_at: "2026-01-01T00:00:00.000Z" } as never);
      });
      return store.round(work.work_id, run_id)!.made ?? [];
    },
    recorded: (id: string) => store.relations.forWork({ work_id: work.work_id, project_id }).find(row => row.relation === "result" && row.object.id === id)?.object.revision,
  };
}
