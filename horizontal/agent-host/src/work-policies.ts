import { readFileSync } from "node:fs";
import { definePlatformPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Shared by the work agents that opt in. Each edit has its own key and revision and grants no tools. */
export const WORK_POLICIES = ["advice", "intent", "delivery", "design", "continuity"].map(name => {
  const prompt_id = `work.${name}`;
  const key = `workbench.agent-agent-host-prompt.${prompt_id}`;
  return definePlatformPrompt({
    owner_id: "system:agent-host", prompt_id, kind: "agent", class: "editable", layer: "base", reply_language: "none",
    title: { key: `${key}.title` }, purpose: { key: `${key}.purpose` }, used_by: [{ key: "workbench.agent-agent-host-prompt.work.used-by" }],
    body: readFileSync(new URL(`../prompts/${prompt_id}.md`, import.meta.url), "utf8").trimEnd(),
  });
});
