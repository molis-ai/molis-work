import { escapeHtml as esc, renderButton, renderStateRing, conversationTaskLines, escapeHtml, foldTaskLines, icon, renderCommandRecord, renderRecordPath, renderRecordSteps, renderRecordTabs, renderBoardFoot, renderStepWork, renderTaskBoard, renderTaskGlance, renderTaskMark, type PluginIconName, type BoardHand, type TaskLine, type TaskLineState, type TaskWorker, renderSlider, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import { specimen, type CatalogSay, section } from "./catalog-parts.js";
import type { AgentBoardHolder, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderBarCircles, renderBarTools, renderCapsule, renderSideBlock, renderSideColumn, renderTextDirectory, renderComposerStrip, renderToggleGroup } from "@molis-ai/molis-work-design-system";
import { composerLabelsIn } from "./catalog-language.js";

/** CUI-07/11. Same title, different editions. Only the authorised paragraphs exist in the document. */
function weeklyReport(say: CatalogSay): string {
  const report = say("workbench.catalog-board.weekly.report"), cost = say("workbench.catalog-board.weekly.expense");
  const editions = [report + " · v2", report + " · v1", cost];
  const issue = say("workbench.catalog-board.weekly.issue");
  const chip = (name: string, source: number) => renderButton({ label: name, variant: "secondary", icon: "file", attrs: {
    "data-weekly-id": source, "aria-label": say("workbench.assistant-source.preview", { name: editions[source]! }),
  } });
  const claim = (text: string, source: number, quote: number) => `<span>${esc(text)}</span><button class="mw-citation" type="button" data-weekly-id="${source}" data-quote="${quote}" aria-label="${esc(say("workbench.assistant-source.preview", { name: editions[source]! }))}">${source + 1}</button>`;
  const sources = [2, 1].map((count, id) => renderButton({ label: editions[id]!, variant: "ghost", attrs: {
    "data-weekly-list": id, "aria-label": say("workbench.assistant-source.jump", { name: editions[id]!, count }),
  } })).join("");
  const original = (id: number, paragraphs: string[]) => `<article data-weekly-original="${id}" hidden>
    <h3>${esc(editions[id]!)}</h3>${paragraphs.map(p => `<p>${esc(p)}</p>`).join("")}</article>`;
  const verified = say("workbench.catalog-board.weekly.verified");
  return specimen(esc(say("workbench.catalog-board.weekly.caption")), `<div data-weekly
      data-loading="${esc(say("workbench.assistant-source.loading"))}" data-open="${esc(say("workbench.assistant-source.open"))}"
      data-close="${esc(say("workbench.assistant-source.close"))}" data-failed="${esc(say("workbench.assistant-source.failed"))}">
    <div class="mw-ws-sheet" data-weekly-main><div class="mw-ws-record">
      <div class="mw-ws-asked"><p>${esc(say("workbench.catalog-board.weekly.ask"))}</p></div>
      <div class="mw-weekly-chips">${chip(report, 0)}${chip(report, 1)}${chip(cost, 2)}</div>
      <details class="mw-weekly-process"><summary><span data-running>${renderStateRing({ state: "running" })}${esc(say("workbench.catalog-board.weekly.current"))}</span><span data-completed hidden>${esc(say("workbench.catalog-board.weekly.done"))}</span></summary>
        <div>${esc(editions[0]!)} · ${esc(verified)}</div><div>${esc(editions[1]!)} · ${esc(verified)}</div>
        <div><span data-unread>${esc(cost)}</span> · <span data-problem>${esc(issue)}</span></div>
      </details>
      <p>${claim(say("workbench.catalog-board.weekly.first"), 0, 1)}</p>
      <p>${claim(say("workbench.catalog-board.weekly.second"), 0, 3)}${claim(say("workbench.catalog-board.weekly.older"), 1, 0)}</p>
      <p>${esc(say("workbench.catalog-board.weekly.missing"))}</p>
      <details class="mw-weekly-sources"><summary>${esc(say("workbench.assistant-source.cited"))}</summary>${sources}
        <div>${esc(say("workbench.assistant-source.attached"))} · ${chip(cost, 2)}</div>
      </details>
      <p data-completed hidden>${esc(say("workbench.catalog-board.weekly.note"))}</p>
    </div></div>
    <aside class="mw-ws-sheet" hidden>
      <header class="mw-ws-head">${renderButton({ label: say("workbench.assistant-source.back"), icon: "back", variant: "ghost" })}</header>
      <div class="mw-ws-record">
        ${original(0, [say("workbench.catalog-board.weekly.before"), say("workbench.catalog-board.weekly.published"), say("workbench.catalog-board.weekly.after"), say("workbench.catalog-board.weekly.activation")])}
        ${original(1, [say("workbench.catalog-board.weekly.all")])}
      </div>
    </aside>
  </div>`);
}

const WEEKLY_STYLES = `
  [data-weekly] {
    container-type: inline-size; position: relative; display: flex; width: 100%; gap: 12px; height: min(520px, 78dvh);
    > .mw-ws-sheet { flex: 1; }
    > aside { max-width: 340px; }
    [data-weekly-main] > .mw-ws-record { padding-top: 22px; }
    article > p { margin-block: 16px; }
    .mw-weekly-chips { display: flex; flex-wrap: wrap; gap: 6px; justify-content: end; }
    details { color: var(--muted); font-size: 12px; }
    summary { cursor: pointer; min-block-size: 24px; }
    [data-running] svg { width: 20px; height: 20px; margin-inline-end: 6px; vertical-align: middle; }
    .mw-weekly-process summary, [data-problem] { color: var(--tone-attention); }
    details > div { padding: 4px 12px; }
    @media (pointer: coarse) { summary { min-block-size: 44px; align-content: center; } }
    @container (width < 680px) { > aside { position: absolute; inset: 0; max-width: none; } }
  }
`;

// 「工作台骨架」: the workbench's frame as decision 101 draws it, and the task board that goes with a conversation (91-2T). The
// prototype is docs/design/whole-product; these are the same parts drawn by the SDK and the design system, so the batches that
// build them into the product (91B-1, 91-3, 91-4) take them from here. The scene is the prototype's: one screening to prepare.

const EDITOR: TaskWorker = { icon: "edit", tone: "purple" }, ASSISTANT: TaskWorker = { icon: "sparkles" }, DEVELOPER: TaskWorker = { icon: "code", tone: "blue" };
const caption = (text: string) => escapeHtml(text);

function stateLabel(say: CatalogSay, state: TaskLineState): string {
  switch (state) {
    case "done": return say("workbench.catalog-board.ws.state-done");
    case "running": return say("workbench.catalog-board.ws.state-running");
    case "waiting": return say("workbench.catalog-board.ws.state-waiting");
    case "failed": return say("workbench.catalog-board.ws.state-failed");
    case "held": return say("workbench.catalog-board.ws.state-held");
    case "checking": return say("workbench.catalog-board.ws.state-checking");
    case "skipped": return say("workbench.catalog-board.ws.state-skipped");
    case "queued": return say("workbench.catalog-board.ws.state-queued");
    case "unknown": return say("workbench.catalog-board.ws.state-unknown");
  }
}
/** A line of the sample: the word a state needs beside the name is the state's own, so only a running task is given a note. */
function line(say: CatalogSay, id: string, state: TaskLineState, name: string, more: Partial<TaskLine> = {}): TaskLine {
  const spoken = state === "waiting" || state === "failed" || state === "held" || state === "checking" || state === "skipped" || state === "unknown";
  return { id, state, name, stateLabel: stateLabel(say, state), ...(spoken ? { note: stateLabel(say, state) } : {}), opens: state !== "queued" && state !== "skipped", attrs: { "data-ws-open": id }, ...more };
}

const eveningTasks = (say: CatalogSay, current = ""): TaskLine[] => [
  line(say, "notice", "done", say("workbench.catalog-board.ws.task-notice")),
  line(say, "guide", "waiting", say("workbench.catalog-board.ws.task-guide"), { attrs: { "data-ws-ask": true } }),
  line(say, "reminder", "running", say("workbench.catalog-board.ws.task-reminder"), { worker: EDITOR, note: say("workbench.catalog-board.ws.minutes", { n: 2 }), current: current === "reminder" }),
  line(say, "phones", "running", say("workbench.catalog-board.ws.task-phones"), { worker: ASSISTANT, note: "11/18", current: current === "phones" }),
  line(say, "page", "running", say("workbench.catalog-board.ws.task-page"), {
    worker: DEVELOPER, current: current === "page", children: [
      line(say, "page-find", "done", say("workbench.catalog-board.ws.task-page-find"), { opens: false }),
      line(say, "page-change", "running", say("workbench.catalog-board.ws.task-page-change"), { worker: DEVELOPER, note: say("workbench.catalog-board.ws.minutes", { n: 1 }), opens: false }),
      line(say, "page-phone", "queued", say("workbench.catalog-board.ws.task-page-phone")),
    ],
  }),
  line(say, "send", "queued", say("workbench.catalog-board.ws.task-send")),
];

function longTasks(say: CatalogSay): TaskLine[] {
  const still = (id: string, state: TaskLineState, name: string, more: Partial<TaskLine> = {}) => line(say, id, state, name, { opens: false, ...more });
  const stage = (id: string, state: TaskLineState, name: string, children: TaskLine[]) => still(id, state, name, { phase: true, children, ...(state === "running" ? { note: `${children.filter(child => child.state === "done").length}/${children.length}` } : {}) });
  const some = (id: string, state: TaskLineState) => [1, 2, 3, 4].map(n => still(`${id}${n}`, state, String(n)));
  return [
    stage("map", "done", say("workbench.catalog-board.ws.long-map"), some("map", "done")),
    stage("plan", "done", say("workbench.catalog-board.ws.long-plan"), some("plan", "done")),
    stage("build", "running", say("workbench.catalog-board.ws.long-build"), [
      still("split", "done", say("workbench.catalog-board.ws.long-split")), still("fill", "done", say("workbench.catalog-board.ws.long-fill")), still("access", "done", say("workbench.catalog-board.ws.long-access")),
      still("api", "running", say("workbench.catalog-board.ws.long-api"), { worker: DEVELOPER, children: [
        still("field", "done", say("workbench.catalog-board.ws.long-field")),
        still("migrate", "running", say("workbench.catalog-board.ws.long-migrate"), { worker: DEVELOPER, note: "12/14" }),
        still("undo", "queued", say("workbench.catalog-board.ws.long-undo")),
      ] }),
      still("notes", "running", say("workbench.catalog-board.ws.long-notes"), { worker: EDITOR, note: say("workbench.catalog-board.ws.minutes", { n: 1 }) }),
      still("hold", "waiting", say("workbench.catalog-board.ws.long-hold")),
      still("alerts", "queued", say("workbench.catalog-board.ws.long-alerts")), still("redirect", "queued", say("workbench.catalog-board.ws.long-redirect")),
    ]),
    stage("join", "queued", say("workbench.catalog-board.ws.long-join"), some("join", "queued")),
    stage("release", "queued", say("workbench.catalog-board.ws.long-release"), some("release", "queued")),
  ];
}
const folded = (say: CatalogSay, lines: readonly TaskLine[], opened: Readonly<Record<string, boolean>> = {}) =>
  foldTaskLines(lines, { opened, finished: n => say("workbench.catalog-board.ws.finished", { n }), finishedLabel: stateLabel(say, "done"), finishedAttrs: () => ({ "data-ws-unfold": true }) });

const boardLabel = (say: CatalogSay) => say("workbench.catalog-board.ws.tasks-title");

/**
 * The same evening as the Host gives it: a conversation board on which the AI wrote only each task's title. Who holds a task,
 * where it stands and since when are the Host's facts, and the lines come from them, not from words written for the board. With `hand` the
 * person can change it: what nobody has begun opens its changes under its line, and a new step is written at the end.
 */
function hostBoard(say: CatalogSay, hand?: BoardHand): string {
  const now = Date.UTC(2026, 11, 15, 14, 32), self = { kind: "session", relation: "self", session_id: "evening" } as const, ai = "ai" as const;
  const attempt = (session_id: string) => ({ session_id });
  const view: AgentConversationBoardView = { session_id: "evening", version: 12, tasks: [
    { id: "notice", generation: 1, title: say("workbench.catalog-board.ws.task-notice"), title_from: ai, state: "done", holder: self, attempt: attempt("evening") },
    { id: "guide", generation: 1, title: say("workbench.catalog-board.ws.task-guide"), title_from: ai, state: "waiting", holder: self, attempt: attempt("evening") },
    { id: "reminder", generation: 1, title: say("workbench.catalog-board.ws.task-reminder"), title_from: ai, state: "running", started_at_ms: now - 120_000,
      holder: { kind: "session", relation: "subtask", session_id: "editor", subagent_id: "editor", title: say("workbench.catalog-board.ws.role-editor") }, attempt: attempt("editor") },
    { id: "page", generation: 1, title: say("workbench.catalog-board.ws.task-page"), title_from: ai, state: "running", started_at_ms: now - 60_000,
      holder: { kind: "session", relation: "conversation", session_id: "coding", plugin_id: "coding" }, attempt: attempt("coding") },
    // A session of another tool the person follows here (115-6), whose tool cannot say whether it is running.
    { id: "layout", generation: 1, title: say("workbench.catalog-board.ws.task-external"), title_from: "host", state: "unknown", holder: { kind: "external", entry_id: "codex", session_key: "xs_sample", open: { surface: "sessions", id: "xs_sample" } } },
    // One of a project whose sessions the person follows (115-12): the tool is named, and what came since they last looked is counted.
    { id: "followed", generation: 1, title: say("workbench.catalog-board.ws.task-followed"), title_from: "host", state: "held", holder: { kind: "external", entry_id: "claude-code", session_key: "xs_followed", open: { surface: "sessions", id: "xs_followed" }, tool: "Claude Code", new_count: 2 } },
    { id: "send", generation: 1, title: say("workbench.catalog-board.ws.task-send"), title_from: ai, state: "queued", after: ["reminder"], ...(hand ? { changeable: true as const } : {}) },
  ] };
  const worker = (holder: AgentBoardHolder): TaskWorker | undefined => holder.kind === "external" ? { icon: "terminal" } : holder.kind !== "session" ? undefined
    : holder.relation === "subtask" ? EDITOR : holder.relation === "conversation" ? DEVELOPER : ASSISTANT;
  const states: TaskLineState[] = ["done", "running", "waiting", "failed", "held", "checking", "skipped", "queued", "unknown"];
  const words = { states: Object.fromEntries(states.map(state => [state, stateLabel(say, state)])) as Record<TaskLineState, string>,
    elapsed: (ms: number) => say("workbench.catalog-board.ws.minutes", { n: Math.max(1, Math.round(ms / 60_000)) }), fresh: (n: number) => say("workbench.catalog-board.ws.fresh", { n }) };
  return renderTaskBoard({ label: boardLabel(say), lines: folded(say, conversationTaskLines(view, { words, worker, now, ...(hand ? { hand } : {}) })), ...(hand ? { foot: renderBoardFoot(hand, view.tasks) } : {}) });
}
const eveningBoard = (say: CatalogSay, current = "") => renderTaskBoard({ label: boardLabel(say), lines: eveningTasks(say, current) });

/** The task board alone: an ordinary evening's, a long job's, every mark, and what it says when it cannot be read or is out of date. */
export function taskBoardSection(say: CatalogSay): string {
  const pane = (body: string, wide = false) => `<div class="mw-ws-pane${wide ? " mw-ws-pane--wide" : ""}">${body}</div>`;
  const long = (opened: Readonly<Record<string, boolean>>, hidden: boolean) => `<div data-ws-long${hidden ? " hidden" : ""}>${renderTaskBoard({ label: boardLabel(say), lines: folded(say, longTasks(say), opened) })}</div>`;
  const states: TaskLineState[] = ["done", "running", "waiting", "failed", "held", "checking", "skipped", "queued", "unknown"];
  const marks = renderTaskBoard({ label: boardLabel(say), lines: states.map(state => line(say, `mark-${state}`, state, stateLabel(say, state), { note: "", opens: false, ...(state === "running" || state === "held" ? { worker: EDITOR } : {}) })) });
  const failure = { text: say("workbench.catalog-board.ws.unread"), action: renderButton({ label: say("workbench.catalog-board.ws.read-again"), variant: "secondary", size: "sm" }) };
  return section("task-board", say, `<div class="mw-catalog__specimens mw-ws-panes">
      ${specimen(caption(say("workbench.catalog-board.ws.spec-evening")), pane(eveningBoard(say)))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-host")), pane(hostBoard(say)))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-change")), pane(hostBoard(say, { at: "send", said: { text: say("common.board.saved") } })))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-step-work")), pane(renderStepWork({ title: say("workbench.catalog-board.ws.task-reminder"), who: say("workbench.catalog-board.ws.role-editor"), file: ({ path }) => ({ "data-ws-file": path }),
        work: { generation: 1, ended: "succeeded", files: [{ path: "notices/reminder.md", added_lines: 18, removed_lines: 4 }], commands: [{ command: "npm run check-links", end: 1, unpassed: true }, { command: "npm run check-links -- --fix", end: 0 }] } }), true))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-long")), pane(long({}, false) + long({ "build+": true }, true)))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-marks")), pane(marks))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-offline")), pane(renderTaskBoard({ label: boardLabel(say), lines: eveningTasks(say), offline: true, notice: say("workbench.catalog-board.ws.offline", { time: "14:32" }) })))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-unread")), pane(renderTaskBoard({ label: boardLabel(say), lines: [], failure })))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-glance")), pane(renderTaskGlance({ name: say("workbench.catalog-board.ws.task-reminder"), more: say("workbench.catalog-board.ws.more-running", { n: 2 }), stateLabel: stateLabel(say, "running"), worker: EDITOR }), true))}
    </div>`);
}

const said = (worker: TaskWorker, name: string, body: string) => `<div class="mw-ws-said"><span class="mw-ws-who">${icon(worker.icon)}</span><div><strong>${escapeHtml(name)}</strong>${body}</div></div>`;
const asked = (text: string, from = "") => `<div class="mw-ws-asked">${from ? `<small>${escapeHtml(from)}</small>` : ""}<p>${escapeHtml(text)}</p></div>`;

type Opened = { id: string; tab: string; html: string };
/** What opens from the board: one task done by a role in its own conversation, and one that is a script. */
function records(say: CatalogSay, root: string): Opened[] {
  const path = (name: string, fact: string, more = "") => renderRecordPath({
    label: say("workbench.catalog-board.ws.path-label"), steps: [{ label: root, attrs: { "data-ws-open": "" } }, { label: name }], fact,
    actions: `${renderButton({ label: say("workbench.catalog-board.ws.stop"), variant: "ghost", size: "sm" })}${more}`,
  });
  const reminder = say("workbench.catalog-board.ws.task-reminder"), phones = say("workbench.catalog-board.ws.task-phones"), page = say("workbench.catalog-board.ws.task-page");
  const editor = say("workbench.catalog-board.ws.role-editor"), developer = say("workbench.catalog-board.ws.role-developer"), done = stateLabel(say, "done"), running = stateLabel(say, "running");
  return [
    { id: "reminder", tab: reminder, html: path(reminder, `${editor} · ${say("workbench.catalog-board.ws.minutes", { n: 2 })}`)
      + asked(say("workbench.catalog-board.ws.reminder-ask"), say("workbench.catalog-board.ws.handed", { role: editor }))
      + said(EDITOR, editor, renderRecordSteps([{ text: say("workbench.catalog-board.ws.reminder-step-1"), state: "done", stateLabel: done }, { text: say("workbench.catalog-board.ws.reminder-step-2"), state: "running", stateLabel: running }]) + `<p>${escapeHtml(say("workbench.catalog-board.ws.reminder-draft"))}</p>`) },
    { id: "phones", tab: phones, html: path(phones, `${say("workbench.catalog-board.ws.role-assistant")} · 11/18`)
      + renderCommandRecord({ command: "python tools/check_phones.py volunteers.csv", lines: [say("workbench.catalog-board.ws.phones-1"), say("workbench.catalog-board.ws.phones-2"), say("workbench.catalog-board.ws.phones-3")], state: "running", stateLabel: running, summary: say("workbench.catalog-board.ws.phones-summary") }) },
    { id: "page", tab: page, html: path(page, developer, renderButton({ label: say("workbench.catalog-board.ws.open-in-coding"), variant: "secondary", size: "sm" }))
      + asked(say("workbench.catalog-board.ws.page-ask"), say("workbench.catalog-board.ws.handed", { role: developer }))
      + said(DEVELOPER, developer, renderRecordSteps([{ text: say("workbench.catalog-board.ws.page-step-1"), state: "done", stateLabel: done }, { text: say("workbench.catalog-board.ws.task-page-change"), state: "running", stateLabel: running }]) + `<p>${escapeHtml(say("workbench.catalog-board.ws.page-said"))}</p>`) },
  ];
}

/** A conversation with its tabs: the conversation first, then what was opened from the board. Every panel is here; the demo shows one. */
function conversation(say: CatalogSay, root: string, main: string, open = ""): string {
  const opened = records(say, root), close = (name: string) => say("workbench.catalog-board.ws.close", { name });
  const tabs = renderRecordTabs({ label: say("workbench.catalog-board.ws.tabs-label"), tabs: [{ id: "", label: say("workbench.catalog-board.ws.conversation"), current: open === "", attrs: { "data-ws-open": "" } },
    ...opened.map(one => ({ id: one.id, label: one.tab, current: open === one.id, attrs: { "data-ws-open": one.id }, close: { label: close(one.tab), attrs: { "data-ws-close": one.id } } }))] });
  const panel = (id: string, html: string) => `<div class="mw-ws-record" role="tabpanel" data-ws-panel="${id}"${id === open ? "" : " hidden"}>${html}</div>`;
  return `<header class="mw-ws-head" data-ws-tabs="${escapeHtml(open)}">${tabs}</header>${panel("", main)}${opened.map(one => panel(one.id, one.html)).join("")}`;
}
const eveningTalk = (say: CatalogSay) => asked(say("workbench.catalog-board.ws.talk-ask")) + said(ASSISTANT, say("workbench.catalog-board.ws.role-assistant"), `<p>${escapeHtml(say("workbench.catalog-board.ws.talk-said"))}</p>`);

/** A conversation and its board side by side: press a line and its own record opens in a tab of the conversation. */
export function recordTabsSection(say: CatalogSay): string {
  const root = say("workbench.catalog-board.ws.doc-guide");
  return section("record-tabs", say, `<div class="mw-catalog__specimens">
      ${specimen(caption(say("workbench.catalog-board.ws.spec-conversation")), `<div class="mw-ws-talk" data-ws-talk><div class="mw-ws-sheet">${conversation(say, root, eveningTalk(say), "reminder")}</div><div class="mw-ws-sheet mw-ws-board"><header class="mw-ws-head"><strong>${escapeHtml(boardLabel(say))}</strong></header>${eveningBoard(say, "reminder")}</div></div>`)}
      ${weeklyReport(say)}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-deep")), `<div class="mw-ws-pane mw-ws-pane--wide">${renderRecordPath({ label: say("workbench.catalog-board.ws.path-label"), steps: [{ label: say("workbench.catalog-board.ws.long-root"), attrs: {} }, { label: say("workbench.catalog-board.ws.long-build") }, { label: say("workbench.catalog-board.ws.long-api"), attrs: {} }, { label: say("workbench.catalog-board.ws.long-migrate") }], fact: "12/14" })}</div>`)}
    </div>`);
}

function directory(say: CatalogSay): string {
  const row = (label: string, more: { icon?: PluginIconName; live?: boolean; current?: boolean; mark?: string; attrs?: Record<string, string> } = {}) => ({ label, ...more });
  const mark = (state: TaskLineState, worker?: TaskWorker) => renderTaskMark({ state, label: stateLabel(say, state), plain: true, ...(worker ? { worker } : {}) });
  return renderTextDirectory({
    label: say("workbench.catalog-board.ws.directory-label"),
    top: [row(say("workbench.catalog-board.ws.home"), { icon: "home" }), row(say("workbench.catalog-board.ws.todo"), { icon: "list" }), row(say("workbench.catalog-board.ws.calendar"), { icon: "calendar" })],
    groups: [
      { label: say("workbench.catalog-board.ws.group-docs"), icon: "file", hue: "blue", rows: [row(say("workbench.catalog-board.ws.doc-guide"), { live: true, current: true, mark: mark("waiting"), attrs: { "data-ws-page": "doc" } }), row(say("workbench.catalog-board.ws.doc-volunteers"), { live: true }), row(say("workbench.catalog-board.ws.doc-rain"))] },
      { label: "Coding", icon: "code", hue: "mint", rows: [row(say("workbench.catalog-board.ws.code-picker"), { live: true, mark: mark("running") }), row(say("workbench.catalog-board.ws.code-mail"))] },
      { label: say("workbench.catalog-board.ws.group-tables"), icon: "database", hue: "orange", rows: [row(say("workbench.catalog-board.ws.table-signups")), row(say("workbench.catalog-board.ws.table-kit"))] },
    ],
  });
}

const TOOLS = ["shelf", "idea", "files", "browser", "computer", "people"] as const;
const TOOL_ICONS = { shelf: "library", idea: "idea", files: "folder", browser: "globe", computer: "system", people: "message" } as const;
function toolLabel(say: CatalogSay, id: typeof TOOLS[number]): string {
  switch (id) {
    case "shelf": return say("workbench.catalog-board.ws.tool-shelf");
    case "idea": return say("workbench.catalog-board.ws.tool-idea");
    case "files": return say("workbench.catalog-board.ws.tool-files");
    case "browser": return say("workbench.catalog-board.ws.tool-browser");
    case "computer": return say("workbench.catalog-board.ws.tool-computer");
    case "people": return say("workbench.catalog-board.ws.tool-people");
  }
}
const barTools = (say: CatalogSay, on: readonly string[] = [], live = false) => renderBarTools({ label: say("workbench.catalog-board.ws.tools-label"), items: TOOLS.map(id => ({ icon: TOOL_ICONS[id], label: toolLabel(say, id), on: on.includes(id), attrs: live ? { "data-ws-tool": id } : {} })) });
const barCircles = (say: CatalogSay) => renderBarCircles({ label: say("workbench.catalog-board.ws.circles-label"), items: [{ icon: "user", label: say("workbench.catalog-board.ws.circle-you"), dot: "news" }, { icon: "folder", label: say("workbench.catalog-board.ws.circle-project") }, { icon: "grid", label: say("workbench.catalog-board.ws.circle-plugins") }] });
/** One more circle while something waits to be published: how many, and in amber when some of it did not arrive. */
const barCirclesWaiting = (say: CatalogSay) => renderBarCircles({ label: say("workbench.catalog-board.ws.circles-label"), items: [{ icon: "upload", label: say("workbench.publishing.waiting-n", { n: 2 }), badge: { text: "2" } }, { icon: "upload", label: say("workbench.publishing.missing-n", { n: 1 }), badge: { text: "1", tone: "wait" } }] });
function capsule(say: CatalogSay, options: { state: "wait" | "run" | "idle"; next?: boolean; role?: boolean; value?: string }): string {
  const status = { wait: say("workbench.catalog-board.ws.status-wait", { n: 2 }), run: say("workbench.catalog-board.ws.status-run", { n: 3 }), idle: say("workbench.catalog-board.ws.status-idle") }[options.state];
  const step = (id: string, label: string) => ({ id, label, source: label });
  return renderCapsule({
    composer: { kind: "ai", labels: composerLabelsIn(say, say("workbench.common.assistant"), say("workbench.catalog-board.ws.attach")), placeholder: options.role ? say("workbench.catalog-board.ws.input-editor") : say("workbench.catalog-board.ws.input"),
      ...(options.value ? { text: options.value } : {}), ...(options.role ? { receiver: { label: say("workbench.catalog-board.ws.role-editor"), icon: "edit", resetLabel: say("workbench.catalog-board.ws.close", { name: say("workbench.catalog-board.ws.role-editor") }) } } : {}) },
    status: { state: options.state, label: status },
    ...(options.next ? { next: [step("next-1", say("workbench.catalog-board.ws.next-1")), step("next-2", say("workbench.catalog-board.ws.next-2"))] } : {}),
  });
}

/** In the personal space a row can be put aside without being opened, and says where it already went; in a project, what is new to look at. */
function directoryWithKeys(say: CatalogSay): string {
  const key = (pressed: boolean) => ({ icon: pressed ? "check" as const : "plus" as const, pressed, label: say("workbench.publishing.put") }), put = (label: string, pressed: boolean, note?: string, current = false) => ({ label, current, key: key(pressed), ...(note ? { note } : {}) });
  return renderTextDirectory({
    label: say("workbench.catalog-board.ws.directory-label"), top: [{ label: say("workbench.catalog-board.ws.home"), icon: "home" }],
    groups: [
      { label: say("workbench.catalog-board.ws.group-docs"), icon: "file", hue: "blue", rows: [put(say("workbench.catalog-board.ws.doc-guide"), false, undefined, true), put(say("workbench.catalog-board.ws.doc-volunteers"), true, say("workbench.publishing.in-projects", { n: 2 }))] },
      { label: say("workbench.publishing.from-personal"), icon: "home", rows: [{ label: say("workbench.catalog-board.ws.table-kit"), note: say("workbench.publishing.newer-short"), news: true }, { label: say("workbench.catalog-board.ws.table-signups"), note: say("workbench.publishing.withdrawn") }] },
    ],
  });
}

export function textDirectorySection(say: CatalogSay): string {
  return section("text-directory", say, `<div class="mw-catalog__specimens">${specimen(caption(say("workbench.catalog-board.ws.spec-directory")), `<div class="mw-ws-directory">${directory(say)}</div>`)}${
    specimen(caption(say("workbench.catalog-board.ws.spec-directory-keys")), `<div class="mw-ws-directory">${directoryWithKeys(say)}</div>`)}</div>`);
}

// A name in the list may be cut short, so each row takes keyboard focus and the shared tip shows it whole.
const list = (rows: readonly string[]) => `<ul class="mw-ws-list">${rows.map(row => `<li tabindex="0">${escapeHtml(row)}</li>`).join("")}</ul>`;
const block = (say: CatalogSay, id: string, title: string, body: string, more: { folded?: boolean; fill?: boolean; attrs?: Record<string, string | boolean> } = {}) => renderSideBlock({ id, title, body, closeLabel: say("workbench.catalog-board.ws.close", { name: title }), ...more });
const shelf = (say: CatalogSay) => list([say("workbench.catalog-board.ws.shelf-1"), say("workbench.catalog-board.ws.shelf-2"), say("workbench.catalog-board.ws.shelf-3")]);

/** The right column at two moments: the board with the whole height, and several blocks where the one left longest has become its name. */
export function sideColumnSection(say: CatalogSay): string {
  const column = (blocks: readonly string[]) => `<div class="mw-ws-column">${renderSideColumn({ label: say("workbench.catalog-board.ws.side-title"), blocks })}</div>`;
  return section("side-column", say, `<div class="mw-catalog__specimens"><div class="mw-ws-pair">
      ${specimen(caption(say("workbench.catalog-board.ws.spec-side-fill")), column([block(say, "tasks", boardLabel(say), eveningBoard(say), { fill: true })]))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-side-many")), column([block(say, "idea", toolLabel(say, "idea"), "", { folded: true }), block(say, "shelf", toolLabel(say, "shelf"), shelf(say)), block(say, "tasks", boardLabel(say), eveningBoard(say), { fill: true })]))}
    </div></div>`);
}

export function residentBarSection(say: CatalogSay): string {
  const stage = (body: string) => `<div class="mw-ws-capsule">${body}</div>`;
  return section("resident-bar", say, `<div class="mw-catalog__specimens">
      ${specimen(caption(say("workbench.catalog-board.ws.spec-bar")), `<div class="mw-ws-foot">${barCircles(say)}${capsule(say, { state: "wait" })}${barTools(say, ["shelf"])}</div>`)}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-bar-waiting")), `<div class="mw-ws-foot">${barCirclesWaiting(say)}</div>`)}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-bar-next")), stage(capsule(say, { state: "run", next: true })))}
      ${specimen(caption(say("workbench.catalog-board.ws.spec-bar-role")), stage(capsule(say, { state: "idle", role: true, value: say("workbench.catalog-board.ws.input-sample") })))}
    </div>`);
}

/** The whole frame, working: the directory, the tabs, a split, the blocks on the right, and a task opened in its conversation. */
export function workspaceFrameSection(say: CatalogSay): string {
  const button = (label: string, glyph: "sidebar" | "columns" | "plus", attrs: Record<string, string | boolean>) => renderButton({ label, icon: glyph, iconOnly: true, variant: "ghost", size: "sm", attrs: { title: label, ...attrs } });
  const talk = say("workbench.catalog-board.ws.talk-page"), guide = say("workbench.catalog-board.ws.doc-guide");
  const tab = (id: string, label: string, glyph: "file" | "message", on = false) => `<button type="button" class="mw-ws-tab" role="tab" aria-selected="${on}" data-ws-page="${id}">${icon(glyph)}<span>${escapeHtml(label)}</span></button>`;
  const doc = `<article class="mw-ws-doc"><h3>${escapeHtml(guide)}</h3><p>${escapeHtml(say("workbench.catalog-board.ws.doc-1"))}</p><div class="mw-ws-decision" data-ws-decision><p>${escapeHtml(say("workbench.catalog-board.ws.doc-2"))}</p><div>${renderButton({ label: say("workbench.catalog-board.ws.use-change"), variant: "primary" })}${renderButton({ label: say("workbench.catalog-board.ws.keep-original"), variant: "secondary" })}</div></div><p>${escapeHtml(say("workbench.catalog-board.ws.doc-3"))}</p></article>`;
  const blocks = TOOLS.map(id => block(say, id, toolLabel(say, id), id === "shelf" ? shelf(say) : `<p class="mw-ws-quiet">${escapeHtml(say("workbench.catalog-board.ws.block-sample", { name: toolLabel(say, id) }))}</p>`, { attrs: { hidden: true } }));
  return section("workspace-frame", say, `<div class="mw-catalog__specimens">${specimen(caption(say("workbench.catalog-board.ws.spec-frame")), `<div class="mw-ws-bench" data-ws-bench data-ws-talk>
      <div class="mw-ws-strip">${button(say("workbench.catalog-board.ws.directory-label"), "sidebar", { "data-ws-directory": true, "aria-expanded": "false" })}<div role="tablist" aria-label="${escapeHtml(say("workbench.catalog-board.ws.pages-label"))}">${tab("doc", guide, "file", true)}${tab("talk", talk, "message")}</div>${button(say("workbench.catalog-board.ws.split"), "columns", { "data-ws-split": true, "aria-pressed": "false" })}</div>
      <div class="mw-ws-body"><div class="mw-ws-dir" hidden>${directory(say)}</div>
        <main class="mw-ws-sheets"><div class="mw-ws-sheet" data-ws-sheet="doc">${doc}</div><div class="mw-ws-sheet" data-ws-sheet="talk" hidden>${conversation(say, guide, eveningTalk(say))}</div></main>
        ${renderSideColumn({ label: say("workbench.catalog-board.ws.side-title"), blocks: [...blocks, block(say, "tasks", boardLabel(say), eveningBoard(say), { fill: true, attrs: { hidden: true } })], attrs: { hidden: true } })}</div>
      <div class="mw-ws-foot">${barCircles(say)}${capsule(say, { state: "wait" })}${barTools(say, [], true)}</div>
    </div>`)}</div>`);
}

export const WORKSPACE_BOARD_STYLES = WEEKLY_STYLES + `
  .mw-ws-pane { width: min(100%, 304px); padding: 18px 20px 18px 26px; box-sizing: border-box; border-radius: 16px; background: var(--paper); box-shadow: var(--sheet-shadow); &.mw-ws-pane--wide { width: min(100%, 600px); } }
  .mw-ws-panes { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 304px), 1fr)); align-items: start; gap: 28px 20px; > .mw-catalog__specimen:has(.mw-ws-pane--wide) { grid-column: 1 / -1; } }
  .mw-ws-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 320px)); gap: 24px; }
  .mw-ws-directory { width: 228px; }
  .mw-ws-column { width: min(100%, 320px); height: 460px; > .mw-side-column { height: 100%; } }
  .mw-ws-list { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; > li { min-height: 34px; line-height: 34px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; &:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; border-radius: 6px; } } }
  .mw-ws-quiet { margin: 0; color: var(--muted); }
  .mw-ws-capsule { width: min(100%, 560px); }
  .mw-ws-foot { display: grid; grid-template-columns: minmax(max-content, 1fr) minmax(0, 560px) minmax(max-content, 1fr); align-items: center; gap: 12px; width: 100%; > :first-child { justify-self: end; } > :last-child { justify-self: end; } }
  .mw-ws-sheet { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; border-radius: var(--r-sheet); background: var(--paper); color: var(--ink); box-shadow: var(--sheet-shadow); &[hidden] { display: none; } }
  .mw-ws-head { flex: none; display: flex; align-items: center; min-height: 50px; padding: 0 12px; font-size: 13px; > strong { padding-inline-start: 14px; font-weight: var(--weight-title, 600); } }
  .mw-ws-record { flex: 1; display: flex; flex-direction: column; gap: 14px; min-height: 0; overflow: auto; padding: 0 22px 22px; font-size: 14px; line-height: 1.6; &[hidden] { display: none; } p { margin: 0; } > .mw-record-path { margin-inline-end: -10px; } }
  .mw-ws-asked { align-self: flex-end; max-width: 84%; text-align: end; > small { display: block; margin-bottom: 4px; color: var(--muted); font-size: 12.5px; } > p { display: inline-block; padding: 10px 16px; border-radius: 16px 16px 4px 16px; background: var(--rail); text-align: start; } }
  .mw-ws-said { display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 10px; strong { display: block; font-weight: var(--weight-title, 600); line-height: 22px; } .mw-record-steps { margin: 2px 0 8px; } }
  .mw-ws-who { display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--control-fill-hover); svg { width: 12px; height: 12px; } }
  .mw-ws-talk:not(.mw-ws-bench) { display: grid; grid-template-columns: minmax(0, 680px) minmax(0, 290px); gap: 10px; width: 100%; > .mw-ws-sheet { height: 400px; } > .mw-ws-board > .mw-tasks { flex: 1; min-height: 0; overflow: auto; padding: 4px 18px 18px 26px; } }
  .mw-ws-bench {
    container: bench / inline-size; display: grid; grid-template-rows: 48px minmax(0, 1fr) auto; width: 100%; height: 640px; box-sizing: border-box; overflow: hidden; border-radius: var(--r-sheet); background: var(--page); color: var(--ink); box-shadow: var(--sheet-shadow); text-align: start;
    .mw-ws-foot { padding: 14px 12px 18px; box-sizing: border-box; grid-template-columns: minmax(max-content, 1fr) minmax(0, 480px) minmax(max-content, 1fr); }
  }
  .mw-ws-strip { display: flex; align-items: center; gap: 6px; min-width: 0; padding: 0 10px; > [role="tablist"] { flex: 1; display: flex; gap: 3px; min-width: 0; } }
  .mw-ws-tab { display: inline-flex; align-items: center; gap: 7px; min-width: 0; height: 32px; margin: 0; padding: 0 11px; border: 0; border-radius: var(--r-control); background: none; color: var(--muted); font: inherit; font-size: 13px; cursor: pointer; > svg { flex: none; width: 15px; height: 15px; } > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } &:hover { color: var(--ink); } &[aria-selected="true"] { background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); font-weight: var(--weight-control, 500); } &:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; } }
  .mw-ws-body { position: relative; display: flex; gap: 10px; min-height: 0; padding: 4px 10px 0; > .mw-side-column { flex: none; width: 290px; &[hidden] { display: none; } } }
  .mw-ws-dir { flex: none; width: 212px; overflow: auto; &[hidden] { display: none; } }
  .mw-ws-sheets { flex: 1; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 10px; min-width: 0; min-height: 0; }
  .mw-side-block[hidden] { display: none; }
  .mw-ws-doc { flex: 1; min-height: 0; overflow: auto; width: min(100%, 620px); margin: 0 auto; padding: 26px 32px 32px; box-sizing: border-box; font-size: 15px; line-height: 1.85; mask-image: linear-gradient(transparent, #000 14px, #000 calc(100% - 30px), transparent); h3 { margin: 0 0 14px; font-size: 24px; line-height: 1.4; letter-spacing: -.02em; } p { margin: 0 0 14px; } }
  .mw-ws-decision { margin: 4px 0 20px; padding: 18px 22px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-2); > p { margin: 0 0 12px; } > div { display: flex; flex-wrap: wrap; gap: 8px; } }
  /* Too narrow for three columns: the directory lies over the sheet, which blurs behind it, and the right column goes under. */
  @container bench (max-width: 860px) {
    .mw-ws-dir { position: absolute; z-index: 2; inset: 4px auto 0 0; width: 240px; }
    .mw-ws-dir:not([hidden]) ~ .mw-ws-sheets { filter: blur(9px); opacity: .28; pointer-events: none; }
    .mw-ws-bench .mw-ws-foot { grid-template-columns: auto minmax(0, 1fr); row-gap: 10px; > :nth-child(2) { grid-column: 1 / -1; grid-row: 2; } }
  }
  @container bench (max-width: 620px) { .mw-bar-tool { width: 30px; } .mw-bar-circles { gap: 5px; } .mw-ws-body { flex-direction: column; > .mw-side-column { width: auto; max-height: 52%; } } }
  @media (max-width: 760px) { .mw-ws-talk:not(.mw-ws-bench) { grid-template-columns: minmax(0, 1fr); } .mw-ws-foot { grid-template-columns: auto minmax(0, 1fr); row-gap: 10px; > :nth-child(2) { grid-column: 1 / -1; grid-row: 2; } } }
`;

/**
 * 空间传递 (spatial transfer, batch 128-1): `molisCraft.transfer` on the workbench's own frame, so its feel can be tried and
 * settled before the shell uses it everywhere. Pick where things go, then press a card, a picture, a long row or a chip; the
 * frame's real parts catch it (an open Shelf list, its folded tool, a new tab, the input's materials, the turn circle, the
 * project circle). The feel's numbers are the kernel's own custom properties, set on this section only.
 */
type Words = (say: CatalogSay) => string;
const DESTINATIONS: ReadonlyArray<readonly [string, Words]> = [
  ["shelf", say => say("workbench.catalog-board.tr.to-shelf")],
  ["side", say => say("workbench.catalog-board.tr.to-side")],
  ["input", say => say("workbench.catalog-board.tr.to-input")],
  ["tab", say => say("workbench.catalog-board.tr.to-tab")],
  ["ask", say => say("workbench.catalog-board.tr.to-ask")],
  ["project", say => say("workbench.catalog-board.tr.to-project")],
];
const SOURCES: ReadonlyArray<{ id: string; mark: PluginIconName; title: Words; sub?: Words; picture?: boolean }> = [
  { id: "card", mark: "mail", title: say => say("workbench.catalog-board.tr.src-card"), sub: say => say("workbench.catalog-board.tr.src-card-sub") },
  { id: "picture", mark: "image", title: say => say("workbench.catalog-board.tr.src-picture"), sub: say => say("workbench.catalog-board.tr.src-picture-sub"), picture: true },
  { id: "chip", mark: "flag", title: say => say("workbench.catalog-board.tr.src-chip") },
];

/** The recommended feel (the whole-product design's 128-1 first draft): the kernel's defaults, and what 恢复推荐值 puts back. */
const TRANSFER_FEEL = { speed: 420, arc: 20, size: 32, catch: 107, slow: 1 } as const;

function source(say: CatalogSay, item: typeof SOURCES[number]): string {
  const words = `<span class="mw-transfer-src__words"><strong>${escapeHtml(item.title(say))}</strong>${item.sub ? `<small>${escapeHtml(item.sub(say))}</small>` : ""}</span>`;
  return `<button type="button" class="mw-transfer-src mw-transfer-src--${item.id}" data-mw-transfer-source data-transfer-from="${item.id}">${
    item.picture ? `<canvas class="mw-transfer-src__picture" width="320" height="200" data-mw-transfer-thumb data-transfer-paint aria-hidden="true"></canvas>` : ""
  }<span class="mw-transfer-src__line"><span class="mw-mark">${icon(item.mark)}</span>${words}</span></button>`;
}

function feel(say: CatalogSay): string {
  const slider = (id: keyof typeof TRANSFER_FEEL, label: string, min: number, max: number, step: number) =>
    `<div class="mw-transfer-feel__row" data-transfer-feel="${id}">${renderSlider({ label, min, max, step, value: TRANSFER_FEEL[id] })}</div>`;
  return `<div class="mw-transfer-feel">
      ${slider("speed", say("workbench.catalog-board.tr.speed"), 240, 800, 20)}
      ${slider("arc", say("workbench.catalog-board.tr.arc"), 0, 50, 2)}
      ${slider("size", say("workbench.catalog-board.tr.size"), 20, 56, 2)}
      ${slider("catch", say("workbench.catalog-board.tr.catch"), 100, 120, 1)}
      ${slider("slow", say("workbench.catalog-board.tr.slow"), 1, 6, 1)}
      <div class="mw-transfer-feel__foot">${renderButton({ label: say("workbench.catalog-board.tr.recommended"), icon: "undo", variant: "ghost", size: "sm", attrs: { "data-transfer-recommended": "" } })}
        ${renderSwitch({ label: say("workbench.catalog-board.tr.still"), attrs: { "data-transfer-still": "" } })}</div>
    </div>`;
}

export function transferSection(say: CatalogSay): string {
  const to = renderToggleGroup({
    label: say("workbench.catalog-board.tr.to"),
    className: "mw-transfer-to",
    items: DESTINATIONS.map(([id, label], index) => ({ value: id, label: label(say), current: index === 0, attrs: { "data-transfer-to": id } })),
  });
  const tab = (label: string, glyph: PluginIconName, on = false) => `<button type="button" class="mw-ws-tab" role="tab" aria-selected="${on}" tabindex="${on ? 0 : -1}">${icon(glyph)}<span>${escapeHtml(label)}</span></button>`;
  const labels = composerLabelsIn(say, say("workbench.common.assistant"), say("workbench.catalog-board.ws.attach"));
  const chip = renderComposerStrip(labels, [{ key: "transfer", title: "", state: "attached" }], (text, values) => Object.entries(values ?? {}).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, String(value)), text));
  const shelfBlock = block(say, "shelf", toolLabel(say, "shelf"), shelf(say));
  const reading = block(say, "reading", say("workbench.catalog-board.tr.reading"), `<p class="mw-transfer-reading" data-transfer-reading></p>`, { attrs: { hidden: true } });
  const page = `<div class="mw-transfer-page">
      <div class="mw-transfer-sources">${SOURCES.map(item => source(say, item)).join("")}</div>
      <button type="button" class="mw-transfer-src mw-transfer-src--row" data-mw-transfer-source data-transfer-from="row"><span class="mw-mark">${icon("list")}</span><span class="mw-transfer-src__words"><strong>${escapeHtml(say("workbench.catalog-board.tr.src-row"))}</strong></span></button>
    </div>`;
  const bench = `<div class="mw-ws-bench mw-transfer-bench" data-ws-bench data-transfer-bench>
      <div class="mw-ws-strip"><div role="tablist" aria-label="${escapeHtml(say("workbench.catalog-board.ws.pages-label"))}" data-transfer-tabs>${tab(say("workbench.catalog-board.tr.page"), "file", true)}${tab(say("workbench.catalog-board.ws.talk-page"), "message")}</div><span class="mw-transfer-all" data-transfer-all hidden></span></div>
      <div class="mw-ws-body"><main class="mw-ws-sheets"><div class="mw-ws-sheet">${page}</div></main>${renderSideColumn({ label: say("workbench.catalog-board.ws.side-title"), blocks: [shelfBlock, reading] })}</div>
      <div class="mw-ws-foot">${barCircles(say)}${capsule(say, { state: "idle" })}${barTools(say, ["shelf"], true)}</div>
      <template data-transfer-chip>${chip}</template>
    </div>`;
  const run = (id: string, label: string, glyph?: PluginIconName) => renderButton({ label, variant: glyph ? "ghost" : "secondary", size: "sm", ...(glyph ? { icon: glyph } : {}), attrs: { "data-transfer-run": id } });
  const controls = `<div class="mw-transfer-controls">
      <section><h3>${escapeHtml(say("workbench.catalog-board.tr.to"))}</h3>${to}</section>
      <section><h3>${escapeHtml(say("workbench.catalog-board.tr.more"))}</h3><div class="mw-transfer-runs">${run("three", say("workbench.catalog-board.tr.three"))}${run("many", say("workbench.catalog-board.tr.many"))}${run("quiet", say("workbench.catalog-board.tr.quiet"))}${run("reset", say("workbench.catalog-board.tr.again"), "undo")}</div></section>
      <section><h3>${escapeHtml(say("workbench.catalog-board.tr.feel"))}</h3>${feel(say)}</section>
    </div>`;
  return section("transfer", say, `<p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-board.tr.intro"))}</p>
    <div class="mw-catalog__specimens mw-transfer" data-transfer>
      ${specimen(escapeHtml(say("workbench.catalog-board.tr.spec-stage")), `<div class="mw-transfer-lab">${bench}${controls}</div>`)}
      <p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-board.tr.note"))}</p>
    </div>`);
}

export const TRANSFER_BOARD_STYLES = `
  .mw-transfer { container: lab / inline-size; display: grid; gap: 16px; }
  .mw-transfer .mw-catalog__specimen > .mw-catalog__row { display: block; }
  .mw-transfer-lab { display: grid; grid-template-columns: minmax(0, 1fr) 248px; align-items: start; gap: 28px; width: 100%; }
  .mw-transfer-bench { height: 560px; }
  .mw-transfer-bench .mw-ws-sheet { overflow: auto; }
  .mw-transfer-bench .mw-side-column { width: 248px; }
  .mw-transfer-all { flex: none; display: inline-flex; align-items: center; height: 26px; padding: 0 9px; border-radius: var(--r-control); background: var(--control-fill); color: var(--ink-soft); font-size: 12px; white-space: nowrap; &[hidden] { display: none; } }
  .mw-transfer-page { display: grid; align-content: start; gap: 14px; width: min(100%, 560px); margin: 0 auto; padding: 24px; box-sizing: border-box; }
  .mw-transfer-sources { display: grid; grid-template-columns: repeat(auto-fill, minmax(156px, 1fr)); align-items: start; gap: 12px; }
  .mw-transfer-src {
    display: grid; min-width: 0; margin: 0; padding: 0; overflow: hidden; border: 0; border-radius: var(--r-card); background: var(--paper); color: var(--ink);
    box-shadow: var(--lift-1); font: inherit; text-align: start; cursor: pointer; transition: box-shadow var(--dur-hover) var(--ease-quint);
    &:hover { box-shadow: var(--lift-2); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    .mw-mark { flex: none; }
  }
  .mw-transfer-src__line { display: flex; align-items: flex-start; gap: 10px; min-width: 0; padding: 12px 14px; }
  .mw-transfer-src__words { display: grid; gap: 2px; min-width: 0; font-size: 13px; line-height: 1.4; > strong { font-weight: 600; } > small { color: var(--muted); font-size: 12px; } }
  .mw-transfer-src__picture { display: block; width: 100%; height: 96px; }
  .mw-transfer-src--chip { justify-self: start; border-radius: var(--r-control); .mw-transfer-src__line { align-items: center; padding: 7px 12px 7px 8px; } }
  .mw-transfer-src--row { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 14px 0 8px; border-radius: var(--r-row); background: var(--control-fill); box-shadow: none; &:hover { background: var(--control-fill-hover); box-shadow: none; } .mw-transfer-src__words > strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; } }
  .mw-transfer-reading { margin: 0; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  .mw-transfer-bench .mw-capsule .mw-composer__files { margin: 6px 8px 0; }
  .mw-transfer-controls { display: grid; gap: 26px; > section { display: grid; gap: 10px; } h3 { margin: 0; color: var(--muted); font-size: 12px; font-weight: 500; } }
  .mw-transfer-to.mw-toggle-group { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; > .mw-toggle { white-space: nowrap; } }
  .mw-transfer-runs { display: flex; flex-wrap: wrap; gap: 8px; }
  .mw-transfer-feel { display: grid; gap: 14px; }
  .mw-transfer-feel__row .mw-slider-field__meta output { font-variant-numeric: tabular-nums; }
  .mw-transfer-feel__foot { display: grid; justify-items: start; gap: 10px; margin-inline-start: -10px; }
  @container lab (max-width: 860px) { .mw-transfer-lab { grid-template-columns: minmax(0, 1fr); } .mw-transfer-controls { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); align-items: start; } }
  @container bench (max-width: 620px) { .mw-transfer-bench { height: 860px; } .mw-transfer-bench .mw-side-column { width: auto; } .mw-transfer-page { padding: 16px; } }
  /* A phone: the circles and the tools take a row of their own above the input, as the product's bar does. */
  @container bench (max-width: 480px) { .mw-transfer-bench .mw-ws-foot { display: flex; flex-wrap: wrap; justify-content: space-between; row-gap: 10px; > .mw-capsule { flex: 1 0 100%; order: 2; } } }
`;
