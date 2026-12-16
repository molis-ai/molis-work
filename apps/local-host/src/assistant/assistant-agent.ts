import { readFileSync } from "node:fs";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { CONVERSATION_CHILD_HOST_TOOLS, CONVERSATION_HOST_TOOLS, SUBAGENT_HOST_TOOLS, type AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { assistantMethod } from "@molis-ai/molis-work-contracts/services/assistant";

const promptBody = (id: string) => readFileSync(new URL(`../../prompts/${id}.md`, import.meta.url), "utf8").trimEnd();

export const ASSISTANT_ROLE_ID = "assistant";
/** A work another work delegated: it runs on the same base, with what being a part of another work means. */
export const ASSISTANT_DELEGATED_ROLE_ID = "assistant-delegated";
/** The one round of a conversation the system opened to report a task no conversation started (`reports_to: "assistant"`): it reads, nothing else. */
export const ASSISTANT_REPORT_ROLE_ID = "assistant-report";

const PROMPT_TITLES = {
  "assistant-base": "workbench.agent-assistant-prompt.assistant-base.title",
  "assistant-compaction": "workbench.agent-assistant-prompt.assistant-compaction.title",
  "assistant-delegated": "workbench.agent-assistant-prompt.assistant-delegated.title",
  "assistant-ending-review": "workbench.agent-assistant-prompt.assistant-ending-review.title",
  "assistant-thread": "workbench.agent-assistant-prompt.assistant-thread.title",
  "assistant-work": "workbench.agent-assistant-prompt.assistant-work.title",
} as const;

const prompt = (prompt_id: keyof typeof PROMPT_TITLES, extra: Partial<PromptDefinition> = {}): PromptDefinition => ({ prompt_id, kind: "agent", class: "editable", reply_language: "follow",
  title: { key: PROMPT_TITLES[prompt_id] }, body: promptBody(prompt_id), ...extra });

export const ASSISTANT_PROMPTS: readonly PromptDefinition[] = [
  prompt("assistant-thread", { layer: "base" }),
  prompt("assistant-base", { layer: "base" }),
  prompt("assistant-work"),
  prompt("assistant-delegated"),
  // The working snapshot and ending review are internal to the round.
  prompt("assistant-compaction", { reply_language: "none", purpose: { key: "workbench.agent-assistant-prompt.assistant-compaction.purpose" } }),
  prompt("assistant-ending-review", { reply_language: "none", purpose: { key: "workbench.agent-assistant-prompt.assistant-ending-review.purpose" } }),
];

/**
 * The Assistant's roles. A round has no folder unless the person gave it one; its real work is the unified actions the Host gives it for the
 * work's scope, queries directly and commands under the effect policy.
 */
export const ASSISTANT_AGENT: AgentManifest = {
  work_policies: true,
  // A long conversation carries one updated working snapshot alongside the person's protected instructions.
  // The runtime counts the whole context, this round's lookups and readings included: at 16,000 almost every first round
  // (25–33k with its capability lookups) paid for a compaction it did not need.
  // 48,000 is 40% of the runtime's default window; a model whose window is filled in is compacted at 40% of that.
  compaction: { prompt_id: "assistant-compaction", above_tokens: 48_000, window_ratio: 0.4 },
  ending_review: { prompt_id: "assistant-ending-review" },
  roles: [{ role_id: "thread-reply", name: "评论中的个人助理", execution: "read-only", prompts: ["assistant-thread"], host_tools: [] }, {
    // Reading a folder is offered only in a round the person gave one (the Host authorizes it each round); changing files is Coding's work.
    role_id: ASSISTANT_ROLE_ID, name: "个人工作助理", execution: "operate",
    prompts: ["assistant-base", "assistant-work"], host_tools: [...CONVERSATION_HOST_TOOLS, ...SUBAGENT_HOST_TOOLS, "read-file", "list", "search"],
    skills: [assistantMethod("project-materials"), assistantMethod("connecting-services"), assistantMethod("skill-authoring")],
  }, {
    // A report of a task no conversation started (specs/work-line contract-design §9): read-only execution (queries only,
    // a browser only looked at), no host tools, and only the base prompt (no delegate/memory tool hints).
    role_id: ASSISTANT_REPORT_ROLE_ID, name: "后台任务的汇报", execution: "read-only",
    prompts: ["assistant-base"], host_tools: [], skills: [assistantMethod("project-materials")],
  }, {
    // Delegating one level deep, and keeping or forgetting on the person's words, are the Host's checks on the work itself
    // (`assistant-delegation.ts`, `assistant-memory-tools.ts`); this role carries only what being delegated means for the reply.
    role_id: ASSISTANT_DELEGATED_ROLE_ID, name: "委派的子任务", execution: "operate",
    prompts: ["assistant-base", "assistant-delegated"], host_tools: [...CONVERSATION_CHILD_HOST_TOOLS],
    skills: [assistantMethod("project-materials"), assistantMethod("connecting-services")],
  }],
  subagents: { parent_role_ids: [ASSISTANT_ROLE_ID], roles: [
    { role_id: ASSISTANT_DELEGATED_ROLE_ID, name: "委派的子任务", execution: "operate", host_tools: [...CONVERSATION_CHILD_HOST_TOOLS] },
  ] },
  // The Host freezes the chosen Character version in the work's own scope.
  characters: { selection: "optional-role", scope: "owner", role_ids: [ASSISTANT_ROLE_ID, ASSISTANT_DELEGATED_ROLE_ID] },
};
