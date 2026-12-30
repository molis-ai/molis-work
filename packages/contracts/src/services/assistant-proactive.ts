import type { JsonSchema } from "../platform/json.js";

/**
 * Proactive help (117-5, decision 141): the Assistant looks a project over when the person opens it, reads only, and says at most a few things.
 * What the person chose about it. What it said and when it looked are the Assistant's own records.
 */
export interface AssistantProactive {
  readonly enabled: boolean;
  /** How many things it may say in one day, over every project together. */
  readonly daily_suggestions: number;
  /** Tokens it may use in one day, counting what is read at full price and what is written. None: no limit. */
  readonly daily_tokens: number | null;
  /** Whether a new suggestion speaks up above the composer once, or only waits in the list. */
  readonly speak_up: boolean;
}

export const ASSISTANT_PROACTIVE_SETTING = "assistant.proactive";
/** R8 product preset (decision 141): off until the person turns it on, three things a day, no limit on use. */
export const DEFAULT_ASSISTANT_PROACTIVE: AssistantProactive = { enabled: false, daily_suggestions: 3, daily_tokens: null, speak_up: true };

export const assistantProactiveSchema: JsonSchema = {
  type: "object", additionalProperties: false, required: ["enabled", "daily_suggestions", "daily_tokens", "speak_up"],
  properties: {
    enabled: { type: "boolean" },
    daily_suggestions: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    daily_tokens: { anyOf: [{ type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, { type: "null" }] },
    speak_up: { type: "boolean" },
  },
};

const counts = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

export function isAssistantProactive(value: unknown): value is AssistantProactive {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 4) return false;
  const { enabled, daily_suggestions, daily_tokens, speak_up } = value as Record<string, unknown>;
  return typeof enabled === "boolean" && typeof speak_up === "boolean" && counts(daily_suggestions) && (daily_tokens === null || counts(daily_tokens));
}

/** Why it does not look now, in the order it is asked. */
export const PROACTIVE_HOLDS = ["off", "no_skill", "paused", "held", "left_out", "looking", "looked", "said_enough", "used_enough", "use_unknown", "unchanged"] as const;
export type ProactiveHold = (typeof PROACTIVE_HOLDS)[number];
