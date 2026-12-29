import { readFileSync } from "node:fs";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantActivity, AssistantExecutorOffer, AssistantRecovery, AssistantRound, AssistantWork, AssistantWorkSurroundings, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";
import {
  COMPOSER_LOADER_CLIENT_SCRIPT, DROP_ZONE_CLIENT_SCRIPT, INPUT_RECEIPTS_CLIENT_SCRIPT,
  INTERACTION_CLIENT_SCRIPT_TYPED_DATES, THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT, renderIconSprite,
} from "@molis-ai/molis-work-design-system";
import { t as uiText, escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import {
  DEFAULT_WEB_LOCALE, WEB_LOCALES, WORKBENCH_LANGUAGES, appearanceHead, renderInlinePageText,
  renderLanguageHead, renderWorkbenchBar, type WebLocale, type WorkbenchAppearance,
} from "@molis-ai/molis-work-app-workbench/board-parts";
import { CATALOG_FRAME_SCROLL, studio, boardSampleText, catalogInlinePageText, type BoardSampleText, type SampleWord } from "./board-text.js";
import { boardFrameParam, type BoardFrameParam } from "./condition-frame.js";

/**
 * The shapes the component board's Assistant samples are built from (assistant-board-samples.ts), and its four lighter works:
 * waiting on an answer, failed, stopped and done, so the list and the tabs show every state a work can be in beside the two
 * carried ones; a work whose round was cut off and has to be checked, the sub-tasks the plan handed on, and the person's
 * notifications. Fixed sample content, in the contract's shapes (specs/visual-ui-experience VUX-39).
 */
const BOARD_PROJECT_ID = "board-sample";
const SCOPE = { kind: "project", project_id: BOARD_PROJECT_ID } as const;
/** An ISO time `minutesAgo` before the moment the samples are made. */
type Iso = (minutesAgo: number) => string;

const act = (call_id: string, verb: string, target: string, state: AssistantActivity["state"], more: Partial<AssistantActivity> = {}): AssistantActivity =>
  ({ call_id, verb, target, state, ...more });
const round = (at: Iso, run_id: string, minutesAgo: number, more: Partial<AssistantRound>): AssistantRound => ({
  run_id, text: "", materials: [], context: null, started_at: at(minutesAgo), phase: "completed", turns: [], activity: [], awaiting_input: [], ended_at: at(minutesAgo - 2), ...more,
});
const boardWork = (word: SampleWord, at: Iso, work_id: string, title: string, state: AssistantWork["state"], minutesAgo: number, more: Partial<AssistantWork> = {}): AssistantWork => ({
  work_id, executor: { kind: "assistant" }, revision: 3, title, scope: SCOPE, scope_title: word("workbench.catalog.assistant.project"), origin: { surface: "home", title: word("workbench.catalog.assistant.home") },
  state, session_id: "session-" + work_id, draft: "", draft_revision: 1, created_at: at(minutesAgo + 60), updated_at: at(minutesAgo), archived: false, ...more,
});
const boardView = (work: AssistantWork, rounds: AssistantRound[], more: Partial<AssistantWorkView> = {}): AssistantWorkView =>
  ({ work, rounds, reviews: [], cards: [], objects: [], ...more });
const said = (at: Iso, id: string, minutesAgo: number, text: string, sequence = 2) => ({ turn_id: id, kind: "assistant" as const, text, at: at(minutesAgo), sequence });

/**
 * The question 「给周航回邮件」 waits on: a questionnaire with one choice (a recommended option and room for another), a
 * choice of several (with another) and words that may stay empty, so the board shows each way a card is answered.
 */
const boardQuestion = (word: SampleWord): AgentPendingQuestion => ({
  pending_id: "q-reply", pending_revision: 1, sequence: 3, kind: "clarification", prompt: word("workbench.catalog.assistant.clarify", "workbench.catalog.assistant-mixed.clarify"), options: [], allows_free_text: false, answerable: true,
  questions: [
    { index: 1, prompt: word("workbench.catalog.assistant.language", "workbench.catalog.assistant-mixed.language"), type: "choice", required: true, multiple: false, allow_other: true,
      options: [{ index: 1, label: word("workbench.catalog.assistant.chinese"), recommended: true, description: word("workbench.catalog.assistant.last-mail") }, { index: 2, label: word("workbench.catalog.assistant.english") }] },
    { index: 2, prompt: word("workbench.catalog.assistant.arrangements", "workbench.catalog.assistant-mixed.arrangements"), type: "choice", required: true, multiple: true, allow_other: true, help: word("workbench.catalog.assistant.multiple"),
      options: [{ index: 1, label: word("workbench.catalog.assistant.extend", "workbench.catalog.assistant-mixed.extend") }, { index: 2, label: word("workbench.catalog.assistant.keep-time", "workbench.catalog.assistant-mixed.keep-time") }, { index: 3, label: word("workbench.catalog.assistant.attach", "workbench.catalog.assistant-mixed.attach") }] },
    { index: 3, prompt: word("workbench.catalog.assistant.more", "workbench.catalog.assistant-mixed.more"), type: "text", required: false, multiple: false, allow_other: false, options: [], multiline: true },
  ],
});

function boardFinishedWorks(word: SampleWord, at: Iso): AssistantWorkView[] {
  const asking = boardView(boardWork(word, at, "board-reply", word("workbench.catalog.assistant.reply", "workbench.catalog.assistant-mixed.reply"), "waiting-input", 2), [round(at, "run-reply-1", 4, {
    text: word("workbench.catalog.assistant.reply-request", "workbench.catalog.assistant-mixed.reply-request"), phase: "awaiting-input", ended_at: null,
    activity: [act("c-r1", "read", word("workbench.catalog.assistant.read-mail"), "completed", { capability_id: "mail.messages.read", sequence: 1 }), act("c-r2", "ask", word("workbench.catalog.assistant.clarify", "workbench.catalog.assistant-mixed.clarify"), "started", { sequence: 3 })],
    turns: [said(at, "t-reply-1", 3, word("workbench.catalog.assistant.reply-progress", "workbench.catalog.assistant-mixed.reply-progress"))],
    awaiting_input: [boardQuestion(word)],
    model: { model_id: "MiniMax-M2", window_tokens: 200000 },
  })]);
  const failed = boardView(boardWork(word, at, "board-digest", word("workbench.catalog.assistant.digest"), "failed", 25, { scope: { kind: "project", project_id: PERSONAL_SPACE_PROJECT_ID }, scope_title: undefined }), [round(at, "run-digest-1", 30, {
    text: word("workbench.catalog.assistant.digest-request", "workbench.catalog.assistant-mixed.digest-request"), phase: "failed", stop_reason: word("workbench.catalog.assistant.model-unavailable"), model: { model_id: "MiniMax-M2" },
    activity: [act("c-d1", "read", word("workbench.catalog.assistant.read-items"), "completed", { capability_id: "example.feed.items.read", sequence: 1 }), act("c-d2", "read", word("workbench.catalog.assistant.read-full"), "failed", { capability_id: "example.feed.items.content", detail: word("workbench.catalog.assistant.source-error"), sequence: 2 }),
      // A refusal the platform classified (user 2026-10-23 ⑤): said in plain words, the runtime's own text one fold down.
      act("c-d3", "change", word("workbench.catalog.assistant.new-summary"), "failed", { capability_id: "example.docs.create", sequence: 3, failure: { kind: "invalid", fields: [{ path: "/", rule: "additionalProperties" }] },
        detail: 'Hook "molis-action-gateway-example-docs" blocked "change-reversible": actions.input_invalid: 输入不符合能力合同：/ additionalProperties' })],
  })]);
  const stopped = boardView(boardWork(word, at, "board-deps", word("workbench.catalog.assistant.dependencies", "workbench.catalog.assistant-mixed.dependencies"), "stopped", 70), [round(at, "run-deps-1", 75, {
    text: word("workbench.catalog.assistant.deps-request", "workbench.catalog.assistant-mixed.deps-request"), phase: "stopped", stop_reason: word("workbench.catalog.assistant.stopped"),
    activity: [act("c-s1", "lookup", word("workbench.catalog.assistant.packages"), "completed", { sequence: 1 }), act("c-s2", "read", word("workbench.catalog.assistant.outdated"), "failed", { reason: "interrupted", sequence: 2 })],
  })]);
  const done = boardView(boardWork(word, at, "board-weekly", word("workbench.catalog.assistant.weekly", "workbench.catalog.assistant-mixed.weekly"), "completed", 12), [round(at, "run-weekly-1", 20, {
    text: word("workbench.catalog.assistant.weekly-request", "workbench.catalog.assistant-mixed.weekly-request"),
    activity: [act("c-w1", "read", word("workbench.catalog.assistant.completed"), "completed", { capability_id: "example.todo.items.list", sequence: 1 }), act("c-w2", "change", word("workbench.catalog.assistant.new-doc"), "completed", { capability_id: "example.docs.create", sequence: 2 })],
    turns: [said(at, "t-weekly-1", 13, word("workbench.catalog.assistant.weekly-reply", "workbench.catalog.assistant-mixed.weekly-reply"), 3)],
  })], { objects: [{ relation: "result", subject: { kind: "example.doc", id: "doc-weekly" }, title: word("workbench.catalog.assistant.report", "workbench.catalog.assistant-mixed.report"), recorded_revision: "1", current_revision: "1", state: "current", recorded_at: at(13), open: { surface: "example-docs", id: "doc-weekly" } }] });
  return [asking, failed, stopped, done];
}

/** What 「给周航回邮件」 becomes once its question is answered: the round goes on and ends with the draft. */
function boardAnswered(word: SampleWord, at: Iso, asking: AssistantWorkView): AssistantWorkView {
  const [latest] = asking.rounds;
  return boardView({ ...asking.work, revision: asking.work.revision + 1, state: "completed", updated_at: at(0) }, [{ ...latest!, phase: "completed", ended_at: at(0), awaiting_input: [],
    activity: [...latest!.activity.map((one) => one.verb === "ask" ? { ...one, state: "completed" as const } : one), act("c-r3", "suggest", word("workbench.catalog.assistant.draft"), "completed", { capability_id: "mail.drafts.create", sequence: 4 })],
    turns: [...latest!.turns, said(at, "t-reply-2", 0, word("workbench.catalog.assistant.draft-ready", "workbench.catalog.assistant-mixed.draft-ready"), 5)] }]);
}

/** Two sub-tasks the plan handed to works of their own: one still running (its model call rate-limited, the runtime waiting ten minutes to retry), one done. */
function boardDelegatedWorks(word: SampleWord, at: Iso, parent: AssistantWork): AssistantWorkView[] {
  const by = { work_id: parent.work_id, title: parent.title, acceptance: word("workbench.catalog.assistant.acceptance", "workbench.catalog.assistant-mixed.acceptance") };
  const running = boardView(boardWork(word, at, "board-sub-interviews", word("workbench.catalog.assistant.interviews", "workbench.catalog.assistant-mixed.interviews"), "running", 3, { delegated_by: by }), [round(at, "run-sub-1", 5, {
    text: by.acceptance, written_by: "host", phase: "running", ended_at: null, retry_wait: { until: at(-10), reason: "rate-limited", attempt: 1 },
    activity: [act("c-i1", "read", word("workbench.catalog.assistant.read-interviews"), "completed", { capability_id: "research.notes.read", sequence: 1 }), act("c-i2", "read", word("workbench.catalog.assistant.read-transcripts"), "started", { sequence: 2 })],
  })]);
  const done = boardView(boardWork(word, at, "board-sub-survey", word("workbench.catalog.assistant.survey", "workbench.catalog.assistant-mixed.survey"), "completed", 8, { delegated_by: by }), [round(at, "run-sub-2", 12, {
    text: by.acceptance, written_by: "host",
    activity: [act("c-v1", "read", word("workbench.catalog.assistant.read-survey"), "completed", { capability_id: "survey.rows.read", sequence: 1 })],
    turns: [said(at, "t-sub-2", 9, word("workbench.catalog.assistant.survey-reply", "workbench.catalog.assistant-mixed.survey-reply"), 2)],
  })]);
  return [running, done];
}

/** A work whose round was cut off (the window closed while it ran): what really happened has to be checked before it ends. */
function boardInterruptedWork(word: SampleWord, at: Iso): { view: AssistantWorkView; recovery: AssistantRecovery; closed: AssistantWorkView } {
  const work = boardWork(word, at, "board-sync", word("workbench.catalog.assistant.share", "workbench.catalog.assistant-mixed.share"), "needs-check", 40);
  const cut = round(at, "run-sync-1", 42, {
    text: word("workbench.catalog.assistant.share-request", "workbench.catalog.assistant-mixed.share-request"), phase: "unknown", ended_at: null,
    activity: [act("c-y1", "change", word("workbench.catalog.assistant.follow-up"), "completed", { capability_id: "example.todo.items.create", sequence: 1 }),
      act("c-y2", "change", word("workbench.catalog.assistant.send"), "unknown", { capability_id: "mail.messages.send", sequence: 2 })],
  });
  const view = boardView(work, [cut], { problem: { message: word("workbench.catalog.assistant.interrupted") } });
  const recovery: AssistantRecovery = { blockers: [], steps: [], rounds: [{ run_id: cut.run_id, version: 1, can_close: true, blockers: [], operations: [
    { summary: word("workbench.catalog.assistant.follow-up"), outcome: "completed" }, { summary: word("workbench.catalog.assistant.send"), outcome: "unknown" },
    { summary: word("workbench.catalog.assistant.update-event"), outcome: "failed" }, { summary: word("workbench.catalog.assistant.update-outline"), outcome: "not-dispatched" }] }] };
  const closed = boardView({ ...work, revision: work.revision + 1, state: "stopped", updated_at: at(0) }, [{ ...cut, phase: "stopped", stop_reason: word("workbench.catalog.assistant.checked"), ended_at: at(0) }]);
  return { view, recovery, closed };
}

/** What the person's list holds: a decision and a reminder that interrupt, a failure not seen yet, and what came earlier. */
export function boardNotifications(word: SampleWord, at: Iso = minutes => new Date(Date.now() - minutes * 60_000).toISOString()): { items: PersonNotification[]; earlier: PersonNotification[] } {
  const own = (kind: "confirm" | "done" | "stuck" | "related") => ({ owner_id: "system.platform", channel_id: kind, from: uiText.text(kind === "related" ? "workbench.notification.owner-assistant" : "workbench.notification.owner-platform"), kind: uiText.text(KIND_WORD[kind]) });
  const notice = (notification_id: string, minutesAgo: number, text: string, more: Pick<PersonNotification, "owner_id" | "channel_id" | "from" | "kind" | "level"> & Partial<PersonNotification>): PersonNotification =>
    ({ notification_id, partition_id: BOARD_PROJECT_ID, unseen: true, arrived_at: at(minutesAgo), text: { literal: text }, banner: false, ...more });
  return {
    items: [
      notice("n-room", 1, word("workbench.catalog.assistant.notice-room"), { owner_id: "example-todo", channel_id: "reminder", from: "Checklist", kind: uiText.text("workbench.notification.kind-reminder"), level: "strong",
        open: { surface: "example-todo", id: "todo-room", title: word("workbench.catalog.assistant.reserve"), project_id: BOARD_PROJECT_ID } }),
      notice("n-plan", 4, word("workbench.catalog.assistant.notice-plan"), { ...own("confirm"), level: "strong", waits: true, unseen: false, work_id: "board-plan" }),
      notice("n-digest", 25, word("workbench.catalog.assistant.notice-digest"), { ...own("stuck"), level: "gentle", work_id: "board-digest" }),
    ],
    earlier: [
      notice("n-review", 90, word("workbench.catalog.assistant.notice-comment"), { ...own("related"), level: "gentle", unseen: false, work_id: "board-coding" }),
      notice("n-weekly", 60 * 26, word("workbench.catalog.assistant.notice-weekly"), { ...own("done"), level: "gentle", unseen: false, work_id: "board-weekly" }),
    ],
  };
}
const KIND_WORD = {
  confirm: "workbench.notification.kind-confirm", done: "workbench.notification.kind-done", stuck: "workbench.notification.kind-stuck", related: "workbench.notification.kind-related",
} as const;

/** Sample executor id for the component board (never references a real plugin catalog entry). */
const SAMPLE_EXECUTOR_PLUGIN_ID = "44207e40-2fa1-4779-868b-6789bfa5f4bf";

/**
 * The fixed works of the component board's Assistant frame (specs/visual-ui-experience VUX-39, VUX-08/09/13): what the Host
 * would answer at `/api/assistant` for one person, in the contract's own shapes, so the shipped island draws them as it draws
 * a real Home. Two works carry the comparison — one not about code (the Assistant, waiting on a confirmation) and one about
 * code (Workshop, running) — and four lighter ones make the list a real multi-task list (waiting on an answer, failed, stopped,
 * done). The body language can be previewed independently of the interface language.
 * Simulated: nothing here was run, and the board says so.
 */
export interface AssistantBoardSamples {
  project: { id: string; title: string };
  works: AssistantWork[];
  views: Record<string, AssistantWorkView>;
  surroundings: Record<string, AssistantWorkSurroundings>;
  /** The plugins that can carry a work in the project (`GET /api/assistant/executors`): the island takes a work's modes and its page's action ids from here. */
  executors: AssistantExecutorOffer[];
  /** What the board's 「推进一步」 shows next for a running work: its following views, in order. */
  next: Record<string, AssistantWorkView[]>;
  /** What a work becomes once the person answers its question, or closes its interrupted round after checking it. */
  answered: Record<string, AssistantWorkView>;
  closed: Record<string, AssistantWorkView>;
  /** What an interrupted round really did, as the runtime's receipts show it. */
  recovery: Record<string, AssistantRecovery>;
  /** What the person's list holds when the frame opens. */
  notifications: { items: PersonNotification[]; earlier: PersonNotification[] };
}

/** Not about code: the Assistant planned a review and holds the calendar entry for the person's yes. */
function planWork(word: SampleWord, at: Iso): { view: AssistantWorkView; surroundings: AssistantWorkSurroundings } {
  const work = boardWork(word, at, "board-plan", word("workbench.catalog.assistant.plan", "workbench.catalog.assistant-mixed.plan"), "waiting-review", 3, { draft: word("workbench.catalog.assistant.room-draft", "workbench.catalog.assistant-mixed.room-draft") });
  const first = round(at, "run-plan-1", 48, {
    text: word("workbench.catalog.assistant.plan-request", "workbench.catalog.assistant-mixed.plan-request"),
    materials: [{ material_id: "m-notes", kind: "file", title: word("workbench.catalog.assistant.notes-file", "workbench.catalog.assistant-mixed.notes-file"), explicit: true }, { material_id: "m-board", kind: "image", title: word("workbench.catalog.assistant.board-file"), explicit: true }],
    turns: [{ turn_id: "t-plan-1", kind: "assistant", text: word("workbench.catalog.assistant.plan-progress", "workbench.catalog.assistant-mixed.plan-progress"), at: at(46), sequence: 3 }],
    activity: [act("c-p1", "read", word("workbench.catalog.assistant.read-items"), "completed", { capability_id: "example.feed.items.read", sequence: 1 }), act("c-p2", "lookup", word("workbench.catalog.assistant.calendar"), "completed", { sequence: 2 })],
  });
  const latest = round(at, "run-plan-2", 6, {
    text: word("workbench.catalog.assistant.invite", "workbench.catalog.assistant-mixed.invite"), phase: "awaiting-review", ended_at: null,
    materials: [{ material_id: "m-outline", kind: "object", title: word("workbench.catalog.assistant.usage", "workbench.catalog.assistant-mixed.usage"), explicit: true, object: { kind: "example.doc", id: "doc-usage", title: word("workbench.catalog.assistant.usage", "workbench.catalog.assistant-mixed.usage") } }],
    context: { source: { surface: "example-docs", title: "Notebook" }, selection: { text: word("workbench.catalog.assistant.stalls", "workbench.catalog.assistant-mixed.stalls") }, captured_at: at(6) },
    activity: [
      act("c-p3", "lookup", word("workbench.catalog.assistant.calendar"), "completed", { sequence: 1 }),
      act("c-p4", "read", word("workbench.catalog.assistant.free-time"), "completed", { capability_id: "calendar.events.free", sequence: 2 }),
      act("c-p5", "read", word("workbench.catalog.assistant.find-contacts"), "failed", { capability_id: "contacts.people.search", reason: "not-authorized", sequence: 3 }),
      act("c-p6", "read", word("workbench.catalog.assistant.free-rooms"), "unknown", { capability_id: "rooms.availability.read", detail: word("workbench.catalog.assistant.no-room-response"), sequence: 4 }),
      act("c-p7", "suggest", word("workbench.catalog.assistant.create-event"), "completed", { capability_id: "calendar.events.create", sequence: 5 }),
    ],
    turns: [{ turn_id: "t-plan-2", kind: "assistant", text: word("workbench.catalog.assistant.plan-reply", "workbench.catalog.assistant-mixed.plan-reply"), at: at(4), sequence: 6 }],
    model: { model_id: "MiniMax-M2", window_tokens: 200000 },
    usage: { tokens: { input: 9200, output: 640, cached_input: 6000 }, coverage: { input: "reported", output: "reported", cached_input: "reported", cache_creation: "unknown", cost_usd: "unknown" }, context: { tokens: 41000, coverage: "reported" } },
  });
  const view = boardView(work, [first, latest], {
    reviews: [{ review_id: "rv-plan", version: "sample-plan", decisions: { approve: { available: true }, reject: { available: true } }, kind: "operation", run_id: "run-plan-2", summary: word("workbench.catalog.assistant.review-event"), requested_at: at(4),
      fields: [{ label: word("workbench.catalog.assistant.time"), value: word("workbench.catalog.assistant.friday") }, { label: word("workbench.catalog.assistant.attending"), value: word("workbench.catalog.assistant.attendees", "workbench.catalog.assistant-mixed.attendees") }, { label: word("workbench.catalog.assistant.place"), value: word("workbench.catalog.assistant.undecided") }] }],
    objects: [
      { relation: "result", subject: { kind: "artifact", id: "art-agenda" }, title: word("workbench.catalog.assistant.agenda"), recorded_revision: "1", current_revision: "1", state: "current", recorded_at: at(5), open: { surface: "artifacts", id: "art-agenda" } },
      { relation: "result", subject: { kind: "example.doc", id: "doc-outline" }, title: word("workbench.catalog.assistant.outline", "workbench.catalog.assistant-mixed.outline"), recorded_revision: "4", current_revision: "6", state: "changed", recorded_at: at(5), open: { surface: "example-docs", id: "doc-outline" } },
      { relation: "material", subject: { kind: "example.doc", id: "doc-usage" }, title: word("workbench.catalog.assistant.usage", "workbench.catalog.assistant-mixed.usage"), recorded_revision: "2", current_revision: "3", state: "changed", recorded_at: at(6), open: { surface: "example-docs", id: "doc-usage" } },
      { relation: "material", subject: { kind: "example.feed.item", id: "feed-week" }, title: word("workbench.catalog.assistant.feedback", "workbench.catalog.assistant-mixed.feedback"), recorded_revision: "1", current_revision: null, state: "missing", recorded_at: at(48) },
    ],
    undoable: [
      { undo_id: "u-todo", title: word("workbench.catalog.assistant.reserve-task"), state: "available", created_at: at(5) },
      { undo_id: "u-inbox", title: word("workbench.catalog.assistant.archive-mail"), state: "failed", created_at: at(30), detail: word("workbench.catalog.assistant.mail-off") },
    ],
    unsettled: [{ change_id: "s-feed", work_id: work.work_id, title: word("workbench.catalog.assistant.mark-read"), started_at: at(47), state: "pending" }],
    jobs: [
      { job_id: "j-research", node_id: "job.board-research", work_id: work.work_id, title: word("workbench.catalog.assistant.research"), state: "running", started_at: at(5) },
      { job_id: "j-dataset", node_id: "job.board-dataset", work_id: work.work_id, title: word("workbench.catalog.assistant.import-survey"), state: "failed", started_at: at(44), ended_at: at(40) },
    ],
    usage: { input: 17600, output: 600, cached_input: 0, tokens: 18200, rounds: 2, unreported_rounds: 0, coverage: { input: "reported", output: "reported", cached_input: "unknown" } },
    delegated: [{ work_id: "board-sub-interviews", title: word("workbench.catalog.assistant.interviews", "workbench.catalog.assistant-mixed.interviews"), state: "running", follow_ups: 1, created_at: "2026-10-02T09:12:00.000Z" }, { work_id: "board-sub-survey", title: word("workbench.catalog.assistant.survey", "workbench.catalog.assistant-mixed.survey"), state: "completed", follow_ups: 0, created_at: "2026-10-02T09:12:00.000Z" }],
  });
  const surroundings: AssistantWorkSurroundings = {
    environment: { scope: { kind: "project", project_id: BOARD_PROJECT_ID, title: word("workbench.catalog.assistant.project") } },
    connections: [
      { connection_id: "cal", title: "Google Calendar", account: "yijun@example.com", state: "connected", tools: "callable" },
      { connection_id: "wecom", title: word("workbench.catalog.assistant.wecom"), account: null, state: "needs-authorization", tools: "blocked" },
    ],
    tools: { executor: "assistant", callable: [{ provider: word("workbench.catalog.assistant.calendar"), count: 4 }, { provider: "Notebook", count: 6 }, { provider: "Checklist", count: 3 }],
      unavailable: { items: [{ title: word("workbench.catalog.assistant.find"), provider: word("workbench.catalog.assistant.contacts"), reason: word("workbench.catalog.assistant.unauthorized") }], next_cursor: null } },
    read_at: at(1),
  };
  return { view, surroundings };
}

const codeActivity = (word: SampleWord) => [
  act("c-c1", "file-read", "auth/session.ts", "completed", { sequence: 1 }), act("c-c2", "file-read", "auth/cookie.ts", "completed", { sequence: 2 }),
  act("c-c3", "file-search", "readCookie(", "completed", { sequence: 3 }), act("c-c4", "file-change", "auth/session.ts", "completed", { sequence: 4 }),
  act("c-c5", "command", "pnpm test auth", "failed", { detail: word("workbench.catalog.assistant.failed-tests"), sequence: 5 }), act("c-c6", "file-change", "auth/session.ts", "completed", { sequence: 6 }),
];

/** About code: an example plugin executor carries it, in a repository with a conflict; 「推进一步」 finishes the running command, then the round. */
function codingWork(word: SampleWord, at: Iso): { views: AssistantWorkView[]; surroundings: AssistantWorkSurroundings } {
  const work = boardWork(word, at, "board-coding", word("workbench.catalog.assistant.coding"), "running", 1, { executor: { kind: "plugin", plugin_id: SAMPLE_EXECUTOR_PLUGIN_ID, title: "Workshop", session_id: "cs-auth", mode: "execute" } });
  const activity = codeActivity(word);
  const text = word("workbench.catalog.assistant.code-request", "workbench.catalog.assistant-mixed.code-request");
  const reply = word("workbench.catalog.assistant.code-progress", "workbench.catalog.assistant-mixed.code-progress");
  const step = (state: AssistantActivity["state"]) => act("c-c7", "command", "pnpm test auth", state, { sequence: 7 });
  const stage = (activity: AssistantActivity[], more: Partial<AssistantRound> = {}) => round(at, "run-code-1", 9, {
    executor: "plugin", text, phase: "running", ended_at: null, activity, model: { model_id: "MiniMax-M2", window_tokens: 200000 },
    turns: [{ turn_id: "t-code-1", kind: "assistant", text: reply, at: at(7), sequence: 0 }], ...more,
  });
  const done = word("workbench.catalog.assistant.code-done", "workbench.catalog.assistant-mixed.code-done");
  const views = [
    boardView(work, [stage([...activity, step("started")])]),
    boardView({ ...work, revision: 4 }, [stage([...activity, step("completed"), act("c-c8", "file-change", "docs/auth.md", "started", { sequence: 8 })])]),
    boardView({ ...work, revision: 5, state: "completed" }, [stage([...activity, step("completed"), act("c-c8", "file-change", "docs/auth.md", "completed", { sequence: 8 })], {
      phase: "completed", ended_at: at(0), turns: [{ turn_id: "t-code-1", kind: "assistant", text: reply, at: at(7), sequence: 0 }, { turn_id: "t-code-2", kind: "assistant", text: done, at: at(0), sequence: 9 }] })]),
  ];
  const surroundings: AssistantWorkSurroundings = {
    environment: { scope: { kind: "project", project_id: BOARD_PROJECT_ID, title: word("workbench.catalog.assistant.project") },
      executor: { workspace: { name: "molis-auth", path: "~/code/molis-auth" } } },
    connections: [
      { connection_id: "github", title: "GitHub", account: "yijunw0212", state: "connected", tools: "callable" },
      { connection_id: "linear", title: "Linear", account: null, state: "needs-authorization", tools: "blocked" },
    ],
    tools: { executor: "plugin", callable: [{ provider: "GitHub MCP", count: 3 }], unavailable: { items: [{ title: "create_issue", provider: "Linear MCP", reason: word("workbench.catalog.assistant.disconnected") }], next_cursor: null } },
    read_at: at(1),
  };
  return { views, surroundings };
}

/**
 * The samples as the Host would answer them `now`, their words in `text`: times are relative, so a finished work is still fresh
 * when the frame opens.
 */
export function assistantBoardSamples(now: number, text?: BoardSampleText): AssistantBoardSamples {
  const word = boardSampleText(text);
  const at: Iso = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
  const plan = planWork(word, at), coding = codingWork(word, at), rest = boardFinishedWorks(word, at), cut = boardInterruptedWork(word, at);
  const others = [...rest, cut.view, ...boardDelegatedWorks(word, at, plan.view.work)];
  const views = [coding.views[0]!, plan.view, ...others];
  const modes = ([
    ["discuss", uiText.text("workbench.assistant-board-samples.mode-discuss")],
    ["plan", uiText.text("workbench.assistant-board-samples.mode-plan")],
    ["edit", uiText.text("workbench.assistant-board-samples.mode-edit")],
    ["execute", uiText.text("workbench.assistant-board-samples.mode-execute")],
    ["review", uiText.text("workbench.assistant-board-samples.mode-review")],
  ] as const).map(([id, title]) => ({ id, title }));
  const sample = {
    project: { id: BOARD_PROJECT_ID, title: word("workbench.catalog.assistant.project") },
    works: views.map((view) => view.work),
    views: Object.fromEntries(views.map((view) => [view.work.work_id, view])),
    surroundings: { [plan.view.work.work_id]: plan.surroundings, [coding.views[0]!.work.work_id]: coding.surroundings,
      ...Object.fromEntries(others.map((view) => [view.work.work_id, { ...plan.surroundings, connections: [], tools: { executor: "assistant" as const, callable: [], unavailable: { items: [], next_cursor: null } } }])) },
    next: { [coding.views[0]!.work.work_id]: coding.views.slice(1) },
    answered: { [rest[0]!.work.work_id]: boardAnswered(word, at, rest[0]!) },
    closed: { [cut.view.work.work_id]: cut.closed },
    recovery: { [cut.view.work.work_id]: cut.recovery },
    notifications: boardNotifications(word, at),
  };
  return { ...sample, executors: [{ plugin_id: SAMPLE_EXECUTOR_PLUGIN_ID, title: "Workshop", default_mode: "execute", session_kind: "example_workspace_session",
    modes, capability_ids: { "session.update": "example.workspace.session.update", "run.start": "example.workspace.run.start" } }] };
}

/**
 * The component board's Assistant frame (specs/visual-ui-experience VUX-39; VUX-08/09/10/13/18): the page
 * `/__ui/catalog/assistant` that the board's 助理信息与任务 section loads in an iframe. The resident Assistant is the shipped
 * island in the bar the workbench composes, with its panel, tabs and list of works, the side pane's six groups, the round's
 * steps, the composer, the context strip and the attachment path. What it reads is simulated: a stand-in for the Host
 * (`src/browser/board/assistant-frame.ts`) answers `/api/assistant` and the page's attention read from fixed works (`assistant-board-samples.ts`) that the
 * Host has drawn as it draws a real answer, refuses every write, and keeps the island's per-viewer state in memory, so the
 * frame never reaches a real work or changes what the workbench remembers on this computer.
 */
export interface AssistantFrameOptions {
  lang: WebLocale;
  /** The works' own words (the person's, the model's and what the Host and plugins wrote): a registered language or mixed. */
  text: BoardSampleText;
  /** What the stand-in Host does with a questionnaire's answer: takes it, or refuses it as the Runtime would (simulated). */
  answer: "ok" | "refused";
  /** The work open when the frame starts: not about code, about code, one cut off to be checked, one waiting out a rate limit, or a new one. */
  work: "plan" | "programming" | "check" | "limited" | "new";
}
export interface AssistantFramePorts {
  readText(text: string, values?: Record<string, string | number>): string;
  htmlLang(): string;
  /** The samples as the Host drew them (`drawAssistantReply`). */
  samples: AssistantBoardSamples & { refused: Record<string, unknown> };
}

const pick = <T extends string>(value: string | null, allowed: readonly T[]): T => (allowed as readonly string[]).includes(value ?? "") ? value as T : allowed[0]!;

/** Only known values are read; anything else is the first value, so the page never reflects what the query said. */
export function parseAssistantFrame(query: URLSearchParams): AssistantFrameOptions {
  const lang = pick(query.get("lang"), WEB_LOCALES);
  return { lang, text: pick(query.get("text"), [lang, ...WEB_LOCALES, "mixed"]),
    work: pick(query.get("work"), ["plan", "programming", "check", "limited", "new"] as const), answer: pick(query.get("answer"), ["ok", "refused"] as const) };
}

const WORK_IDS: Record<AssistantFrameOptions["work"], string | null> = { plan: "board-plan", programming: "board-coding", check: "board-sync", limited: "board-sub-interviews", new: null };

// The bar stands at the foot of the frame, as it does in the workbench, so the panel opens upwards into the room above it.
const FRAME_STYLES = `body.mw-asst-page{display:flex;flex-direction:column;margin:0;min-height:100vh;background:var(--desk,var(--wash));color:var(--ink)}`
  + `.mw-asst{flex:1;display:grid;align-content:start;gap:8px;padding:12px 16px}.mw-asst p{margin:0;color:var(--muted);font-size:12px}`
  + `.mw-asst-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.mw-asst-row [role=status]{color:var(--muted);font-size:12px}`;

export function renderMolisWorkAssistantSpecimen(options: AssistantFrameOptions, ports: AssistantFramePorts, appearance?: WorkbenchAppearance): string {
  const { readText } = ports;
  const bar = renderWorkbenchBar({ readText, escapeHtml, icon });
  const data = JSON.stringify({ samples: ports.samples, current: WORK_IDS[options.work], answer: options.answer }).replaceAll("<", "\\u003c");
  // The language switch updates these words in place before the island reads its mode choices again.
  const modeWords = ports.samples.executors.flatMap(offer => offer.modes.map(mode =>
    `<span data-asst-mode-word="${escapeHtml(offer.plugin_id + "/" + mode.id)}">${escapeHtml(mode.title)}</span>`)).join("");
  return `<!doctype html>
<html lang="${ports.htmlLang()}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(uiText.text("workbench.assistant-board-frame.assistant-specimen"))} · Molis Work</title>
  ${renderInlinePageText([catalogInlinePageText(options.lang)])}${renderLanguageHead(ports.htmlLang())}
  <script>${THEME_BOOTSTRAP_SCRIPT}</script>
  <link rel="stylesheet" href="/assets/molis-work-workbench.css">
  ${appearanceHead(appearance)}
  <style>${FRAME_STYLES}${studio.css}${CATALOG_FRAME_SCROLL}</style>
</head>
<body class="immersive-workbench mw-asst-page" data-ui-skin="${studio.scope}">
  <script>${studio.script}</script>
  ${renderIconSprite()}
  <main class="mw-asst" data-asst-frame-page data-work="${options.work}" data-text="${options.text}" data-answer="${options.answer}">
    <p data-asst-note>${escapeHtml(uiText.text("workbench.assistant-board-frame.simulated-works-turns-host-s-answers-fixed-samples"))}</p>
    <div class="mw-asst-row">
      <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-asst-attach>${escapeHtml(uiText.text("workbench.assistant-board-frame.bring-three-files-simulated"))}</button>
      <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-asst-advance>${escapeHtml(uiText.text("workbench.assistant-board-frame.move-one-step-simulated"))}</button>
      <span role="status" data-asst-state></span>
    </div>
  </main>
  ${bar}
  <div class="mw-toast toast" data-toast role="status" aria-live="polite"></div>
  <div hidden>${modeWords}</div>
  <script type="application/json" id="mw-asst-data">${data}</script>
  <script>${UI_REQUEST_CLIENT_SCRIPT}${VISUAL_FOUNDATION_CLIENT_SCRIPT}${DROP_ZONE_CLIENT_SCRIPT}${COMPOSER_LOADER_CLIENT_SCRIPT}</script>
  <script>${ASSISTANT_FRAME_SCRIPT}({ interaction: (${INTERACTION_CLIENT_SCRIPT_TYPED_DATES}), receipts: (${INPUT_RECEIPTS_CLIENT_SCRIPT}) });</script>
</body>
</html>`;
}

/** The frame's stand-in Host and driver, written in `src/browser/board/assistant-frame.ts` and bundled into `dist/` when the package builds. */
const ASSISTANT_FRAME_SCRIPT = readFileSync(new URL("./board-assistant-frame.js", import.meta.url), "utf8").trim();

/**
 * The component board's 助理信息与任务 section (specs/visual-ui-experience VUX-39): the shipped Assistant in its own frame
 * (`assistant-board-frame.ts`) on fixed works, one parameter at a time — the interface language, the work open (not about
 * code, about code, one cut off to be checked, or a new one) and the container (a wide window shows the side pane beside the conversation, a narrower
 * one as a drawer). The strip is read by the board's one strip program, which the 条件与状态 section carries.
 */
type Say = (text: string, values?: Record<string, string | number>) => string;

const assistantParams = (say: Say): readonly BoardFrameParam[] => [
  ["lang", say("workbench.context-onboarding.language-2"), WORKBENCH_LANGUAGES.languages.map(row => [row.tag, row.name] as const)],
  ["text", say("workbench.assistant-board-specimens.body-language"), [...WORKBENCH_LANGUAGES.languages.map(row => [row.tag, row.name] as const), ["mixed", say("workbench.assistant-board-specimens.mixed")]]],
  ["work", say("workbench.assistant-dock.open-work"), [["plan", say("workbench.assistant-board-specimens.non-programming-waiting-for-you-to-confirm")], ["programming", say("workbench.assistant-board-specimens.programming-running")], ["check", say("workbench.assistant-board-specimens.interrupted-to-be-checked")], ["limited", say("workbench.assistant-board-specimens.rate-limited-waiting-to-retry")], ["new", say("workbench.assistant-dock.new-work")]]],
  ["answer", say("workbench.assistant-board-specimens.answering-the-questionnaire"), [["ok", say("workbench.assistant-board-specimens.taken")], ["refused", say("workbench.assistant-board-specimens.refused-simulated")]]],
  ["width", say("workbench.assistant-board-specimens.container"), [["1280", say("workbench.assistant-board-specimens.wide-window")], ["760", say("workbench.assistant-board-specimens.one-split-pane")], ["390", say("workbench.account-management.phone")]]],
];

export function renderAssistantBoardSection(say: Say, lang: WebLocale = DEFAULT_WEB_LOCALE): string {
  return `<section class="mw-catalog__section" id="assistant" data-primitive="assistant"><h2>${escapeHtml(say("workbench.primitive-catalog.assistant-information-works"))}</h2>
    <div class="mw-cond-params" data-asst-params>${assistantParams(say).map((one) => boardFrameParam(one, one[0] === "lang" || one[0] === "text" ? lang : undefined)).join("")}</div>
    <div class="mw-asst-stage"><iframe class="mw-asst-frame" data-asst-frame src="/__ui/catalog/assistant?lang=${lang}&amp;text=${lang}&amp;work=plan&amp;answer=ok" title="${escapeHtml(say("workbench.assistant-board-frame.assistant-specimen"))}" style="width:1280px" loading="lazy"></iframe></div>
  </section>`;
}

export const ASSISTANT_SECTION_STYLES = `.mw-asst-stage{width:100%;contain:inline-size;overflow-x:auto;border-radius:var(--r-sheet)}`
  + `.mw-asst-frame{display:block;height:880px;border:0;border-radius:var(--r-sheet);box-shadow:var(--sheet-shadow)}`;
