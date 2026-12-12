import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Everything Lingguang tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const lingguangPrompts: readonly PromptDeclaration[] = [
  // A conversation around the sparks the person picked. The sparks, the history and their message are the data.
  { prompt_id: "lingguang.conversation", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "lingguang.agent-prompt.lingguang-conversation.title" }, purpose: { key: "lingguang.agent-prompt.lingguang-conversation.purpose" },
    used_by: [{ key: "lingguang.agent-prompt.lingguang-conversation.used-by-1" }] },
];
