import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { ISSUES_PLUGIN_ID } from "./actions.js";

/** Everything Issues tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const issuesPrompts: readonly PromptDeclaration[] = [
  // Names one capture or one edit of a saved record: a title and a type, or the one question to ask instead (ISSUE-50, ISSUE-51). Both are
  // generated words, so they follow the person's interface language. The rules are the `issues-naming` method's; the body says only what
  // this one call's data means.
  { prompt_id: "issues.name", kind: "instruction", class: "editable", reply_language: "follow",
    skills: [{ source: { kind: "plugin", plugin_id: ISSUES_PLUGIN_ID }, skill_id: "issues-naming" }],
    title: { key: "issues.agent-prompt.issues-name.title" }, purpose: { key: "issues.agent-prompt.issues-name.purpose" },
    used_by: [{ key: "issues.agent-prompt.issues-name.used-by-1" }, { key: "issues.agent-prompt.issues-name.used-by-2" }] },
];
