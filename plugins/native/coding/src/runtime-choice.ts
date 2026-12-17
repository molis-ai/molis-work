import { projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentHostCapabilities as agent, resolveProjectRuntime, type AgentRuntimeCapability, type AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Capabilities } from "./route-activation.js";
import { unlessMissing } from "./route-selections.js";

/**
 * Which Runtime this project's sessions run on (PG-054). The platform's runtime directory (`agent.runtimes`) says which Runtimes
 * exist and what each one supports; Coding names none of them. A new session, and the methods and MCP servers the project keeps,
 * use the Runtime the person picked in the project's settings, else the Home default: the first Runtime in the directory's order
 * that can host a session (`resolveProjectRuntime`, the one rule Characters' action catalog reads too). A pick that is not
 * offered any more refuses, with a pointer to the project's settings; no other Runtime takes its place.
 * Whether a Character may run on a Runtime is the Runtime's own declaration (`supports_character_limits`), never its id.
 */
const codingRuntimeErrors = defineErrorCodes("coding", { runtime_unavailable: "unavailable" });

/** The directory's own word for a capability: anything but "unsupported" is offered, and "partial" is shown as partial by the page. */
export const supports = (runtime: AgentRuntimeDescriptor, capability: AgentRuntimeCapability) => runtime.capabilities[capability] !== "unsupported";

/** The Runtime directory with the project's pick (null: the Home default), as every Runtime-bound step of the project reads them. */
export interface RuntimeDirectory { readonly runtimes: readonly AgentRuntimeDescriptor[]; readonly picked: string | null }

export async function runtimeDirectory(actions: Pick<PluginActionClient, "invoke">, api: Capabilities): Promise<RuntimeDirectory> {
  const [runtimes, picked] = await Promise.all([
    actions.invoke(agent.listRuntimes, []),
    unlessMissing(api.invoke(projectSettingsCapabilities.runtime, []), null),
  ]);
  return { runtimes, picked };
}

/** The Runtime for this project: the picked one, or the Home default, or why there is none. */
export const projectRuntime = ({ runtimes, picked }: RuntimeDirectory) => resolveProjectRuntime(runtimes, picked);

/** The Runtime a new session is made on; with none available the new session is refused, with the reason, before anything is created. */
export function requireProjectRuntime(directory: RuntimeDirectory): AgentRuntimeDescriptor {
  const choice = projectRuntime(directory);
  if (!choice.runtime) throw codingRuntimeErrors.runtime_unavailable(directory.picked === null ? "No session runtime available" : `Project runtime unavailable: ${directory.picked}`,
    { key: choice.picked ? "coding.error.project-runner-unavailable" : "common.error.unavailable" });
  return choice.runtime;
}

/** The Runtime that holds the project's methods or MCP servers: the project's Runtime, and only when its own matrix offers them. */
export function libraryRuntime(directory: RuntimeDirectory, capability: "skills" | "mcp"): AgentRuntimeDescriptor {
  const runtime = requireProjectRuntime(directory);
  if (!supports(runtime, capability)) throw codingRuntimeErrors.runtime_unavailable(`Runtime does not support ${capability}`,
    { key: capability === "mcp" ? "coding.error.mcp-unsupported" : "coding.error.skills-unsupported", args: { name: runtime.display_name } });
  return runtime;
}

/** A delegation's letter goes between two sessions of the asking session's Runtime: refused before anything is made when its matrix carries none (BL-371). */
export async function requireSessionLetters(actions: Pick<PluginActionClient, "invoke">, runtimeId: string): Promise<void> {
  const runtime = (await actions.invoke(agent.listRuntimes, [])).find(entry => entry.runtime_id === runtimeId);
  if (!runtime) throw codingRuntimeErrors.runtime_unavailable(`Session runtime not found: ${runtimeId}`, { key: "coding.error.session-runner-gone" });
  if (!supports(runtime, "session.message")) throw codingRuntimeErrors.runtime_unavailable("Runtime does not support session messages",
    { key: "coding.error.messages-unsupported", args: { name: runtime.display_name } });
}

/** Whether the Runtime a session runs on has verified a Character's tool limits (its own declaration, not its id). */
export const limitsCharacters = (runtimes: readonly AgentRuntimeDescriptor[], runtimeId: string): boolean =>
  runtimes.find(runtime => runtime.runtime_id === runtimeId)?.supports_character_limits === true;
