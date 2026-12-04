import { ActionError, requireSynchronous, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { attentionSyncBindings } from "./attention-sync.js";
import type { ArtifactsApplicationApi, ProcessItemsApplicationApi } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginDatabaseDeclaration, PluginDatabaseVersionSwitch, PluginDefinition, PluginExecutor, PluginInstanceRecord, PluginManifest, PluginPrivateStorage, PluginStartContext, PluginUpgradeContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiHostApi } from "@molis-ai/molis-work-contracts/platform/ui";
import { StoppedServiceCalls, type PluginEventBus, type PluginHostEvents, type PluginInputGraph, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import type { PluginPlatformHome } from "./home-side.js";
import { openHostSession, pluginTextViews, type HostSession } from "./plugin-host-services.js";
import { runWithPluginText } from "./web-locale.js";
import { forgetPluginAgentDefinitions } from "./plugin-instructions.js";
import { removeInstallationFiles } from "./plugin-sandbox-owner-files.js";
import type { PluginDependencyCheck } from "./plugin-actions-client.js";
import { discardInstallationOwnerData, forgetInstallationRecords, forgetLeftoverInstallationBindings, forgetSandboxHomeChoicesOf } from "./plugin-installation-cleanup.js";
import { readHolders, type InstallHolders } from "./plugin-holders.js";
import { directoryForHome } from "./plugin-directory-service.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";
import { awaitPluginStopHook, type PluginStopExecution } from "./plugin-stop-hook.js";

import { commitInstalledDatabaseUpgrade, INSTALLED_UPGRADE_LIMITS } from "./plugin-sandbox-database-upgrade.js";
import { upgradeSandboxPartitionLibraries } from "./plugin-sandbox-partition-library.js";
import { projectTablesVersion, recordProjectLibraryCommit } from "./installed-library-switch-recovery.js";
import { PROJECT_DATABASE_BASELINE } from "./project-database-schema.js";
import { forgetMainOverviewRows } from "./plugin-overview-service.js";

export interface PluginHostExecutorOptions {
  project_id: string;
  actor_id: string;
  artifacts: ArtifactsApplicationApi;
  /** Exchange data plugins record for each other, kept out of the 成果库 (specs/artifact-positioning A2). */
  processItems: ProcessItemsApplicationApi;
  actions: { registry: SurfaceInstallRegistry;
    client: import("@molis-ai/molis-work-contracts/platform/actions").SyncActionClient & import("@molis-ai/molis-work-contracts/platform/actions").ActionClient; project_id: string;
    /** The kernel's scene client for this project: what `services.scenes` of a plugin that declares `scenes:use` is made from (PG-032 P1). */
    scenes?: import("./local-host-types.js").HostSceneClient;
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
   * The Host's own declaration of a definition's library in the Home (`databases.home`): given only for a definition object the
   * Host's start list holds (`pluginEntryIdentity`), `undefined` for any other (a developed plugin that carries a built-in plugin's
   * id, a generated one, a copy). It decides how the library is opened, not whether there is one (`homeLibraryFor`): with a
   * declaration here, a definition the Host runs gets the library the registry holds as its own. Without one, or for a sandboxed
   * definition even with one, the library its Manifest declares is opened under the ledger, with the owner and publisher taken
   * from its install record (`record`). Only a missing install record or one for another plugin id is refused there. A sandboxed definition that declares a library in the Home is
   * refused in a project's platform before this is asked. Needs `home`.
   */
  databaseFor?(definition: PluginDefinition): PluginDatabaseDeclaration | undefined;
  /**
   * The (plugin, partition) instance this executor runs for the per-partition assembly: a plugin that declares `databases.partition` gets its
   * library at the scope's `<partition root>/libraries/<store>.db` and nowhere else (S-partition-isolation). Absent: such a plugin does not start.
   */
  partitionScope?: import("./partition-plugin-assembly.js").PartitionPluginScope;
  /**
   * The project's library, where a plugin whose Manifest declares `databases.project` gets its own tables
   * (`services.project_database`); absent or `null`: none, and such a plugin does not start.
   */
  projectLibrary?: import("./plugin-project-library.js").ProjectLibrary | null;
  installations?: Pick<import("@molis-ai/molis-work-contracts/platform/plugin").PluginInstallationClient, "list" | "get">;
  /** Stands in for the Home's project catalog behind `services.projects` (S-96); absent: the catalog of `home` is read. */
  projects?: import("@molis-ai/molis-work-plugin-runtime").PluginProjectsPort;
  /** Test seam for `services.sourcePull`: the fetch its public-feed pulls go through. Production never passes it. */
  sourcePullFetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  /** Test seam for `services.sourcePull.repository`: the `git` it runs. Production never passes it. */
  sourcePullGit?: import("./builtin-drivers.js").ResearchGit;
  /** Test seam for `services.sourcePull.connector`: the Home's integration registry, with providers of the test's own. Production never passes it. */
  sourcePullIntegrations?: () => Promise<import("./integration-registry.js").IntegrationRegistry>;
  scheduler?: import("@molis-ai/molis-work-service-scheduler").ScheduleService;
  /**
   * The installation's record as the Runtime's repository holds it now. An activation's jobs read it before every write
   * (`services.background.keep`, PG-038); without it a job is refused, never trusted.
   */
  record?(installId: string): PluginInstanceRecord | null;
  /**
   * Writes a confirmed version switch's new edition (`change.next`) into the Home's one install table and its approval into the partition's
   * approval store, after the package's partition libraries moved (ruling (a), batch 109-3). It refuses when the stored row is no longer
   * `change.current`. Absent: a partition library's version switch is refused. A project library's switch writes the row while the SQL
   * Worker holds its transaction at the commit gate, and calls the returned function when that transaction is known not to have committed.
   */
  commitInstall?(change: Omit<PluginDatabaseVersionSwitch, "assertCurrent">): () => void;
  /**
   * The pages of a running plugin read again (`PluginPlatform.invalidateView`): what a plugin's `services.ui.invalidate` reaches
   * (PG-061). Absent: nothing watches this executor's pages (a developed plugin, a bare executor in a test), and the call does nothing.
   */
  invalidateView?(pluginId: string): void;
  privateStorageFor(context: PluginUpgradeContext, manifest: PluginManifest): PluginPrivateStorage;
  /** The private KV owner's synchronous deletion port; required to reinstall a non-retaining uninstalled record. */
  deleteInstallationData?(installId: string): void;
  capturePrivateData?(installId: string): Promise<unknown> | unknown;
  restorePrivateData?(installId: string, snapshot: unknown): Promise<void> | void;
  /**
   * Coordination services, attached after construction.
   *
   * They cannot be constructor arguments: the event bus and input graph need a
   * lifecycle, the lifecycle needs the Plugin Runtime, and the Runtime needs
   * this executor. `attach` is the one explicit seam that breaks that cycle
   * instead of hiding it behind a lazily-read global.
   */
  events?: PluginEventBus;
  /** What the Host itself tells one installation (X-6). Never handed to a Plugin: only `stop` reaches it. */
  hostEvents?: PluginHostEvents;
  wiring?: PluginInputGraph;
  /** Whether an action a plugin consumes is registered and ready in this project: what `services.actions.availability` asks. */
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

  capturePrivateData(installId: string): Promise<unknown> | unknown {
    return this.options.capturePrivateData?.(installId);
  }

  restorePrivateData(installId: string, snapshot: unknown): Promise<void> | void {
    return this.options.restorePrivateData?.(installId, snapshot);
  }

  uninstalled(record: PluginInstanceRecord): void {
    // One read of who still has it installed, for every decision this uninstall makes: what it kept, it said, and nothing later takes it (B27-UN-02).
    const holders = this.holders(record.install_id);
    forgetPluginAgentDefinitions(this.options.home, record.install_id);
    // The local directories the person granted it in this project go with it (PG-049); kept data does not keep them.
    if (this.options.home) directoryForHome(this.options.home.directory).forgetInstallation(record.install_id, this.options.project_id);
    // A sandboxed installation that keeps no data keeps no files either (S-64); one that keeps it leaves its folder to the same installation id.
    if (record.execution === "sandbox" && !record.retain_private_data) {
      if (this.options.home) removeInstallationFiles(this.options.home.directory, this.options.project_id, record.install_id);
      // Its image slots and model choice are the installation's, in the Home: they go once no project has it installed (S-60, S-91).
      forgetSandboxHomeChoicesOf({ home: this.options.home, project_id: this.options.project_id }, record.install_id, holders);
    }
    // File registrations and record bindings are authorization, removed on every uninstall even when private data is kept (BL-356).
    forgetInstallationRecords({ home: this.options.home, project_id: this.options.project_id }, record, holders);
    // Its rows in the partition's overview summary table are the platform's, like an authorization: they go on every uninstall (V17).
    if (this.options.projectLibrary?.db) forgetMainOverviewRows(this.options.projectLibrary.db, record.install_id);
  }

  prepareReinstall(record: PluginInstanceRecord): void {
    const holders = this.holders(record.install_id);
    forgetInstallationRecords({ home: this.options.home, project_id: this.options.project_id }, record, holders);
    this.forgetLeftovers(record.install_id, () => holders);
  }

  prepareNewInstall(installId: string): void {
    this.forgetLeftovers(installId, () => this.holders(installId));
  }

  private forgetLeftovers(installId: string, holders: () => InstallHolders): void {
    if (this.options.home) forgetLeftoverInstallationBindings(this.options.home.directory, installId, { kind: "project", project_id: this.options.project_id }, holders);
  }

  /** This step's one read of the Home's installations (`readHolders`); none without a Home, where nothing it decides is reached. */
  private holders(installId: string): InstallHolders {
    return this.options.home ? readHolders(this.options.home.directory, installId) : null;
  }

  keptDataDiscarded(record: PluginInstanceRecord): void {
    discardInstallationOwnerData({ home: this.options.home, project_id: this.options.project_id }, record, this.options.deleteInstallationData);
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
    const definition = held?.definition.manifest.actions?.find(action => action.capability_id === reference.capability_id && action.version === reference.version);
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
        throw new ActionError("actions.provider_stopped", "原来源安装或自有动作已不再可用");
    };
    check(); await control.beforeEffect(); check();
    const actions = held!.session.context.services?.actions;
    if (!actions) throw new ActionError("actions.unredeemed", "当前来源安装没有动作入口");
    const result = await outsidePluginAction(() => actions.invoke(definition!, input, { ...control,
      assert_authority_current: check, beforeEffect: async () => { await control.beforeEffect(); check(); } }));
    check(); return result as Output;
  }

  async start(definition: PluginDefinition, context: PluginStartContext) {
    const execution = definition.execution;
    const session = await openHostSession(this.options, definition, context, this.stoppedCalls);
    try {
      const started = await runWithPluginText(context, () => session.starting(() => definition.start(session.context)));
      // The platform's sync of the owner's attention entries joins the owner's own collections (batch 113 item 20).
      const attention = attentionSyncBindings(definition.manifest, session.context);
      const contribution = attention.length ? { ...started, sync: [...("sync" in started ? started.sync ?? [] : []), ...attention] } : started;
      this.sessions.set(context.install_id, { session, definition });
      this.executions.set(context.install_id, execution);
      return { contribution: pluginTextViews(contribution, context) };
    } catch (error) {
      await session.dispose();
      throw error;
    }
  }

  async stop(definition: PluginDefinition, context: PluginStartContext): Promise<void> {
    const session = this.sessions.get(context.install_id)?.session;
    // The plugin owns its cleanup hook, so it may yield indefinitely. Revoke
    // invocation authority before waiting for it, while retaining cleanup data.
    session?.revoke();
    this.options.events?.revoke(this.options.project_id, definition.manifest.plugin_uuid);
    this.options.hostEvents?.revoke(this.options.project_id, definition.manifest.plugin_uuid);
    try {
      await awaitPluginStopHook(definition, session?.context ?? context, "project", this.executions.get(context.install_id) ?? definition.execution);
    } finally {
      this.executions.delete(context.install_id);
      try { await session?.dispose(); } finally { this.sessions.delete(context.install_id); }
    }
  }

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

  async commitDatabaseUpgrade(definition: PluginDefinition, change: PluginDatabaseVersionSwitch): Promise<void> {
    const { home, projectLibrary, project_id: projectId, partitionScope } = this.options;
    if (definition.manifest.databases?.partition || change.previous.databases?.partition) {
      if (!home || !partitionScope || partitionScope.plugin_id !== definition.manifest.plugin_uuid || partitionScope.install_id !== change.current.install_id || !this.options.commitInstall) {
        throw new ActionError("actions.service_unavailable", "分区插件库升级缺少当前 Home 或分区作用域");
      }
      const previous = change.previous.databases?.partition, next = definition.manifest.databases?.partition;
      if (!previous || !next || previous.store_name !== next.store_name) throw pluginErrors.upgrade_validation_failed("新版本换了插件库，不能直接升级");
      // Ruling (a), batch 109-3: the confirmed switch moves the package's library in every partition that has one, each tried on a copy first,
      // and only then writes the new edition and its approval. A library that does not pass, or a row that changed meanwhile, refuses the
      // switch with every library put back. The package's instances in the other partitions were stopped first, so no library is open.
      const { assertCurrent, ...expected } = change;
      assertCurrent();
      home.assertStorageOwner();
      const libraries = await upgradeSandboxPartitionLibraries(home.directory, definition.manifest.plugin_uuid, next,
        { install_id: expected.next.install_id, manifest_digest: expected.next.manifest_digest }, INSTALLED_UPGRADE_LIMITS);
      try {
        assertCurrent();
        home.assertStorageOwner();
        this.options.commitInstall(expected);
      } catch (error) {
        try { await libraries.restore(); } catch (failure) { throw new AggregateError([error, failure], "版本切换没有完成，插件库也没能全部恢复", { cause: error }); }
        throw error;
      } finally { libraries.close(); }
      return;
    }
    if (!definition.manifest.databases?.project) {
      throw pluginErrors.upgrade_validation_failed("当前升级目标未声明项目库，不能走项目库升级通道");
    }
    const commitInstall = this.options.commitInstall, declared = definition.manifest.databases.project.version;
    if (!home || !projectLibrary?.path || !commitInstall) throw new ActionError("actions.service_unavailable", "项目库升级缺少当前 Home 或项目");
    const { assertCurrent, ...expected } = change;
    // Batch 109-3: the installation is a row of the Home's one install table, not of the project library. The SQL Worker upgrades the
    // package's tables, and keeps the approval in the same transaction (the Worker holds the library), then waits at the commit gate; only
    // then is the Home row written, and the Worker told to commit. A
    // Worker that never commits after that (killed, or its reply lost) is judged by the library itself: tables still at the earlier version
    // put the row back, so the installation never names an edition its tables do not have.
    // The gap itself is recorded first, so a Host that goes away inside it has the row put back at its next start the same way
    // (`recoverInterruptedLibrarySwitches`, user decision 2026-11-28).
    const staged: { undo?: () => void; settled?: () => void } = {};
    try {
      await commitInstalledDatabaseUpgrade({
        op: "upgrade-project-database", home: home.directory, path: projectLibrary.path, projectId, target: definition.manifest, change: expected,
        platformVersion: PROJECT_DATABASE_BASELINE.version,
      }, () => {
        assertCurrent();
        home.assertStorageOwner();
      }, INSTALLED_UPGRADE_LIMITS, () => {
        staged.settled = recordProjectLibraryCommit(home.directory, { path: projectLibrary.path, plugin_id: definition.manifest.plugin_uuid, declared,
          previous: expected.current, next: expected.next });
        staged.undo = commitInstall({ ...expected, approval: undefined });
      });
    } catch (error) {
      if (staged.undo && projectTablesVersion(projectLibrary.path, definition.manifest.plugin_uuid) !== declared) staged.undo();
      throw error;
    } finally { staged.settled?.(); }
  }

  async validateUpgrade(definition: PluginDefinition, context: PluginUpgradeContext, from: PluginInstanceRecord): Promise<void> {
    if (!definition.validateUpgrade) return;
    const manifest = definition.manifest;
    const services = manifest.permissions.some(item => item.permission === "storage:private")
      ? { storage: Object.freeze({ get: (key: string) => this.options.privateStorageFor(context, manifest).get(key) }) }
      : {};
    const hostedContext: PluginUpgradeContext = Object.freeze({
      ...context,
      project_id: this.options.project_id,
      services: Object.freeze(services),
    });
    await definition.validateUpgrade({ from, context: hostedContext });
  }
}
