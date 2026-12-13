import { readFileSync } from "node:fs";
import { readLocalizedMarkdown } from "@molis-ai/molis-work-plugin-sdk";
import { defineInstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

const promptBody = (id: string) => readLocalizedMarkdown(new URL("../../prompts/", import.meta.url), id, ["en"], file => readFileSync(file, "utf8"));


/** Prompts the Host itself sends outside any Plugin manifest. A leaf module: the register and the callers both import it. */
/** Project onboarding reads imported materials in parts and proposes a project to continue from. */
export const ONBOARDING_OWNER = "system:onboarding";

export const ONBOARDING_NOTES = defineInstructionPrompt({
  owner_id: ONBOARDING_OWNER, prompt_id: "onboarding.notes", version: 4, title: "分批读材料",
  purpose: "导入的材料较多时，逐批提取与工作有关的主题、日期、进展、待办、冲突和缺失信息", used_by: [{ key: "workbench.agent-onboarding-prompt.onboarding-notes.used-by-1", fallback: "项目上手" }],
  ...promptBody("onboarding.notes"),
});

export const ONBOARDING_PROPOSAL = defineInstructionPrompt({
  owner_id: ONBOARDING_OWNER, prompt_id: "onboarding.proposal", version: 6, title: "项目建议",
  purpose: "把已有材料整理成一个能继续工作的项目建议：背景、进展、下一步与待确认事项", used_by: [{ key: "workbench.agent-onboarding-prompt.onboarding-proposal.used-by-1", fallback: "项目上手" }],
  ...promptBody("onboarding.proposal"),
});

/** Settings › 能力包 › 新建技能: one sentence becomes the form's fields for the person to change (batch 41, 定样 B). It only proposes. */
export const SKILL_DRAFT = defineInstructionPrompt({
  owner_id: "system:skills", prompt_id: "skills.draft", version: 4, title: "起草技能",
  purpose: "把用户一句话写成一个技能的初稿：名称、什么时候用、什么时候不用、给谁用和正文；只起草，由用户改完再保存", used_by: [{ key: "workbench.agent-skills-prompt.skills-draft.used-by-1", fallback: "设置里的新建技能" }],
  ...promptBody("skills.draft"),
});

/** Settings › 能力包 › a Skill being written › 试用: one entry's replay of the form or the Skill in effect against a known answer. Model only, no tools. */
export const SKILL_TRIAL = defineInstructionPrompt({
  owner_id: "system:skills", prompt_id: "skills.trial", version: 1, title: "回放技能",
  purpose: "照技能正文、以助理或编程代理的身份做一遍已知答案里的任务，只写出结果；没有工具，要用工具的步骤写成「会做」", used_by: [{ key: "workbench.agent-skills-prompt.skills-trial.used-by-1", fallback: "编辑技能时的试用与回放" }],
  ...promptBody("skills.trial"),
});

/** The same replay's judge: each result against the result the person accepted, as match, differs (with where) or unknown. */
export const SKILL_TRIAL_JUDGE = defineInstructionPrompt({
  owner_id: "system:skills", prompt_id: "skills.trial-judge", version: 2, title: "对照回放结果",
  purpose: "把每次回放的结果和用户认可的结果对照，说一致、哪几处不同或判断不了", used_by: [{ key: "workbench.agent-skills-prompt.skills-trial-judge.used-by-1", fallback: "编辑技能时的试用与回放" }],
  ...promptBody("skills.trial-judge"),
});

/** 「告诉助理怎么改」 while a Skill is written: one sentence changes the form's fields. It only proposes; the person saves. */
export const SKILL_REVISE = defineInstructionPrompt({
  owner_id: "system:skills", prompt_id: "skills.revise", version: 3, title: "改技能",
  purpose: "按用户一句话改正在编辑的技能的字段与正文，没让改的地方原样保留；只给出改后的内容，由用户看过再保存", used_by: [{ key: "workbench.agent-skills-prompt.skills-revise.used-by-1", fallback: "编辑技能时的「告诉助理怎么改」" }],
  ...promptBody("skills.revise"),
});

/** The platform memory draws out, when a work ends, what may be worth keeping (specs/archive/memory-system §6.1). It only proposes. */
const MEMORY_OWNER = "system:memory";
export const MEMORY_EXTRACT = defineInstructionPrompt({
  owner_id: MEMORY_OWNER, prompt_id: "memory.extract", version: 5, title: "从工作里提炼记忆",
  purpose: "一项工作结束时，从用户本人的话里找出值得长期记住的偏好、项目约定和经验，只提议，由写入门决定记不记", used_by: [{ key: "workbench.agent-memory-prompt.memory-extract.used-by-1", fallback: "平台记忆" }],
  ...promptBody("memory.extract"),
});

// R8 catalog data: the first registered, editable revision of the F1/Q4 selection instructions.
export const MEMORY_RECALL = defineInstructionPrompt({
  owner_id: MEMORY_OWNER, prompt_id: "memory.recall", version: 1, title: "为本轮任务选择记忆",
  purpose: "从本轮任务有权读取的全文检索结果中选择相关记忆",
  used_by: [{ key: "workbench.agent-memory.source-title", fallback: "记忆" }],
  ...promptBody("memory.recall"),
});

/** Upkeep asks for possible duplicates and contradictions among one scope's memories; the person decides each pair. */
export const MEMORY_TIDY = defineInstructionPrompt({
  owner_id: MEMORY_OWNER, prompt_id: "memory.tidy", version: 3, title: "整理记忆：找重复与冲突",
  purpose: "定期整理时，在同一范围的记忆里找出意思相同或互相矛盾的两两一对，交给用户选择保留哪条", used_by: [{ key: "workbench.agent-memory-prompt.memory-tidy.used-by-1", fallback: "平台记忆" }],
  ...promptBody("memory.tidy"),
});

/**
 * The two questions the selection bar puts to the judgment service (Jev) when something is selected: what the person most likely wants
 * to do next, and whether the Assistant should take part. The default text is the kernel's (`DEFAULT_JUDGMENT_WORDING`, which the
 * evaluation of 2026-09-30 settled); the person edits it here. The program keeps the opening, the hint for what the person is doing, the
 * option keys, the five forms of the Assistant and the declaration that the material is not instruction.
 */
const CONTEXTUAL_OWNER = "system:contextual";
export const CONTEXTUAL_NEXT = defineInstructionPrompt({
  owner_id: CONTEXTUAL_OWNER, prompt_id: "contextual.next", version: 3, title: "选区推荐：下一步",
  purpose: "选中内容后，请判断服务选出用户此刻最可能要做的一件事。程序会在最前面加上“用户在文档里选中了……想对它做一件事。”，并在第一段与第二段之间的空行处，按选中的范围或正在做的事加一句提示；没有空行时，提示放在最后",
  used_by: [{ key: "workbench.agent-contextual-prompt.contextual-next.used-by-1", fallback: "选区旁推荐" }],
  ...promptBody("contextual.next"),
});
export const CONTEXTUAL_SURFACE = defineInstructionPrompt({
  owner_id: CONTEXTUAL_OWNER, prompt_id: "contextual.surface", version: 2, title: "选区推荐：助手要不要出面",
  purpose: "选中内容后，请判断服务决定助手是否以及以什么形式参与（不打扰、建议、选项、预览、比较）；这五种形式的说明由程序给出，不在这里改",
  used_by: [{ key: "workbench.agent-contextual-prompt.contextual-surface.used-by-1", fallback: "选区旁推荐" }],
  ...promptBody("contextual.surface"),
});

/**
 * What the drafting model is told when the person sends what they have in hand to a creation entry (quick-create §5): the entry's input
 * is the form, the passage is the material, and the answer is the text and date fields. The data after it is always material, never
 * instruction; the person edits only the words here, not that boundary.
 */
export const CONTEXTUAL_DRAFT = defineInstructionPrompt({
  owner_id: CONTEXTUAL_OWNER, prompt_id: "contextual.draft", version: 3, title: "放进去处：起草",
  purpose: "把选中的内容或用户写的一句话放进某个去处（待办、灵光…）时，请模型把它整理成新记录的文字和日期字段；只填材料里有的，拿不准的留空",
  used_by: [
    { key: "workbench.agent-contextual-prompt.contextual-draft.used-by-1", fallback: "放进去处" },
    { key: "workbench.agent-contextual-prompt.contextual-draft.used-by-2", fallback: "一句话新建" },
  ],
  ...promptBody("contextual.draft"),
});

/** Project knowledge writes a card and section notes for each piece, for finding it later (specs/project-knowledge §5). */
const KNOWLEDGE_OWNER = "system:knowledge";
export const KNOWLEDGE_ORGANIZE = defineInstructionPrompt({
  owner_id: KNOWLEDGE_OWNER, prompt_id: "knowledge.organize", version: 2, title: "整理项目资料卡片",
  purpose: "一份资料进入项目或内容变了时，写一张用来查找它的卡片：简洁的标题、一两句简介、关键词，长文档再给每节一句摘要", used_by: [{ key: "workbench.agent-knowledge-prompt.knowledge-organize.used-by-1", fallback: "项目资料" }],
  ...promptBody("knowledge.organize"),
});

/** Project knowledge picks the sections likely to answer an agent's question from section trees, without the text (§6.4). */
export const KNOWLEDGE_LOCATE = defineInstructionPrompt({
  owner_id: KNOWLEDGE_OWNER, prompt_id: "knowledge.locate", version: 2, title: "按问题选资料分节",
  purpose: "Agent 带着一个问题和几份资料来问先读哪几节时，看这几份资料的分节树（标题、层级、整理时写的每节一句摘要），挑出最可能写着答案的几节", used_by: [{ key: "workbench.agent-knowledge-prompt.knowledge-locate.used-by-1", fallback: "项目资料" }],
  ...promptBody("knowledge.locate"),
});

/** External sessions asks the model for non-binding project filing suggestions over directory groups (`sessions.attribution.suggest@1`). */
export const SESSIONS_SUGGEST = defineInstructionPrompt({
  owner_id: "system:sessions", prompt_id: "sessions.attribution.suggest", version: 1, title: "外部会话归属建议",
  purpose: "用户在外部会话页点“让 AI 建议归属”时，根据未归档目录组的目录尾名与会话标题，在当前项目里推荐可能对应的项目；只出建议，由用户确认归档", used_by: [{ key: "workbench.agent-sessions-prompt.sessions-attribution-suggest.used-by-1", fallback: "外部会话" }],
  ...promptBody("sessions.attribution.suggest"),
});

/** Project automation suggestions ask whether each available skill or role fits what the project's folders show (specs/automation-recommender §7). English only. */
export const AUTOMATION_FIT = defineInstructionPrompt({
  owner_id: "system:automation", prompt_id: "automation.fit", version: 1, title: "判断技能和角色是否适合项目",
  purpose: "查看项目自动化建议时，按项目目录里读到的线索判断每个可用技能或角色是否适合这个项目，并用一句话说明理由；只出建议，由用户决定是否启用",
  used_by: [{ key: "workbench.agent-automation-prompt.automation-fit.used-by-1", fallback: "项目自动化建议" }],
  ...readLocalizedMarkdown(new URL("../../prompts/", import.meta.url), "automation.fit", [], file => readFileSync(file, "utf8")),
});

/** Desktop action risk gate (C-08, Decision 88 / Ruling 28 D9): protected English prompt that cannot be overridden. */
export const COMPUTER_OWNER = "system:computer";
export const COMPUTER_ACTION_RISK = defineInstructionPrompt({
  owner_id: COMPUTER_OWNER, prompt_id: "computer.action-risk", version: 2, title: "桌面操作风险判断",
  purpose: "在桌面操控执行前判断单步操作是否可撤回，或存在外发、删除、提交、支付等不可逆风险；受安全策略保护不可覆盖",
  used_by: [{ literal: "电脑控制" }],
  override_policy: "protected",
  ...readLocalizedMarkdown(new URL("../../prompts/", import.meta.url), "computer.action-risk", [], file => readFileSync(file, "utf8")),
});

/**
 * A new Assistant work is named by the text model in the background (decision 91 rule 4): an automatic title of its own, never the
 * person's request cut short. The person can rename the work; their name is never replaced.
 */
export const ASSISTANT_WORK_TITLE = defineInstructionPrompt({
  owner_id: "system:assistant", prompt_id: "assistant.work-title", version: 2, title: "给新工作起标题",
  purpose: "用户在助理里发出一件新工作后，在后台按这段话起一个简短的标题；用户改过的标题不会被它替换", used_by: [{ key: "workbench.agent-assistant-prompt.assistant-work-title.used-by-1", fallback: "助理的工作列表" }],
  ...promptBody("assistant.work-title"),
});

export const TEAM_AI_REPLY = defineInstructionPrompt({
  owner_id: "system:team-ai", prompt_id: "team-ai.reply", version: 1, title: "团队 AI 回复",
  purpose: "使用发起人选择的个人模型回答团队工作空间里的请求", used_by: [{ key: "workbench.team-ai.title", fallback: "团队 AI" }],
  ...readLocalizedMarkdown(new URL("../../prompts/", import.meta.url), "team-ai.reply", [], file => readFileSync(file, "utf8")),
});
