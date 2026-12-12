import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { plannerResultSchema } from "./plan-content.js";
import readNativeMarkdown from "./native-markdown.js";
import type {
  AgentManifest,
  AgentPromptText,
} from "@molis-ai/molis-work-contracts/platform/plugin-agent";

import { codingSkills } from "./skills.js";

const promptBody = (id: string) => readNativeMarkdown("prompts", id, ["en"]);


/**
 * Coding's roles and the prompts behind them.
 *
 * Roles are declared here and frozen by the Host before a Run starts; an
 * adapter never reads this file and never invents a role. The user-facing
 * wording is 讨论 / 规划 / 执行 — these internal ids are not shown.
 */

export const CODING_READER_ROLE = "reader";
export const CODING_PLANNER_ROLE = "planner";
export const CODING_REVIEWER_ROLE = "reviewer";
export const CODING_WRITER_ROLE = "writer";
export const CODING_BUILDER_ROLE = "builder";
export const CODING_COORDINATOR_ROLE = "coordinator";
export const CODING_WRITERS_ROLE = "writers";

/** Every role this Plugin offers. The user picks one per session. */
export const CODING_ROLE_IDS = [
  CODING_READER_ROLE,
  CODING_PLANNER_ROLE,
  CODING_REVIEWER_ROLE,
  CODING_WRITER_ROLE,
  CODING_BUILDER_ROLE,
  CODING_COORDINATOR_ROLE,
  CODING_WRITERS_ROLE,
] as const;

export type CodingRoleId = (typeof CODING_ROLE_IDS)[number];

export const codingAgentManifest: AgentManifest = {
  characters: { selection: "optional-role", scope: "owner", role_ids: ["reader", "planner", "reviewer", "writer", "builder"] },
  // A named child role brings the tools it declares, as far as its parent holds them (the user's "just give the tools"):
  // a parent that leaves one out of its dispatch list no longer fails the dispatch, and a child never exceeds its parent.
  subagents: { parent_role_ids: ["coordinator", "writers"], roles: [
    { role_id: "coding-reader", name: "代码调查", parent_role_ids: ["coordinator"], execution: "read-only", host_tools: ["ask-user", "read-file", "list", "search"] },
    // The independent reviewer may run checks such as tests in the main workspace; each command is a Host review and it has no file-writing tool.
    // It may read and wait on a background command its parent started (a long test run, say), without asking again and again.
    { role_id: "coding-reviewer", name: "独立评审", parent_role_ids: ["coordinator"], execution: "workspace-write", host_tools: ["ask-user", "read-file", "list", "search", "run-command", "command-output", "await-commands"] },
    { role_id: "coding-builder", name: "独立实现", parent_role_ids: ["writers"], execution: "workspace-write", host_tools: ["ask-user", "read-file", "list", "search", "write", "edit-file", "run-command"] },
  ] },
  mcp: true,
  // above_tokens applies only while the model's window is unknown: 40% of the runtime's 120,000 default, as for the Assistant.
  // A builder round's prompts and tools alone take about 11,000, so a lower line compacts the work away after a few steps.
  compaction: { prompt_id: "coding-compaction", above_tokens: 48_000, window_ratio: 0.4 },
  // A writable round that called no tool has its last words checked against the round's facts (D1②): the person's
  // 2026-09-28 decision to continue an ending that only announces covers Coding too.
  ending_review: { prompt_id: "coding-ending-review" },
  skills: codingSkills.map(({ body: _body, body_by_locale: _localizedBodies, ...declaration }) => declaration),
  roles: [
    {
      role_id: CODING_PLANNER_ROLE, name: "规划者", execution: "read-only",
      prompts: ["coding-base", "coding-planner"],
      result_schema: plannerResultSchema,
      host_tools: [SUBMIT_RESULT_TOOL, "context-remaining", "find-tools", "list-mcp-resources", "read-mcp-resource", "ask-user", "read-file", "list", "search", "find-symbol"],
    },
    {
      role_id: CODING_READER_ROLE,
      name: "阅读者",
      execution: "read-only",
      prompts: ["coding-base", "coding-reader"],
      // find-symbol: the official coding pack's symbol lookup, answered by the Host's language servers when the person configured one.
      host_tools: ["context-remaining", "find-tools", "list-mcp-resources", "read-mcp-resource", "ask-user", "read-file", "list", "search", "find-symbol"],
    },
    {
      role_id: CODING_REVIEWER_ROLE,
      name: "评审者",
      // Reviewing is reading with a different question in mind, so it stays
      // read-only: a reviewer that could edit would be fixing, not reviewing.
      execution: "read-only",
      prompts: ["coding-base", "coding-reviewer"],
      host_tools: ["context-remaining", "find-tools", "list-mcp-resources", "read-mcp-resource", "ask-user", "read-file", "list", "search", "find-symbol"],
    },
    {
      role_id: CODING_COORDINATOR_ROLE,
      name: "协作",
      // It holds run-command only so its independent reviewer can be given it: a subagent gets no tool its parent lacks.
      execution: "workspace-write",
      prompts: ["coding-base", "coding-coordinator"],
      // session-send: it may ask another session of the project, or answer one (they are neighbours on the project's board), without a review each time (the person's decision).
      // Background commands: started and stopped under review like any command; reading and waiting on them are reads.
      // board-read / board-open / board-report: it takes up its own plan cells, and holds them so its children can report the steps handed to them (a child never holds a tool its parent lacks).
      // board-plan: work for another conversation of the project goes onto that conversation's board as a cell for it (a letter does not move steps between boards).
      // find-symbol: the official coding pack's symbol lookup, for inspecting the main workspace before dispatching.
      host_tools: ["suggest-action", "context-remaining", "find-tools", "ask-user", "read-file", "list", "search", "find-symbol", "run-command", "start-command", "command-output", "command-stop", "await-commands", "dispatch-subagent", "await-subagents", "steer-subagent", "board-read", "board-open", "board-plan", "board-report", "session-send"],
    },
    {
      role_id: CODING_WRITERS_ROLE,
      name: "并行写入",
      // Parallel writers work in their own worktrees; the parent itself only
      // reads and reports; integration is a separate reviewed Host operation.
      // The parent holds the writing tools only to hand them to its children:
      // its own directory is read-only in the runtime, which refuses them there.
      execution: "read-only",
      subagent_workspaces: "required",
      prompts: ["coding-base", "coding-writers"],
      host_tools: ["context-remaining", "ask-user", "read-file", "list", "search", "find-symbol", "dispatch-subagent", "await-subagents", "steer-subagent", "board-read", "board-open", "board-plan", "board-report", "session-send", "write", "edit-file", "run-command"],
    },
    {
      role_id: CODING_BUILDER_ROLE,
      name: "构建者",
      // Edits and runs commands. Needs a Runtime that supports both under Host
      // approval, so it stays unavailable until one does.
      execution: "workspace-write",
      prompts: ["coding-base", "coding-builder", "coding-background"],
      // board-wait: the step waits on something outside (a result file, a read-only query's state) with the round over; a wait is a read.
      // board-plan: work for another conversation of the project goes onto that conversation's board as a cell for it (a letter does not move steps between boards).
      host_tools: ["suggest-action", "context-remaining", "find-tools", "list-mcp-resources", "read-mcp-resource", "ask-user", "read-file", "list", "search", "find-symbol", "write", "edit-file", "run-command", "start-command", "command-output", "command-stop", "await-commands", "board-read", "board-open", "board-plan", "board-report", "board-wait", "session-send"],
    },
    {
      role_id: CODING_WRITER_ROLE,
      name: "改写者",
      // File-only work does not request command permission.
      execution: "text-edit",
      prompts: ["coding-base", "coding-writer"],
      host_tools: ["context-remaining", "find-tools", "list-mcp-resources", "read-mcp-resource", "ask-user", "read-file", "list", "search", "find-symbol", "write", "edit-file", "session-send"],
    },
  ],
  prompts: [
    { prompt_id: "coding-planner", version: 6 },
    { prompt_id: "coding-compaction", version: 2 },
    { prompt_id: "coding-ending-review", version: 3 },
    // The product's own constraints, shared by every role. Its own layer so a
    // role's wording cannot quietly replace it.
    { prompt_id: "coding-base", version: 2, layer: "base" },
    { prompt_id: "coding-reader", version: 3 },
    { prompt_id: "coding-writer", version: 2 },
    { prompt_id: "coding-reviewer", version: 3 },
    { prompt_id: "coding-builder", version: 3 },
    { prompt_id: "coding-background", version: 2 },
    { prompt_id: "coding-coordinator", version: 2 },
    { prompt_id: "coding-writers", version: 2 },
  ],
};

/** The prompt bodies this package ships. The Host composes a role from these. */
export const codingPrompts: readonly AgentPromptText[] = [
  {
    prompt_id: "coding-planner", version: 6,
    ...promptBody("coding-planner"),
  },
  {
    prompt_id: "coding-compaction", version: 2,
    ...promptBody("coding-compaction"),
  },
  {
    prompt_id: "coding-ending-review", version: 3,
    ...promptBody("coding-ending-review"),
  },
  {
    prompt_id: "coding-base",
    version: 2,
    layer: "base",
    ...promptBody("coding-base"),
  },
  {
    prompt_id: "coding-reader",
    version: 3,
    ...promptBody("coding-reader"),
  },
  {
    prompt_id: "coding-writer",
    version: 2,
    ...promptBody("coding-writer"),
  },
  {
    prompt_id: "coding-reviewer",
    version: 3,
    ...promptBody("coding-reviewer"),
  },
  {
    prompt_id: "coding-builder",
    version: 3,
    ...promptBody("coding-builder"),
  },
  {
    // Only for a role that holds the background command tools; the builder prompt is shared with a child that does not.
    prompt_id: "coding-background",
    version: 2,
    ...promptBody("coding-background"),
  },
  {
    prompt_id: "coding-coordinator", version: 2,
    ...promptBody("coding-coordinator"),
  },
  {
    prompt_id: "coding-writers",
    version: 2,
    ...promptBody("coding-writers"),
  },
];
