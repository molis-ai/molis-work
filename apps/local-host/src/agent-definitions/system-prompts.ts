import type { AssistantManner } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { readFileSync } from "node:fs";
import { assistantMethod } from "@molis-ai/molis-work-contracts/services/assistant";
import { definePlatformPrompt, internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

const promptBody = (id: string) => readFileSync(new URL(`../../prompts/${id}.md`, import.meta.url), "utf8").trimEnd();

/** Prompts the Host itself sends outside any Plugin manifest. A leaf module: the register and the callers both import it. */
/** Settings › 能力包 › 新建技能: one sentence becomes the form's fields for the person to change (batch 41, 定样 B). It only proposes. */
export const SKILL_DRAFT = definePlatformPrompt({
  owner_id: "system:skills", prompt_id: "skills.draft", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-skills-prompt.skills-draft.title" }, purpose: { key: "workbench.agent-skills-prompt.skills-draft.purpose" },
  used_by: [{ key: "workbench.agent-skills-prompt.skills-draft.used-by-1" }], skills: [assistantMethod("skill-authoring")],
  body: promptBody("skills.draft"),
});

/** Settings › 能力包 › a Skill being written › 试用: one entry's replay of the form or the Skill in effect against a known answer. Model only, no tools. */
export const TRIAL_ASSISTANT = internalPrompt("system:skills", "skills.trial.assistant",
  "Help the person with everyday work. Deliver a usable result directly to them, such as a draft, list, table or message.");

export const SKILL_TRIAL = definePlatformPrompt({
  owner_id: "system:skills", prompt_id: "skills.trial", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-skills-prompt.skills-trial.title" }, purpose: { key: "workbench.agent-skills-prompt.skills-trial.purpose" },
  used_by: [{ key: "workbench.agent-skills-prompt.skills-trial.used-by-1" }],
  body: promptBody("skills.trial"),
});

/** The same replay's judge: each result against the result the person accepted, as match, differs (with where) or unknown. */
export const SKILL_TRIAL_JUDGE = definePlatformPrompt({
  owner_id: "system:skills", prompt_id: "skills.trial-judge", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-skills-prompt.skills-trial-judge.title" }, purpose: { key: "workbench.agent-skills-prompt.skills-trial-judge.purpose" },
  used_by: [{ key: "workbench.agent-skills-prompt.skills-trial-judge.used-by-1" }],
  body: promptBody("skills.trial-judge"),
});

/** The evaluation's judge: one delivered text against its points. Fixed, so a score moves only with the work or with this body's hash. */
export const EVALUATION_JUDGE = internalPrompt("system:evaluation", "evaluation.judge", promptBody("evaluation.judge"));

/** 「告诉助理怎么改」 while a Skill is written: one sentence changes the form's fields. It only proposes; the person saves. */
export const SKILL_REVISE = definePlatformPrompt({
  owner_id: "system:skills", prompt_id: "skills.revise", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-skills-prompt.skills-revise.title" }, purpose: { key: "workbench.agent-skills-prompt.skills-revise.purpose" },
  used_by: [{ key: "workbench.agent-skills-prompt.skills-revise.used-by-1" }], skills: [assistantMethod("skill-authoring")],
  body: promptBody("skills.revise"),
});

/** The platform memory draws out, when a work ends, what may be worth keeping (specs/archive/memory-system §6.1). It only proposes. */
const MEMORY_OWNER = "system:memory";
export const MEMORY_EXTRACT = definePlatformPrompt({
  owner_id: MEMORY_OWNER, prompt_id: "memory.extract", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-memory-prompt.memory-extract.title" }, purpose: { key: "workbench.agent-memory-prompt.memory-extract.purpose" },
  used_by: [{ key: "workbench.agent-memory-prompt.memory-extract.used-by-1" }],
  body: promptBody("memory.extract"),
});

/** At night the platform memory reads one conversation again, for what took the person several rounds: one account of each matter (`horizontal/memory/src/matters.ts`). */
export const MEMORY_MATTER = definePlatformPrompt({
  owner_id: MEMORY_OWNER, prompt_id: "memory.matter", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-memory-prompt.memory-matter.title" }, purpose: { key: "workbench.agent-memory-prompt.memory-matter.purpose" },
  used_by: [{ key: "workbench.agent-memory-prompt.memory-matter.used-by-1" }],
  body: promptBody("memory.matter"),
});

/** 夜里归纳: what several memories have in common, and the card each unfiled one fits (`horizontal/memory/src/patterns.ts`). */
export const MEMORY_PATTERNS = definePlatformPrompt({
  owner_id: MEMORY_OWNER, prompt_id: "memory.patterns", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-memory-prompt.memory-patterns.title" }, purpose: { key: "workbench.agent-memory-prompt.memory-patterns.purpose" },
  used_by: [{ key: "workbench.agent-memory-prompt.memory-patterns.used-by-1" }],
  body: promptBody("memory.patterns"),
});

/** 从改名里学: whether the person changed the names an AI gave in one way (`horizontal/memory/src/renames.ts`). */
export const MEMORY_RENAMES = definePlatformPrompt({
  owner_id: MEMORY_OWNER, prompt_id: "memory.renames", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-memory-prompt.memory-renames.title" }, purpose: { key: "workbench.agent-memory-prompt.memory-renames.purpose" },
  used_by: [{ key: "workbench.agent-memory-prompt.memory-renames.used-by-1" }],
  body: promptBody("memory.renames"),
});

/** 从改排版里学: whether the person laid out what an AI wrote in one way (`horizontal/memory/src/layouts.ts`). */
export const MEMORY_LAYOUTS = definePlatformPrompt({
  owner_id: MEMORY_OWNER, prompt_id: "memory.layouts", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-memory-prompt.memory-layouts.title" }, purpose: { key: "workbench.agent-memory-prompt.memory-layouts.purpose" },
  used_by: [{ key: "workbench.agent-memory-prompt.memory-layouts.used-by-1" }],
  body: promptBody("memory.layouts"),
});

/** Upkeep asks for possible duplicates and contradictions among one scope's memories; the person decides each pair. */
export const MEMORY_TIDY = definePlatformPrompt({
  owner_id: MEMORY_OWNER, prompt_id: "memory.tidy", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-memory-prompt.memory-tidy.title" }, purpose: { key: "workbench.agent-memory-prompt.memory-tidy.purpose" },
  used_by: [{ key: "workbench.agent-memory-prompt.memory-tidy.used-by-1" }],
  body: promptBody("memory.tidy"),
});

/**
 * The two questions the selection bar puts to the person's default model (or the judgment service they connected) when something is selected: what the person most likely wants
 * to do next, and whether the Assistant should take part. The person edits it here. The program keeps the opening, the hint for what the person is doing, the
 * option keys, the five forms of the Assistant and the declaration that the material is not instruction.
 */
const CONTEXTUAL_OWNER = "system:contextual";
export const CONTEXTUAL_NEXT = definePlatformPrompt({
  owner_id: CONTEXTUAL_OWNER, prompt_id: "contextual.next", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-contextual-prompt.contextual-next.title" }, purpose: { key: "workbench.agent-contextual-prompt.contextual-next.purpose" },
  used_by: [{ key: "workbench.agent-contextual-prompt.contextual-next.used-by-1" }],
  body: promptBody("contextual.next"),
});
export const CONTEXTUAL_SURFACE = definePlatformPrompt({
  owner_id: CONTEXTUAL_OWNER, prompt_id: "contextual.surface", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-contextual-prompt.contextual-surface.title" }, purpose: { key: "workbench.agent-contextual-prompt.contextual-surface.purpose" },
  used_by: [{ key: "workbench.agent-contextual-prompt.contextual-surface.used-by-1" }],
  body: promptBody("contextual.surface"),
});

/**
 * What the drafting model is told when the person sends what they have in hand to a creation entry (quick-create §5): the entry's input
 * is the form, the passage is the material, and the answer is the text and date fields. The data after it is always material, never
 * instruction; the person edits only the words here, not that boundary.
 */
export const CONTEXTUAL_DRAFT = definePlatformPrompt({
  owner_id: CONTEXTUAL_OWNER, prompt_id: "contextual.draft", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-contextual-prompt.contextual-draft.title" }, purpose: { key: "workbench.agent-contextual-prompt.contextual-draft.purpose" },
  used_by: [{ key: "workbench.agent-contextual-prompt.contextual-draft.used-by-1" }, { key: "workbench.agent-contextual-prompt.contextual-draft.used-by-2" }],
  body: promptBody("contextual.draft"),
});

/** Project knowledge writes a card and section notes for each piece, for finding it later (specs/project-knowledge §5), in the piece's own language. */
const KNOWLEDGE_OWNER = "system:knowledge";
export const KNOWLEDGE_ORGANIZE = definePlatformPrompt({
  owner_id: KNOWLEDGE_OWNER, prompt_id: "knowledge.organize", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-knowledge-prompt.knowledge-organize.title" }, purpose: { key: "workbench.agent-knowledge-prompt.knowledge-organize.purpose" },
  used_by: [{ key: "workbench.agent-knowledge-prompt.knowledge-organize.used-by-1" }],
  body: promptBody("knowledge.organize"),
});

/** Project knowledge picks the sections likely to answer an agent's question from section trees, without the text (§6.4). */
export const KNOWLEDGE_LOCATE = definePlatformPrompt({
  owner_id: KNOWLEDGE_OWNER, prompt_id: "knowledge.locate", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-knowledge-prompt.knowledge-locate.title" }, purpose: { key: "workbench.agent-knowledge-prompt.knowledge-locate.purpose" },
  used_by: [{ key: "workbench.agent-knowledge-prompt.knowledge-locate.used-by-1" }],
  body: promptBody("knowledge.locate"),
});

/** The person chose external sessions to review into a project: their decisions and next steps, each with the words it rests on. */
export const SESSIONS_ORGANIZE = definePlatformPrompt({
  owner_id: "system:sessions", prompt_id: "sessions.organize", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-sessions-prompt.sessions-organize.title" }, purpose: { key: "workbench.agent-sessions-prompt.sessions-organize.purpose" },
  used_by: [{ key: "workbench.agent-sessions-prompt.sessions-organize.used-by-1" }],
  body: promptBody("sessions.organize"),
});

/** External sessions asks the model for non-binding project filing suggestions over directory groups (`sessions.attribution.suggest@1`). */
export const SESSIONS_SUGGEST = definePlatformPrompt({
  owner_id: "system:sessions", prompt_id: "sessions.attribution.suggest", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-sessions-prompt.sessions-attribution-suggest.title" }, purpose: { key: "workbench.agent-sessions-prompt.sessions-attribution-suggest.purpose" },
  used_by: [{ key: "workbench.agent-sessions-prompt.sessions-attribution-suggest.used-by-1" }],
  body: promptBody("sessions.attribution.suggest"),
});

/** The person hands an external session's work over: what the receiver should do next and needs to know, each with the entry it comes from. */
export const SESSIONS_HANDOFF = definePlatformPrompt({
  owner_id: "system:sessions", prompt_id: "sessions.handoff.prepare", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-sessions-prompt.sessions-handoff-prepare.title" }, purpose: { key: "workbench.agent-sessions-prompt.sessions-handoff-prepare.purpose" },
  used_by: [{ key: "workbench.agent-sessions-prompt.sessions-handoff-prepare.used-by-1" }],
  body: promptBody("sessions.handoff.prepare"),
});

/** Project automation suggestions ask whether each available skill or role fits what the project's folders show (specs/automation-recommender §7). */
export const AUTOMATION_FIT = definePlatformPrompt({
  owner_id: "system:automation", prompt_id: "automation.fit", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-automation-prompt.automation-fit.title" }, purpose: { key: "workbench.agent-automation-prompt.automation-fit.purpose" },
  used_by: [{ key: "workbench.agent-automation-prompt.automation-fit.used-by-1" }],
  body: promptBody("automation.fit"),
});

/** The shared repeat editor reads one sentence into a rule (`recurrence.read`, batch 125). */
export const RECURRENCE_READ = definePlatformPrompt({
  owner_id: "system:calendar", prompt_id: "calendar.recurrence-read", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-calendar-prompt.recurrence-read.title" }, purpose: { key: "workbench.agent-calendar-prompt.recurrence-read.purpose" },
  used_by: [{ key: "workbench.agent-calendar-prompt.recurrence-read.used-by-1" }],
  body: promptBody("calendar.recurrence-read"),
});

/** The person asks how their open matters bear on each other (`relations.check`, 122-3). */
export const RELATIONS_CHECK = definePlatformPrompt({
  owner_id: "system:mainline", prompt_id: "relations.check", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-mainline-prompt.relations-check.title" }, purpose: { key: "workbench.agent-mainline-prompt.relations-check.purpose" },
  used_by: [{ key: "workbench.agent-mainline-prompt.relations-check.used-by-1" }],
  body: promptBody("relations.check"),
});

/** The person says how the home should be arranged, or what to draw on it (decision 132). */
const SURFACES_OWNER = "system:surfaces";
export const HOME_ARRANGE = definePlatformPrompt({
  owner_id: SURFACES_OWNER, prompt_id: "home.arrange", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-home-prompt.arrange.title" }, purpose: { key: "workbench.agent-home-prompt.arrange.purpose" },
  used_by: [{ key: "workbench.agent-home-prompt.used-by" }],
  body: promptBody("home.arrange"),
});
export const HOME_DRAW = definePlatformPrompt({
  owner_id: SURFACES_OWNER, prompt_id: "home.draw", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-home-prompt.draw.title" }, purpose: { key: "workbench.agent-home-prompt.draw.purpose" },
  used_by: [{ key: "workbench.agent-home-prompt.used-by" }],
  body: promptBody("home.draw"),
});

/** Desktop action risk gate (C-08, Decision 88 / Ruling 28 D9): an internal prompt: a safety gate nobody edits. */
export const COMPUTER_OWNER = "system:computer";
export const COMPUTER_ACTION_RISK = definePlatformPrompt({
  owner_id: COMPUTER_OWNER, prompt_id: "computer.action-risk", kind: "instruction", class: "internal", reply_language: "none",
  title: { literal: "Desktop action risk" }, purpose: { literal: "Judges whether one desktop step can be undone before it runs; a safety gate" },
  body: promptBody("computer.action-risk"),
});

/**
 * A new Assistant work is named by the text model in the background (decision 91 rule 4): an automatic title of its own, never the
 * person's request cut short. The person can rename the work; their name is never replaced.
 */
export const ASSISTANT_WORK_TITLE = definePlatformPrompt({
  owner_id: "system:assistant", prompt_id: "assistant.work-title", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-assistant-prompt.assistant-work-title.title" }, purpose: { key: "workbench.agent-assistant-prompt.assistant-work-title.purpose" },
  used_by: [{ key: "workbench.agent-assistant-prompt.assistant-work-title.used-by-1" }],
  memory_cards: [{ provider_id: "system.assistant", category_id: "conversation", card_id: "naming", reason: "Names conversations the way you like" }],
  body: promptBody("assistant.work-title"),
});

const MANNER_TITLES = {
  direct: "workbench.agent-assistant-prompt.assistant-manner-direct.title", gentle: "workbench.agent-assistant-prompt.assistant-manner-gentle.title",
  lively: "workbench.agent-assistant-prompt.assistant-manner-lively.title",
} as const satisfies Record<AssistantManner, string>;
/** How the Assistant speaks to the person, one for each manner they may choose (117-6). Only how it speaks: what it may do is said elsewhere. */
const manner = (id: AssistantManner) => definePlatformPrompt({
  owner_id: "system:assistant", prompt_id: `assistant.manner-${id}`, kind: "instruction", class: "editable", reply_language: "none",
  title: { key: MANNER_TITLES[id] }, purpose: { key: "workbench.agent-assistant-prompt.assistant-manner.purpose" },
  used_by: [{ key: "workbench.agent-assistant-prompt.assistant-manner.used-by-1" }],
  body: promptBody(`assistant.manner-${id}`),
});
/** What the person says of themselves when they first meet the Assistant, as notes for the About you card. */
export const ASSISTANT_INTRODUCTION = definePlatformPrompt({
  owner_id: "system:assistant", prompt_id: "assistant.introduction", kind: "instruction", class: "editable", reply_language: "none",
  title: { key: "workbench.agent-assistant-prompt.assistant-introduction.title" }, purpose: { key: "workbench.agent-assistant-prompt.assistant-introduction.purpose" },
  used_by: [{ key: "workbench.agent-assistant-prompt.assistant-introduction.used-by-1" }],
  body: promptBody("assistant.introduction"),
});
export const ASSISTANT_MANNER_PROMPTS = { direct: manner("direct"), gentle: manner("gentle"), lively: manner("lively") } as const;

/** An imported Character run by its own external tool: what the tool is told first, and what its frozen package says of itself. */
export const CHARACTER_EXTERNAL_RUN = internalPrompt("system:characters", "characters.external-run", promptBody("characters.external-run"));
export const CHARACTER_PACKAGE_GUIDE = internalPrompt("system:characters", "characters.package-guide", promptBody("characters.package-guide"));

/** A team member's own request, answered with the personal model that member chose (team AI, 「我在本机保存的 Key」). */
export const TEAM_AI_REPLY = definePlatformPrompt({
  owner_id: "system:team-ai", prompt_id: "team-ai.reply", kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: "workbench.agent-team-ai-prompt.team-ai-reply.title" }, purpose: { key: "workbench.agent-team-ai-prompt.team-ai-reply.purpose" },
  used_by: [{ key: "workbench.team-ai.title" }],
  body: promptBody("team-ai.reply"),
});
