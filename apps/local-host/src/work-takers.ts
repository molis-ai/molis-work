import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { bindActionClient, requireSynchronous, type ActionCallContext, type WorkExecutorRole } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { currentPluginInvocation, outsidePluginAction, workBehind } from "@molis-ai/molis-work-plugin-runtime";
import type { DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import { homeAgentDefinitions } from "./agent-definitions/instructions.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import { startPartitionPeer } from "./partition-plugin-hosts.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { knownExecutors, TO_CONTROL, WorkExecutor } from "./work-executor.js";

/** The Host as the takers of its projects are reached: the person's own entry, and which project a space is. */
export interface WorkTakerPorts {
  readonly localHost: HostPersonEntry;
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
    const caller: ActionCallContext = { ...await localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS), ...behind };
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
    async list(space) {
      const executors = await knownExecutors((await person(space)).client(), { homeDirectory, projectId: space });
      // Each way in the plugin's own words for it, and what its role is for as the plugin's Manifest declares it.
      const purposes = new Map(homeAgentDefinitions(homeDirectory).roles().map(({ owner_id, role_id, purpose }) => [`${owner_id}/${role_id}`, { purpose }]));
      return executors.map(({ provider: { plugin_id, title }, state }) => {
        const folders = state?.workspaces?.map(({ workspace_id, name }) => ({ workspace_id, name })) ?? [];
        // One that works in folders and has none now takes no work.
        return { plugin_id, title, roles: state && (folders.length || !state.workspaces) ? state.modes.map(({ role_id, title }) => ({ role_id, title, ...purposes.get(`${plugin_id}/${role_id}`) })) : [], folders, folder: state?.workspace_id ?? null };
      });
    },
    standing: (space, plugin_id) => there(space, plugin_id, async ({ provider: { roles, title, session_kind } }, { caller }) => {
      const start = roles["run.start"], reference = { capability_id: start.capability_id, provider_id: start.provider.provider_id };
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
      const [only] = materials ?? [], brought = materials && materials.length > 1 ? materials : only;
      return { run_id: await new WorkExecutor(client(as), taker, during(check)).start(session_id, { text: task }, [], resume_answer,
        brought && { material_id: "handed-over", title: only!.title, ...fencedMaterialText(brought) }, caller_tells) };
    }),
    read: (space, { plugin_id, session_id }) => there(space, plugin_id, executor => executor.read(session_id, 1), TO_CONTROL),
    control: (space, { plugin_id, session_id }, run_id, control, check) => there(space, plugin_id, async ({ provider }, { client }) => { await new WorkExecutor(client(), provider, during(check)).control(session_id, run_id, control); }, TO_CONTROL),
  };
}
