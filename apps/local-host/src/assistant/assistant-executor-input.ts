import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { SCHEDULED_REQUEST } from "./assistant-round-prompts.js";
import { ActionError, bindActionClient, exactActionView, workExecutorRoleOf, type ActionCallContext, type ActionDefinition, type ActionNamedSkills, type BoundActionClient, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { localWebActionContext } from "../local-web-actions.js";
import type { MolisWorkLocalHost } from "../project-host.js";

/** What one Assistant dispatch hands the executor beyond the action input: original text, named Skills or scheduled origin. */
export interface ExecutorHanded {
  scheduled?: true;
  original?: Omit<HostOfferedOriginalInput, "action">;
  /** The delegating round's frozen named list (specs/capability-pack/contract-design.md §2.3, `from: "host"`). */
  skills?: readonly SkillSelection[];
}

// Host-only origin on the authenticated caller, never a JSON field, a permission, or part of the task.
const scheduled = Symbol("Scheduled work executor start");
type ExecutorCaller = ActionCallContext & { [scheduled]?: { install_id: string; capability_id: string } };

export function scheduledExecutorPrompt(caller?: HostPluginCaller) {
  const invocation = currentPluginInvocation();
  if (!caller || !invocation || !("definition" in invocation) || invocation.install_id !== caller.install_id) return;
  const stamp = (invocation.caller as ExecutorCaller)[scheduled];
  if (stamp && stamp.install_id === caller.install_id && stamp.capability_id === invocation.definition.capability_id
    && workExecutorRoleOf(invocation.definition.action) === "run.start") return SCHEDULED_REQUEST;
}

/**
 * The person's client for one dispatch to the selected executor. The Host alone stamps, once each, what it hands over: a protected send's
 * personal original on the executor's steer (`run.control`), and the named Skills on its `run.start`, each bound to that executor's
 * installation and exact action. Every other call, and a second one, carries neither.
 */
export function executorInputActions(host: MolisWorkLocalHost, project: LocalHostProjectReference, permissions: readonly string[],
  handed: ExecutorHanded, pluginId: string): BoundActionClient {
  const original = handed.original && Object.freeze({ ...handed.original }), skills = handed.skills?.length ? structuredClone([...handed.skills]) : undefined;
  const client = host.actionClient(project), current = localWebActionContext(host, project, permissions);
  const used = { original: false, start: false };
  /** The executor's own installation behind this action, found again in the directory: another plugin's action takes nothing. */
  const installOf = async (definition: ActionDefinition, refusal: string) => {
    const target = definition.provider_id ? await exactActionView(client, await current, definition) : undefined;
    if (target?.provider.plugin_id !== pluginId || workExecutorRoleOf(target.action) !== workExecutorRoleOf(definition.action) || !target.provider.plugin_install_id) {
      throw new ActionError("actions.forbidden", refusal);
    }
    return target.provider.plugin_install_id;
  };
  const exact = (definition: ActionDefinition) => ({ capability_id: definition.capability_id, provider_id: definition.provider_id! });
  return {
    discover: async () => client.discover(await current),
    discoverOne: async reference => client.discoverOne(await current, reference),
    invoke: async (definition, input, control, transport) => {
      const caller = await current, role = workExecutorRoleOf(definition.action);
      if (role === "run.start" && (skills || handed.scheduled) && !used.start) {
        const install_id = await installOf(definition, "本轮没有对应的执行方安装");
        if (used.start) throw new ActionError("actions.forbidden", "本轮已交给执行方");
        used.start = true;
        const named: ActionNamedSkills | undefined = skills && { install_id, action: exact(definition), from: "host", refs: skills };
        const context: ExecutorCaller = { ...caller, ...(named ? { named_skills: named } : {}),
          ...(handed.scheduled ? { [scheduled]: { install_id, capability_id: definition.capability_id } } : {}) };
        return bindActionClient(client, () => context).invoke(definition, input, control, transport);
      }
      if (role !== "run.control" || (input as { kind?: string })?.kind !== "steer") return bindActionClient(client, () => caller).invoke(definition, input, control, transport);
      if (!original || used.original || original.install_id !== ASSISTANT_INSTALL_ID || original.written_by !== "person"
        || (input as { key?: string }).key !== `send.${original.input_id}`) throw new ActionError("actions.forbidden", "补充原件不属于这次发送");
      const install_id = await installOf(definition, "补充原件没有对应的执行方安装");
      if (used.original) throw new ActionError("actions.forbidden", "补充原件不属于这次发送");
      used.original = true;
      const stamp: HostOfferedOriginalInput = { ...original, use: "supplement", install_id, action: exact(definition) };
      return bindActionClient(client, () => ({ ...caller, original_input: stamp })).invoke(definition, input, control, transport);
    },
  };
}
