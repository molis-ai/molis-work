import type { AgentStopCategory } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/modules/model-providers";

/** What a run or subagent says about its failure, all structured: the explanation is read from these and nothing else. */
export interface FailureFacts {
  readonly error_code?: string;
  readonly stop_category?: AgentStopCategory;
  readonly model_failure?: ModelProviderCheckReason;
}

const FAILURE_KEYS = {
  "not-authorized": ["coding.failure.not-authorized", "coding.failure.not-authorized.hint"],
  room: ["coding.failure.room", "coding.failure.room.hint"],
  "too-large": ["coding.failure.too-large", "coding.failure.too-large.hint"],
  compaction: ["coding.failure.compaction", "coding.failure.compaction.hint"],
  context: ["coding.failure.context", "coding.failure.context.hint"],
  credential: ["coding.failure.credential", "coding.failure.credential.hint"],
  denied: ["coding.failure.denied", "coding.failure.denied.hint"],
  permission: ["coding.failure.permission", "coding.failure.permission.hint"],
  quota: ["coding.failure.quota", "coding.failure.quota.hint"],
  "rate-limit": ["coding.failure.rate-limit", "coding.failure.rate-limit.hint"],
  server: ["coding.failure.server", "coding.failure.server.hint"],
  provider: ["coding.failure.provider", "coding.failure.provider.hint"],
  quiet: ["coding.failure.quiet", "coding.failure.quiet.hint"],
  timeout: ["coding.failure.timeout", "coding.failure.timeout.hint"],
  network: ["coding.failure.network", "coding.failure.network.hint"],
  budget: ["coding.failure.budget", "coding.failure.budget.hint"],
  turns: ["coding.failure.turns", "coding.failure.turns.hint"],
  response: ["coding.failure.response", "coding.failure.response.hint"],
  refused: ["coding.failure.refused", "coding.failure.refused.hint"],
  truncated: ["coding.failure.truncated", "coding.failure.truncated.hint"],
  guardrail: ["coding.failure.guardrail", "coding.failure.guardrail.hint"],
  "guardrail-error": ["coding.failure.guardrail-error", "coding.failure.guardrail-error.hint"],
  protected: ["coding.failure.protected", "coding.failure.protected.hint"],
  storage: ["coding.failure.storage", "coding.failure.storage.hint"],
  memory: ["coding.failure.memory", "coding.failure.memory.hint"],
  "compaction-cancelled": ["coding.failure.compaction-cancelled", "coding.failure.compaction-cancelled.hint"],
  unconfirmed: ["coding.failure.unconfirmed", "coding.failure.unconfirmed.hint"],
  question: ["coding.failure.question", "coding.failure.question.hint"],
  suggestion: ["coding.failure.suggestion", "coding.failure.suggestion.hint"],
  supplement: ["coding.failure.supplement", "coding.failure.supplement.hint"],
  interrupted: ["coding.failure.interrupted", "coding.failure.interrupted.hint"],
} as const;
type FailureKind = keyof typeof FAILURE_KEYS;
// Why the provider failed a model call is the platform's reading (`model_failure`, the same for a single call); Coding only says it.
const MODEL_FAILURE: Readonly<Record<ModelProviderCheckReason, FailureKind>> = {
  key_rejected: "denied", permission_denied: "permission", quota_exhausted: "quota", rate_limited: "rate-limit",
  request_refused: "provider", provider_failed: "server", unreachable: "network", keyless_remote: "provider", timed_out: "timeout",
  response_invalid: "response", context_overflow: "context", content_refused: "refused", output_truncated: "truncated", check_failed: "provider",
};
// Runtime codes that are not the provider's and say more than `stop_category` does.
const SPECIFIC_ERROR_CODE: Readonly<Record<string, FailureKind>> = {
  EFFECT_NOT_AUTHORIZED: "not-authorized",
  RESOURCE_CAPACITY_FULL: "room",
  RESOURCE_LIMIT_EXCEEDED: "too-large",
  CONTEXT_COMPACTION_INVALID: "compaction",
};
// Every end that is not a plain stop or cancel has its words (those two only restate the round's title).
const STOP_CATEGORY_FAILURE: Readonly<Record<Exclude<AgentStopCategory, "stopped" | "cancelled">, FailureKind>> = {
  "model-idle": "quiet",
  "time-limit": "timeout",
  "compaction-failed": "compaction",
  "compaction-cancelled": "compaction-cancelled",
  "room-full": "room",
  "turn-limit": "turns",
  budget: "budget",
  "model-error": "provider",
  "model-failed": "provider",
  "memory-permission": "memory",
  interrupted: "interrupted",
  guardrail: "guardrail",
  "guardrail-error": "guardrail-error",
  "outcome-unknown": "unconfirmed",
  "path-protected": "protected",
  "storage-unavailable": "storage",
  "question-unreadable": "question",
  "suggestion-unreadable": "suggestion",
  "supplement-unavailable": "supplement",
};
/**
 * Explain a failed run or subagent strictly from its structured fields: the provider's reason, the runtime's code, the stop's
 * category (decisions 90 & 97); free-text stop reasons are never read.
 */
const failureKindOf = (input: FailureFacts): FailureKind | null => {
  if (input.model_failure) return MODEL_FAILURE[input.model_failure];
  const code = input.error_code;
  if (code) {
    if (SPECIFIC_ERROR_CODE[code]) return SPECIFIC_ERROR_CODE[code]!;
    if (code.startsWith("CREDENTIAL_")) return "credential";
    if (code.startsWith("CONTEXT_COMPACTION")) return "compaction";
  }
  const category = input.stop_category;
  return category && category !== "stopped" && category !== "cancelled" ? STOP_CATEGORY_FAILURE[category] : null;
};
export function explainCodingFailure(input: FailureFacts, readText: (key: string) => string) {
  const kind = failureKindOf(input);
  if (!kind) return null;
  return {
    titleKey: FAILURE_KEYS[kind][0],
    hintKey: FAILURE_KEYS[kind][1],
    title: readText(FAILURE_KEYS[kind][0]),
    hint: readText(FAILURE_KEYS[kind][1]),
  };
}
