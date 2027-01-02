import { readPagesText as localized } from "./schema-attrs.js";
import { TEMPLATE_CARDS } from "./template-cards.js";
import type { PagesBody } from "./contract.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";

interface PagesTemplate {
  readonly id: keyof typeof TEMPLATE_CARDS;
  readonly title: string;
  readonly summary: string;
  readonly body: PagesBody;
}

function text(value: string) {
  return { type: "text" as const, text: value };
}

function heading(level: 1 | 2 | 3, value: string) {
  return { type: "heading" as const, attrs: { level }, content: [text(value)] };
}

function paragraph(value = "") {
  return value
    ? { type: "paragraph" as const, content: [text(value)] }
    : { type: "paragraph" as const };
}

function bullets(items: readonly string[]) {
  return {
    type: "bullet_list" as const,
    content: items.map((item) => ({
      type: "list_item" as const,
      content: [paragraph(item)],
    })),
  };
}

function numbered(items: readonly string[]) {
  return {
    type: "ordered_list" as const,
    attrs: { order: 1 },
    content: items.map((item) => ({
      type: "list_item" as const,
      content: [paragraph(item)],
    })),
  };
}

function callout(tone: "cyan" | "orange" | "green" | "gray", ...blocks: unknown[]) {
  return { type: "callout" as const, attrs: { tone }, content: blocks };
}

function tasks(items: readonly string[], checked = false) {
  return {
    type: "task_list" as const,
    content: items.map((item) => ({
      type: "task_item" as const,
      attrs: { checked },
      content: [paragraph(item)],
    })),
  };
}

function code(language: string, value: string) {
  return { type: "code_block" as const, attrs: { language }, content: [text(value)] };
}

function divider() {
  return { type: "horizontal_rule" as const };
}

function toc() {
  return { type: "toc" as const };
}

function table(headers: readonly string[], rows: readonly (readonly string[])[]) {
  return {
    type: "table" as const,
    content: [
      {
        type: "table_row" as const,
        content: headers.map((item) => ({
          type: "table_header" as const,
          content: [paragraph(item)],
        })),
      },
      ...rows.map((cells) => ({
        type: "table_row" as const,
        content: cells.map((item) => ({
          type: "table_cell" as const,
          content: [paragraph(item)],
        })),
      })),
    ],
  };
}

function fold(title: string, ...blocks: unknown[]) {
  return { type: "toggle" as const, attrs: { open: true }, content: [paragraph(title), ...blocks] };
}

function doc(content: PagesTemplate["body"]["content"]): PagesBody {
  return { type: "doc", content };
}

function buildBody(id: keyof typeof TEMPLATE_CARDS): PagesBody {
  switch (id) {
    case "meeting-notes":
      return doc([
        toc(),
        heading(2, localized("pages.template.meeting-notes.h-info", "Details")),
        callout("cyan", paragraph(localized("pages.template.meeting-notes.info-note", "Add the time, location, and host below."))),
        bullets([
          localized("pages.template.meeting-notes.time", "Time:"),
          localized("pages.template.meeting-notes.location", "Location / link:"),
          localized("pages.template.meeting-notes.host", "Host:"),
        ]),
        heading(2, localized("pages.template.meeting-notes.h-attendees", "Attendees")),
        bullets([
          localized("pages.template.meeting-notes.present", "Present:"),
          localized("pages.template.meeting-notes.absent", "Absent:"),
        ]),
        heading(2, localized("pages.template.meeting-notes.h-agenda", "Agenda")),
        numbered([
          localized("pages.template.meeting-notes.topic-1", "Topic 1"),
          localized("pages.template.meeting-notes.topic-2", "Topic 2"),
        ]),
        heading(2, localized("pages.template.meeting-notes.h-decisions", "Decisions")),
        paragraph(localized("pages.template.meeting-notes.decisions-note", "Record what was decided.")),
        heading(2, localized("pages.template.meeting-notes.h-actions", "Action items")),
        tasks([localized("pages.template.meeting-notes.action-item", "Owner, action, due date")]),
      ]);
    case "weekly-report":
      return doc([
        heading(2, localized("pages.template.weekly-report.h-done", "Completed")),
        tasks([localized("pages.template.weekly-report.done-item", "Work completed this week")], true),
        heading(2, localized("pages.template.weekly-report.h-doing", "In progress")),
        bullets([localized("pages.template.weekly-report.doing-item", "Work still in progress")]),
        heading(2, localized("pages.template.weekly-report.h-next", "Next week")),
        bullets([localized("pages.template.weekly-report.next-item", "Priorities for next week")]),
        heading(2, localized("pages.template.weekly-report.h-risks", "Risks")),
        bullets([localized("pages.template.weekly-report.risk-item", "What could block progress")]),
      ]);
    case "project-plan":
      return doc([
        heading(2, localized("pages.template.project-plan.h-goal", "Goal")),
        callout("cyan", paragraph(localized("pages.template.project-plan.goal-note", "What results should this project deliver?"))),
        heading(2, localized("pages.template.project-plan.h-team", "Team")),
        bullets([localized("pages.template.project-plan.team-item", "Roles and owners")]),
        heading(2, localized("pages.template.project-plan.h-milestones", "Milestones")),
        numbered([
          localized("pages.template.project-plan.phase-1", "Phase 1"),
          localized("pages.template.project-plan.phase-2", "Phase 2"),
        ]),
        heading(2, localized("pages.template.project-plan.h-scope", "Scope")),
        bullets([
          localized("pages.template.project-plan.in-scope", "In scope"),
          localized("pages.template.project-plan.out-scope", "Out of scope"),
        ]),
      ]);
    case "prd":
      return doc([
        heading(2, localized("pages.template.prd.h-background", "Background")),
        callout("gray", paragraph(localized("pages.template.prd.background-note", "What problem needs solving now?"))),
        heading(2, localized("pages.template.prd.h-stories", "User stories")),
        bullets([localized("pages.template.prd.story-item", "As a [role], I want [action] so I can [outcome].")]),
        heading(2, localized("pages.template.prd.h-acceptance", "Acceptance")),
        tasks([localized("pages.template.prd.acceptance-item", "How to verify it is done")]),
      ]);
    case "sprint-retro":
      return doc([
        heading(2, localized("pages.template.sprint-retro.h-good", "Went well")),
        bullets([localized("pages.template.sprint-retro.good-item", "What to keep")]),
        heading(2, localized("pages.template.sprint-retro.h-improve", "To improve")),
        fold(
          localized("pages.template.sprint-retro.improve-item", "What to change next time"),
          bullets([localized("pages.template.sprint-retro.example", "What happened, and how did it affect the work?")]),
        ),
        heading(2, localized("pages.template.sprint-retro.h-actions", "Actions")),
        bullets([localized("pages.template.sprint-retro.action-item", "Action, owner, and expected outcome")]),
      ]);
    case "user-interview":
      return doc([
        heading(2, localized("pages.template.user-interview.h-person", "Participant")),
        callout("cyan", paragraph(localized("pages.template.user-interview.person-note", "Note who you are speaking with before asking."))),
        bullets([
          localized("pages.template.user-interview.name-role", "Name / role:"),
          localized("pages.template.user-interview.context", "Context:"),
        ]),
        heading(2, localized("pages.template.user-interview.h-questions", "Questions")),
        numbered([
          localized("pages.template.user-interview.q-1", "When did you last run into this?"),
          localized("pages.template.user-interview.q-2", "How did you handle it?"),
        ]),
        heading(2, localized("pages.template.user-interview.h-quotes", "Direct quotes")),
        paragraph(localized("pages.template.user-interview.quotes-note", "Capture exact wording.")),
        heading(2, localized("pages.template.user-interview.h-insights", "Insights")),
        bullets([localized("pages.template.user-interview.insight-item", "Patterns heard")]),
      ]);
    case "okr":
      return doc([
        heading(2, localized("pages.template.okr.h-objective", "Objective")),
        paragraph(localized("pages.template.okr.objective-note", "The direction for this cycle.")),
        heading(2, localized("pages.template.okr.h-kr", "Key results")),
        tasks([
          localized("pages.template.okr.kr-1", "Verifiable result 1"),
          localized("pages.template.okr.kr-2", "Verifiable result 2"),
          localized("pages.template.okr.kr-3", "Verifiable result 3"),
        ]),
      ]);
    case "postmortem":
      return doc([
        heading(2, localized("pages.template.postmortem.h-timeline", "Timeline")),
        callout("orange", paragraph(localized("pages.template.postmortem.timeline-note", "Write what happened in chronological order."))),
        heading(2, localized("pages.template.postmortem.h-root-cause", "Root cause")),
        bullets([localized("pages.template.postmortem.root-cause-item", "What actually caused the issue")]),
        heading(2, localized("pages.template.postmortem.h-improvements", "Improvements")),
        bullets([localized("pages.template.postmortem.improvement-item", "How to prevent the issue from recurring")]),
      ]);
    case "tech-design":
      return doc([
        heading(2, localized("pages.template.tech-design.h-problem", "Problem")),
        paragraph(localized("pages.template.tech-design.problem-note", "What problem needs to be solved?")),
        heading(2, localized("pages.template.tech-design.h-design", "Proposal")),
        paragraph(localized("pages.template.tech-design.design-note", "How will you implement it?")),
        code("ts", localized("pages.template.tech-design.code-comment", "// Key interfaces or data structures")),
        heading(2, localized("pages.template.tech-design.h-tradeoffs", "Trade-offs")),
        bullets([localized("pages.template.tech-design.tradeoff-item", "What was chosen, what was skipped, and why")]),
        heading(2, localized("pages.template.tech-design.h-plan", "Plan")),
        numbered([localized("pages.template.tech-design.plan-item", "Which part comes first")]),
      ]);
    case "competitor":
      return doc([
        heading(2, localized("pages.template.competitor.h-profile", "Profile")),
        bullets([
          localized("pages.template.competitor.product", "Product:"),
          localized("pages.template.competitor.audience", "Audience:"),
          localized("pages.template.competitor.pitch", "How they position themselves:"),
        ]),
        heading(2, localized("pages.template.competitor.h-compare", "Comparison")),
        table(
          [
            localized("pages.template.competitor.us", "Us"),
            localized("pages.template.competitor.them", "Them"),
          ],
          [[
            localized("pages.template.competitor.strength-col", "Strengths"),
            localized("pages.template.competitor.strength-col", "Strengths"),
          ]],
        ),
        divider(),
        heading(2, "SWOT"),
        heading(3, localized("pages.template.competitor.h-strengths", "Strengths")),
        bullets([localized("pages.template.competitor.strength-item", "Where we are strong")]),
        heading(3, localized("pages.template.competitor.h-weaknesses", "Weaknesses")),
        bullets([localized("pages.template.competitor.weakness-item", "Where we are weak")]),
        heading(3, localized("pages.template.competitor.h-opportunities", "Opportunities")),
        bullets([localized("pages.template.competitor.opportunity-item", "Opportunities to pursue")]),
        heading(3, localized("pages.template.competitor.h-threats", "Threats")),
        bullets([localized("pages.template.competitor.threat-item", "What could get in the way")]),
      ]);
  }
}

export const PAGES_TEMPLATES: readonly PagesTemplate[] = [
  { id: "meeting-notes", title: "Meeting notes", summary: "Details, attendees, agenda, decisions, action items", body: buildBody("meeting-notes") },
  { id: "weekly-report", title: "Weekly report", summary: "Completed, in progress, next week, risks", body: buildBody("weekly-report") },
  { id: "project-plan", title: "Project plan", summary: "Goal, team, milestones, scope", body: buildBody("project-plan") },
  { id: "prd", title: "PRD", summary: "Background, user stories, acceptance", body: buildBody("prd") },
  { id: "sprint-retro", title: "Sprint retro", summary: "Went well, to improve, actions", body: buildBody("sprint-retro") },
  { id: "user-interview", title: "User interview", summary: "Questions, insights, direct quotes", body: buildBody("user-interview") },
  { id: "okr", title: "OKR", summary: "Objective and key results", body: buildBody("okr") },
  { id: "postmortem", title: "Postmortem", summary: "Timeline, root cause, improvements", body: buildBody("postmortem") },
  { id: "tech-design", title: "Tech design", summary: "Proposal, trade-offs, plan", body: buildBody("tech-design") },
  { id: "competitor", title: "Competitor analysis", summary: "Profile, comparison, SWOT", body: buildBody("competitor") },
];

function localizedTemplate(item: PagesTemplate): PagesTemplate {
  return {
    ...item,
    title: localized(TEMPLATE_CARDS[item.id].title.key, item.title),
    summary: localized(TEMPLATE_CARDS[item.id].summary.key, item.summary),
    body: buildBody(item.id),
  };
}

export function pagesTemplateById(id: string): PagesTemplate | undefined {
  const found = PAGES_TEMPLATES.find((item) => item.id === id);
  return found ? localizedTemplate(found) : undefined;
}

/** Where a template comes from: Pages itself, this space's own documents, or a version the person published into this project. */
export type PagesTemplateSource = "builtin" | "saved" | "published";

/** A template to choose, as `pages.templates` lists it. `id` is what `pages.create` takes; `template_key` is what a default is remembered by. */
export interface PagesTemplateChoice {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly source: PagesTemplateSource;
  readonly template_key: string;
  /** The fixed version's number: the newest one of a saved template, the one in use of a published one. 0 when there is none. */
  readonly ordinal: number;
  readonly is_default: boolean;
}

/** One page of them. `unreadable` counts published documents that could not be read now: any of them may be a template that is missing here. */
export interface PagesTemplateChoices extends Page<PagesTemplateChoice> {
  readonly unreadable: number;
  /** The person's default is none of the templates that can be used here now. Always false for anyone but the person. */
  readonly default_missing: boolean;
}

export function pagesTemplateSummaries(): readonly { id: string; title: string; summary: string }[] {
  return PAGES_TEMPLATES.map((item) => {
    const { id, title, summary } = localizedTemplate(item);
    return { id, title, summary };
  });
}
