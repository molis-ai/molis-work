import type { AssistantActivity, AssistantExecutorOffer, AssistantNotice, AssistantRecovery, AssistantRound, AssistantWork, AssistantWorkSurroundings, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  BOARD_PROJECT_ID, act, boardAnswered, boardDelegatedWorks, boardFinishedWorks, boardInterruptedWork, boardNotices, boardView, boardWork, round, type Iso,
} from "./assistant-board-works.js";
import { boardSampleText, type BoardSampleText, type SampleWord } from "./assistant-board-text.js";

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
  /** What the bell holds when the frame opens. */
  notices: AssistantNotice[];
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

const codeSteps = (word: SampleWord, states: Array<"pending" | "in-progress" | "done">) => [word("workbench.catalog.assistant.read-session", "workbench.catalog.assistant-mixed.read-session"), word("workbench.catalog.assistant.old-format", "workbench.catalog.assistant-mixed.old-format"), word("workbench.catalog.assistant.run-tests", "workbench.catalog.assistant-mixed.run-tests"), word("workbench.catalog.assistant.update-docs", "workbench.catalog.assistant-mixed.update-docs")].map((text, index) => ({ id: "s" + (index + 1), text, state: states[index]! }));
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
  const stage = (activity: AssistantActivity[], steps: Array<"pending" | "in-progress" | "done">, more: Partial<AssistantRound> = {}) => round(at, "run-code-1", 9, {
    executor: "plugin", text, phase: "running", ended_at: null, activity, steps: codeSteps(word, steps), model: { model_id: "MiniMax-M2", window_tokens: 200000 },
    turns: [{ turn_id: "t-code-1", kind: "assistant", text: reply, at: at(7), sequence: 0 }], ...more,
  });
  const done = word("workbench.catalog.assistant.code-done", "workbench.catalog.assistant-mixed.code-done");
  const views = [
    boardView(work, [stage([...activity, step("started")], ["done", "done", "in-progress", "pending"])]),
    boardView({ ...work, revision: 4 }, [stage([...activity, step("completed"), act("c-c8", "file-change", "docs/auth.md", "started", { sequence: 8 })], ["done", "done", "done", "in-progress"])]),
    boardView({ ...work, revision: 5, state: "completed" }, [stage([...activity, step("completed"), act("c-c8", "file-change", "docs/auth.md", "completed", { sequence: 8 })], ["done", "done", "done", "done"], {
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
    notices: boardNotices(word, at),
  };
  return { ...sample, executors: [{ plugin_id: SAMPLE_EXECUTOR_PLUGIN_ID, title: "Workshop", default_mode: "execute", session_kind: "example_workspace_session",
    modes, capability_ids: { "session.update": "example.workspace.session.update", "run.start": "example.workspace.run.start" } }] };
}
