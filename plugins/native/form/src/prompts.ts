import readNativeMarkdown from "./native-markdown.js";
import { defineInstructionPrompt, type InstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { FORM_PLUGIN_ID } from "./contract.js";

const promptBody = (id: string) => readNativeMarkdown("prompts", id, ["en"]);


/**
 * Several questions drafted from the person's request, or first the few things it needs to know (specs/ai-interaction-experience
 * S1). The reply's shape is the call's schema (`FORM_DRAFT_REPLY_SCHEMA`), not words here; the request and any answers are the data
 * (the form's own questions are not sent).
 */
export const FORM_DRAFT_QUESTIONS = defineInstructionPrompt({
  owner_id: "320281a5-951e-4d88-8059-982a0578e75e", prompt_id: "form.draft-questions", version: 3, title: "生成题目",
  purpose: "按用户的要求为问卷拟几道题；不清楚给谁填、要多少题或用来做什么时，先问几个选择题", used_by: [{ key: "form.agent-prompt.form-draft-questions.used-by-1", fallback: "Form 生成题目" }],
  ...promptBody("form.draft-questions"),
});
export const FORM_RECEIVE_QUESTIONS = defineInstructionPrompt({
  owner_id: FORM_PLUGIN_ID, prompt_id: "form.receive-questions", version: 1, title: "根据交接内容拟题",
  purpose: "根据工作流交接的原文拟定问卷题目与说明", used_by: [{ key: "form.cap.content-receive.title", fallback: "接收内容并拟题" }],
  ...promptBody("form.receive-questions"),
});
export const FORM_INSTRUCTIONS: readonly InstructionPrompt[] = [FORM_DRAFT_QUESTIONS, FORM_RECEIVE_QUESTIONS];
