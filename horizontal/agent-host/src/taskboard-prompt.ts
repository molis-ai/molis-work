import { readFileSync } from "node:fs";
import { readLocalizedMarkdown } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentPromptRegistration } from "@molis-ai/molis-work-contracts/services/agent-definitions";

/**
 * How a round uses the task board: one English text the Agent Host owns (prompt governance G-3), written once and given to every round
 * that works on a board, a sub-task's included (`prologue-run.ts`, `prologue-child-setup.ts`). The board tools' own descriptions say
 * what each tool does and refuses; this says when to use them. Registered and `protected` (not edited in settings): the rules and the
 * tools' semantics move together. Whether settings show protected prompts is decided once for all of them (U line).
 */
export const TASKBOARD_PROMPT_OWNER = "system:agent-host";

export const TASKBOARD_PROMPT: AgentPromptRegistration = {
  prompt_id: "taskboard", version: 2, kind: "agent", layer: "base", override_policy: "protected",
  title: "任务板的用法", purpose: "告诉在任务板上干活的每一轮（含子任务）什么时候报告、什么时候分派、怎样等待，以及子任务的自述为什么不算证据",
  used_by: [
    { key: "workbench.agent-agent-host-prompt.taskboard.used-by-1", fallback: "Coding" },
    { key: "workbench.agent-agent-host-prompt.taskboard.used-by-2", fallback: "个人助理" },
    { key: "workbench.agent-agent-host-prompt.taskboard.used-by-3", fallback: "子任务" },
  ],
  ...readLocalizedMarkdown(new URL("../prompts/", import.meta.url), "taskboard", [], file => readFileSync(file, "utf8")),
};
