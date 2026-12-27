import { hostLog } from "@molis-ai/molis-work-host-base";
import { hostTextOrigin, modelPriceEstimator } from "@molis-ai/molis-work-service-models";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostPluginReach, HostProjects } from "./project-host-ports.js";
import { executorDelivery } from "./assistant/assistant-action-policy.js";
import { pluginPrompts } from "./plugin-instructions.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { tellReviews } from "./notifications/reviews.js";
import { PROLOGUE_APP_ID, PRODUCT_VERSION } from "./product-version.js";
import { codeIntelligenceConfig } from "./directory-picker.js";
export { codeIntelligenceConfig } from "./directory-picker.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { bindPluginDispatches, conversationsChanged, endPartsOfTurnedOff, recoverPluginSubagents } from "./plugin-subagent-recovery.js";
import { AgentWorks } from "./agent-works.js";
import { homePermissionServiceFor } from "./permission-host.js";
import { unattendedGrant } from "./plugin-unattended.js";
import { workTakers } from "./work-takers.js";
import { realpathSync, statSync } from "node:fs";
import { currentPluginInvocation, enclosingPluginsOf, workBehind } from "@molis-ai/molis-work-plugin-runtime";
import { AGENT_RUN_PERMISSION, artifactReadCallers } from "./plugin-callers.js";
import { mayWork } from "./may-run-agents.js";
import type { PrologueInferenceClient } from "@molis-ai/molis-work-service-agent-host";
import { readConversationAttachment } from "@molis-ai/molis-work-service-materials";
import { hostErrors } from "@molis-ai/molis-work-host-base";
import type { HostPluginCaller, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { createExternalMcpDirectory } from "@molis-ai/molis-work-service-connectors";
import { connectedAccountServices, spacePlugins } from "./plugin-directory.js";
import { authorizeMcpAction, authorizeMcpActions, prepareMcpActionReview } from "./mcp-action-client.js";
import { assertActionInput, currentCallId, newCallId } from "@molis-ai/molis-work-kernel";
import {
  AgentHost,
  createPrologueNodeAdapter,
  goOn,
  registerAgentHostCapabilities,
  type AgentHostWorktree,
  type AgentMaterialReaders,
  type AgentStartAuthority,
  type PluginDispatches,
  type SuppliedWords,
  type TurnContextStarter,
  type PrologueNodeAdapterOptions,
  type AgentPromptResolver, mcpProgramFolders,
} from "@molis-ai/molis-work-service-agent-host";
import type { PluginContextReader } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { shippedOwnerManifest } from "./host-surfaces.js";
import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import { readCurrentRole, resolveRoleCharacter, spaceRoles } from "./characters-host.js";
import type { ProjectDirectories, ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PrepareProjectDirectory } from "./project-capabilities.js";
import { projectGuidanceEntries } from "./project-guidance-actions.js";
import { capability, isDirectHuman, type CallPrincipal, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { storedSandboxConsent } from "./board-permission.js";
import { ActionError, actionErrorFromAvailability, bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, exactActionView, wasSetOffByItself, type ActionCallContext, type ActionClient, type ActionReference, type ActionView, type BoundActionClient, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";

import type { MolisWorkLocalHost } from "./project-host.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { readDerivedDirectories } from "./plugin-vcs-files.js";
import { answerAside } from "./configured-text-port.js";
import { SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/skills";
import { agentHostCapabilities, agentPickReadsMaterials, type AgentMcpLibrary, type AgentReviewRequest, type AgentRuntimeDescriptor, type AgentSkillOwner, type AgentWriteCheckerStore } from "@molis-ai/molis-work-contracts/services/agent-host";
import { installationCredentialFolders, resolveConfiguredHome } from "./product-home.js";
import { assertMemories, memoryForAgentRun } from "./memory/memory-host.js";
import { assistantConnectionCheckers } from "./assistant/assistant-action-policy.js";
import { modelRoundLocale, replyLanguage } from "./product-home.js";
import {
  agentContinuationStarts,
  currentNamedSkills,
  roundRoleSkills,
  roundSkillCatalog,
  workAuthorityCheck,
  type RoundSkillReaders,
} from "./agent-continuation-starts.js";
import { continuePluginRound, keepPluginUp } from "./partition-plugin-hosts.js";
import { AGENT_SIDE_PANEL_PERMISSION, type PluginContinuation, type PluginJobControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { isPlatformAgent } from "./agent-definitions/builtin-agents.js";
import { pluginStudioRoundsFor } from "./plugin-studio/rounds.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { projectPluginRoles } from "./plugin-local-tools-service.js";
import { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
import { actionPermission, servicePermission } from "./permission-host.js";
import { ACTIONS_DELEGATE_PERMISSION, carriedPermissions, hostServiceEffect, setOffByPluginPage } from "./plugin-callers.js";
import { skillConsumerOf } from "./memory/memory-plugin-scene.js";
import type { PluginReviewsHostPorts } from "./plugin-reviews-service.js";
import { asPresser, RoundChanges, takeBack, undoneFor } from "./plugin-changes.js";
import { runReader } from "./web-mcp-action-settings.js";
import { hostSearchPathNow, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";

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
  /** The Home's prompt register. A round's prompts are read from it, so none runs that its owner did not register. */
  prompts: AgentPromptResolver;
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
   * server makes a default location that is not made yet (`write`); Git reads whether it is there (`read`). Absent, every folder is
   * taken to be there.
   */
  prepareDirectory?: PrepareProjectDirectory;
  /** The owning server supplies storage and credential access for this Home. */
  prologue?: Omit<PrologueNodeAdapterOptions, "app" | "permissions"> & { permissions?: UnifiedPermissionService };
}

/** Whether the call still counts: asked before each write, and in the tick it is made in. */
export interface PluginWorkControl { beforeEffect(): Promise<void>; assertCurrent(): void }
interface PluginWorkTaking {
  readonly conversations: PluginDispatches;
  readonly authority: AgentStartAuthority;
  readonly control: PluginWorkControl;
  /** Whose words the call brings, where it tells a round something. */
  readonly words: SuppliedWords;
  /** The project's folders a round may write in, and the one it works in when nobody says. */
  readonly folders: readonly ProjectWorkspaceRef[];
  readonly folder: ProjectWorkspaceRef | null;
  /** Whether a round could be given a model now. */
  ready(): Promise<boolean>;
}

export interface PluginRoundReport {
  reference: ExactActionReference;
  beforeEffect(): Promise<void>;
  assertCurrent(): void;
  accept(output: unknown): void;
}

export interface AgentHostComposition {
  /** The pieces of work plugins have an AI do (`services.agents`). */
  readonly works: AgentWorks;
  /** A plugin runs: the children its rounds queued and the sessions of its that may go on are taken up, once the runtime has started. */
  resumeAgents(caller: HostPluginCaller): void;
  /**
   * Starts the next round of one of the plugin's own conversations, the way the one that waited was started (S-continuation-start). Called in the job the platform runs for it, whose checks hold until the round is accepted.
   */
  goOn(caller: HostPluginCaller, session: PluginContinuation, control: PluginJobControl): Promise<AgentContinuationStartAnswer>;
  /**
   * One call for work a conversation of the plugin's is to do, made in the plugin's own action scope: what the platform answers for a plugin that takes
   * work (`plugin-work-answers.ts`), or a piece of the plugin's own (`agent-works.ts`). The conversations of that installation, what a round of one may
   * start with now, and the folders one may work in. Every write in it checks the call once more. `round`: left out, one of a conversation the person follows.
   */
  taking<T>(caller: HostPluginCaller, control: PluginWorkControl, work: (at: PluginWorkTaking) => Promise<T>, round?: PluginRoundKind): Promise<T>;
  readonly inference: PrologueInferenceClient;
  readonly savedHistory: Awaited<ReturnType<typeof createPrologueNodeAdapter>>["savedHistory"];
  mcpLibrary(): Promise<AgentMcpLibrary | undefined>;
  holdExternalMcpTool: ReturnType<typeof createExternalMcpDirectory>["holdTool"];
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
  /**
   * The person gave the side panel's page back to the round of this session. A plugin's round still under way is told to look again; after
   * one that ended nothing starts. The Assistant's own page tells its work (`browser-handback.ts`).
   */
  browserHandedBack(sessionId: string): Promise<void>;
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
  const permissions = options.localHost.permissions?.service;
  if (!permissions) throw new ActionError("actions.unavailable", "Agent Host requires the permissions service", { text_key: "common.error.unavailable" });
  // A round starts in its open project, so its reference is the open one; the catalog finds a project that is not open.
  const roundProject = async (projectId: string): Promise<LocalHostProjectReference | undefined> => {
    const open = options.localHost.projects().find(row => row.project_id === projectId && row.state !== "closing");
    return open ? { project_id: open.project_id, storage_key: open.storage_key } : await options.projectReference?.(projectId);
  };
  /** Whether a plugin's AI may work there now, up or asleep: one answer for who is started for a part, and for what of theirs ends. */
  const worksNow = (plugin: { readonly plugin_id: string; readonly project_id: string }) => mayWork(options.homeDirectory ?? resolveConfiguredHome(), () => permissions, plugin);
  const agentHost = new AgentHost({
    prompts: options.prompts,
    permissions,
    keptFromAi: (projectId, subject) => options.localHost.search?.keptFromAi(projectId, subject) ?? false,
    // Every round's project layer, read for the round's own project whoever starts it.
    projectGuidance: async projectId => {
      let reference: LocalHostProjectReference | undefined;
      try { reference = await roundProject(projectId); }
      catch (error) { hostLog.warn("projects", "guidance_unread", error, { project_id: projectId }); return null; }
      return reference ? projectGuidanceEntries(options.localHost, reference) : [];
    },
    parts: {
      async keepUp(space, plugin_id, as) {
        // An Agent of the platform's own is always there.
        if (isPlatformAgent(plugin_id)) return { release() {} };
        if (as === "giver" && worksNow({ plugin_id, project_id: space }) === false) return null;
        return keepPluginUp(options.homeDirectory ?? resolveConfiguredHome(), space, plugin_id);
      },
      failed: (session_id, error) => { hostLog.warn("agent-host", "part_not_kept", error, { session_id }); },
      sentFor: (session_id): boolean => works.sentTo(session_id),
    },
  });

  const reviewChanged = (request: AgentReviewRequest) => {
    if (request.document.kind === "tool-operation" && request.document.tool === "surface-act") attentionChanged(request.project_id);
  };
  agentHost.reviews.observe(reviewChanged);
  agentHost.reviews.observeSettlement(reviewChanged);
  if (options.homeDirectory) {
    const home = options.homeDirectory;
    tellReviews(home, agentHost.reviews, { above: session => agentHost.above(session), conversation: session => agentHost.conversation(session) });
    // What waits for the person below a conversation of a plugin's is said of that conversation too (`asks_approval`), on that plugin's pages.
    agentHost.reviews.observeWaiting(({ run, project_id }) => {
      for (let at = run && agentHost.above(run.session_id); at; at = agentHost.above(at)) {
        const whose = agentHost.conversation(at)?.owner;
        if (whose) conversationsChanged(home, { plugin_id: whose.plugin_id, project_id });
      }
    });
  }

  let prologue: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  let initialization: ReturnType<typeof createPrologueNodeAdapter> | undefined;
  let ready: Promise<void> | undefined;
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  let disposed = false, disposal: Promise<void> | undefined;
  const closing = new AbortController();
  // The runtime is the Host's, not the first caller's: it starts in the context the Host was composed in, so the timers and
  // listeners it keeps for its whole life hold no call's async context (and no plugin's caller after that plugin stops, BL-359).
  const inHostContext = AsyncLocalStorage.snapshot();
  const consentToRunUnsandboxed = () => {
    const service = options.localHost.permissions?.service;
    return service ? storedSandboxConsent(service).allowed : false;
  };
  const initialize = (): Promise<void> => {
    if (disposed) return Promise.reject(new ActionError("actions.host_closed", "Agent Host closed", { text_key: "common.error.unavailable" }));
    return ready ??= inHostContext(async () => {
      if (options.prologue === undefined) return;
      const codeServers = codeIntelligenceConfig(options.homeDirectory);
      // A rejected start may still own resources. Finish that instance before creating another one.
      await initialization?.close();
      if (disposed) return;
      initialization = createPrologueNodeAdapter({
        ...options.prologue,
        // D-28: the person's stored consent to run commands while this computer has no working system sandbox.
        commandSandboxConsent: consentToRunUnsandboxed(),
        // A command may use this Mac's ports, and with these it could call the local service as the person (115-2).
        privatePaths: () => installationCredentialFolders(options.homeDirectory ?? resolveConfiguredHome()),
        mcpProgramFolders: mcpProgramFolders(options.homeDirectory ?? resolveConfiguredHome()),
        budgets: options.prologue.budgets ?? options.localHost.assistantStore?.().preferences.budgets(LOCAL_PERSON_ACTOR_ID),
        permissions: options.prologue.permissions ?? permissions,
        // File, owner and background-job waits each recheck the authority of their own source.
        checks: hostConditionChecks(options),
        // The person's language servers for the coding pack's `coding.find-symbol` (see the Home's language-servers.json), found on
        // the Host's search path the way every local program is (C-06).
        ...(codeServers === undefined ? {} : { codeIntelligence: { ...codeServers, findProgram: (name: string) => resolveLocalExecutable(name, hostSearchPathNow()) } }),
        reviewQueue: agentHost.reviews,
        unwoken: (what, id, error) => hostLog.warn("agent-host", "waiting_not_woken", error, { what, id }),
        // 75-A: a request whose provider sent no cost is estimated at the person's own price for that model, and only then.
        modelPrice: options.prologue.modelPrice ?? modelPriceEstimator(options.homeDirectory ?? resolveConfiguredHome()),
        app: { appId: PROLOGUE_APP_ID, appVersion: PRODUCT_VERSION },
      });
      const adapter = await initialization;
      if (disposed) return;
      prologue = adapter; agentHost.register(adapter);
      // A decision made while the Runtime was starting reaches it now: a withdrawal then had no Runtime to stop. From here on every
      // hand-over reads the store, so the last one leaves the Runtime as the store says.
      await adapter.setCommandSandboxConsent(consentToRunUnsandboxed());
      // A plugin's session that may go on is its plugin's to start, woken for it (S-continuation-start).
      const home = options.homeDirectory ?? resolveConfiguredHome();
      agentContinuationStarts(agentHost).servePlugins(request => continuePluginRound(home, request, agentHost), ({ owner, project_id, runtime_id, session_id }) => {
        conversationsChanged(home, { plugin_id: owner.plugin_id, project_id });
        works.changedIn(project_id);
        agentHost.dispatches({ project_id, ...owner })?.held(session_id);
        // One that is off has nothing to tell of it.
        void agentHost.heldThere({ project_id, plugin_id: owner.plugin_id }, { runtime_id, session_id }).catch(() => undefined);
      });
      if (takers) endPartsOfTurnedOff(home, agentHost, takers, worksNow, closing.signal);
      agentContinuationStarts(agentHost).through((request, start) => works.goOn(request, start));
      void works.lookAtTurnedOff();
      markStarted();
    })
      .catch(error => { ready = undefined; throw error; });
  };
  const ownInference = async () => {
    await initialize();
    if (!prologue) throw new ActionError("actions.model_required", "Drafting requires a text model", { text_key: "common.error.model-required" });
    return prologue.inference;
  };
  /** Every round of a plugin, its own start's and one the platform starts in its name, is asked for as `agent.run.start` is, and for `agent:run` where the plugin declares it: a person who took that back wants none of its rounds. */
  const permits = actionPermission(() => options.localHost.permissions?.service), { startRun } = agentHostCapabilities;
  const mayStart = ({ actor_id, project_id, plugin_id }: Pick<HostPluginCaller, "actor_id" | "project_id" | "plugin_id">, permissions: readonly string[] = []) => permits({ actor_id, project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: plugin_id }, permissions: [] },
    { ...startRun, action: { ...startRun.action, permissions } }, { provider_id: HOST_PROVIDER_ID, title: "", kind: "system" });
  const assertMayStart = (caller: HostPluginCaller) => {
    if (!mayStart(caller, caller.declaration.manifest.permissions.some(({ permission }) => permission === AGENT_RUN_PERMISSION) ? [AGENT_RUN_PERMISSION] : [])) throw new ActionError("actions.plugin_permission", "Plugin lacks an action grant", { text_key: "workbench.kernel.error.plugin-permission" });
  };
  // Connected external MCP tools join the project directory; they follow every list, save and connection change.
  const externalMcp = createExternalMcpDirectory({ localHost: options.localHost, homeDirectory: options.homeDirectory });
  const unregister = registerAgentCompositionActions(options, agentHost, externalMcp, initialize, ownInference, () => prologue, assertMayStart);
  const inference = inferenceClient(initialize, () => prologue);
  const pluginReviews = createPluginReviewsPorts(options, agentHost, initialize, () => prologue);
  const restoreExternalMcp = (reference: LocalHostProjectReference) => disposed ? Promise.resolve()
    : externalMcp.restore(reference, async runtimeId => { await initialize(); return agentHost.adapter(runtimeId).mcpLibrary; });
  const browserHandedBack = async (session_id: string) => {
    if (!prologue?.surfaces) return;
    const { owner } = await prologue.readSession({ runtime_id: "prologue", session_id });
    if (owner.plugin_id !== ASSISTANT_PLUGIN_ID) await prologue.surfaces.handedBack(session_id);
  };
  // C-09 (D-28): withdrawing the consent to run commands without a sandbox, from 「命令执行」 or the permissions list, stops the commands
  // still running without one before the withdrawal answers.
  const offUnsandboxedRevoked = options.localHost.permissions?.service.onRevoked((event, waitUntil) => {
    if (event.scopeKey !== "home" || event.subjectKey !== "human" || event.capability !== capability.commandsWithoutSandbox || !prologue) return;
    // Told at once, whether or not this withdrawal waits for it.
    const told = prologue.setCommandSandboxConsent(consentToRunUnsandboxed());
    waitUntil?.(told);
  });
  const refreshExternalMcp = async (owner: AgentSkillOwner) => {
    if (!options.projectReference) throw hostErrors.project_connection_unavailable("Project connection catalog not configured", { key: "common.error.unavailable" });
    const reference = await options.projectReference(owner.project_id); await initialize();
    if (prologue?.mcpLibrary) await externalMcp.refresh(reference, "prologue", prologue.mcpLibrary, owner);
  };
  const ownerOf = ({ project_id, plugin_id, install_id, actor_id }: HostPluginCaller) => ({ project_id: project_id!, plugin_id, install_id, actor_id });
  const { projectReference } = options;
  const takers = projectReference && workTakers({ localHost: options.localHost, homeDirectory: options.homeDirectory ?? resolveConfiguredHome(), project: projectReference });
  const resumeAgents = (caller: HostPluginCaller) => {
    const { project_id, plugin_id, install_id } = caller;
    if (!project_id || !options.prologue) return;
    const store = options.localHost.assistantStore;
    void started.then(() => {
      if (disposed || caller.signal?.aborted) return;
      if (store && caller.declaration.manifest.agent) inHostContext(() => bindPluginDispatches(caller, project_id, options.homeDirectory ?? resolveConfiguredHome(), agentHost, store, () => assertMayStart(caller), async () => (await preparePluginAgent(options, caller)).authority, takers, works));
      agentHost.adapter("prologue").collaboration?.ownerRuns({ project_id, plugin_id, install_id });
    });
    if (!store || !caller.declaration.manifest.agent) return;
    inHostContext(() => recoverPluginSubagents(caller, agentHost, started, store,
      async () => ({ ...(await preparePluginAgent(options, caller)).authority, assertMayStart: () => assertMayStart(caller) })));
  };
  const goPluginOn: AgentHostComposition["goOn"] = async (caller, session, control) => {
    await initialize();
    const { authority } = await preparePluginAgent(options, caller, { conversation: true });
    // Asked now, again before the start, and once more in the step that hands it over.
    const assertCurrent = () => { control.assert_authority_current(); assertMayStart(caller); };
    const beforeEffect = async () => { await control.beforeEffect(); assertCurrent(); };
    await beforeEffect();
    return goOn(agentHost, session, ownerOf(caller), { ...authority, beforeStart: beforeEffect, assertBeforeStart: assertCurrent });
  };
  const taking: AgentHostComposition["taking"] = async (caller, control, work, round = { conversation: true }) => {
    await initialize();
    const { authority, workspaces, output } = await preparePluginAgent(options, caller, round), conversations = agentHost.dispatches(ownerOf(caller)), adapter = agentHost.adapter("prologue");
    if (!conversations || !adapter.withEffect) throw new ActionError("actions.unavailable", "Conversations of this installation are not served", { text_key: "common.error.unavailable" });
    const folders = workspaces.filter(one => authority.authorizedDirectories.includes(one.canonical_path)), folder = folders.find(one => one.workspace_id === output?.workspace_id) ?? null;
    return adapter.withEffect({ beforeEffect: control.beforeEffect, assert_current: control.assertCurrent }, () => work({ conversations, control, words: suppliedWords(caller), folders, folder, ready: async () => (await adapter.health()).ok,
      authority: { ...authority, beforeStart: control.beforeEffect, assertBeforeStart: () => { control.assertCurrent(); caller.assertActive(); assertMayStart(caller); } } }));
  };
  const works: AgentWorks = new AgentWorks({ homeDirectory: options.homeDirectory ?? resolveConfiguredHome(), agentHost, ready: initialize, takers, project: projectReference, permissions: () => permissions, hosted: () => options.localHost.lifecycle?.() ?? "running", taking,
    unattended: ({ plugin_id, project_id }, work) => unattendedGrant(homePermissionServiceFor(options.homeDirectory ?? resolveConfiguredHome()), project_id, plugin_id, work)?.createdAt ?? null });
  return { resumeAgents, goOn: goPluginOn, taking, works, charactersCatalog: runtime => charactersCatalog(options, agentHost, initialize, runtime), agentHost, pluginReviews, inference, savedHistory: { async read(id, owner, authorize) { authorize(); await initialize(); authorize(); if (!prologue) throw hostErrors.agent_runtime_unavailable("Session history service not configured", { key: "common.error.unavailable" }); return prologue.savedHistory.read(id, owner, authorize); } }, restoreExternalMcp, refreshExternalMcp, holdExternalMcpTool: externalMcp.holdTool, browserHandedBack, activeRunCount: () => prologue?.activeRunCount() ?? 0, mcpLibrary: async () => { await initialize(); return prologue?.mcpLibrary; }, get ready() { return initialize(); }, started, dispose() {
    if (disposal) return disposal;
    disposed = true;
    closing.abort();
    offUnsandboxedRevoked?.();
    works.dispose();
    unregister();
    externalMcp.close();
    return disposal = (async () => {
      await ready?.catch(() => undefined);
      await initialization?.close();
      agentHost.reviews.close();
    })().catch(error => { disposal = undefined; throw error; });
  } };
}

type PrologueNodeAdapter = Awaited<ReturnType<typeof createPrologueNodeAdapter>>;

function registerAgentCompositionActions(
  options: AgentHostCompositionOptions,
  agentHost: AgentHost,
  externalMcp: ReturnType<typeof createExternalMcpDirectory>,
  initialize: () => Promise<void>,
  ownInference: () => Promise<PrologueInferenceClient>,
  currentPrologue: () => PrologueNodeAdapter | undefined,
  assertMayStart: (caller: HostPluginCaller) => void,
): () => void {
  const unregisterHost = registerAgentHostCapabilities<MolisWorkProjectRuntime>(
    {
      register: (definition, handler) => { // Every Agent Host entry is an action (R8); passive round facts only read an already-started runtime.
        const started: typeof handler = async (project, input, invocation) => {
          if (definition.capability_id !== agentHostCapabilities.readFinishedRuns.capability_id) await initialize();
          return handler(project, input, invocation);
        };
        return options.localHost.registerAction(definition, started);
      },
    },
    {
      agentHost: () => agentHost,
      originalInput: (_runtime, caller) => suppliedWords(caller).offered,
      relayedInput: (_runtime, caller) => suppliedWords(caller).relayed,
      authority: async (runtime, pluginId, caller) => ({ ...await startAuthority(runtime, pluginId, options, caller, { conversation: true }), ...(caller ? { assertMayStart: () => assertMayStart(caller) } : {}) }),
      projectId: runtime => runtime.project_id,
      readableRun: async (runtime, run) => run.activity.some(step => step.capability || step.child_run)
        ? (await runReader(options.localHost, options.homeDirectory ?? resolveConfiguredHome(), { project_id: runtime.project_id, storage_key: runtime.store.path }))(run) : run,
      takeBack: (runtime, run, undoId, press) => takeBack(options.homeDirectory ?? resolveConfiguredHome(), runtime.project_id, run, undoId,
        asPresser(options.localHost, { project_id: runtime.project_id, storage_key: runtime.store.path }, press), () => { press.assertAuthorityCurrent(); }),
      mcpChanged: (runtime, runtimeId, library, owner, check) => externalMcp.sync(runtime, runtimeId, library, owner, check),
      answerAside: (runtime, aside, invocation) => answerAside({ homeDirectory: options.homeDirectory ?? resolveConfiguredHome(), resolveInference: ownInference }, aside,
        {
          signal: invocation.signal,
          beforeDispatch: () => invocation.beforeEffect(),
          origin: hostTextOrigin({
            project_id: invocation.plugin?.project_id ?? runtime.project_id,
            ...(invocation.plugin?.actor_id ? { actor_id: invocation.plugin.actor_id } : {}),
            ...(invocation.plugin?.install_id ? { install_id: invocation.plugin.install_id } : {}),
            ...(invocation.call_id ? { call_id: invocation.call_id } : {}),
          }),
        }),
      writeCheckers: async runtime => ({ workspaces: await workspaceGrants(options, runtime.project_id), store: keptWriteCheckers(currentPrologue()) }),
    },
  );
  return unregisterHost;
}

function createPluginReviewsPorts(
  options: AgentHostCompositionOptions,
  agentHost: AgentHost,
  initialize: () => Promise<void>,
  currentPrologue: () => PrologueNodeAdapter | undefined,
): PluginReviewsHostPorts {
  const afterStart = async <T>(read: () => T): Promise<T> => {
    await initialize();
    return read();
  };
  // A default location not made yet is no repository: reviews answer so without running (§3 「碰磁盘的调用方」).
  const made = async (projectId: string, workspaceId: string) => !options.prepareDirectory || (await options.prepareDirectory(projectId, workspaceId, "read")).exists;
  return {
    operations: () => afterStart(() => currentPrologue()?.pluginOperations),
    queue: () => afterStart(() => agentHost.reviews),
    runtime: () => afterStart(() => currentPrologue()),
    workspaces: projectId => workspaceGrants(options, projectId),
    defaultDirectory: async projectId => options.workspaceFor(projectId),
    writable: async projectId => (await runPlaces(options, projectId)).writable.map(item => item.workspace_id),
    made,
  };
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
  if (!prologue) throw hostErrors.agent_runtime_unavailable("Agent runtime not started for write checks", { key: "common.error.unavailable" });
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
 * Where a round may run in this project now (batch 113 D-10, SSC-15): its read-write folders, verified, and the Host's own worktrees of
 * its default directory. A read-only folder is read, never run in: it is named only so a request for it is refused as read-only.
 */
async function runPlaces(options: Pick<AgentHostCompositionOptions, "workspaceFor" | "directoriesFor" | "localHost">, projectId: string) {
  const found = await options.workspaceFor(projectId), chosen = found?.realpath_verified ? found : null;
  const listed = chosen && options.directoriesFor ? await options.directoriesFor(projectId) : undefined;
  const writable: readonly ProjectWorkspaceRef[] = listed
    ? listed.directories.filter(row => row.access === "read_write" && row.realpath_verified)
    : chosen ? [chosen] : [];
  const directories = chosen && listed ? { revision: listed.revision, default: { workspace_id: chosen.workspace_id, canonical_path: chosen.canonical_path },
    folders: listed.directories.map(row => ({ workspace_id: row.workspace_id, canonical_path: row.canonical_path, access: row.access })),
    instructions_trusted: listed.instructions.trusted } : undefined;
  return { default: chosen, writable, directories,
    worktrees: (): Promise<readonly AgentHostWorktree[]> => Promise.resolve(chosen ? derivedWorktrees(options.localHost, projectId, chosen.canonical_path) : []) };
}

/**
 * The derived directories plugins allocated of the default directory (Git's writers among them), read from the directory tree that is
 * their only registry (git-plugin-contract-design §2(c)); an installation stopped or removed has none a round may run in.
 */
function derivedWorktrees(host: Pick<HostPluginReach, "projectPluginInstalls">, projectId: string, outputPath: string): readonly AgentHostWorktree[] {
  return readDerivedDirectories(outputPath, host.projectPluginInstalls(projectId)).map(row => ({ worktree_id: row.worktree_id, canonical_path: row.canonical_path }));
}

type RoundHost = Pick<HostActionClients & HostActionDirectory, "inspectActions" | "actionClient" | "homeActionClient"> & Partial<Pick<HostAuthorizationAccess, "permissions">>;

/** Filter the live catalog at discovery, invocation and every authority recheck. */
function scopedRoundHost(host: RoundHost, accepts: (view: ActionView) => boolean): RoundHost {
  return {
    inspectActions: async (caller, reference) => reference
      ? (await host.inspectActions(caller, reference)).filter(accepts)
      : [],
    actionClient: (reference, preparePlugins) => host.actionClient(reference, preparePlugins),
    homeActionClient: () => host.homeActionClient(),
    get permissions() { return host.permissions; },
  };
}

/** A project command on the provider's own data. External work can also be declared on a local_write via its services. */
function isLocalReport(view: Pick<ActionView, "operation" | "action">): boolean {
  const action = view.action;
  return view.operation === "command" && action.effect === "local_write" && action.scope === "project" && !action.space && !action.external
    && action.audiences.includes("agent") && !action.required_actions?.length && !action.required_roles?.length
    && !action.agent_scenario?.review && !action.requires_trusted_decision && action.execution?.cost !== "metered"
    && action.permissions.every(permission => {
      const service = hostServiceEffect(permission);
      return permission === "storage:private" || service === "read"
        || (service === undefined && permission !== "actions:invoke" && permission !== ACTIONS_DELEGATE_PERMISSION);
    });
}

/** The report has its own one-action catalog. The round's ordinary gateway and child rounds cannot use it. */
async function bindRoundReport(host: RoundHost, owner: HostPluginCaller, project: LocalHostProjectReference, actor: ActionCallContext, report: PluginRoundReport) {
  const ref = report.reference;
  const source = scopedRoundHost(host, view => view.capability_id === ref.capability_id && view.provider.provider_id === ref.provider_id
    && view.provider.kind === "plugin" && view.provider.plugin_id === owner.plugin_id && view.provider.plugin_install_id === owner.install_id
    && view.provider.project_id === project.project_id && isLocalReport(view));
  const authorize = (signal?: AbortSignal) => authorizeMcpAction(source, { ...actor, signal }, ref, project, report.beforeEffect, report.assertCurrent);
  const { service, context } = await authorize();
  const view = await service.discoverOne(context, ref);
  if (!view) throw new ActionError("actions.forbidden", "Report action is not an authorized project write", { text_key: "common.error.forbidden" });
  if (!view.availability.available) throw actionErrorFromAvailability(view.availability);
  return { view, async submit(input: unknown, signal: AbortSignal) {
    await report.beforeEffect();
    const live = await authorize(signal);
    const output = await live.service.invoke({ ...live.context, plugin_round_report: ref }, ref, input);
    live.context.assert_authority_current?.(ref);
    report.accept(output);
    return output;
  } };
}

async function preparePluginAgent(options: AgentHostCompositionOptions, caller: HostPluginCaller, round: PluginRoundKind = {}) {
  const { report } = round;
  caller.assertActive();
  if (!caller.project_id || !options.projectReference) throw new ActionError("actions.unavailable", "Agent requires a project connection catalog", { text_key: "common.error.unavailable" });
  if (report) {
    const manifest = caller.declaration.manifest;
    const declared = manifest.actions?.find(action => action.capability_id === report.reference.capability_id);
    if (!declared || !isLocalReport(declared) || manifest.local_access?.files || manifest.local_access?.network) {
      throw new ActionError("actions.forbidden", "Invalid plugin report command scope", { text_key: "common.error.forbidden" });
    }
  }
  const reference = await options.projectReference(caller.project_id);
  caller.assertActive();
  const authority = await options.localHost.withProject(reference, runtime =>
    startAuthority(runtime, caller.plugin_id, options, caller, round));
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
    ? structuredClone(invocation.caller.original_input) : undefined;
}

/** Whose words the plugin action that runs now carries for a supplement: the person's own that opened it, and those a page wrote for them. */
function suppliedWords(caller: HostPluginCaller | undefined): SuppliedWords {
  const original = currentOriginalInput(caller), handed = executorDelivery(caller);
  return { ...(original ? { offered: { ...original, delivery: handed?.supplement } } : {}), ...(handed?.relayed ? { relayed: handed.relayed } : {}) };
}

const hostRevocations = new WeakMap<AbortSignal, AbortSignal>();

/**
 * How the stop of a round's plugin reaches the round (C-09): a disable, an uninstall or a lost grant while the Host runs cancels it at
 * once. The Host's own close stops every plugin before the Agent runtime, whose shutdown parks a round waiting on an answerable question
 * (prologue-recovery); that stop is not a revocation and does not cancel the round. Dispatch stays refused either way (`assertBeforeDispatch`).
 * One derived signal per caller, so the rounds and reads of a long-lived installation add no listeners.
 */
function revokedUnlessHostClosing(signal: AbortSignal, localHost: Pick<HostProjects, "lifecycle">): AbortSignal {
  let revoked = hostRevocations.get(signal);
  if (!revoked) {
    const controller = new AbortController();
    const follow = () => { if (localHost.lifecycle && localHost.lifecycle() !== "running") return; controller.abort(signal.reason); };
    if (signal.aborted) follow(); else signal.addEventListener("abort", follow, { once: true });
    hostRevocations.set(signal, revoked = controller.signal);
  }
  return revoked;
}

/**
 * Who starts a round of a plugin's conversation, which says whether it may use the side panel: the person's own action, who is then there to
 * watch; or a job of the plugin's, whatever its name, which gets the panel only as the platform has that session go on (`roundPanel`). Nobody
 * for a request handed over on a schedule (`unwatched`), an Agent's call, or a start outside every action and job. The Assistant's own rounds are asked about by
 * `roundGetsSidePanel`.
 */
export function startedBy(invocation: { readonly job: string } | { readonly definition: unknown; readonly caller: ActionCallContext } | undefined, unwatched: boolean): "person" | "job" | undefined {
  if (!invocation) return undefined;
  if ("job" in invocation) return "job";
  return isDirectHuman(invocation.caller) && !unwatched ? "person" : undefined;
}

/**
 * Whether nobody is there where a plugin has a round start: on a schedule, in its own job, outside every call, or in a call that neither the person nor an AI
 * makes. What an AI starts is as the round behind it was, which comes with the work (`setOffByItself`).
 */
function nobodyThere(invocation: Parameters<typeof startedBy>[0], unwatched: boolean): boolean {
  if (unwatched || !invocation || "job" in invocation) return true;
  const { caller } = invocation;
  return caller.principal.kind !== "human" && caller.audience !== "agent" && setOffByPluginPage(caller) === undefined;
}

/**
 * What sort of round is prepared. `conversation`: one of the plugin's own conversations (`agent.run.start`, `goOn`), the only sort that may be given the
 * side panel. The rest is of a piece of the plugin's work (`services.agents`): `reads` for a role that only reads, whose gateway then gives it what the
 * project's enabled parts offer to read, or nothing (`false`); `report`, bound apart from that to a single command of the installation for that round (2026-12-10);
 * `turn_context`, optional page/selection/object/work-subject context for non-Assistant rounds; and whose piece of work it is.
 */
export interface PluginRoundKind { conversation?: true; reads?: boolean; report?: PluginRoundReport; pieces_of_work?: ActionCallContext["pieces_of_work"]; turn_context?: TurnContextStarter }

/** Inherits page, selection, open object and work subject from the starting action call (never a background job) merged with explicit round context. */
export function resolveTurnContextStarter(
  outer: PluginContextReader | undefined,
  explicit: TurnContextStarter | undefined,
): TurnContextStarter | undefined {
  const page = explicit?.page ?? outer?.page;
  const selection = explicit?.selection ?? outer?.selection;
  const object = explicit?.object ?? outer?.object;
  const work_subject = explicit?.work_subject !== undefined
    ? explicit.work_subject
    : outer?.work
      ? async (reader: string) => (await outer.work!({}, reader))?.subject ?? null
      : undefined;
  if (!page && !selection && !object && work_subject === undefined) return undefined;
  return {
    ...(page ? { page } : {}),
    ...(selection ? { selection } : {}),
    ...(object ? { object } : {}),
    ...(work_subject !== undefined ? { work_subject } : {}),
  };
}

async function startAuthority(
  runtime: MolisWorkProjectRuntime,
  pluginId: string,
  options: AgentHostCompositionOptions,
  caller?: HostPluginCaller,
  { conversation, reads, report, pieces_of_work, turn_context }: PluginRoundKind = {},
): Promise<AgentStartAuthority> {
  const { localHost, homeDirectory } = options;
  const locale = currentCallLocale(caller) ?? modelRoundLocale(homeDirectory);
  // A round's own calls are the plugin's that started it (113 W1-e), never the assistant's; the Characters listing, which no plugin
  // started, reads as the Host itself.
  const roundPrincipal: CallPrincipal = caller ? { kind: "plugin", plugin_uuid: caller.plugin_id } : { kind: "system" };
  // A plugin's Agent declarations come only from its running activation (PG-051 RAC-195). A call without one (the Characters host
  // listing actions) gets none: it lists what it may call, and a run of a plugin role finds no role and is refused.
  const declared = caller ? { manifest: caller.declaration.manifest.agent, prompts: pluginPrompts(caller.declaration) } : undefined;
  const manifest = caller?.declaration.manifest ?? shippedOwnerManifest(pluginId);
  // The Host's role resolver, for every plugin whose Agent runs here: for the role the person chose, which one the declaration keeps
  // (`own_role_only`) refuses where the round starts, and for a role its own round hands a part of the work to.
  const pluginRoles = caller && manifest?.agent ? projectPluginRoles(homeDirectory ?? resolveConfiguredHome(), runtime.project_id,
    pluginInstallRecords(runtime.store.db), () => localHost.shelf?.records() ?? []) : null;
  const original = currentOriginalInput(caller);
  const places = await runPlaces(options, runtime.project_id);
  const reference = { project_id: runtime.project_id, storage_key: runtime.store.path };
  const projectRecord = caller ? pluginInstallRecords(runtime.store.db).get(caller.install_id) : undefined;
  const record = caller ? projectRecord ?? localHost.shelf?.installation(caller.install_id) ?? null : null;
  // Whose attachments a round's pictures are: this installation's, in this project, or in the Home for a Home-level one (as its materials client keeps them).
  const attachmentOwner = caller ? { plugin_id: pluginId, install_id: caller.install_id, project_id: projectRecord ? runtime.project_id : null } : null;
  const named = currentNamedSkills(caller);
  const handed = executorDelivery(caller);
  // The round's number: the call that starts it (agent.run.start), else a new one. The Runtime calls its tools later, in its own loop,
  // outside that call, so the number goes into every tool call's context instead of being read from the scope.
  const callId = currentCallId() ?? newCallId();
  // The installation's own running call this start or check is made in, as every call the plugin makes keeps it (`plugin-actions-client.ts`
  // `dependencyCaller`): the plugins it came through stay in the question (C-11) and the installations whose artifacts it may read stay
  // as they were, so what the Host reads for it is never wider than the plugin's own call.
  const invocation = currentPluginInvocation(), outer = invocation && invocation.install_id === caller?.install_id ? invocation : undefined;
  const behind = workBehind(pieces_of_work ? { pieces_of_work } : outer?.caller), narrowed = reads !== undefined || report !== undefined;
  const starterContext = resolveTurnContextStarter(outer && "definition" in outer ? outer.caller.context_reader : undefined, turn_context);
  const starter = startedBy(invocation, !!handed?.scheduled);
  const instruction = handed?.scheduled ?? handed?.pageInstruction;
  const holds = servicePermission(() => localHost.permissions?.service, projectRecord ? runtime.project_id : null);
  // The installation's own call with its own grants: how a round reads as the plugin that starts it, never as the round or the person.
  const asPlugin: ActionCallContext | undefined = caller && record ? { actor_id: caller.actor_id, project_id: runtime.project_id, audience: "plugin", principal: roundPrincipal,
    // What the installation holds now, as the permission service answers it in its space (perm-11b).
    permissions: carriedPermissions(record.grants, permission => holds(record, permission)),
    host_plugin: caller, plugin_install_id: caller.install_id, call_id: callId, locale, ...enclosingPluginsOf(outer?.caller, pluginId), ...artifactReadCallers(outer?.caller, caller) } : undefined;
  // A read of the person's picks ends when the plugin stops or when the call that asked for it does.
  const readSignals = [caller?.signal, outer?.signal].filter((signal): signal is AbortSignal => signal !== undefined);
  const readSignal = readSignals.length > 1 ? AbortSignal.any(readSignals) : readSignals[0];
  return {
    call_id: callId,
    ...(instruction ? { round_instructions: [instruction] } : {}),
    ...(handed?.task ? { executor_task: handed.task } : {}),
    ...(handed?.opened ? { conversationOpened: handed.opened } : {}),
    ...(handed?.tells ? { caller_tells: handed.tells } : {}),
    undone: session_ids => undoneFor(homeDirectory ?? resolveConfiguredHome(), session_ids),
    assertMemories: (round, ids) => assertMemories(localHost, { project_id: runtime.project_id, consumer: "agent", plugin_id: pluginId, ...round }, ids),
    reply_language: replyLanguage(locale),
    assertBeforeDispatch: () => {
      caller?.assertActive();
      if (localHost.lifecycle && localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Action runtime has closed", { text_key: "common.error.unavailable" });
    },
    ...(caller?.signal ? { revocationSignal: revokedUnlessHostClosing(caller.signal, localHost) } : {}),
    ...(original ? { original_input: original } : {}),
    ...(starterContext ? { turn_context: starterContext } : {}),
    // Read again before each look and act, so the person taking it back holds for a round under way.
    ...(conversation && record && starter && holds(record, AGENT_SIDE_PANEL_PERMISSION)
      ? { sidePanel: () => holds(record, AGENT_SIDE_PANEL_PERMISSION) } : {}),
    ...(starter ? { startedBy: starter } : {}), ...(nobodyThere(invocation, !!handed?.scheduled) ? { nobody_there: true as const } : {}), ...behind,
    ...(caller && record ? { sessionInstallation: {
      generation: record.installation_generation,
      ...(localHost.assistantStore ? {
        async childSlot(session, subject, grant) {
          const reservation = createHash("sha256").update(JSON.stringify([subject, session, grant.version])).digest("hex");
          return localHost.assistantStore!().dispatchSlots(LOCAL_PERSON_ACTOR_ID).slot(session, reservation, () => {
            caller.assertActive();
            grant.assertCurrent();
          }, null);
        },
      } : {}),
    } } : {}),
    // The pictures a round of this installation brings are its own attachments, read by the platform (audit §6).
    ...(attachmentOwner ? { attachmentImage: async ref => (await readConversationAttachment(homeDirectory ?? resolveConfiguredHome(), attachmentOwner, ref, { as: "image" })).image! } : {}),
    manifest: declared?.manifest ?? { roles: [] },
    // A round works in a read-write folder or one of the Host's worktrees of the default directory, never in a read-only folder (SSC-15).
    authorizedDirectories: places.writable.map(folder => folder.canonical_path),
    ...(places.directories ? { directories: places.directories } : {}),
    worktrees: places.worktrees,
    // Called by agent-host once a start in a folder was checked, never by listing: a default location is made only to be used.
    ...(options.prepareDirectory ? { prepareFolder: async (canonicalPath: string) => {
      const folder = places.writable.find(item => item.canonical_path === canonicalPath);
      if (folder) await options.prepareDirectory!(runtime.project_id, folder.workspace_id, "write");
    } } : {}),
    prompts: declared?.prompts ?? [],
    // A round reads the shared catalog as the plugin that starts it, with its own grants (§3.1); only the Skills the Host's own delegation
    // named are read as the person who named them. The named list is the one the Host bound to this call, never anything in its input.
    ...(caller && record && asPlugin ? roundSkills({ client: localHost.actionClient(reference), plugin: asPlugin,
      ...(named?.named.from === "host" ? { delegated: { refs: named.named.refs, person: { actor_id: named.person.actor_id,
        project_id: runtime.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [SKILLS_READ_PERMISSION], call_id: callId, locale } } } : {}),
      named: named?.named.refs ?? [], consumer: skillConsumerOf(pluginId, runtime.project_id, homeDirectory) }) : {}),
    // The person's picks for a round are read as the plugin itself would read them: the same two actions, with its own call and grants.
    ...(caller && asPlugin ? { materialReaders: pluginMaterialReaders(bindActionClient(localHost.actionClient(reference), () => ({ ...asPlugin, ...(readSignal ? { signal: readSignal } : {}) })), readSignal),
      sourceStands: pluginSourceStands(bindActionClient(localHost.actionClient(reference), () => ({ ...asPlugin, ...(caller.signal ? { signal: caller.signal } : {}) }))) } : {}),
    mcp_owner: { project_id: runtime.project_id, plugin_id: pluginId },
    space: () => {
      try { return spacePlugins(runtime.project_id, homeDirectory ?? resolveConfiguredHome()); }
      catch (error) { hostLog.warn("agent-host", "space_plugins_unreadable", error, { project_id: runtime.project_id }); throw error; }
    },
    connectedServices: () => {
      try { return connectedAccountServices(homeDirectory ?? resolveConfiguredHome()); }
      catch (error) { hostLog.warn("agent-host", "connected_services_unreadable", error, { project_id: runtime.project_id }); throw error; }
    },
    actions: async (runtimeId, { validate, session, skillRound, memory, context, pieces_of_work } = {}) => {
      // A round says whose work it is itself; a look outside of any goes by the call it is made in.
      const forWork = pieces_of_work ? pieces_of_work.length ? { pieces_of_work } : {} : behind;
      const runtimeMemory = memory ? { plugin_id: pluginId, current_scene: memory.current_scene, spaces: [...memory.spaces] } : undefined;
      // `actor_id` selects the Agent's grants in this project. `principal` keeps the originating plugin, whose live permission decision
      // must also allow every action. A read-only round admits project reads and registered Home MCP tools only. The session is checked by the Host,
      // never one read from the request or the tool input: it scopes what the tools write and who is recorded as author (`agent:<runtime>:<session>`).
      const source = narrowed ? scopedRoundHost(localHost, view => reads === true && view.operation === "query"
        && view.action.effect === "read" && (view.action.scope === "project" || localHost.connectorMcp?.hasTool(view) === true)) : localHost;
      // `skill_round` is the Host's word about this round (§2.3): the grant resolution gets it, so the round's own reads of `system.skills` need
      // no separate 对外接入 grant, and the handler context gets it only on those calls. A tool call into any other
      // plugin's action never carries it, and nothing in the tool input can set it (S-skill-delegation §2.6). The round's memory scene and
      // class restrictions, and the selection a memory read is held to, travel the same way.
      // The text budget of the Skills the round picks for itself, from its model's window once the Runtime froze it (D-15; `budgetSkills`).
      let autoChars: number | undefined;
      // What it finds, checks and puts before the person includes what must be asked each time (C-08); only the call the person approved runs it.
      const asks = narrowed ? {} : { asks_person: true as const };
      const baseCaller = (signal?: AbortSignal, memorySelection?: { assert_current(): void }): ActionCallContext => ({
        actor_id: `agent:${runtimeId}`, call_id: callId,
        project_id: runtime.project_id, audience: "agent", principal: roundPrincipal, permissions: [], locale, ...forWork,
        ...(skillRound ? { skill_round: { ...structuredClone(skillRound), ...(autoChars === undefined ? {} : { auto_chars: autoChars }) } } : {}),
        ...(memorySelection ? { memory_context_selection: memorySelection } : {}), ...(runtimeMemory ? { runtime_memory: structuredClone(runtimeMemory) } : {}),
        ...(session ? { runtime_session_id: session.session_id, audit_actor_id: `agent:${runtimeId}:${session.session_id}` } : {}), ...(signal ? { signal } : {}),
        ...(context ? { context_reader: context } : {}),
      });
      // What the person can take back runs without asking them, as with the Assistant; not in a round held to less than that, nor where nobody was there to have it done.
      const store = localHost.assistantStore, changes = session && store && !narrowed && !wasSetOffByItself(forWork.pieces_of_work)
        ? new RoundChanges(homeDirectory ?? resolveConfiguredHome(), runtime.project_id, session.session_id, () => store().confirmAlways(LOCAL_PERSON_ACTOR_ID)) : undefined;
      const checkBefore = async () => { caller?.assertActive(); await validate?.(); caller?.assertActive(); };
      const checkSync = (signal?: AbortSignal, memorySelection?: { assert_current(): void }) => () => {
        caller?.assertActive(); signal?.throwIfAborted(); memorySelection?.assert_current();
        if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Action runtime has closed", { text_key: "common.error.unavailable" });
      };
      const current = async (signal?: AbortSignal, action?: ExactActionReference, memorySelection?: { assert_current(): void }, asking = true) => {
        const authorized = await authorizeMcpActions(source, { ...baseCaller(signal, memorySelection), ...(asking && asks) }, reference, checkBefore, checkSync(signal, memorySelection));
        return { ...authorized, context: action?.provider_id === SKILLS_PROVIDER_ID ? authorized.context : withoutSkillRound(authorized.context) };
      };
      const currentOne = async (action: ActionReference, signal?: AbortSignal, memorySelection?: { assert_current(): void }) => {
        const authorized = await authorizeMcpAction(source, { ...baseCaller(signal, memorySelection), ...asks }, action, reference, checkBefore, checkSync(signal, memorySelection));
        return { ...authorized, context: action.provider_id === SKILLS_PROVIDER_ID ? authorized.context : withoutSkillRound(authorized.context) };
      };
      const lookUp = async (action: ActionReference) => { const authorized = await currentOne(action); return authorized.service.discoverOne(authorized.context, action); };
      /** A change runs without asking only while its undo is offered as well: that is looked up with it. */
      const withUndo = async (view: ActionView | undefined) => {
        if (!changes || !view) return view;
        const { capability_id, provider: { provider_id } } = view, undo = RoundChanges.undoOf(view);
        changes.one({ capability_id, provider_id }, view);
        if (undo) changes.one(undo, await lookUp(undo).catch(() => undefined));
        return view;
      };
      return {
        ...(report && caller && session ? { bindRoundReport: () => bindRoundReport(localHost, caller, reference,
          { ...withoutSkillRound(baseCaller()), assert_authority_current: checkSync() },
          { ...report, beforeEffect: async () => { await checkBefore(); await report.beforeEffect(); } }) } : {}),
        budgetSkills: chars => { autoChars = chars; },
        discover: async () => { const authorized = await current(), views = await authorized.service.discover(authorized.context); return changes?.all(views) ?? views; },
        discoverOne: async action => withUndo(await lookUp(action)),
        ...(changes ? { direct: (view: ActionView) => changes.direct(view) } : {}),
        prepareReview: async (view, input, automaticPolicy) => {
          const held = await prepareMcpActionReview(localHost, { actor_id: `agent:${runtimeId}`, call_id: callId,
          project_id: runtime.project_id, audience: "agent", principal: roundPrincipal, permissions: [], locale, ...forWork, ...asks, ...(session ? { runtime_session_id: session.session_id, audit_actor_id: `agent:${runtimeId}:${session.session_id}` } : {}) }, view, input, reference,
          checkBefore, () => {
            caller?.assertActive(); if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Action runtime has closed", { text_key: "common.error.unavailable" });
          });
          if (automaticPolicy !== "reversible") return held;
          await withUndo(view);
          return { ...held, beforeEffect: async () => { await held.beforeEffect(); await withUndo(view); } };
        },
        invoke: async (action, input, signal, memorySelection, review, holdRead, step) => {
          memorySelection?.assert_current();
          const authorized = await current(signal, action, memorySelection, review !== undefined);
          const { context } = authorized, view = changes?.known(action);
          const output = await authorized.service.invoke({ ...context, reviewed_account: review?.reviewedAccount,
            ...(holdRead && context.skill_round ? { skill_round: { ...context.skill_round, hold_read: holdRead } } : {}),
            assert_authority_current: (ref, required) => {
              review?.assertCurrent(); context.assert_authority_current?.(ref, required);
            } }, action, input);
          if (view) changes!.made(view, input, output, step);
          return output;
        },
        check: async (action, input) => checkActionInput(await currentOne(action), action, input),
      };
    },
    ...(pluginRoles && caller ? { roles: () => spaceRoles(homeDirectory, caller.actor_id, runtime.project_id, pluginRoles), resolveCharacter: (choice, actorId) => resolveRoleCharacter(homeDirectory, actorId, runtime.project_id, choice, pluginRoles),
      readCharacter: (version, actorId) => readCurrentRole(homeDirectory, actorId, runtime.project_id, version, pluginRoles) } : {}),
    // The platform memory under the Agent work switch: the person's and this project's, where they apply.
    memory: (task, context) => memoryForAgentRun(localHost, { project_id: runtime.project_id, session_id: context.session_id, task, plugin_id: pluginId,
      ...(manifest?.memory_scene ? { memory_scene: manifest.memory_scene } : {}), ...(context.character ? { character: context.character } : {}),
      // The use is named by the plugin doing the work: the person's request is never cut into a label (decision 91).
      used_for: manifest?.name ?? pluginId }),
  };
}

/** An input checked as dispatch will check it, against the action as this grant discovers it now; runs nothing. */
async function checkActionInput(authorized: { context: ActionCallContext; service: Pick<ActionClient, "discover"> & Partial<Pick<ActionClient, "discoverOne">> }, reference: ExactActionReference, input: unknown): Promise<void> {
  const view = await exactActionView(authorized.service, authorized.context, reference);
  if (!view) throw new ActionError("actions.missing", "The original Agent action is no longer accessible", { text_key: "workbench.agent-review.operation-missing" });
  assertActionInput(view.action.input_schema, input);
}

/** The round's `skill_round` stays on the Host's own `system.skills` calls: no other action's handler sees it (§2.6, S-skill-delegation). */
function withoutSkillRound(context: ActionCallContext): ActionCallContext {
  if (context.skill_round === undefined) return context;
  const rest = { ...context };
  delete rest.skill_round;
  return rest;
}

/** The catalog query that answers "which directory is this project bound to": its directories, with the default marked. */
export interface WorkspaceLookupPorts {
  projectDirectories(projectId: string): { directories: readonly (ProjectWorkspaceRef & { default: boolean })[] };
}

/**
 * The project's default working directory: where what names no folder reads, writes and runs (batch 113 D-10, SSC-17).
 * Every registered project has exactly one; a project in the recycle bin lists none, and gets null.
 */
export function workspaceRefFor(
  ports: WorkspaceLookupPorts,
  projectId: string,
): ProjectWorkspaceRef | null {
  const chosen = ports.projectDirectories(projectId).directories.find(entry => entry.default);
  return chosen ? { workspace_id: chosen.workspace_id, canonical_path: chosen.canonical_path, realpath_verified: chosen.realpath_verified, display_name: chosen.display_name } : null;
}

function inferenceClient(initialize: () => Promise<void>, current: () => Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined): PrologueInferenceClient {
  const get = async () => { await initialize(); const adapter = current(); if (!adapter) throw hostErrors.inference_unavailable("Prologue inference service not configured", { key: "common.error.unavailable" }); return adapter.inference; };
  return {
    completeText: async input => (await get()).completeText(input),
    completeTextResult: async input => (await get()).completeTextResult(input),
    generateImages: async input => (await get()).generateImages(input),
    transcribe: async input => (await get()).transcribe(input),
    evaluateTypeSafe: async input => (await get()).evaluateTypeSafe(input),
    probeModel: async input => (await get()).probeModel(input),
  };
}

/**
 * A round's directory is still where it may run: a read-write folder, or one of the Host's worktrees of the default directory (SSC-15); a
 * prepared connection proves its own narrow, durable read grant. A worktree's after-write checkers are the default directory's: it is a
 * checkout of the same repository.
 */
function hostConditionChecks(options: AgentHostCompositionOptions): NonNullable<PrologueNodeAdapterOptions["checks"]> {
  const home = options.homeDirectory ?? resolveConfiguredHome();
  const runsIn = async (project: string, directory: string) => {
    const places = await runPlaces(options, project);
    const folder = places.writable.find(item => item.canonical_path === directory);
    if (folder) return folder.workspace_id;
    return places.default && (await places.worktrees()).some(tree => tree.canonical_path === directory) ? places.default.workspace_id : undefined;
  };
  // A draft of the Studio is no folder of a project: only the Studio says whether its team still works in it.
  const draft = (project: string, directory: string) => project === PERSONAL_SPACE_PROJECT_ID ? pluginStudioRoundsFor(options.localHost)?.holdFolder(directory) : undefined;
  return { directoryAuthorized: async (project, directory) => draft(project, directory) !== undefined || await runsIn(project, directory) !== undefined,
    workspaceAt: runsIn,
    holdCommandWorkspace: (project, id, directory, tree) => holdCommandWorkspace(options.localHost, project, id, directory, tree),
    holdWorkspaceDirectory: async (project, directory) => {
      const held = draft(project, directory);
      if (held) return held;
      const places = await runPlaces(options, project);
      const folder = places.writable.find(item => item.canonical_path === directory);
      if (folder) return holdCommandWorkspace(options.localHost, project, folder.workspace_id, directory);
      if (!places.default) return undefined;
      const tree = (await places.worktrees()).find(row => row.canonical_path === directory);
      if (!tree) return undefined;
      return holdCommandWorkspace(options.localHost, project, places.default.workspace_id, directory, tree.worktree_id);
    },
    owned: assistantConnectionCheckers(home, options.localHost), workAuthority: workAuthorityCheck(options.localHost) };
}

/**
 * Holds a command's folder for a lasting reuse: the read-write folder `id` of the project (or, with `worktree`, one of the Host's worktrees
 * of it). Bound to stable workspace identity and canonical realpath (`C-03`), never volatile inode/birthtime hashes (Decision 70).
 */
export async function holdCommandWorkspace(host: HostAuthorizationAccess & HostPluginReach, project: string, id: string, directory: string, worktree?: string) {
  const original = host.readAuthorizationFolder(project, id);
  if (!original?.folder || !original.folder.realpath_verified) return undefined;
  const output = original.folder.canonical_path, projectCurrent = host.holdAuthorizationProject(original.reference);
  if (!worktree && directory !== output) return undefined;
  const changed = () => new ActionError("actions.conflict", "Command directory, worktree or access changed", { text_key: "workbench.agent-review.error.command-location-changed" });
  // Asked of the folder the person allowed: a worktree lies beside it and is no folder of the project, so its own path is always refused.
  // That it is still this folder's worktree is `beforeEffect`'s to prove.
  const allowed = () => host.permissions?.service.check({
    scope: { kind: "partition", partitionId: project },
    subject: { kind: "assistant" },
    caller: { principal: { kind: "assistant" }, project_id: project },
    capability: capability.dirRead(id),
    effect: "read",
    resourcePath: output,
  })?.verdict === "allow";
  if (!allowed()) return undefined;
  const assertCurrent = () => {
    projectCurrent();
    const current = host.readAuthorizationFolder(project, id)?.folder;
    if (current?.workspace_id !== id || current.canonical_path !== output || !current.realpath_verified || !allowed()) throw changed();
    for (const folder of new Set([output, directory])) {
      let real: string, isDir: boolean;
      try { real = realpathSync.native(folder); isDir = statSync(folder).isDirectory(); }
      catch { throw changed(); }
      if (real !== folder || !isDir) throw changed();
    }
  };
  const beforeEffect = async () => {
    assertCurrent();
    if (worktree && !derivedWorktrees(host, project, output).some(row => row.worktree_id === worktree && row.canonical_path === directory)) throw changed();
    assertCurrent();
  };
  await beforeEffect();
  const identity = createHash("sha256").update(JSON.stringify([original.created, id, worktree, directory])).digest("hex");
  return { assertCurrent, beforeEffect, identity };
}

/**
 * The reads of a round's picks (`AgentStartAuthority.materialReaders`), with the starting plugin's own call: the actions and inputs the
 * plugin would use itself, so a pick it could not read itself is not read for it. A picked definition is found through the same
 * read-only symbols action the plugin's own picker lists them with (`workspace:read`; S-code-intelligence).
 */
function pluginMaterialReaders(actions: BoundActionClient, signal: AbortSignal | undefined): AgentMaterialReaders {
  return { materials: input => actions.invoke(materialsActions.read, input), knowledge: input => actions.invoke(knowledgeActions.read, input),
    symbols: input => actions.invoke(workspaceReadActions.symbols, input), ...(signal ? { signal } : {}) };
}

/**
 * Whether the plugin can still read a source an earlier round of its conversation was told of (`AgentStartAuthority.sourceStands`). Any
 * other piece than a file goes through the knowledge service, which refuses an archived or excluded one too, and keeps no record of a look.
 */
function pluginSourceStands(actions: BoundActionClient): NonNullable<AgentStartAuthority["sourceStands"]> {
  return ref => agentPickReadsMaterials(ref) ? actions.invoke(materialsActions.read, { ref, mode: "head" }) : actions.invoke(knowledgeActions.outline, { subject: ref.subject });
}

/** One round's reads of the shared catalog: what it may freeze, and the Skills its role works with. */
function roundSkills(readers: RoundSkillReaders) {
  return { skillCatalog: roundSkillCatalog(readers), roleSkills: roundRoleSkills(readers) };
}
