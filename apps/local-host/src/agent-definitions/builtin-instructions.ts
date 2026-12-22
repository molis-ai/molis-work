import { HOME_DOCK_INSTRUCTIONS } from "@molis-ai/molis-work-module-judgment-rules";
import { ASSISTANT_ROUND_PROMPTS } from "../assistant/assistant-agent.js";
import { CONVERSATION_ASIDE } from "../prologue-inference-host.js";
import { CONTEXTUAL_RULES } from "../contextual/ranking.js";
import { PROJECT_GUIDANCE, REPLY_LANGUAGE } from "@molis-ai/molis-work-service-prompts";
import { MATERIALS_NOTICE, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { CHARACTER_EXTERNAL_RUN, CHARACTER_PACKAGE_GUIDE, TEAM_AI_REPLY, ASSISTANT_WORK_TITLE, AUTOMATION_FIT, RECURRENCE_READ, COMPUTER_ACTION_RISK, EVALUATION_JUDGE, CONTEXTUAL_DRAFT, CONTEXTUAL_NEXT, CONTEXTUAL_SURFACE, KNOWLEDGE_LOCATE, KNOWLEDGE_ORGANIZE, MEMORY_EXTRACT, MEMORY_RECALL, MEMORY_TIDY, ONBOARDING_NOTES, ONBOARDING_PROPOSAL, SESSIONS_HANDOFF, SESSIONS_SUGGEST, SKILL_DRAFT, SKILL_REVISE, TRIAL_ASSISTANT, SKILL_TRIAL, SKILL_TRIAL_JUDGE } from "./system-prompts.js";
import { TASKBOARD_PROMPT, ROLE_SKILLS_PROMPT, COORDINATION_PROMPTS, SURFACE_PROMPTS, RUN_PROMPTS, WORK_POLICIES, JUDGMENT_ANSWER } from "@molis-ai/molis-work-service-agent-host";

/**
 * Every prompt of the Host's own modules: what their direct model calls are told, and the fixed text the Agent Host gives a round itself
 * (the task board's). A plugin's are in its Manifest. `tests/prompt-registration.test.ts` fails when a call names a prompt that is in neither.
 */
export const PLATFORM_PROMPTS: readonly OwnedPrompt[] = [
  ONBOARDING_NOTES, ONBOARDING_PROPOSAL, MEMORY_EXTRACT, MEMORY_RECALL, MEMORY_TIDY,
  CHARACTER_EXTERNAL_RUN, CHARACTER_PACKAGE_GUIDE, ...CONTEXTUAL_RULES, CONTEXTUAL_NEXT, CONTEXTUAL_SURFACE, CONTEXTUAL_DRAFT, KNOWLEDGE_ORGANIZE, KNOWLEDGE_LOCATE, SKILL_DRAFT, TRIAL_ASSISTANT, SKILL_TRIAL, SKILL_TRIAL_JUDGE, EVALUATION_JUDGE, SKILL_REVISE, SESSIONS_HANDOFF, SESSIONS_SUGGEST, AUTOMATION_FIT, RECURRENCE_READ, COMPUTER_ACTION_RISK, ASSISTANT_WORK_TITLE, TEAM_AI_REPLY,
  HOME_DOCK_INSTRUCTIONS, PROJECT_GUIDANCE, CONVERSATION_ASIDE, TASKBOARD_PROMPT, ROLE_SKILLS_PROMPT, ...ASSISTANT_ROUND_PROMPTS, ...COORDINATION_PROMPTS, ...SURFACE_PROMPTS, ...RUN_PROMPTS, ...WORK_POLICIES, JUDGMENT_ANSWER, REPLY_LANGUAGE, MATERIALS_NOTICE,
];

/** The platform's own owners of instructions and Agents, by owner id: the Host's modules. */
export const SYSTEM_INSTRUCTION_SOURCES: Readonly<Record<string, { module: string; title: string }>> = {
  "system:judgment-rules": { module: "judgment-rules", title: "判断规则" },
  "system:characters": { module: "characters", title: "角色" },
  "system:evaluation": { module: "evaluation", title: "评测" },
  "system:projects": { module: "projects", title: "项目长期说明" },
  "system:team-ai": { module: "team-ai", title: "团队 AI" },
  "system:onboarding": { module: "onboarding", title: "项目上手" },
  "system:memory": { module: "memory", title: "记忆" }, "system:contextual": { module: "contextual", title: "选区推荐" },
  "system:knowledge": { module: "knowledge", title: "项目资料" }, "system:skills": { module: "skills", title: "技能" },
  "system:sessions": { module: "sessions", title: "外部会话" }, "system:agent-host": { module: "agent-host", title: "智能体执行" },
  "system:automation": { module: "automation", title: "项目自动化建议" },
  "system:calendar": { module: "calendar", title: "重复规则" },
  "system:computer": { module: "computer", title: "电脑控制" },
  "system:assistant": { module: "assistant", title: "个人工作助理" },
};
