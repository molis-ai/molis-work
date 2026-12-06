import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionAudience, ActionDefinition, ActionIntake, ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";

/** `plugins` opens one action to installed plugins too (still under the plugin's own granted permissions).
 * Every Goals write is authored by a Session when a Runtime makes it. */
export function goalAction<Input, Output>(id: string, version: number, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema, plugins = false, intake?: ActionIntake): ActionDefinition<Input, Output> {
  const audiences: ActionAudience[] = ["user", "agent", "workflow", "mcp", ...(plugins ? ["plugin" as const] : [])];
  return createActionDefinition<Input, Output>(id, operation, { title, description,
    audiences, ...(operation !== "query" ? { authorship: "session" as const } : {}),
    permissions: [operation === "query" ? "goals:read" : "goals:write"], subject_kinds: ["goal"], input_schema: input, output_schema: output, ...(intake ? { intake } : {}) }, version);
}

/** All these commands also change the plugin's own views. The extra topics name the slices that read their facts. */
export function affectsGoalSlices<I, O>(definition: ActionDefinition<I, O>, ...topics: InvalidateTopic[]): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, invalidates: ["self", ...topics] } };
}
