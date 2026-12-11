import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Form tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const formPrompts: readonly PromptDeclaration[] = [
  // Several questions drafted from the person's request, or first the few things it needs to know (specs/ai-interaction-experience S1). The reply's shape
  // is the call's schema (`FORM_DRAFT_REPLY_SCHEMA`), not words here; the request and any answers are the data.
  { prompt_id: "form.draft-questions", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "form.agent-prompt.form-draft-questions.title" }, purpose: { key: "form.agent-prompt.form-draft-questions.purpose" },
    used_by: [{ key: "form.agent-prompt.form-draft-questions.used-by-1" }] },
  // The questions and the description of a form drafted from what a workflow hands over, whole and as it was written.
  { prompt_id: "form.receive-questions", kind: "instruction", class: "editable", reply_language: "none",
    title: { key: "form.agent-prompt.form-receive-questions.title" }, purpose: { key: "form.agent-prompt.form-receive-questions.purpose" },
    used_by: [{ key: "form.cap.content-receive.title" }] },
];
