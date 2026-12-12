import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Ppt tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const pptPrompts: readonly PromptDeclaration[] = [
  // A slide outline drafted from text the person pasted. The text is the data.
  { prompt_id: "ppt.draft-outline", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "ppt.agent-prompt.ppt-draft-outline.title" }, purpose: { key: "ppt.agent-prompt.ppt-draft-outline.purpose" },
    used_by: [{ key: "ppt.agent-prompt.ppt-draft-outline.used-by-1" }] },
];
