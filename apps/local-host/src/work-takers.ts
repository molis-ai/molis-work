import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { bindActionClient, requireSynchronous, type ActionCallContext, type WorkExecutorRole } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { currentPluginInvocation, outsidePluginAction, workBehind } from "@molis-ai/molis-work-plugin-runtime";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import { homeAgentDefinitions } from "./agent-definitions/instructions.js";
import { roundHanded } from "./assistant/assistant-action-policy.js";
import { assistantFailureWords, TO_CONTROL, WorkExecutor } from "@molis-ai/molis-work-service-assistant";
import { localOwnerContext } from "./local-web-actions.js";
import { startPartitionPeer } from "./partition-plugin-hosts.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { knownExecutors } from "./executor-offers.js";
import { sendsAhead } from "./sends-ahead.js";
import type { MolisWorkLocalHost } from "./project-host.js";

/** The Host as the takers of its projects are reached: the person's own entry, and which project a space is. */
export interface WorkTakerPorts {
  readonly localHost: HostPersonEntry & Pick<MolisWorkLocalHost, "inspectActionMetadata">;
  readonly homeDirectory: string;
  project(space: string): Promise<LocalHostProjectReference>;
}

/**
 * Who an Agent's hand-outs can go to (agent-host `dispatch/hand-over.ts`), over the six actions of the work-executor protocol: the second way,
 * beside the scene's own conversations, for a part to be opened, started, read and stopped. Every call is the person's, by a client bound
 * anew for it (S-51), and only the platform makes them, after the person's yes or under what they let for good (S-agent-handover).
 */
export function workTakers({ localHost, homeDirectory, project }: WorkTakerPorts): DispatchTakers {
  const person = async (space: string) => {
    // What the call going on here is for goes along: the conversation it opens there was opened for that (S-partition-wake-scope). A round is told by its own `start`.
    const behind = workBehind(currentPluginInvocation()?.caller), reference = await project(space);
    const caller: ActionCallContext = { ...await localOwnerContext(localHost, reference), ...behind };
    return { caller, client: (as: ActionCallContext = caller) => bindActionClient(localHost.actionClient(reference), () => as) };
  };
  const awake = (space: string, plugin_id: string) => outsidePluginAction(() => startPartitionPeer(homeDirectory, space, plugin_id));
  /** That plugin found again, and up for the call: with the project closed it may be asleep. Why it cannot be had is said by looking for it. */
  const there = async <T>(space: string, plugin_id: string, ask: (executor: WorkExecutor, as: Awaited<ReturnType<typeof person>>) => Promise<T>, needs?: readonly WorkExecutorRole[]): Promise<T> => {
    const up = await awake(space, plugin_id).catch(() => undefined);
    try { const as = await person(space); return await ask(await WorkExecutor.bind(as.client(), plugin_id, undefined, needs), as); } finally { up?.release(); }
  };
  const during = (check: () => void) => ({ beforeEffect: async () => check(), assert_authority_current: check });
  return {
    async list(space, why) {
      const executors = await knownExecutors((await person(space)).client(), { homeDirectory, projectId: space }, why);
      // Each way in the plugin's own words for it; what its role is for, and whether it changes files or anything at all, as the plugin's Manifest declares it.
      const declared = homeAgentDefinitions(homeDirectory).roles().filter(role => !role.subagent);
      const wayOf = (plugin_id: string, role_id: string, title?: string) => {
        const role = declared.find(one => one.owner_id === plugin_id && one.role_id === role_id);
        return { role_id, title: title ?? role?.name ?? role_id, ...(role ? { purpose: role.purpose } : {}), ...(role?.changes_files ? { changes_files: true as const } : {}), ...(role?.execution === "read-only" ? { read_only: true as const } : {}) };
      };
      return executors.map(({ provider: { plugin_id, title }, state, problem }) => {
        const folders = state?.workspaces?.map(({ workspace_id, name }) => ({ workspace_id, name })) ?? [];
        // One that works in folders and has none now takes no work.
        const roles = state && (folders.length || !state.workspaces) ? state.modes.map(mode => ({ ...wayOf(plugin_id, mode.role_id, mode.title), mode: mode.id })) : [];
        const idle = why && !roles.length ? { roles: state?.modes.map(mode => wayOf(plugin_id, mode.role_id, mode.title)) ?? declared.filter(role => role.owner_id === plugin_id).map(role => wayOf(plugin_id, role.role_id)),
          problem: state ? readWorkbenchText("workbench.plugin-agent.error.workspace-required") : assistantFailureWords(problem) } : undefined;
        return { plugin_id, title, roles, folders, folder: state?.workspace_id ?? null, ...(idle ? { idle } : {}) };
      });
    },
    async sends(space, plugin_id, workspace_id) {
      const state = (await knownExecutors((await person(space)).client(), { homeDirectory, projectId: space })).find(one => one.provider.plugin_id === plugin_id)?.state;
      const folder = state?.workspaces?.find(one => one.workspace_id === (workspace_id ?? state.workspace_id));
      return folder && sendsAhead({ localHost, homeDirectory }, await project(space), plugin_id, folder.path);
    },
    standing: (space, plugin_id) => there(space, plugin_id, async ({ provider: { roles, title, session_kind } }, { caller }) => {
      const start = roles["run.start"], reference = actionReferenceOf(start);
      return { title, session_kind, version: JSON.stringify([plugin_id, start.provider.plugin_install_id ?? null]), stoppedByPerson: () => false,
        assertCurrent: () => { requireSynchronous(caller.assert_authority_current?.(reference, start.action.permissions), "The taker's check must be synchronous"); } };
    }),
    open: (space, { plugin_id, role_id, workspace_id }, { title, done_when }, check) => there(space, plugin_id, ({ provider }, { client }) =>
      new WorkExecutor(client(), provider, during(check)).open(title, { role_id, ...(done_when === undefined ? {} : { done_when }), ...(workspace_id ? { workspace_id } : {}) })),
    start: (space, { plugin_id, session_id }, { task, materials, resume_answer, original_input, caller_tells, pieces_of_work }, check) => there(space, plugin_id, async ({ provider: taker }, { caller: { pieces_of_work: _here, ...own }, client }) => {
      const { capability_id, provider } = taker.roles["run.start"];
      const caller: ActionCallContext = { ...own, ...(pieces_of_work?.length ? { pieces_of_work } : {}) };
      // Whose words the round opens with is the Host's to say, for this one call of this installation's.
      const as = original_input && provider.plugin_install_id ? { ...caller, original_input: { input_id: original_input.input_id, text: original_input.text, written_by: original_input.written_by, occurred_at: original_input.occurred_at,
        install_id: provider.plugin_install_id, action: { capability_id, provider_id: provider.provider_id } } } : caller;
      const handed = provider.plugin_install_id ? roundHanded(as, { capability_id, install_id: provider.plugin_install_id }, caller_tells ?? []) : as;
      const [only] = materials ?? [], brought = materials && materials.length > 1 ? materials : only;
      return { run_id: await new WorkExecutor(client(handed), taker, during(check)).start(session_id, { text: task }, [], resume_answer,
        brought && { material_id: "handed-over", title: only!.title, ...fencedMaterialText(brought) }) };
    }),
    read: (space, { plugin_id, session_id }) => there(space, plugin_id, executor => executor.read(session_id, 1), TO_CONTROL),
    control: (space, { plugin_id, session_id }, run_id, control, check) => there(space, plugin_id, async ({ provider }, { client }) => { await new WorkExecutor(client(), provider, during(check)).control(session_id, run_id, control); }, TO_CONTROL),
  };
}
