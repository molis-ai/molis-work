import readNativeMarkdown from "./native-markdown.js";
import { defineInstructionPrompt, type InstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

const promptBody = (id: string) => readNativeMarkdown("prompts", id, ["en"]);


/** A slide outline drafted from text the person pasted. The text is the data. */
export const PPT_DRAFT_OUTLINE = defineInstructionPrompt({
  owner_id: "a1be8c16-c50b-45ea-9235-3bc9a4df9e89", prompt_id: "ppt.draft-outline", version: 2, title: "整理大纲",
  purpose: "把用户给的一段文字整理成幻灯片大纲", used_by: [{ key: "ppt.agent-prompt.ppt-draft-outline.used-by-1", fallback: "PPT 从文字生成大纲" }],
  ...promptBody("ppt.draft-outline"),
});
export const PPT_INSTRUCTIONS: readonly InstructionPrompt[] = [PPT_DRAFT_OUTLINE];
