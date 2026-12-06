import type { AgentReasoningEffort, AgentRunBudget } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ModelThinking } from "@molis-ai/molis-work-contracts/modules/model-providers";

/** Output limit per model call while thinking is on (the user's choice); only a ceiling, usage is what the model spends. */
const THINKING_OUTPUT_TOKENS = 32_768;
/** Room for the answer above a thinking budget: the SDK's own default output limit. */
const ANSWER_TOKENS = 4_096;

/**
 * One set of call parameters for a round. Thinking is absent when off, so the request carries no thinking field at
 * all. On, thinking and the answer share one output limit, and the SDK's default (4096) is spent on thinking before a
 * plan or file is written: the raised ceiling replaces that default only. A budget the round was given always wins. The
 * reasoning effort the round was frozen with goes out on every model call of it (the SDK's two protocols translate it).
 */
export function runModelParams(model: { readonly thinking?: ModelThinking }, budget: AgentRunBudget | null | undefined, effort?: AgentReasoningEffort):
  { thinking?: "adaptive" | { type: "enabled"; budgetTokens: number }; maxOutputTokens?: number; reasoningEffort?: AgentReasoningEffort } {
  const output = budget?.max_output_tokens, thinking = model.thinking;
  // A budget the person set (BLIND-19) keeps the answer's room above it: the ceiling is the budget plus that room when it is larger.
  const ceiling = typeof thinking === "object" ? Math.max(THINKING_OUTPUT_TOKENS, thinking.budget_tokens + ANSWER_TOKENS) : THINKING_OUTPUT_TOKENS;
  return {
    ...(thinking === undefined ? {} : { thinking: typeof thinking === "object" ? { type: "enabled", budgetTokens: thinking.budget_tokens } : thinking }),
    ...(effort ? { reasoningEffort: effort } : {}),
    ...(output !== undefined ? { maxOutputTokens: output } : thinking ? { maxOutputTokens: ceiling } : {}),
  };
}
