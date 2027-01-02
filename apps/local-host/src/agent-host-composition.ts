import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginContinuation, PluginJobControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import type { ProjectDirectories, ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentHostCapabilities, type AgentMcpLibrary, type AgentReviewRequest, type AgentRuntimeDescriptor, type AgentSkillOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { hostErrors, hostLog, repeatingFailure } from "@molis-ai/molis-work-host-base";
import {
  AgentHost,
  createPrologueNodeAdapter,
  followFolders,
  goOn,
  OutsideParts,
  registerAgentHostCapabilities,
  type AgentPromptResolver,
  type AgentStartAuthority,
  type PluginDispatches,
  type PrologueInferenceClient,
  type PrologueNodeAdapterOptions,
  type SuppliedWords,
} from "@molis-ai/molis-work-service-agent-host";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { createExternalMcpDirectory } from "@molis-ai/molis-work-service-connectors";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostTextOrigin } from "@molis-ai/molis-work-service-models";
import { isPlatformAgent } from "./agent-definitions/builtin-agents.js";
import {
  answerAside,
  prologueAdapterOptions,
  runPlaces,
  suppliedWords,
  wireStartedAgentRuntime,
  workspaceGrants,
} from "./agent-host-composition-helpers.js";
import { isLocalReport, startAuthority, type PluginRoundKind } from "./agent-host-start-authority.js";
import { AgentWorks } from "./agent-works.js";
import { answeredPlugins } from "./agent-works-store.js";
import { storedSandboxConsent } from "./board-permission.js";
import { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
import { mayWork } from "./may-run-agents.js";
import { tellReviews } from "./notifications/platform-notices.js";
import { keepPluginUp } from "./partition-plugin-hosts.js";
import { actionPermission, homePermissionServiceFor } from "./permission-host.js";
import { AGENT_RUN_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { asPresser, takeBack } from "./plugin-changes.js";
import type { PluginReviewsHostPorts } from "./plugin-reviews-service.js";
import { bindPluginDispatches, conversationsChanged, recoverPluginSubagents } from "./plugin-subagent-recovery.js";
import { unattendedGrant } from "./plugin-unattended.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { PrepareProjectDirectory } from "./project-capabilities.js";
import { projectGuidanceEntries } from "./project-guidance-actions.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { capabilityStepReader } from "./action-words.js";
import { projectActionLocaleReaders, runReader } from "./web-mcp-action-settings.js";
import { outsideTools } from "./outside-tools.js";
import { workTakers } from "./work-takers.js";

export { codeIntelligenceConfig } from "./directory-picker.js";
export { holdCommandWorkspace, resolveTurnContextStarter, startedBy, workspaceRefFor, type WorkspaceLookupPorts } from "./agent-host-composition-helpers.js";
export type { PluginRoundKind, PluginRoundReport } from "./agent-host-start-authority.js";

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
  /** The composition's own: the plugins given what comes of a conversation (`answeredPlugins`). */
  answered?(runtimeId: string, sessionId: string): Promise<ReadonlySet<string>>;
  /** The composition's own: work a round's action started that goes on by itself stands on that conversation's board (`PluginDispatches.followJob`). */
  followJob?(caller: HostPluginCaller, sessionId: string, view: ActionView, output: unknown, assertCurrent: () => void): Promise<void>;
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
export function composeAgentHost(given: AgentHostCompositionOptions): AgentHostComposition {
  const options: AgentHostCompositionOptions = { ...given, answered: (runtimeId, sessionId) => answeredPlugins({ homeDirectory: home, agentHost }, runtimeId, sessionId),
    // The change is made whatever becomes of this: the board then has no line for it, as before.
    followJob: async (caller, session_id, ...started) => { await agentHost.dispatches(ownerOf(caller))?.followJob(session_id, ...started).catch(error => { hostLog.warn("agent-host", "job_not_followed", error, { plugin_id: caller.plugin_id }); }); } };
  const permissions = options.localHost.permissions?.service;
  if (!permissions) throw new ActionError("actions.unavailable", "Agent Host requires the permissions service", { text_key: "common.error.unavailable" });
  const home = options.homeDirectory ?? resolveConfiguredHome();
  /** Whether a plugin's AI may work there now, up or asleep: one answer for who is started for a part, and for what of theirs ends. */
  const worksNow = (plugin: { readonly plugin_id: string; readonly project_id: string }) => mayWork(home, () => permissions, plugin);
  const agentHost = createAgentHostInstance(options, permissions, worksNow, () => works);

  let prologue: PrologueNodeAdapter | undefined;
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
      // A rejected start may still own resources. Finish that instance before creating another one.
      await initialization?.close();
      if (disposed) return;
      initialization = createPrologueNodeAdapter(prologueAdapterOptions(options, agentHost, permissions, consentToRunUnsandboxed()));
      const adapter = await initialization;
      if (disposed) return;
      prologue = adapter; agentHost.register(adapter);
      // A decision made while the Runtime was starting reaches it now: a withdrawal then had no Runtime to stop. From here on every
      // hand-over reads the store, so the last one leaves the Runtime as the store says.
      await adapter.setCommandSandboxConsent(consentToRunUnsandboxed());
      wireStartedAgentRuntime(home, agentHost, works, takers, worksNow, closing.signal);
      markStarted();
    })
      .catch(error => { ready = undefined; throw error; });
  };
  const ownInference = async () => {
    await initialize();
    if (!prologue) throw new ActionError("actions.model_required", "Drafting requires a text model", { text_key: "common.error.model-required" });
    return prologue.inference;
  };
  /** Every round of a plugin, its own start's and one the platform starts in its name, is asked for as `agent.run.start` is, and for `agent:run`, which the plugin declares: a person who took that back wants none of its rounds. */
  const permits = actionPermission(() => options.localHost.permissions?.service), { startRun } = agentHostCapabilities;
  const mayStart = ({ actor_id, project_id, plugin_id }: Pick<HostPluginCaller, "actor_id" | "project_id" | "plugin_id">) => permits({ actor_id, project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: plugin_id }, permissions: [] },
    { ...startRun, action: { ...startRun.action, permissions: [AGENT_RUN_PERMISSION] } }, { provider_id: HOST_PROVIDER_ID, title: "", kind: "system" });
  const assertMayStart = (caller: HostPluginCaller) => {
    if (!mayStart(caller)) throw new ActionError("actions.plugin_permission", "Plugin lacks an action grant", { text_key: "workbench.kernel.error.plugin-permission" });
  };
  // Connected external MCP tools join the project directory; they follow every list, save and connection change.
  const externalMcp = createExternalMcpDirectory({ localHost: options.localHost, homeDirectory: options.homeDirectory });
  const unregister = registerAgentCompositionActions(options, agentHost, externalMcp, initialize, ownInference, assertMayStart);
  const inference = inferenceClient(initialize, () => prologue);
  const pluginReviews = createPluginReviewsPorts(options, agentHost, initialize, () => prologue);
  const restoreExternalMcp = (reference: LocalHostProjectReference) => disposed ? Promise.resolve()
    : externalMcp.restore(reference, async runtimeId => { await initialize(); return agentHost.adapter(runtimeId).mcpLibrary; });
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
  const takers = projectReference && workTakers({ localHost: options.localHost, homeDirectory: home, project: projectReference });
  const line = options.localHost.assistantStore, lineOf = () => line!().dispatchSlots(LOCAL_PERSON_ACTOR_ID), outsideFailures = repeatingFailure("agent-host", "outside_part_failed");
  if (projectReference && line) {
    const parts = new OutsideParts({ host: async () => { await initialize(); return agentHost; }, slots: lineOf, failures: outsideFailures,
      mayWork: plugin => isPlatformAgent(plugin.plugin_id) || worksNow(plugin) !== false,
      tools: outsideTools({ localHost: options.localHost, project: projectReference, places: space => runPlaces(options, space) }) });
    agentHost.bindOutside(parts);
    const unfollow = followFolders(agentHost, lineOf, (run, error) => outsideFailures.failed(run, error));
    closing.signal.addEventListener("abort", () => { unfollow(); parts.close(); }, { once: true });
  }
  const resumeAgents = (caller: HostPluginCaller) => {
    const { project_id, plugin_id, install_id } = caller;
    if (!project_id || !options.prologue) return;
    const store = options.localHost.assistantStore;
    void started.then(() => {
      if (disposed || caller.signal?.aborted) return;
      if (store && caller.declaration.manifest.agent) inHostContext(() => bindPluginDispatches(caller, project_id, home, agentHost, store, () => assertMayStart(caller), async () => (await preparePluginAgent(options, caller)).authority, takers, works));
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
    return goOn(agentHost, session, ownerOf(caller), { ...authority, assertMayStart: () => assertMayStart(caller), beforeStart: beforeEffect, assertBeforeStart: assertCurrent });
  };
  const taking: AgentHostComposition["taking"] = async (caller, control, work, round = { conversation: true }) => {
    await initialize();
    const { authority, workspaces, output } = await preparePluginAgent(options, caller, round), conversations = agentHost.dispatches(ownerOf(caller)), adapter = agentHost.adapter("prologue");
    if (!conversations || !adapter.withEffect) throw new ActionError("actions.unavailable", "Conversations of this installation are not served", { text_key: "common.error.unavailable" });
    const folders = workspaces.filter(one => authority.authorizedDirectories.includes(one.canonical_path)), folder = folders.find(one => one.workspace_id === output?.workspace_id) ?? null;
    return adapter.withEffect({ beforeEffect: control.beforeEffect, assert_current: control.assertCurrent }, () => work({ conversations, control, words: suppliedWords(caller), folders, folder, ready: async () => (await adapter.health()).ok,
      authority: { ...authority, assertMayStart: () => assertMayStart(caller), beforeStart: control.beforeEffect, assertBeforeStart: () => { control.assertCurrent(); caller.assertActive(); assertMayStart(caller); } } }));
  };
  const works: AgentWorks = new AgentWorks({ homeDirectory: home, agentHost, ready: initialize, takers, project: projectReference, permissions: () => permissions, hosted: () => options.localHost.lifecycle?.() ?? "running", taking,
    unattended: ({ plugin_id, project_id }, work) => unattendedGrant(homePermissionServiceFor(home), project_id, plugin_id, work)?.createdAt ?? null });
  return { resumeAgents, goOn: goPluginOn, taking, works, charactersCatalog: runtime => charactersCatalog(options, agentHost, initialize, runtime), agentHost, pluginReviews, inference, savedHistory: { async read(id, owner, authorize) { authorize(); await initialize(); authorize(); if (!prologue) throw hostErrors.agent_runtime_unavailable("Session history service not configured", { key: "common.error.unavailable" }); return prologue.savedHistory.read(id, owner, authorize); } }, restoreExternalMcp, refreshExternalMcp, holdExternalMcpTool: externalMcp.holdTool, activeRunCount: () => prologue?.activeRunCount() ?? 0, mcpLibrary: async () => { await initialize(); return prologue?.mcpLibrary; }, get ready() { return initialize(); }, started, dispose() {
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

function createAgentHostInstance(
  options: AgentHostCompositionOptions,
  permissions: UnifiedPermissionService,
  worksNow: (plugin: { readonly plugin_id: string; readonly project_id: string }) => boolean | undefined,
  works: () => AgentWorks,
): AgentHost {
  // A round starts in its open project, so its reference is the open one; the catalog finds a project that is not open.
  const roundProject = async (projectId: string): Promise<LocalHostProjectReference | undefined> => {
    const open = options.localHost.projects().find(row => row.project_id === projectId && row.state !== "closing");
    return open ? { project_id: open.project_id, storage_key: open.storage_key } : await options.projectReference?.(projectId);
  };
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
      sentFor: (session_id): boolean => works().sentTo(session_id),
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
  return agentHost;
}

function registerAgentCompositionActions(
  options: AgentHostCompositionOptions,
  agentHost: AgentHost,
  externalMcp: ReturnType<typeof createExternalMcpDirectory>,
  initialize: () => Promise<void>,
  ownInference: () => Promise<PrologueInferenceClient>,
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
      takeBack: async (runtime, run, undoId, press) => {
        const home = options.homeDirectory ?? resolveConfiguredHome(), reference = { project_id: runtime.project_id, storage_key: runtime.store.path };
        const names = capabilityStepReader({ host: options.localHost, homeDirectory: home, projectReaders: await projectActionLocaleReaders(options.localHost, reference) });
        press.assertAuthorityCurrent();
        return takeBack(home, runtime.project_id, run, undoId, asPresser(options.localHost, reference, press), () => { press.assertAuthorityCurrent(); }, names);
      },
      mcpChanged: (runtime, runtimeId, library, owner, check) => externalMcp.sync(runtime, runtimeId, library, owner, check),
      answerAside: (runtime, aside, means, invocation) => answerAside(options, { resolveInference: ownInference }, runtime.project_id, invocation.plugin, aside, means,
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

function inferenceClient(initialize: () => Promise<void>, current: () => PrologueNodeAdapter | undefined): PrologueInferenceClient {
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
