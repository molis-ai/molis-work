import { PROJECT_GUIDANCE, projectGuidancePrompt, promptHash, replyLanguageLine, type ProjectGuidancePromptEntry } from "@molis-ai/molis-work-service-prompts";
import { agentErrors } from "./errors.js";
import { directoryReadOnly, type RunDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { assertChildRoleTools, childRoleToolsFit, helperTools, type ChildParent, agentTool, isAgentTool, narrower, runtimeCapabilitiesFor, worksInFolder } from "./tool-catalog.js";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import { ActionError, actionErrorFromAvailability, actionViewFor, exactBoundActionView, requireSynchronous, type ActionReference, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { COMPACTION, currentCharacterMatches } from "./run-prompts.js";
import { characterMatchesSelection, parseCharacterChoiceRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { type AgentPromptText, type AgentRoleDeclaration, type AgentRoleExecution, executionWithin, fitsRole, HELPER_ROLE_ID, hostToolWithin, isAgentHostTool, SUBAGENT_HOST_TOOLS, SUBMIT_RESULT_TOOL, orderPromptsByLayer, takesCharacters } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { PluginContextReader } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { AgentActionClient, AgentActionOffer, AgentFrozenCharacter, AgentFrozenRole, AgentFrozenSubagentRole, AgentMcpLibrary, AgentRunHandle, AgentRunView, AgentRuntimeAdapter, AgentRoundSkill, AgentSessionView, AgentSkillOwner, AgentStartRequest, AgentSubagentWorkspace, AgentWorkingDirectory, AgentStartExecution, AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import { declaredCompactionLine, effectiveCompactionAboveTokens } from "./adapters/prologue-frozen.js";
import { SUGGEST_HOST_TOOL } from "./adapters/prologue-action-tools.js";
import type { AgentHost, AgentRoundCalls, AgentStartAuthority } from "./index.js";
import { workOfRound } from "./dispatch/parts.js";
import { withinCharacter } from "./rounds/character-scope.js";
import { type AgentDeclaration, type AgentRole, completed, type Completed } from "./rounds/declaration.js";
import { roundLookups, roundMemory, type RoundLookups } from "./rounds/memory.js";
import { randomUUID } from "node:crypto";

/**
 * The stages of the Host's start check (AgentHost.start): each freezes one part of what a round may do from the Plugin's
 * own declarations, so the adapter receives exactly what it is allowed to run instead of resolving it itself.
 */

type FrozenRole = NonNullable<AgentStartRequest["role"]>;

/** The authority as the stages below read it: the Agent Host completed its declaration as it came in. */
export type StartAuthority = Completed<AgentStartAuthority>;

/** The Runtime capabilities a set of tools needs that this Runtime does not have; an empty list means it can carry them. */
export function missingRuntimeCapabilities(adapter: AgentRuntimeAdapter, tools: readonly string[]): string[] {
  return runtimeCapabilitiesFor(tools).filter(capability => adapter.descriptor.capabilities[capability] === "unsupported");
}

/**
 * The Host's read of a project's confirmed guidance, as the person on this machine reads it. A project that has stated none, or whose
 * read the Host refused, gives no entries, and its rounds start without a project layer.
 */
export type AgentProjectGuidance = (project_id: string) => Promise<readonly ProjectGuidancePromptEntry[]>;

/**
 * The project layer of a round: the confirmed entries inside the registered frame, rendered by the one renderer so its bytes are the
 * same in every round of the project. Its hash is the content's, naming the project document; the frame's use is charged with the
 * round's prompts. None when the project has stated none, which is different from stating an empty one.
 */
export function projectLayer(entries: readonly ProjectGuidancePromptEntry[]): AgentPromptText[] {
  if (!entries.length) return [];
  const body = projectGuidancePrompt(entries);
  return [{ owner_id: PROJECT_GUIDANCE.owner_id, prompt_id: PROJECT_GUIDANCE.prompt_id, hash: promptHash(body), layer: "project", body }];
}

/** The round's prompts once the Host resolved them: each body is the one in force. */
interface PromptAuthority extends Pick<StartAuthority, "manifest" | "reply_language"> {
  /** The project layer (`projectLayer`), read by the Agent Host itself for the round's project. */
  project_prompts?: readonly AgentPromptText[];
  prompts?: readonly AgentPromptText[];
  policies?: readonly AgentPromptText[];
  /** What an assignment is, for whoever carries one out (`ASSIGNMENT`): said to the helper beside the round's own base. */
  assignment?: AgentPromptText;
  follows?: ReadonlySet<string>;
}

/** A prompt the Agent sends on the side of its rounds (compaction). */
function declaredSidePrompt(authority: PromptAuthority, promptId: string | undefined): AgentPromptText | undefined {
  const prompt = promptId === undefined ? undefined : authority.prompts?.find(item => item.prompt_id === promptId);
  return prompt?.body.trim() ? { ...prompt } : undefined;
}

/**
 * The prompt bodies this role runs with, layer by layer.
 *
 * A role that names its prompts gets exactly those. A role that names none
 * falls back to every declared prompt, which is right only when all of them are
 * shared — an earlier version did that unconditionally, so a read-only role was
 * handed the writer's prompt.
 *
 * The project layer is appended from what the **Host** supplies, not from the
 * Plugin package: a project's conventions belong to the project, and a Plugin
 * that could ship them would be speaking for every project it is installed in.
 * Layers are then ordered base → role → project, stably, so the order inside a
 * layer stays the one the role meant.
 *
 * The reply language, when the Host gives one, comes after all of them: it is the
 * Host's word about this round, in no layer a package or a project can reorder.
 * It is marked `round_tail`, so the runtime sends it at the end of the round's
 * dynamic system part and the cached instructions stay the same whatever the
 * language (decision 92 ⑤).
 *
 * The task is not here. It travels as its own argument, because it is what the
 * user typed this time and nothing in a package may stand in for it.
 */
export function composeRolePrompts(
  role: AgentRoleDeclaration,
  authority: PromptAuthority,
): AgentFrozenRole["prompts"] {
  const available = authority.prompts ?? [];
  const named = role.prompts;
  const own = named === undefined
    ? available.filter((prompt) => prompt.prompt_id !== authority.manifest.conversation.full.prompt_id)
    : named.flatMap((promptId) => {
      const found = available.find((prompt) => prompt.prompt_id === promptId);
      return found === undefined ? [] : [found];
    });
  const project = (authority.project_prompts ?? []).map((prompt) => ({
    ...prompt,
    // What arrives on the project channel is the project layer (`projectLayer` is its one source).
    layer: "project" as const,
  }));
  // Last, after the layers: whatever language the texts before it are written in, this is what the reply follows.
  const prompts: AgentFrozenRole["prompts"] = orderPromptsByLayer([...own, ...authority.policies ?? [], ...project]).map(prompt => ({
    ...prompt, position: prompt.layer === "project" || prompt.layer === "task" ? "after_character" : undefined,
  }));
  // As for direct calls with a shared prelude, the selected role's last declaration decides, never a shared rule.
  const response = own.at(-1);
  if (authority.reply_language && (!response || !authority.follows || authority.follows.has(response.prompt_id))) {
    const body = replyLanguageLine(authority.reply_language.name);
    prompts.push({ prompt_id: "reply-language", body, hash: promptHash(body), position: "round_tail" });
  }
  return prompts;
}

/**
 * Every tool a role and the child roles it dispatches name is one the Agent Host has (contract-design §5.2): checked where the role's
 * availability is, so an unknown name shows when the plugin is assembled, not when a round starts.
 */
export function assertKnownRoleTools(role: AgentRole, manifest: AgentDeclaration): void {
  const children = declaredChildren(manifest, role.role_id);
  if (role.host_tools.includes(SUBMIT_RESULT_TOOL) !== (role.result_schema?.type === "object")
    || children.some(child => child.host_tools?.includes(SUBMIT_RESULT_TOOL))) {
    throw agentErrors.role_tool_unknown(`Role ${role.role_id} must declare its result tool and schema together`, { key: "common.error.invalid" });
  }
  const unknown = [role, ...children].flatMap(item => item.host_tools ?? []).find(tool => !isAgentTool(tool));
  if (unknown !== undefined) throw agentErrors.role_tool_unknown(`Role ${role.role_id} declares unknown tool ${unknown}`, { key: "common.error.invalid" });
  // A role that only edits text runs no command: a command tool there would reach the person's review under a role that promised none.
  if (role.execution === "text-edit" && runtimeCapabilitiesFor(role.host_tools).includes("command")) {
    throw agentErrors.role_execution_exceeded(`Text-edit role ${role.role_id} cannot declare command tools`, { key: "common.error.invalid" });
  }
}

/** Whether a role has a tool that works in a folder, so a round of it may be given one. */
export function roleWorksInFolder(role: Pick<AgentRole, "host_tools">): boolean {
  return role.host_tools.some(worksInFolder);
}

/** Suggesting offers the person one of the round's own actions as a button: only a role that may change things may do it. */
export function assertMaySuggest(hostTools: readonly string[], execution: string | undefined): void {
  if (hostTools.includes(SUGGEST_HOST_TOOL) && execution !== "operate") {
    throw agentErrors.role_execution_exceeded("Read-only execution cannot suggest actions", { key: "workbench.agent-host.error.suggest-read-only" });
  }
}

/** A per-action round's client: discovering, checking and invoking only, each rechecking the Character it runs as. */
function frozenActionClient(source: AgentActionClient, validateCharacter: (() => void) | undefined): AgentActionClient {
  return {
    discover: async () => { validateCharacter?.(); return source.discover(); },
    ...(source.discoverOne ? {
      discoverOne: async (ref: ActionReference) => {
        validateCharacter?.();
        return source.discoverOne!(ref);
      },
    } : {}),
    ...(source.check ? { check: async (ref: ExactActionReference, input: unknown) => { validateCharacter?.(); return source.check!(ref, input); } } : {}),
    ...(source.skillHandles ? { skillHandles: true as const } : {}),
    ...(source.prepareReview ? { prepareReview: async (view: ActionView, input: unknown, automaticPolicy?: "reversible") => {
      validateCharacter?.(); const held = await source.prepareReview!(view, input, automaticPolicy);
      return { accountSelection: held.accountSelection, reviewedAccount: held.reviewedAccount,
        ...(held.resolveDelegation ? { resolveDelegation: held.resolveDelegation.bind(held) } : {}), beforeEffect: () => held.beforeEffect(),
        assertCurrent: () => { validateCharacter?.(); held.assertCurrent(); } };
    } } : {}),
    invoke: async (...args) => { validateCharacter?.(); return source.invoke(...args); },
    ...(source.includeSkills ? { includeSkills(named, categories) { validateCharacter?.(); source.includeSkills!(named, categories); } } : {}),
    ...(source.budgetSkills ? { budgetSkills: source.budgetSkills.bind(source) } : {}),
  };
}

/** One of the Host's own worktrees of the default directory, as the Host verified it when a round or session asked for one. */
export interface AgentHostWorktree { worktree_id: string; canonical_path: string }

/**
 * The Host's worktrees, read only when a request names a directory other than a read-write folder or hands children their own: reading
 * them runs Git, and most rounds work in a folder of the project.
 */
export async function worktreesFor(authority: AgentStartAuthority, directory: AgentWorkingDirectory | undefined, children = 0): Promise<readonly AgentHostWorktree[]> {
  const needed = children > 0 || directory !== undefined && !authority.authorizedDirectories.includes(directory.canonical_path);
  return needed && authority.worktrees ? authority.worktrees() : [];
}

/**
 * Where a round or a session may work (batch 113 D-10, SSC-15): a read-write folder of the project, or one of the Host's own worktrees of
 * its default directory. A folder the person set read-only is read, never run in; any other directory was never authorized.
 */
export function placeOf(directory: AgentWorkingDirectory | undefined, authority: AgentStartAuthority, worktrees: readonly AgentHostWorktree[]): RunDirectories["execution"] {
  if (directory?.realpath_verified) {
    if (authority.authorizedDirectories.includes(directory.canonical_path)) {
      const folder = authority.directories?.folders.find(item => item.canonical_path === directory.canonical_path);
      return { kind: "folder", workspace_id: folder?.workspace_id ?? authority.directories?.default.workspace_id ?? directory.canonical_path };
    }
    const tree = worktrees.find(item => item.canonical_path === directory.canonical_path);
    if (tree) return { kind: "worktree", worktree_id: tree.worktree_id };
    const readOnly = authority.directories?.folders.find(item => item.access === "read" && item.canonical_path === directory.canonical_path);
    if (readOnly) throw directoryReadOnly(readOnly.workspace_id);
  }
  throw agentErrors.directory_unauthorized("Directory is not authorized for this caller", { key: "workbench.agent-host.error.folder-unauthorized" });
}

/** Where the round works, frozen into its record from the folders the Host read for it; none for a round without a directory. */
export function runDirectoriesOf(authority: AgentStartAuthority, place: RunDirectories["execution"] | undefined): RunDirectories | undefined {
  const folders = authority.directories;
  return place && folders ? { ...(folders.review_each_change ? { review_each_change: true as const } : {}), directories_revision: folders.revision, default: folders.default.workspace_id,
    read_write: folders.folders.filter(item => item.access === "read_write").map(item => item.workspace_id),
    read: folders.folders.filter(item => item.access === "read").map(item => item.workspace_id), execution: place } : undefined;
}

/**
 * The role is declared and the Runtime carries what its tools need. A folder is the round's own choice: a round may be given one
 * (authorized now, `placeOf`) when its role has a tool that works in one, and none otherwise — the same session can start without a
 * folder and be given one in a later round.
 */
export function checkStartRole(adapter: AgentRuntimeAdapter, runtimeId: string, request: AgentStartRequest, authority: StartAuthority, worktrees: readonly AgentHostWorktree[] = []) {
  const role = authority.manifest.roles.find((item) => item.role_id === request.role_id);
  if (!role) {
    throw agentErrors.role_not_declared(`Undeclared role ${request.role_id}`, { key: "common.error.invalid" });
  }
  assertKnownRoleTools(role, authority.manifest);
  const missing = missingRuntimeCapabilities(adapter, role.host_tools);
  if (missing.length > 0) {
    throw agentErrors.capability_unavailable(`Runtime ${runtimeId} lacks ${missing.join(", ")} for role ${role.role_id}`, { key: "workbench.agent-host.error.role-unsupported" });
  }
  if (request.directory === undefined) return { role, place: undefined };
  if (!roleWorksInFolder(role)) throw agentErrors.role_execution_exceeded(`Role ${role.role_id} does not work in a folder`, { key: "workbench.agent-host.error.role-no-folder" });
  if (request.directory.read_only && request.directory.realpath_verified && authority.readFolder?.canonical_path === request.directory.canonical_path) {
    // The runtime enforces the directory's read-only posture on edits. A read root never admits a command role.
    if (role.host_tools.some(tool => worksInFolder(tool) && agentTool(tool)?.needs === "command"))
      throw directoryReadOnly(authority.readFolder.workspace_id);
    return { role, place: { kind: "folder" as const, workspace_id: authority.readFolder.workspace_id } };
  }
  return { role, place: placeOf(request.directory, authority, worktrees) };
}

/** The round is for the session it names, on this runtime, and the session is the requester's. */
export function checkStartSession(session: AgentSessionView, request: AgentStartRequest, runtimeId: string): void {
  if (request.session.runtime_id !== runtimeId || session.session.runtime_id !== runtimeId || session.session.session_id !== request.session.session_id
    || session.owner.project_id !== request.project_id || session.owner.plugin_id !== request.plugin_id || session.owner.install_id !== request.install_id
    || session.owner.actor_id !== request.actor_id) {
    throw agentErrors.session_unknown("Run owner differs from the session", { key: "common.error.invalid" });
  }
}

/**
 * The Character the round runs as, at the exact version the person picked and resolved by the Host, with the built-in tools it leaves the
 * round and how far the round then acts (never more or further than the role). Only the Run's selected imported Skills travel with it.
 */
export function selectStartCharacter(role: AgentRole, request: AgentStartRequest, authority: StartAuthority) {
  let character: AgentFrozenCharacter | undefined;
  // What another round handed to this conversation is done with no tool that round did not have.
  const { within } = authority;
  let hostTools = role.host_tools.filter(tool => !within || within.host_tools.includes(tool)), execution = within ? narrower(role.execution, within.execution) : role.execution;
  const choice = request.character;
  if (choice !== undefined && choice !== null && choice.kind !== "assistant") {
    // The person may replace a role with one of theirs unless the plugin keeps it; a role an Agent named for a part of its work is the Host's to give.
    if (!within && !takesCharacters(role.role_id, authority.manifest.conversation) || !authority.resolveCharacter || !authority.readCharacter) {
      throw agentErrors.capability_unavailable("Caller or execution mode does not support character selection", { key: "workbench.agent-host.error.character-unsupported" });
    }
    if (!parseCharacterChoiceRef(choice)) throw agentErrors.capability_unavailable("Invalid character selection", { key: "common.error.invalid" });
    character = structuredClone(authority.resolveCharacter(choice, request.actor_id));
    if (!characterMatchesSelection(character.ref, choice)
      || character.owner_actor_id !== request.actor_id || (character.ref.kind === "personal" ? character.project_id !== null : character.project_id !== request.project_id)) {
      throw agentErrors.capability_unavailable("Character source does not match the project, owner or selection", { key: "common.error.invalid" });
    }
    if (character.execution) execution = narrower(character.execution, execution);
    if (character.host_tools !== null) {
      if (!within && !fitsRole({ kind: character.ref.kind, host_tools: character.host_tools }, hostTools)) throw agentErrors.role_execution_exceeded("Character tools exceed this execution mode", { key: "workbench.agent-host.error.character-tools" });
      const chosen = character.host_tools, form = (tool: string) => tool === SUBMIT_RESULT_TOOL && character!.ref.kind === "plugin";
      // Handing in the result is the mode's own form, which no plugin's role may name (`pack` refuses it): it is there whichever of those was chosen.
      hostTools = hostTools.filter(tool => chosen.includes(tool) || form(tool));
    }
  }
  if (character && request.character_skill_ids !== undefined) {
    const ids = request.character_skill_ids;
    if (!Array.isArray(ids)) throw agentErrors.capability_unavailable("Selected skill is not in the character snapshot", { key: "workbench.agent-host.error.character-skill-missing" });
    const selected = new Set(ids), snapshot = character.import_snapshot;
    const skills = snapshot?.skills.filter(skill => selected.has(skill.id)) ?? [];
    if (selected.size !== ids.length || skills.length !== ids.length) throw agentErrors.capability_unavailable("Selected skill is not in the character snapshot", { key: "workbench.agent-host.error.character-skill-missing" });
    // Keep only selected skill bodies in this Run's immutable record.
    if (snapshot) snapshot.skills = skills;
  }
  return { character, execution, hostTools: execution === role.execution ? hostTools : hostTools.filter(tool => isAgentHostTool(tool) && hostToolWithin(tool, execution)) };
}

/**
 * The authority checks the round runs under, each also checking the selected role still belongs to the caller and project: a member removed or an
 * original deleted stops the round where it is; a role turned off does not (it only stops new choices).
 */
export function startGuards(authority: AgentStartAuthority, character: AgentFrozenCharacter | undefined, request: AgentStartRequest) {
  const validateCharacter = character ? () => {
    let current: AgentFrozenCharacter;
    try { current = authority.readCharacter!(character.ref, request.actor_id); }
    catch { throw agentErrors.capability_unavailable("Pinned character no longer available", { key: "common.error.character-removed" }); }
    if (!currentCharacterMatches(character, current, request.project_id, request.actor_id)) {
      throw agentErrors.capability_unavailable("Character source differs from the frozen selection", { key: "workbench.agent-host.error.character-changed" });
    }
  } : undefined;
  const assertBeforeStart = () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authorization check must be synchronous"); validateCharacter?.(); };
  const beforeStart = async () => { await authority.beforeStart?.(); assertBeforeStart(); };
  const assertBeforeDispatch = (purpose?: "stop-record") => { requireSynchronous(authority.assertBeforeDispatch?.(purpose), "Final authorization check must be synchronous"); validateCharacter?.(); };
  const beforeDispatch = async () => {
    const fence = await authority.beforeDispatch?.();
    assertBeforeDispatch();
    return () => { requireSynchronous(fence?.(), "Final dispatch check must be synchronous"); assertBeforeDispatch(); };
  };
  return { validateCharacter, assertBeforeStart, beforeStart, beforeDispatch, assertBeforeDispatch };
}

/** Where the round's actions come from: the runtime must take action tools, and the Host must grant this plugin some. */
export interface ActionSource {
  adapter: AgentRuntimeAdapter;
  runtimeId: string;
  authority: AgentStartAuthority;
  execution: AgentRoleExecution;
  validateCharacter: (() => void) | undefined;
  round: Omit<AgentRoundCalls, "validate">;
}

type SupportedActionSource = ActionSource & { authority: Required<Pick<AgentStartAuthority, "actions">> };

function assertActionsSupported(source: ActionSource): asserts source is SupportedActionSource {
  if (!source.adapter.descriptor.supports_action_tools || !source.authority.actions) throw agentErrors.capability_unavailable("Runtime has no action service", { key: "common.error.invalid" });
}

/** The Host's grant for a source its caller has already checked with `assertActionsSupported`. */
async function grantedActions(source: SupportedActionSource): Promise<AgentActionClient> {
  return source.authority.actions(source.runtimeId, { ...source.round, validate: source.validateCharacter });
}

/**
 * The per-action tools the round picked, each found in the directory now, offered to the Agent, and within the role and Character.
 * `roleSkillReads` are the catalog reads the Host added for the role's Skills: they are not the Character's tool picks.
 */
export async function frozenActions(source: ActionSource, actionRefs: readonly ExactActionReference[], character: AgentFrozenCharacter | undefined,
  roleSkillReads: readonly ExactActionReference[] = []): Promise<FrozenRole["actions"]> {
  if (!actionRefs.length) return undefined;
  const { execution, validateCharacter } = source;
  assertActionsSupported(source);
  const key = (ref: { capability_id: string; provider_id: string }) => JSON.stringify([ref.capability_id, ref.provider_id]);
  if (character?.action_tools && actionRefs.some(ref => !roleSkillReads.includes(ref) && !character.action_tools!.some(allowed => key(allowed) === key(ref)))) {
    throw agentErrors.role_execution_exceeded("Selected action exceeds the character's tool scope", { key: "workbench.agent-host.error.character-scope" });
  }
  const client = frozenActionClient(await grantedActions(source), validateCharacter);
  const directory = client.discoverOne ? undefined : await client.discover();
  const tools: ActionView[] = [];
  for (const ref of actionRefs) {
    const view = directory ? actionViewFor(directory, ref) : await exactBoundActionView(client, ref);
    if (!view || !view.action.audiences.includes("agent")) throw agentErrors.capability_unavailable("Action or provider is unavailable to the agent", { key: "workbench.agent-host.error.action-unavailable" });
    if (!view.availability.available) {
      const availability = view.availability;
      if (availability.code === "actions.model_required") throw actionErrorFromAvailability(availability);
      throw agentErrors.capability_unavailable("Selected action is unavailable", {
        key: availability.text_key ?? "workbench.agent-host.error.action-unavailable", args: availability.text_args,
      });
    }
    if (execution !== "operate" && view.operation !== "query") throw agentErrors.role_execution_exceeded("Execution mode allows only queries", { key: "workbench.agent-host.error.query-only" });
    tools.push(structuredClone(view));
  }
  return { tools, client };
}

/**
 * The capability gateway, the round's other way to the actions in scope (D-23): found, read and changed at each call, never frozen here,
 * so installing, upgrading or switching an action off takes effect at once. Any role may use it, within its Character's actions; only one
 * that may operate requests changes.
 */
export async function frozenGateway(source: ActionSource, character: AgentFrozenCharacter | undefined, handsWork: boolean): Promise<FrozenRole["action_gateway"]> {
  const { validateCharacter } = source;
  assertActionsSupported(source);
  const granted = withinCharacter(await grantedActions(source), character);
  if (granted.bindRoundReport && source.execution !== "read-only") {
    throw agentErrors.role_execution_exceeded("Report action requires a read-only role", { key: "common.error.invalid" });
  }
  // A role the person chose may hold the round to less than its mode; what a mode of the caller's own may do, the caller says (a round that only reads and may suggest).
  const acts = source.execution === "operate" || !character;
  return { operate: source.execution === "operate",
    ...(granted.bindRoundReport ? { report: await granted.bindRoundReport() } : {}), client: {
    ...frozenActionClient(granted, validateCharacter),
    ...(granted.offer && acts ? { offer: (offer: AgentActionOffer, signal?: AbortSignal) => { validateCharacter?.(); return granted.offer!(offer, signal); } } : {}),
    // What the caller hands on itself is not held to that role. A role of the person's own that leaves the built-in tools out leaves this as it is.
    ...(granted.delegate && acts && (handsWork || character && character.ref.kind !== "plugin") ? { delegate: granted.delegate } : {}),
    ...(granted.deliver ? { deliver: granted.deliver } : {}),
    ...(granted.memory ? { memory: granted.memory } : {}), ...(granted.reader ? { reader: granted.reader } : {}),
    // Which changes may run without a confirmation stays the caller's call (a declared undo, the person's setting).
    ...(granted.direct ? { direct: (view: ActionView) => granted.direct!(view) } : {}),
  } };
}

/** The MCP tools and resource sources the round picked, validated by the caller's own library; a role that cannot act may use only trusted reads. */
export async function frozenMcp(request: AgentStartRequest, execution: AgentRoleExecution, character: AgentFrozenCharacter | undefined,
  hostTools: readonly string[], mcpLibrary: () => { library: AgentMcpLibrary; owner: AgentSkillOwner }) {
  let mcp = request.mcp_tools ?? [];
  if (!Array.isArray(mcp) || mcp.length > 100 || new Set(mcp.map(ref => JSON.stringify([ref.server, ref.tool]))).size !== mcp.length) throw agentErrors.capability_unavailable("Duplicate MCP tools or too many selected", { key: "workbench.agent-host.error.tools-selection", args: { limit: 100 } });
  if (mcp.length) {
    const { library, owner } = mcpLibrary();
    const validated = await library.validate(owner, mcp);
    // A role that may not change anything is given only the tools the person trusts to read (D-22);     // dispatch, so turning the trust off stops it there. Every call is still authorized when it runs.
    if (execution !== "operate" && validated.some(tool => !tool.trusted_read)) {
      throw agentErrors.role_execution_exceeded("Execution mode permits only trusted read-only MCP tools", { key: "workbench.agent-host.error.tools-mode" });
    }
    mcp = validated.map(({ server, tool, version, configuration_version, server_label }) => ({ server, tool, version, configuration_version, ...(server_label === undefined ? {} : { server_label }) }));
  }
  let sources = request.mcp_sources ?? [];
  if (!Array.isArray(sources) || sources.length > 100 || new Set(sources.map(ref=>ref.server)).size !== sources.length) throw agentErrors.capability_unavailable("Duplicate MCP sources or too many selected", { key: "workbench.agent-host.error.sources-selection", args: { limit: 100 } });
  if(sources.length) {
    if (character && !hostTools.includes("read-mcp-resource")) throw agentErrors.role_execution_exceeded("Character cannot read MCP resources", { key: "workbench.agent-host.error.sources-unavailable" });
    const {library,owner}=mcpLibrary();
    sources=await library.validateSources(owner,sources);
  }
  return { mcp, sources };
}

/** The platform's own words on what a summary keeps, with nothing of the plugin's added to them. */
const PLATFORM_SUMMARY: AgentPromptText = { owner_id: COMPACTION.owner_id, prompt_id: COMPACTION.prompt_id, hash: promptHash(COMPACTION.body), body: "" };

/** How the round's earlier part is summed up as its window fills: in the platform's words, and what the plugin adds to them when it declares a prompt. */
export function frozenCompaction(adapter: AgentRuntimeAdapter, authority: PromptAuthority): FrozenRole["compaction"] {
  if (adapter.descriptor.capabilities.compaction === "unsupported") return undefined;
  const { prompt_id, window_ratio, keep_ratio } = authority.manifest.conversation.full;
  const prompt = prompt_id === undefined ? PLATFORM_SUMMARY : declaredSidePrompt(authority, prompt_id);
  if (!prompt) throw agentErrors.capability_unavailable("Compaction declaration lacks a body", { key: "common.error.invalid" });
  return { prompt, window_ratio, ...(keep_ratio === undefined ? {} : { keep_ratio }) };
}

/**
 * Each writing child's own directory: one of the Host's worktrees, named by its own `worktree_id`, distinct and never the main workspace;
 * only for a declared read-only coordinator. A round recorded under another name for it is not read as one (it is refused, and started again).
 */
function childWorkspacesOf(adapter: AgentRuntimeAdapter, role: AgentRoleDeclaration, execution: AgentRoleExecution, request: AgentStartRequest,
  manifest: AgentDeclaration, worktrees: readonly AgentHostWorktree[]): AgentSubagentWorkspace[] | undefined {
  if (role.subagent_workspaces !== "required") {
    if (request.subagent_workspaces?.length) throw agentErrors.directory_unauthorized("Role does not declare isolated subtask directories", { key: "common.error.invalid" });
    return undefined;
  }
  if (execution !== "read-only" || !manifest.subagents?.parent_role_ids.includes(role.role_id)) throw agentErrors.role_execution_exceeded("Isolated directories require a declared read-only coordinator", { key: "common.error.invalid" });
  if (!adapter.subagents?.workspaces || !request.subagent_workspaces?.length) throw agentErrors.capability_unavailable("Each writing subtask needs an authorized directory", { key: "workbench.agent-host.error.subtask-folder-required" });
  // Children's own folders are worktrees of the round's main folder, kept apart from it: a round without one hands none out.
  if (!request.directory) throw agentErrors.directory_unauthorized("Isolated subtask directories require a main directory", { key: "workbench.agent-host.error.folder-required" });
  const ids = new Set<string>(), paths = new Set<string>();
  return request.subagent_workspaces.map(grant => {
    const path = grant.directory?.canonical_path;
    if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{0,63}$/.test(grant.worktree_id) || ids.has(grant.worktree_id)
      || !grant.directory?.realpath_verified || !worktrees.some(tree => tree.worktree_id === grant.worktree_id && tree.canonical_path === path)
      || path === request.directory?.canonical_path || paths.has(path)) throw agentErrors.directory_unauthorized("Subtask worktree is unrecognized, duplicated or the main workspace", { key: "workbench.agent-host.error.subtask-folder-invalid" });
    ids.add(grant.worktree_id); paths.add(path); return structuredClone(grant);
  });
}

/**
 * What a round that hands work out may hand it to: the platform's helper, which does one part of the round's own work with what the round
 * itself may use, and the child roles its Plugin declares beside it, each with no tool its parent does not hold (unless it writes in its
 * own directory). A parent whose children each need a directory of their own names the child, so it gets no helper. The round's tools
 * match: one that hands nothing out holds no tool to do it with. Both come from this one judgment; the adapters only repeat it as a check.
 */
export function frozenSubagents(adapter: AgentRuntimeAdapter, role: AgentRole, execution: AgentRoleExecution, request: AgentStartRequest,
  authority: PromptAuthority & Pick<AgentStartAuthority, "folder_for_round_only">, hostTools: readonly string[], worktrees: readonly AgentHostWorktree[] = []) {
  const childWorkspaces = childWorkspacesOf(adapter, role, execution, request, authority.manifest, worktrees);
  if (!hostTools.some(handsOut)) return { subagents: undefined, childWorkspaces, hostTools: [...hostTools] };
  if (!adapter.subagents || adapter.descriptor.capabilities.subagents === "unsupported") throw agentErrors.capability_unavailable("Runtime does not support subtasks", { key: "common.error.invalid" });
  const ownFolder = Boolean(childWorkspaces), folder = request.directory !== undefined;
  const parent = (held: readonly string[], reach = execution): ChildParent => ({ tools: held, execution: reach, folder });
  const base = (role.prompts ?? []).filter(id => authority.prompts?.some(p => p.prompt_id === id && p.layer === "base"));
  const subagents: AgentFrozenSubagentRole[] = declaredChildren(authority.manifest, role.role_id).flatMap(child => {
    const tools = child.host_tools ?? [], childExecution = child.execution ?? "read-only";
    // A Character only narrows what its round may do: a child that needs a tool the Character left out, or acts further than it, is not handed out this
    // round, and the round still runs. A child the role's own declaration cannot hold is the Plugin's mistake, and refused.
    if (!childRoleToolsFit(childExecution, tools, ownFolder, parent(hostTools)) && childRoleToolsFit(childExecution, tools, ownFolder, parent(role.host_tools, role.execution))) return [];
    assertChildRoleTools(childExecution, tools, ownFolder, parent(hostTools));
    if (missingRuntimeCapabilities(adapter, tools).length) throw agentErrors.capability_unavailable("Runtime cannot run the declared child role", { key: "common.error.invalid" });
    if (!authority.prompts?.some(prompt => prompt.prompt_id === child.role_id)) throw agentErrors.role_not_declared("Child role prompt is missing", { key: "common.error.invalid" });
    return [{ role_id: child.role_id, name: child.name, execution: childExecution, host_tools: [...tools], prompts: composeRolePrompts({ ...child, prompts: [...base, child.role_id] }, authority) }];
  });
  if (!ownFolder && authority.assignment) subagents.push({ role_id: HELPER_ROLE_ID, name: "Helper", execution, host_tools: helperTools({ ...parent(hostTools), folder: folder && !authority.folder_for_round_only }),
    prompts: composeRolePrompts({ role_id: HELPER_ROLE_ID, name: "Helper", prompts: [...base, authority.assignment.prompt_id] }, { ...authority, prompts: [...authority.prompts ?? [], authority.assignment], follows: undefined }) });
  return subagents.length ? { subagents, childWorkspaces, hostTools: [...hostTools] } : { subagents: undefined, childWorkspaces, hostTools: hostTools.filter(tool => !handsOut(tool)) };
}

export const handsOut = (tool: string) => (SUBAGENT_HOST_TOOLS as readonly string[]).includes(tool);

/** The child roles a Plugin declares for one of its roles. */
const declaredChildren = ({ subagents }: AgentDeclaration, role_id: string) =>
  subagents?.parent_role_ids.includes(role_id) ? subagents.roles.filter(child => !child.parent_role_ids || child.parent_role_ids.includes(role_id)) : [];

/** What the Host froze for the round, which the runtime's frozen record must repeat exactly. */
interface StartFrozen {
  request: AgentStartRequest;
  role: AgentRoleDeclaration;
  execution: AgentRoleExecution;
  memory?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory | null;
  actionRefs: readonly ExactActionReference[];
  gateway: unknown;
  character: AgentFrozenCharacter | undefined;
  characterSkillIds: string[] | undefined;
  childWorkspaces: AgentSubagentWorkspace[] | undefined;
  hostTools: readonly string[];
  mcp: unknown;
  sources: unknown;
  compaction: FrozenRole["compaction"];
  skills: readonly AgentRoundSkill[];
  replyLocale: UiLanguageTag | undefined;
}

function compactionMatches(
  actual: AgentRunHandle["frozen"]["compaction"],
  compaction: StartFrozen["compaction"],
  modelContext: AgentRunHandle["frozen"]["model_context"],
): boolean {
  if (!compaction) return actual === undefined;
  if (!actual || actual.prompt_id !== compaction.prompt.prompt_id || actual.hash !== compaction.prompt.hash
    || !Number.isSafeInteger(actual.above_tokens) || actual.above_tokens < 1) return false;
  if (!modelContext) return actual.above_tokens === effectiveCompactionAboveTokens(compaction, undefined);
  const window = modelContext.window_tokens;
  const line = Math.max(1, declaredCompactionLine(compaction, modelContext));
  const halfWindow = Math.floor(window / 2);
  // The reply's room depends on the person's limit for the model, which only the runtime's side knows: never more than half the window.
  const minAllowed = Math.max(1, Math.min(line, window - halfWindow));
  return actual.above_tokens >= minAllowed && actual.above_tokens <= line;
}

/**
 * The Runtime cannot widen what the Manifest froze. A mismatch is the adapter's fault, and the run does not continue on a
 * wider authority.
 */
export function widensFrozen(handle: AgentRunHandle, expected: StartFrozen): boolean {
  const { request, role, execution, actionRefs, gateway, character, characterSkillIds, childWorkspaces, hostTools, mcp, sources, compaction, skills, replyLocale } = expected;
  return JSON.stringify(handle.frozen.directory) !== JSON.stringify(request.directory)
    || hostTools.length === 0 && handle.frozen.host_tools.length !== 0
    || JSON.stringify(handle.frozen.action_tools ?? []) !== JSON.stringify(actionRefs)
    || Boolean(handle.frozen.action_gateway) !== Boolean(gateway)
    || JSON.stringify(handle.frozen.character) !== JSON.stringify(character)
    || JSON.stringify(handle.frozen.character_skill_ids) !== JSON.stringify(characterSkillIds)
    || JSON.stringify(handle.frozen.subagent_workspaces) !== JSON.stringify(childWorkspaces)
    || character !== undefined && JSON.stringify(handle.frozen.host_tools) !== JSON.stringify(hostTools)
    || JSON.stringify(handle.frozen.mcp_sources ?? []) !== JSON.stringify(sources)
    || JSON.stringify(handle.frozen.mcp_tools) !== JSON.stringify(mcp)
    || !compactionMatches(handle.frozen.compaction, compaction, handle.frozen.model_context)
    || handle.frozen.role_id !== role.role_id
    || handle.frozen.execution !== execution
    || handle.frozen.reply_locale !== replyLocale
    || JSON.stringify(handle.frozen.skills.map(skill => [skillSelectionKey(skill.ref), skill.origin, skill.named])) !== JSON.stringify(skills.map(skill => [skillSelectionKey(skill.ref), skill.origin, skill.named]));
}

/** Start, retry and recovery all bind to the installation and original parent session. */
export function sessionBinding(host: AgentHost, authority: AgentStartAuthority, { owner, session }: AgentSessionView, role: string) {
  const installation = authority.sessionInstallation, grants = host.workDelegations(session.runtime_id);
  if (authority.delegation || !installation || !grants) return { delegation: authority.delegation, childSlot: authority.childSlot };
  const delegation: NonNullable<AgentStartExecution["delegation"]> = {
    session_owner_id: owner.project_id, subject: { kind: "work", actor_id: owner.actor_id, project_id: owner.project_id,
      work: { owner_id: owner.plugin_id, id: session.session_id }, executor: { plugin_id: owner.plugin_id, install_id: owner.install_id,
        installation_generation: installation.generation, role_id: role } },
  };
  const offer = installation.childSlot;
  const childSlot = offer ? async (child: string) => offer(child, delegation.subject, await grants.permission(delegation.subject)) : undefined;
  return { delegation, childSlot };
}

/** A new grant can start new work, but never claim a result earned under a former one.
 * Only the SDK's triggering attempts count. Neither siblings nor the plugin supply the proof. */
export async function backgroundReturnGuard(adapter: AgentRuntimeAdapter, session: AgentSessionView,
  waitId: string, slot: AgentStartExecution["childSlot"]) {
  const stale = () => agentErrors.collaboration_unknown("Original subtask return is unavailable", { key: "workbench.prologue.error.subtask-changed" });
  const port = adapter.subagents, id = session.session.session_id;
  const view = (await adapter.collaboration?.read(session.owner.project_id, id, waitId))?.[0];
  const parts = view?.wait?.background_subtasks;
  if (!slot || !port?.assertCurrent || !port.admission || !parts?.length || view?.wait?.wait_id !== waitId
    || view.continuation?.state !== "eligible" && !view.continuation?.starting || !view.continuation!.auto || view.session_id !== id) throw stale();
  const checks = await Promise.all(parts.map(async ({ parent_run, child_run, subagent_id }) => {
    if (parent_run.session_id !== id) throw stale();
    const proof = await slot(child_run.session_id);
    if (proof.reservation !== await port.admission!(parent_run, child_run)) throw stale();
    return () => {
      proof.assertCurrent();
      port.assertCurrent!(parent_run, subagent_id, child_run);
    };
  }));
  const check = () => { for (const verify of checks) verify(); };
  check();
  // Only the wait owner's recorded attempt may supply the original assignment on a later dispatch.
  return { check, parts, origin: view.wait.run_id ? { session_id: id, run_id: view.wait.run_id } : undefined };
}

/** The rounds what this one waited for was for as well (`AgentCollaborationWait.for_rounds`): a round that goes on from that goes on for them all. */
export async function waitedWith(adapter: AgentRuntimeAdapter, { session, owner }: AgentSessionView, run_id: string | undefined): Promise<readonly (string | undefined)[]> {
  const [view] = await adapter.collaboration?.read(owner.project_id, session.session_id) ?? [];
  const rounds = [view, ...view?.waits ?? []].find(one => one?.wait?.run_id === run_id)?.wait?.for_rounds;
  return rounds?.length ? rounds : [run_id];
}

/** A child of an earlier round of a plugin's conversation goes on under what that round was given, its memory recipe included. `pieces_of_work`: whose work it does from here on, where that is not that round's. */
export function sessionSubagentExecution(host: AgentHost, authority: AgentStartAuthority, session: AgentSessionView,
  { ref, frozen, memory_scene, memory_spaces }: Pick<AgentRunView, "ref" | "frozen" | "memory_scene" | "memory_spaces">, pieces_of_work?: AgentRoundCalls["pieces_of_work"]): AgentStartExecution {
  // One another plugin took works by that plugin's own rules, as any conversation of it.
  const handouts = host.adapter(session.session.runtime_id).collaboration?.boards?.handouts, from = handouts?.session(session.session.session_id)?.handed_from, handed = from !== undefined && !from.taken_as;
  return {
    ...subagentExecution(authority, session.session.runtime_id, { ...frozen, handed, pieces_of_work: pieces_of_work ?? (handouts && workOfRound(handouts, ref)) ?? [] }, session.owner, undefined,
      memory_scene && memory_spaces ? { current_scene: memory_scene, spaces: [...memory_spaces] } : undefined,
      roundLookups(memory_spaces ? ids => authority.assertMemories?.({ session_id: session.session.session_id, spaces: memory_spaces, ...(frozen.character ? { character: { id: frozen.character.character_id, title: frozen.character.title } } : {}) }, ids) : undefined)),
    ...sessionBinding(host, authority, session, frozen.role_id),
    revocationSignal: authority.revocationSignal,
  };
}

/** Current Host authority, never the parent's Work-specific tool closures. `context`: the parent turn's, which a child started in it works on too. */
export function subagentExecution(given: AgentStartAuthority, runtimeId: string,
  parent: Pick<AgentFrozenStart, "role_id" | "execution" | "host_tools" | "character"> & { readonly handed?: boolean; readonly pieces_of_work?: AgentRoundCalls["pieces_of_work"] }, owner: { actor_id: string; project_id: string },
  context?: PluginContextReader, memory?: AgentRoundCalls["memory"], lookups?: RoundLookups): AgentStartExecution {
  const authority = completed(given), forWork = parent.pieces_of_work ? { pieces_of_work: parent.pieces_of_work } : {};
  const assertParent = () => {
    const role = authority.manifest.roles.find(one => one.role_id === parent.role_id);
    // What the round ran as, or the round that handed it out, may have held it to less than its role.
    if (!role || !executionWithin(parent.execution, role.execution) || parent.host_tools.some(tool => !role.host_tools.includes(tool))) {
      throw agentErrors.role_execution_exceeded("Parent role or tool permission is no longer available", { key: "workbench.agent-host.error.parent-unavailable" });
    }
    const character = parent.character;
    if (character) {
      // A role an Agent named for a part of its work is the Host's to give, whatever the plugin keeps for its own (`selectStartCharacter`).
      if (!given.within && !parent.handed && !takesCharacters(parent.role_id, authority.manifest.conversation) || !authority.readCharacter) {
        throw agentErrors.role_execution_exceeded("Original role is no longer available", { key: "workbench.agent-host.error.role-unavailable" });
      }
      const current = authority.readCharacter(character.ref, owner.actor_id);
      if (!currentCharacterMatches(character, current, owner.project_id, owner.actor_id)) {
        throw agentErrors.role_execution_exceeded("Original role is no longer available", { key: "workbench.agent-host.error.role-unavailable" });
      }
    }
  };
  const assertSubagent = (role: Pick<AgentFrozenSubagentRole, "role_id" | "execution" | "host_tools">) => {
    assertParent();
    // The helper holds nothing but what its parent held, and its parent still holds that and may hand out (`assertParent`).
    if (role.role_id === HELPER_ROLE_ID) {
      if (parent.host_tools.some(handsOut) && role.execution === parent.execution && role.host_tools.every(tool => tool === "context-remaining" || parent.host_tools.includes(tool))) return;
      throw agentErrors.role_execution_exceeded("Helper exceeds its parent's tools", { key: "workbench.agent-host.error.child-unavailable" });
    }
    const current = declaredChildren(authority.manifest, parent.role_id).find(one => one.role_id === role.role_id);
    if (!current || (current.execution ?? "read-only") !== role.execution || role.host_tools.some(tool => !current.host_tools?.includes(tool))) {
      throw agentErrors.role_execution_exceeded("Child role or tool permission is no longer available", { key: "workbench.agent-host.error.child-unavailable" });
    }
  };
  return {
    beforeStart: async () => { await authority.beforeStart?.(); assertParent(); },
    assertBeforeStart: () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authorization check must be synchronous"); assertParent(); },
    beforeDispatch: async () => { const fence = await authority.beforeDispatch?.(); assertParent(); return () => { requireSynchronous(fence?.(), "Final dispatch check must be synchronous"); assertParent(); }; },
    assertBeforeDispatch: () => { requireSynchronous(authority.assertBeforeDispatch?.()); lookups?.assertCurrent(); assertParent(); },
    trustsInstructions: async folder => authority.directories?.instructions_trusted === true
      && (folder === authority.directories.default.canonical_path || (await authority.worktrees?.() ?? []).some(tree => tree.canonical_path === folder)),
    assertSubagent,
    async subagentGateway(role, session) {
      assertSubagent(role);
      if (!["read-only", "operate"].includes(role.execution) || !authority.actions) {
        throw agentErrors.role_execution_exceeded("Child role or tool permission is no longer available", { key: "workbench.agent-host.error.child-unavailable" });
      }
      const granted = withinCharacter(await authority.actions(runtimeId, { session, skillRound: { consumer: "agent", named: structuredClone(authority.skillCatalog?.named ?? []), round: randomUUID() }, context, ...forWork }), parent.character);
      // The child has its own session context and may use ordinary authorized actions/reviews. The parent's delegation,
      // delivery and other memory tools are bound to its Work and cannot become a child's authority by object inheritance.
      // `budgetSkills` stays: the child's round gets its own text budget for Skills it picks (D-15), set by the adapter that binds it.
      const { discover, invoke, check, offer, direct, prepareReview, budgetSkills } = granted;
      // It looks up what is kept as its parent does and keeps nothing: the Assistant gives its own look-up, a plugin's is the memory action under
      // the parent's recipe. A child that goes on after that is gone, or with no round to answer for what it is shown, still has the tool, which then refuses.
      const tools = granted.memory ?? (authority.space && memory ? await roundMemory(withinCharacter(await authority.actions(runtimeId, { session, memory, context, ...forWork }), parent.character), owner.project_id || null) : undefined);
      const kept = tools && lookups?.through(tools, "sub-task");
      // A child's gateway requests changes only where both it and its parent may (C-11: narrowing only, its own folder notwithstanding).
      return { operate: role.execution === "operate" && parent.execution === "operate", client: {
        discover: () => discover.call(granted), invoke: (...args) => invoke.call(granted, ...args),
        ...(check ? { check: (...args: Parameters<NonNullable<typeof check>>) => check.call(granted, ...args) } : {}),
        ...(offer ? { offer: (...args: Parameters<NonNullable<typeof offer>>) => offer.call(granted, ...args) } : {}),
        ...(prepareReview ? { prepareReview: (...args: Parameters<NonNullable<typeof prepareReview>>) => prepareReview.call(granted, ...args) } : {}),
        ...(direct ? { direct: (...args: Parameters<NonNullable<typeof direct>>) => direct.call(granted, ...args) } : {}),
        ...(budgetSkills ? { budgetSkills: (autoChars: number) => budgetSkills.call(granted, autoChars) } : {}),
        memory: { list: async (call, asked) => {
          if (!kept) throw new ActionError("memory.unavailable", "The look-up of this child's parent is gone", { text_key: "common.error.unavailable" });
          return kept.list(call, asked);
        }, ...(kept?.shown ? { shown: kept.shown } : {}) },
      } };
    },
  };
}
