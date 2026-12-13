import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { createSchedulePlugin } from "@molis-ai/molis-work-plugin-schedule";
import { createTodoPlugin } from "@molis-ai/molis-work-plugin-todo";

/** A built-in plugin's prompts with the bodies it ships, as the Host registers them while it runs. */
export function shippedPrompts(definition: Pick<PluginDefinition, "manifest" | "prompt_bodies">): PromptDefinition[] {
  return (definition.manifest.prompts ?? []).map(prompt => ({ ...prompt, body: definition.prompt_bodies![prompt.prompt_id]! }));
}

export const codingPrompts: readonly PromptDefinition[] = shippedPrompts(createCodingPlugin());
export const schedulePrompts: readonly PromptDefinition[] = shippedPrompts(createSchedulePlugin());
export const todoPrompts: readonly PromptDefinition[] = shippedPrompts(createTodoPlugin());

/** A real register, outside the builder's workspace, including all Host-owned instructions and tool clauses. */
export async function registeredCodingPrompts(home: string, owner_id: string) {
  const { homePrompts } = await import("@molis-ai/molis-work-app-local-host");
  const register = homePrompts(home);
  register.register({ owner_id, source: { kind: "plugin", plugin_id: owner_id, title: "Coding", state: "enabled" }, prompts: codingPrompts });
  return register;
}
