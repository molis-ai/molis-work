import { DEFAULT_CONTEXT_WINDOW_TOKENS, listBuiltInProtocols } from "@prologue/sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReasoningEffort, AgentRunBudget } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ModelThinking } from "@molis-ai/molis-work-contracts/modules/model-providers";

/** Output limit per model call while thinking is on (the user's choice); only a ceiling, usage is what the model spends. */
const THINKING_OUTPUT_TOKENS = 32_768;
/** Room for the answer above a thinking budget: the SDK's own default output limit. */
const ANSWER_TOKENS = 4_096;

/** Whether `@prologue/sdk`'s protocol adapter declares support for a given model knob (`thinking` or `reasoningEffort`). */
export function protocolSupportsKnob(protocol: string | undefined, knob: "thinking" | "reasoningEffort"): boolean {
  if (!protocol) return false;
  return listBuiltInProtocols().some(entry => entry.protocol === protocol && entry.supports.includes(knob));
}

/**
 * One set of call parameters for a round. Thinking is absent when off, so the request carries no thinking field at
 * all. On, thinking and the answer share one output limit, and the SDK's default (4096) is spent on thinking before a
 * plan or file is written: the raised ceiling replaces that default only. A budget the round was given wins first,
 * followed by the person's per-model `max_output_tokens` setting; otherwise `maxOutputTokens` is left unset so each
 * provider/protocol adapter uses its own default or the model's supported max.
 * Protocols that support native `thinking` receive it directly; protocols that express reasoning via `reasoningEffort`
 * (such as OpenAI-compatible reasoning models) degrade `thinking` cleanly to `reasoningEffort` (D-53).
 */
export function runModelParams(
  model: { readonly protocol?: string; readonly thinking?: ModelThinking; readonly max_output_tokens?: number },
  budget: AgentRunBudget | null | undefined,
  effort?: AgentReasoningEffort,
): { thinking?: "adaptive" | { type: "enabled"; budgetTokens: number }; maxOutputTokens?: number; reasoningEffort?: AgentReasoningEffort } {
  const output = budget?.max_output_tokens ?? model.max_output_tokens, thinking = model.thinking;
  // A budget the person set (BLIND-19) keeps the answer's room above it: the ceiling is the budget plus that room when it is larger.
  const ceiling = typeof thinking === "object" ? Math.max(THINKING_OUTPUT_TOKENS, thinking.budget_tokens + ANSWER_TOKENS) : THINKING_OUTPUT_TOKENS;
  const nativeThinking = thinking !== undefined && (!model.protocol || protocolSupportsKnob(model.protocol, "thinking"));
  // The Anthropic-compatible provider requires at least 1,024 thinking tokens and room for the answer.
  // Decline an impossible combination instead of silently increasing the caller's token budget.
  if (output !== undefined && nativeThinking && typeof thinking === "object" && output <= Math.max(1_024, thinking.budget_tokens)) {
    throw new ActionError("actions.input_invalid", "The output limit must leave room for an answer after the fixed thinking budget.");
  }
  const effectiveEffort = effort ?? (thinking !== undefined && !nativeThinking && protocolSupportsKnob(model.protocol, "reasoningEffort") ? "medium" : undefined);
  return {
    ...(nativeThinking ? { thinking: typeof thinking === "object" ? { type: "enabled", budgetTokens: thinking.budget_tokens } : thinking } : {}),
    ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
    ...(output !== undefined ? { maxOutputTokens: output } : thinking ? { maxOutputTokens: ceiling } : {}),
  };
}

/** Tokens one reply of a round may take: the limit its calls are sent with, or the SDK's default when none is. */
export function replyTokens(input: { protocol?: string; thinking?: ModelThinking; max_output_tokens?: number; budget?: AgentRunBudget | null }): number {
  return runModelParams({ protocol: input.protocol, thinking: input.thinking, max_output_tokens: input.max_output_tokens }, input.budget).maxOutputTokens ?? ANSWER_TOKENS;
}

/** Output room reserved when sizing compaction against a context window, capped at half the window so input stays positive. */
export function reservedOutputTokens(windowTokens: number, input: { protocol?: string; thinking?: ModelThinking; max_output_tokens?: number; budget?: AgentRunBudget | null } = {}): number {
  return Math.min(replyTokens(input), Math.floor(windowTokens / 2));
}

/**
 * Local headroom reserved for model output when deciding whether prompts/inputs move to on-demand paging.
 * Never sent on the wire as `max_output_tokens` (Ruling A2); capped at half the window and half the default window.
 */
export function defaultPagingOutputReserve(windowTokens: number): number {
  return Math.max(1, Math.min(Math.floor(windowTokens / 2), Math.floor(DEFAULT_CONTEXT_WINDOW_TOKENS / 2)));
}
