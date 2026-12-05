import readNativeMarkdown from "./native-markdown.js";
import { defineInstructionPrompt, type InstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

const promptBody = (id: string) => readNativeMarkdown("prompts", id, ["en"]);


/** A conversation around the sparks the person picked. The sparks, the history and their message are the data. */
export const LINGGUANG_CONVERSATION = defineInstructionPrompt({
  owner_id: "1664eed4-14e6-4a1d-816d-0583cff24bab", prompt_id: "lingguang.conversation", version: 2, title: "围绕灵光对话",
  purpose: "联系选中的灵光与对话历史，给出具体、可推进的回应", used_by: [{ key: "lingguang.agent-prompt.lingguang-conversation.used-by-1", fallback: "灵光对话" }],
  ...promptBody("lingguang.conversation"),
});
export const LINGGUANG_INSTRUCTIONS: readonly InstructionPrompt[] = [LINGGUANG_CONVERSATION];
