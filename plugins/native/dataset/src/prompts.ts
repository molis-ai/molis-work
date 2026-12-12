import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Dataset tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const datasetPrompts: readonly PromptDeclaration[] = [
  // A column name proposed from the person's request. The request is the data.
  { prompt_id: "dataset.name-column", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "dataset.agent-prompt.dataset-name-column.title" }, purpose: { key: "dataset.agent-prompt.dataset-name-column.purpose" },
    used_by: [{ key: "dataset.agent-prompt.dataset-name-column.used-by-1" }] },
];
