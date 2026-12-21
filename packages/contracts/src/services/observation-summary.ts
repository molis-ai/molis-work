import type { ActionDefinition } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-input.js";
import { objectSchema } from "../platform/object-schema.js";
import type { ModelPrice } from "../modules/model-providers.js";
import type { ObservationCoverageState, ObservationOutcome, ObservationQueryInput, ObservationRecordingState, ObservationService } from "./observation.js";
import { OBSERVATION_QUERY_FIELDS, OBSERVATION_USES, observationToken as token } from "./observation-types.js";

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
      use: { enum: OBSERVATION_USES },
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
