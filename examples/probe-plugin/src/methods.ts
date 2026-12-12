import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/** One method, so that registering and withdrawing methods is part of the lifecycle the probe walks. */
export const probeMethods: readonly PluginMethodDefinition[] = [{
  skill_id: "probe-notes", name: "读探针的笔记", summary: "只为测试：先找到探针的笔记动作，再读出当前的笔记。",
  tools: ["find-capabilities", "read-capability"], description: "只为测试：用户要看探针插件记下的笔记时使用。", applies_to: "assistant",
  body: "找到 probe.notes.list，读出当前项目的探针笔记，原样告诉用户。",
}];

export const probePrompt: PromptDeclaration = { prompt_id: "read-notes", kind: "agent", class: "editable", reply_language: "follow", title: { key: "probe.prompt.read-notes" } };
export const probePromptBodies = { [probePrompt.prompt_id]: "Read the project's notes and preserve the author's wording." };
