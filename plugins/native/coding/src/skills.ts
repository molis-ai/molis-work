import { methodBody } from "./native-markdown.js";
import type { AgentSkillDefinition, PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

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

/**
 * Methods Coding offers through its Manifest's `methods`, for the roles that carry them (`AgentRoleDeclaration.skills`): the builder reads
 * how to run and wait on background commands when its task needs one, instead of carrying it in every round's prompt.
 */
export const codingMethods: readonly PluginMethodDefinition[] = [
  { skill_id: "background-commands", name: "Background commands and checkers",
    summary: "Run long commands in the background and wait on them, or on an outside result, without model calls.",
    description: "Start a long test run, build or service in the background, wait for it without polling, and wait on a result file or a query's state with a checker. Use it when a command or an outside result takes long enough to end the round.",
    when_to_use: "A test run, build or service takes long, or the step depends on a file or state another program produces.",
    when_not_to_use: "A command that finishes quickly; waiting on a person's decision or a subjective judgement.",
    applies_to: "coding", tools: [], body: methodBody("background-commands") },
  { skill_id: "commit-messages", name: "Commit messages",
    summary: "Write a Git commit message: a concise title and bullets on what changed and why.",
    description: "Use when writing or reviewing a Git commit message for a set of changes, so the title says what the change does and the bullets say what changed and why.",
    when_to_use: "A commit message is to be written or reviewed.",
    when_not_to_use: "Deciding whether to commit, push or merge (use Prepare delivery).",
    applies_to: "coding", tools: [], body: methodBody("commit-messages") },
];
