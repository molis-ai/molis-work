import type { AgentReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";

/** The same words a review document carries. */
export type AssistantReviewWords = AgentReviewWords;
export interface FormattedReviewField { readonly label: AssistantReviewWords; readonly value: string; readonly format: "sh" | "diff" | "json" | "exact" }
export type AssistantReviewField =
  | { readonly label: AssistantReviewWords; readonly value: AssistantReviewWords; readonly format?: undefined }
  | FormattedReviewField;
export interface AssistantReviewDisplay { readonly summary: AssistantReviewWords; readonly fields: readonly AssistantReviewField[] }
