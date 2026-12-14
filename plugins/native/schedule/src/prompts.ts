import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Schedule tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const schedulePrompts: readonly PromptDeclaration[] = [
  { prompt_id: "schedule-base", kind: "agent", class: "editable", reply_language: "follow", layer: "base",
    title: { key: "schedule.agent-prompt.schedule-base.title" } },
  { prompt_id: "schedule-reader", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "schedule.agent-prompt.schedule-reader.title" } },
];
