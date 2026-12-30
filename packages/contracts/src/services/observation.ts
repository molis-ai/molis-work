import { objectSchema } from "../platform/shared-helpers.js";
import type { ActionCallContext, ActionDefinition } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import { ACTION_ERROR_KIND_NAMES } from "../platform/action-errors-and-client.js";
import type { CallPrincipal } from "../platform/permissions.js";
import { observationHoldActions, observationSummaryAction, OBSERVATION_ENTRIES, OBSERVATION_OUTCOMES, OBSERVATION_QUERY_FIELDS, OBSERVATION_RECORD_KINDS, OBSERVATION_SOURCE_CLASSES, OBSERVATION_USE_FIELD, OBSERVATION_USES, observationNullableToken as nullableToken, observationToken as token, observationVersion } from "./observation-parts.js";

export { OBSERVATION_ENTRIES, OBSERVATION_LIMITS, OBSERVATION_OUTCOMES, OBSERVATION_RECORD_KINDS, OBSERVATION_SOURCE_CLASSES, OBSERVATION_USES } from "./observation-parts.js";
export { OBSERVATION_BUSINESS_SERVICES, OBSERVATION_INTERACTION_STAGES, OBSERVATION_SUMMARY_GROUPS, OBSERVATION_SUMMARY_MAX_GROUPS, OBSERVATION_WORK_STAGES, type ObservationActionSummary, type ObservationKnownSum, type ObservationModelBilling, type ObservationModelSummary, type ObservationSkillStage, type ObservationSummary, observationSummaryAction, type ObservationSummaryGroup, type ObservationSummaryGroupBy, type ObservationSummaryInput, type ObservationSummaryTotals, type ObservationToolSummary, type ObservationWorkStage, type ObservationWorkSummary } from "./observation-parts.js";
export type {
  ObservationHandiwork,
  ObservationHoldListInput,
  ObservationHoldListOutput,
  ObservationHoldPutInput,
  ObservationHoldPutResult,
  ObservationHoldReleaseInput,
  ObservationHoldReleaseResult,
  ObservationHoldView,
} from "./observation-parts.js";

export const OBSERVATION_PROVIDER_ID = "system.observation";

export type ObservationSourceClass = (typeof OBSERVATION_SOURCE_CLASSES)[number];
/** The classes an owner may say about its own facts: whether a batch is a first read, a catch-up or an import. Nothing else is self-declared. */
export const OBSERVATION_OWNER_SOURCE_CLASSES = ["first_read", "catch_up", "imported"] as const satisfies readonly ObservationSourceClass[];
export type ObservationOwnerSourceClass = (typeof OBSERVATION_OWNER_SOURCE_CLASSES)[number];

export type ObservationOutcome = (typeof OBSERVATION_OUTCOMES)[number];

export type ObservationEntry = (typeof OBSERVATION_ENTRIES)[number];

/**
 * Why a piece of evidence is not there (design §6). `expired`: the retention clean-up of batch 29 removed it. `purged`: the person cleared
 * a plugin's data and its content went with it. `by_rule`: a rule keeps it out (a refusal's minimal row, a page read's result).
 */
export const OBSERVATION_MISSING_REASONS = ["not_obtained", "truncated", "redacted", "expired", "purged", "forbidden", "by_rule"] as const;
export type ObservationMissingReason = (typeof OBSERVATION_MISSING_REASONS)[number];
/** The reasons a writer may give; `expired` and `purged` are the observation layer's own, written when it removes content. */
export const OBSERVATION_WRITER_MISSING_REASONS = ["not_obtained", "truncated", "redacted", "forbidden", "by_rule"] as const;
export type ObservationWriterMissingReason = (typeof OBSERVATION_WRITER_MISSING_REASONS)[number];

/** What the coverage register says about one kind of fact (design §8; the ten states the settings page shows). */
export const OBSERVATION_COVERAGE_STATES = ["complete", "not_connected", "unavailable", "lost", "truncated", "redacted", "expired", "purged", "not_applicable", "by_rule"] as const;
export type ObservationCoverageState = (typeof OBSERVATION_COVERAGE_STATES)[number];

/** A fact name: `<owner prefix>.<name>`, lower case, dot-joined. A plugin's prefix is its own `plugin_uuid`; the services' are listed below. */
export const OBSERVATION_FACT_PATTERN = "^[a-z0-9][a-z0-9-]*(\\.[a-z][a-z0-9_-]*)+$";

/**
 * The prefixes the platform's own writers use. The shell writes `ui.*` only; the action gateway's exit writes `action.*`. A service is given
 * its one prefix when the Host wires its sink, and a fact of another prefix from it is dropped and counted (§8).
 */
export const OBSERVATION_SERVICE_PREFIXES = {
  gateway: "action",
  shell: "ui",
  agent: "agent",
  assistant: "assistant",
  home: "home",
  automation: "automation",
  scheduler: "scheduler",
  connections: "connections",
  sessions: "sessions",
  grants: "grants",
  vcs: "vcs",
} as const;
export type ObservationService = keyof typeof OBSERVATION_SERVICE_PREFIXES;

/** Whose fact it is, from the writer's trusted identity. */
export type ObservationOwner =
  | { readonly kind: "plugin"; readonly id: string }
  | { readonly kind: "service"; readonly id: ObservationService }
  | { readonly kind: "shell" };

export interface ObservationSubject {
  readonly kind: string;
  readonly id: string;
  readonly version?: string | number;
}

/** A reference to a version the owner keeps itself (an artifact version, a memory revision, a Todo change, a workflow hand-over). */
export interface ObservationOwnerVersionRef { readonly kind: "owner"; readonly owner: string; readonly id: string; readonly version: string | number }
/** Content the owner does not keep (D1): the observation layer stores it once by digest. JSON is given as its text. */
export interface ObservationContent { readonly kind: "content"; readonly media_type: string; readonly text: string }
export interface ObservationMissingInput { readonly kind: "missing"; readonly reason: ObservationWriterMissingReason }
/** Stored: a body the layer does not keep (too large, or a page read's result) keeps its digest and length. */
export interface ObservationMissing { readonly kind: "missing"; readonly reason: ObservationMissingReason; readonly digest?: string; readonly bytes?: number }
/**
 * A stored snapshot: a keyed digest (HMAC-SHA256 under the Home's observation digest key, so a copy of the store cannot confirm a guessed
 * text) of its text after credential shapes were redacted, that text's length, and its media type. The body is kept
 * compressed and encrypted (contract-design §6). `redacted`: the text had credential shapes, which were replaced before it was kept.
 */
export interface ObservationSnapshotRef {
  readonly kind: "snapshot"; readonly digest: string; readonly bytes: number; readonly media_type: string; readonly redacted?: true;
}

export interface ObservationEvidenceInput { readonly role: string; readonly ref: ObservationOwnerVersionRef | ObservationContent | ObservationMissingInput }
export interface ObservationEvidence { readonly role: string; readonly ref: ObservationOwnerVersionRef | ObservationSnapshotRef | ObservationMissing }

/** The versions in force: references only. The platform version is stamped by the observation layer. */
export interface ObservationConditionsInput {
  /** A plugin has no version (decision 70): it is named by its UUID alone. */
  readonly plugin?: { readonly id: string };
  /** Prompts have no version numbers (decision 70): each is identified by its key and content hash. */
  readonly prompts?: readonly { readonly key: string; readonly hash: string }[];
  /** A Skill keeps only its latest version (decision 70): it is named by its id alone. */
  readonly skills?: readonly { readonly id: string }[];
  readonly model?: { readonly provider: string; readonly model_id: string };
  /** Tool names a round was frozen with (an Agent run's `host_tools`): with no role version, this says what the role ran with. */
  readonly tools?: readonly string[];
}
export interface ObservationConditions extends ObservationConditionsInput { readonly platform_version: string }

/** Small values of one kind of fact: codes, durations, counts, positions. Never a body: that is evidence. */
export type ObservationDetail = Readonly<Record<string, string | number | boolean>>;

/**
 * The `detail` keys the observation layer writes itself, from the tool attempt the work is running in (63-1). `tool_call_id` with the record's
 * `run_id` names the attempt; `parent_run_id` names the attempt's round where the record has a run of its own (a model call an action made).
 * What a plugin or the shell says under these names is dropped, so a link is always the Host's word. Absent: not linked, never guessed.
 */
export const OBSERVATION_LINK_KEYS = ["tool_call_id", "parent_run_id"] as const;

/**
 * What sort of failure a failed record is (`detail.failure_class`), worked out from a structured code and never from a message (S-18 keeps the
 * message out). The same sorts as an action error's; `outcome_unknown`: it was sent, and whether it took effect is not known; `unclassified`:
 * its owner's code is on record and the platform has no sort for it.
 */
export const OBSERVATION_FAILURE_CLASSES = [...ACTION_ERROR_KIND_NAMES, "outcome_unknown", "unclassified"] as const;
export type ObservationFailureClass = (typeof OBSERVATION_FAILURE_CLASSES)[number];

/** Another owner's delivery: a plugin by its `plugin_uuid`, a platform service by its name, and the `work_ref` that owner uses. */
export interface ObservationDeliveryRef { readonly owner: string; readonly work_ref: string }

/** One fact as a writer gives it. Who, where, when it arrived and which operation it belongs to are taken from the trusted context. */
export interface ObservationFactInput {
  readonly fact: string;
  readonly outcome: ObservationOutcome;
  readonly stage?: string;
  readonly occurred_at?: string;
  readonly subjects?: readonly ObservationSubject[];
  readonly source_class?: ObservationOwnerSourceClass;
  /**
   * A run or a piece of work the writer knows this belongs to; absent means not linked, never guessed. `confirmed_by`: the writer only passed
   * this work on, and that owner's own receipt is what proves it was delivered, so this record is a reference and not a second delivery.
   */
  readonly work?: { readonly run_id?: string; readonly work_ref?: string; readonly confirmed_by?: ObservationDeliveryRef };
  readonly conditions?: ObservationConditionsInput;
  readonly detail?: ObservationDetail;
  readonly evidence?: readonly ObservationEvidenceInput[];
}

/** Which operation a record belongs to. `call_id` is shared by every call of one operation; `invocation_id` is one action call. */
export interface ObservationWork {
  readonly call_id: string | null;
  readonly invocation_id?: string;
  readonly parent_invocation_id?: string;
  readonly runtime_session_id?: string;
  readonly run_id?: string;
  readonly work_ref?: string;
  readonly confirmed_by?: ObservationDeliveryRef;
}

/** One stored record. Batch 29's read actions return this shape. */
export interface ObservationRecord {
  readonly record_id: string;
  readonly owner: ObservationOwner;
  readonly fact: string;
  readonly stage?: string;
  readonly outcome: ObservationOutcome;
  /** `principal_kind` is the signed caller's kind (`CallPrincipal`); null for the Host's own background work. */
  readonly actor: { readonly actor_id: string; readonly principal_kind?: CallPrincipal["kind"] | null; readonly audience: string; readonly delegated_by?: string };
  readonly entry: ObservationEntry;
  readonly project_id: string | null;
  readonly install_id?: string;
  readonly subjects: readonly ObservationSubject[];
  readonly occurred_at: string;
  readonly received_at: string;
  /** The writer's time was later than arrival; `occurred_at` is the arrival. */
  readonly clock_adjusted?: true;
  readonly work: ObservationWork;
  readonly source_class: ObservationSourceClass;
  readonly conditions: ObservationConditions;
  readonly detail: ObservationDetail;
  readonly evidence: readonly ObservationEvidence[];
  /** Identical high-frequency records folded into this one (declared in the coverage register): how many, and the last time. */
  readonly coalesced?: { readonly count: number; readonly last_at: string };
}

/**
 * Who acted, for a fact with no action call behind it (a timer firing, a background sync, a model round's events). Work that an action
 * call began and that goes on after it returned (an Agent round) names that call's `call_id` and the installation that made it, from
 * the Host's own record of the start, so its facts join the calls of the same operation.
 */
export interface ObservationBackgroundOrigin {
  readonly kind: "background";
  readonly actor_id: string;
  readonly project_id: string | null;
  readonly entry: Extract<ObservationEntry, "background" | "schedule" | "agent" | "host">;
  readonly call_id?: string;
  readonly install_id?: string;
}

/** Records the facts of one piece of work, bound to who and where once, when the work began. Queued at once: never throws, waits or reads. */
export interface ObservationRecorder {
  record(fact: ObservationFactInput): void;
}

/**
 * How a platform service records (contract-design §4). The Host gives each service its own sink, which fixes the owner and the prefix; a
 * service that is not wired records nothing. A service binds when a piece of work begins (a round starts, a timer fires, a search runs),
 * with the call it is serving or a background origin, because the facts may come later than that call's own scope (a Prologue event does).
 */
export interface ObservationSink {
  bind(origin: ActionCallContext | ObservationBackgroundOrigin): ObservationRecorder;
}

const version = observationVersion;
const OWNER_REF = objectSchema({ kind: { const: "owner" }, owner: token, id: token, version });
const CONTENT = objectSchema({ kind: { const: "content" }, media_type: token, text: { type: "string" } });
const MISSING = objectSchema({ kind: { const: "missing" }, reason: { enum: OBSERVATION_WRITER_MISSING_REASONS } });
const FACT_SCHEMA = objectSchema({
  fact: { type: "string", pattern: OBSERVATION_FACT_PATTERN },
  outcome: { enum: OBSERVATION_OUTCOMES },
  stage: { type: "string", minLength: 1 },
  occurred_at: { type: "string", format: "date-time" },
  subjects: { type: "array", items: objectSchema({ kind: token, id: token, version }, ["kind", "id"]) },
  source_class: { enum: OBSERVATION_OWNER_SOURCE_CLASSES },
  work: objectSchema({ run_id: token, work_ref: token, confirmed_by: objectSchema({ owner: token, work_ref: token }) }, []),
  conditions: objectSchema({
    plugin: objectSchema({ id: token }),
    prompts: { type: "array", items: objectSchema({ key: token, hash: token }) },
    skills: { type: "array", items: objectSchema({ id: token }) },
    model: objectSchema({ provider: token, model_id: token }),
    tools: { type: "array", items: token },
  }, []),
  detail: { type: "object",
    additionalProperties: { type: ["string", "number", "boolean"] } },
  evidence: { type: "array",
    items: objectSchema({ role: token, ref: { oneOf: [OWNER_REF, CONTENT, MISSING] } }) },
}, ["fact", "outcome"]);

export interface ObservationReportInput { readonly facts: readonly ObservationFactInput[] }
export interface ObservationReportResult {
  readonly accepted: number;
  /** A fact that is not the caller's to write is dropped alone; the rest of the report stands. */
  readonly rejected: readonly { readonly index: number; readonly code: string }[];
}

export type ObservationRecordKind = (typeof OBSERVATION_RECORD_KINDS)[number];

/** Space breakdown categories: the five record kinds plus stored evidence snapshots (files / images / bodies). */
export const OBSERVATION_SPACE_KINDS = ["user", "ai", "content", "flow", "present", "files"] as const;
export type ObservationSpaceKind = (typeof OBSERVATION_SPACE_KINDS)[number];

export type ObservationUse = (typeof OBSERVATION_USES)[number];
export interface ObservationUses {
  readonly lookback: true;
  readonly assistant: boolean;
  readonly evaluation: boolean;
  readonly export: boolean;
  /** The person's usage and cost view (75-A). Off until they turn it on. */
  readonly statistics: boolean;
}
export interface ObservationUsesUpdate {
  readonly assistant?: boolean;
  readonly evaluation?: boolean;
  readonly export?: boolean;
  readonly statistics?: boolean;
}

/** Automatic retention modes (design §7, OCL-12). Default is `keep` (forever). */
export const OBSERVATION_RETENTION_MODES = ["keep", "365", "180", "90", "30", "manual"] as const;
export type ObservationRetentionMode = (typeof OBSERVATION_RETENTION_MODES)[number];
export const OBSERVATION_RETENTION_NEEDS = {
  weekly_report: 7,
  cross_period_compare: 60,
  evaluation_samples: 120,
} as const;
export type ObservationRetentionConsumer = keyof typeof OBSERVATION_RETENTION_NEEDS;
export interface ObservationRetentionRequirement {
  readonly consumer: ObservationRetentionConsumer;
  readonly need_days: number;
  readonly kept: boolean;
}

export interface ObservationRecordingState {
  readonly state: "recording" | "paused" | "catching_up";
  readonly paused_at?: string;
  readonly complete_since: string | null;
  readonly earliest_record_at: string | null;
  readonly catch_up_progress?: { readonly project_name?: string; readonly read_count: number };
}

export const OBSERVATION_SUBJECT_RESOLUTION_STATUSES = ["resolved", "missing", "unverified"] as const;
export type ObservationSubjectResolutionStatus = (typeof OBSERVATION_SUBJECT_RESOLUTION_STATUSES)[number];
export interface ObservationSubjectResolution {
  readonly kind: string;
  readonly id: string;
  readonly version?: string | number;
  readonly status: ObservationSubjectResolutionStatus;
}

export interface ObservationQueriedRecord extends ObservationRecord {
  /** The provider which answered this action, as recorded by the Host. */
  readonly provider_id?: string;
  readonly seq: number;
  readonly kind: ObservationRecordKind;
  readonly late: boolean;
  readonly subject_status?: readonly ObservationSubjectResolution[];
}

export interface ObservationQueryInput {
  /** Intersect this exact batch with all other filters and the current caller’s authorized projects. */
  readonly record_ids?: readonly string[];
  readonly use?: ObservationUse;
  readonly project_id?: string | null;
  readonly all_projects?: boolean;
  readonly replay_id?: string;
  readonly work_ref?: string;
  readonly call_id?: string;
  readonly invocation_id?: string;
  readonly runtime_session_id?: string;
  readonly run_id?: string;
  /** With `run_id`: what one tool attempt of that round did, the attempt's own record and the actions it called. */
  readonly tool_call_id?: string;
  readonly subject?: { readonly kind: string; readonly id?: string; readonly version?: string | number };
  readonly fact?: string;
  /** The provider that answered a call. */
  readonly provider_id?: string;
  readonly owner_kind?: ObservationOwner["kind"];
  readonly owner_id?: string;
  readonly entry?: ObservationEntry;
  readonly actor_id?: string;
  readonly outcomes?: readonly ObservationOutcome[];
  readonly source_classes?: readonly ObservationSourceClass[];
  readonly include_simulated?: boolean;
  readonly kinds?: readonly ObservationRecordKind[];
  readonly since?: string;
  readonly until?: string;
  readonly platform_version?: string;
  readonly after_seq?: number;
  readonly limit?: number;
  readonly resolve_subjects?: boolean;
  /** The latest records first, going back; `after_seq` then goes on from the last one read. Records otherwise come in the order they were written. */
  readonly newest_first?: boolean;
}

export interface ObservationQueryOutput {
  readonly records: readonly ObservationQueriedRecord[];
  readonly next_seq: number | null;
  readonly has_more: boolean;
  readonly recording: ObservationRecordingState;
}

export type ObservationEvidenceItemView =
  | { readonly role: string; readonly status: "available"; readonly ref: ObservationSnapshotRef; readonly text: string; readonly media_type: string; readonly bytes: number; readonly redacted?: true }
  | { readonly role: string; readonly status: "owner_ref"; readonly ref: ObservationOwnerVersionRef; readonly owner_resolvable: ObservationSubjectResolutionStatus }
  | { readonly role: string; readonly status: "missing"; readonly reason: ObservationMissingReason; readonly ref: ObservationMissing | ObservationSnapshotRef };

export interface ObservationEvidenceGetInput {
  readonly record_id: string;
  readonly role?: string;
  readonly use?: ObservationUse;
}
export interface ObservationEvidenceGetOutput {
  readonly record_id: string;
  readonly items: readonly ObservationEvidenceItemView[];
}

/** At most this many records per `observation.evidence.list@1` call; a larger set is read in pages of this size. */
export const OBSERVATION_EVIDENCE_LIST_MAX_RECORDS = 100;
export interface ObservationEvidenceListInput {
  readonly record_ids: readonly string[];
  readonly role?: string;
  readonly use?: ObservationUse;
}
/** One entry per distinct requested record, in request order, each authorized exactly as `observation.evidence.get@1` would. */
export interface ObservationEvidenceListOutput {
  readonly records: readonly ObservationEvidenceGetOutput[];
}

export const OBSERVATION_COVERAGE_SCOPE_FILTERS = ["all", "entry", "plugin", "flow"] as const;
export type ObservationCoverageScopeFilter = (typeof OBSERVATION_COVERAGE_SCOPE_FILTERS)[number];

export interface ObservationCoverageEntryView {
  readonly owner: string;
  readonly fact: string;
  readonly entry: string;
  readonly project_id: string;
  readonly kind: ObservationRecordKind;
  readonly scope_group: "entry" | "plugin" | "flow";
  readonly state: ObservationCoverageState;
  readonly since: string;
  readonly since_version: string;
  readonly reason: string | null;
  readonly truncated: number;
  readonly redacted: number;
  readonly by_rule: number;
  readonly updated_at: string;
}

export interface ObservationCoverageGapView {
  readonly gap_id: number;
  readonly owner: string;
  readonly fact: string;
  readonly entry: string;
  readonly project_id: string;
  readonly kind: ObservationRecordKind;
  readonly scope_group: "entry" | "plugin" | "flow";
  readonly state: ObservationCoverageState;
  readonly started_at: string;
  readonly ended_at: string;
  readonly count: number;
  readonly reason: string;
}

export interface ObservationCoverageGetInput {
  readonly use?: ObservationUse;
  readonly project_id?: string | null;
  readonly all_projects?: boolean;
  readonly scope_filter?: ObservationCoverageScopeFilter;
  readonly platform_version?: string;
  readonly since?: string;
  readonly until?: string;
}

export interface ObservationCoverageGetOutput {
  readonly recording: ObservationRecordingState;
  readonly entries: readonly ObservationCoverageEntryView[];
  readonly gaps: readonly ObservationCoverageGapView[];
  readonly versions: readonly string[];
  readonly activity_summary: { readonly has_records: boolean; readonly total_records: number; readonly has_gaps: boolean };
}

export interface ObservationSettingsView {
  readonly recording: ObservationRecordingState;
  readonly uses: ObservationUses;
  /** Live partitions for invalidating a displayed summary. Empty while statistics are off. */
  readonly statistics_projects: readonly string[];
  readonly retention: {
    readonly mode: ObservationRetentionMode;
    readonly requirements: readonly ObservationRetentionRequirement[];
    readonly shortfall: boolean;
    readonly last_cleanup_at?: string;
    readonly last_cleanup_deleted_records?: number;
    readonly last_cleanup_freed_bytes?: number;
  };
  readonly space_reminder_bytes: number | null;
  readonly evaluation_holds: { readonly count: number; readonly bytes: number; readonly retention_days: number };
}

/** The recorder's own switches. Retention and the space reminder are settings of `observation.preferences.write@1`, saved against a revision. */
export interface ObservationSettingsUpdateInput {
  readonly paused?: boolean;
  readonly uses?: ObservationUsesUpdate;
}

export interface ObservationSpaceView {
  readonly total_bytes: number;
  readonly total_records: number;
  readonly total_snapshots: number;
  readonly by_kind: readonly { readonly kind: ObservationSpaceKind; readonly bytes: number; readonly count: number }[];
  readonly by_project: readonly { readonly project_id: string; readonly bytes: number; readonly count: number }[];
  readonly reminder_bytes: number | null;
  readonly reminder_status: "none" | "ok" | "near" | "exceeded";
  readonly write_failure: { readonly has_recent_loss: boolean; readonly lost_count: number; readonly last_reason?: string; readonly last_at?: string };
}

export const OBSERVATION_CLEANUP_TIME_RANGES = ["before_90d", "before_30d", "before_7d", "custom"] as const;
export type ObservationCleanupTimeRange = (typeof OBSERVATION_CLEANUP_TIME_RANGES)[number];

export interface ObservationCleanupScopeInput {
  readonly time_range: ObservationCleanupTimeRange;
  readonly before?: string;
  readonly since?: string;
  readonly until?: string;
  readonly project_id?: string | null;
  readonly kinds?: readonly ObservationRecordKind[];
}

export interface ObservationCleanupPreview {
  readonly scope: ObservationCleanupScopeInput & {
    readonly resolved_since?: string;
    readonly resolved_until: string;
    readonly kinds: readonly ObservationRecordKind[];
  };
  readonly matching_records: number;
  readonly estimated_freed_bytes: number;
  readonly unreferenced_snapshots: number;
  readonly preserved: {
    readonly business_objects: true;
    readonly evaluation_samples_count: number;
  };
  readonly impacts: readonly {
    readonly impact: "timeline_expired_gap" | "comparison_basis_lost" | "evaluation_samples_kept";
    readonly affected: boolean;
  }[];
}

export interface ObservationCleanupResult {
  readonly deleted_records: number;
  readonly deleted_snapshots: number;
  readonly freed_bytes: number;
  readonly gap_recorded: boolean;
  readonly cleaned_at: string;
}

const RECORDING_STATE_SCHEMA = objectSchema({
  state: { enum: ["recording", "paused", "catching_up"] },
  paused_at: { type: "string" },
  complete_since: { type: ["string", "null"] },
  earliest_record_at: { type: ["string", "null"] },
  catch_up_progress: objectSchema({ project_name: { type: "string" }, read_count: { type: "integer", minimum: 0 } }, ["read_count"]),
}, ["state", "complete_since", "earliest_record_at"]);
/**
 * Closed on purpose (batch 113 W1-b keeps this one refusing): every field that narrows a clean-up is optional and a missing one means
 * "all", so a misspelled `project_id` or `kinds` dropped as undeclared would delete records of every project or kind (C-08). An undeclared
 * field is refused here, in the preview and the apply alike.
 */
const CLEANUP_SCOPE_SCHEMA = { ...objectSchema({
  time_range: { enum: OBSERVATION_CLEANUP_TIME_RANGES },
  before: { type: "string" },
  since: { type: "string" },
  until: { type: "string" },
  project_id: nullableToken,
  kinds: { type: "array", maxItems: OBSERVATION_RECORD_KINDS.length, items: { enum: OBSERVATION_RECORD_KINDS } },
}, ["time_range"]), additionalProperties: false } as const;
const SETTINGS_VIEW_SCHEMA = objectSchema({
  recording: RECORDING_STATE_SCHEMA,
  statistics_projects: { type: "array", items: token },
  uses: objectSchema({
    lookback: { const: true },
    assistant: { type: "boolean" },
    evaluation: { type: "boolean" },
    export: { type: "boolean" },
    statistics: { type: "boolean" },
  }),
  retention: objectSchema({
    mode: { enum: OBSERVATION_RETENTION_MODES },
    requirements: { type: "array", items: objectSchema({
      consumer: { enum: ["weekly_report", "cross_period_compare", "evaluation_samples"] },
      need_days: { type: "integer", minimum: 1 },
      kept: { type: "boolean" },
    }) },
    shortfall: { type: "boolean" },
    last_cleanup_at: { type: "string" },
    last_cleanup_deleted_records: { type: "integer", minimum: 0 },
    last_cleanup_freed_bytes: { type: "integer", minimum: 0 },
  }, ["mode", "requirements", "shortfall"]),
  space_reminder_bytes: { type: ["integer", "null"], minimum: 0 },
  evaluation_holds: objectSchema({
    count: { type: "integer", minimum: 0 },
    bytes: { type: "integer", minimum: 0 },
    retention_days: { type: "integer", minimum: 1 },
  }),
});

export const observationActions = {
  /**
   * The shell's and the plugins' way in (§4). The owner is the caller: the shell, only through the Host's own route and the entry credential it
   * issues for that request, writes `ui.*`; a plugin writes facts under its own `plugin_id` (from the Host-issued caller). Agents, MCP clients and
   * workflows do not report: what they do is recorded where it happens.
   */
  report: {
    capability_id: "observation.report",
    operation: "command",
    action: { title: "Record work activity", description: "Record interface stages or the calling plugin's own facts locally. Limit records to the caller's own activity and leave business data unchanged.",
      kind: "operation", scope: "home", effect: "local_write", audiences: ["user", "plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<ObservationReportInput>()(objectSchema({
        facts: { type: "array", minItems: 1, items: FACT_SCHEMA } })),
      output_schema: objectSchema({ accepted: { type: "integer", minimum: 0 },
        rejected: { type: "array", items: objectSchema({ index: { type: "integer", minimum: 0 }, code: token }) } }) },
  } as ActionDefinition<ObservationReportInput, ObservationReportResult>,

  /** Query stored work records by work, object, time, version or incremental `seq` cursor (§16.2). */
  recordsQuery: {
    capability_id: "observation.records.query",
    operation: "query",
    action: { title: "Search work records", description: "What was done in this project and when, by whom and from where. Query by work, object, entry, time, revision or incremental cursor. Respect purpose settings and cross-project access boundaries.",
      kind: "query", scope: "home", effect: "read", audiences: ["user", "agent", "workflow", "plugin", "mcp"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<ObservationQueryInput>()(objectSchema({
        use: OBSERVATION_USE_FIELD,
        ...OBSERVATION_QUERY_FIELDS,
        record_ids: { type: "array", minItems: 1, items: token },
      }, [])),
      output_schema: objectSchema({
        records: { type: "array" },
        next_seq: { type: ["integer", "null"] },
        has_more: { type: "boolean" },
        recording: RECORDING_STATE_SCHEMA,
      }) },
  } as ActionDefinition<ObservationQueryInput, ObservationQueryOutput>,

  /** Unseal or resolve the evidence items of one record, gated by use switches and project reach (§16.2). */
  evidenceGet: {
    capability_id: "observation.evidence.get",
    operation: "query",
    action: { title: "Read evidence", description: "Read an evidence snapshot or verify a reference to its owner's version by record ID. Purpose settings and cross-project access apply.",
      kind: "query", scope: "home", effect: "read", audiences: ["user", "agent", "workflow", "plugin", "mcp"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<ObservationEvidenceGetInput>()(objectSchema({
        record_id: token,
        role: token,
        use: OBSERVATION_USE_FIELD,
      }, ["record_id"])),
      output_schema: objectSchema({
        record_id: token,
        items: { type: "array" },
      }) },
  } as ActionDefinition<ObservationEvidenceGetInput, ObservationEvidenceGetOutput>,

  /** Unseal the evidence of several records in one call, each record gated exactly as `evidenceGet` (BL-evaluation-read-cost). */
  evidenceList: {
    capability_id: "observation.evidence.list",
    operation: "query",
    action: { title: "Read evidence in a batch", description: "Read evidence snapshots or verify owner version references for a batch of record IDs. Apply purpose and project access checks to each. Reject the whole batch if any record falls outside scope.",
      kind: "query", scope: "home", effect: "read", audiences: ["user", "agent", "workflow", "plugin", "mcp"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<ObservationEvidenceListInput>()(objectSchema({
        record_ids: { type: "array", minItems: 1, maxItems: OBSERVATION_EVIDENCE_LIST_MAX_RECORDS, items: token },
        role: token,
        use: OBSERVATION_USE_FIELD,
      }, ["record_ids"])),
      output_schema: objectSchema({
        records: { type: "array" },
      }) },
  } as ActionDefinition<ObservationEvidenceListInput, ObservationEvidenceListOutput>,

  /** Read coverage entries and gaps across entries, plugins, background flows and platform versions (§16.2). */
  coverageGet: {
    capability_id: "observation.coverage.get",
    operation: "query",
    action: { title: "View recording coverage", description: "Inspect collection coverage, cutoffs and gaps by entry point, plugin and background task. Distinguish inactivity from missing records.",
      kind: "query", scope: "home", effect: "read", audiences: ["user", "agent", "workflow", "plugin", "mcp"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<ObservationCoverageGetInput>()(objectSchema({
        use: OBSERVATION_USE_FIELD,
        project_id: nullableToken,
        all_projects: { type: "boolean" },
        scope_filter: { enum: OBSERVATION_COVERAGE_SCOPE_FILTERS },
        platform_version: token,
        since: { type: "string" },
        until: { type: "string" },
      }, [])),
      output_schema: objectSchema({
        recording: RECORDING_STATE_SCHEMA,
        entries: { type: "array" },
        gaps: { type: "array" },
        versions: { type: "array", items: { type: "string" } },
        activity_summary: objectSchema({
          has_records: { type: "boolean" },
          total_records: { type: "integer", minimum: 0 },
          has_gaps: { type: "boolean" },
        }),
      }) },
  } as ActionDefinition<ObservationCoverageGetInput, ObservationCoverageGetOutput>,

  /** Read the person's work-record management settings: recording state, uses, retention and space reminder (§16.2). */
  settingsGet: {
    capability_id: "observation.settings.get",
    operation: "query",
    action: { title: "View work recording settings", description: "Read pause state, enabled uses, automatic retention periods and capacity warning thresholds.",
      kind: "query", scope: "home", effect: "read", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<Record<string, never>>()(objectSchema({}, [])),
      output_schema: SETTINGS_VIEW_SCHEMA },
  } as ActionDefinition<Record<string, never>, ObservationSettingsView>,

  /** Pause or resume recording, and switch single uses on or off (§16.2). */
  settingsSet: {
    capability_id: "observation.settings.set",
    operation: "command",
    action: { title: "Update work recording settings", description: "Pause or resume recording and toggle individual uses. Save retention and capacity warnings through observation.preferences.write.",
      kind: "operation", scope: "home", effect: "local_write", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<ObservationSettingsUpdateInput>()(objectSchema({
        paused: { type: "boolean" },
        uses: objectSchema({
          assistant: { type: "boolean" },
          evaluation: { type: "boolean" },
          export: { type: "boolean" },
          statistics: { type: "boolean" },
        }, []),
      }, [])),
      output_schema: SETTINGS_VIEW_SCHEMA },
  } as ActionDefinition<ObservationSettingsUpdateInput, ObservationSettingsView>,

  /** Inspect actual disk space used by work records and evidence snapshots, grouped by record kind and project (§16.2). */
  spaceGet: {
    capability_id: "observation.space.get",
    operation: "query",
    action: { title: "View space used by work records", description: "Show actual storage used by work records and evidence snapshots, by record type and project, and the capacity warning state.",
      kind: "query", scope: "home", effect: "read", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<Record<string, never>>()(objectSchema({}, [])),
      output_schema: objectSchema({
        total_bytes: { type: "integer", minimum: 0 },
        total_records: { type: "integer", minimum: 0 },
        total_snapshots: { type: "integer", minimum: 0 },
        by_kind: { type: "array" },
        by_project: { type: "array" },
        reminder_bytes: { type: ["integer", "null"], minimum: 0 },
        reminder_status: { enum: ["none", "ok", "near", "exceeded"] },
        write_failure: objectSchema({
          has_recent_loss: { type: "boolean" },
          lost_count: { type: "integer", minimum: 0 },
          last_reason: { type: "string" },
          last_at: { type: "string" },
        }, ["has_recent_loss", "lost_count"]),
      }) },
  } as ActionDefinition<Record<string, never>, ObservationSpaceView>,

  /** Preview how many records and bytes a manual clean-up will remove, and what it affects (§16.2). */
  cleanupPreview: {
    capability_id: "observation.cleanup.preview",
    operation: "query",
    action: { title: "Preview work record cleanup", description: "Preview counts, space and impact on reports and evaluations for a time range, project and record types.",
      kind: "query", scope: "home", effect: "read", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<ObservationCleanupScopeInput>()(CLEANUP_SCOPE_SCHEMA),
      output_schema: objectSchema({
        scope: { type: "object" },
        matching_records: { type: "integer", minimum: 0 },
        estimated_freed_bytes: { type: "integer", minimum: 0 },
        unreferenced_snapshots: { type: "integer", minimum: 0 },
        preserved: objectSchema({
          business_objects: { const: true },
          evaluation_samples_count: { type: "integer", minimum: 0 },
        }),
        impacts: { type: "array" },
      }) },
  } as ActionDefinition<ObservationCleanupScopeInput, ObservationCleanupPreview>,

  /** Execute a manual clean-up in one transaction: remove records, collect unreferenced snapshots, and record an `expired` gap (§16.2). */
  cleanupApply: {
    capability_id: "observation.cleanup.apply",
    operation: "command",
    action: { title: "Clean up work records", description: "Remove selected records and unreferenced evidence snapshots. Record gaps caused by expiration. Never remove the original business content.",
      kind: "operation", scope: "home", effect: "destructive", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<ObservationCleanupScopeInput>()(CLEANUP_SCOPE_SCHEMA),
      output_schema: objectSchema({
        deleted_records: { type: "integer", minimum: 0 },
        deleted_snapshots: { type: "integer", minimum: 0 },
        freed_bytes: { type: "integer", minimum: 0 },
        gap_recorded: { type: "boolean" },
        cleaned_at: { type: "string" },
      }) },
  } as ActionDefinition<ObservationCleanupScopeInput, ObservationCleanupResult>,
  recordsSummarize: observationSummaryAction,
  ...observationHoldActions,
};
