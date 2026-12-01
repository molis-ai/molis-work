import { readFileSync } from "node:fs";
import { readLocalizedMarkdown } from "@molis-ai/molis-work-plugin-sdk";
import type { LocalizedAgentBody } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/**
 * How a round uses the task board: one English text the Agent Host owns (prompt governance G-3), written once and given to every round
 * that works on a board, a sub-task's included (`prologue-run.ts`, `prologue-child-setup.ts`). The board tools' own descriptions say
 * what each tool does and refuses; this says when to use them. It is internal: not registered for settings, not shown or exported there
 * (slimming spec §5.9 item 3, decision 74), so the rules and the tools' semantics move together in code.
 */
export const TASKBOARD_PROMPT: LocalizedAgentBody =
  readLocalizedMarkdown(new URL("../prompts/", import.meta.url), "taskboard", [], file => readFileSync(file, "utf8"));
