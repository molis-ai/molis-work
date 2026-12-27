import { ActionError, bindActionHandler, defineWorkExecutorActions, requireSynchronous, TAKEN_WORK_ACTION_PREFIX, type ActionDefinition, type ActionExecutionContext, type WorkExecutorActionOptions, type WorkExecutorRole } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginActionClient, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { takenWorkKind } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentHostCapabilities as agent, agentRunForOthers, planTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { platformClient, type PluginHostAnswers } from "@molis-ai/molis-work-plugin-runtime";
import { roleWorksInFolder, withDefaults } from "@molis-ai/molis-work-service-agent-host";
import { homeAgentDefinitions } from "./agent-definitions/instructions.js";
import type { AgentHostComposition } from "./agent-host-composition.js";

/** How many of the latest rounds a read brings when the caller names no window: as many as the Assistant shows. */
const READ_WINDOW = 6;

/** What each of the six is called and what it does, in the person's language. */
const WORDS = {
  state: ["common.takes-work.state.title", "common.takes-work.state.description"],
  "session.open": ["common.takes-work.session-open.title", "common.takes-work.session-open.description"],
  "session.read": ["common.takes-work.session-read.title", "common.takes-work.session-read.description"],
  "session.update": ["common.takes-work.session-update.title", "common.takes-work.session-update.description"],
  "run.start": ["common.takes-work.run-start.title", "common.takes-work.run-start.description"],
  "run.control": ["common.takes-work.run-control.title", "common.takes-work.run-control.description"],
} as const satisfies Record<WorkExecutorRole, readonly [title: string, description: string]>;

/**
 * The six actions of the work-executor protocol as the platform publishes them for a plugin, for the local person alone. What readies or starts
 * work asks for the plugin's `agent:run`. Reading a conversation and controlling a round of it ask for nothing: the person can always look at what
 * was done, and stop it, also once they took that permission away; what a control has a round do more is asked for in the scene (`controlOwn`).
 */
function takenWorkActions(plugin_id: string) {
  const role = (name: WorkExecutorRole, title: string, description: string, more?: Partial<WorkExecutorActionOptions>): WorkExecutorActionOptions =>
    ({ capability_id: TAKEN_WORK_ACTION_PREFIX + name, title, description, permissions: ["agent:run"], subject_kinds: [takenWorkKind(plugin_id)], ...more });
  const actions = defineWorkExecutorActions({
    state: role("state", "See how it takes work", "Read which roles take work, and the folders they can work in."),
    "session.open": role("session.open", "Open a conversation for work", "Open a conversation for work that is handed over, with its role, its folder and what counts as done. No model is called before the first turn."),
    "session.read": role("session.read", "Read the conversation of handed-over work", "Read where the whole conversation stands, its latest turns, and what waits for the person.", { permissions: [] }),
    "session.update": role("session.update", "Change the role of the next turn", "Choose the role the conversation's next turn works as."),
    "run.start": role("run.start", "Start a turn on handed-over work", "Start the next turn, as the conversation is set up. The Host checks permissions and asks for approval where that is needed.", { scheduling: "concurrent", execution: { cost: "metered" } }),
    "run.control": role("run.control", "Control a turn on handed-over work", "Answer a question, add or withdraw a supplement, pause, resume, or stop it so that it goes on by itself no more. Commands and subtasks still at work are stopped on their own.", { permissions: [] }),
  });
  const worded = <I, O>(name: WorkExecutorRole, definition: ActionDefinition<I, O>): ActionDefinition<I, O> => {
    const [title, description] = WORDS[name];
    return { ...definition, action: { ...definition.action, owner_only: true, title_text: { key: title }, description_text: { key: description } } };
  };
  return { state: worded("state", actions.state), open: worded("session.open", actions["session.open"]), read: worded("session.read", actions["session.read"]), update: worded("session.update", actions["session.update"]),
    start: worded("run.start", actions["run.start"]), control: worded("run.control", actions["run.control"]) };
}

const refusal = {
  role: () => new ActionError("actions.input_invalid", "No work is taken as that role", { text_key: "workbench.agent-host.error.role-unavailable" }),
  both: () => new ActionError("actions.input_invalid", "Name a mode or a role, not both", { text_key: "common.error.invalid" }),
  folder: () => new ActionError("actions.input_invalid", "The plugin does not work in that folder", { text_key: "workbench.agent-host.error.handout-folder" }),
  noFolder: () => new ActionError("actions.unavailable", "The project has no folder this role can work in", { text_key: "workbench.agent-host.error.service-folder" }),
  model: () => new ActionError("actions.model_required", "No model is ready for a round", { text_key: "common.error.model-required" }),
};

export interface PluginWorkAnswerPorts {
  readonly homeDirectory: string;
  readonly manifest: PluginManifest;
  readonly caller: HostPluginCaller;
  /** The installation's own client: what a plugin may do with its own rounds is asked as the plugin's own calls are. */
  readonly actions: () => Pick<PluginActionClient, "invoke"> | undefined;
  readonly agents: () => Pick<AgentHostComposition, "taking"> | undefined;
}

/**
 * The platform's answers to the work-executor protocol for a plugin that only declares that it takes work (`agent.conversation.takes_work`,
 * S-62). Its conversations, how they open and start and where they stand are the Agent Host's (`dispatch/plugin-scene.ts`); here are only the
 * protocol's words for them. Each runs in the plugin's own action scope, so its grants, its stop and who asked are those of any action of the plugin's.
 */
export function pluginWorkAnswers({ homeDirectory, manifest, caller, actions, agents }: PluginWorkAnswerPorts): PluginHostAnswers | undefined {
  const declared = manifest.agent && withDefaults(manifest.agent), takes = declared?.conversation.takes_work;
  if (!declared || !takes) return undefined;
  const six = takenWorkActions(manifest.plugin_uuid), roles = takes.role_ids.flatMap(id => declared.roles.find(role => role.role_id === id) ?? []);
  const first = roles.find(role => role.role_id === declared.conversation.role_id) ?? roles[0]!;
  const roleOf = (id: string) => { const role = roles.find(one => one.role_id === id); if (!role) throw refusal.role(); return role; };
  const own = () => { const client = actions(); if (!client) throw new ActionError("actions.unavailable", "Plugin action service is unavailable", { text_key: "common.error.unavailable" }); return client; };
  type Taking = Parameters<Parameters<AgentHostComposition["taking"]>[2]>[0];
  const taking = <T>(context: ActionExecutionContext, work: (at: Taking) => Promise<T>): Promise<T> => {
    const runtime = agents();
    if (!runtime) throw new ActionError("actions.unavailable", "No Agent runtime is served here", { text_key: "common.error.unavailable" });
    return runtime.taking(caller, { beforeEffect: () => context.beforeEffect(), assertCurrent: () => { context.signal?.throwIfAborted(); requireSynchronous(context.assert_authority_current?.()); } }, work);
  };
  const session = (session_id: string) => ({ runtime_id: "prologue", session_id });
  const definitions = Object.values(six) as ActionDefinition[];
  const handlers = [
    bindActionHandler(six.state, (_input, context) => taking(context, async ({ authority, folders, folder, ready }) => {
      if (!await ready()) throw refusal.model();
      const names = new Map(homeAgentDefinitions(homeDirectory).roles().filter(role => role.owner_id === manifest.plugin_uuid).map(({ role_id, name }) => [role_id, name]));
      // With no folder to work in, only the roles that need none take work; when that is none of them, there is no folder is what is said.
      const able = folders.length ? roles : roles.filter(role => !roleWorksInFolder(role)), offered = able.length ? able : roles, places = offered.some(roleWorksInFolder);
      // That the plugin does not declare what its roles need is said as that, not as a folder the project lacks.
      if (!able.length && authority.noFolderFor) throw authority.noFolderFor();
      return { modes: offered.map(({ role_id, name }) => ({ id: role_id, title: names.get(role_id) ?? name, role_id })), default_mode: (offered.includes(first) ? first : offered[0]!).role_id,
        ...(places ? { workspace_id: folder?.workspace_id ?? null, workspaces: folders.map(({ workspace_id, display_name, canonical_path }) => ({ workspace_id, name: display_name || canonical_path, path: canonical_path })) } : {}) };
    })),
    bindActionHandler(six.open, (input, context) => taking(context, async ({ conversations, authority, folders, folder }) => {
      if (input.mode !== undefined && input.role_id !== undefined) throw refusal.both();
      // Checked before the conversation exists, so a refusal leaves nothing behind, and nothing asked for is swapped for another.
      const role = roleOf(input.role_id ?? input.mode ?? first.role_id), place = input.workspace_id === undefined ? folder : folders.find(one => one.workspace_id === input.workspace_id);
      if (input.workspace_id !== undefined && !place) throw refusal.folder();
      if (!place && roleWorksInFolder(role)) throw authority.noFolderFor?.() ?? refusal.noFolder();
      const { id } = await conversations.open({ title: input.title, role_id: role.role_id, ...(place ? { directory: { canonical_path: place.canonical_path, realpath_verified: true } } : {}), ...(input.done_when === undefined ? {} : { done_when: input.done_when }) }, authority);
      return { session_id: id, runtime_session_id: id };
    })),
    bindActionHandler(six.read, (input, context) => taking(context, async ({ conversations, folders }) => {
      const of = await conversations.own(input.session_id), { state, role_id, directory } = await conversations.standing(of);
      const at = session(of.id), view = await own().invoke(agent.readSession, [at]);
      const runs = await Promise.all(view.runs.slice(-(input.window ?? READ_WINDOW)).map(run => own().invoke(agent.readRun, [at, run])));
      return { session_id: of.id, title: view.title, state, mode: role_id ?? null, runs: runs.map(agentRunForOthers), runtime_session_id: of.id, ...(view.queued_inputs ? { queued_inputs: view.queued_inputs } : {}),
        recovery: view.recovery ? { message: view.recovery.reason } : null, workspace_id: folders.find(one => one.canonical_path === directory)?.workspace_id ?? null };
    })),
    bindActionHandler(six.update, (input, context) => taking(context, async ({ conversations }) => {
      const { role_id } = roleOf(input.mode);
      await conversations.startsAs(await conversations.own(input.session_id), role_id);
      return { session_id: input.session_id, mode: role_id };
    })),
    bindActionHandler(six.start, (input, context) => taking(context, async ({ conversations, authority }) => {
      const { material, resume_answer, material_notice_offsets, skills } = input, { original_input } = authority;
      const { run_id } = await conversations.startOwn(await conversations.own(input.session_id), { task: input.task, ...(material_notice_offsets ? { material_notice_offsets } : {}), ...(skills?.length ? { skills } : {}),
        ...(original_input ? { original_input: { input_id: original_input.input_id, text: original_input.text, written_by: original_input.written_by, occurred_at: original_input.occurred_at } } : {}),
        ...(material ? { text_materials: [planTextMaterial({ ...material, told_once: true })] } : {}),
        // Only that answer is taken up: what else waits there is the person's.
        ...(resume_answer ? { resume_answer, queued: [resume_answer.queued_input_id], ...(original_input ? {} : { continued_from: { session_id: input.session_id, run_id: resume_answer.run_id } }) } : {}) }, { ...authority, caller_tells: authority.caller_tells ?? [] });
      return { run_id };
    })),
    bindActionHandler(six.control, (input, context) => taking(context, async ({ conversations, ...call }) => {
      const { session_id, ...given } = input, receipt = await conversations.controlOwn(await conversations.own(session_id), given, call);
      return { accepted: true, ...(receipt ? { receipt: { input_id: receipt.input_id, replayed: receipt.replayed, delivered: receipt.delivered } } : {}) };
    })),
  ];
  // What is refused here the platform refuses, in its own words: the plugin's door lets them through as they are.
  return { definitions, handlers: handlers.map(platformClient) };
}
