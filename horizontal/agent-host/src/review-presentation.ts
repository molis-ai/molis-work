import type { AgentReviewWords, AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { OwnedTextRef, TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";

export function reviewText(key: `workbench.assistant-review.${string}`, args?: TextArgs): OwnedTextRef {
  return { owner: "workbench", key, ...(args ? { args: textArgs(args) } : {}) };
}

const FIELD_KEYS = {
  site: "workbench.assistant-review.field.site",
  app: "workbench.assistant-review.field.app",
  action: "workbench.assistant-review.field.action",
  detail: "workbench.assistant-review.field.detail",
  warning: "workbench.assistant-review.field.warning",
  content: "workbench.assistant-review.field.content",
  effect: "workbench.assistant-review.field.effect",
  "exact-arguments": "workbench.assistant-review.field.exact-arguments",
  capability: "workbench.assistant-review.field.capability",
  provider: "workbench.assistant-review.field.provider",
  arguments: "workbench.assistant-review.field.arguments",
} as const;

type FieldBody = Pick<AgentToolReviewField, "format" | "subject">
  & ({ value: string; value_text?: AgentReviewWords } | { value?: never; value_text: AgentReviewWords });

/** A field labelled with the platform's word for what it is. */
export function reviewField(key: keyof typeof FIELD_KEYS, body: FieldBody): AgentToolReviewField {
  return { key, label_text: [reviewText(FIELD_KEYS[key])], ...body };
}
