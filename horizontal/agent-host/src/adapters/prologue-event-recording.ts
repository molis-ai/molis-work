import { platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { MODEL_PROVIDER_REASONS } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ObservationDetail, ObservationFailureClass } from "@molis-ai/molis-work-contracts/services/observation";
import type { ModelEvent, PrologueErrorCode } from "@prologue/sdk";
import { modelFailureReason, type ModelFailureFacts, type PrologueUsageReceipt } from "../inference.js";

/** Why a kind of runtime event makes no work record. */
interface NotRecorded { readonly not_recorded: string }
const not = <const Reason extends string>(not_recorded: Reason): { readonly not_recorded: Reason } => ({ not_recorded });

/**
 * Every kind of event the runtime can send of a round, and whether the round's work records keep it (63-1). The list is the SDK's own type: a
 * runtime with a new kind of event does not compile here until someone decides what becomes of it, so none is ever dropped unnoticed. The
 * recorder has exactly one handler for each `recorded` kind (`prologue-run-observation.ts`).
 */
export const RUN_EVENT_RECORDING = {
  prompt: "recorded",
  "text-delta": "recorded",
  "reasoning-delta": "recorded",
  "tool-call": "recorded",
  "tool-result": "recorded",
  "usage-recorded": "recorded",
  "compaction-usage-recorded": "recorded",
  "compaction-started": "recorded",
  compacted: "recorded",
  "compaction-skipped": "recorded",
  "compaction-failed": "recorded",
  "compaction-cancelled": "recorded",
  "memory-recalled": "recorded",
  "memory-context": "recorded",
  "context-truncated": "recorded",
  "history-projected": "recorded",
  "steer-applied": "recorded",
  "steer-read": "recorded",
  "steer-withdrawn": "recorded",
  "awaiting-approval": "recorded",
  "awaiting-input": "recorded",
  "pending-settled": "recorded",
  "pending-expired": "recorded",
  "pending-cancelled": "recorded",
  "retry-waiting": "recorded",
  fallback: "recorded",
  "model-switched": "recorded",
  "model-response-repair": "recorded",
  "repeat-noticed": "recorded",
  "inbound-flagged": "recorded",
  tripped: "recorded",
  "effect-unknown": "recorded",
  "turn-changes": "recorded",
  "subagent-started": "recorded",
  "subagent-ended": "recorded",
  "handed-off": "recorded",
  "objective-checked": "recorded",
  "agent-control": "recorded",
  "run-recovered": "recorded",
  completed: "recorded",
  failed: "recorded",
  cancelled: "recorded",
  // The running snapshot of a call whose final receipt is `usage-recorded`; counting it too would charge the call twice.
  usage: not("preview_of_the_receipt"),
  // The model the provider says it was is on the call's own receipt (`reported_model`).
  "model-reported": not("kept_by_the_receipt"),
  // What the tool gave back, with the same call number, is the record.
  "tools-found": not("kept_by_the_tool_result"),
  "command-receipt": not("kept_by_the_tool_result"),
  // Skills reach a round through the platform's catalog, which records each stage itself (`skill-catalog.ts`).
  "skill-invoked": not("kept_by_the_skill_catalog"),
  // Drawn while something runs; what it came to is the tool's result.
  "tool-generation": not("display_only"),
  "command-progress": not("display_only"),
  // The model's own list says what it plans, and decides and proves nothing.
  "todo-changed": not("display_only"),
  // A frame the runtime itself did not understand: it keeps the frame, and there is no fact to state.
  unknown: not("not_understood_by_the_runtime"),
} as const satisfies Readonly<Record<ModelEvent["type"], "recorded" | NotRecorded>>;

export type RecordedRunEvent = { [Type in keyof typeof RUN_EVENT_RECORDING]: (typeof RUN_EVENT_RECORDING)[Type] extends "recorded" ? Type : never }[keyof typeof RUN_EVENT_RECORDING];

/** The sort of each runtime code a tool or a round commonly ends on. The table is of codes, never of words; one not here is `unclassified`. */
const RUNTIME_CLASSES: Readonly<Partial<Record<PrologueErrorCode, ObservationFailureClass>>> = {
  TOOL_ARGUMENTS_INVALID: "invalid", PATCH_APPLY_FAILED: "invalid", UI_ACTION_INVALID: "invalid", MCP_PROMPT_ARGUMENTS_INVALID: "invalid",
  AGENT_TOOL_NOT_ALLOWED: "forbidden", POLICY_DENIED: "forbidden", COMMAND_DENIED: "forbidden", EFFECT_NOT_AUTHORIZED: "forbidden", ROOT_PATH_DENIED: "forbidden",
  ROOT_PATH_PROTECTED: "forbidden", WORKSPACE_NOT_TRUSTED: "forbidden", WORKSPACE_SECRET_DETECTED: "forbidden", NETWORK_TARGET_DENIED: "forbidden",
  NETWORK_CHANNEL_DENIED: "forbidden", UI_ACTION_DENIED: "forbidden", UI_OBSERVATION_DENIED: "forbidden", MEMORY_SCOPE_DENIED: "forbidden", TASKBOARD_ACCESS_DENIED: "forbidden",
  TOOL_UNKNOWN: "not_found", HOST_CAPABILITY_MISSING: "not_found", ROOT_NOT_FOUND: "not_found", SUBAGENT_NOT_FOUND: "not_found", MEMORY_NOT_FOUND: "not_found",
  PATCH_BASE_CHANGED: "conflict", WORKSPACE_NOT_OBSERVED: "conflict", UI_OBSERVATION_STALE: "conflict", TASKBOARD_STALE_GENERATION: "conflict", TASKBOARD_CONFLICT: "conflict",
  WORKSPACE_TOO_LARGE: "too_large", RESOURCE_LIMIT_EXCEEDED: "too_large", MCP_RESOURCE_TOO_LARGE: "too_large",
  TOOL_TIMEOUT: "timeout", HOOK_TIMED_OUT: "timeout",
  CANCELLED: "cancelled", RUN_INTERRUPTED: "cancelled",
  TOOL_UNAVAILABLE: "unavailable", MCP_NOT_CONNECTED: "unavailable", STORAGE_UNAVAILABLE: "unavailable", RESOURCE_CAPACITY_FULL: "unavailable", EFFECT_PAUSED_FOR_RECONCILE: "unavailable",
  MCP_CALL_FAILED: "upstream",
  TOOL_FAILED: "internal", COMMAND_FAILED: "internal", GUARDRAIL_FAILED: "internal",
  // It was sent and its answer was lost: saying only "failed" would invite doing it again.
  EFFECT_RECONCILE_REQUIRED: "outcome_unknown", STORAGE_RECONCILE_REQUIRED: "outcome_unknown",
};

/** What sort of failure a runtime's, a model's or the platform's structured code is. Never read from a message. */
export function runtimeFailureClass(code: string, facts?: ModelFailureFacts): ObservationFailureClass {
  const model = modelFailureReason(code, facts);
  if (model) return MODEL_PROVIDER_REASONS[model];
  return (Object.hasOwn(RUNTIME_CLASSES, code) ? RUNTIME_CLASSES[code as PrologueErrorCode] : undefined) ?? platformErrorKind(code) ?? "unclassified";
}

/** A receipt's numbers with where each came from: one the provider never gave is `unknown` and has no number, not a zero. */
export function usageFactDetail(receipt: PrologueUsageReceipt): ObservationDetail {
  const detail: Record<string, number | string | boolean> = {};
  for (const [key, count] of [["input_tokens", receipt.input], ["output_tokens", receipt.output], ["cache_read_tokens", receipt.cacheRead], ["cache_write_tokens", receipt.cacheWrite]] as const) {
    detail[`${key}_source`] = count.source;
    if (count.source !== "unknown" && count.tokens !== undefined) detail[key] = count.tokens;
  }
  if (receipt.promptIncludesCache !== undefined) detail.prompt_includes_cache = receipt.promptIncludesCache;
  const { cost } = receipt;
  detail.cost_source = cost.source;
  if (cost.source !== "unknown" && cost.amount !== undefined && cost.currency) { detail.cost = cost.amount; detail.currency = cost.currency; }
  return detail;
}
