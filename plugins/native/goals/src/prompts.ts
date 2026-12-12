import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Goals tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const goalsPrompts: readonly PromptDeclaration[] = [
  // Steps proposed for the selected passage, for the person to confirm.
  { prompt_id: "goals.fragment.split", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "goals.actions.fragment-split.title" }, purpose: { key: "goals.agent-prompt.goals-fragment-split.purpose" },
    used_by: [{ key: "goals.actions.fragment-split.title" }] },
];
