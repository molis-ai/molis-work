import { skillSelectionSchema } from "../platform/shared-helpers.js";
import { ACTION_ERROR_KIND_NAMES } from "../platform/action-errors-and-client.js";
import { MATERIAL_NOTICE_OFFSETS_SCHEMA } from "../platform/model-prompts.js";
import { ARTIFACT_REFERENCE_SCHEMA } from "../modules/artifacts.js";
import { MODEL_PROVIDER_REASONS } from "./models.js";
import { MAX_TIMER_MS } from "../platform/timer.js";
import { MCP_WAIT_PROPERTIES } from "../platform/mcp-connection.js";
import { WORK_EXECUTOR_SESSION_STATES } from "../platform/work-schedule-types.js";
import { AGENT_ACTIVITY_KINDS, AGENT_USAGE_UNAVAILABLE_CODES, type AgentWriteCheckResult, type AgentCommandOutput, type AgentCommandOutputRef, type AgentEvidenceCheck, type AgentEvidenceCheckRequest, type AgentKeptAnswerControl, type AgentRunControl, type AgentRunHandle, type AgentRunView, type AgentSessionList, type AgentSessionStatus, type AgentSessionView } from "./agent-host-run-view.js";
import { AGENT_QUESTION_UNAVAILABLE_CODES } from "./agent-interaction.js";
import type { ActionDefinition, ActionView } from "../platform/actions.js";
import { inputSchemaFor, type FlatUnion } from "../platform/action-types-meta.js";
import { MATERIAL_REF_SCHEMA } from "../platform/project-materials.js";
import { REVIEW_REFERENCE_SCHEMA } from "../platform/placement-review-types.js";
import { LOCALE_TAG } from "../platform/ui-surface-types.js";
import { CHARACTER_TASK_SELECTION_SCHEMA } from "../modules/characters.js";
import { memoryClassRestrictionsSchema } from "./memory.js";
import { MEMORY_SCENE_SCHEMA } from "./memory-parts.js";
import { AGENT_STOP_CATEGORIES, type AgentConversationEnded, type AgentRunRef, type AgentRuntimeDescriptor, type AgentSessionLifecycleView, type AgentSessionRef, type AgentBackgroundTask, type AgentMessageAttachment, type AgentPeopleMessageAction, type AgentPeopleMessageInput, type AgentProjectConversation, type AgentProjectConversationOverlap, type AgentSessionMessage } from "./agent-host-runtime.js";
import type { AgentSubagentCommand, AgentSubagentConversation, AgentSubagentRequestResult, AgentMcpServerInput, AgentMcpServerView, AgentCheckpoint, AgentStepOutcome, AgentRecoveryReport, AgentSubagentView } from "./agent-host-ports.js";
import type { AgentReviewReceipt, AgentReviewRequest } from "./agent-host-reviews.js";
import { AGENT_PICK_CHANGED_POLICIES, type AgentCreateSessionInput, type AgentMaterialsCheckRequest, type AgentMaterialsCheckResult, type AgentStartInput } from "./agent-host-start.js";

/** The parts of a session-message or background-command action's input (BL-364): a runtime, a session, a message or task id. */
/** The class-restriction snapshot a Run carries (AgentMemoryClassPolicy): its own format and the class taxonomy it refers to. */
const CLASS_POLICY_VERSION = 1;
const CLASS_TAXONOMY_VERSION = 1;
const runtimeId = { type: "string", minLength: 1 } as const;
const entryId = { type: "string", minLength: 1 } as const;
const attachments = { type: "array", items: { type: "object", required: ["kind", "id"],
  properties: { kind: entryId, id: entryId, version: { type: "integer", minimum: 1 }, title: { type: "string" } } } } as const;
/** Runtime outputs follow the stored message/task contracts, not the limits for new input. */
const messageState = { enum: ["queued", "delivered", "accepted", "rejected", "completed", "expired", "cancelled"] } as const;
const messageAttachments = { type: "array", items: { type: "object", required: ["kind", "id"],
  properties: { kind: { type: "string" }, id: { type: "string" }, version: { type: "number" }, title: { type: "string" } } } } as const;
const messageOutput = { type: "object",
  required: ["message_id", "from_session", "to_session", "from_title", "to_title", "kind", "body", "state", "sent_at_ms"],
  properties: { message_id: { type: "string" }, from_session: { type: "string" }, to_session: { type: "string" }, from_title: { type: "string" }, to_title: { type: "string" },
    kind: { enum: ["request", "notice", "reply"] }, body: { type: "string" }, state: messageState, sent_at_ms: { type: "number" },
    in_reply_to: { type: "string" }, await_reply: { const: true }, audience: { const: "people" }, attachments: messageAttachments, hops: { type: "number" },
    history: { type: "array", items: { type: "object", required: ["event", "state", "at_ms"],
      properties: { event: { type: "string" }, state: messageState, at_ms: { type: "number" }, by: { type: "string" }, note: { type: "string" }, attachments: messageAttachments, late: { const: true } } } } } } as const;
const backgroundOutput = { type: "object", required: ["task_id", "session_id", "summary", "state", "started_at_ms"],
  properties: { task_id: { type: "string" }, session_id: { type: "string" }, run_id: { type: "string" }, summary: { type: "string" },
    state: { enum: ["running", "succeeded", "failed", "stopped", "interrupted"] }, exit_code: { type: "number" }, started_at_ms: { type: "number" }, ended_at_ms: { type: "number" } } } as const;
const RUN_PHASES = ["starting", "running", "awaiting-review", "awaiting-input", "paused", "compacting", "completed", "failed", "cancelled", "stopped", "reconcile-required"] as const;
/** One conversation's cell on its project's board, as the Runtime reports it. */
const projectConversationOutput = { type: "object", required: ["session_id", "title", "doing", "state", "directory", "paths", "updated_at_ms"],
  properties: { session_id: { type: "string" }, title: { type: "string" }, doing: { type: "string" },
    state: { enum: ["running", "waiting-person", "waiting-conversation", "idle"] }, directory: { type: "string" }, paths: { type: "array", items: { type: "string" } },
    waits_for: { type: "array", items: { type: "string" } }, updated_at_ms: { type: "number" }, wait_id: { type: "string" } } } as const;
const sessionStatusOutput = { oneOf: [
  { type: "object", required: ["session_id", "latest_phase", "recovery", "checkpoint_busy"],
    properties: { session_id: { type: "string" }, recovery: { type: "boolean" }, checkpoint_busy: { type: "boolean" },
      latest_phase: { enum: [...RUN_PHASES, null] },
      steps: { type: "object", required: ["mine", "subtasks", "unowned"],
        properties: { mine: { type: "number" }, subtasks: { type: "number" }, unowned: { type: "number" } } } } },
  { type: "object", required: ["session_id", "error"], properties: { session_id: { type: "string" }, error: { type: "string" } } },
] } as const;
const sessionRef = { type: "object", required: ["session_id", "runtime_id"], properties: { session_id: entryId, runtime_id: runtimeId } } as const;
/** A round of a session, and what a session's recovery, checkpoints and command receipts read as (R8 batch 3). */
const runRef = { type: "object", required: ["run_id", "session_id"], properties: { run_id: entryId, session_id: entryId } } as const;
const strings = { type: "array", items: { type: "string" } } as const;
const queuedInputsOutput = { type: "array", items: { type: "object", required: ["input_id", "text", "source"], properties: {
    input_id: { type: "string" }, text: { type: "string" }, source: { enum: ["person", "host", "peer"] }, key: { type: "string" }, about: { type: "string" },
    left_by: { type: "object", required: ["run_id", "applied"], properties: { run_id: { type: "string" }, applied: { type: "boolean" } } } } } } as const;
const recoveryOutput = { type: "object", required: ["session_id", "blockers", "runs"], properties: {
  session_id: { type: "string" }, blockers: strings,
  inputs: queuedInputsOutput,
  runs: { type: "array", items: { type: "object", required: ["run_id", "version", "live", "waiting", "can_close", "blockers", "operations"], properties: {
    run_id: { type: "string" }, version: { type: "number" }, live: { type: "boolean" }, waiting: { type: "number" }, can_close: { type: "boolean" }, can_answer: { const: true },
    questions: { type: "array", items: { type: "object", required: ["pending_id", "pending_revision", "kind", "prompt"], properties: {
      pending_id: { type: "string" }, pending_revision: { type: "number" }, kind: { type: "string" }, prompt: { type: "string" }, answered: { const: true } } } },
    blockers: strings,
    operations: { type: "array", items: { type: "object", required: ["effect_id", "kind", "summary", "outcome"], properties: {
      effect_id: { type: "string" }, kind: { type: "string" }, summary: { type: "string" }, outcome: { enum: ["completed", "failed", "not-dispatched", "unknown"] } } } },
    subagent: { type: "object", required: ["subagent_id"], properties: { subagent_id: { type: "string" } } } } } } } } as const;
/** The person's answer to a question a round stopped on (`AgentAnswerControl`). */
const questionValue = { anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }, { type: "array", items: { type: "object", required: ["kind", "id", "label"],
  properties: { kind: entryId, id: entryId, label: { type: "string" } } } }] } as const;
const runControl = { oneOf: [
  { type: "object", required: ["kind"], properties: { kind: { enum: ["pause", "resume", "cancel"] } } },
  { type: "object", required: ["kind", "provider_id", "model_id"], properties: { kind: { const: "switch-model" }, provider_id: entryId, model_id: entryId } },
  { type: "object", required: ["kind", "pending_id"], properties: { kind: { const: "answer" }, pending_id: entryId, pending_revision: { type: "integer", minimum: 0 },
    text: { type: "string" }, answers: { type: "array", items: { type: "object", required: ["question"], properties: {
      question: { type: "integer", minimum: 0 }, indexes: { type: "array", items: { type: "integer", minimum: 0 } }, other: { type: "string" }, value: questionValue } } } } },
  { type: "object", required: ["kind"], properties: { kind: { const: "stop" }, reply_only: { const: true } } },
  { type: "object", required: ["kind", "pending_id"], properties: { kind: { const: "take-up" }, pending_id: entryId } },
] } as const;
/**
 * A session and its rounds as a plugin reads and starts them (R8 batch 3, §9.3): the top level of each view listed in full. A nested
 * object lists the fields callers in this repository read, with their types (BL-470, RAC-667); it stays open, since the rest is the
 * runtime's record. A field no caller reads, or one nested deeper, is only said to be an object.
 */
const object = { type: "object" } as const;
const objects = { type: "array", items: object } as const;
const text = (maxLength: number) => ({ type: "string", maxLength }) as const;
const count = { type: "integer", minimum: 1 } as const;
const number = { type: "number" } as const;
const string = { type: "string" } as const;
const shape = <const R extends readonly string[], const P extends Record<string, unknown>>(required: R, properties: P) => ({ type: "object", required, properties }) as const;
const list = <const I>(items: I) => ({ type: "array", items }) as const;
const coverage = { enum: ["unknown", "reported", "estimated", "partial", "partial-estimated"] } as const;
const turnOutput = shape(["turn_id", "kind", "text", "at"], { turn_id: string, kind: { enum: ["user", "assistant", "system", "notice"] }, text: string, at: { type: ["string", "null"] }, sequence: number,
  report_for: string, steer: shape(["id", "state"], { id: string, state: { enum: ["received", "applied", "read", "unread", "withdrawn"] }, read_by: string, key: string, about: string, questions: objects }) });
const activityOutput = shape(["call_id", "name", "target", "state", "summary", "at"], { call_id: string, name: string, activity_kind: { enum: AGENT_ACTIVITY_KINDS }, target: string, state: { enum: ["started", "completed", "failed", "unknown"] },
  skill: shape(["id", "revision", "mode", "source", "status"], {
    id: string, revision: number, name: string, mode: { enum: ["inline", "fork"] },
    source: { enum: ["model", "person", "derived"] }, status: { enum: ["succeeded", "failed"] } }),
  provider_id: string, capability: shape(["title", "provider"], { title: string, title_text: object, provider: shape(["provider_id", "kind", "title"], { provider_id: string, kind: string, title: string, title_text: object, title_args: object, text_prefix: string, plugin_id: string }) }),
  read_material_id: string, error_code: string, error_kind: { enum: ACTION_ERROR_KIND_NAMES },
  error_fields: list(shape(["path", "rule"], { path: string, rule: string })),
  failure_reason: { enum: ["declined", "not-authorized", "interrupted", "unavailable"] }, command_end: { anyOf: [{ type: "integer" }, { enum: ["signal", "cancelled", "timed-out"] }] },
  summary: string, answers: list(strings), output: string, output_truncated: { type: "boolean" }, output_hidden_lines: number, at: { type: ["string", "null"] }, sequence: number });
const usageOutput = shape(["tokens"], { tokens: shape(["input", "output"], { input: number, output: number, cached_input: number, cache_creation: number, reasoning: number }),
  compaction: shape(["recorded_calls", "incomplete"], { recorded_calls: number, incomplete: { type: "boolean" } }), cost_usd: number, cost_cny: number, coverage: object, unavailable_reason: { enum: AGENT_USAGE_UNAVAILABLE_CODES },
  context: shape(["tokens", "coverage"], { tokens: number, coverage }) });
const questionOutput = shape(["pending_id", "kind", "prompt", "options"], { pending_id: string, pending_revision: number, sequence: number, kind: string, prompt: string,
  options: list(shape(["value", "label"], { value: string, label: string })), questions: objects, answerable: { type: "boolean" }, parked: { const: true }, unavailable_reason: string, unavailable_code: { enum: AGENT_QUESTION_UNAVAILABLE_CODES } });
const stepBoardOutput = shape(["taskboard_id", "plan", "version", "terminal", "nodes"], { taskboard_id: string, plan: count, version: number, terminal: { type: "boolean" },
  progress_summary: shape(["weighted_percent", "completed_points", "total_points", "estimated_leaves", "unestimated_leaves", "completed_unestimated_leaves", "removed_scope_leaves", "removed_scope_points"], {
    weighted_percent: { type: ["number", "null"] }, completed_points: number, total_points: number, estimated_leaves: number, unestimated_leaves: number,
    completed_unestimated_leaves: number, removed_scope_leaves: number, removed_scope_points: number }),
  nodes: list(shape(["id", "state", "reports"], {
    id: string, state: { enum: ["not-started", "ready", "running", "waiting", "succeeded", "failed", "cancelled", "blocked", "needs-reconciliation"] },
    reports: list(shape(["note", "at_ms"], { note: string, at_ms: number, by: shape(["kind", "label"], { kind: { enum: ["session", "subtask", "person", "handover", "other"] }, label: string, title: string }), handover: { const: true }, decision: { enum: ["confirm-done", "rerun", "unblock"] } })),
    owner: shape(["kind", "label"], { kind: { enum: ["session", "subtask", "person", "none", "other"] }, label: string, title: string, subagent_id: string, actor_id: string, expired: { const: true } }),
    title: string, depends_on: strings, parent_id: string, inserted: shape(["acceptance", "author"], { acceptance: string, author: shape(["kind", "actor_id"], { kind: { const: "person" }, actor_id: string }) }),
    story_points: { anyOf: [{ type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, { type: "null" }] }, estimate_source: { enum: ["agent", "human"] }, estimate_reason: string,
    progress: number, progress_basis: string, skipped: { const: true }, scope_removed: { const: true }, unknown_outcome: { const: true } })) });
const memoryRef = shape(["memory_id", "version"], { memory_id: string, version: number });
const materialDelivery = { enum: ["full", "clipped", "on-demand"] } as const;
const materialChars = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;
const materialSubject = { type: "object", required: ["kind", "id"],
  properties: { kind: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 } } } as const;
const materialOverflowItem = { type: "object", required: ["title", "delivery"], properties: {
  material_id: { type: "string", minLength: 1 }, subject: materialSubject,
  title: { type: "string" }, material_ref: MATERIAL_REF_SCHEMA, read_revision: { type: "string", minLength: 1 },
  delivery: materialDelivery, total_chars: materialChars, delivered_chars: materialChars,
  source_version_uuid: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid } } as const;
const materialFields = { material_id: { type: "string", minLength: 1 }, subject: materialSubject, title: { type: "string" },
  material_ref: MATERIAL_REF_SCHEMA, read_revision: { type: "string", minLength: 1 },
  delivery: materialDelivery, total_chars: materialChars, delivered_chars: materialChars,
  overflow_materials: { type: "array", items: materialOverflowItem } } as const;
const materialQuotes = { type: "array", items: MATERIAL_REF_SCHEMA } as const;
const materialSource = { source_version_uuid: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid } as const;
const materialCite = shape(["anchor", "lines"], { anchor: { type: "string", pattern: "^#ref-[0-9a-f]{8}-[1-9][0-9]*$" }, lines: { type: "integer", minimum: 1 } });
const frozenOutput = shape(["role_id", "execution", "model_id", "prompts", "skills", "mcp_tools", "host_tools", "text_materials", "budget"], {
  role_id: string, execution: { enum: ["read-only", "text-edit", "operate"] }, provider_id: string, model_id: string, budget: { type: ["object", "null"] },
  directory: object, call_id: string,
  prompts: list(shape(["prompt_id", "hash", "layer"], { prompt_id: string, owner_id: string, hash: string, layer: { enum: ["base", "role", "project", "task"] }, user_revision: number })),
  skills: list(shape(["ref", "origin", "name", "tools", "named"], { ref: object, runtime_ref: shape(["id", "revision"], { id: string, revision: number }), origin: { enum: ["own", "catalog"] }, name: string, tools: strings, named: { type: "boolean" } })),
  auto_skills: { const: false }, one_call: { const: true }, caller_tells: strings, reply_locale: { type: "string", pattern: LOCALE_TAG.source },
  instructions: shape(["trusted", "files"], { trusted: { type: "boolean" }, files: list(shape(["path", "chars", "truncated", "sha256"], { path: string, chars: number, truncated: { type: "boolean" }, sha256: string })) }),
  code_intelligence: shape(["languages"], { problem: string, languages: list(shape(["language", "command", "state"], { language: string, command: string,
    state: { enum: ["ready", "missing"] }, source: { enum: ["this_machine", "tools"] } })) }),
  mcp_tools: objects, mcp_sources: objects, host_tools: strings, action_tools: objects, character: object, character_skill_ids: strings, execution_plan: object, subagent_workspaces: objects,
  directories: shape(["directories_revision", "default", "read_write", "read", "execution"], { directories_revision: string, default: string, read_write: strings, read: strings, review_each_change: { const: true },
    execution: { anyOf: [shape(["kind", "workspace_id"], { kind: { const: "folder" }, workspace_id: string }), shape(["kind", "worktree_id"], { kind: { const: "worktree" }, worktree_id: string })] } }),
  text_materials: list({ anyOf: [
    { type: "object", required: ["material_id"], properties: { ...materialFields, cite: materialCite } },
    { type: "object", required: ["material_id", "source_version_uuid"], properties: { ...materialFields, cite: materialCite, ...materialSource } },
  ] }),
  compaction: shape(["prompt_id", "hash", "above_tokens"], { prompt_id: string, hash: string, above_tokens: number }),
  model_context: shape(["window_tokens", "prompt_includes_cache"], { window_tokens: number, prompt_includes_cache: { type: "boolean" }, stated_window_tokens: number, window_unknown: { const: true }, compact_at_percent: number }),
  thinking: { anyOf: [{ const: "adaptive" }, shape(["type", "budget_tokens"], { type: { const: "enabled" }, budget_tokens: number })] }, reasoning_effort: { enum: ["low", "medium", "high"] } });
const offerOutput = shape(["offer_id", "title", "summary", "reference", "offered_at"], { offer_id: string, title: string, summary: string, offered_at: string, input: {}, editable: strings,
  reference: shape(["capability_id", "provider_id"], { capability_id: string, provider_id: string }),
  missing: list(shape(["field", "question"], { field: string, question: string })) });
const sessionRefOutput = { type: "object", required: ["session_id", "runtime_id"], properties: { session_id: { type: "string" }, runtime_id: { type: "string" } } } as const;
const runRefOutput = { type: "object", required: ["run_id", "session_id"], properties: { run_id: { type: "string" }, session_id: { type: "string" } } } as const;
const runViewOutput = { type: "object", required: ["ref", "phase", "frozen", "turns", "activity", "usage", "awaiting_input", "started_at", "ended_at"], properties: {
  step_board: stepBoardOutput, step_board_error: { type: "string" }, ref: runRefOutput, phase: { enum: RUN_PHASES }, frozen: frozenOutput, turns: list(turnOutput), activity: list(activityOutput),
  tool_previews: list(shape(["index", "name", "phase", "bytes"], { index: number, model_call_id: string, call_id: string, name: string,
    phase: { enum: ["started", "receiving", "ready"] }, bytes: number, target: string })),
  command_preview: shape(["call_id", "command_id", "bytes", "tail"], { call_id: string, command_id: string, bytes: number, tail: strings }),
  command_outputs: { type: "array", items: { type: "object", required: ["call_id", "run_id"], properties: { call_id: { type: "string" }, run_id: { type: "string" } } } },
  class_restrictions: shape(["policy_version", "taxonomy_version", "personal", "project"], { policy_version: { const: CLASS_POLICY_VERSION }, taxonomy_version: { const: CLASS_TAXONOMY_VERSION },
    personal: memoryClassRestrictionsSchema, project: memoryClassRestrictionsSchema }), memory_scene: MEMORY_SCENE_SCHEMA,
  usage: usageOutput, awaiting_input: list(questionOutput), stop_reason: { type: "string" }, error_code: string, stop_category: { enum: AGENT_STOP_CATEGORIES }, model_failure: { enum: Object.keys(MODEL_PROVIDER_REASONS) }, stop_reason_code: { enum: ["person", "host"] }, original_input: object,
  memory_recalled: shape(["method", "omitted", "unavailable"], { method: { enum: ["pinned", "recall"] }, omitted: list(memoryRef), unavailable: strings }),
  turn_changes: list(shape(["turn", "sequence", "at", "files"], { turn: number, sequence: number, at: { type: ["string", "null"] },
    files: list(shape(["path", "byte_length", "digest", "checkpoint_id"], { path: string, byte_length: number, digest: string, checkpoint_id: string })) })),
  sleeping_until: { type: "string" }, retry_wait: shape(["until", "reason"], { until: string, reason: { enum: ["rate-limited", "unavailable", "not-sent"] } }),
  submitted_result: object, model_switch: shape([], { now: string, now_provider_id: string, requested: string, requested_provider_id: string }), offers: list(offerOutput),
  skill_reads: list(shape(["ref", "name"], { ref: skillSelectionSchema, name: string })), started_at: { type: "string" }, ended_at: { type: ["string", "null"] } } } as const;
const sessionViewOutput = { type: "object", required: ["owner", "session", "title", "runs", "latest_run"], properties: {
  checkpoint_busy: { type: "boolean" }, recovery: { type: "object", required: ["required", "reason"], properties: { required: { const: true }, reason: { type: "string" } } },
  owner: { type: "object", required: ["project_id", "plugin_id", "install_id"], properties: { project_id: { type: "string" }, plugin_id: { type: "string" }, install_id: { type: "string" }, actor_id: { type: "string" } } },
  session: sessionRefOutput, title: { type: "string" }, continues: sessionRefOutput, forked_from: { type: "object", required: ["session"], properties: { session: sessionRefOutput, run: runRefOutput } }, runs: { type: "array", items: runRefOutput }, latest_run: { anyOf: [runViewOutput, { type: "null" }] },
  compactions: shape(["calls", "tokens"], { calls: number, tokens: shape(["input", "output"], { input: number, output: number }), after_run: string }), compacting: { const: true }, compact_missed: { const: true },
  queued_inputs: queuedInputsOutput } } as const;
const reviewRequestOutput = { type: "object", required: ["review_id", "reference", "run", "project_id", "plugin_id", "kind", "document", "requested_at"], properties: {
  review_id: { type: "string" }, reference: REVIEW_REFERENCE_SCHEMA, run: { anyOf: [runRefOutput, { type: "null" }] }, operation: object, project_id: { type: "string" }, plugin_id: { type: "string" }, install_id: { type: "string" }, kind: { type: "string" },
  document: object, requested_at: { type: "string" } } } as const;
const subagentState = { enum: ["running", "completed", "failed", "cancelled", "reconcile-required"] } as const;
const subagentRetrySource = { enum: ["check-failed", "model-error", "user-requested"] } as const;
const subagentBudgetOutput = shape(["attempt", "max_attempts"], {
  attempt: number, max_attempts: number, max_turns: number, max_total_tokens: number, used_tokens: number, exhausted: { const: true },
  retry_source: subagentRetrySource, retry_reason: string,
  prior_attempts: list(shape(["attempt", "run_id", "state"], {
    attempt: number, run_id: string, state: subagentState,
    source: subagentRetrySource,
    reason: string, usage: usageOutput, error: string,
  })),
});
const subagentOutput = { type: "object", required: ["subagent_id", "parent_run", "role_id", "execution", "task", "state", "result", "workspace_path"], properties: {
  child_run: runRefOutput, queued: { const: true }, activity: list(activityOutput), usage: usageOutput, host_tools: strings, error: { type: "string" }, error_code: string, stop_category: { enum: AGENT_STOP_CATEGORIES }, model_failure: { enum: Object.keys(MODEL_PROVIDER_REASONS) }, subagent_id: { type: "string" }, parent_run: runRefOutput,
  role_id: { type: "string" }, execution: { enum: ["read-only", "text-edit", "operate"] }, role_name: { type: "string" }, task: { type: "string" }, continuation_task: { anyOf: [
    shape(["status", "text"], { status: { const: "available" }, text: string }), shape(["status"], { status: { const: "unavailable" } })] }, state: { type: "string" }, result: { type: ["string", "null"] }, workspace_path: { type: ["string", "null"] },
  node_id: { type: "string" }, budget: subagentBudgetOutput,
  works_in: shape(["title", "session"], { title: string, session: shape(["kind", "id"], { kind: string, id: string }) }) } } as const;
/** A directory the Host granted, a fixed Artifact version: what a start names, never a raw path or a live object. */
const runtimeOutput = { type: "object", required: ["runtime_id", "display_name", "provider_version", "capabilities"], properties: {
  runtime_id: { type: "string" }, display_name: { type: "string" }, provider_version: { type: "string" }, capabilities: object,
  supports_action_tools: { type: "boolean" }, supports_character_limits: { type: "boolean" } } } as const;
const actionViewOutput = { type: "object", required: ["capability_id", "operation", "action", "provider", "availability"], properties: {
  capability_id: { type: "string" }, provider_id: { type: "string" }, operation: { enum: ["query", "command"] }, action: object, provider: object, availability: object } } as const;
const mcpServerOutput = { type: "object", required: ["id", "version", "label", "enabled", "transport", "connect_timeout_ms", "idle_timeout_ms", "credential", "health", "tools", "resources"], properties: {
  id: { type: "string" }, version: { type: "integer" }, label: { type: "string" }, enabled: { type: "boolean" }, transport: { enum: ["stdio", "http"] }, connect_timeout_ms: { type: "integer" }, idle_timeout_ms: { type: "integer" },
  directory: object, executable: { type: "string" }, argv: strings, endpoint: { type: "string" }, credential: { enum: ["none", "present"] }, auth_connection_id: { type: "string" },
  health: { enum: ["connected", "disconnected", "unavailable", "not-reattached"] }, busy: { type: "string" }, error: { type: "string" }, tools: objects, resources: strings } } as const;
const directoryInput = { type: "object", required: ["canonical_path", "realpath_verified"], properties: { canonical_path: { type: "string", minLength: 1, maxLength: 4096 }, realpath_verified: { type: "boolean" }, read_only: { enum: [true] } } } as const;
const artifactInput = ARTIFACT_REFERENCE_SCHEMA;
/** What a plugin creates a session with: no owner, the Host takes it from the call (§9.3②). */
const createSessionInput = { type: "object", required: ["title"], properties: { title: string, role_id: entryId } } as const;
const ids = { type: "array", items: entryId } as const;
const mcpRef = { server: entryId, configuration_version: { type: "integer", minimum: 0 }, server_label: string } as const;
/** What a plugin starts a round with: no owner and no role, the Host adds both (§9.3②). */
/** The person's picks for a round, by exact reference (`AgentPickedMaterial`). */
const pickedMaterials = { type: "array", items: { type: "object", required: ["ref", "title"], properties: { ref: MATERIAL_REF_SCHEMA, title: string,
  changed: { enum: [...AGENT_PICK_CHANGED_POLICIES] } } } } as const;
const startInput = { type: "object", required: ["session", "task"], properties: {
  original_input: { type: "object", required: ["input_id", "text", "written_by", "occurred_at"], properties: {
    input_id: entryId, text: string, written_by: { enum: ["person", "host"] }, occurred_at: string } },
  continued_from: runRef, resume: { enum: ["from-stop"] },
  resume_answer: shape(["run_id", "pending_id", "queued_input_id"], { run_id: entryId, pending_id: entryId, queued_input_id: entryId }),
  action_tools: { type: "array", items: { type: "object", required: ["capability_id", "provider_id"], properties: { capability_id: entryId, provider_id: entryId } } },
  reask: { const: true }, action_gateway: { type: "boolean" }, character_skill_ids: ids,
  execution_plan: { type: "object", required: ["source", "title", "steps"], properties: { source: artifactInput, title: string,
    steps: { type: "array", items: { type: "object", required: ["id", "title", "acceptance"], properties: {
      id: entryId, title: string, acceptance: string, depends_on: ids, parent_id: entryId,
      story_points: { anyOf: [{ type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, { type: "null" }] }, estimate_source: { enum: ["agent", "human"] }, estimate_reason: string } } } } },
  continue_plan_of: entryId, queued_wait_id: entryId, background_wait_id: entryId, queued: { anyOf: [{ enum: ["carry", "leave"] }, ids] }, session_title: string, session_item: { type: "string", minLength: 1, maxLength: 200 },
  subagent_workspaces: { type: "array", items: { type: "object", required: ["worktree_id", "directory"], properties: { worktree_id: entryId, directory: directoryInput } } },
  character: { anyOf: [CHARACTER_TASK_SELECTION_SCHEMA, { type: "null" }] }, session: sessionRef, task: { type: "string", minLength: 1 }, material_notice_offsets: MATERIAL_NOTICE_OFFSETS_SCHEMA, role_id: entryId,
  model_selection: { type: "object", required: ["provider_id", "model_id"], properties: { provider_id: entryId, model_id: entryId } },
  reasoning_effort: { enum: ["low", "medium", "high"] },
  text_materials: { type: "array", items: { anyOf: [
    { type: "object", required: ["material_id", "title", "text"], properties: { ...materialFields, text: string, material_notice_offsets: MATERIAL_NOTICE_OFFSETS_SCHEMA, read_by_range: { const: true }, instruction_prompt_id: entryId, quotes: materialQuotes, told_once: { const: true }, this_round_only: { const: true }, unread: entryId } },
    { type: "object", required: ["material_id", "title", "text", "source_version_uuid"],
      properties: { ...materialFields, text: string, material_notice_offsets: MATERIAL_NOTICE_OFFSETS_SCHEMA, read_by_range: { const: true }, instruction_prompt_id: entryId, quotes: materialQuotes, told_once: { const: true }, this_round_only: { const: true }, unread: entryId, ...materialSource } },
  ] } },
  image_materials: { type: "array", items: { type: "object", required: ["material_id", "title", "attachment", "media_type"], properties: { material_id: entryId, title: string,
    attachment: MATERIAL_REF_SCHEMA, media_type: entryId } } },
  materials: pickedMaterials,
  materials_at: { type: "integer", minimum: 0 },
  materials_changed: { enum: [...AGENT_PICK_CHANGED_POLICIES] },
  materials_cite: { type: "boolean" },
  skills: { type: "array", items: skillSelectionSchema }, auto_skills: { const: false },
  mcp_tools: { type: "array", items: { type: "object", required: ["server", "tool", "version", "configuration_version"], properties: { ...mcpRef, tool: entryId, version: entryId } } },
  mcp_sources: { type: "array", items: { type: "object", required: ["server", "configuration_version"], properties: mcpRef } },
  budget: { type: "object", properties: { max_turns: count, max_output_tokens: count, max_total_tokens: count, max_duration_ms: { type: "integer", minimum: 1, maximum: MAX_TIMER_MS }, context_window_tokens: count } },
  directory: directoryInput } } as const;
/** Offered to plugins only, which reach them through `services.actions` as the permission service allows. */
const mcpServerInput = { type: "object", required: ["expected_version", "label", "enabled", "connect_timeout_ms", "idle_timeout_ms", "transport"], properties: {
  id: entryId, expected_version: { type: "integer", minimum: 0 }, label: string, enabled: { type: "boolean" }, ...MCP_WAIT_PROPERTIES,
  transport: { enum: ["stdio", "http"] }, directory: directoryInput, executable: text(4096), argv: { type: "array", items: string }, endpoint: string,
  auth: { type: "object", required: ["kind"], properties: { kind: { enum: ["none", "keep-existing", "replace-secret", "connection"] }, secret: text(65_536), connection_id: entryId } } } } as const;
/** What ending a conversation stopped. */
const conversationEndedOutput = { type: "object", required: ["cancelled"], properties: { cancelled: { type: "array", items: { type: "object", required: ["cell", "title"],
  properties: { cell: { type: "string" }, title: { type: "string" } } } } } } as const;
const sessionLifecycleOutput = { type: "object", required: ["session", "state"], properties: { session: sessionRefOutput, state: { enum: ["active", "archived"] } } } as const;
const pluginOnly = { scope: "project", audiences: ["plugin"], permissions: [], subject_kinds: [] } as const;
const subagentRequestOutput = { anyOf: [
  shape(["state", "run"], { state: { const: "applied" }, run: runRefOutput, input_id: string, answer_delivery: { enum: ["delivered", "queued"] } }),
  shape(["state", "reason"], { state: { const: "not-applied" }, reason: string, problems: list(shape(["question", "reason"], { question: number, id: string, reason: string })) }),
  shape(["state"], { state: { const: "unknown" } }),
] } as const;
const subagentCommandFields = { request_id: entryId, child_run: runRef } as const;
export const agentSubagentCommandSchema = { anyOf: [
  shape(["request_id", "child_run", "kind", "pending_id", "pending_revision"], { ...runControl.oneOf[2].properties, ...subagentCommandFields, pending_revision: { type: "integer", minimum: 1 } }),
  shape(["request_id", "child_run", "kind", "pending_id", "pending_revision"], { ...subagentCommandFields, kind: { const: "resume-answer" }, pending_id: entryId, pending_revision: { type: "integer", minimum: 1 } }),
  shape(["request_id", "child_run", "kind", "text"], { ...subagentCommandFields, kind: { enum: ["send", "continue"] }, text: string }),
  shape(["request_id", "child_run", "kind"], { ...subagentCommandFields, kind: { const: "retry" }, source: subagentRetrySource, reason: string }),
  shape(["request_id", "child_run", "kind"], { ...subagentCommandFields, kind: { const: "stop" } }),
  shape(["request_id", "child_run", "kind", "attempts"], { ...subagentCommandFields, kind: { const: "extend-budget" }, attempts: { type: "integer", minimum: 1, maximum: 10 } }),
] } as const;

const subagentConversationOutput = shape(["child", "messages", "phase", "questions", "approvals"], {
        child: subagentOutput, messages: list({ ...turnOutput, required: [...turnOutput.required, "run"], properties: { ...turnOutput.properties, run: runRefOutput } }),
        phase: { enum: RUN_PHASES }, questions: list(questionOutput), queued_answer: shape(["pending_id", "pending_revision"], { pending_id: string, pending_revision: number }),
        approvals: list(shape(["pending_id"], { pending_id: string, pending_revision: number })), input_unavailable: string,
        extend_budget_available: { const: true } });

export const agentHostCapabilities = {
  readSubagentConversation: {
    capability_id: "agent.subagents.conversation", operation: "query",
    action: { title: "Read child conversation", description: "Read runs, input receipts and question and approval references from the original child session.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef, subagentId: string]>()({ type: "array", minItems: 3, maxItems: 3, items: [sessionRef, runRef, entryId], additionalItems: false }),
      output_schema: subagentConversationOutput },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef, subagentId: string], AgentSubagentConversation>,
  waitSubagentConversation: {
    capability_id: "agent.subagents.wait", operation: "query",
    action: { title: "Wait for child conversation", description: "Read original child facts after an update or timeout.", kind: "query", effect: "read", ...pluginOnly,
      scheduling: "concurrent", execution: { timeout_ms: 30_000 },
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef, subagentId: string, since: string | null, timeoutMs: number]>()({ type: "array", minItems: 5, maxItems: 5, additionalItems: false,
        items: [sessionRef, runRef, entryId, { type: ["string", "null"] }, { type: "integer", minimum: 0, maximum: 25_000 }] }),
      output_schema: shape(["version", "view"], { version: string, view: subagentConversationOutput }) },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef, subagentId: string, since: string | null, timeoutMs: number], { version: string; view: AgentSubagentConversation }>,
  commandSubagent: {
    capability_id: "agent.subagents.command", operation: "command",
    action: { title: "Control the original child task", description: "Deliver the person's input or explicit control to the specified child run. Deduplicate by the original request.", kind: "operation", effect: "local_write", scheduling: "concurrent", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef, subagentId: string, input: AgentSubagentCommand]>()({ type: "array", minItems: 4, maxItems: 4, items: [sessionRef, runRef, entryId, agentSubagentCommandSchema], additionalItems: false }), output_schema: subagentRequestOutput },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef, subagentId: string, input: AgentSubagentCommand], AgentSubagentRequestResult>,
  checkSubagentRequest: {
    capability_id: "agent.subagents.request", operation: "query",
    action: { title: "Check a child task request", description: "Read the original request receipt without resending it or starting another run.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef, subagentId: string, requestId: string]>()({ type: "array", minItems: 4, maxItems: 4, items: [sessionRef, runRef, entryId, entryId], additionalItems: false }), output_schema: subagentRequestOutput },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef, subagentId: string, requestId: string], AgentSubagentRequestResult>,
  /** What the calling plugin's own grants let a round on this Runtime call (R8 rule 3); empty where the Runtime has no action tools. */
  listActions: {
    capability_id: "agent.actions.list", operation: "query",
    action: { title: "List actions available for a turn", description: "List actions supported for one turn by the runtime under the calling plugin's grants. Return an empty list if the runtime lacks action tools.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string]>()({ type: "array", minItems: 1, maxItems: 1, items: [runtimeId], additionalItems: false }), output_schema: { type: "array", items: actionViewOutput } },
  } as ActionDefinition<[runtimeId: string], readonly ActionView[]>,
  /** Which Runtimes exist and what each one really supports: this machine's configuration, the same for every plugin. */
  listRuntimes: {
    capability_id: "agent.runtimes", operation: "query",
    action: { title: "List agent runtimes", description: "List local agent runtimes and the capabilities each one actually supports.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[]>()({ type: "array", maxItems: 0 }), output_schema: { type: "array", items: runtimeOutput } },
  } as ActionDefinition<[], AgentRuntimeDescriptor[]>,
  /** Roles this Runtime can carry for the calling plugin's own declarations, with a reason for each it cannot. */
  availableRoles: {
    capability_id: "agent.roles", operation: "query",
    action: { title: "List usable roles", description: "Check which roles declared by the calling plugin this runtime can run. Explain any unavailable roles.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string]>()({ type: "array", minItems: 1, maxItems: 1, items: [runtimeId], additionalItems: false }),
      output_schema: { type: "array", items: { type: "object", required: ["role_id", "available"], properties: {
        role_id: { type: "string" }, available: { type: "boolean" }, reason: { type: "string" } } } } },
  } as ActionDefinition<[runtimeId: string], Array<{ role_id: string; available: boolean; reason?: string }>>,
  /** A session for the calling plugin and person, both from the call (R8 rule 1). */
  createSession: {
    capability_id: "agent.session.create", operation: "command",
    action: { title: "Create an agent session", description: "Create an agent session for the calling plugin and the current person.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string, input: FlatUnion<AgentCreateSessionInput>]>()({ type: "array", minItems: 2, maxItems: 2, items: [runtimeId, createSessionInput], additionalItems: false }), output_schema: sessionRefOutput },
  } as ActionDefinition<[runtimeId: string, input: AgentCreateSessionInput], AgentSessionRef>,
  listSubagents: {
    capability_id: "agent.subagents.list", operation: "query",
    action: { title: "List child tasks of a turn", description: "List tasks dispatched by a turn in the caller's own session.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef]>()({ type: "array", minItems: 2, maxItems: 2, items: [sessionRef, runRef], additionalItems: false }), output_schema: { type: "array", items: subagentOutput } },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef], AgentSubagentView[]>,
  readSessionLifecycle: {
    capability_id: "agent.session.lifecycle.read", operation: "query",
    action: { title: "Read session archive status", description: "Read the archive state of the calling plugin's original execution session without creating a session or changing memory retention.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef]>()({ type: "array", minItems: 1, maxItems: 1, items: [sessionRef], additionalItems: false }), output_schema: sessionLifecycleOutput },
  } as ActionDefinition<[session: AgentSessionRef], AgentSessionLifecycleView>,
  archiveSession: {
    capability_id: "agent.session.archive", operation: "command",
    action: { title: "Archive an execution session", description: "Archive the calling plugin's original execution session without creating a session or changing memory retention.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef]>()({ type: "array", minItems: 1, maxItems: 1, items: [sessionRef], additionalItems: false }), output_schema: sessionLifecycleOutput },
  } as ActionDefinition<[session: AgentSessionRef], AgentSessionLifecycleView>,
  unarchiveSession: {
    capability_id: "agent.session.unarchive", operation: "command",
    action: { title: "Restore an execution session", description: "Restore the calling plugin's original execution session without creating a session or changing memory retention.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef]>()({ type: "array", minItems: 1, maxItems: 1, items: [sessionRef], additionalItems: false }), output_schema: sessionLifecycleOutput },
  } as ActionDefinition<[session: AgentSessionRef], AgentSessionLifecycleView>,
  /** The conversation ends: its running round stops, then its unfinished cells are cancelled. Opening it again goes on. */
  endConversation: {
    capability_id: "agent.conversation.end", operation: "command",
    action: { title: "Finish active conversation work", description: "Stop the running turn and cancel unfinished items on its task board. The conversation can continue when reopened.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef]>()({ type: "array", minItems: 1, maxItems: 1, items: [sessionRef], additionalItems: false }), output_schema: conversationEndedOutput },
  } as ActionDefinition<[session: AgentSessionRef], AgentConversationEnded>,
  /** The conversation is deleted: it ends, and its task board goes. */
  removeConversation: {
    capability_id: "agent.conversation.remove", operation: "command",
    action: { title: "Delete a conversation task board", description: "Finish active work first, then delete the conversation's task board and its entry on the project board.", kind: "operation", effect: "destructive", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef]>()({ type: "array", minItems: 1, maxItems: 1, items: [sessionRef], additionalItems: false }), output_schema: conversationEndedOutput },
  } as ActionDefinition<[session: AgentSessionRef], AgentConversationEnded>,
  /** Passive persisted round facts; a cold runtime returns no rows and is never started by this query. */
  readFinishedRuns: {
    capability_id: "agent.runs.finished", operation: "query",
    action: { title: "Read finished turns", description: "Read durable IDs, states and end times of completed turns in the person's session from an already running runtime. Do not start one.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[sessions: AgentSessionRef[]]>()({ type: "array", minItems: 1, maxItems: 1, items: [{ type: "array", items: sessionRef }], additionalItems: false }),
      output_schema: list(shape(["runtime_id", "session_id", "run_id", "phase", "ended_at"], { runtime_id: runtimeId, session_id: entryId, run_id: entryId, phase: { enum: ["completed", "failed", "cancelled", "stopped"] }, ended_at: string })) },
  } as ActionDefinition<[sessions: AgentSessionRef[]], Array<{ runtime_id: string; session_id: string; run_id: string; phase: AgentRunView["phase"]; ended_at: string }>>,
  readSession: {
    capability_id: "agent.session.read", operation: "query",
    action: { title: "Read an agent session", description: "Read the title, turn references and most recent turn of one of the caller's own sessions.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef]>()({ type: "array", minItems: 1, maxItems: 1, items: [sessionRef], additionalItems: false }), output_schema: sessionViewOutput },
  } as ActionDefinition<[session: AgentSessionRef], AgentSessionView>,
  endSessionWork: {
    capability_id: "agent.session.end-work", operation: "command",
    action: { title: "End work-specific session permissions", description: "End the session's work-specific grant before its original owner archives it.",
      kind: "operation", effect: "local_write", ...pluginOnly, input_schema: inputSchemaFor<[session: AgentSessionRef]>()({ type: "array", minItems: 1, maxItems: 1, items: [sessionRef], additionalItems: false }) },
  } as ActionDefinition<[session: AgentSessionRef], void>,
  /**
   * Many sessions' standing in one call, for a directory: one queued operation instead of one per session. A session
   * this project cannot read comes back with an error of its own rather than failing the others.
   */
  readSessionStatuses: {
    capability_id: "agent.sessions.status", operation: "query",
    action: { title: "Read session status", description: "Read the latest phase, need for human attention and step ownership for each requested project session. Give a separate reason for each unreadable session.", kind: "query", effect: "read", ...pluginOnly,
      output_schema: { type: "array", items: sessionStatusOutput },
      input_schema: inputSchemaFor<[runtimeId: string, sessionIds: string[]]>()({ type: "array", minItems: 2, maxItems: 2, items: [runtimeId, { type: "array", items: entryId }], additionalItems: false }) },
  } as ActionDefinition<[runtimeId: string, sessionIds: string[]], Array<AgentSessionStatus | { session_id: string; error: string }>>,
  /** The caller's own conversations, for a page that lists them. */
  listSessions: {
    capability_id: "agent.sessions.list", operation: "query",
    action: { title: "List the caller's sessions", description: "List the calling plugin's own conversations in this project: title, where each stands, and when it last changed. One that cannot be read is listed with the reason.", kind: "query", effect: "read", ...pluginOnly,
      output_schema: { type: "object", required: ["sessions"], properties: { incomplete: { const: true }, sessions: { type: "array", items: { type: "object", required: ["session_id", "title", "state", "changed_at"], properties: {
        session_id: string, title: string, state: { anyOf: [{ type: "null" }, { enum: [...WORK_EXECUTOR_SESSION_STATES] }] }, error: string, changed_at: string, archived: { const: true } } } } } },
      input_schema: inputSchemaFor<[runtimeId: string]>()({ type: "array", minItems: 1, maxItems: 1, items: [runtimeId], additionalItems: false }) },
  } as ActionDefinition<[runtimeId: string], AgentSessionList>,
  /** The project's board: its conversations under way; with a probe, which overlap a round about to start. */
  readProjectBoard: {
    capability_id: "agent.project-board.read", operation: "query",
    action: { title: "Read the project board", description: "Read active work and waits across project conversations. If an upcoming turn is supplied, also report conversations sharing its files.", kind: "query", effect: "read", ...pluginOnly,
      output_schema: { type: "object", required: ["items", "overlaps"], properties: { items: { type: "array", items: projectConversationOutput },
        overlaps: { type: "array", items: { type: "object", required: ["conversation", "paths"], properties: { conversation: projectConversationOutput, paths: { type: "array", items: { type: "string" } } } } } } },
      input_schema: inputSchemaFor<[runtimeId: string, probe?: { session_id?: string; directory: string; text: string }]>()({ type: "array", minItems: 1, maxItems: 2, additionalItems: false, items: [runtimeId, { type: "object", required: ["directory", "text"],
        properties: { session_id: entryId, directory: { type: "string", minLength: 1, maxLength: 4096 }, text: { type: "string" } } }] }) },
  } as ActionDefinition<[runtimeId: string, probe?: { session_id?: string; directory: string; text: string }], { items: AgentProjectConversation[]; overlaps: AgentProjectConversationOverlap[] }>,
  /** Messages between the project's sessions; one session's sent and received when a session is named. */
  readMessages: {
    capability_id: "agent.messages.read", operation: "query",
    action: { title: "Read messages between sessions", description: "Read messages between project sessions. When a session is specified, include only messages sent or received by it.", kind: "query", effect: "read", ...pluginOnly,
      output_schema: { type: "array", items: messageOutput },
      input_schema: inputSchemaFor<[runtimeId: string, sessionId?: string]>()({ type: "array", minItems: 1, maxItems: 2, items: [runtimeId, entryId], additionalItems: false }) },
  } as ActionDefinition<[runtimeId: string, sessionId?: string], AgentSessionMessage[]>,
  /** The person made a session the priority: overlapping sessions are asked to make way. */
  prioritizeSession: {
    capability_id: "agent.messages.prioritize", operation: "command",
    action: { title: "Prioritize a session", description: "On the person's request, ask up to five sessions sharing files with this session to yield. The person still decides which sessions stop.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string, sessionId: string]>()({ type: "array", minItems: 2, maxItems: 2, items: [runtimeId, entryId], additionalItems: false }),
      output_schema: { type: "object", required: ["notified", "paths"],
        properties: { notified: { type: "array", items: { type: "string" } }, paths: { type: "array", items: { type: "string" } } } } },
  } as ActionDefinition<[runtimeId: string, sessionId: string], { notified: string[]; paths: string[] }>,
  /** Send a message for people (a delegation, a delivery), on the person's behalf. */
  sendPeopleMessage: {
    capability_id: "agent.messages.send", operation: "command",
    action: { title: "Send a message between sessions", description: "Deliver a human-readable delegation or handoff between sessions on the person's behalf through the calling plugin.", kind: "operation", effect: "local_write", ...pluginOnly,
      output_schema: messageOutput,
      input_schema: inputSchemaFor<[runtimeId: string, input: AgentPeopleMessageInput]>()({ type: "array", minItems: 2, maxItems: 2, additionalItems: false, items: [runtimeId, { type: "object", required: ["from_session", "to_session", "kind", "body"],
        properties: { from_session: entryId, to_session: entryId, kind: { enum: ["request", "reply"] }, body: { type: "string", minLength: 1 },
          in_reply_to: entryId, attachments, ttl_ms: { type: "integer", minimum: 1 }, hops: { type: "integer", minimum: 0 } } }] }) },
  } as ActionDefinition<[runtimeId: string, input: AgentPeopleMessageInput], AgentSessionMessage>,
  /** Move a message for people on, recording who and why. */
  actOnPeopleMessage: {
    capability_id: "agent.messages.act", operation: "command",
    action: { title: "Update a message between sessions", description: "Deliver, accept, decline with a reason, complete, withdraw or add a note to a human-readable message.", kind: "operation", effect: "local_write", ...pluginOnly,
      output_schema: messageOutput,
      input_schema: inputSchemaFor<[runtimeId: string, messageId: string, action: AgentPeopleMessageAction, detail?: { event?: string; note?: string; attachments?: AgentMessageAttachment[] }]>()({ type: "array", minItems: 3, maxItems: 4, additionalItems: false, items: [runtimeId, entryId,
        { enum: ["deliver", "accept", "reject", "complete", "cancel", "record"] },
        { type: "object", properties: { event: { type: "string", minLength: 1 }, note: { type: "string" }, attachments } }] }) },
  } as ActionDefinition<[runtimeId: string, messageId: string, action: AgentPeopleMessageAction, detail?: { event?: string; note?: string; attachments?: AgentMessageAttachment[] }], AgentSessionMessage>,
  /** The person withdraws an open message. */
  cancelMessage: {
    capability_id: "agent.messages.cancel", operation: "command",
    action: { title: "Withdraw a session message", description: "Let the person withdraw a message that has not finished processing.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string, messageId: string]>()({ type: "array", minItems: 2, maxItems: 2, items: [runtimeId, entryId], additionalItems: false }) },
  } as ActionDefinition<[runtimeId: string, messageId: string], void>,
  /** Hold a conversation's next round until another conversation in the project has nothing in hand (`after`: its session id). */
  queueProjectRound: {
    capability_id: "agent.project-board.queue", operation: "command",
    action: { title: "Wait for another conversation's work", description: "Let the person defer this conversation's next turn until another conversation in the project finishes its current work.", kind: "operation", effect: "local_write", ...pluginOnly,
      output_schema: projectConversationOutput,
      input_schema: inputSchemaFor<[runtimeId: string, input: { session: AgentSessionRef; directory: string; task: string; after: string; title?: string }]>()({ type: "array", minItems: 2, maxItems: 2, additionalItems: false, items: [runtimeId, { type: "object", required: ["session", "directory", "task", "after"],
        properties: { session: sessionRef, directory: { type: "string", minLength: 1, maxLength: 4096 }, task: { type: "string", minLength: 1 }, after: entryId,
          title: { type: "string" } } }] }) },
  } as ActionDefinition<[runtimeId: string, input: { session: AgentSessionRef; directory: string; task: string; after: string; title?: string }], AgentProjectConversation>,
  /** The project's background commands; one session's when named. */
  readBackground: {
    capability_id: "agent.background.read", operation: "query",
    action: { title: "Read background commands", description: "List background commands in the project, restricted to the specified session when provided.", kind: "query", effect: "read", ...pluginOnly,
      output_schema: { type: "array", items: backgroundOutput },
      input_schema: inputSchemaFor<[runtimeId: string, sessionId?: string]>()({ type: "array", minItems: 1, maxItems: 2, items: [runtimeId, entryId], additionalItems: false }) },
  } as ActionDefinition<[runtimeId: string, sessionId?: string], AgentBackgroundTask[]>,
  /** The person stops a running background command. */
  stopBackground: {
    capability_id: "agent.background.stop", operation: "command",
    action: { title: "Stop a background command", description: "Let the person stop one running background command.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string, taskId: string]>()({ type: "array", minItems: 2, maxItems: 2, items: [runtimeId, entryId], additionalItems: false }), output_schema: { type: "boolean" } },
  } as ActionDefinition<[runtimeId: string, taskId: string], boolean>,
  /** Give up a queued round's wait (`wait_id` from the queue). */
  releaseProjectRound: {
    capability_id: "agent.project-board.release", operation: "command",
    action: { title: "Abandon a waiting turn", description: "Drop a conversation's waiting turn and record the reason.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string, waitId: string, note: string]>()({ type: "array", minItems: 3, maxItems: 3, items: [runtimeId, entryId, { type: "string" }], additionalItems: false }) },
  } as ActionDefinition<[runtimeId: string, waitId: string, note: string], void>,
  /**
   * The calling plugin's MCP servers on this Runtime. Listing also brings the project's action directory up to what they offer now
   * (the Host's own bookkeeping, not a business record), after the call's last check.
   */
  listMcp: {
    capability_id: "agent.mcp.list", operation: "query",
    action: { title: "List MCP servers", description: "List the calling plugin's MCP servers and current tools for this runtime. Refresh its tool registrations in the project action directory idempotently without writing business data.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string]>()({ type: "array", minItems: 1, maxItems: 1, items: [runtimeId], additionalItems: false }), output_schema: { type: "array", items: mcpServerOutput } },
  } as ActionDefinition<[runtimeId: string], AgentMcpServerView[]>,
  saveMcp: {
    capability_id: "agent.mcp.save", operation: "command",
    action: { title: "Save an MCP server", description: "Create or update the calling plugin's MCP server. Local processes require an authorized workspace.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string, input: AgentMcpServerInput]>()({ type: "array", minItems: 2, maxItems: 2, items: [runtimeId, mcpServerInput], additionalItems: false }), output_schema: mcpServerOutput },
  } as ActionDefinition<[runtimeId: string, input: AgentMcpServerInput], AgentMcpServerView>,
  controlMcp: {
    capability_id: "agent.mcp.control", operation: "command",
    action: { title: "Connect, disconnect or remove an MCP server", description: "Connect, disconnect, cancel an ongoing operation or remove an MCP server owned by the calling plugin.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string, id: string, action: "connect" | "disconnect" | "cancel" | "remove"]>()({ type: "array", minItems: 3, maxItems: 3, items: [runtimeId, entryId, { enum: ["connect", "disconnect", "cancel", "remove"] }], additionalItems: false }) },
  } as ActionDefinition<[runtimeId: string, id: string, action: "connect" | "disconnect" | "cancel" | "remove"], void>,
  /** Start a Run. The Host checks role, capability and directory before the Runtime is asked. */
  startRun: {
    capability_id: "agent.run.start", operation: "command",
    action: { title: "Start an agent turn", description: "Start a turn in the caller's own session with a role declared by the plugin. Without one it goes on as the last turn's role, or starts as the role the plugin declares for a new conversation. The host first checks the role, capabilities and directory.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[runtimeId: string, input: FlatUnion<AgentStartInput>]>()({ type: "array", minItems: 2, maxItems: 2, items: [runtimeId, startInput], additionalItems: false }),
      output_schema: { type: "object", required: ["ref", "frozen"], properties: { ref: runRefOutput, frozen: frozenOutput } } },
  } as ActionDefinition<[runtimeId: string, input: AgentStartInput], AgentRunHandle>,
  /**
   * Checks picks a plugin carries for a later round before a write of its own (a queued round, a delegation, an accepted delivery,
   * a supplement): each read now as the plugin reads it, the same way and with the same refusal as a start that brings them
   * (`agent.material_unreadable`). Returns each one's reader and the revision it was read at; nothing read is kept.
   */
  checkMaterials: {
    capability_id: "agent.materials.check", operation: "query",
    action: { title: "Check picked materials", description: "Read each picked material as the calling plugin, the first `inline` with their text and the rest by their head, and return the revision each was read at. Refuse with agent.material_unreadable, naming every one that cannot be read.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<AgentMaterialsCheckRequest>()({ type: "object", required: ["materials", "changed", "inline"], properties: {
        materials: pickedMaterials, changed: { enum: [...AGENT_PICK_CHANGED_POLICIES] }, inline: { type: "integer", minimum: 0 } } }),
      output_schema: { type: "object", required: ["materials"], properties: { materials: { type: "array", items: { type: "object", required: ["via", "ref", "read_revision"], properties: {
        via: { enum: ["materials.read", "knowledge.read"] }, ref: { type: "object" }, read_revision: { type: "string" } } } } } } },
  } as ActionDefinition<AgentMaterialsCheckRequest, AgentMaterialsCheckResult>,
  readRun: {
    capability_id: "agent.run.read", operation: "query",
    action: { title: "Read an agent turn", description: "Read events, status and usage for a turn in the caller's own session.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef]>()({ type: "array", minItems: 2, maxItems: 2, items: [sessionRef, runRef], additionalItems: false }), output_schema: runViewOutput },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef], AgentRunView>,
  /**
   * Resolves once the run's view differs from the version the caller holds, or at the timeout (at most 25 s) with the latest view:
   * a round still running is an answer, not a failure. How a surface follows a live round as it happens instead of rereading it on
   * a timer; nothing is replayed. Concurrent, beside the project's queue; the Host stops it at 30 s whatever it does.
   */
  waitRun: {
    capability_id: "agent.run.wait", operation: "query",
    action: { title: "Wait for a turn to change", description: "Return the turn in the caller's own session when it changes. If unchanged after 25 seconds, return the current state.", kind: "query", effect: "read", ...pluginOnly,
      scheduling: "concurrent", execution: { timeout_ms: 30_000 },
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef, since: string | null, timeoutMs: number]>()({ type: "array", minItems: 4, maxItems: 4, additionalItems: false,
        items: [sessionRef, runRef, { type: ["string", "null"] }, { type: "integer", minimum: 0, maximum: 25_000 }] }),
      output_schema: { type: "object", required: ["version", "view"], properties: { version: { type: "string" }, view: runViewOutput } } },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef, since: string | null, timeoutMs: number], { version: string; view: AgentRunView }>,
  controlRun: {
    capability_id: "agent.run.control", operation: "command",
    action: { title: "Control an agent turn", description: "Pause, resume, stop or cancel a turn in the caller's own session, change the model for subsequent work, answer a pending question, or have an answer that was kept taken up by the next turn.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef, control: AgentRunControl | AgentKeptAnswerControl]>()({ type: "array", minItems: 3, maxItems: 3, items: [sessionRef, runRef, runControl], additionalItems: false }) },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef, control: AgentRunControl | AgentKeptAnswerControl], void>,
  /**
   * Read what one command this Run executed produced.
   *
   * This is a receipt of work already done, never a way to run something: there
   * is deliberately no command-execution Capability. A Runtime that has not
   * wired command execution to the Host's approval queue reports `command` as
   * unsupported, and this call then fails with `agent.capability_unavailable`
   * rather than returning an empty result.
   */
  readCommandOutput: {
    capability_id: "agent.command-output", operation: "query",
    action: { title: "Read command output", description: "Read the output receipt of a previous command in the caller's own turn without running it again.", kind: "query", effect: "read", ...pluginOnly,
      output_schema: { type: "object", required: ["ref", "command", "exit_code", "stdout", "stderr", "truncated"], properties: {
        ref: { type: "object", required: ["call_id", "run_id"], properties: { call_id: { type: "string" }, run_id: { type: "string" } } },
        command: { type: "string" }, exit_code: { type: ["number", "null"] }, stdout: { type: "string" }, stderr: { type: "string" }, truncated: { type: "boolean" },
        timed_out: { type: "boolean" }, cancelled: { type: "boolean" }, stop_reason: { enum: ["cancelled", "timed-out"] },
        after_write_check: { type: "object", required: ["checker_id", "display_name", "version"], properties: {
          checker_id: { type: "string" }, display_name: { type: "string" }, version: { type: "integer", minimum: 1 } } } } },
      input_schema: inputSchemaFor<[session: AgentSessionRef, ref: AgentCommandOutputRef]>()({ type: "array", minItems: 2, maxItems: 2, additionalItems: false, items: [sessionRef,
        { type: "object", required: ["call_id", "run_id"], properties: { call_id: entryId, run_id: entryId } }] }) },
  } as ActionDefinition<
    [session: AgentSessionRef, ref: AgentCommandOutputRef],
    AgentCommandOutput
  >,
  readWriteChecks: {
    capability_id: "agent.write-checks.read", operation: "query",
    action: { title: "Read checks after a write", description: "Read receipts for checks on files written in the caller's own session.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, runId: string, writeIds: string[]]>()({ type: "array", minItems: 3, maxItems: 3, additionalItems: false,
        items: [sessionRef, entryId, { type: "array", minItems: 1, uniqueItems: true, items: entryId }] }),
      output_schema: { type: "array", items: { type: "object",
        required: ["call_id", "checker", "version", "exit_code", "timed_out", "cancelled"],
        properties: { call_id: entryId, checker: { type: ["string", "null"] }, version: { type: ["integer", "null"] },
          exit_code: { type: ["integer", "null"] }, timed_out: { type: "boolean" }, cancelled: { type: "boolean" } } } } },
  } as ActionDefinition<[session: AgentSessionRef, runId: string, writeIds: string[]], AgentWriteCheckResult[]>,
  /**
   * What the Host recorded of commands in one round of the caller's own session, as evidence another owner cites (a Goal's
   * requirement report, specs/proactive-assistant PWA-144). The session is the one the Host bound the calling round to, never an
   * input, so a round can only cite what its own session ran; a caller the Host bound to no session is refused. Facts only.
   */
  checkEvidence: {
    capability_id: "agent.evidence.check", operation: "query",
    action: { title: "Check command receipts", description: "Check command receipts in one round of the caller's own session. Report whether each command has a receipt, how it ended, and whether the round made further file changes. Never return command output or run a command again.", kind: "query", effect: "read",
      scope: "project", audiences: ["agent", "workflow"], permissions: [], subject_kinds: [], scheduling: "concurrent",
      input_schema: inputSchemaFor<AgentEvidenceCheckRequest>()({ type: "object", required: ["run_id", "command_call_ids"], properties: {
        run_id: entryId, command_call_ids: { type: "array", maxItems: 8, uniqueItems: true, items: entryId } } }),
      output_schema: { type: "object", required: ["owner_plugin_id", "run", "commands"], properties: {
        owner_plugin_id: { type: "string" },
        run: { type: "object", required: ["session_id", "run_id"], properties: { session_id: { type: "string" }, run_id: { type: "string" } } },
        commands: { type: "array", items: { type: "object", required: ["call_id", "recorded", "exit_code", "timed_out", "cancelled", "changed_after"], properties: {
          call_id: { type: "string" }, recorded: { type: "boolean" }, exit_code: { type: ["integer", "null"] }, timed_out: { type: "boolean" }, cancelled: { type: "boolean" }, changed_after: { type: "boolean" } } } } } } },
  } as ActionDefinition<AgentEvidenceCheckRequest, AgentEvidenceCheck>,
  inspectRecovery: {
    capability_id: "agent.session.recovery", operation: "query",
    action: { title: "Read interrupted session state", description: "For interrupted turns in the caller's own session, read pending waits, previous operations and whether the turn can be closed or answered.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef]>()({ type: "array", minItems: 1, maxItems: 1, items: [sessionRef], additionalItems: false }), output_schema: recoveryOutput },
  } as ActionDefinition<[session: AgentSessionRef], AgentRecoveryReport>,
  checkSteps: {
    capability_id: "agent.session.check-steps", operation: "query",
    action: { title: "Check steps without a known result", description: "Read what became of the steps of one turn in the caller's own session that ended without a known result, each by its own receipt. Never repeat an operation or close the turn.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, runId: string]>()({ type: "array", minItems: 2, maxItems: 2, items: [sessionRef, entryId], additionalItems: false }),
      output_schema: { type: "array", items: { type: "object", required: ["call_id", "outcome"], properties: { call_id: { type: "string" }, outcome: { enum: ["completed", "failed", "not-dispatched", "unknown"] } } } } },
  } as ActionDefinition<[session: AgentSessionRef, runId: string], AgentStepOutcome[]>,
  recoverRun: {
    capability_id: "agent.session.recover", operation: "command",
    action: { title: "Close an interrupted turn", description: "Mark a turn in the caller's own session as interrupted and close it without repeating its operations.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef, expectedVersion: number]>()({ type: "array", minItems: 3, maxItems: 3, items: [sessionRef, runRef, { type: "integer", minimum: 0 }], additionalItems: false }), output_schema: recoveryOutput },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef, expectedVersion: number], AgentRecoveryReport>,
  listCheckpoints: {
    capability_id: "agent.checkpoints.list", operation: "query",
    action: { title: "List session checkpoints", description: "List file checkpoints left by turns in the caller's own session.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef]>()({ type: "array", minItems: 1, maxItems: 1, items: [sessionRef], additionalItems: false }),
      output_schema: { type: "array", items: { type: "object", required: ["checkpoint_id", "session_id", "label", "created_at"], properties: {
        checkpoint_id: { type: "string" }, origin_run_id: { type: "string" }, paths: strings, session_id: { type: "string" }, label: { type: "string" }, created_at: { type: "string" }, rewound_at: { type: "string" },
        directory: { type: "object", required: ["canonical_path", "realpath_verified"], properties: { canonical_path: { type: "string" }, realpath_verified: { type: "boolean" } } } } } } },
  } as ActionDefinition<[session: AgentSessionRef], AgentCheckpoint[]>,
  /** Ask the person to approve rewinding files to a checkpoint; nothing changes until they do. */
  prepareRewind: {
    capability_id: "agent.checkpoints.prepare-rewind", operation: "command",
    action: { title: "Request a checkpoint rollback", description: "Prepare a file rollback to a checkpoint in the caller's own session and send it to the person for approval.", kind: "operation", effect: "local_write", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, checkpointId: string, roleId: string]>()({ type: "array", minItems: 3, maxItems: 3, items: [sessionRef, entryId, entryId], additionalItems: false }), output_schema: reviewRequestOutput },
  } as ActionDefinition<[session: AgentSessionRef, checkpointId: string, roleId: string], AgentReviewRequest>,
  listPendingReviewIds: {
    capability_id: "agent.reviews.pending-ids", operation: "query",
    action: { title: "List pending review IDs", description: "Read pending review IDs for the specified agent session of this installation in this project only.",
      kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[sessionIds: string[]]>()({ type: "array", minItems: 1, maxItems: 1, items: [ids], additionalItems: false }),
      output_schema: { type: "array", items: shape(["session_id", "ids"], { session_id: entryId,
        ids: { type: "array", items: string } }) } },
  } as ActionDefinition<[sessionIds: string[]], Array<{ session_id: string; ids: string[] }>>,
  /**
   * Read the approval queue: what a round submitted, and the reviewed integrations that brought that round's result back to the
   * main workspace (they name the round as their source and have no run of their own). Deciding is a user action and is not exposed to Plugins.
   */
  readRunReviews: {
    capability_id: "agent.run.reviews", operation: "query",
    action: { title: "Read approvals for a turn", description: "Read the turn's requests and outcomes in the caller's own session, including approvals to integrate results into the main workspace.", kind: "query", effect: "read", ...pluginOnly,
      input_schema: inputSchemaFor<[session: AgentSessionRef, run: AgentRunRef]>()({ type: "array", minItems: 2, maxItems: 2, items: [sessionRef, runRef], additionalItems: false }),
      output_schema: { type: "array", items: { type: "object", required: ["request", "receipt"], properties: {
        request: { type: "object", required: ["review_id"], properties: { review_id: { type: "string" } } }, receipt: { anyOf: [object, { type: "null" }] } } } } },
  } as ActionDefinition<[session: AgentSessionRef, run: AgentRunRef], Array<{ request: AgentReviewRequest; receipt: AgentReviewReceipt | null }>>,
} as const;

export type AgentHostCapabilityId =
  (typeof agentHostCapabilities)[keyof typeof agentHostCapabilities]["capability_id"];
