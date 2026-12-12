import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionAudience, ActionDefinition, ActionIntake, ActionSchema, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";

/** `plugins` opens one action to installed plugins too (still under the plugin's own granted permissions).
 * Every Goals write is authored by a Session when a Runtime makes it. */
export const goalAction = <O>() => <const S extends ActionSchema>(id: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema, plugins = false, intake?: ActionIntake) => {
  const audiences: ActionAudience[] = ["user", "agent", "workflow", "mcp", ...(plugins ? ["plugin" as const] : [])];
  return createActionDefinition<InferActionInput<S>, O>(id, operation, { title, description,
    audiences, ...(operation !== "query" ? { authorship: "session" as const } : {}),
    permissions: [operation === "query" ? "goals:read" : "goals:write"], subject_kinds: ["goal"], input_schema: input, output_schema: output, ...(intake ? { intake } : {}) });
};

/** All these commands also change the plugin's own views. The extra topics name the slices that read their facts. */
export function affectsGoalSlices<I, O>(definition: ActionDefinition<I, O>, ...topics: InvalidateTopic[]): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, invalidates: ["self", ...topics] } };
}
