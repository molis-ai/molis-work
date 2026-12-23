import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { ActionService, type CallSettled } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionCallContext, type ActionDefinition, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { gitActions, type WriterIntegrationResult } from "@molis-ai/molis-work-plugin-git";
import { goalPluginActions } from "@molis-ai/molis-work-plugin-goals/contract";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectDirectoryActions, projectSettingsCapabilities, type ProjectDirectories, type ProjectDirectory, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions, type KnowledgeReadRequest, type KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { characterRoleActions, type CharacterRoleResolution } from "@molis-ai/molis-work-contracts/modules/characters";
import { createProjectJudgments } from "../../apps/local-host/dist/judgment-uses.js";
import { typedActionClient } from "./typed-actions.js";

/**
 * Standalone owner fixtures explicitly share one Kernel, just as the application Host does. `settled` hears every call once it is over, as
 * the Host's call log (`logs/action-calls.jsonl`) does; only the call that makes the Kernel is heard.
 */
const services = new WeakMap<object, Map<string, ActionService>>();
/**
 * The Kernel stands in for the Host's permission service as it answers inside one space (113 P 0a PW-6): a plugin's call to another
 * provider passes unless the test has the person deny that action with `denyToPlugins` (PW-4).
 */
const denials = new WeakMap<ActionService, Set<string>>();
/** `permits` narrows the port further (it can only refuse more): a test's stand-in for what the Host's permission service answers. */
export function pluginActions(owner: object, project_id: string, settled?: CallSettled, permits?: (caller: ActionCallContext, definition: ActionDefinition) => boolean) {
  let projects = services.get(owner);
  if (!projects) { projects = new Map(); services.set(owner, projects); }
  let service = projects.get(project_id);
  if (!service) {
    const denied = new Set<string>();
    service = new ActionService(undefined, { pluginPermits: (caller, definition) => !denied.has(definition.capability_id) && (permits?.(caller, definition) ?? true), ...settled ? { settled } : {} });
    denials.set(service, denied);
    projects.set(project_id, service);
  }
  const client = typedActionClient(service);
  return { registry: service, client, judgments: createProjectJudgments({ actions: client }), project_id };
}

/** The person denies plugins this action in the fixture's space (113 P 0a PW-4): the next plugin call to it is refused before it runs. */
export function denyToPlugins(actions: ReturnType<typeof pluginActions>, capability_id: string): void { denials.get(actions.registry)?.add(capability_id); }

/**
 * The project's knowledge as `knowledge.read` answers it, for a plugin test without the knowledge service (whose reads, refusals
 * and receipts are tested in tests/knowledge-*.test.ts). `read` gives a piece's title and text, or null for one that is not there.
 */
export function fakeKnowledgeReader(actions: ReturnType<typeof pluginActions>, read: (subject: ActionSubject) => { title: string; text: string; revision: string } | null) {
  if (readers.has(actions.registry)) return actions;
  readers.add(actions.registry);
  actions.registry.registerProvider({ provider: { provider_id: KNOWLEDGE_PROVIDER_ID, title: "项目资料", kind: "system" }, definitions: [knowledgeActions.read],
    handlers: [{ ...knowledgeActions.read, handle: (_caller, input) => {
      const asked = input as KnowledgeReadRequest, subject = typeof asked.subject === "string" ? null : asked.subject, piece = subject ? read(subject) : null;
      if (!subject || !piece) throw new ActionError("knowledge.unreadable", "Material is unreadable", { text_key: "workbench.knowledge.error.unreadable" });
      const text = piece.text.slice(0, asked.max_chars ?? 6_000);
      return { subject, ref: null, revision: piece.revision, title: piece.title, layer: "original", text, start: 0, end: text.length, start_line: 1, end_line: 1, total_lines: 1,
        remaining: piece.text.length - text.length, owner_truncated: false, round_chars_left: null } satisfies KnowledgeReadResponse;
    } }] });
  return actions;
}
const readers = new WeakSet<object>();

/**
 * Goals' public directory as `goals.list` answers it, for a plugin test without the Goals plugin (the real one is tested with the
 * Goals suites). `titles` maps a Goal id to its title; the answer lists them in that order, `pageSize` to a page.
 * This read-only stand-in offers none of `goals.attach.*`, so it claims no 「挂到…」 relation (RAC-634-MIG-02).
 */
export function fakeGoalDirectory<T extends { registry: Pick<ActionService, "registerProvider"> }>(actions: T, titles: () => Readonly<Record<string, string>>, pageSize = 100, seen?: ActionCallContext[]) {
  if (directories.has(actions.registry)) return actions;
  const list = goalPluginActions.list;
  actions.registry.registerProvider({ provider: { provider_id: "goals-fixture", title: "目标", kind: "system" }, definitions: [list],
    handlers: [{ ...list, handle: (caller, input) => {
      seen?.push(caller);
      const asked = input as { after_cursor?: string; limit?: number }, rows = Object.entries(titles()), start = asked.after_cursor ? Number(asked.after_cursor) : 0;
      const size = Math.min(asked.limit ?? pageSize, pageSize), page = rows.slice(start, start + size);
      return { goals: page.map(([goal_id, title]) => ({ goal_id, title, work_status: "open", completion_effect: false, can_record: true, next_hint: "",
        pending_decision_count: 0, blocking_concern_count: 0, updated_at: "2026-09-19T14:00:00Z" })), next_cursor: start + size < rows.length ? String(start + size) : null, observed_event_cursor: 0 };
    } }] });
  directories.add(actions.registry);
  return actions;
}
const directories = new WeakSet<object>();

/**
 * The parallel writers' Host side as its four plugin-only actions answer it (PG-035), for a Coding test without the Host's Git
 * reviews (the real ones are tested in tests/security-invariants-review-kinds.test.ts and tests/writer-integration-host.test.ts).
 * `answer` gives what an action returns for its input, which must fit the action's output schema; `seen` records every call.
 */
export function fakeWriterActions(actions: ReturnType<typeof pluginActions>, answer: (definition: ActionDefinition, input: unknown) => unknown, seen?: Array<[string, unknown]>) {
  if (writers.has(actions.registry)) return actions;
  writers.add(actions.registry);
  const definitions: ActionDefinition[] = [gitActions.writersList, gitActions.writersPrepare, gitActions.integrationRead, gitActions.integrationPrepare];
  actions.registry.registerProvider({ provider: { provider_id: "writers-fixture", title: "并行写入", kind: "system" }, definitions,
    handlers: definitions.map(definition => ({ ...definition, handle: (_caller: ActionCallContext, input: unknown) => { seen?.push([definition.capability_id, input]); return answer(definition, input); } })) });
  for (const definition of definitions) fixturePresent(actions.registry).add(definition.capability_id);
  return actions;
}
const writers = new WeakSet<object>();

/**
 * Git's `git.writers.integration.results@1` as a Coding test's own list answers it (batch 109-2: a reviewed integration is Git's
 * operation, and Coding reads what became of it here, never in a round's reviews). The real action is tested in
 * tests/writer-integration-host.test.ts; `answer` gives the results, which must fit the action's output schema.
 */
export function fakeIntegrationResults(actions: ReturnType<typeof pluginActions>, answer: () => readonly WriterIntegrationResult[] | Promise<readonly WriterIntegrationResult[]>) {
  if (integrationResults.has(actions.registry)) return actions;
  integrationResults.add(actions.registry);
  actions.registry.registerProvider({ provider: { provider_id: "integration-results-fixture", title: "成果整合", kind: "system" }, definitions: [gitActions.integrationResults],
    handlers: [{ ...gitActions.integrationResults, handle: async () => structuredClone(await answer()) }] });
  // Coding asks whether Git answers before it reads (`gitAnswers`), so the Host port `fakeProjectSettings` returns reports this one present too.
  fixturePresent(actions.registry).add(gitActions.integrationResults.capability_id);
  return actions;
}
const integrationResults = new WeakSet<object>();
/** Actions a fixture in this file serves beyond the project settings reads, per project registry: the dependency check reports them present. */
const presentByRegistry = new WeakMap<object, Set<string>>();
const fixturePresent = (registry: object): Set<string> => { let present = presentByRegistry.get(registry); if (!present) presentByRegistry.set(registry, present = new Set()); return present; };

/**
 * The agent Host's plugin-only actions answered by a Coding test's own fake of the agent Host, so one table answers every one of
 * them (the real handlers are tested in tests/agent-host-actions.test.ts). `answer` gives what an action returns for its input; actions the test serves itself are `served`.
 */
export function fakeAgentHostActions(actions: ReturnType<typeof pluginActions>, answer: (definition: ActionDefinition, input: unknown, options: { signal?: AbortSignal }) => unknown,
  served: readonly ActionDefinition[] = []) {
  if (agentHosts.has(actions.registry)) return actions;
  agentHosts.add(actions.registry);
  const definitions = (Object.values(agentHostCapabilities) as unknown[])
    .filter((definition): definition is ActionDefinition => typeof definition === "object" && definition !== null && "action" in definition && definition.action !== undefined)
    .filter(definition => !served.some(own => own.capability_id === definition.capability_id));
  actions.registry.registerProvider({ provider: { provider_id: "agent-host-fixture", title: "Agent 宿主", kind: "system" }, definitions,
    handlers: definitions.map(definition => ({ ...definition, handle: async (caller: ActionCallContext, input: unknown) => completeView(definition, await answer(definition, input, { signal: caller.signal })) })) });
  return actions;
}
const agentHosts = new WeakSet<object>();

/** A test's own table of answers: one fake that stands in for the agent Host and the project settings a plugin reads. */
export type FakeHostTable = { invoke(definition: ActionDefinition, input: never, options?: { signal?: AbortSignal }): Promise<unknown> };

/**
 * A Coding test's host whose own table (`agentHost`) answers the agent Host's actions and the project's folder settings
 * (`fakeProjectSettings`). The first host made for a project's actions is the one that answers; `served` are the test's own
 * agent actions, `settings` the project settings reads its table answers. The returned host has the folder ports instead of the table.
 */
export function withFakeAgentHost<H extends { actions: ReturnType<typeof pluginActions>; agentHost: FakeHostTable }>(host: H, served: readonly ActionDefinition[] = [],
  settings: readonly ActionDefinition[] = PROJECT_FOLDER_READS): Omit<H, "agentHost"> & ProjectFolderPorts & { membersWithoutCatalog: "every shipped plugin" } {
  const { agentHost, ...rest } = host;
  fakeAgentHostActions(host.actions, (definition, input, options) => agentHost.invoke(definition, input as never, options), served);
  withoutRoles(host.actions);
  // A platform this fixture starts has no Host and so no catalog: every shipped plugin is a member (ProjectPluginPorts.membersWithoutCatalog).
  return { ...rest, ...fakeProjectSettings(host.actions, definition => agentHost.invoke(definition, [] as never), settings), membersWithoutCatalog: "every shipped plugin" };
}

/**
 * A project where the person has added no roles, for a plugin test without Characters (the Host registers Characters in every project,
 * project-host.ts; its own refusals are tested in tests/characters-*.test.ts): a new task gets no role, so the Assistant runs as itself.
 * A test that registers the real Characters provider says so with `servesRoles` first, and this stand-in stays out of its project.
 */
export function withoutRoles(actions: { registry: Pick<ActionService, "registerProvider"> }): void {
  if (rolesServed.has(actions.registry)) return;
  rolesServed.add(actions.registry);
  const none: CharacterRoleResolution = { effective: { kind: "assistant", source: "assistant" }, selection: { kind: "assistant" } };
  actions.registry.registerProvider({ provider: { provider_id: "characters-fixture", title: "角色", kind: "system" }, definitions: [characterRoleActions.resolve],
    handlers: [{ ...characterRoleActions.resolve, handle: () => structuredClone(none) }] });
}
/** Marks a project's actions as serving the real Characters provider, so `withFakeAgentHost` adds no stand-in for its roles. */
export function servesRoles(actions: { registry: object }): void { rolesServed.add(actions.registry); }
const rolesServed = new WeakSet<object>();

/**
 * The read that says which folders a plugin may work in: the project's inputs and its one output (`projects.directories.get@1`).
 * Where Files and Git browse is the page's own state, not a project setting, so there is no read for it (specs/shared-sources-and-surfaces §3).
 */
export const PROJECT_FOLDER_READS: readonly ActionDefinition[] = [projectDirectoryActions.get];
/** The folder reads and the Agent runtime the project picked, for a test whose table also answers which runtime Coding starts on. */
export const PROJECT_SETTINGS_READS: readonly ActionDefinition[] = [...PROJECT_FOLDER_READS, projectSettingsCapabilities.runtime];
export type ProjectFolderPorts = { dependencyCheck(reference: { capability_id: string }): { available: true } | { available: false; code: string; reason: string } };

/**
 * The project settings reads a plugin consumes, for a test without the project settings service (the real handlers are tested
 * in tests/host-action-registration.test.ts and tests/action-project-materials.test.ts): `answer` gives what an action returns to its
 * caller. For `projects.directories.get@1` it may give the folders alone, the first the output and the rest inputs (`projectDirectories`),
 * or the whole answer; each folder comes back complete (its name defaults to its id, its state `ok`), as the action's output contract
 * requires. The first call for a project's actions is the one that answers. Returns the Host port that goes with it: a dependency check
 * that reports only these reads as present.
 */
export function fakeProjectSettings(actions: ReturnType<typeof pluginActions>, answer: (definition: ActionDefinition, caller: ActionCallContext) => unknown, settings: readonly ActionDefinition[] = PROJECT_FOLDER_READS): ProjectFolderPorts {
  const complete = (definition: ActionDefinition, value: unknown): unknown => definition.capability_id !== projectDirectoryActions.get.capability_id ? value
    : Array.isArray(value) ? projectDirectories(actions.project_id, value)
    : isRecord(value) && Array.isArray(value.directories) ? { project_id: actions.project_id, source_links: [], instructions: { off: false, trusted: false }, revision: "directories-1", ...value, directories: (value.directories as FolderRow[]).map(directory) } : value;
  if (!settingsServed.has(actions.registry)) {
    settingsServed.add(actions.registry);
    actions.registry.registerProvider({ provider: { provider_id: "project-settings-fixture", title: "项目设置", kind: "system" }, definitions: [...settings],
      handlers: settings.map(definition => ({ ...definition, handle: async (caller: ActionCallContext) => complete(definition, await answer(definition, caller)) })) });
  }
  const present = new Set(settings.map(definition => definition.capability_id));
  return {
    dependencyCheck: reference => present.has(reference.capability_id) || presentByRegistry.get(actions.registry)?.has(reference.capability_id) ? { available: true } : { available: false, code: "fixture.missing", reason: "The fixture serves only the project settings reads" },
  };
}
const settingsServed = new WeakSet<object>();
type FolderRow = Pick<ProjectWorkspaceRef, "workspace_id" | "canonical_path"> & Partial<ProjectDirectory>;
const directory = (folder: FolderRow): ProjectDirectory => ({ realpath_verified: true, display_name: folder.workspace_id, access: "read", default: false, state: "ok", ...folder });
/** A project's folders as `projects.directories.get@1` answers them: the first is the default directory, the others read-only, unless a row says. */
export function projectDirectories(project_id: string, rows: readonly FolderRow[]): ProjectDirectories {
  return { project_id, directories: rows.map((row, i) => directory({ access: i === 0 ? "read_write" : "read", default: i === 0, ...row })), source_links: [], instructions: { off: false, trusted: false }, revision: "directories-1" };
}

/*
 * A fake names only what its test reads; the rest of a session's or round's view takes neutral values here, so the answer
 * still fits the action's output contract (whose top level is listed in full, R8 batches 3 and 4) without every fake spelling it out.
 */
// The frozen start and the usage are typed below the top level too (BL-470), so they take neutral values field by field.
const FROZEN = { role_id: "role", execution: "read-only", model_id: "model", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null };
const USAGE = { tokens: { input: 0, output: 0 } };
const RUN_VIEW = { ref: { session_id: "session", run_id: "run" }, phase: "completed", frozen: FROZEN, turns: [], activity: [], usage: USAGE, awaiting_input: [], started_at: "2026-01-01T00:00:00.000Z", ended_at: null };
const SESSION_VIEW = { owner: { project_id: "project", plugin_id: "plugin", install_id: "install" }, session: { session_id: "session", runtime_id: "runtime" }, title: "", runs: [], latest_run: null };
const RUNTIME = { display_name: "", provider_version: "", capabilities: {} };
const MCP_SERVER = { id: "server", version: 0, label: "", enabled: true, transport: "http", connect_timeout_ms: 1000, idle_timeout_ms: 1000, credential: "none", health: "disconnected", tools: [], resources: [] };
const runView = (value: unknown) => isRecord(value)
  ? { ...RUN_VIEW, ...value, frozen: { ...FROZEN, ...(isRecord(value.frozen) ? value.frozen : {}) }, usage: { ...USAGE, ...(isRecord(value.usage) ? value.usage : {}) } } : value;
const filled = (base: object) => (value: unknown) => isRecord(value) ? { ...base, ...value } : value;
const eachFilled = (base: object) => (value: unknown) => Array.isArray(value) ? value.map(filled(base)) : value;
function completeView(definition: ActionDefinition, value: unknown): unknown {
  switch (definition.capability_id) {
    case agentHostCapabilities.readRun.capability_id: return runView(value);
    case agentHostCapabilities.waitRun.capability_id: return isRecord(value) ? { ...value, view: runView(value.view) } : value;
    case agentHostCapabilities.readSession.capability_id:
      return isRecord(value) ? { ...SESSION_VIEW, ...value, latest_run: value.latest_run ? runView(value.latest_run) : null } : value;
    case agentHostCapabilities.startRun.capability_id: return isRecord(value) ? { ...value, frozen: { ...FROZEN, ...(isRecord(value.frozen) ? value.frozen : {}) } } : value;
    case agentHostCapabilities.readRunReviews.capability_id: return Array.isArray(value) ? value.map(entry => isRecord(entry) ? { receipt: null, ...entry } : entry) : value;
    case agentHostCapabilities.listSubagents.capability_id:
      return Array.isArray(value) ? value.map(child => isRecord(child) ? { role_id: "", execution: "read-only", task: "", state: "running", result: null, workspace_path: null, parent_run: RUN_VIEW.ref, ...child } : child) : value;
    case agentHostCapabilities.listRuntimes.capability_id: return eachFilled(RUNTIME)(value);
    case agentHostCapabilities.listMcp.capability_id: return eachFilled(MCP_SERVER)(value);
    case agentHostCapabilities.saveMcp.capability_id: return filled(MCP_SERVER)(value);
    default: return value;
  }
}
