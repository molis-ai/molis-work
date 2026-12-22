/** R8 product presets (hardcoding remediation §9 Q1). The person's budget starts at the previous operating values. */
export const DEFAULT_ASSISTANT_BUDGETS = {
  roundTurns: 60,
  childTurns: 20,
  planBaseTurns: 8,
  planTurnsPerStep: 3,
  activeDelegations: 999,
  followUps: 2,
  autoRounds: 8,
  materialsPerSend: 20,
  materialChars: 60_000,
  materialCharsPerSend: 100_000,
  backgroundPerSession: 4,
  // OpenAI-style endpoints refuse a request with more than 128 tools; below that every tool goes out with its schema.
  eagerToolSchemas: 128,
  // A tool's output shows this much in context; the rest stays whole in a resource the model reads on demand (as Claude Code, OpenCode, Gemini CLI do).
  observationLines: 2000,
  // The person's "30,000-50,000 characters or 2,000 lines" (2026-12-14): 64 KiB already holds 50,000 ASCII characters, so only the
  // line count grows; going lower would cut what a person's long answer or a plugin's result sends whole today.
  observationBytes: 64 * 1024,
  imagesPerResponse: 4,
  untrustedChars: 20_000,
  instructionChars: 64_000,
};

export type AssistantBudgets = typeof DEFAULT_ASSISTANT_BUDGETS;
export const ASSISTANT_BUDGET_SETTING = "assistant.budgets";
export const assistantBudgetFields = Object.keys(DEFAULT_ASSISTANT_BUDGETS) as (keyof AssistantBudgets)[];

export function budgetMinimum(field: keyof AssistantBudgets): number {
  return field === "followUps" || field === "autoRounds" || field === "activeDelegations" || field === "planTurnsPerStep" ? 0 : 1;
}

export const assistantBudgetSchema = {
  type: "object", additionalProperties: false, required: assistantBudgetFields,
  properties: Object.fromEntries(assistantBudgetFields.map(field => [field, { type: "integer" as const, minimum: budgetMinimum(field), maximum: Number.MAX_SAFE_INTEGER }])),
} as const;

export function isAssistantBudget(value: unknown): value is AssistantBudgets {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== assistantBudgetFields.length) return false;
  return assistantBudgetFields.every(field => {
    const number = (value as Record<string, unknown>)[field];
    return typeof number === "number" && Number.isSafeInteger(number) && number >= budgetMinimum(field);
  });
}
