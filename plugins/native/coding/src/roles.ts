import { skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { plannerResultSchema } from "./active-steps.js";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { codingSkills } from "./skills.js";
import { assistantMethod } from "@molis-ai/molis-work-contracts/services/assistant";
import { CODING_PLUGIN_ID } from "./contract.js";

/** Every Coding role reads project materials the platform's way; the builder also runs and waits on background commands. */
const ROLE_SKILLS = [assistantMethod("project-materials")];
const BUILDER_SKILLS = [...ROLE_SKILLS, { source: { kind: "plugin" as const, plugin_id: CODING_PLUGIN_ID }, skill_id: "background-commands" }];

/**
 * Coding's roles and the prompts behind them.
 *
 * Roles are declared here and frozen by the Host before a Run starts; an
 * adapter never reads this file and never invents a role. The user-facing
 * wording is one switch, 只看不改, and the commands for a plan and a review (`CODING_WAYS` in words.ts).
 */

export const CODING_READER_ROLE = "reader";
export const CODING_PLANNER_ROLE = "planner";
export const CODING_REVIEWER_ROLE = "reviewer";
export const CODING_BUILDER_ROLE = "builder";

/** Every role this Plugin offers. */
export const CODING_ROLE_IDS = [
  CODING_READER_ROLE,
  CODING_PLANNER_ROLE,
  CODING_REVIEWER_ROLE,
  CODING_BUILDER_ROLE,
] as const;

export type CodingRoleId = (typeof CODING_ROLE_IDS)[number];

export const codingAgentManifest: AgentManifest = {
  work_policies: true,
  conversation: {
    role_id: CODING_BUILDER_ROLE,
    full: { prompt_id: "coding-compaction" },
  },
  // A named child role brings the tools it declares, as far as its parent holds them (the user's "just give the tools"):
  // a parent that leaves one out of its dispatch list no longer fails the dispatch, and a child never exceeds its parent.
  subagents: { parent_role_ids: [CODING_BUILDER_ROLE], roles: [
    // The independent reviewer may run checks such as tests in the main workspace; commands stay subject to Host permissions and it has no file-writing tool.
    // It may read and wait on a background command its parent started (a long test run, say), without asking again and again.
    { role_id: "coding-reviewer", name: "独立评审", execution: "operate", host_tools: ["ask-user", "read-file", "list", "search", "run-command", "command-output", "await-commands"] },
  ] },
  mcp: true,
  skills: codingSkills.map(({ body: _body, ...declaration }) => ({ ...declaration, body: skillBodyPath(declaration.skill_id) })),
  roles: [
    {
      role_id: CODING_PLANNER_ROLE, name: "规划者", execution: "read-only",
      prompts: ["coding-base", "coding-planner"], skills: ROLE_SKILLS,
      result_schema: plannerResultSchema,
      host_tools: [SUBMIT_RESULT_TOOL, "context-remaining", "find-tools", "list-mcp-resources", "read-mcp-resource", "ask-user", "read-file", "list", "search", "find-symbol"],
    },
    {
      role_id: CODING_READER_ROLE,
      name: "阅读者",
      execution: "read-only",
      prompts: ["coding-base", "coding-reader"], skills: ROLE_SKILLS,
      // find-symbol: the official coding pack's symbol lookup, answered by the Host's language servers when the person configured one.
      host_tools: ["context-remaining", "find-tools", "list-mcp-resources", "read-mcp-resource", "ask-user", "read-file", "list", "search", "find-symbol"],
    },
    {
      role_id: CODING_REVIEWER_ROLE,
      name: "评审者",
      // Reviewing is reading with a different question in mind, so it stays
      // read-only: a reviewer that could edit would be fixing, not reviewing.
      execution: "read-only",
      prompts: ["coding-base", "coding-reviewer"], skills: ROLE_SKILLS,
      host_tools: ["context-remaining", "find-tools", "list-mcp-resources", "read-mcp-resource", "ask-user", "read-file", "list", "search", "find-symbol"],
    },
    {
      role_id: CODING_BUILDER_ROLE,
      name: "构建者",
      // Edits and runs commands. Needs a Runtime that supports both under Host
      // approval, so it stays unavailable until one does. It hands parts out: to helpers, to the independent reviewer, to a role of the space.
      execution: "operate",
      prompts: ["coding-base", "coding-builder"],
      skills: BUILDER_SKILLS,
      // session-send: it may ask another session of the project, or answer one (they are neighbours on the project's board), without a review each time (the person's decision).
      // Background commands: started and stopped under review like any command; reading and waiting on them are reads.
      // board-wait: the step waits on something outside (a result file, a read-only query's state) with the round over; a wait is a read.
      // board-plan: work for another conversation of the project goes onto that conversation's board as a cell for it (a letter does not move steps between boards).
      host_tools: ["suggest-action", "context-remaining", "find-tools", "list-mcp-resources", "read-mcp-resource", "ask-user", "read-file", "list", "search", "find-symbol", "write", "edit-file", "run-command", "start-command", "command-output", "command-stop", "await-commands", "dispatch-subagent", "await-subagents", "steer-subagent", "board-read", "board-open", "board-plan", "board-report", "board-wait", "session-send"],
    },
  ],
};
