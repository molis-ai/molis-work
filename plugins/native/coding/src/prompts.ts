import readNativeMarkdown from "./native-markdown.js";
import { defineInstructionPrompt, type InstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

const promptBody = (id: string) => readNativeMarkdown("prompts", id, ["en"]);


const OWNER = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";

export const CODING_COMMIT_DRAFT = defineInstructionPrompt({
  owner_id: OWNER, prompt_id: "coding.commit-draft", version: 3, title: "提交说明",
  purpose: "从已落盘改动起草供用户审阅和编辑的 Git 提交说明", used_by: [{ key: "coding.agent-prompt.coding-commit-draft.used-by-1", fallback: "Coding 提交说明" }],
  ...promptBody("coding.commit-draft"),
});

export const CODING_HISTORY_SUMMARY = defineInstructionPrompt({
  owner_id: OWNER, prompt_id: "coding.history-summary", version: 3, title: "接续摘要",
  purpose: "根据已有轮次记录整理供下一轮使用的摘要", used_by: [{ key: "coding.agent-prompt.coding-history-summary.used-by-1", fallback: "Coding 接续摘要" }],
  ...promptBody("coding.history-summary"),
});

/** A name for a conversation, written by the model: the person's first request stays whole and is never cut into a title (decision 91). */
export const CODING_SESSION_TITLE = defineInstructionPrompt({
  owner_id: OWNER, prompt_id: "coding.session-title", version: 2, title: "会话标题",
  purpose: "根据第一条请求给编码会话起一个可修改的标题，原话不动", used_by: [{ key: "coding.agent-prompt.coding-session-title.used-by-1", fallback: "Coding 会话标题" }],
  ...promptBody("coding.session-title"),
});

export const CODING_AUTO_SKILL_CATALOG = defineInstructionPrompt({
  owner_id: OWNER, prompt_id: "coding.auto-skill-catalog", version: 3, title: "可自动使用的技能说明",
  purpose: "向 Coding 轮次说明可自动选用的技能目录及读取边界", used_by: [{ key: "coding.agent-prompt.coding-auto-skill-catalog.used-by-1", fallback: "Coding 自动技能" }],
  ...promptBody("coding.auto-skill-catalog"),
});

export const CODING_INSTRUCTIONS: readonly InstructionPrompt[] = [CODING_COMMIT_DRAFT, CODING_HISTORY_SUMMARY, CODING_SESSION_TITLE, CODING_AUTO_SKILL_CATALOG];
