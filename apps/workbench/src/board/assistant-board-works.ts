import type { SampleWord } from "./assistant-board-text.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantActivity, AssistantNotice, AssistantRecovery, AssistantRound, AssistantWork, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";

/**
 * The shapes the component board's Assistant samples are built from (assistant-board-samples.ts), and its four lighter works:
 * waiting on an answer, failed, stopped and done, so the list and the tabs show every state a work can be in beside the two
 * carried ones; a work whose round was cut off and has to be checked, the sub-tasks the plan handed on, and the notices the
 * bell shows. Fixed sample content, in the contract's shapes (specs/visual-ui-experience VUX-39).
 */
export const BOARD_PROJECT_ID = "board-sample";
const SCOPE = { kind: "project", project_id: BOARD_PROJECT_ID } as const;
/** An ISO time `minutesAgo` before the moment the samples are made. */
export type Iso = (minutesAgo: number) => string;

export const act = (call_id: string, verb: string, target: string, state: AssistantActivity["state"], more: Partial<AssistantActivity> = {}): AssistantActivity =>
  ({ call_id, verb, target, state, ...more });
export const round = (at: Iso, run_id: string, minutesAgo: number, more: Partial<AssistantRound>): AssistantRound => ({
  run_id, text: "", materials: [], context: null, started_at: at(minutesAgo), phase: "completed", turns: [], activity: [], awaiting_input: [], ended_at: at(minutesAgo - 2), ...more,
});
export const boardWork = (word: SampleWord, at: Iso, work_id: string, title: string, state: AssistantWork["state"], minutesAgo: number, more: Partial<AssistantWork> = {}): AssistantWork => ({
  work_id, executor: { kind: "assistant" }, revision: 3, title, scope: SCOPE, scope_title: word("workbench.catalog.assistant.project"), origin: { surface: "home", title: word("workbench.catalog.assistant.home") },
  state, session_id: "session-" + work_id, draft: "", draft_revision: 1, created_at: at(minutesAgo + 60), updated_at: at(minutesAgo), archived: false, ...more,
});
export const boardView = (work: AssistantWork, rounds: AssistantRound[], more: Partial<AssistantWorkView> = {}): AssistantWorkView =>
  ({ work, rounds, reviews: [], cards: [], objects: [], ...more });
const said = (at: Iso, id: string, minutesAgo: number, text: string, sequence = 2) => ({ turn_id: id, kind: "assistant" as const, text, at: at(minutesAgo), sequence });

/**
 * The question 「给王一骏回邮件」 waits on: a questionnaire with one choice (a recommended option and room for another), a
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

export function boardFinishedWorks(word: SampleWord, at: Iso): AssistantWorkView[] {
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

/** What 「给王一骏回邮件」 becomes once its question is answered: the round goes on and ends with the draft. */
export function boardAnswered(word: SampleWord, at: Iso, asking: AssistantWorkView): AssistantWorkView {
  const [latest] = asking.rounds;
  return boardView({ ...asking.work, revision: asking.work.revision + 1, state: "completed", updated_at: at(0) }, [{ ...latest!, phase: "completed", ended_at: at(0), awaiting_input: [],
    activity: [...latest!.activity.map((one) => one.verb === "ask" ? { ...one, state: "completed" as const } : one), act("c-r3", "suggest", word("workbench.catalog.assistant.draft"), "completed", { capability_id: "mail.drafts.create", sequence: 4 })],
    turns: [...latest!.turns, said(at, "t-reply-2", 0, word("workbench.catalog.assistant.draft-ready", "workbench.catalog.assistant-mixed.draft-ready"), 5)] }]);
}

/** Two sub-tasks the plan handed to works of their own: one still running (its model call rate-limited, the runtime waiting ten minutes to retry), one done. */
export function boardDelegatedWorks(word: SampleWord, at: Iso, parent: AssistantWork): AssistantWorkView[] {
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
export function boardInterruptedWork(word: SampleWord, at: Iso): { view: AssistantWorkView; recovery: AssistantRecovery; closed: AssistantWorkView } {
  const work = boardWork(word, at, "board-sync", word("workbench.catalog.assistant.share", "workbench.catalog.assistant-mixed.share"), "needs-check", 40);
  const cut = round(at, "run-sync-1", 42, {
    text: word("workbench.catalog.assistant.share-request", "workbench.catalog.assistant-mixed.share-request"), phase: "unknown", ended_at: null,
    activity: [act("c-y1", "change", word("workbench.catalog.assistant.follow-up"), "completed", { capability_id: "example.todo.items.create", sequence: 1 }),
      act("c-y2", "change", word("workbench.catalog.assistant.send"), "unknown", { capability_id: "mail.messages.send", sequence: 2 })],
  });
  const view = boardView(work, [cut], { problem: { message: word("workbench.catalog.assistant.interrupted") } });
  const recovery: AssistantRecovery = { blockers: [], rounds: [{ run_id: cut.run_id, version: 1, can_close: true, blockers: [], operations: [
    { summary: word("workbench.catalog.assistant.follow-up"), outcome: "completed" }, { summary: word("workbench.catalog.assistant.send"), outcome: "unknown" },
    { summary: word("workbench.catalog.assistant.update-event"), outcome: "failed" }, { summary: word("workbench.catalog.assistant.update-outline"), outcome: "not-dispatched" }] }] };
  const closed = boardView({ ...work, revision: work.revision + 1, state: "stopped", updated_at: at(0) }, [{ ...cut, phase: "stopped", stop_reason: word("workbench.catalog.assistant.checked"), ended_at: at(0) }]);
  return { view, recovery, closed };
}

/** What the bell holds: a decision and a failure first, a reminder that came due, news folded below, one held by a rule. */
export function boardNotices(word: SampleWord, at: Iso): AssistantNotice[] {
  const notice = (notice_id: string, kind: AssistantNotice["kind"], work_id: string | undefined, work_title: string, text: string, minutesAgo: number, more: Partial<AssistantNotice> = {}): AssistantNotice =>
    ({ notice_id, kind, ...(work_id ? { work_id } : {}), work_title, text: { original: text }, created_at: at(minutesAgo), ...more });
  return [
    notice("n-plan", "needs-decision", "board-plan", word("workbench.catalog.assistant.plan", "workbench.catalog.assistant-mixed.plan"), word("workbench.catalog.assistant.notice-plan"), 4),
    notice("n-digest", "failed", "board-digest", word("workbench.catalog.assistant.digest"), word("workbench.catalog.assistant.notice-digest"), 25),
    notice("n-room", "reminder", undefined, "Checklist", word("workbench.catalog.assistant.notice-room"), 1, { open: { surface: "example-todo", id: "todo-room", title: word("workbench.catalog.assistant.reserve"), project_id: BOARD_PROJECT_ID } }),
    notice("n-weekly", "completed", "board-weekly", word("workbench.catalog.assistant.weekly", "workbench.catalog.assistant-mixed.weekly"), word("workbench.catalog.assistant.notice-weekly"), 12),
    notice("n-review", "material", "board-coding", word("workbench.catalog.assistant.coding"), word("workbench.catalog.assistant.notice-comment"), 9, { held: { rule_id: "rule-focus", kind: "quiet", label: word("workbench.catalog.assistant.focus") } }),
  ];
}
