import { methodBody } from "./native-markdown.js";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/** Risk's one method: when to record or only cite a risk, how to schedule a review, and what a review round does. Risk calls no model itself. */
export const riskMethods: readonly PluginMethodDefinition[] = [{
  skill_id: "risk-review", name: "Record and review risks",
  summary: "Record, cite or review a risk. Change only what the person explicitly requested. Scheduled reviews are read-only and can suggest changes.",
  tools: ["find-capabilities", "read-capability", "change-capability", "ask-user"],
  description: "Record, cite or review a risk. Change only what the person explicitly requested. Scheduled reviews are read-only and can suggest changes.",
  when_to_use: "Use for a new concern to track, an update, a scheduled review or a request to assess a recorded risk.",
  when_not_to_use: "Use a goal concern for an issue that needs no separate tracking, or a to-do for a concrete action.",
  applies_to: "assistant",
  body: methodBody("risk-review"),
}];
