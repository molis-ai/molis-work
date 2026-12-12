import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";

/** What the person chose for one held file: its staged digest, how it may be sent, and whether the round organizes again at once. */
export const secretDecision = {
  type: "object",
  required: ["key", "decision"],
  properties: {
    key: { type: "string", minLength: 1, maxLength: 500 },
    decision: { enum: ["strip", "raw", "exclude"] },
    reorganize: { type: "boolean" },
  },
} as const;
export type SecretDecision = InferActionInput<typeof secretDecision>;
