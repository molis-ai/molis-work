import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { PromptDeclaration } from "@molis-ai/molis-work-plugin-sdk";

/** One method, so that registering and withdrawing methods is part of the lifecycle the probe walks. */
export const probeMethods: readonly PluginMethodDefinition[] = [{
  skill_id: "probe-notes",
  name: "Read probe notes",
  summary: "For testing: find the probe notes action and read the current notes.",
  tools: ["find-capabilities", "read-capability"],
  description: "For testing: use when the person asks to view notes stored by the probe plugin.",
  applies_to: "assistant",
  body: "Find `probe.notes.list`, read the current project's probe notes, and report them verbatim to the person.",
}];

export const probePrompt: PromptDeclaration = { prompt_id: "read-notes", kind: "agent", class: "editable", reply_language: "follow", title: { key: "probe.prompt.read-notes" } };
export const probePromptBodies = { [probePrompt.prompt_id]: "Read the project's notes and preserve the author's wording." };
