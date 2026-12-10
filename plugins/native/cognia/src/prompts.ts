import readNativeMarkdown from "./native-markdown.js";
import { defineInstructionPrompt, type InstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

const promptBody = (id: string) => readNativeMarkdown("prompts", id, ["en"]);


/** A knowledge answer or synthesis from fixed material versions: the task, then the materials fenced under the fixed notice. */
export const COGNIA_ANSWER = defineInstructionPrompt({
  owner_id: "1057ecf4-58a6-4c70-9d49-8f55c16483f6", prompt_id: "cognia.answer", version: 3, title: "知识整理与问答",
  purpose: "只依据选中的固定版本资料整理或回答，并用 [S1] 这样的标记引用来源", used_by: [
    { key: "cognia.agent-prompt.cognia-answer.used-by-1", fallback: "Cognia 整理" },
    { key: "cognia.agent-prompt.cognia-answer.used-by-2", fallback: "Cognia 问答" },
  ],
  ...promptBody("cognia.answer"),
});
/** A question's materials, chosen by the model from the catalog (decision 90: relevance is the model's judgment, not a word list). */
export const COGNIA_PICK = defineInstructionPrompt({
  owner_id: "1057ecf4-58a6-4c70-9d49-8f55c16483f6", prompt_id: "cognia.pick", version: 2, title: "为问题挑选资料",
  purpose: "按问题从资料目录里挑出回答要用的资料", used_by: [
    { key: "cognia.agent-prompt.cognia-pick.used-by-1", fallback: "Cognia 问答" },
  ],
  ...promptBody("cognia.pick"),
});
/** Cognia's evidence role keeps the same editable identity and text when moving from the Host. */
export const COGNIA_EVIDENCE = defineInstructionPrompt({
  owner_id: "1057ecf4-58a6-4c70-9d49-8f55c16483f6", prompt_id: "cognia-evidence", version: 2, title: "知识助手角色",
  purpose: "Cognia 整理与问答运行时的角色说明", used_by: [
    { key: "cognia.agent-prompt.cognia-evidence.used-by-1", fallback: "Cognia 整理" },
    { key: "cognia.agent-prompt.cognia-evidence.used-by-2", fallback: "Cognia 问答" },
  ],
  ...promptBody("cognia-evidence"),
});
export const COGNIA_INSTRUCTIONS: readonly InstructionPrompt[] = [COGNIA_ANSWER, COGNIA_PICK, COGNIA_EVIDENCE];
