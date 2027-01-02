import type { StateMachineDeclaration } from "./plugin-role-state-specs.js";
import type { STATE_VOCABULARIES } from "./state-vocabulary.js";
import type { IntegrationBinding } from "./plugin-integrations.js";
import type { ConnectorDriver } from "../services/connector-host.js";
import type { RawEventAdapter } from "./plugin-source-pull.js";
import type { UiPageContribution } from "./ui.js";
import type { PluginEventRecord, PluginEventDeliveryContext, PluginEventType } from "./plugin-events.js";
import type { PluginInputDeliveryContext, PluginUpstreamReadyInputs, PluginUpstreamUnavailableReason } from "./plugin-wiring.js";
import type { PluginMethodDefinition } from "./plugin-agent.js";
import type { PluginHostServices } from "./plugin-host-specs.js";
import type { PluginDeployment, PluginManifest } from "./plugin-core-specs.js";
import type { PluginRouteBinding } from "./plugin-capability-specs.js";
import type { PluginConsentGrant } from "./plugin-trust.js";

export {
  STATE_MACHINES_PROVIDER_ID, stateMachineActions,
  type StateMachineDeclaration, type StateMachineGetResult, type StateMachineListResult, type StateMachineRegistryEntry,
} from "./plugin-role-state-specs.js";
export type { PluginBackgroundClient, PluginBackgroundExecution, PluginJobControl, PluginJobDeclaration, PluginKeptJob, PluginUnattendedClient, UnattendedCoverage, UnattendedUse } from "./plugin-capability-specs.js";
export type { PluginInteractionClient, PluginInteractionNextSteps, PluginInteractionStep } from "./plugin-host-specs.js";
export type { PluginMaterialsClient, PluginMaterialRequest, PluginMaterialSourceRequest, PluginMaterialDocumentsRequest, PluginLocalPageRequest, PluginOriginalRequest, PluginOriginalContent, PluginOriginalRangeRequest, PluginOriginalRangeContent, MaterialSourceContent } from "./plugin-host-specs.js";
export type { ArtifactLineReference, PluginArtifactClient, PluginProcessItemClient, PluginProcessItemInput, PluginProcessItemHead, PluginConsumableVersion, PluginConsumableFilter } from "./plugin-capability-specs.js";
export type { PluginPackageFile, PluginAgentBody, PluginPackagePayload, PluginPackageBundle, ContentPackageDraft } from "./plugin-core-specs.js";
export { CONTENT_PACKAGE_FILES, PLUGIN_PACKAGE_FILES } from "./plugin-core-specs.js";
export * from "./plugin-events.js";
export * from "./plugin-wiring.js";
export * from "./plugin-agent.js";
export * from "./actions.js";
export * from "./plugin-sync.js";
export { PLUGIN_DATA_EXPORT_FORMAT, PLUGIN_DATA_EXPORT_PERMISSION, PLUGIN_DATA_EXPORT_VERSION, PLUGIN_DATA_PROVIDER_ID, pluginDataActions, type PluginDataExportResult, type PluginDataFileSnapshot, type PluginDataSectionDeclaration, pluginDataSectionsFromManifest, type PluginDataSectionSnapshot } from "./plugin-data-specs.js";
export { type HomeStoreBaseline, type HomeStoreDeclaration, type PartitionPluginDatabaseDeclaration, type PluginDatabase, type PluginDatabaseDeclaration, type PluginDatabaseReader, type PluginDatabaseTransaction, type PluginIdempotencyPut, type PluginIdempotencyRecord, type PluginJournalAppend, type PluginJournalEvent, type PluginJournalReader, type PluginJournalWriter, type PluginManifestDatabases, type PluginPartitionDeletionDeclaration, type PluginRequest, type PluginRequestReader, type PluginRequestWriter, type PluginSqlRow, type PluginSqlStatement, type PluginSqlValue, type PluginStatementOutcome, type PluginStatementRequest, type PluginWriteOptions, type RowMove, PROJECT_JOURNAL_PERMISSION } from "./plugin-data-specs.js";
export { OVERVIEW_KINDS, OVERVIEW_NOTIFICATION_LEVELS, OVERVIEW_PROVIDER_ID, OVERVIEW_SUMMARY_FIELDS, OVERVIEW_TABLE, OVERVIEW_TABLE_SQL, OVERVIEW_TASK_STATUSES, type OverviewBackgroundTaskRow, type OverviewBriefRow, type OverviewEventRow, type OverviewIndexRow, type OverviewKind, type OverviewNotificationLevel, type OverviewNotificationRow, type OverviewOpen, overviewReadAction, type OverviewReadRequest, type OverviewReadResult, type OverviewRowByKind, type OverviewSummaryField, type OverviewTaskRow, type OverviewTaskStatus, type PluginOverviewProjectionDeclaration, type PluginOverviewRows } from "./plugin-data-specs.js";
export { PERSON_SETTING_KEY_PATTERN, PERSON_SETTING_KINDS, type PersonSettingDeclaration, type PersonSettingKind, PLUGIN_MARKET_CATEGORIES, type PluginDependencyDeclaration, type PluginMarketCategory, type PluginMarketDeclaration, type PluginPersonSettingsDeclaration, type PluginPushDeclaration, type PluginPushKindDeclaration, PUSH_POINTER_PATTERN } from "./plugin-core-specs.js";
export { OVERVIEW_REFRESH_ENTRY_KEY, type PluginDueChange, type PluginDueClient, type PluginDueContext, type PluginDueDelivery, type PluginDueEntry, type PluginDueServiceWatch, type PluginDueWatch, type PluginDueOutcome, type PluginDueReminder, type PluginPersonSettingsClient } from "./plugin-capability-specs.js";
export * from "./plugin-attention.js";
export * from "./plugin-judgments.js";
export type { PluginOwnerFileInfo, PluginOwnerFileEntry, PluginOwnerFilesReader, PluginOwnerFilesWriter, PluginOwnerFilesClient, PluginOwnerFilesDeclaration } from "./plugin-capability-specs.js";
export type { PluginModelAvailability, PluginModelChoice, PluginModelClient, PluginModelFailure, PluginModelFailureReason, PluginModelImage, PluginModelRequest, PluginModelResult, PluginModelRetry, PluginModelSchemaOutput, PluginModelSelection } from "./plugin-host-specs.js";
export type { PluginImageModelSelection, PluginImageModel, PluginImageModelState, PluginImageGenerationRequest, PluginImageGenerationClient, PluginImageGenerationDeclaration } from "./plugin-host-specs.js";
export { PLUGIN_LOCAL_TOOLS_PERMISSION } from "./plugin-capability-specs.js";
export type { PluginLocalToolsClient, PluginLocalToolsDeclaration } from "./plugin-capability-specs.js";
export { PLUGIN_PROJECTS_EXIST_PERMISSION, PLUGIN_PROJECTS_EXIST_LIMITS } from "./plugin-core-specs.js";
export type { PluginProjectsClient } from "./plugin-core-specs.js";
// The services, the Manifest and the route types are declared beside this file (W5-09); this subpath exports all of them.
export type { PluginPrivateStorage, PluginInvalidateTarget, PluginUiClient, PluginActionDirectory, PluginActionClient, PluginHostServices, PluginPredecessorClient, PluginTerminalClient, PluginTerminalDirectory, PluginTerminalPanel, PluginTerminalProgram } from "./plugin-host-specs.js";
export { declaresOnly } from "./plugin-core-specs.js";
export type { ArtifactFileDeclaration, ArtifactLinkDeclaration, PluginDeployment, PluginFileHandlerDeclaration, PluginLimitsDeclaration, PluginLocalAccessDeclaration, PluginPermissionDeclaration, PluginEntrypointManifest, PluginRequirementDeclaration, PluginRouteMethod, PluginRouteDeclaration, PluginRuntimeDeclaration, PluginManifest, PluginLocalesDeclaration, SubjectContextAnswer, UiSubjectContextDeclaration, UiSubjectContextKind } from "./plugin-core-specs.js";
export { PLATFORM_ID_PREFIX, pluginRouteBase, stageOpeningView, contributionPolicies, type PluginContributionPolicy, SUBJECT_CONTEXT_PATH, SURFACE_BROWSER_PERMISSION, AGENT_SIDE_PANEL_PERMISSION, AGENT_RUN_PERMISSION, WORKSPACE_READ_PERMISSION, UI_SUBJECT_CONTEXT_KIND_PATTERN, isUiSubjectContextKind, browserSiteDeclarations } from "./plugin-core-specs.js";
export type { PluginRouteRequest, PluginRouteStreamLine, PluginExecutionControl, PluginRouteResponse, PluginRouteBinding } from "./plugin-capability-specs.js";
export { pluginErrors, type PluginDeclarationProblem } from "./plugin-core-specs.js";
export { AGENT_WORK_KIND } from "./plugin-capability-specs.js";
export type { PluginAgentClient, PluginAgentRole, PluginAgentStartInput, PluginAgentWork } from "./plugin-capability-specs.js";
export type { PluginReadGroupDeclaration } from "./plugin-capability-specs.js";
export type { PluginInstallationClient, PluginInstallationView } from "./plugin-core-specs.js";
export type { MemoryCardDeclaration, MemoryCategoryDeclaration, MemoryCardRead, MemoryCategoryRead, PluginMemoryDeclaration } from "./plugin-memory.js";
export type { PluginNotificationClient, PluginNotificationPost, PluginNotificationReceipt, PluginNotificationSettle } from "./notifications.js";

/** The provider id the Host registers its plugin install service under (installing, and importing Skills as a package): one name, shared by the Host and the AI kit's reporter table (`services/kit`). */
export const PLUGIN_INSTALL_PROVIDER_ID = "plugin-install";

export type PluginLifecycleState = keyof typeof STATE_VOCABULARIES.pluginLifecycle.states;

export interface PluginInstanceRecord {
  install_id: string;
  /** Changes on confirmed reinstall, unlike the stable private-data namespace. */
  installation_generation: string;
  plugin_id: string;
  publisher_id: string;
  /** Digest of the approved package bytes, when installed from a package. */
  package_digest?: string;
  manifest_digest: string;
  deployment: PluginDeployment;
  selected_entrypoint: string;
  grants: string[];
  /** Trusted host provenance, never read from a plugin Manifest. */
  execution: "host" | "sandbox";
  state: PluginLifecycleState;
  recovery_count: number;
  last_error_code: string | null;
  installed_at: string;
  updated_at: string;
  uninstalled_at: string | null;
  retain_private_data: boolean;
  /**
   * The UUID's installation retains its declared file directory across package replacements and an uninstall that keeps data.
   * Runtime clears this flag after an explicit data discard removes the directory from the Home and its partitions (S-64).
   */
  holds_owner_files?: boolean;
  /**
   * Where the installation's package is read (129-6 ②): `release` when it was a package the application's preinstalled list named as it
   * was installed, read from the application's folder and never kept in the Home; absent for a package the Home keeps. Written by the
   * Runtime from the list, never from a Manifest or a caller. A `release` row whose package the running release no longer lists is
   * withdrawn (`plugin.package_withdrawn`); a Home package that went missing stays `plugin.package_missing`.
   */
  package_source?: "release";
  /** Defaults this release installation still needs to record in the consent ledger. Only the ledger can authorize them. */
  pending_preinstall_consents?: readonly PluginConsentGrant[];
  /**
   * The person is still trying it out (batch 114-2): it runs as any installed plugin does, in the personal space alone, until they keep it.
   * Written with the first installation from the sheet that said so; it goes when they keep it, uninstall it or install another package over it.
   */
  trial?: PluginTrial;
  /**
   * The package that ran here before this one and is kept, one and no more, for the person to go back to (batch 114-4, S-plugin-earlier-version). One
   * that only declares is not kept (S-content-package).
   */
  previous?: PluginEarlierPackage;
  /**
   * `is`: this package is an earlier one the person went back to. `was`: they did so once, and a later one has taken its place since; or it was installed
   * over data that another package left, and nobody can say which of the two came first.
   */
  went_back?: "is" | "was";
}

/** Read from the Home's store, and only by these digests. */
export interface PluginEarlierPackage { readonly package_digest: string; readonly manifest_digest: string; readonly replaced_at: string }
/** What an installation's record says of the version before it. */
export type PluginEarlierVersion = Pick<PluginInstanceRecord, "previous" | "went_back">;

/** Who made the package a person is trying, as the Host proved it: the plugin whose page handed it over, and that plugin's own name for the work. */
export interface PluginTrialSource { readonly plugin_id: string; readonly ref: string }
export interface PluginTrial { readonly source: PluginTrialSource; readonly since: string }

/** Bind a source to the current connection and settings without restarting the plugin. */
export type PluginSource = (binding: IntegrationBinding) => BoundSource | Promise<BoundSource>;

export interface BoundSource {
  normalize?(values: Readonly<Record<string, string>>): Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;
  connector_driver: ConnectorDriver;
  signal_adapter: RawEventAdapter;
  /**
   * How the source's account reads after a pull, from the pull's cursor and the label it has now; `null` keeps both as they are.
   * Without it the source's account label and configuration stay as they are.
   */
  account?(cursor: unknown, current_account_label: string | null): import("./plugin-integrations.js").IntegrationAccountPresentation | null;
}

export type AccountIdentity =
  | { ok: true; login: string; account_id?: string; scopes?: readonly string[] }
  | { ok: false; failure: string; message: string; http_status?: number; retryAfterAt?: string };

export interface PluginAccountReader {
  identity(control: import("../services/connector-host.js").ConnectorCallControl): Promise<AccountIdentity>;
}

/** Implementations delivered at start, checked against the Manifest before use. */
export interface PluginContribution {
  /** Keyed by the service this Manifest brings. Only the Host knows which credential backs a call. */
  accounts?: Readonly<Record<string, PluginAccountReader>>;
  /** Binding a source may first load its worker. */
  sources?: Readonly<Record<string, PluginSource>>;
  /** Search implementations keyed by their Manifest integration_id. The Host owns the selected account. */
  web_search?: Readonly<Record<string, import("./plugin-readers.js").WebSearchReader>>;
  documents?: Readonly<Record<string, import("./plugin-readers.js").DocumentReader>>;
  recent_mail?: Readonly<Record<string, import("./plugin-readers.js").RecentMailReader>>;
  site_readers?: Readonly<Record<string, import("./plugin-readers.js").SiteReader>>;
  presentSource?(id: string, input: import("./plugin-integrations.js").SourcePresentationInput): import("./plugin-integrations.js").SourcePresentation | Promise<import("./plugin-integrations.js").SourcePresentation>;
  /** Resolved by the executor. Partition libraries always use the Host's declared adapter. */
  sync?: readonly import('./plugin-sync.js').PluginSyncBinding[];
  /** Owner projections captured by this activation, including its current derived-data hooks. */
  syncProjections?: Readonly<Record<string, import('./plugin-sync.js').PluginSyncProjection>>;
  actions?: readonly import("./actions.js").ActionHandlerBinding[];
  /** The machines the code runs (`machine.describe()`); checked both ways against the Manifest's `state_machines`. */
  state_machines?: readonly StateMachineDeclaration[];
  /** Contributions for the views the Manifest declares. */
  views?: readonly UiPageContribution[];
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
  onDue?(entry: import("./plugin-capability-specs.js").PluginDueDelivery, context: import("./plugin-capability-specs.js").PluginDueContext):
    void | import("./plugin-capability-specs.js").PluginDueOutcome | Promise<void | import("./plugin-capability-specs.js").PluginDueOutcome>;
  /**
   * A round the person queued behind another conversation (`agent.project-board.queue`) may begin: only this plugin knows what it is, so it starts it and
   * says what came of that (`AgentContinuationStartAnswer`). Every other round a session goes on in the platform starts itself. The platform decides
   * when to ask, wakes the plugin for it, asks one session once at a time, and asks again (S-continuation-start). It runs as the declared job
   * `continue`, with that job's permissions, so it may keep the round's follower. An error is a refusal the person sees.
   */
  onContinue?(session: PluginContinuation, control: import("./plugin-capability-specs.js").PluginJobControl): Promise<import("../services/agent-collaboration.js").AgentContinuationStartAnswer>;
}

/** The session that may go on, and the wait of it that is over. */
export type PluginContinuation = Pick<import("../services/agent-collaboration.js").AgentContinuationStartRequest, "runtime_id" | "session_id" | "request_key" | "wait_id">;

/** The job a plugin with `onContinue` declares (Manifest `background.jobs`): what it may use when it starts a session's next round. */
export const CONTINUE_JOB = "continue";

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

/** Data ports for a declared partition collection. Sync never receives activation, actions, model or background execution. */
export type PartitionSyncContext = Pick<PluginStartContext, "project_id" | "sync" | "copy"> & {
  readonly services?: Pick<PluginHostServices, "ownerFiles" | "due"> & {
    readonly database?: Pick<NonNullable<PluginHostServices["database"]>, "get">;
  };
};

export interface PluginDefinition {
  syncProjection?: import("./plugin-sync.js").PluginSyncProjector;
  manifest: PluginManifest;
  /** Set only by the trusted loading adapter. Generated bytes must never be imported by a native loader. */
  execution?: "host" | "sandbox";
  /** Set by the package loader from the parsed payload. */
  readonly package_digest?: string;
  /** Validators for the event types this Plugin publishes. */
  event_types?: readonly PluginEventType[];
  /** The body of each of the Manifest's `prompts`, by prompt id: the package's `prompts/<prompt_id>.md`. */
  prompt_bodies?: Readonly<Record<string, string>>;
  /**
   * Bodies of the Manifest's `methods`, matched by id and version, for a plugin the catalog registers nothing for. An installed
   * package's are its own declarations with the bodies it ships, checked again at start: registered while it runs, as the catalog's are when the Host starts, and withdrawn when it stops (disabled,
   * uninstalled, replaced). A declared method without a body here is not registered; the developer diagnostics say so.
   */
  methods?: readonly PluginMethodDefinition[];
  start(context: PluginStartContext): Promise<PluginContribution>;
  stop?(context: PluginStartContext): Promise<void>;
}

export interface PluginExecutorHandle {
  contribution: PluginContribution;
  /** Host-trusted owner actor of this activation, used to evaluate `owner_only` action declarations in the Host. */
  readonly actor_id?: string;
}

/** What a cleanup of an uninstallation may take besides what the Host kept for that installation alone (S-64). */
export interface PluginInstallationCleanup {
  /**
   * Runtime grants cleanup of the UUID's file directories when the installation holds them and its data is being discarded.
   */
  readonly owner_files: boolean;
}

export interface PluginStartControl {
  assertCurrent?: () => void;
  /** Only a partition opening or waking in the background may defer loading code. */
  openingPartition?: boolean;
}

export interface PluginExecutor {
  start(definition: PluginDefinition, context: PluginStartContext, openingPartition?: boolean): Promise<PluginExecutorHandle>;
  stop(definition: PluginDefinition, context: PluginStartContext): Promise<void>;
  /** The installation is uninstalled and its row saved: remove what the Host kept for it (PG-051 Q1 b). Must be idempotent: uninstall retries call this again, including after a cleanup failure or a completed uninstall. */
  uninstalled?(record: PluginInstanceRecord, cleanup: PluginInstallationCleanup): Promise<void> | void;
  /** Synchronous, idempotent Host cleanup of the earlier uninstalled `record`. With `retain_private_data: false`, before a reinstall registers code or saves a new row: remove its owner files (only when `cleanup.owner_files`), then private KV; a throw refuses the reinstall. With retained data and explicit `discard_kept_data`, called after the replacement row is saved as before; the Host's existing kept-data handling remains responsible for private KV. */
  keptDataDiscarded?(record: PluginInstanceRecord, cleanup: PluginInstallationCleanup): void;
}

export interface PluginRuntimeRepository {
  get(installId: string): PluginInstanceRecord | null;
  list(pluginId?: string): PluginInstanceRecord[];
  save(record: PluginInstanceRecord, manifest?: PluginManifest): void;
}

export interface PluginLifecycleReceipt {
  receipt_id: string;
  operation: "install" | "start" | "upgrade" | "stop" | "crash" | "recover" | "uninstall";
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
    /** Only a new installation starts a trial; one that stands keeps what it has. */
    trial?: PluginTrialSource;
  }): PluginLifecycleReceipt;
  /**
   * Explicit replacement of the same plugin UUID's content (decision 70: no version order), after the grant check. `trial`: what the
   * replaced installation's trial becomes (`null` ends it); absent, it stays as it is. `earlier`: what its record says from then on of the version
   * before, written with the replacement; absent, it stays too. A quarantined installation is replaced only by the version before (`previous`).
   */
  upgrade(input: { install_id: string; definition: PluginDefinition; deployment?: PluginDeployment; grants?: string[]; trial?: PluginTrial | null; earlier?: PluginEarlierVersion; assertCurrent?: () => void }): Promise<PluginLifecycleReceipt>;
  /** Lets go of the version before: nobody goes back to it any more, and with `all` nor is it told that somebody did. Only the installation `expected` names. */
  forgetEarlier(installId: string, expected: Pick<PluginInstanceRecord, "installation_generation" | "manifest_digest" | "package_digest">, what: "previous" | "all", assertCurrent?: () => void): Promise<PluginInstanceRecord>;
  /** The person keeps what they were trying: the installation `expected` names goes on as it is, without `trial`. */
  endTrial(installId: string, expected: Pick<PluginInstanceRecord, "installation_generation" | "manifest_digest" | "package_digest">, assertCurrent?: () => void): Promise<PluginInstanceRecord>;
  /**
   * Whether the installation, installed and not stopped, holds `permission` now: the Host's one permission service answers (its
   * `servicePermits`, the same answer every service the plugin uses reads), so the person's switch takes effect at once (perm-11b).
   * A test's bare Runtime, given no permission service, answers from what the installation was installed with.
   */
  holds(installId: string, permission: string): boolean;
  /** A controlled start rechecks the caller under the installation lock and after redemption before saving. */
  start(installId: string, control?: PluginStartControl & { beforeEffect?: () => Promise<void> }): Promise<PluginLifecycleReceipt>;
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
  material?: import("../services/connector-host.js").SourceMaterial;
  version?: string;
  externalId: string;
  /** What it says became of one thing of the service, for who waits for it (`PluginMessageDeclaration`). */
  message?: import("../services/connector-host.js").ConnectorMessage;
  title: string;
  summary: string;
  body?: string;
  url?: string;
  occurredAt?: string;
  sourceCreatedAt?: string;
  sourceUpdatedAt?: string;
  kind?: "message" | "notification" | "issue" | "pr" | "mention" | "update";
  priority?: "low" | "medium" | "high" | "urgent";
  tags?: string[];
  author?: string;
  /** The files it came with. Listed on every pull; read one by one, and only when asked for. */
  attachments?: readonly import("../services/connector-host.js").SourceAttachment[];
  /** Why `body` is not here although the item has one: the service sent more than one read may hold. `summary` still stands. */
  body_omitted?: "too_large";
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

export type IntegrationProviderSyncResult = { details?: import("../services/connector-host.js").PollDetails } & (
  | {
      ok: true;
      mode: "live" | "fixture";
      items: IntegrationProviderItem[];
      cursor: unknown;
      /** The provider stopped at its batch limit and has more from the returned cursor: the listener reads on in the same run. */
      more?: boolean;
    }
  | {
      ok: false;
      mode: "live";
      failure: IntegrationProviderFailure;
      message: string;
      action?: string;
      httpStatus?: number;
      retryAfterAt?: string;
      cursor?: unknown;
    });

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
    /** `preview` shows what the account holds and keeps no position: a source that otherwise only tells of changes lists something instead. */
    mode?: "normal" | "rebuild_cursor" | "preview";
    /** For who waits: only what happened from then on is news to them. With no cursor a source that else lists all it has goes no further back. Where the service no longer keeps the place of a cursor it answers `stale_history`, and is asked again with none. */
    since?: string;
  }, control: import("../services/connector-host.js").ConnectorCallControl): Promise<IntegrationProviderSyncResult>;
  /** Where one of an item's files is (`IntegrationProviderItem.attachments`); a provider that lists none leaves it out. */
  attachment?(input: { item_id: string; attachment_id: string }, control: import("../services/connector-host.js").ConnectorCallControl):
    Promise<import("../services/connector-host.js").SourceAttachmentLocation | null>;
}
