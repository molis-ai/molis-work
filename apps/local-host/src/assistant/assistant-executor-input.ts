import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "../project-host-ports.js";
import type { TaskPromptDelivery } from "@molis-ai/molis-work-service-agent-host";
import type { PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { SCHEDULED_REQUEST } from "./assistant-round-prompts.js";
import { ActionError, bindActionClient, exactActionView, workExecutorRoleOf, type ActionCallContext, type ActionDefinition, type ActionNamedSkills, type BoundActionClient, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { localWebActionContext } from "../local-web-actions.js";

/** What one Assistant dispatch hands the executor beyond the action input: original text, named Skills or scheduled origin. */
export interface ExecutorHanded {
  scheduled?: true;
  roles?: { start(): TaskPromptDelivery | undefined; uses: readonly PromptUse[] };
  original?: Omit<HostOfferedOriginalInput, "action">;
  /** The delegating round's frozen named list (specs/capability-pack/contract-design.md §2.3, `from: "host"`). */
  skills?: readonly SkillSelection[];
}

// Host-only origin on the authenticated caller, never a JSON field, a permission, or part of the task.
const delivery = Symbol("Host work executor input");
interface ExecutorDelivery {
  install_id: string;
  capability_id: string;
  role: "run.start" | "run.control";
  scheduled?: typeof SCHEDULED_REQUEST;
  task?: TaskPromptDelivery;
  supplement?: { text: string; roles: readonly PromptUse[] };
}
type ExecutorCaller = ActionCallContext & { [delivery]?: ExecutorDelivery };

export function executorDelivery(caller?: HostPluginCaller) {
  const invocation = currentPluginInvocation();
  if (!caller || !invocation || !("definition" in invocation) || invocation.install_id !== caller.install_id) return;
  const stamp = (invocation.caller as ExecutorCaller)[delivery];
  if (stamp && stamp.install_id === caller.install_id && stamp.capability_id === invocation.definition.capability_id
    && workExecutorRoleOf(invocation.definition.action) === stamp.role) return stamp;
}

/**
 * The person's client for one dispatch to the selected executor. The Host alone stamps, once each, what it hands over: a protected send's
 * personal original on the executor's steer (`run.control`), and the named Skills on its `run.start`, each bound to that executor's
 * installation and exact action. Every other call, and a second one, carries neither.
 */
export function executorInputActions(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, project: LocalHostProjectReference, permissions: readonly string[],
  handed: ExecutorHanded, pluginId: string): BoundActionClient {
  const original = handed.original && Object.freeze({ ...handed.original }), skills = handed.skills?.length ? structuredClone([...handed.skills]) : undefined;
  const client = host.actionClient(project), current = localWebActionContext(host, project, permissions);
  const used = { original: false, start: false };
  /** The executor's own installation behind this action, found again in the directory: another plugin's action takes nothing. */
  const installOf = async (definition: ActionDefinition, refusal: string) => {
    const target = definition.provider_id ? await exactActionView(client, await current, definition) : undefined;
    if (target?.provider.plugin_id !== pluginId || workExecutorRoleOf(target.action) !== workExecutorRoleOf(definition.action) || !target.provider.plugin_install_id) {
      throw new ActionError("actions.forbidden", refusal, { text_key: "common.error.forbidden" });
    }
    return target.provider.plugin_install_id;
  };
  const exact = (definition: ActionDefinition) => ({ capability_id: definition.capability_id, provider_id: definition.provider_id! });
  return {
    discover: async () => client.discover(await current),
    discoverOne: async reference => client.discoverOne(await current, reference),
    invoke: async (definition, input, control, transport) => {
      const caller = await current, role = workExecutorRoleOf(definition.action);
      if (role === "run.start" && (skills || handed.scheduled || handed.roles) && !used.start) {
        const install_id = await installOf(definition, "Round executor installation mismatch");
        if (used.start) throw new ActionError("actions.forbidden", "Executor already received this round", { text_key: "common.error.forbidden" });
        used.start = true;
        const named: ActionNamedSkills | undefined = skills && { install_id, action: exact(definition), from: "host", refs: skills };
        const context: ExecutorCaller = { ...caller, ...(named ? { named_skills: named } : {}),
          [delivery]: { install_id, role, capability_id: definition.capability_id, task: handed.roles?.start(),
            ...(handed.scheduled ? { scheduled: SCHEDULED_REQUEST } : {}) } };
        return bindActionClient(client, () => context).invoke(definition, input, control, transport);
      }
      if (role !== "run.control" || (input as { kind?: string })?.kind !== "steer") return bindActionClient(client, () => caller).invoke(definition, input, control, transport);
      if (!original || used.original || original.install_id !== ASSISTANT_INSTALL_ID || original.written_by !== "person"
        || (input as { key?: string }).key !== `send.${original.input_id}`) throw new ActionError("actions.forbidden", "Supplement original does not match this send", { text_key: "common.error.forbidden" });
      const install_id = await installOf(definition, "Supplement executor installation mismatch");
      if (used.original) throw new ActionError("actions.forbidden", "Supplement original does not match this send", { text_key: "common.error.forbidden" });
      used.original = true;
      const stamp: HostOfferedOriginalInput = { ...original, use: "supplement", install_id, action: exact(definition) };
      const context: ExecutorCaller = { ...caller, original_input: stamp };
      if (handed.roles) {
        context[delivery] = { install_id, role, capability_id: definition.capability_id,
          supplement: { text: (input as { text: string }).text, roles: handed.roles.uses } };
      }
      return bindActionClient(client, () => context).invoke(definition, input, control, transport);
    },
  };
}
