import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { ISSUES_PLUGIN_ID } from "./actions.js";

/** Everything Issues tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const issuesPrompts: readonly PromptDeclaration[] = [
  // Names one capture or one edit of a saved record: a title and a type, or the one question to ask instead (ISSUE-50, ISSUE-51). The evidence,
  // title and type rules are the capture method's, so the Assistant's recording and this call name issues the same way. The question is in the
  // person's language; the title stays in the description's, as the body says.
  { prompt_id: "issues.name", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "issues.agent-prompt.issues-name.title" }, purpose: { key: "issues.agent-prompt.issues-name.purpose" },
    used_by: [{ key: "issues.agent-prompt.issues-name.used-by-1" }, { key: "issues.agent-prompt.issues-name.used-by-2" }],
    skills: [{ source: { kind: "plugin", plugin_id: ISSUES_PLUGIN_ID }, skill_id: "issues-capture" }] },
];
