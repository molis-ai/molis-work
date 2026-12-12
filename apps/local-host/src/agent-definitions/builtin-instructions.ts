import type { InstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentPromptRegistration } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { TEAM_AI_REPLY, ASSISTANT_WORK_TITLE, AUTOMATION_FIT, COMPUTER_ACTION_RISK, CONTEXTUAL_DRAFT, CONTEXTUAL_NEXT, CONTEXTUAL_SURFACE, KNOWLEDGE_LOCATE, KNOWLEDGE_ORGANIZE, MEMORY_EXTRACT, MEMORY_RECALL, MEMORY_TIDY, ONBOARDING_NOTES, ONBOARDING_PROPOSAL, SESSIONS_SUGGEST, SKILL_DRAFT, SKILL_REVISE, SKILL_TRIAL, SKILL_TRIAL_JUDGE } from "./system-prompts.js";
import { TASKBOARD_PROMPT, TASKBOARD_PROMPT_OWNER } from "@molis-ai/molis-work-service-agent-host";

/**
 * Every instruction a model call the Host makes itself uses: its own modules', which sit beside the code that calls the model. A running plugin's
 * come with its definition (`PluginDefinition.instructions`, PG-051). `tests/prompt-registration.test.ts` fails when a call's
 * instructions are in neither, or when a call sends a raw prompt string.
 */
export const BUILTIN_INSTRUCTIONS: readonly InstructionPrompt[] = [
  ONBOARDING_NOTES, ONBOARDING_PROPOSAL, MEMORY_EXTRACT, MEMORY_RECALL, MEMORY_TIDY,
  CONTEXTUAL_NEXT, CONTEXTUAL_SURFACE, CONTEXTUAL_DRAFT, KNOWLEDGE_ORGANIZE, KNOWLEDGE_LOCATE, SKILL_DRAFT, SKILL_TRIAL, SKILL_TRIAL_JUDGE, SKILL_REVISE, SESSIONS_SUGGEST, AUTOMATION_FIT, COMPUTER_ACTION_RISK, ASSISTANT_WORK_TITLE, TEAM_AI_REPLY,
];

/**
 * Role prompts of Agents the Host starts itself, outside any Plugin manifest, with the owner their runs resolve under. Registered so the
 * person can see them like every other prompt.
 */
export const BUILTIN_INLINE_AGENT_PROMPTS: ReadonlyArray<{ owner_id: string; prompt: AgentPromptRegistration }> = [
  // How a round uses the task board: the Agent Host adds it to every round on a board itself. Registered here and protected (not
  // edited); whether protected prompts are shown in settings is decided once for all of them (U line).
  { owner_id: TASKBOARD_PROMPT_OWNER, prompt: TASKBOARD_PROMPT },
];

/** The platform's own owners of instructions and Agents, by owner id: the Host's modules. */
export const SYSTEM_INSTRUCTION_SOURCES: Readonly<Record<string, { module: string; title: string }>> = {
  "system:team-ai": { module: "team-ai", title: "团队 AI" },
  "system:onboarding": { module: "onboarding", title: "项目上手" },
  "system:memory": { module: "memory", title: "记忆" }, "system:contextual": { module: "contextual", title: "选区推荐" },
  "system:knowledge": { module: "knowledge", title: "项目资料" }, "system:skills": { module: "skills", title: "技能" },
  "system:sessions": { module: "sessions", title: "外部会话" }, "system:agent-host": { module: "agent-host", title: "任务板" },
  "system:automation": { module: "automation", title: "项目自动化建议" },
  "system:computer": { module: "computer", title: "电脑控制" },
  "system:assistant": { module: "assistant", title: "个人工作助理" },
};
