import { readFileSync } from "node:fs";
import { definePlatformPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/**
 * How a round uses the task board: one English text the Agent Host owns (prompt governance G-3), written once and given to every round
 * that works on a board, a sub-task's included (`prologue-run.ts`, `prologue-child-setup.ts`). The board tools' own descriptions say
 * what each tool does and refuses; this says when to use them. It is `internal`: the rules and the tools' semantics move together, so it
 * is registered but neither shown in settings nor edited.
 */
export const TASKBOARD_PROMPT_OWNER = "system:agent-host";

export const TASKBOARD_PROMPT = definePlatformPrompt({
  owner_id: TASKBOARD_PROMPT_OWNER, prompt_id: "taskboard", kind: "agent", class: "internal", reply_language: "none", layer: "base",
  title: { key: "workbench.agent-agent-host-prompt.taskboard.title" }, purpose: { key: "workbench.agent-agent-host-prompt.taskboard.purpose" },
  body: readFileSync(new URL("../prompts/taskboard.md", import.meta.url), "utf8").trimEnd(),
});
