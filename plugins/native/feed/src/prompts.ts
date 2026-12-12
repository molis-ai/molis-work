import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Feed tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const feedPrompts: readonly PromptDeclaration[] = [
  // One confirmable proposal over this project's Feed and Inbox.
  { prompt_id: "feed.information-plan", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "feed.agent-prompt.feed-information-plan.title" }, purpose: { key: "feed.agent-prompt.feed-information-plan.purpose" },
    used_by: [{ key: "feed.agent-prompt.feed-information-plan.used-by-1" }] },
];
