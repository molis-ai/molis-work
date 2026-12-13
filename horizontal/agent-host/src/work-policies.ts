import { readFileSync } from "node:fs";
import { definePlatformPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Shared by the work agents that opt in. Each edit has its own key and revision and grants no tools. */
export const WORK_POLICIES = ([
  { prompt_id: "work.advice", title: { key: "workbench.agent-agent-host-prompt.work.advice.title" }, purpose: { key: "workbench.agent-agent-host-prompt.work.advice.purpose" } },
  { prompt_id: "work.intent", title: { key: "workbench.agent-agent-host-prompt.work.intent.title" }, purpose: { key: "workbench.agent-agent-host-prompt.work.intent.purpose" } },
  { prompt_id: "work.delivery", title: { key: "workbench.agent-agent-host-prompt.work.delivery.title" }, purpose: { key: "workbench.agent-agent-host-prompt.work.delivery.purpose" } },
  { prompt_id: "work.design", title: { key: "workbench.agent-agent-host-prompt.work.design.title" }, purpose: { key: "workbench.agent-agent-host-prompt.work.design.purpose" } },
  { prompt_id: "work.continuity", title: { key: "workbench.agent-agent-host-prompt.work.continuity.title" }, purpose: { key: "workbench.agent-agent-host-prompt.work.continuity.purpose" } },
] as const).map(({ prompt_id, title, purpose }) => {
  return definePlatformPrompt({
    owner_id: "system:agent-host", prompt_id, kind: "agent", class: "editable", layer: "base", reply_language: "none",
    title, purpose, used_by: [{ key: "workbench.agent-agent-host-prompt.work.used-by" }],
    body: readFileSync(new URL(`../prompts/${prompt_id}.md`, import.meta.url), "utf8").trimEnd(),
  });
});
