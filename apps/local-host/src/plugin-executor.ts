import { withPersonNotices } from "./notifications/person-notices.js";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { ArtifactsApplicationApi, ProcessItemsApplicationApi } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, type ActionCallContext, type ExactActionReference, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { type PluginContinuation, type PluginDefinition, pluginErrors, type PluginExecutionControl, type PluginExecutor, type PluginInstallationCleanup, type PluginInstanceRecord, type PluginJobControl, type PluginManifest, type PluginPrivateStorage, type PluginRuntimeRepository, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginDevelopmentInput, PluginDevelopmentResult } from "@molis-ai/molis-work-contracts/platform/tooling";
import type { UiHostApi } from "@molis-ai/molis-work-contracts/platform/ui";
import { forgetDeclaredRulesIn, forgetInstallJudgmentsIn } from "@molis-ai/molis-work-module-judgment-rules";
import { definitionOrigin, installIdentity, loadDevelopmentLocalePacks, loadDevelopmentPlugin, outsidePluginAction, type PluginEventBus, type PluginHostEvents, type PluginInputGraph, type PluginInstance, type PluginLocaleReader, pluginRefusalDoor, PluginRuntime, type PluginSupervisor, readDevelopmentManifest, refuseLocaleProblems, StoppedServiceCalls } from "@molis-ai/molis-work-plugin-runtime";
import { format, inspectLocaleSet, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { activeLocale, hostLog, runDevelopmentText, runWithPluginText } from "@molis-ai/molis-work-host-base";
import { reconcileSkillSettings } from "./agent-definitions/instructions.js";
import { forgetAgentWorks } from "./agent-works-store.js";
import { closeInstallationMcpSessions, uninstallConnectionServices } from "@molis-ai/molis-work-service-connectors";
import { declaredActivationSync } from "./declared-plugin-sync.js";
import { pluginChanged, type PluginManifestView } from "./effective-plugin-manifests.js";
import { pluginAgentRuntime, pluginHomeFor, type PluginPlatformHome } from "./home-side.js";
import { HOST_CODE_OWNERS } from "./host-code-owners.js";
import { awaitPluginStopHook, type HostPluginDefinition, type PluginStopExecution } from "./installed-code-definition.js";
import { forgetInstallationAttachments } from "@molis-ai/molis-work-service-materials";
import { observationPluginDataCleared } from "./observation-host.js";
import { forgetAttentionHandlingEverywhere, forgetInstallationPlatformRecords, forgetPartitionAttentionHandling, forgetRetainedPlatformRecords } from "./partition-platform-services.js";
import { partitionPluginScope } from "./partition-plugin-scope.js";
import type { PluginDependencyCheck } from "./plugin-actions-client.js";
import { installedIn, type InstallHolders, type InstallScope, pluginHeldElsewhereExcluding, readHolders, sameInstallScope } from "./plugin-callers.js";
import { type HostSession, openHostSession } from "./plugin-host-services.js";
import { forgetPluginImageBindings, hasPluginImageBindings } from "./plugin-image-generation-service.js";
import { forgetPluginAgentDefinitions } from "./plugin-instructions.js";
import { type PluginOwnerFilesScope, removePluginOwnerFiles } from "./plugin-owner-files.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { refreshOnDelivery } from "./plugin-route-operations.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";
import { hasHostUiText, installHostUiText } from "./ui-text-provider.js";
import { noteRetained } from "./code-package.js";

/** A Home that could not be read (`holders` null) counts the installation as installed elsewhere: what it would take stays. */
function installedElsewhereExcluding(holders: InstallHolders, installId: string, excludeScopes: readonly InstallScope[]): boolean {
  return holders === null || holders.some(held => held.record.state !== "uninstalled"
    && held.record.install_id === installId
    && !excludeScopes.some(scope => sameInstallScope(held.scope, scope)));
}

/**
 * Runtime cleanup on uninstall: clears Skill settings, closes live MCP sessions (C-09), withdraws runtime platform records, and drops
 * retained data when `dataGoes` is true. Original-file registrations and account bindings are lasting authorizations keyed by plugin UUID
 * (Decision 70 / SLIM-03) and are NEVER cleared on uninstall or reinstall — only on explicit user revocation/unbind or project deletion.
 * The default rules the plugin declared and the judgments it recorded are data, not authorization: they go only when the data goes
 * (`dataGoes`, by default what the record says), never with an uninstall that keeps the data (RAC-503).
 * `holders` is the step's one read of the Home (`readHolders`), made by the entry that runs this: every decision here is taken on it.
 */
export function forgetInstallationRecords(scope: PluginOwnerFilesScope, record: PluginInstanceRecord, holders: InstallHolders, dataGoes: boolean = !record.retain_private_data): void {
  if (!scope.home) return;
  // An uninstallation is installed nowhere (the Home's one install row, BL-b47): its Skill settings go in every scope, the
  // Home's own layer included (a personal Skill pack's, user decision 2026-11-28).
  const settingsScope = record.state === "uninstalled" ? "home" : scope.project_id ?? "home";
  if (record.state === "uninstalled") uninstallConnectionServices(scope.home.directory, record.plugin_id);
  reconcileSkillSettings(scope.home.directory, settingsScope, record.install_id, null);
  void closeInstallationMcpSessions(scope.home.directory, record); // Its open MCP sessions close now, in every project (C-09).
  forgetInstallationPlatformRecords(scope.home.directory, record.install_id, scope.project_id, { dataGoes: false, installedElsewhere: true });
  if (dataGoes) void forgetRetainedInstallationRecords(scope.home.directory, scope.project_id, record, holders)
    .catch(error => hostLog.warn("plugins", "attachments_not_removed", error));
}

/**
 * Retained data in platform services goes with an uninstall that takes the data. `holders` is the
 * caller's one read of the Home (`readHolders`); a Home that could not be read keeps the rules and the person's settings.
 */
export function forgetRetainedInstallationRecords(home: string, projectId: string | null, record: PluginInstanceRecord, holders: InstallHolders): Promise<void> {
  const scope: InstallScope = projectId ? { kind: "project", project_id: projectId } : { kind: "home" };
  const excludeScopes = [scope];
  observationPluginDataCleared(home, record, projectId ?? undefined);
  withPersonNotices(home, false, notices => notices.all.forgetInstallation(record.install_id, projectId));
  forgetInstallationRules(home, record, projectId, holders, excludeScopes);
  if (projectId) {
    forgetInstallJudgmentsIn(home, record.install_id, projectId);
    // The person's handling of its Attention entries goes with its entries (batch 113 item 20).
    forgetPartitionAttentionHandling(home, projectId, record.plugin_id);
  } else {
    // A Home-level plugin's entries were in every partition its library was in: the handling goes from each of them.
    forgetAttentionHandlingEverywhere(home, record.plugin_id);
  }
  const installedElsewhere = installedElsewhereExcluding(holders, record.install_id, excludeScopes);
  forgetRetainedPlatformRecords(home, record.install_id, projectId ?? undefined, installedElsewhere);
  return forgetInstallationAttachments(home, record.plugin_id, record.install_id, projectId);
}

/**
 * The platform slots that name the default rules the plugin's uses declared go with this installation's data: the person chose to keep
 * none of it. The rules go only with the last installation: while the plugin is still installed (or kept) in another project or the Home,
 * they stay with whatever that installation put on them. A plugin that keeps its data leaves everything (the provider is gone, so nothing
 * calls them); a reinstall registers it again and finds them.
 */
function forgetInstallationRules(home: string, record: PluginInstanceRecord, projectId: string | null, holders: InstallHolders, excludeScopes: readonly InstallScope[]): void {
  const forgotten = forgetDeclaredRulesIn(home, record.plugin_id, projectId, pluginHeldElsewhereExcluding(holders, record.plugin_id, record.install_id, excludeScopes));
  if (forgotten && (forgotten.removed.length || forgotten.kept.length || forgotten.slots)) hostLog.debug("functions", "declared_rules_forgotten", { plugin_id: record.plugin_id, project_id: projectId, ...forgotten });
  if (forgotten?.kept.length) noteRetained(projectId, record.install_id, { kind: "declared_rule", reason: "other_holder" });
}

/**
 * What a plugin keeps in the Home that every partition it is enabled in shares: its image slots (by plugin UUID, RAC-2631). An uninstall that
 * keeps no data takes them once the installation is installed nowhere (a Home that cannot be read keeps them); the person's accounts and models
 * stay. `holders` is the uninstall's one read. The plugin's files are not decided here: its owner's go everywhere at once (S-64).
 */
export function forgetHomeChoicesOf(scope: PluginOwnerFilesScope, record: Pick<PluginInstanceRecord, "install_id" | "plugin_id">, holders: InstallHolders): void {
  if (!scope.home) return;
  if (scope.project_id !== null && (holders === null || installedIn(holders).has(record.install_id))) {
    // Kept because the Home could not be read: said to the person taking it off when there is an image slot to keep (user 2026-12-02). Another place
    // that still has it installed shares them; that is not said.
    if (holders === null && hasImageSlots(scope.home.directory, record)) noteRetained(scope.project_id, record.install_id, { kind: "image_slot", reason: "inventory_unavailable" });
    return;
  }
  forgetPluginImageBindings(scope.home.directory, record.plugin_id);
}

/** Whether the plugin has an image slot bound. A check that cannot tell counts as having one: what is kept is said. */
function hasImageSlots(home: string, record: Pick<PluginInstanceRecord, "install_id" | "plugin_id">): boolean {
  try {
    return hasPluginImageBindings(home, record.plugin_id);
  } catch (error) {
    hostLog.warn("plugins", "image_slots_unreadable", error, { install_id: record.install_id });
    return true;
  }
}

/** The synchronous install boundary: verify the KV owner is available before touching files, then finish the person's non-retaining cleanup. */
export function discardInstallationOwnerData(scope: PluginOwnerFilesScope, record: PluginInstanceRecord, cleanup: PluginInstallationCleanup, deleteInstallationData?: (installId: string) => void): void {
  if (!record.retain_private_data && !deleteInstallationData) throw pluginErrors.state_invalid("Cannot reinstall without installation storage cleanup", { key: "workbench.plugin-install.error.cleanup-unavailable" });
  if (scope.home) {
    // The folder named for its UUID only when it is this installation's (S-64, `cleanup.owner_files`), in the Home and every partition.
    if (cleanup.owner_files) removePluginOwnerFiles(scope.home.directory, record.plugin_id);
    // An uninstallation is installed nowhere (the Home's one install row), so its image slots in the Home go in any scope.
    forgetPluginImageBindings(scope.home.directory, record.plugin_id);
  }
  if (!record.retain_private_data) deleteInstallationData?.(record.install_id);
  // This discard's one read of the Home, for every decision its clean-up makes (B27-UN-02).
  forgetInstallationRecords(scope, record, scope.home ? readHolders(scope.home.directory, record.install_id) : null, true);
}

/** The partition's main SQLite library, used for platform services (approvals, notifications, source pull). */
export interface ProjectLibrary {
  readonly db: import("./plugin-database-client.js").PluginDatabaseConnection & { readonly inTransaction?: boolean; readonly open?: boolean };
  readonly path: string;
  readonly journal?: { readonly project_id: string; readonly actor_id: string; readonly writer: import("@molis-ai/molis-work-storage").LocalSqliteJournal };
}

export interface PluginHostExecutorOptions {
  project_id: string;
  actor_id: string;
  artifacts: ArtifactsApplicationApi;
  /** Exchange data plugins record for each other, kept out of the 成果库 (specs/artifact-positioning A2). */
  processItems: ProcessItemsApplicationApi;
  actions: { registry: SurfaceInstallRegistry;
    projectReaders?: import("./action-words.js").ActionLocaleReaders;
    client: import("@molis-ai/molis-work-contracts/platform/actions").SyncActionClient & import("@molis-ai/molis-work-contracts/platform/actions").ActionClient; project_id: string;
    /** This project's judgments: what `services.judgments` of a plugin that declares judgment uses is made from (S-89). */
    judgments?: import("./judgment-uses.js").ProjectJudgments;
    /** Composition-only metadata of the whole directory (what the Plugin Builder's catalog is made from). */
    inspect?(caller: import("@molis-ai/molis-work-contracts/platform/actions").ActionCallContext): Promise<readonly import("@molis-ai/molis-work-contracts/platform/actions").ActionView[]> };
  ui: UiHostApi;
  /**
   * The language files of a definition, registered for the text tools while its session is open and taken back when it is released
   * (specs/font-and-skin-system/a-section-contract.md §8.3). Absent, or `null` for a definition: it has none, and nothing is read or registered.
   */
  localePacks?(definition: PluginDefinition): PluginTextReader | null;
  /** The Home the platform reaches in process; absent or `null`: none (a developed plugin, a bare executor in a test). */
  home?: PluginPlatformHome | null;
  /**
   * What `services.reviews` asks of the Agent runtime (batch 109-2), for an executor whose Agent service is not the Home's own (a Host
   * composed without a Home side). Absent: the Home's single Agent runtime (`pluginAgentRuntime`), and no service without a Home.
   */
  reviewPorts?: () => import("./plugin-reviews-service.js").PluginReviewsHostPorts | undefined;
  /**
   * The (plugin, partition) instance this executor runs for the per-partition assembly: a plugin that declares `databases.partition` gets its
   * library at the scope's `<partition root>/libraries/<plugin_uuid>.db` and nowhere else (S-partition-isolation). Absent: such a plugin does not start.
   */
  partitionScope?: import("./partition-plugin-scope.js").PartitionPluginScope;
  /** The partition's main SQLite library, used for platform services. */
  projectLibrary?: ProjectLibrary | null;
  installations?: Pick<import("@molis-ai/molis-work-contracts/platform/plugin").PluginInstallationClient, "list" | "get">;
  /** Stands in for the Home's project catalog behind `services.projects` (S-96); absent: the catalog of `home` is read. */
  projects?: import("@molis-ai/molis-work-plugin-runtime").PluginProjectsPort;
  /** Test seam for `services.sourcePull`: the fetch its public-feed pulls go through. Production never passes it. */
  sourcePullFetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  /** Test seam for the Git executable used by repository snapshots. Production never passes it. */
  sourcePullGit?: import("./configured-sources.js").SnapshotGit;
  /** Test seam for `services.sourcePull.connector`: the Home's integration registry, with providers of the test's own. Production never passes it. */
  sourcePullIntegrations?: () => Promise<import("./integration-registry.js").IntegrationRegistry>;
  /**
   * The installation's record as the Runtime's repository holds it now. An activation's jobs read it before every write
   * (`services.background.keep`, PG-038); without it a job is refused, never trusted.
   */
  record?(installId: string): PluginInstanceRecord | null;
  privateStorageFor(context: Omit<PluginStartContext, "services">, manifest: PluginManifest): PluginPrivateStorage;
  /** The private KV owner's synchronous deletion port; required to reinstall a non-retaining uninstalled record. */
  deleteInstallationData?(installId: string): void;
  /**
   * Coordination services, attached after construction.
   *
   * They cannot be constructor arguments: the event bus and input graph need a
   * lifecycle, the lifecycle needs the Plugin Runtime, and the Runtime needs
   * this executor. `attach` is the one explicit seam that breaks that cycle
   * instead of hiding it behind a lazily-read global.
   */
  supervisor?: PluginSupervisor;
  events?: PluginEventBus;
  /** What the Host itself tells one installation (X-6). Never handed to a Plugin: only `stop` reaches it. */
  hostEvents?: PluginHostEvents;
  wiring?: PluginInputGraph;
  /** Whether an action a plugin calls is registered and ready in this project: what `services.actions.availability` asks. */
  dependencyCheck?: PluginDependencyCheck;
  /**
   * Opaque scope key stamped on this Plugin's outputs, so the Host can tell two
   * inputs belong to the same scope without reading business fields.
   */
  scopeKey?: string | null;
}

/** Trusted in-process Host composition, not an isolation boundary for arbitrary JavaScript. */
export class PluginHostExecutor implements PluginExecutor {
  private readonly sessions = new Map<string, { session: HostSession; definition: PluginDefinition }>();
  private readonly stoppedCalls = new StoppedServiceCalls();
  /** How each running activation was admitted (in process or sandboxed), captured at start: it decides how its stop is waited for (BL-367). */
  private readonly executions = new Map<string, PluginStopExecution>();
  private options: PluginHostExecutorOptions;

  constructor(options: PluginHostExecutorOptions) {
    this.options = options;
  }

  uninstalled(record: PluginInstanceRecord, cleanup: PluginInstallationCleanup): void {
    // One read of who still has it installed, for every decision this uninstall makes: what it kept, it said, and nothing later takes it (B27-UN-02).
    const holders = this.holders(record.install_id);
    forgetPluginAgentDefinitions(this.options.home, record.install_id);
    if (this.options.home) {
      const open = forgetAgentWorks(this.options.home.directory, record.plugin_id, this.options.project_id ?? null);
      pluginAgentRuntime(this.options.home)?.works.uninstalled(open);
    }
    // Local directory grants live in UPS keyed by `plugin_uuid` and survive uninstall/reinstall (Decision 70).
    // The installation owns its files by UUID across partitions. A data-discarding uninstall clears those roots (S-64).
    if (!record.retain_private_data) {
      if (this.options.home && cleanup.owner_files) removePluginOwnerFiles(this.options.home.directory, record.plugin_id);
      // Its image slots are the plugin's, in the Home: they go once no project has it installed (RAC-2631).
      forgetHomeChoicesOf({ home: this.options.home, project_id: this.options.project_id }, record, holders);
    }
    // Original-file registrations and account bindings are lasting authorizations (Decision 70 / SLIM-03) and survive uninstall/reinstall.
    // Runtime records, live MCP sessions (C-09), Skill settings, and (when `!retain_private_data`) retained data are cleared here.
    forgetInstallationRecords({ home: this.options.home, project_id: this.options.project_id }, record, holders);
  }

  /** This step's one read of the Home's installations (`readHolders`); none without a Home, where nothing it decides is reached. */
  private holders(installId: string) {
    return this.options.home ? readHolders(this.options.home.directory, installId) : null;
  }

  keptDataDiscarded(record: PluginInstanceRecord, cleanup: PluginInstallationCleanup): void {
    discardInstallationOwnerData({ home: this.options.home, project_id: this.options.project_id }, record, cleanup, this.options.deleteInstallationData);
  }

  /** How many service calls an instance's code made after it stopped, each doing nothing (BL-411); in memory, from this process. */
  stoppedServiceCalls(instance: PluginInstance): number {
    return this.stoppedCalls.count(instance);
  }

  /**
   * Bind the coordination services once they exist. Call it before starting any
   * Plugin: a Plugin that declared ports or events and starts without them
   * would silently run without the surfaces its Manifest promised.
   */
  attach(services: {
    supervisor?: PluginSupervisor;
    events?: PluginEventBus;
    hostEvents?: PluginHostEvents;
    wiring?: PluginInputGraph;
    dependencyCheck?: PluginDependencyCheck;
    scopeKey?: string | null;
  }): void {
    this.options = { ...this.options, ...services };
  }

  /** Host composition enters the current installation through its real issued Action client. */
  async invokeOwnedAction<Input, Output>(expected: { actor_id: string; project_id: string; plugin_id: string; install_id: string; installation_generation: string },
    reference: ExactActionReference, input: Input, control: PluginExecutionControl): Promise<Output> {
    const held = this.sessions.get(expected.install_id);
    const definition = held?.definition.manifest.actions?.find(action => action.capability_id === reference.capability_id);
    const check = () => {
      control.signal?.throwIfAborted();
      requireSynchronous(control.assert_authority_current?.());
      const record = this.options.record?.(expected.install_id), context = held?.session.context;
      if (!held || this.sessions.get(expected.install_id) !== held || !context || !record || record.state !== "running"
        || record.installation_generation !== expected.installation_generation || record.plugin_id !== expected.plugin_id
        || context.installation_generation !== expected.installation_generation || context.project_id !== expected.project_id
        || context.actor_id !== expected.actor_id || context.plugin_id !== expected.plugin_id
        || this.options.project_id !== expected.project_id || this.options.actor_id !== expected.actor_id
        || !definition || definition.operation !== "command" || !definition.action.audiences?.includes("plugin")
        || reference.provider_id !== context.provider_id)
        throw new ActionError("actions.provider_stopped", "Source installation or owned action is unavailable", { text_key: "workbench.capabilities.capability-selection-unavailable" });
    };
    check(); await control.beforeEffect(); check();
    const actions = held!.session.context.services?.actions;
    if (!actions) throw new ActionError("actions.unredeemed", "Source installation has no action entry point", { text_key: "common.error.unavailable" });
    const result = await outsidePluginAction(() => actions.invoke(definition!, input, { ...control,
      assert_authority_current: check, beforeEffect: async () => { await control.beforeEffect(); check(); } }));
    check(); return result as Output;
  }

  /** The plugin runs and is on record as running: what its Agent sessions left ready is taken up. Asked for any sooner, it is told that the plugin is not there. */
  resumeAgents(installId: string): void { this.sessions.get(installId)?.session.resumeAgents(); }

  async start(definition: HostPluginDefinition, context: PluginStartContext, openingPartition?: boolean) {
    const execution = definition.execution;
    const session = await openHostSession(this.options, definition, context, this.stoppedCalls);
    let started = false;
    try {
      const refusals = pluginRefusalDoor(pluginTextOwner(definition.manifest).prefix, context);
      const contribution = await runWithPluginText(context, () => session.starting(() => refusals.guard(() =>
        openingPartition && definition.startOnFirstUse
          ? definition.startOnFirstUse(session.context, async error => this.options.supervisor?.reportStartFailure(context, refusals.error(error)))
          : definition.start(session.context))));
      started = true;
      const delivered = refreshOnDelivery(declaredActivationSync(definition, session.context, contribution, session.syncLibrary),
        definition.manifest, session.context, this.options.project_id, this.options.home ? pluginPagesFor(this.options.home.directory) : undefined);
      this.sessions.set(context.install_id, { session, definition });
      this.executions.set(context.install_id, execution);
      return { actor_id: this.options.actor_id, contribution: delivered };
    } catch (error) {
      // Nothing above holds a start that did not return: once the plugin's own start ran, this start ends it as a stop would. The start's
      // failure is what the caller hears, not the stop's.
      await this.#end(definition, session, session.context, context, execution, started).catch(() => {});
      throw error;
    }
  }

  async stop(definition: PluginDefinition, context: PluginStartContext): Promise<void> {
    const session = this.sessions.get(context.install_id)?.session;
    try {
      await this.#end(definition, session, session?.context ?? context, context, this.executions.get(context.install_id) ?? definition.execution, true);
    } finally {
      this.executions.delete(context.install_id);
      this.sessions.delete(context.install_id);
    }
  }

  /** Ends one activation: its authority first, then the plugin's own stop hook when its start ran, then the session's resources. */
  async #end(definition: PluginDefinition, session: HostSession | undefined, context: PluginStartContext, activation: PluginStartContext, execution: PluginStopExecution, started: boolean): Promise<void> {
    // The plugin owns its cleanup hook, so it may yield indefinitely. Revoke
    // invocation authority before waiting for it, while retaining cleanup data.
    session?.revoke();
    this.options.events?.revoke(this.options.project_id, definition.manifest.plugin_uuid);
    this.options.hostEvents?.revoke(this.options.project_id, definition.manifest.plugin_uuid);
    try {
      if (started) await awaitPluginStopHook(definition, context, "project", execution, undefined, activation);
    } finally {
      await session?.dispose();
    }
  }

  /** The platform's own start of a session's next round, inside the job `runJob` runs for it (`HostSession.goOn`). */
  goOn(installId: string, continuation: PluginContinuation, control: PluginJobControl): Promise<AgentContinuationStartAnswer> {
    return this.running(installId).goOn(continuation, control);
  }

  /** What the platform answers in a running installation's name (`HostSession.answers`). */
  answers(installId: string) { return this.running(installId).answers(); }

  private running(installId: string): HostSession {
    const session = this.sessions.get(installId)?.session;
    if (!session) throw new ActionError("actions.plugin_unavailable", "Plugin is not running", { text_key: "common.error.plugin-unavailable" });
    return session;
  }

  /** Runs what the platform gives a running installation as a job of its activation (`HostSession.runJob`). */
  runJob<T>(installId: string, job: string, work: (control: PluginJobControl) => Promise<T>, pieces?: ActionCallContext["pieces_of_work"]): Promise<T> { return this.running(installId).runJob(job, work, pieces); }

  async stopProjectJobs(projectId: string): Promise<void> {
    await Promise.all([...this.sessions.values()].map(held => held.session.stopProjectJobs(projectId)));
  }

  /** Whether a running instance has work in the project that closing it would end (`HostSession.hasProjectWork`). */
  hasProjectWork(projectId: string): boolean {
    return [...this.sessions.values()].some(held => held.session.hasProjectWork(projectId));
  }

  /** Synchronous count of active background executions and command-kept jobs across running instances. */
  activeWorkCount(): number {
    let count = 0;
    for (const held of this.sessions.values()) count += held.session.activeWorkCount();
    return count;
  }

  /** Sum of domain journal cursors across active sessions' own partition libraries. */
  journalCursor(): number {
    let total = 0;
    for (const held of this.sessions.values()) total += held.session.journalCursor();
    return total;
  }

}

/** Who the development run acts as: the Host fixes it for this door, so a caller's arguments never name it. */
export const PLUGIN_DEVELOPMENT_ACTOR_ID = "local-plugin-developer";

/** Public developer fixture, with the same real owner ports used by the application Host. */
export async function runPluginDevelopment(input: PluginDevelopmentInput, options: PluginHostExecutorOptions & {
  repository: PluginRuntimeRepository;
  /**
   * Lets the project's version stores ask this run what its installation declares (A3): a write is judged by the Manifest of an
   * installation in effect in the project, and this run has no supervisor of its own; `grants` is what its installation was granted while it
   * runs, nothing otherwise. Returns the way to let go of it.
   */
  bindInstallation?: (view: PluginManifestView, grants: () => readonly string[] | undefined) => () => void;
}): Promise<PluginDevelopmentResult> {
  const definition = await loadDevelopmentPlugin(input.directory);
  const { locale, words } = await developmentLanguages(input.directory, definition.manifest, input.locale);
  // A developer's run: the page renders in the chosen language, and a sentence anywhere with no language throws, so the mistake shows here (§5.2).
  return runDevelopmentText(null, () => developPlugin(input, options, definition, words, locale));
}

/**
 * Whether the run could start in the language asked for, from the Manifest and the language files alone (no code of the project is loaded). The door asks this
 * before it makes the state directory, so a wrong `--locale` or a broken language file leaves nothing behind.
 */
export async function refuseUnusableDevelopmentLanguage(directory: string, requested: string | undefined): Promise<void> {
  await developmentLanguages(directory, await readDevelopmentManifest(directory), requested);
}

async function developmentLanguages(directory: string, manifest: PluginManifest, requested: string | undefined): Promise<{ locale: string | null; words: PluginLocaleReader | null }> {
  const locale = developmentLocale(manifest, requested);
  const words = await loadDevelopmentLocalePacks(directory, manifest);
  if (words !== null && locale !== null) refuseBrokenLocaleFiles(words, locale);
  return { locale, words };
}

/** The language the run checks: `--locale`, or the plugin's default. One the plugin does not declare is refused, saying which it has. */
function developmentLocale(manifest: PluginManifest, requested: string | undefined): string | null {
  const declared = manifest.ui?.locales;
  if (declared === undefined) {
    if (requested !== undefined) throw new ActionError("actions.input_invalid", "Requested a locale for a plugin without locale files", { text_key: "workbench.plugin-development.error.no-locales", text_args: { requested } });
    return null;
  }
  if (requested === undefined) return declared.default;
  if (!declared.available.includes(requested)) {
    // The CLI checks the language before opening the development environment.
    if (!hasHostUiText()) installHostUiText();
    const available = runDevelopmentText(activeLocale() ?? declared.default, () => format.list.text(declared.available));
    throw new ActionError("actions.input_invalid", "Requested plugin locale is not declared", {
      text_key: "workbench.plugin-development.error.unsupported-locale", text_args: { requested, available },
    });
  }
  return requested;
}

/**
 * The two languages a run can show, read before anything starts: a broken file is the author's to fix, so it stops the run with every problem it has.
 * The two are then compared as `validate` compares them (`inspectLocaleSet`): differing arguments or a key the default lacks would show an unreplaced
 * `{…}`, so they stop the run the same way (§8.3 item 7). Another language short of a key is coverage, not a fault, and does not stop it. A plugin
 * here is never a content pack, so its words are held to the strict rules.
 */
function refuseBrokenLocaleFiles(words: PluginLocaleReader, locale: string): void {
  const packs = [...new Set([words.default, locale])].flatMap(tag => words.pack(tag) ?? []);
  const read = words.problems().filter(problem => problem.blocking);
  refuseLocaleProblems(read.length > 0 ? read : inspectLocaleSet(packs, { default: words.default }));
}

async function developPlugin(input: PluginDevelopmentInput, options: Parameters<typeof runPluginDevelopment>[1], definition: Awaited<ReturnType<typeof loadDevelopmentPlugin>>,
  words: PluginLocaleReader | null, locale: string | null): Promise<PluginDevelopmentResult> {
  const needsPartition = definition.manifest.databases?.partition !== undefined && !options.partitionScope;
  const fallbackHome = needsPartition && !options.home && options.projectLibrary?.path ? dirname(options.projectLibrary.path) : undefined;
  if (fallbackHome) ensureStorageSpace(fallbackHome);
  const home = options.home ?? (fallbackHome ? pluginHomeFor(fallbackHome) : undefined);
  const partitionScope = options.partitionScope ?? (needsPartition && home
    ? partitionPluginScope(home.directory, options.project_id, definition.manifest.plugin_uuid, installIdentity(definition.manifest))
    : undefined);
  if (!options.partitionScope && partitionScope) mkdirSync(partitionScope.root, { recursive: true, mode: 0o700 });
  const runtime = new PluginRuntime(options.repository, new PluginHostExecutor({ ...options, ...(home ? { home } : {}), ...(partitionScope ? { partitionScope } : {}), record: id => options.repository.get(id), localePacks: given => definitionOrigin(given) === definition ? words : null }), { installationChanged: () => pluginChanged(home?.directory), actions: options.actions, owners: HOST_CODE_OWNERS, inProcess: { admit: new Set([definition]) } });
  const installed = runtime.install({ definition, deployment: "local", ...(input.grants === undefined ? {} : { grants: input.grants }), retain_private_data: true });
  const id = installed.install.install_id;
  const inEffect = () => { const state = runtime.get(id)?.state; return state === "installed" || state === "running"; };
  let release: (() => void) | undefined;
  let result: Omit<PluginDevelopmentResult, "installation">;
  const ended = new AbortController();
  const current = () => { ended.signal.throwIfAborted(); if (runtime.get(id)?.state !== "running") throw new ActionError("actions.plugin_unavailable", "Development plugin stopped", { text_key: "common.error.plugin-unavailable" }); };
  const control = { signal: ended.signal, current, beforeEffect: async () => current() };
  try {
    release = options.bindInstallation?.({ alive: () => true, effectiveManifests: () => inEffect() ? [definition.manifest] : [], knownPluginIds: () => [definition.manifest.plugin_uuid] },
      // Its own start included: a held service the plugin reaches as it starts is answered by what this run was granted.
      () => { const record = runtime.get(id); return record && ["installed", "starting", "running"].includes(record.state) ? record.grants : undefined; });
    await runtime.start(id);
    const contribution = runtime.contribution(id);
    if (!contribution) throw pluginErrors.contribution_unredeemed("Plugin start returned no contribution", { key: "common.error.invalid" });
    let health: PluginDevelopmentResult["health"];
    let poll: PluginDevelopmentResult["poll"];
    const source = definition.manifest.integrations?.find(entry => entry.kind === "source");
    if (source) {
      // One source with no account: the run shows what the plugin does with nothing bound to it.
      const { connector_driver } = await contribution.sources![source.integration_id]!({ source_id: "development", connection_id: null, credential_ref: null, has_account: false, config: {} });
      health = await connector_driver.health(control);
      poll = await connector_driver.poll({ cursor: null }, control);
    } else {
      health = { ok: true, status: "connected", message: "Plugin started" };
      poll = { ok: true, mode: "live", events: [], cursor_after: null };
    }
    const pages = (contribution.views ?? []).flatMap(({ descriptor }) => (descriptor.surfaces ?? []).map(surface => ({
      contribution_id: descriptor.contribution_id, surface: surface.surface_id,
    })));
    // A personal 成果 belongs to the Home's person, so the run's own versions are told apart by who produced them, not by owner.
    result = { health, poll, locale, pages, artifacts: options.artifacts.query.listArtifacts(options.project_id)
      .filter(value => value.producer_plugin_id === definition.manifest.plugin_uuid
        && value.producer_binding_signature === definition.manifest.plugin_uuid && value.created_by === options.actor_id) };
  } finally {
    ended.abort();
    try { await runtime.uninstall(id, { retain_private_data: true }); }
    finally { release?.(); }
  }
  return { ...result, installation: runtime.get(id) };
}
