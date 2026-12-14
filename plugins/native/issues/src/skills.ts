import { methodBody } from "./native-markdown.js";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/**
 * How the Assistant records and manages a person's Issues in a conversation, and how any Issue is named (ISSUE-52, ISSUE-53).
 * Only Issue's own rules are here; the page names its captures itself, following `issues-naming`, and never asks the
 * Assistant. The recording method carries the naming text after its own: built-in methods start off and the person opens
 * them one by one, so it must not depend on the second one being open. Which tool reaches an action, and what happens when
 * one is refused, is the gateway's to say.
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
  body: `${methodBody("issues-capture")}\n${methodBody("issues-naming")}`,
}, {
  skill_id: "issues-naming", name: "Name and classify a personal issue",
  summary: "Writes a title and picks a type for a recorded problem from the person's own words and screenshots, or asks one question when there is not enough to go on.",
  tools: [],
  description: "Use it to give a recorded problem a title and a type: what counts as enough to record, how the title reads and which type applies. The recording method already carries these rules.",
  when_to_use: "A problem in the person's own words or screenshots needs a title or a type.",
  when_not_to_use: "Recording, viewing, editing or deleting an issue: use Record and manage personal issues, which already carries these rules.",
  applies_to: "assistant",
  body: methodBody("issues-naming"),
}];
