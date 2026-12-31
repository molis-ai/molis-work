import { objectSchema } from "../platform/shared-helpers.js";
import type { ActionDefinition } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { ModelPrice } from "./models.js";
import type { ObservationCoverageState, ObservationOutcome, ObservationQueryInput, ObservationRecordingState, ObservationService } from "./observation.js";

// ── observation-types.ts ──

export const OBSERVATION_LIMITS = {
  /**
   * Total observation store disk envelope across `records` and `evidence_blobs` (L5-15, Decision 87 `A4-1`).
   * When a write pushes stored bytes past this rolling cap, the oldest non-held records and unreferenced snapshots roll off cleanly
   * so disk usage stays bounded without blocking business actions.
   */
  max_disk_bytes: 64 * 1024 * 1024,
  /** Default rolling retention window in days (L5-15, Decision 87 `A4-1`) unless the person explicitly chooses another mode. */
  default_retention_days: 90,
} as const;

/**
 * Where a record came from (design §3). The last four are simulations: kept, but never counted as the person's results, reports, habits or
 * real effect. `first_read`, `catch_up` and `imported` are set by the entry that knows (a first connection, a reconnect, an import).
 */
export const OBSERVATION_SOURCE_CLASSES = ["real", "first_read", "catch_up", "imported", "trial", "replay", "demo", "system_check"] as const;

/** How a stage ended, including no action, no answer or a takeover (OCL-08). */
export const OBSERVATION_OUTCOMES = ["succeeded", "failed", "refused", "cancelled", "waiting", "no_action", "no_response", "taken_over", "unknown"] as const;

/** The way in, supplied by the trusted caller. `host` when it cannot be told. */
export const OBSERVATION_ENTRIES = ["workbench", "desktop", "assistant", "mcp", "cli", "workflow", "schedule", "plugin", "agent", "background", "host"] as const;

/**
 * Where the records may be used (design §6, OCL-11). `lookback` is always on for the person.
 * `statistics` is the person's own usage and cost view (75-A): its own consent, off until they turn it on, and never implied by another use.
 */
export const OBSERVATION_USES = ["lookback", "assistant", "evaluation", "export", "statistics"] as const;

/** The five user-facing record kinds (design §8), each bound to one `--mark-*` tone. */
export const OBSERVATION_RECORD_KINDS = ["user", "ai", "content", "flow", "present"] as const;

export const observationToken = { type: "string", minLength: 1 } as const;
export const observationNullableToken = { type: ["string", "null"] } as const;
export const observationVersion = { type: ["string", "integer"] } as const;

/** Record filters shared by observation queries and saved evaluation samples. The action supplies its own use. */
export const OBSERVATION_QUERY_FIELDS = {
  project_id: { ...observationNullableToken, description: "Leave out to read the project this call is in. An AI can read no other." },
  all_projects: { type: "boolean", description: "Every project at once: the person's own view only." },
  work_ref: observationToken,
  call_id: observationToken,
  invocation_id: observationToken,
  runtime_session_id: observationToken,
  run_id: observationToken,
  tool_call_id: observationToken,
  replay_id: observationToken,
  subject: objectSchema({ kind: observationToken, id: observationToken, version: observationVersion }, ["kind"]),
  fact: { type: "string", minLength: 1, description: "What kind of thing was recorded, exactly as a record names it." },
  provider_id: observationToken,
  owner_kind: { enum: ["plugin", "service", "shell"] },
  owner_id: observationToken,
  entry: { enum: OBSERVATION_ENTRIES, description: "Where it came from. workbench and desktop are the person's own hands; the others acted for them." },
  actor_id: observationToken,
  outcomes: { type: "array", items: { enum: OBSERVATION_OUTCOMES } },
  source_classes: { type: "array", items: { enum: OBSERVATION_SOURCE_CLASSES } },
  include_simulated: { type: "boolean" },
  kinds: { type: "array", items: { enum: OBSERVATION_RECORD_KINDS } },
  since: { type: "string", description: "ISO 8601 instant" },
  until: { type: "string", description: "ISO 8601 instant" },
  platform_version: observationToken,
  after_seq: { type: "integer", minimum: 0 },
  limit: { type: "integer", minimum: 1 },
  resolve_subjects: { type: "boolean" },
  newest_first: { type: "boolean" },
} as const;
/** What the records are read for (OCL-11): the person has a switch for each. */
export const OBSERVATION_USE_FIELD = { enum: OBSERVATION_USES, description: "What the records are read for. An AI leaves this out: it reads for `assistant`, and lookback and statistics are the person's own views." } as const;

/**
 * One thing the person did themselves again and again in a project, by the action it was: how often, on which days, and the records that say so.
 * Never what they did it to or what they wrote.
 */
export interface ObservationHandiwork { readonly action: string; readonly provider_id: string | null; readonly times: number; readonly days: readonly string[]; readonly record_ids: readonly string[] }

// ── observation-holds.ts ──

export interface ObservationHoldPutInput {
  readonly hold_id: string;
  readonly sample_id: string;
  readonly owner?: string;
  /** If the ID already exists, only update a hold with the same owner and exact sample reference. */
  readonly require_same_identity?: boolean;
  /** Add these selected records to the same owner's exact sample hold. The default replaces its membership. */
  readonly append_records?: boolean;
  readonly project_id?: string | null;
  readonly record_ids: readonly string[];
  readonly expires_at?: string | null;
  readonly note?: string;
}

export interface ObservationHoldView {
  readonly hold_id: string;
  readonly owner: string;
  readonly sample_id: string;
  readonly project_id: string | null;
  readonly record_ids: readonly string[];
  /** Members whose original records have been removed or were already missing at registration. */
  readonly missing_record_ids?: readonly string[];
  readonly active_record_count: number;
  readonly bytes: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly expires_at: string | null;
  readonly expired: boolean;
  readonly note?: string;
}

export interface ObservationHoldPutResult {
  readonly hold: ObservationHoldView;
  readonly held_record_ids: readonly string[];
  readonly missing_record_ids: readonly string[];
}

export interface ObservationHoldReleaseInput {
  /** Release only these (owner, sample, ID) triples, together in one transaction. */
  readonly targets?: readonly Pick<ObservationHoldView, "owner" | "sample_id" | "hold_id">[];
  /** Also release this owner's pairs whose two literal prefixes are followed by the same canonical positive integer. */
  readonly version_series?: { readonly owner: string; readonly sample_id_prefix: string; readonly hold_id_prefix: string };
  readonly hold_id?: string;
  readonly sample_id?: string;
}

export interface ObservationHoldReleaseResult {
  readonly released_hold_ids: readonly string[];
  readonly released_record_count: number;
}

export interface ObservationHoldListInput {
  readonly project_id?: string | null;
  readonly sample_id?: string;
  readonly include_expired?: boolean;
}

export interface ObservationHoldListOutput {
  readonly holds: readonly ObservationHoldView[];
  readonly summary: { readonly count: number; readonly bytes: number; readonly retention_days: number };
}

const token = { type: "string", minLength: 1 } as const;
const nullableToken = { type: ["string", "null"] } as const;

export const observationHoldActions = {
  /** Place or update an evaluation sample hold so its records and evidence snapshots are exempted from clean-up (OCL-12, batch 30). */
  holdsPut: {
    capability_id: "observation.holds.put",
    operation: "command",
    action: {
      title: "Retain evaluation evidence",
      description: "Protect sample records and evidence snapshots from expiration and manual cleanup. Project deletion and plugin erasure still take precedence.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<ObservationHoldPutInput>()(objectSchema({
        hold_id: token,
        sample_id: token,
        owner: token,
        require_same_identity: { type: "boolean" },
        append_records: { type: "boolean" },
        project_id: nullableToken,
        record_ids: { type: "array", minItems: 1, items: token },
        expires_at: nullableToken,
        note: { type: "string" },
      }, ["hold_id", "sample_id", "record_ids"])),
      output_schema: objectSchema({
        hold: { type: "object" },
        held_record_ids: { type: "array", items: token },
        missing_record_ids: { type: "array", items: token },
      }),
    },
  } as ActionDefinition<ObservationHoldPutInput, ObservationHoldPutResult>,

  /** Release evaluation sample holds by `hold_id` or `sample_id` so records return to normal retention rules (OCL-12, batch 30). */
  holdsRelease: {
    capability_id: "observation.holds.release",
    operation: "command",
    action: {
      title: "Release evaluation evidence",
      description: "Release the sample hold and return linked work records to the normal retention and cleanup rules.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      // Closed on purpose (batch 113 W1-b keeps this one refusing): the selectors are optional and narrow together, so a misspelled one
      // dropped as undeclared would release more holds than asked, and released records fall back into clean-up (C-08).
      input_schema: inputSchemaFor<ObservationHoldReleaseInput>()({ ...objectSchema({
        targets: { type: "array", items: objectSchema({ owner: token, sample_id: token, hold_id: token }) },
        version_series: objectSchema({ owner: token, sample_id_prefix: token, hold_id_prefix: token }),
        hold_id: token,
        sample_id: token,
      }, []), additionalProperties: false } as const),
      output_schema: objectSchema({
        released_hold_ids: { type: "array", items: token },
        released_record_count: { type: "integer", minimum: 0 },
      }),
    },
  } as ActionDefinition<ObservationHoldReleaseInput, ObservationHoldReleaseResult>,

  /** List evaluation sample holds and their retained space summary (OCL-12, batch 30). */
  holdsList: {
    capability_id: "observation.holds.list",
    operation: "query",
    action: {
      title: "View evaluation holds",
      description: "Show active evaluation holds, covered record counts and space used.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<ObservationHoldListInput>()(objectSchema({
        project_id: nullableToken,
        sample_id: token,
        include_expired: { type: "boolean" },
      }, [])),
      output_schema: objectSchema({
        holds: { type: "array" },
        summary: objectSchema({
          count: { type: "integer", minimum: 0 },
          bytes: { type: "integer", minimum: 0 },
          retention_days: { type: "integer", minimum: 1 },
        }),
      }),
    },
  } as ActionDefinition<ObservationHoldListInput, ObservationHoldListOutput>,
};

// ── observation-summary.ts ──

/**
 * The stages of a piece of work that are counted, by the word a writer gives in `stage`. Production, evaluation and statistics count by this
 * one table (63-1): a fact's name never decides what it counts as, and a stage that is not here is kept as a record and counted nowhere.
 * `chosen` is what a candidate list calls its selection.
 */
export const OBSERVATION_WORK_STAGES = {
  presented: "presented",
  viewed: "viewed",
  selected: "selected",
  chosen: "selected",
  executed: "executed",
  completed: "completed",
  adopted: "adopted",
  modified_after_adoption: "modified_after_adoption",
  undone: "undone",
  reworked: "reworked",
} as const;
export type ObservationWorkStage = (typeof OBSERVATION_WORK_STAGES)[keyof typeof OBSERVATION_WORK_STAGES];

/** What happened on screen: whoever saw it may say it (the shell, a plugin's own page, a service). It proves nothing about the business. */
export const OBSERVATION_INTERACTION_STAGES = ["presented", "viewed", "selected"] as const satisfies readonly ObservationWorkStage[];

/**
 * Who may prove a business result (63-1). A plugin proves its own; of the platform's services only the ones named here do, each for the stages
 * it owns the receipt of. A service that is not named may still write such a stage: it is readable, and counts as nobody's delivery. A new
 * business service adds its row here once and every reader (evaluation, statistics, 76) follows; no reader keeps a list of its own.
 *
 * The unit: `executed` and `completed` count pieces of work, so one `work_ref` of one owner, installation and project is one, however many
 * attempts or repeated receipts it has. The other stages count items: one receipt and object of that work.
 */
export const OBSERVATION_BUSINESS_SERVICES: Readonly<Partial<Record<ObservationService, readonly ObservationWorkStage[]>>> = {
  assistant: ["executed", "completed", "adopted", "modified_after_adoption", "undone", "reworked"],
  automation: ["adopted", "undone"],
};

/**
 * What a summary may be split by. `day` follows `time_zone`; `plugin` is the plugin that answered a call or wrote the fact, across its
 * installations, and `provider` the exact installation or system provider; `record_set` is the caller's own sets of records.
 */
export const OBSERVATION_SUMMARY_GROUPS = ["project", "day", "entry", "run", "role", "prompt", "plugin", "provider", "action", "model", "skill", "mcp", "record_set"] as const;
export type ObservationSummaryGroupBy = (typeof OBSERVATION_SUMMARY_GROUPS)[number];
/** At most this many groups come back, the largest (for days, the latest) first; `groups_omitted` says how many more there were. A caller's own sets all come back. */
export const OBSERVATION_SUMMARY_MAX_GROUPS = 500;

const { kinds: _kinds, after_seq: _afterSeq, limit: _limit, resolve_subjects: _resolve, newest_first: _newest, ...SUMMARY_FILTERS } = OBSERVATION_QUERY_FIELDS;

/**
 * The same filters as `observation.records.query`, over every record they match. Trials, replays, demonstrations and self-checks are left out
 * for statistics. Other uses can ask for them with `include_simulated`, `source_classes` or `replay_id`.
 */
export interface ObservationSummaryInput extends Omit<ObservationQueryInput, "kinds" | "after_seq" | "limit" | "resolve_subjects" | "newest_first"> {
  readonly group_by?: ObservationSummaryGroupBy;
  /** The IANA time zone whose days `group_by: "day"` uses; the Host's own when absent. */
  readonly time_zone?: string;
  /** Only with `group_by: "record_set"`: each set is a group, and the totals count every record once however many sets hold it. */
  readonly record_sets?: readonly { readonly id: string; readonly record_ids: readonly string[] }[];
}

/**
 * A sum over the requests there is a number for: how many of those the provider reported and how many are estimates, and how many requests the
 * sum says nothing about. Unknown is never added as zero.
 */
export interface ObservationKnownSum { readonly known: number; readonly reported: number; readonly estimated: number; readonly unknown: number }

/**
 * Tool attempts of Agent rounds, joined to the actions they made by run and tool call. `linked`: at least one action call is on record.
 * `no_action`: a tool that calls actions ended without success and no action call is on record. `runtime`: a tool that calls no action, or
 * one whose call the platform keeps no record of by rule (reading the work records themselves). Not attributable, and never guessed: `unlinked`
 * succeeded, or was sent with its outcome unknown, and no action call can be read in this scope; `ambiguous`: the round used the
 * same tool call number more than once. A subagent's own tool events do not reach the Host: its attempts are not here, though the actions they
 * made are in `actions`.
 */
export interface ObservationToolSummary {
  readonly attempts: number;
  readonly outcomes: Readonly<Partial<Record<ObservationOutcome, number>>>;
  readonly linked: number;
  readonly no_action: number;
  readonly runtime: number;
  readonly unlinked: number;
  readonly ambiguous: number;
}

/** Action calls at the gateway, a folded read counted as often as it was made. */
export interface ObservationActionSummary {
  readonly calls: number;
  readonly commands: number;
  readonly queries: number;
  readonly outcomes: Readonly<Partial<Record<ObservationOutcome, number>>>;
  /** Succeeded commands: what was actually asked to change something and did. */
  readonly commands_succeeded: number;
  /** Calls a tool attempt made. */
  readonly from_tools: number;
}

/**
 * How a model is billed as the person's model settings say now (75-A): at their `price`, `local` on this machine and reached with no key
 * (free), `unpriced` when they set no price, `unknown` when no model in the settings answers to the request's protocol and name, or several
 * answer differently. The Host answers it from the one price table (`ObservationEnvironment.modelBilling`); the summary never guesses one.
 */
export type ObservationModelBilling =
  | { readonly kind: "priced"; readonly price: ModelPrice }
  | { readonly kind: "local" }
  | { readonly kind: "unpriced" }
  | { readonly kind: "unknown" };

/**
 * Requests actually sent to a model, one per request handle: a request seen by the Host and its usage receipt are the same request, and a
 * receipt reported twice is one. `prompt` is the whole prompt whichever way the provider counts its cache.
 */
export interface ObservationModelSummary {
  readonly requests: number;
  /** Sent requests missing the full prompt count, the output count, or both after merging receipts. */
  readonly requests_without_usage: number;
  readonly outcomes: Readonly<Partial<Record<ObservationOutcome, number>>>;
  readonly kinds: Readonly<Record<"first" | "retry" | "fallback" | "unknown", number>>;
  /** Prepared, and never sent: no usage is expected of it. */
  readonly not_sent: number;
  /** Requests of single-call AI. The rest belong to Agent runs, including compaction. */
  readonly inference: number;
  /** Requests whose model is not on record; their usage is in the totals and under no model's name. */
  readonly model_unknown: number;
  readonly tokens: {
    /** Input as each provider reports it: some count the cache in it and some beside it, so it is not comparable across providers. */
    readonly input: ObservationKnownSum;
    readonly prompt: ObservationKnownSum;
    /** Input outside the cache. The hit rate uses only requests with BOTH an input total and a known cache read. */
    readonly ordinary: ObservationKnownSum;
    readonly matched_prompt: ObservationKnownSum;
    readonly matched_read: ObservationKnownSum;
    readonly output: ObservationKnownSum;
    readonly cache_read: ObservationKnownSum;
    readonly cache_write: ObservationKnownSum;
  };
  /**
   * What the requests cost: the provider's own amount, else the Runtime's estimate at the person's price when it was sent. `local` requests
   * went to a model on this machine and cost nothing; `unknown` is every other request with no amount.
   */
  readonly cost: { readonly by_currency: readonly { readonly currency: string; readonly amount: number; readonly requests: number; readonly estimated: number; readonly estimated_amount: number }[]; readonly unknown: number; readonly local: number };
  /**
   * What the prompt cache saved, at each model's price in the settings now: cache reads at the input price less the cache-read price, less
   * what cache writes cost above the input price (75-A). Only tokens a provider reported or the Runtime estimated count. `unpriced` is the
   * requests with cache activity but no single price or incomplete usage at a different tier, so their saving is not known.
   */
  readonly cache_saving: { readonly by_currency: readonly { readonly currency: string; readonly amount: number; readonly requests: number }[]; readonly unpriced: number };
  readonly duration_ms: ObservationKnownSum;
  readonly ttft_ms: ObservationKnownSum;
}

/** The work itself, by the units of `OBSERVATION_BUSINESS_SERVICES`. */
export interface ObservationWorkSummary extends Readonly<Record<ObservationWorkStage, number>> {
  readonly undone_or_reworked: number;
  /** Completed work that its own owner later undid or reworked; it stays in `completed`, since it was delivered. */
  readonly completed_then_undone: number;
  /** Completions that name another owner's delivery (`work.confirmed_by`): the delivery is that owner's, so these are not in `completed`. */
  readonly referenced: number;
  /** Of those, the ones whose owner's receipt is not on record in the same project. */
  readonly referenced_unconfirmed: number;
}

/** How far each Skill got, one per Skill and round. */
export type ObservationSkillStage = "offered" | "selected" | "rejected_over_limit" | "effective";

export interface ObservationSummaryTotals {
  /** Rows on record, and the facts they stand for (a folded read is one row and several facts). */
  readonly records: { readonly rows: number; readonly facts: number };
  readonly tools: ObservationToolSummary;
  readonly actions: ObservationActionSummary;
  readonly model: ObservationModelSummary;
  readonly skills: Readonly<Record<ObservationSkillStage, number>>;
  readonly work: ObservationWorkSummary;
}

export interface ObservationSummaryGroup extends ObservationSummaryTotals {
  readonly key: string;
  /** Distinct rounds that started with this role or prompt, including a single-call prompt only once across retries. */
  readonly starts?: number;
  /** Which installation's or provider's action this group is; only with `group_by: "action"`. */
  readonly provider_id?: string;
}

export interface ObservationSummary {
  readonly totals: ObservationSummaryTotals;
  readonly groups: readonly ObservationSummaryGroup[];
  readonly groups_omitted: number;
  /** Stretches the register says are missing from this scope and window, so a low number is not read as little work. */
  readonly gaps: readonly { readonly state: ObservationCoverageState; readonly reason: string; readonly count: number; readonly stretches: number }[];
  readonly recording: ObservationRecordingState;
}

/** Count stored work records in one pass of the store, by the same access rules as reading them (63-1, decision 84 `M-05`). */
export const observationSummaryAction = {
  capability_id: "observation.records.summarize",
  operation: "query",
  action: { title: "Summarize work records", description: "Count work records by the platform's shared rules: tool attempts, action calls, model requests with known and unknown usage, and deliveries confirmed by their owner. Respect purpose settings and cross-project access boundaries.",
    kind: "query", scope: "home", effect: "read", audiences: ["user", "agent", "workflow", "plugin", "mcp"], permissions: [], subject_kinds: [],
    input_schema: inputSchemaFor<ObservationSummaryInput>()(objectSchema({
      use: OBSERVATION_USE_FIELD,
      ...SUMMARY_FILTERS,
      record_ids: { type: "array", minItems: 1, items: token },
      group_by: { enum: OBSERVATION_SUMMARY_GROUPS },
      time_zone: token,
      record_sets: { type: "array", items: objectSchema({ id: token, record_ids: { type: "array", items: token } }) },
    }, [])),
    output_schema: objectSchema({
      totals: { type: "object" },
      groups: { type: "array", items: { type: "object" } },
      groups_omitted: { type: "integer", minimum: 0 },
      gaps: { type: "array", items: { type: "object" } },
      recording: { type: "object" },
    }) },
} as ActionDefinition<ObservationSummaryInput, ObservationSummary>;
