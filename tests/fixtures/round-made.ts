import { AssistantOutcomes } from "../../apps/local-host/dist/assistant/assistant-outcomes.js";
import type { ActionDefinition, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantRoundResult } from "@molis-ai/molis-work-contracts/services/assistant";

/**
 * What a round keeps of one call that succeeded, by the Assistant's own recording, from what the action declares and what it really
 * answered. Undefined when the action's answer names no object.
 */
export function roundMade(definition: ActionDefinition<never, unknown> | ActionDefinition, input: unknown, output: unknown): AssistantRoundResult | undefined {
  const made: AssistantRoundResult[] = [];
  const store = { relations: { link() {} }, undos: () => [], saveUndo() {}, rememberObjectTitle() {}, addCard() {},
    madeInRound: (_work: string, _run: string, result: AssistantRoundResult) => { made.push(result); } };
  const outcomes = new AssistantOutcomes(store as never, {} as never, "web-user", () => new Date(0), new Map(), { jobs: { follow: async () => {} } } as never);
  const view = { ...definition, provider: { provider_id: "owner", kind: "plugin", title: "Owner" }, availability: { available: true } } as unknown as ActionView;
  outcomes.recordResult({ work_id: "work-1", actor_id: "web-user", scope: { kind: "project", project_id: "made" } } as never, view, input, output, false, { run_id: "run-1", call_id: "call-1" });
  return made[0];
}
