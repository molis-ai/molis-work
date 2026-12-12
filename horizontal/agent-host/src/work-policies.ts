import { readFileSync } from "node:fs";
import { definePlatformPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Shared by the work agents that opt in. Each edit has its own key and revision and grants no tools. */
export const WORK_POLICIES = ([
  ["work.advice", "workbench.agent-agent-host-prompt.work.advice.title", "workbench.agent-agent-host-prompt.work.advice.purpose"],
  ["work.intent", "workbench.agent-agent-host-prompt.work.intent.title", "workbench.agent-agent-host-prompt.work.intent.purpose"],
  ["work.delivery", "workbench.agent-agent-host-prompt.work.delivery.title", "workbench.agent-agent-host-prompt.work.delivery.purpose"],
  ["work.design", "workbench.agent-agent-host-prompt.work.design.title", "workbench.agent-agent-host-prompt.work.design.purpose"],
  ["work.continuity", "workbench.agent-agent-host-prompt.work.continuity.title", "workbench.agent-agent-host-prompt.work.continuity.purpose"],
] as const).map(([prompt_id, title, purpose]) => {
  return definePlatformPrompt({
    owner_id: "system:agent-host", prompt_id, kind: "agent", class: "editable", layer: "base", reply_language: "none",
    title: { key: title }, purpose: { key: purpose }, used_by: [{ key: "workbench.agent-agent-host-prompt.work.used-by" }],
    body: readFileSync(new URL(`../prompts/${prompt_id}.md`, import.meta.url), "utf8").trimEnd(),
  });
});
