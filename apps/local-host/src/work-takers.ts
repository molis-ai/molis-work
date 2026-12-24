import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { bindActionClient, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import type { DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import { homeAgentDefinitions } from "./agent-definitions/instructions.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import { startPartitionPeer } from "./partition-plugin-hosts.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { knownExecutors, WorkExecutor } from "./work-executor.js";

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
    const reference = await project(space), caller = await localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS);
    return { caller, client: (as: ActionCallContext = caller) => bindActionClient(localHost.actionClient(reference), () => as) };
  };
  const executor = async (space: string, plugin_id: string, check: () => void) => WorkExecutor.bind((await person(space)).client(), plugin_id, { beforeEffect: async () => check(), assert_authority_current: check });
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
    async standing(space, plugin_id) {
      const { caller, client } = await person(space), { provider: { roles, title, session_kind } } = await WorkExecutor.bind(client(), plugin_id), start = roles["run.start"];
      const reference = { capability_id: start.capability_id, provider_id: start.provider.provider_id };
      return { title, session_kind, version: JSON.stringify([plugin_id, start.provider.plugin_install_id ?? null]), stoppedByPerson: () => false,
        assertCurrent: () => { requireSynchronous(caller.assert_authority_current?.(reference, start.action.permissions), "The taker's check must be synchronous"); } };
    },
    open: async (space, { plugin_id, role_id, workspace_id }, { title, done_when }, check) => (await executor(space, plugin_id, check)).open(title, { role_id, done_when, ...(workspace_id ? { workspace_id } : {}) }),
    async start(space, { plugin_id, session_id }, { task, materials, resume_answer, original_input }, check) {
      const { caller, client } = await person(space), { provider: taker } = await WorkExecutor.bind(client(), plugin_id), { capability_id, provider } = taker.roles["run.start"];
      // Whose words the round opens with is the Host's to say, for this one call of this installation's.
      const as = original_input && provider.plugin_install_id ? { ...caller, original_input: { input_id: original_input.input_id, text: original_input.text, written_by: original_input.written_by, occurred_at: original_input.occurred_at,
        install_id: provider.plugin_install_id, action: { capability_id, provider_id: provider.provider_id } } } : caller;
      const [only] = materials ?? [], brought = materials && materials.length > 1 ? materials : only;
      return { run_id: await new WorkExecutor(client(as), taker, { beforeEffect: async () => check(), assert_authority_current: check }).start(session_id, { text: task }, [], resume_answer,
        brought && { material_id: "handed-over", title: only!.title, ...fencedMaterialText(brought) }) };
    },
    awake: (space, plugin_id) => outsidePluginAction(() => startPartitionPeer(homeDirectory, space, plugin_id)),
    read: async (space, { plugin_id, session_id }) => (await executor(space, plugin_id, () => {})).read(session_id, 1),
    control: async (space, { plugin_id, session_id }, run_id, control, check) => { await (await executor(space, plugin_id, check)).control(session_id, run_id, control); },
  };
}
