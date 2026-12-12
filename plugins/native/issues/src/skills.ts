import { methodBody } from "./native-markdown.js";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/**
 * How the Assistant records and manages a person's Issues in a conversation. Only Issue's own rules are here, from the
 * same lines as the page's naming instruction (ISSUE-52, ISSUE-53); the page names its captures itself and never asks the
 * Assistant. Which tool reaches an action, and what happens when one is refused, is the gateway's to say.
 */
export const issuesSkills: readonly PluginMethodDefinition[] = [{
  skill_id: "issues-capture", name: "Record and manage personal issues",
  summary: "Use when the user asks to record, view, edit, or delete a personal issue. Record only issues the user raises without diagnosing causes or proposing fixes.",
  // `applies_to` is "assistant": it records through the business tools, which Coding's roles do not have.
  // Method tools are a declaration (contracts SKILL_TOOLS); the Assistant's gateway also offers change-reversible.
  tools: ["suggest-action", "ask-user", "find-capabilities", "read-capability", "change-capability"],
  description: "Use when the user asks to record, view, edit, or delete a personal issue. Record only issues the user raises without diagnosing causes or proposing fixes.",
  when_to_use: "The user explicitly wants to save an issue or view, edit, or delete a recorded personal issue.",
  when_not_to_use: "Don’t use for diagnosis, repairs, solution writing, an unrequested record, or shared team tickets.",
  applies_to: "assistant",
  body: methodBody("issues-capture"),
}];
