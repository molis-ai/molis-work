import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { BUILTIN_LANGUAGE_SERVERS, languageServerSettings, type PrologueInferenceClient } from "@molis-ai/molis-work-service-agent-host";
import { readConversationAttachment } from "./material-attachments.js";
import { hostErrors } from "./host-errors.js";
import type { HostPluginCaller, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { createExternalMcpDirectory } from "./external-mcp-actions.js";
import { authorizeMcpAction, authorizeMcpActions, prepareMcpActionReview } from "./mcp-action-client.js";
import { taskReadableHost } from "./task-grant-actions.js";
import { assertActionInput, currentCallId, newCallId } from "@molis-ai/molis-work-kernel";
import {
  AgentHost,
  createPrologueNodeAdapter,
  registerAgentHostCapabilities,
  type AgentHostWorktree,
  type AgentStartAuthority,
  type PrologueNodeAdapterOptions,
  type AgentPromptResolver,
} from "@molis-ai/molis-work-service-agent-host";
import { shippedOwnerManifest } from "./host-surfaces.js";
import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import { readCurrentRole, resolveRoleCharacter } from "./characters-host.js";
import type { ProjectDirectories, ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PrepareProjectDirectory } from "./project-capabilities.js";
import type { ProjectGuidanceView } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { readProjectGuidance } from "./project-guidance-actions.js";
import type { AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { capability, permissionSubjectOf, type CallPrincipal } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { ActionError, exactActionView, type ActionCallContext, type ActionClient, type ActionReference, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";

import type { MolisWorkLocalHost, MolisWorkProjectRuntime } from "./project-host.js";
import { readDerivedDirectories } from "./plugin-vcs-derived.js";
import { draftText } from "./model-draft.js";
import { SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/skills";
import { agentHostCapabilities, type AgentMcpLibrary, type AgentRuntimeDescriptor, type AgentSkillOwner, type AgentWriteCheckerStore } from "@molis-ai/molis-work-contracts/services/agent-host";
import { resolveConfiguredHome } from "./product-home.js";
import { memoryForAgentRun } from "./memory/memory-host.js";
import { assistantConnectionCheckers } from "./assistant/assistant-connection-authority.js";
import { modelRoundLocale, replyLanguage } from "./reply-language.js";
import { workAuthorityCheck } from "./agent-work-authority.js";
import { currentNamedSkills, ownSkillSource, roundSkillCatalog } from "./agent-round-skills.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { skillConsumerOf } from "./memory/memory-plugin-scene.js";
import { agentContinuationStarts } from "./agent-continuation-starts.js";
import type { PluginReviewsHostPorts } from "./plugin-reviews-service.js";
import { resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";

/**
 * Wires the Agent Host into a running Host.
 *
 * This is the step that turns "a Plugin could reach the Agent Host" into "it
 * can". Everything it needs — which Plugins declare Agents, which directory is
 * authorized, which model is configured — is resolved from facts the Host
 * already owns, so a Plugin cannot name a role, a directory or a model that is
 * not already its own.
 */

export interface AgentHostCompositionOptions {
  /** The person's edits of registered prompts; runs use them from their next start. */
  prompts?: AgentPromptResolver;
  localHost: MolisWorkLocalHost;
  homeDirectory?: string;
  projectReference?(projectId: string): Promise<LocalHostProjectReference>;
  /** Resolves the workspace a project is bound to, for directory authority. */
  workspacesFor?(projectId: string): readonly ProjectWorkspaceRef[] | Promise<readonly ProjectWorkspaceRef[]>;
  workspaceFor(projectId: string): ProjectWorkspaceRef | null | Promise<ProjectWorkspaceRef | null>;
  /** The project's folders with their roles and revision, which a round freezes as where it works; absent where the Host keeps no catalog. */
  directoriesFor?(projectId: string): ProjectDirectories | undefined | Promise<ProjectDirectories | undefined>;
  /**
   * Before a folder of the project is touched on disk (`MolisWorkLocalHostOptions.prepareDirectory`): a round, a session or a stdio MCP
   * server makes a default output directory that is not made yet (`write`); Git reads whether it is there (`read`). Absent, every folder is
   * taken to be there.
   */
  prepareDirectory?: PrepareProjectDirectory;
  /** The owning server supplies storage and credential access for this Home. */
  prologue?: Omit<PrologueNodeAdapterOptions, "app">;
}

export interface AgentHostComposition {
  /**
   * Resolves only this live installation's declarations and the project's verified workspaces. `subject` is the task grant subject the
   * Host composed for this round (`agent:task:…`): its action calls are that subject's, reading only what the person allowed the task.
   */
  preparePlugin(caller: HostPluginCaller, subject?: string): Promise<{ authority: AgentStartAuthority; workspaces: readonly ProjectWorkspaceRef[]; output: ProjectWorkspaceRef | null }>;
  readonly inference: PrologueInferenceClient;
  readonly savedHistory: Awaited<ReturnType<typeof createPrologueNodeAdapter>>["savedHistory"];
  mcpLibrary(): Promise<AgentMcpLibrary | undefined>;
  refreshExternalMcp(owner: AgentSkillOwner): Promise<void>;
  readonly agentHost: AgentHost;
  /** What `services.reviews` needs of the Agent runtime and the project's folders (batch 109-2); the runtime starts on first use. */
  readonly pluginReviews: PluginReviewsHostPorts;
  /**
   * What Characters asks of the built-in Agent in one project: the engines and the actions a round may be given. Characters is a
   * provider the Host registers itself, with no plugin caller, so it is answered here rather than through the plugin-only actions.
   */
  charactersCatalog(runtime: MolisWorkProjectRuntime): { listRuntimes(): Promise<AgentRuntimeDescriptor[]>; listActions(runtimeId: string): Promise<readonly ActionView[]> };
  /** Starts the runtime when it has not started yet. */
  readonly ready: Promise<void>;
  /** Settles once the runtime has started because something needed it; waiting on it never starts the runtime. */
  readonly started: Promise<void>;
  /** Brings back a project's external MCP entries after a restart; called before the project's directory is read. */
  restoreExternalMcp(reference: LocalHostProjectReference): Promise<void>;
  /**
   * The person changed a standing decision about a site in the side panel's browser. A running runtime applies it at
   * once; a runtime not started yet reads the saved decisions when it starts.
   */
  decideSurfaceSite(decision: { scope: string; decision: "allow" | "block" | "forget" }): void;
  /** Synchronous count of currently live Prologue AI runs (never starts the runtime). */
  activeRunCount(): number;
  /** Unregisters the Capabilities this composition added. */
  dispose(): Promise<void>;
}

/**
 * Build the Agent Host and register its Capabilities against `localHost`.
 *
 * Prologue is registered when its owning server supplies storage and secrets.
 * Its capability matrix stays read-only until effect approval is connected.
 */
export function composeAgentHost(options: AgentHostCompositionOptions): AgentHostComposition {
  const agentHost = new AgentHost(options.prompts ? { prompts: options.prompts } : {});

  let prologue: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  let initialization: ReturnType<typeof createPrologueNodeAdapter> | undefined;
  let ready: Promise<void> | undefined;
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  let disposed = false, disposal: Promise<void> | undefined;
  // The runtime is the Host's, not the first caller's: it starts in the context the Host was composed in, so the timers and
  // listeners it keeps for its whole life hold no call's async context (and no plugin's caller after that plugin stops, BL-359).
  const inHostContext = AsyncLocalStorage.snapshot();
  const initialize = (): Promise<void> => {
    if (disposed) return Promise.reject(new Error("Agent 服务已关闭"));
    return ready ??= inHostContext(async () => {
      if (options.prologue === undefined) return;
      const codeServers = codeIntelligenceConfig(options.homeDirectory);
      // A rejected start may still own resources. Finish that instance before creating another one.
      await initialization?.close();
      if (disposed) return;
      initialization = createPrologueNodeAdapter({
        ...options.prologue,
        // File, owner and background-job waits each recheck the authority of their own source.
        checks: hostConditionChecks(options),
        // The person's language servers for the coding pack's `coding.find-symbol` (see the Home's language-servers.json), found on
        // the Host's search path the way every local program is (C-06).
        ...(codeServers === undefined ? {} : { codeIntelligence: { ...codeServers, findProgram: (name: string) => resolveLocalExecutable(name, process.env.PATH ?? "") } }),
        reviewQueue: agentHost.reviews,
        app: { appId: "io.molis.work", appVersion: "0.0.0" },
      });
      const adapter = await initialization;
      if (disposed) return;
      prologue = adapter; agentHost.register(adapter); agentContinuationStarts(agentHost); markStarted();
    })
      .catch(error => { ready = undefined; throw error; });
  };
  // Connected external MCP tools join the project directory; they follow every list, save and connection change.
  const externalMcp = createExternalMcpDirectory({ localHost: options.localHost, homeDirectory: options.homeDirectory });
  const unregister = registerAgentHostCapabilities<MolisWorkProjectRuntime>(
    {
      register: (definition, handler) => { // Every Agent Host entry is an action (R8); the runtime starts on the first call.
        const started: typeof handler = async (project, input, invocation) => { await initialize(); return handler(project, input, invocation); };
        return options.localHost.registerAction(definition, started);
      },
    },
    {
      agentHost: () => agentHost,
      originalInput: (_runtime, caller) => currentOriginalInput(caller),
      authority: (runtime, pluginId, caller) => startAuthority(runtime, pluginId, options, caller),
      projectId: (runtime) => runtime.project_id,
      mcpChanged: (runtime, runtimeId, library, owner, check) => externalMcp.sync(runtime, runtimeId, library, owner, check),
      writeCheckers: async (runtime) => ({ workspaces: await workspaceGrants(options, runtime.project_id), store: keptWriteCheckers(prologue) }),
    },
  );
  // Drafts borrow the same owner as Agent runs; only the ephemeral model Session is scoped to the request.
  const unregisterDraft = options.localHost.registerAction(agentHostCapabilities.draftText, async (_project, input, invocation) => {
    if (!options.prologue) throw new ActionError("actions.connection_required", "模型执行方尚未接通，不能起草");
    return draftText({ homeDirectory: options.homeDirectory ?? resolveConfiguredHome(), resolveInference: async () => {
      await initialize(); if (!prologue) throw new ActionError("actions.connection_required", "模型执行方尚未接通，不能起草"); return prologue.inference;
    } }, input, { signal: invocation.signal, beforeDispatch: () => invocation.beforeEffect(), pluginId: invocation.plugin?.plugin_id });
  });
  const inference = inferenceClient(initialize, () => prologue);
  const afterStart = async <T>(read: () => T): Promise<T> => {
    await initialize();
    return read();
  };
  // A default output directory not made yet is no repository: reviews answer so without running (§3 「碰磁盘的调用方」).
  const made = async (projectId: string, workspaceId: string) => !options.prepareDirectory || (await options.prepareDirectory(projectId, workspaceId, "read")).exists;
  const pluginReviews: PluginReviewsHostPorts = {
    operations: () => afterStart(() => prologue?.pluginOperations),
    queue: () => afterStart(() => agentHost.reviews),
    runtime: () => afterStart(() => prologue),
    workspaces: projectId => workspaceGrants(options, projectId), output: async projectId => options.workspaceFor(projectId), made,
  };
  const restoreExternalMcp = (reference: LocalHostProjectReference) => disposed ? Promise.resolve()
    : externalMcp.restore(reference, async runtimeId => { await initialize(); return agentHost.adapter(runtimeId).mcpLibrary; });
  const decideSurfaceSite = (decision: { scope: string; decision: "allow" | "block" | "forget" }) => {
    // A block also withdraws any standing approval there; the driver refuses the site from now on.
    prologue?.surfaces?.decide(decision.decision === "block" ? { scope: decision.scope, decision: "forget" } : decision);
  };
  const refreshExternalMcp = async (owner: AgentSkillOwner) => {
    if (!options.projectReference) throw hostErrors.project_connection_unavailable("项目连接目录尚未装配");
    const reference = await options.projectReference(owner.project_id); await initialize();
    if (prologue?.mcpLibrary) await externalMcp.refresh(reference, "prologue", prologue.mcpLibrary, owner);
  };
  return { preparePlugin: (caller, subject) => preparePluginAgent(options, caller, subject), charactersCatalog: runtime => charactersCatalog(options, agentHost, initialize, runtime), agentHost, pluginReviews, inference, savedHistory:{async read(id,owner,authorize){authorize();await initialize();authorize();if(!prologue)throw new Error("会话历史服务尚未装配");return prologue.savedHistory.read(id,owner,authorize);}},  restoreExternalMcp, refreshExternalMcp, decideSurfaceSite, activeRunCount: () => prologue?.activeRunCount() ?? 0, mcpLibrary: async () => { await initialize(); return prologue?.mcpLibrary; }, get ready() { return initialize(); }, started, dispose() {
    if (disposal) return disposal;
    disposed = true;
    unregister();
    unregisterDraft();
    externalMcp.close();
    return disposal = (async () => {
      await ready?.catch(() => undefined);
      await initialization?.close();
      agentHost.reviews.close();
    })().catch(error => { disposal = undefined; throw error; });
  } };
}

/** The built-in Agent's engines, and the actions its rounds may be given in this project, as Characters reads them. */
function charactersCatalog(options: AgentHostCompositionOptions, agentHost: AgentHost, initialize: () => Promise<void>, runtime: MolisWorkProjectRuntime) {
  return {
    listRuntimes: async () => { await initialize(); return agentHost.descriptors(); },
    listActions: async (runtimeId: string) => {
      await initialize();
      const authority = await startAuthority(runtime, CHARACTER_PLUGIN_ID, options);
      return authority.actions ? (await authority.actions(runtimeId)).discover() : [];
    },
  };
}

/** Where the runtime keeps the person's after-write checkers; the call that asks has started it. */
function keptWriteCheckers(prologue: { writeCheckers: AgentWriteCheckerStore } | undefined): AgentWriteCheckerStore {
  if (!prologue) throw hostErrors.agent_runtime_unavailable("Agent 运行时没有启动，读不到写后检查器");
  return prologue.writeCheckers;
}

/**
 * What one Plugin is allowed to start, resolved from its own declarations.
 *
 * A Plugin that declares no Agent gets an authority with no roles, so every
 * start attempt fails the first gate. A project with no workspace bound gets no
 * authorized directory, so it fails the third — both are true answers, and
 * neither invents a fallback.
 */
/** The project's authorized workspaces, from the list when the Host keeps one, else the single one. */
async function workspaceGrants(options: Pick<AgentHostCompositionOptions, "workspacesFor" | "workspaceFor">, projectId: string): Promise<readonly ProjectWorkspaceRef[]> {
  return options.workspacesFor ? await options.workspacesFor(projectId) : [await options.workspaceFor(projectId)].filter((item): item is ProjectWorkspaceRef => item !== null);
}

/**
 * Where a round may run in this project now (specs/shared-sources-and-surfaces §3, SSC-15): the output, verified, and the Host's own
 * worktrees of it. An input folder is read, never run in: it is named only so a request for it is refused as input-only.
 */
async function runPlaces(options: Pick<AgentHostCompositionOptions, "workspaceFor" | "directoriesFor" | "localHost">, projectId: string) {
  const found = await options.workspaceFor(projectId), output = found?.realpath_verified ? found : null;
  const listed = output && options.directoriesFor ? await options.directoriesFor(projectId) : undefined;
  const directories = output && listed ? { revision: listed.revision, output: { workspace_id: output.workspace_id, canonical_path: output.canonical_path },
    inputs: listed.directories.filter(row => row.roles.includes("input")).map(row => ({ workspace_id: row.workspace_id, canonical_path: row.canonical_path })),
    instructions_trusted: listed.instructions.trusted } : undefined;
  return { output, directories, worktrees: (): Promise<readonly AgentHostWorktree[]> => Promise.resolve(output ? derivedWorktrees(options.localHost, projectId, output.canonical_path) : []) };
}

/**
 * The derived directories plugins allocated of this output (Git's writers among them), read from the directory tree that is their only
 * registry (git-plugin-contract-design §2(c)); an installation stopped or removed has none a round may run in.
 */
function derivedWorktrees(host: Pick<MolisWorkLocalHost, "projectPluginInstalls">, projectId: string, outputPath: string): readonly AgentHostWorktree[] {
  return readDerivedDirectories(outputPath, host.projectPluginInstalls(projectId)).map(row => ({ worktree_id: row.worktree_id, canonical_path: row.canonical_path }));
}

async function preparePluginAgent(options: AgentHostCompositionOptions, caller: HostPluginCaller, subject?: string) {
  caller.assertActive();
  if (!caller.project_id || !options.projectReference) throw new ActionError("actions.connection_required", "Agent 需要项目连接目录");
  const reference = await options.projectReference(caller.project_id);
  caller.assertActive();
  const authority = await options.localHost.withProject(reference, runtime =>
    startAuthority(runtime, caller.plugin_id, options, caller, subject));
  const workspaces = await workspaceGrants(options, caller.project_id), output = await options.workspaceFor(caller.project_id);
  caller.assertActive();
  return { authority, workspaces, output };
}

/** The language of the plugin action this round starts in, read only for that installation's own running call (as `currentOriginalInput`). */
function currentCallLocale(caller: HostPluginCaller | undefined) {
  const invocation = currentPluginInvocation();
  return invocation && "definition" in invocation && invocation.install_id === caller?.install_id ? invocation.caller.locale : undefined;
}

function currentOriginalInput(caller: HostPluginCaller | undefined) {
  const invocation = currentPluginInvocation();
  return invocation && "definition" in invocation && invocation.install_id === caller?.install_id
    && invocation.caller.original_input?.install_id === caller.install_id
    && invocation.definition.capability_id === invocation.caller.original_input.action.capability_id
    && invocation.definition.version === invocation.caller.original_input.action.version
    ? structuredClone(invocation.caller.original_input) : undefined;
}

async function startAuthority(
  runtime: MolisWorkProjectRuntime,
  pluginId: string,
  options: AgentHostCompositionOptions,
  caller?: HostPluginCaller,
  subject?: string,
): Promise<AgentStartAuthority> {
  const { localHost, homeDirectory } = options;
  const locale = currentCallLocale(caller) ?? modelRoundLocale(homeDirectory);
  // A round's own calls are the plugin's that started it (113 W1-e), never the assistant's; the Characters listing, which no plugin
  // started, reads as the Host itself.
  const roundPrincipal: CallPrincipal = caller ? { kind: "plugin", plugin_uuid: caller.plugin_id } : { kind: "system" };
  // A plugin's Agent declarations come only from its running activation (PG-051 RAC-195). A call without one (the Characters host
  // listing actions) gets none: it lists what it may call, and a run of a plugin role finds no role and is refused.
  const declared = caller ? { manifest: caller.declaration.manifest.agent, prompts: caller.declaration.agent_prompts, skills: caller.declaration.agent_skills } : undefined;
  const manifest = caller?.declaration.manifest ?? shippedOwnerManifest(pluginId);
  // A plugin whose Agent block takes a role (Manifest `agent.characters`) gets the Host's role resolver; the role is the person's own.
  const takesRoles = !!manifest?.agent?.characters;
  const original = currentOriginalInput(caller);
  const places = await runPlaces(options, runtime.project_id);
  const reference = { project_id: runtime.project_id, storage_key: runtime.store.path };
  const projectRecord = caller ? pluginInstallRecords(runtime.store.db).get(caller.install_id) : undefined;
  const record = caller ? projectRecord ?? localHost.homePlugins?.installation(caller.install_id) ?? null : null;
  // Whose attachments a round's pictures are: this installation's, in this project, or in the Home for a Home-level one (as its materials client keeps them).
  const attachmentOwner = caller ? { plugin_id: pluginId, install_id: caller.install_id, project_id: projectRecord ? runtime.project_id : null } : null;
  const named = currentNamedSkills(caller);
  // The round's number: the call that starts it (agent.run.start), else a new one. The Runtime calls its tools later, in its own loop,
  // outside that call, so the number goes into every tool call's context instead of being read from the scope.
  const callId = currentCallId() ?? newCallId();
  return {
    call_id: callId,
    reply_language: replyLanguage(locale),
    assertBeforeDispatch: () => {
      caller?.assertActive();
      if (localHost.lifecycle && localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "能力所在运行环境已关闭");
    },
    ...(original ? { original_input: original } : {}),
    ...(caller && record && !subject ? { sessionInstallation: { generation: record.installation_generation } } : {}),
    // The pictures a round of this installation brings are its own attachments, read by the platform (audit §6).
    ...(attachmentOwner ? { attachmentImage: async ref => (await readConversationAttachment(homeDirectory ?? resolveConfiguredHome(), attachmentOwner, ref, { as: "image" })).image! } : {}),
    manifest: declared?.manifest ?? { roles: [], prompts: [] },
    // A round works in the output or one of the Host's worktrees of it, never in an input folder (SSC-15).
    authorizedDirectories: places.output ? [places.output.canonical_path] : [],
    ...(places.directories ? { directories: places.directories } : {}),
    worktrees: places.worktrees,
    // Called by agent-host once a start in the output was checked, never by listing: a default output directory is made only to be used.
    ...(places.output && options.prepareDirectory ? { prepareOutput: async (readOnly = false) => {
      const id = places.output!.workspace_id;
      if (readOnly && localHost.permissions?.service.spaceGrant(runtime.project_id, capability.dirWrite(id)) !== "allow"
        && existsSync(places.output!.canonical_path)
        && (await options.prepareDirectory!(runtime.project_id, id, "read")).exists) return;
      await options.prepareDirectory!(runtime.project_id, id, "write");
    } } : {}),
    prompts: declared?.prompts ?? [],
    skills: declared?.skills ?? [],
    // A round reads the shared catalog as the plugin that starts it, with its own grants (§3.1); only the Skills the Host's own delegation
    // named are read as the person who named them. The named list is the one the Host bound to this call, never anything in its input.
    ...(caller && record ? { skill_source: ownSkillSource(record), skillCatalog: roundSkillCatalog({ client: localHost.actionClient(reference),
      plugin: { actor_id: caller.actor_id, actor_kind: "user", project_id: runtime.project_id, audience: "plugin", principal: roundPrincipal, permissions: [...record.grants],
        host_plugin: caller, plugin_install_id: caller.install_id, call_id: callId, locale },
      ...(named?.named.from === "host" ? { delegated: { refs: named.named.refs, person: { actor_id: named.person.actor_id, actor_kind: "user" as const,
        project_id: runtime.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [SKILLS_READ_PERMISSION], call_id: callId, locale } } } : {}),
      named: named?.named.refs ?? [], workspaceConsumer: skillConsumerOf(pluginId, runtime.project_id) }) } : {}),
    mcp_owner: { project_id: runtime.project_id, plugin_id: pluginId },
    actions: async (runtimeId, validate, session, skillRound, memory) => {
      const runtimeMemory = memory ? { plugin_id: pluginId, current_scene: memory.current_scene, class_restrictions: structuredClone(memory.class_restrictions) } : undefined;
      // `actor_id` stays the grant's client id: `agent:<runtime>`, or the task grant subject the Host composed for a plugin's round, whose
      // catalog holds only the categories its provider offers a task now. The session is the one the Host checked against the Runtime's own
      // record when it started the round, never one read from the request or the tool input: it scopes what the tools write and who is
      // recorded as author (`agent:<runtime>:<session>`, a task's round as well).
      const source = subject ? taskReadableHost(localHost) : localHost;
      // `skill_round` is the Host's word about this round (§2.3): the grant resolution gets it, so the round's own reads of `system.skills` need
      // no separate 对外接入 grant (mcp-action-grants.ts), and the handler context gets it only on those calls. A tool call into any other
      // plugin's action never carries it, and nothing in the tool input can set it (S-skill-delegation §2.6). The round's memory scene and
      // class restrictions, and the selection a memory read is held to, travel the same way.
      const baseCaller = (signal?: AbortSignal, memorySelection?: { assert_current(): void }): ActionCallContext => ({
        actor_id: subject ?? `agent:${runtimeId}`, actor_kind: "runtime", call_id: callId,
        project_id: runtime.project_id, audience: "agent", principal: roundPrincipal, permissions: [], locale, ...(skillRound ? { skill_round: structuredClone(skillRound) } : {}),
        ...(memorySelection ? { memory_context_selection: memorySelection } : {}), ...(runtimeMemory ? { runtime_memory: structuredClone(runtimeMemory) } : {}),
        ...(session ? { runtime_session_id: session.session_id, audit_actor_id: `agent:${runtimeId}:${session.session_id}` } : {}), ...(signal ? { signal } : {}),
      });
      const checkBefore = async () => { caller?.assertActive(); await validate?.(); caller?.assertActive(); };
      const checkSync = (signal?: AbortSignal, memorySelection?: { assert_current(): void }) => () => {
        caller?.assertActive(); signal?.throwIfAborted(); memorySelection?.assert_current();
        if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "能力所在运行环境已关闭");
      };
      const current = async (signal?: AbortSignal, action?: ExactActionReference, memorySelection?: { assert_current(): void }) => {
        const authorized = await authorizeMcpActions(source, baseCaller(signal, memorySelection), homeDirectory, reference, checkBefore, checkSync(signal, memorySelection));
        return { ...authorized, context: action?.provider_id === SKILLS_PROVIDER_ID ? authorized.context : withoutSkillRound(authorized.context) };
      };
      const currentOne = async (action: ActionReference, signal?: AbortSignal) => {
        const authorized = await authorizeMcpAction(source, baseCaller(signal), action, homeDirectory, reference, checkBefore, checkSync(signal));
        return { ...authorized, context: action.provider_id === SKILLS_PROVIDER_ID ? authorized.context : withoutSkillRound(authorized.context) };
      };
      return {
        discover: async () => { const authorized = await current(); return authorized.service.discover(authorized.context); },
        discoverOne: async action => { const authorized = await currentOne(action); return authorized.service.discoverOne(authorized.context, action); },
        prepareReview: (view, input) => prepareMcpActionReview(localHost, { actor_id: subject ?? `agent:${runtimeId}`, actor_kind: "runtime", call_id: callId,
          project_id: runtime.project_id, audience: "agent", principal: roundPrincipal, permissions: [], locale, ...(session ? { runtime_session_id: session.session_id, audit_actor_id: `agent:${runtimeId}:${session.session_id}` } : {}) }, homeDirectory, view, input, reference,
          checkBefore, () => {
            caller?.assertActive(); if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "能力所在运行环境已关闭");
          }),
        invoke: async (action, input, signal, memorySelection, review) => {
          memorySelection?.assert_current();
          const authorized = await current(signal, action, memorySelection);
          return authorized.service.invoke({ ...authorized.context, assert_authority_current: (ref, required) => {
            review?.assertCurrent(); authorized.context.assert_authority_current?.(ref, required);
          } }, action, input);
        },
        check: async (action, input) => checkActionInput(await currentOne(action), action, input),
      };
    },
    ...(takesRoles ? { resolveCharacter: (choice, actorId) => resolveRoleCharacter(homeDirectory, actorId, runtime.project_id, choice),
      readCharacter: (version, actorId) => readCurrentRole(homeDirectory, actorId, runtime.project_id, version) } : {}),
    project_prompts: await projectPrompts(runtime, localHost),
    // The platform memory under the Agent work switch: the person's and this project's, where they apply.
    memory: (task, context) => memoryForAgentRun(localHost, { project_id: runtime.project_id, task, plugin_id: pluginId,
      ...(manifest?.memory_scene ? { memory_scene: manifest.memory_scene } : {}), ...(context?.character ? { character: context.character } : {}),
      used_for: `${manifest?.name ?? pluginId} · ${task.replace(/\s+/g, " ").trim().slice(0, 40)}` }),
  };
}

/** An input checked as dispatch will check it, against the action as this grant discovers it now; runs nothing. */
async function checkActionInput(authorized: { context: ActionCallContext; service: Pick<ActionClient, "discover"> & Partial<Pick<ActionClient, "discoverOne">> }, reference: ExactActionReference, input: unknown): Promise<void> {
  const view = await exactActionView(authorized.service, authorized.context, reference);
  if (!view) throw new ActionError("actions.missing", "The original Agent action is no longer accessible");
  assertActionInput(view.action.input_schema, input);
}

/** The round's `skill_round` stays on the Host's own `system.skills` calls: no other action's handler sees it (§2.6, S-skill-delegation). */
function withoutSkillRound(context: ActionCallContext): ActionCallContext {
  if (context.skill_round === undefined) return context;
  const rest = { ...context };
  delete rest.skill_round;
  return rest;
}

/**
 * The project's own layer, from the guidance its user confirmed.
 *
 * Taken from the Host rather than from the Plugin package: conventions belong
 * to the project, and a Plugin able to ship them would be speaking for every
 * project it is installed in.
 *
 * A project with nothing confirmed contributes **nothing**. The guidance view
 * still renders a prefix in that case — one that says no guidance has been
 * confirmed — and passing that along would turn "this project has said nothing"
 * into an instruction, which is a different claim.
 */
async function projectPrompts(runtime: MolisWorkProjectRuntime, localHost: MolisWorkLocalHost): Promise<AgentPromptText[]> {
  let view: ProjectGuidanceView;
  try {
    const reference = { project_id: runtime.project_id, storage_key: runtime.store.path };
    view = await readProjectGuidance(localHost.actionClient(reference), reference);
  } catch {
    // Guidance is an addition, not a precondition. A project whose guidance
    // cannot be read still starts Runs; it just starts them without this layer.
    return [];
  }
  if (view.entries.length === 0) return [];
  return [{
    prompt_id: "project-guidance",
    // The version moves with the content, so a frozen Run records which
    // guidance it actually ran with rather than just that some existed.
    version: view.revisions.length,
    layer: "project",
    body: view.runtime_prompt_prefix,
  }];
}

/** The catalog query that answers "which directory is this project bound to": its directories, with their roles. */
export interface WorkspaceLookupPorts {
  projectDirectories(projectId: string): { directories: readonly (ProjectWorkspaceRef & { roles: readonly string[] })[] };
}

/**
 * The project's output directory: where what names no folder reads, writes and runs (specs/shared-sources-and-surfaces §3, SSC-17).
 * Every registered project has exactly one; a project in the recycle bin lists none, and gets null.
 */
export function workspaceRefFor(
  ports: WorkspaceLookupPorts,
  projectId: string,
): ProjectWorkspaceRef | null {
  const output = ports.projectDirectories(projectId).directories.find(entry => entry.roles.includes("output"));
  return output ? { workspace_id: output.workspace_id, canonical_path: output.canonical_path, realpath_verified: output.realpath_verified, display_name: output.display_name } : null;
}

function inferenceClient(initialize: () => Promise<void>, current: () => Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined): PrologueInferenceClient {
  const get = async () => { await initialize(); const adapter = current(); if (!adapter) throw hostErrors.inference_unavailable("Prologue 推理服务未装配"); return adapter.inference; };
  return {
    completeText: async input => (await get()).completeText(input),
    completeTextResult: async input => (await get()).completeTextResult(input),
    generateImages: async input => (await get()).generateImages(input),
    evaluateTypeSafe: async input => (await get()).evaluateTypeSafe(input),
  };
}

/**
 * A round's directory is still where it may run: the output, or one of the Host's worktrees of it (SSC-15); a prepared connection proves its
 * own narrow, durable read grant. A worktree's after-write checkers are its output's: it is a checkout of the same repository.
 */
function hostConditionChecks(options: AgentHostCompositionOptions): NonNullable<PrologueNodeAdapterOptions["checks"]> {
  const home = options.homeDirectory ?? resolveConfiguredHome();
  const runsIn = async (project: string, directory: string) => {
    const places = await runPlaces(options, project);
    if (!places.output) return undefined;
    return places.output.canonical_path === directory || (await places.worktrees()).some(tree => tree.canonical_path === directory) ? places.output.workspace_id : undefined;
  };
  return { directoryAuthorized: async (project, directory) => await runsIn(project, directory) !== undefined,
    workspaceAt: runsIn,
    workspaceEffect: (workspace, effect) => checkWorkspaceEffect(options.localHost, workspace, effect),
    holdCommandWorkspace: (project, id, directory, tree) => holdCommandWorkspace(options.localHost, project, id, directory, tree),
    holdWorkspaceDirectory: async (project, directory, worktreeId) => {
      const places = await runPlaces(options, project);
      if (!places.output) return undefined;
      const tree = directory === places.output.canonical_path ? undefined : (await places.worktrees()).find(row => row.canonical_path === directory && (!worktreeId || row.worktree_id === worktreeId));
      if ((worktreeId || directory !== places.output.canonical_path) && !tree) return undefined;
      return holdCommandWorkspace(options.localHost, project, places.output.workspace_id, directory, tree?.worktree_id, true);
    },
    owned: assistantConnectionCheckers(home, options.localHost), workAuthority: workAuthorityCheck(options.localHost) };
}

type WorkspaceEffectCheck = NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["workspaceEffect"]>;

function insideDirectory(directory: string, target: string): boolean {
  const relative = path.relative(directory, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function checkWorkspaceEffect(host: MolisWorkLocalHost, workspace: Parameters<WorkspaceEffectCheck>[0],
  effect: Parameters<WorkspaceEffectCheck>[1]): void {
  const permissions = host.permissions?.service;
  if (!permissions) return;
  const { owner, directory } = workspace;
  const projectId = owner.project_id;
  const current = host.readAuthorizationOutput(projectId);
  const output = current?.output;
  if (!current || !output?.realpath_verified || (workspace.output !== undefined && workspace.output !== output.workspace_id)
    || (directory !== output.canonical_path && !derivedWorktrees(host, projectId, output.canonical_path).some(tree => tree.canonical_path === directory))) {
    throw new ActionError("actions.forbidden", "原工作目录已不可用");
  }
  // Prologue resolves workspace paths with either separator and trims outer whitespace before the Node operation.
  const relative = (effect.kind === "command" ? effect.cwd : effect.path).trim().replaceAll("\\", "/");
  const resourcePath = path.resolve(directory, relative);
  if (path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative) || !insideDirectory(directory, resourcePath)) {
    throw new ActionError("actions.forbidden", "操作路径不在本轮工作目录内");
  }
  const folder = current.directories
    .filter(item => insideDirectory(item.canonical_path, resourcePath))
    .sort((a, b) => b.canonical_path.length - a.canonical_path.length)[0];
  // An owned worktree is reached through its project's output grant, even when stored next to the output.
  const folderId = folder?.workspace_id ?? output.workspace_id;
  const principal: CallPrincipal = owner.plugin_id === ASSISTANT_PLUGIN_ID
    ? { kind: "assistant" } : { kind: "plugin", plugin_uuid: owner.plugin_id };
  const request = { scope: { kind: "partition" as const, partitionId: projectId }, subject: permissionSubjectOf(principal),
    caller: { principal, project_id: projectId }, resourcePath };
  const write = permissions.check({ ...request, capability: capability.dirWrite(folderId),
    effect: effect.kind === "destructive" ? "destructive" : "local_write" });
  if (write.verdict === "deny") throw new ActionError("actions.forbidden", write.reasonKey, { details: { floor_id: write.floorId } });
  if (effect.kind !== "command") return;
  // The Node SDK does not confine the child process's filesystem. Its existing review and exact grants govern execution
  // even when UPS grants the project tier. The current UPS refusal still takes precedence at dispatch.
  const command = permissions.check({ ...request, capability: capability.exec(effect.executable), effect: "exec" });
  if (command.verdict === "deny") throw new ActionError("actions.forbidden", command.reasonKey, { details: { floor_id: command.floorId } });
}

async function holdCommandWorkspace(host: MolisWorkLocalHost, project: string, id: string, directory: string, worktree?: string, requireWrite = false) {
  const original = host.readAuthorizationOutput(project);
  if (!original || original.output.workspace_id !== id || !original.output.realpath_verified) return undefined;
  const output = original.output.canonical_path, projectCurrent = host.holdAuthorizationProject(original.reference);
  if (!worktree && directory !== output) return undefined;
  const physical = () => {
    if (realpathSync.native(directory) !== directory) throw new ActionError("actions.conflict", "原命令目录的真实路径已变化");
    const state = statSync(directory, { bigint: true });
    if (!state.isDirectory()) throw new ActionError("actions.conflict", "原命令目录已不可用");
    return [state.dev, state.ino, state.birthtimeNs].join(":");
  };
  const physicalIdentity = physical();
  const assertCurrent = () => {
    projectCurrent();
    if (requireWrite && host.permissions?.service.spaceGrant(project, capability.dirWrite(id)) !== "allow") {
      throw new ActionError("actions.forbidden", "当前目录为只读");
    }
    const current = host.readAuthorizationOutput(project)?.output;
    if (current?.workspace_id !== id || current.canonical_path !== output || !current.realpath_verified || physical() !== physicalIdentity) {
      throw new ActionError("actions.conflict", "原命令目录或项目权限已变化");
    }
  };
  const beforeEffect = async () => {
    assertCurrent();
    if (worktree && !derivedWorktrees(host, project, output).some(row => row.worktree_id === worktree && row.canonical_path === directory)) {
      throw new ActionError("actions.conflict", "原命令的工作树已不可用");
    }
    assertCurrent();
  };
  await beforeEffect();
  const identity = createHash("sha256").update(JSON.stringify([original.created, id, worktree, directory, physicalIdentity])).digest("hex");
  return { assertCurrent, beforeEffect, identity };
}

/**
 * The language servers the person configured for code intelligence, from `<Home>/language-servers.json`.
 *
 * The file is optional: without it the coding pack's symbol tool reports that no server is configured for a file type.
 * A file that is there but unreadable or invalid is an error, not a silent "no servers" — a typo in a command should be
 * visible at start, not leave a file type without intelligence forever.
 */
export function codeIntelligenceConfig(homeDirectory: string | undefined): {
  readonly servers: readonly import("@molis-ai/molis-work-service-agent-host").LanguageServerSpec[];
  readonly downloadsAllowed: boolean;
  readonly registry?: string;
  readonly toolsRoot: string;
  /** Set when the optional file exists but cannot be used; the Agent still starts and the symbol tool reports this. */
  readonly problem?: string;
} | undefined {
  if (homeDirectory === undefined) return undefined;
  const file = path.join(homeDirectory, "language-servers.json");
  const toolsRoot = path.join(homeDirectory, "tools", "language-servers");
  // Without the person's file, the built-in servers found on this machine still answer (A4); nothing is downloaded.
  if (!existsSync(file)) return { servers: BUILTIN_LANGUAGE_SERVERS, downloadsAllowed: false, toolsRoot };
  try {
    let parsed: unknown;
    parsed = JSON.parse(readFileSync(file, "utf8"));
    const settings = languageServerSettings(parsed);
    return {
      // The person's entries first: theirs win for an extension they name.
      servers: [...settings.servers, ...BUILTIN_LANGUAGE_SERVERS],
      downloadsAllowed: settings.downloads,
      // The isolated tools root belongs to this Home, never to a project or a global prefix (Q5).
      toolsRoot,
      ...(settings.registry === undefined ? {} : { registry: settings.registry }),
    };
  } catch (error) {
    /*
     * The file is optional and hand-written: a typo in it disables code intelligence and says why, but must not stop the
     * whole Agent Host — every other action would be unavailable until the person found and fixed it.
     */
    return { servers: [], downloadsAllowed: false, toolsRoot, problem: `language-servers.json 读不了：${(error as Error).message}` };
  }
}
