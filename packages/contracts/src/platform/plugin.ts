export {
  STATE_MACHINE_DECLARATION_LIMITS, STATE_MACHINES_PROVIDER_ID, stateMachineActions,
  type StateMachineDeclaration, type StateMachineGetResult, type StateMachineListResult, type StateMachineRegistryEntry,
} from "./plugin-state-machines.js";
import type { StateMachineDeclaration } from "./plugin-state-machines.js";
import type { STATE_VOCABULARIES } from "./state-vocabulary.js";
export type { PluginBackgroundClient, PluginBackgroundExecution, PluginJobControl, PluginJobDeclaration, PluginKeptJob } from "./plugin-background.js";
export type { PluginInteractionClient, PluginInteractionNextSteps, PluginInteractionStep } from "./plugin-interaction.js";
import type { ConnectorDriver } from "../services/connector-host.js";
import type { RawEventAdapter } from "./plugin-source-pull.js";
import type { ContractDescriptor } from "./package.js";
import type { UiContribution } from "./ui.js";
import type { PluginEventRecord, PluginEventDeliveryContext, PluginEventType } from "./plugin-events.js";
import type { PluginInputDeliveryContext, PluginUpstreamReadyInputs, PluginUpstreamUnavailableReason } from "./plugin-wiring.js";
import type { AgentPromptText, AgentSkillDefinition, PluginMethodDefinition } from "./plugin-agent.js";
import type { InstructionPrompt } from "./model-prompts.js";
export type { PluginMaterialsClient, PluginMaterialRequest, PluginMaterialSourceRequest, PluginMaterialDocumentsRequest, PluginLocalPageRequest, PluginOriginalRequest, PluginOriginalContent, PluginOriginalRangeRequest, PluginOriginalRangeContent, MaterialSourceContent } from "./plugin-materials.js";
export type { PluginArtifactClient, PluginArtifactPublishInput, PluginArtifactWriter, PluginProcessItemClient, PluginProcessItemInput, PluginProcessItemHead, PluginConsumableVersion, PluginConsumableFilter } from "./plugin-artifacts.js";
export type { PluginPackageFile, PluginAgentBody, PluginPackagePayload, PluginPackageBundle, PluginPackageSigner } from "./plugin-package.js";
export { CONTENT_PACKAGE_FILES, PLUGIN_PACKAGE_FILES } from "./plugin-package.js";
export * from "./plugin-events.js";
export * from "./plugin-wiring.js";
export * from "./plugin-agent.js";
export * from "./actions.js";
export * from "./plugin-sync.js";
export * from "./plugin-data-sections.js";
export * from "./plugin-database.js";
export * from "./plugin-overview.js";
export * from "./plugin-partition.js";
export * from "./plugin-due.js";
export * from "./plugin-attention.js";
export * from "./plugin-scenes.js";
export * from "./plugin-judgments.js";
export type { PluginScheduleClient, PluginScheduleWriter, PluginScheduleJob, PluginScheduleRegisterInput, PluginWakeupDeclaration } from "./plugin-scheduler.js";
export type { PluginOwnerFileInfo, PluginOwnerFileEntry, PluginOwnerFilesReader, PluginOwnerFilesWriter, PluginOwnerFilesClient, PluginOwnerFilesDeclaration } from "./plugin-owner-files.js";
export * from "./plugin-model.js";
export type { PluginImageTarget, PluginImageConnectionState, PluginImageGenerationRequest, PluginImageGenerationClient, PluginImageGenerationDeclaration } from "./plugin-image-generation.js";
export { PLUGIN_LOCAL_TOOLS_PERMISSION, PLUGIN_LOCAL_TOOLS_LIMITS } from "./plugin-local-tools.js";
export type { PluginLocalToolsClient, PluginLocalToolsDeclaration } from "./plugin-local-tools.js";
export { PLUGIN_PROJECTS_EXIST_PERMISSION, PLUGIN_PROJECTS_EXIST_LIMITS } from "./plugin-projects.js";
export type { PluginProjectsClient } from "./plugin-projects.js";
// The services, the Manifest and the route types are declared beside this file (W5-09); this subpath exports all of them.
export type { PluginPrivateStorage, PluginUiClient, PluginActionDirectory, PluginActionClient, PluginHostServices, PluginTerminalClient, PluginTerminalDirectory, PluginTerminalPanel, PluginTerminalProgram } from "./plugin-host-services.js";
import type { PluginPrivateStorage, PluginHostServices } from "./plugin-host-services.js";
export type { ArtifactFileDeclaration, ArtifactLinkDeclaration, PluginDeployment, PluginKind, PluginLocalAccessDeclaration, PluginPermissionDeclaration, PluginEntrypointManifest, PluginRequirementDeclaration, PluginUpgradeCompatibilityDeclaration, PluginRouteMethod, PluginRouteDeclaration, PluginRuntimeDeclaration, PluginManifest, PluginLocalesDeclaration, SubjectContextAnswer, UiSubjectContextDeclaration, UiSubjectContextKind } from "./plugin-manifest.js";
export { PLATFORM_ID_PREFIX, pluginRouteBase, stageOpeningView, contributionPolicies, type PluginContributionPolicy, PLUGIN_LOCALE_LIMITS, SUBJECT_CONTEXT_PATH, SURFACE_BROWSER_PERMISSION, UI_SUBJECT_CONTEXT_KIND_PATTERN, isUiSubjectContextKind, UI_SUBJECT_CONTEXT_LIMIT, UI_SUBJECT_CONTEXT_PLUGINS, browserSiteDeclarations } from "./plugin-manifest.js";
import type { PluginDeployment, PluginManifest } from "./plugin-manifest.js";
export type { PluginRouteRequest, PluginRouteStreamLine, PluginExecutionControl, PluginRouteResponse, PluginRouteBinding } from "./plugin-routes.js";
import type { PluginRouteBinding } from "./plugin-routes.js";

export const platformPluginContract = {
  contractId: "io.molis.work.platform.plugin.v1",
  kind: "platform",
  schemaVersion: 1,
  maturity: "partial",
  ssot: "docs/platform/PLUGIN-PLATFORM.md",
} as const satisfies ContractDescriptor;

/** The provider id the Host registers its plugin install service under (installing, and importing Skills as a package): one name, shared by the Host and the AI kit's reporter table (`services/kit`). */
export const PLUGIN_INSTALL_PROVIDER_ID = "plugin-install";

export type PluginLifecycleState = keyof typeof STATE_VOCABULARIES.pluginLifecycle.states;

export interface PluginInstanceRecord {
  install_id: string;
  /** Changes on confirmed reinstall, unlike the stable private-data namespace. */
  installation_generation: string;
  plugin_id: string;
  version: string;
  publisher_id: string;
  publisher_signature: string;
  manifest_digest: string;
  deployment: PluginDeployment;
  selected_entrypoint: string;
  grants: string[];
  /** Trusted host provenance, never read from a plugin Manifest. */
  execution: "host" | "sandbox";
  /** Who vouched for this install (ac-trust): the Host's evidence at install time, never read from a plugin Manifest or a caller's input. */
  publisher_trust: import("./plugin-trust.js").PluginTrustLevel;
  state: PluginLifecycleState;
  recovery_count: number;
  last_error_code: string | null;
  installed_at: string;
  updated_at: string;
  uninstalled_at: string | null;
  retain_private_data: boolean;
  /**
   * This installation is the owner of the folder named for its UUID (`plugin-files/<uuid>/`, in the Home and in each partition, S-64): set when a version it installs or
   * upgrades to declares owner files, kept through versions that stop declaring them and through an uninstall that keeps the data, and
   * cleared once an uninstall or discard that keeps nothing has removed it everywhere. At most one publisher's installation under a UUID holds
   * it; only that one's cleanup removes the folder, and no other publisher's package may declare owner files while it is held. Kept by the
   * Runtime, never read from a Manifest or a caller's input.
   */
  holds_owner_files?: boolean;
}

export interface PluginIntegrationContribution {
  kind: "integration";
  presentSource?(id: string, input: import("./plugin-integrations.js").SourcePresentationInput): import("./plugin-integrations.js").SourcePresentation | Promise<import("./plugin-integrations.js").SourcePresentation>;
  /**
   * The driver and the adapter for one source. The plugin is started once and serves every source of its integrations; what
   * differs between sources arrives here as references (`IntegrationBinding`), so a source's change needs no restart.
   */
  bind(binding: import("./plugin-integrations.js").IntegrationBinding): {
    connector_driver: ConnectorDriver;
    signal_adapter: RawEventAdapter;
    /**
     * How the source's account reads after a pull, from the pull's cursor and the label it has now; `null` keeps both as they are.
     * Without it the source's account label and configuration stay as they are.
     */
    account?(cursor: unknown, current_account_label: string | null): import("./plugin-integrations.js").IntegrationAccountPresentation | null;
  };
  actions?: readonly import("./actions.js").ActionHandlerBinding[];
  action_scenes?: readonly import("./actions.js").ActionSceneHandlerBinding[];
  /** The machines the code runs (`machine.describe()`); checked both ways against the Manifest's `state_machines`. */
  state_machines?: readonly StateMachineDeclaration[];
}

/**
 * A v2 application Plugin. Every member is optional except `kind`: the Host
 * calls only what the Manifest declared, and an undeclared handler is refused
 * before the Plugin runs.
 */
export interface PluginAppContribution {
  kind: "app";
  /** Optional implemented collections; a declared but undelivered collection stays unavailable. */
  sync?: readonly import('./plugin-sync.js').PluginSyncBinding[];
  actions?: readonly import("./actions.js").ActionHandlerBinding[];
  action_scenes?: readonly import("./actions.js").ActionSceneHandlerBinding[];
  /** The machines the code runs (`machine.describe()`); checked both ways against the Manifest's `state_machines`. */
  state_machines?: readonly StateMachineDeclaration[];
  /** Renderers for the views the Manifest declares. */
  views?: readonly UiContribution[];
  /** Handlers for the routes the Manifest declares. */
  routes?: readonly PluginRouteBinding[];
  /** Complete, fixed input set. The Host never delivers a partial change. */
  onUpstreamReady?(
    inputs: PluginUpstreamReadyInputs,
    context: PluginInputDeliveryContext,
  ): void | Promise<void>;
  onUpstreamUnavailable?(reason: PluginUpstreamUnavailableReason): void | Promise<void>;
  onEvent?(
    event: PluginEventRecord,
    context: PluginEventDeliveryContext,
  ): void | Promise<void>;
  /**
   * An entry of this per-partition instance fell due (`services.due`, or a reminder time of its overview table): the platform woke only this
   * plugin in this partition to hand it over (S-partition-wake-scope). Only a plugin with `databases.partition` is handed any.
   */
  onDue?(entry: import("./plugin-due.js").PluginDueDelivery, context: import("./plugin-due.js").PluginDueContext):
    void | import("./plugin-due.js").PluginDueOutcome | Promise<void | import("./plugin-due.js").PluginDueOutcome>;
}

export type PluginContribution = PluginIntegrationContribution | PluginAppContribution;

export interface PluginStartContext {
  install_id: string;
  /**
   * The generation of the record this activation runs from: a handle an earlier activation of the same installation holds is refused
   * by the Host's services.
   */
  readonly installation_generation: string;
  /** The provider this installation's actions are registered under, as the Runtime works it out from the install record. */
  readonly provider_id: string;
  plugin_id: string;
  /** Executing implementation version; a compatible implementation may be newer than the persisted install. */
  version: string;
  deployment: PluginDeployment;
  grants: readonly string[];
  /** Project scope this activation belongs to. Absent for project-less reference runs. */
  project_id?: string;
  /** Trusted local owner for HTTP entrypoint binding; never read from business arguments. */
  readonly actor_id?: string;
  /** Trusted personal-space binding. Absent in local spaces and bare executors. */
  readonly sync?: import('./plugin-sync.js').PluginSyncContext;
  /** Space identity for explicitly authorized saved-content copying; never grants sync admission. */
  readonly copy?: import('./plugin-sync.js').PluginSyncContext;
  /** Input group the Host validated at activation. Undefined means no selection; never the first group. */
  input_group?: string;
  /** When the Home process itself started, supplied by the Host so plugins do not read child-process uptime (BL-540). */
  readonly host_started_at?: string;
  /** Available when running through the application Host, not a bare reference executor. */
  readonly services?: PluginHostServices;
  requireGrant(permission: string): void;
}

/** Restricted context for reading existing private data during upgrade preflight. */
export type PluginUpgradeContext = Omit<PluginStartContext, "services"> & {
  /** Preflight is deliberately read-only. Upgrade validation cannot mutate plugin data. */
  readonly assertCurrent?: () => void;
  readonly services?: Omit<Partial<PluginHostServices>, "storage" | "personSettings" | "due" | "database" | "project_database" | "files" | "ownerFiles" | "terminal" | "model" | "imageGeneration" | "localTools" | "materials" | "connections" | "directory" | "background" | "scheduler" | "agents" | "installations" | "projects" | "notifications" | "attention" | "contextLedger" | "interaction" | "savedHistory" | "sync"> & {
    readonly storage?: Pick<PluginPrivateStorage, "get">;
  };
};

/** Data ports for a declared partition collection. Sync never receives activation, actions, model or background execution. */
export type PartitionSyncContext = Pick<PluginStartContext, "project_id" | "sync" | "copy"> & {
  readonly services?: Pick<PluginHostServices, "sync" | "ownerFiles" | "due"> & {
    readonly database?: Pick<NonNullable<PluginHostServices["database"]>, "get">;
    readonly project_database?: Pick<NonNullable<PluginHostServices["project_database"]>, "get">;
  };
};

export interface PluginDefinition {
  partitionSync?(context: PartitionSyncContext): readonly import("./plugin-sync.js").PluginSyncBinding[];
  manifest: PluginManifest;
  /** Set only by the trusted loading adapter. Generated bytes must never be imported by a native loader. */
  execution?: "host" | "sandbox";
  /** Validators for the event types this Plugin publishes. */
  event_types?: readonly PluginEventType[];
  /** Prompt bodies for the Agent block. */
  agent_prompts?: readonly AgentPromptText[];
  /** Display metadata for declared prompts; never execution authority. */
  agent_prompt_names?: Readonly<Record<string, { title: string; purpose: string }>>;
  /** Skill bodies for the Agent block. */
  agent_skills?: readonly AgentSkillDefinition[];
  /**
   * The instructions this plugin sends the model through `services.model`, registered while it runs so the person sees and edits
   * them in “Prompt 与 Character”. Each is the plugin's own (`owner_id` is its plugin id). For a plugin the catalog registers nothing
   * for: one with a catalog entry declares its instructions on that entry, and a definition that carries them for an owner the catalog
   * registers anything for (instructions, Agent prompts, roles or methods) does not start, because an owner's definitions are in one place.
   */
  instructions?: readonly InstructionPrompt[];
  /**
   * Bodies of the Manifest's `methods`, matched by id and version, for a plugin the catalog registers nothing for. A signed
   * sandbox package's are its own declarations with the bodies it ships, checked again at start: registered while it runs, as the catalog's are when the Host starts, and withdrawn when it stops (disabled,
   * uninstalled, upgraded). A declared method without a body here is not registered; the developer diagnostics say so.
   */
  methods?: readonly PluginMethodDefinition[];
  start(context: PluginStartContext): Promise<PluginContribution>;
  stop?(context: PluginStartContext): Promise<void>;
  health?(context: PluginStartContext): Promise<{ ok: boolean; message: string }>;
  /** Read the existing private data before a declared non-compatible manual upgrade. Must not mutate it. */
  validateUpgrade?(input: { from: PluginInstanceRecord; context: PluginUpgradeContext }): void | Promise<void>;
}

export interface PluginExecutorHandle {
  contribution: PluginContribution;
}

export interface PluginDatabaseVersionSwitch {
  readonly previous: PluginManifest;
  readonly current: PluginInstanceRecord;
  readonly next: PluginInstanceRecord;
  /** Re-checks the live install and initiating authority at the commit boundary. */
  assertCurrent(): void;
}

/** What a cleanup of an uninstalled installation may take besides what the Host kept for that installation alone (S-64). */
export interface PluginInstallationCleanup {
  /**
   * Whether the folder named for the plugin's UUID (`plugin-files/<plugin_uuid>/`, in the Home and in each partition) is this installation's to remove: it is the folder's
   * owner (`PluginInstanceRecord.holds_owner_files`), whichever version it runs now. Another publisher's installation under the same UUID
   * never owns that folder while this one does, and its cleanups never touch it. Decided by Plugin Runtime.
   */
  readonly owner_files: boolean;
}

export interface PluginExecutor {
  start(definition: PluginDefinition, context: PluginStartContext): Promise<PluginExecutorHandle>;
  stop(definition: PluginDefinition, context: PluginStartContext): Promise<void>;
  /** Supplies only the target Manifest's declared private storage for preflight. */
  validateUpgrade?(definition: PluginDefinition, context: PluginUpgradeContext, from: PluginInstanceRecord): Promise<void>;
  /** Saves the installed edition and adopted database structure together. No plugin code runs in the SQL worker. */
  commitDatabaseUpgrade?(definition: PluginDefinition, change: PluginDatabaseVersionSwitch): Promise<void>;
  /** Host snapshot hooks keep persisted private data intact if candidate startup fails. */
  capturePrivateData?(installId: string): Promise<unknown> | unknown;
  restorePrivateData?(installId: string, snapshot: unknown): Promise<void> | void;
  /** The installation is uninstalled and its row saved: remove what the Host kept for it (PG-051 Q1 b). Must be idempotent: uninstall retries call this again, including after a cleanup failure or a completed uninstall. */
  uninstalled?(record: PluginInstanceRecord, cleanup: PluginInstallationCleanup): Promise<void> | void;
  /** Synchronous, idempotent revocation of an earlier uninstalled record's authorization before a reinstall registers code or saves its row, even when private data is kept. Hosts owning installation authorization supply this hook; it must not remove private data. A throw refuses the reinstall. */
  prepareReinstall?(record: PluginInstanceRecord): void;
  /** Synchronous, idempotent. Before an install that has no earlier row in this executor's scope registers code or saves its row: the Host drops what other places' earlier installations of the same `install_id` left in its own keeping and nothing still installed uses (BL-596). A throw refuses the install. */
  prepareNewInstall?(installId: string): void;
  /** Synchronous, idempotent Host cleanup of the earlier uninstalled `record`. With `retain_private_data: false`, before a reinstall registers code or saves a new row: remove its owner files (only when `cleanup.owner_files`), then private KV; a throw refuses the reinstall. With retained data and explicit `discard_kept_data`, called after the replacement row is saved as before; the Host's existing kept-data handling remains responsible for private KV. */
  keptDataDiscarded?(record: PluginInstanceRecord, cleanup: PluginInstallationCleanup): void;
}

export interface PluginRuntimeRepository {
  get(installId: string): PluginInstanceRecord | null;
  list(): PluginInstanceRecord[];
  save(record: PluginInstanceRecord): void;
}

export interface PluginLifecycleReceipt {
  receipt_id: string;
  operation: "install" | "grant" | "start" | "upgrade" | "rollback" | "stop" | "crash" | "recover" | "uninstall";
  install: PluginInstanceRecord;
  at: string;
  replayed: boolean;
}

export interface PluginRuntimeApi {
  register(definition: PluginDefinition): void;
  install(input: {
    definition: PluginDefinition;
    deployment: PluginDeployment;
    grants?: string[];
    retain_private_data?: boolean;
  }): PluginLifecycleReceipt;
  /** Explicit, user-triggered replacement after version, grant and private-data preflight. */
  upgrade(input: { install_id: string; definition: PluginDefinition; deployment?: PluginDeployment; grants?: string[]; assertCurrent?: () => void;
    assertCommitted?: () => void; previousManifest?: PluginManifest }): Promise<PluginLifecycleReceipt>;
  /** Generated plugins only: restore earlier code while retaining current private data. */
  rollback(input: { install_id: string; definition: PluginDefinition }): Promise<PluginLifecycleReceipt>;
  /**
   * Replaces what a stopped installation holds, within what its Manifest declares. Install means grant (user decision 2026-11-28): an
   * install already holds every declared permission and the person has no switch after installing; this is the Runtime's own step.
   */
  grant(installId: string, permissions: string[]): PluginLifecycleReceipt;
  /** A controlled start rechecks the caller under the installation lock and after redemption before saving. */
  start(installId: string, control?: { beforeEffect?: () => Promise<void>; assertCurrent?: () => void }): Promise<PluginLifecycleReceipt>;
  /**
   * Stop an installation without uninstalling it; restart goes back through `start`. A running one is stopped. A crashed or never-started
   * one is switched off (disabled) without calling its stop hook, and keeps its crash code. An already disabled one answers as it is.
   * With `preserve_enabled` (the Host's shutdown) only a running one is stopped, and it stays installed; a crashed or never-started one is
   * then `plugin.state_invalid`, and a quarantined or uninstalled one is refused that way with or without the option.
   */
  stop(installId: string, options?: { preserve_enabled?: boolean }): Promise<PluginLifecycleReceipt>;
  reportCrash(installId: string, errorCode?: string): Promise<PluginLifecycleReceipt>;
  /** Quarantine release requires an explicit Host action; ordinary recovery never releases it. */
  recover(installId: string, options?: { release_quarantine?: boolean }): Promise<PluginLifecycleReceipt>;
  uninstall(installId: string, options?: { retain_private_data?: boolean }): Promise<PluginLifecycleReceipt>;
  get(installId: string): PluginInstanceRecord;
  list(): PluginInstanceRecord[];
  contribution(installId: string): PluginContribution | null;
}

export interface IntegrationProviderItem {
  externalId: string;
  title: string;
  summary: string;
  body?: string;
  url?: string;
  occurredAt?: string;
  kind?: "message" | "notification" | "issue" | "pr" | "mention" | "update";
  priority?: "low" | "medium" | "high" | "urgent";
  tags?: string[];
  author?: string;
  /** Provider hint only. Feed owns the final Attention decision. */
  attention?: false | { reason: "source_rule"; detail?: Record<string, unknown> };
}

export type IntegrationProviderFailure =
  | "needs_auth"
  | "configuration"
  | "network"
  | "provider"
  | "rate_limited"
  | "stale_history";

/** The failed live sync result an integration provider answers with (catalog, GitHub): `ok:false`, `mode:"live"` and its
 * typed failure, built in one place so the two providers cannot answer with different fields. */
export function integrationLiveFailure(
  failure: IntegrationProviderFailure,
  message: string,
  options: { readonly action?: string; readonly httpStatus?: number; readonly retryAfterAt?: string } = {},
): Extract<IntegrationProviderSyncResult, { ok: false }> {
  return {
    ok: false,
    mode: "live",
    failure,
    message,
    action: options.action,
    httpStatus: options.httpStatus,
    retryAfterAt: options.retryAfterAt,
  };
}

export type IntegrationProviderSyncResult =
  | {
      ok: true;
      mode: "live" | "fixture";
      items: IntegrationProviderItem[];
      cursor: unknown;
    }
  | {
      ok: false;
      mode: "live";
      failure: IntegrationProviderFailure;
      message: string;
      action?: string;
      httpStatus?: number;
      retryAfterAt?: string;
    };

export interface IntegrationProviderPort {
  readonly type: string;
  health(control: import("../services/connector-host.js").ConnectorCallControl): Promise<{
    account?: { login: string; account_id?: string };
    ok: boolean;
    status: "connected" | "disconnected" | "error" | "mock" | "needs_auth";
    message: string;
    action?: string;
    /** Same meaning as on a failed sync result: why it failed, and when the provider allows the next request. */
    failure?: IntegrationProviderFailure;
    retryAfterAt?: string;
  }>;
  sync(input: {
    cursor: unknown;
    mode?: "normal" | "rebuild_cursor";
  }, control: import("../services/connector-host.js").ConnectorCallControl): Promise<IntegrationProviderSyncResult>;
}

export { pluginErrors, type PluginDeclarationProblem } from "./plugin-errors.js";

export type { PluginAgentClient, PluginAgentRunInput, PluginAgentRunResult } from "./plugin-agents.js";
export type { PluginReadGroupDeclaration } from "./plugin-read-groups.js";
export type { PluginTaskSubjectsDeclaration } from "./plugin-task-subjects.js";

export type { PluginInstallationClient, PluginInstallationProjects, PluginInstallationView } from "./plugin-installations.js";

export type { PluginNotificationClient, PluginNotificationDelivery, PluginNotificationDeliveryReceipt, PluginNotificationInput, PluginNotificationReceipt } from "./plugin-notifications.js";
export { PLUGIN_NOTIFICATION_DELIVERY_ACTOR, PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA, PLUGIN_NOTIFICATION_DELIVERY_RECEIPT_SCHEMA } from "./plugin-notifications.js";
