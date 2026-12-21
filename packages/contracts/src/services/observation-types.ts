import { objectSchema } from "../platform/object-schema.js";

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
  project_id: observationNullableToken,
  all_projects: { type: "boolean" },
  work_ref: observationToken,
  call_id: observationToken,
  invocation_id: observationToken,
  runtime_session_id: observationToken,
  run_id: observationToken,
  tool_call_id: observationToken,
  replay_id: observationToken,
  subject: objectSchema({ kind: observationToken, id: observationToken, version: observationVersion }, ["kind"]),
  fact: { type: "string", minLength: 1 },
  provider_id: observationToken,
  owner_kind: { enum: ["plugin", "service", "shell"] },
  owner_id: observationToken,
  entry: { enum: OBSERVATION_ENTRIES },
  actor_id: observationToken,
  outcomes: { type: "array", items: { enum: OBSERVATION_OUTCOMES } },
  source_classes: { type: "array", items: { enum: OBSERVATION_SOURCE_CLASSES } },
  include_simulated: { type: "boolean" },
  kinds: { type: "array", items: { enum: OBSERVATION_RECORD_KINDS } },
  since: { type: "string" },
  until: { type: "string" },
  platform_version: observationToken,
  after_seq: { type: "integer", minimum: 0 },
  limit: { type: "integer", minimum: 1 },
  resolve_subjects: { type: "boolean" },
  newest_first: { type: "boolean" },
} as const;
