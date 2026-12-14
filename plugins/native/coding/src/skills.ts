import { methodBody } from "./native-markdown.js";
import type { AgentSkillDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/** Authored product methods; Skills are versionless and always use the latest copy. */
export const codingSkills: readonly AgentSkillDefinition[] = [
  { skill_id: "coding-review-change", name: "Review changes", summary: "Find problems against the actual code and requirements, separating confirmed risks from items still to verify.", tools: ["read-file", "search"],
    body: methodBody("coding-review-change") },
  { skill_id: "coding-diagnose-fix", name: "Find and fix a problem", summary: "Find a reproducible cause first, then make the smallest fix and check both failure and recovery.", tools: ["read-file", "search", "edit-file", "run-command"],
    body: methodBody("coding-diagnose-fix") },
  { skill_id: "coding-implement-change", name: "Implement a requirement", summary: "Connect the whole user path along the existing structure, checking the differences and when it is done.", tools: ["read-file", "search", "write", "edit-file", "run-command"],
    body: methodBody("coding-implement-change") },
  { skill_id: "coding-git-delivery", name: "Prepare delivery", summary: "Check the branch, changes and evidence from checks, and prepare the commit and delivery within the access already granted.", tools: ["read-file", "run-command"],
    body: methodBody("coding-git-delivery") },
];
