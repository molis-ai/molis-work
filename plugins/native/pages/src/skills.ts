import { methodBody } from "./native-markdown.js";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/**
 * Methods Pages offers to other Agents (the Assistant, a Character) for business work. Each is declared in the
 * Manifest's `methods` with the same id, name, summary, tools, description, when_to_use, when_not_to_use and applies_to;
 * the Host registers the body from here. `applies_to` is "assistant": it works through the business tools Coding's roles lack.
 */
export const pagesSkills: readonly PluginMethodDefinition[] = [
  {
    skill_id: "meeting-notes",
    name: "Organize meeting notes",
    summary: "Use to turn raw meeting notes into actionable conclusions, tasks with owners and dates, and open questions, each grounded in the source. Create a document when requested.",
    tools: ["find-capabilities", "read-capability", "change-capability"],
    description: "Use to turn raw meeting notes into actionable conclusions, tasks with owners and dates, and open questions, each grounded in the source. Create a document when requested.",
    when_to_use: "Raw meeting notes, a transcript, or personal notes need to become conclusions, tasks, and open questions.",
    when_not_to_use: "Use the task organizer to add tasks directly to a list. Use this method only for meeting notes, never for general summaries.",
    applies_to: "assistant",
    body: methodBody("meeting-notes"),
  },
  {
    skill_id: "pages-writing",
    name: "Writing commands in a document",
    summary: "How to carry out each writing command on a passage: rewrite, translate, summarize, compare, merge, proofread, expand, reader, coach and counter.",
    tools: [],
    description: "Use when rewriting, translating, summarizing, comparing, merging, proofreading or commenting on a passage of a document, so each command does what its name says.",
    when_to_use: "A passage of a document is to be rewritten, translated, summarized, compared, merged, proofread, expanded or critiqued.",
    when_not_to_use: "Drafting a whole new document from materials; organizing meeting notes (use Organize meeting notes).",
    applies_to: "assistant",
    body: methodBody("pages-writing"),
  },
];
