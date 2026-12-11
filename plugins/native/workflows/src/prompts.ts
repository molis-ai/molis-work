import readNativeMarkdown from "./native-markdown.js";
import { defineInstructionPrompt, type InstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

const promptBody = (id: string) => readNativeMarkdown("prompts", id, ["en"]);


/** One AI handoff between two steps of a workflow. The steps, this link's requirements and the handed content are the data. */
export const WORKFLOWS_AI_HANDOFF = defineInstructionPrompt({
  owner_id: "738c293f-f4f6-4752-9526-2580d65c2ae4", prompt_id: "workflows.ai-handoff", version: 4, title: "AI 交接",
  purpose: "把上一步的结果按这段交接的要求整理成下一步能接着用的内容", used_by: [{ key: "workflows.agent-prompt.workflows-ai-handoff.used-by-1", fallback: "工作流程 · AI 交接" }],
  ...promptBody("workflows.ai-handoff"),
});
export const WORKFLOWS_INSTRUCTIONS: readonly InstructionPrompt[] = [WORKFLOWS_AI_HANDOFF];
