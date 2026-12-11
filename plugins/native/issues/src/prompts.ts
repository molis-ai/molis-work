import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Issues tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const issuesPrompts: readonly PromptDeclaration[] = [
  // Names one capture or one edit of a saved record: a title and a type, or the one question to ask instead (ISSUE-50, ISSUE-51). The title is in the
  // description's language, so no reply language is added.
  { prompt_id: "issues.name", kind: "instruction", class: "editable", reply_language: "none",
    title: { key: "issues.agent-prompt.issues-name.title" }, purpose: { key: "issues.agent-prompt.issues-name.purpose" },
    used_by: [{ key: "issues.agent-prompt.issues-name.used-by-1" }, { key: "issues.agent-prompt.issues-name.used-by-2" }] },
];
