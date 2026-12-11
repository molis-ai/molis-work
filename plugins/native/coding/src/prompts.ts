import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Coding tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const codingPrompts: readonly PromptDeclaration[] = [
  // The product's own constraints, shared by every role. Its own layer so a role's wording cannot quietly replace it.
  { prompt_id: "coding-base", kind: "agent", class: "editable", reply_language: "follow", layer: "base",
    title: { key: "coding.agent-prompt.coding-base.title" } },
  { prompt_id: "coding-planner", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-planner.title" } },
  { prompt_id: "coding-reader", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-reader.title" } },
  { prompt_id: "coding-writer", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-writer.title" } },
  { prompt_id: "coding-reviewer", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-reviewer.title" } },
  { prompt_id: "coding-builder", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-builder.title" } },
  // Only for a role that holds the background command tools; the builder prompt is shared with a child that does not.
  { prompt_id: "coding-background", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-background.title" } },
  { prompt_id: "coding-coordinator", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-coordinator.title" } },
  { prompt_id: "coding-writers", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-writers.title" } },
  { prompt_id: "coding-compaction", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-compaction.title" }, purpose: { key: "coding.agent-prompt.coding-compaction.purpose" } },
  { prompt_id: "coding-ending-review", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-ending-review.title" }, purpose: { key: "coding.agent-prompt.coding-ending-review.purpose" } },
  { prompt_id: "coding.commit-draft", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-commit-draft.title" }, purpose: { key: "coding.agent-prompt.coding-commit-draft.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-commit-draft.used-by-1" }] },
  // Follows the language of the conversation it summarizes.
  { prompt_id: "coding.history-summary", kind: "instruction", class: "editable", reply_language: "none",
    title: { key: "coding.agent-prompt.coding-history-summary.title" }, purpose: { key: "coding.agent-prompt.coding-history-summary.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-history-summary.used-by-1" }] },
  // A name for a conversation, written by the model: the person's first request stays whole and is never cut into a title (decision 91).
  { prompt_id: "coding.session-title", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-session-title.title" }, purpose: { key: "coding.agent-prompt.coding-session-title.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-session-title.used-by-1" }] },
  { prompt_id: "coding.auto-skill-catalog", kind: "instruction", class: "editable", reply_language: "none",
    title: { key: "coding.agent-prompt.coding-auto-skill-catalog.title" }, purpose: { key: "coding.agent-prompt.coding-auto-skill-catalog.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-auto-skill-catalog.used-by-1" }] },
];
