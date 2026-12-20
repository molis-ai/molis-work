import { catalogBoardSay } from "./board-text.js";
import { escapeHtml, icon, renderButton, renderComposer, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels, renderCardOwn, renderEventCard, renderEventPage, renderInfoLists, renderInfoTabs, renderLineEvent, renderLineUnreadable, renderListEarlier, renderListGroup, renderOwnerMark, renderPlaceCard, renderReplyCarried, renderReplyPlaced, renderReplyReturned, renderReplyWaiting, renderStackCard, renderStackLook, renderTaskCard, renderTaskDecision, renderTaskRow, renderTaskSteps, renderWorkLine, workState, type LineEventState, type LineEventView, type LineOwnerView, type TaskRowView } from "@molis-ai/molis-work-app-workbench/board-parts";

const KIND_WORD = {
  change: "workbench.work-line-specimens.kind-change",
  digest: "workbench.work-line-specimens.kind-digest",
  document: "workbench.work-line-specimens.kind-document",
  goal: "workbench.work-line-specimens.kind-goal",
  meeting: "workbench.work-line-specimens.kind-meeting",
  todo: "workbench.work-line-specimens.kind-todo",
} as const;
const STATE_WORD = {
  denied: "workbench.work-line-specimens.state-denied",
  done: "workbench.work-line-specimens.state-done",
  failed: "workbench.work-line-specimens.state-failed",
  gone: "workbench.work-line-specimens.state-gone",
  "not-started": "workbench.work-line-specimens.state-not-started",
  queued: "workbench.work-line-specimens.state-queued",
  running: "workbench.work-line-specimens.state-running",
  stopped: "workbench.work-line-specimens.state-stopped",
  verify: "workbench.work-line-specimens.state-verify",
  wait: "workbench.work-line-specimens.state-wait",
} as const;
const LIST_WORD = { now: "workbench.work-line.list-now", done: "workbench.work-line.list-done", next: "workbench.work-line.list-next" } as const;

/**
 * The component board's 事项线 section (specs/work-line §16, specs/screen-polish §4「底栏第十三版」): the parts of the foot and of
 * the Assistant's conversation, each in its states, then the foot and the conversation composed from them, as they are and
 * when something is wrong. The frame (work-line-page.ts) is a workbench page
 * with the product sheet and the product renderers. The board's work-line-gallery-styles.ts previews a lighter treatment
 * of those parts, only in this frame. The data is a sample; nothing is read from a Home.
 */


// Made-up owners (44C, D8=A: the board names no real plugin).
const OWNER = {
  roadmap: { name: "Roadmap", glyph: "target", hue: "blue" }, notebook: { name: "Notebook", glyph: "note", hue: "cyan" },
  workshop: { name: "Workshop", glyph: "code", hue: "purple" }, digest: { name: "Digest", glyph: "rss", hue: "brown" },
  agenda: { name: "Agenda", glyph: "calendar", hue: "mint" }, checklist: { name: "Checklist", glyph: "list", hue: "green" },
} as const satisfies Record<string, LineOwnerView>;

/** The sample line: what happened, what is being worked on or waits, what comes next. One set of events and tasks for every specimen, so the counts agree. */
function events() {
  const event = (id: string, title: string, owner: LineOwnerView, kind: keyof typeof KIND_WORD, state: LineEventState, more: Partial<LineEventView> = {}): LineEventView =>
    ({ id, title, owner, kind: uiText.text(KIND_WORD[kind]), state, stateLabel: uiText.text(STATE_WORD[state || "not-started"]), ...more });
  return {
    plan: event("plan", uiText.text("workbench.work-line-specimens.revamp-plan"), OWNER.notebook, "document", "done"),
    weekly: event("weekly", uiText.text("workbench.work-line-specimens.design-weekly-11-03"), OWNER.digest, "digest", "gone"),
    exported: event("export", uiText.text("workbench.work-line-specimens.export-revamp-plan"), OWNER.notebook, "document", "stopped"),
    merge: event("merge", uiText.text("workbench.work-line-specimens.merge-first-screen-branch"), OWNER.workshop, "change", "verify"),
    upgrade: event("upgrade", uiText.text("workbench.work-line-specimens.upgrade-dependencies"), OWNER.workshop, "change", "queued", { tasks: { count: 1, lead: "queued" } }),
    hidden: event("hidden", "", OWNER.roadmap, "goal", "denied"),
    goal: event("goal", uiText.text("workbench.work-line-specimens.homepage-revamp-new-first-screen"), OWNER.roadmap, "goal", "running", { tasks: { count: 2, lead: "running" } }),
    fix: event("fix", uiText.text("workbench.work-line-specimens.fix-first-screen-layout"), OWNER.workshop, "change", "running", { note: uiText.text("workbench.work-line-specimens.running-tests"), tasks: { count: 1, lead: "running" } }),
    quote: event("quote", uiText.text("workbench.work-line-specimens.reply-vendor-quote"), OWNER.checklist, "todo", "wait", { note: uiText.text("workbench.work-line-specimens.which-vendor"), tasks: { count: 1, lead: "answer" } }),
    talk: event("talk", uiText.text("workbench.work-line-specimens.draft-review-talk"), OWNER.notebook, "document", "failed", { note: uiText.text("workbench.work-line-specimens.model-unreachable"), tasks: { count: 1, lead: "failed" } }),
    review: event("review", uiText.text("workbench.work-line-specimens.friday-review"), OWNER.agenda, "meeting", "", { note: uiText.text("workbench.work-line-specimens.fri-15") }),
    brand: event("brand", uiText.text("workbench.work-line-specimens.roll-out-brand-guide"), OWNER.roadmap, "goal", ""),
  };
}

function tasks() {
  const e = events();
  return {
    fix: { id: "t-fix", title: e.fix.title, ring: "running", step: uiText.text("workbench.work-line-specimens.step-running-tests"), control: "stop" } satisfies TaskRowView,
    notes: { id: "t-notes", title: uiText.text("workbench.work-line-specimens.tidy-interview-notes"), ring: "queued", step: uiText.text("workbench.work-line-specimens.step-queued-one-ahead"), control: "stop" } satisfies TaskRowView,
    quote: { id: "t-quote", title: uiText.text("workbench.work-line-specimens.compare-three-quotes"), ring: "answer", step: uiText.text("workbench.work-line-specimens.step-waiting-pick-vendor") } satisfies TaskRowView,
    talk: { id: "t-talk", title: uiText.text("workbench.work-line-specimens.write-talk-outline"), ring: "failed", step: uiText.text("workbench.work-line-specimens.step-failed-model-unreachable"), control: "retry" } satisfies TaskRowView,
    plan: { id: "t-plan", title: uiText.text("workbench.work-line-specimens.revamp-plan-second-draft"), ring: "done", step: uiText.text("workbench.work-line-specimens.step-handed-back-5m"), done: true } satisfies TaskRowView,
  };
}

/** The product's one input (styles/capsule-composer.ts), with what stands over its words and who it goes to when that is not the Assistant's new conversation. */
function input(options: { readonly over?: string; readonly to?: string } = {}): string {
  return `<div class="bar-center mw-capsule" data-assistant-island>${options.over ?? ""}<div class="assistant-composer" data-composer-tools-in-add>${renderComposer({ kind: "ai", labels: assistantComposerLabels(uiText.text, true, "conversations"),
    placeholder: uiText.text("workbench.assistant-island.say"), ...(options.to ? { receiver: { label: options.to, icon: "sparkles", open: true } } : {}) })}</div></div>`;
}

/** Use the same first screen and mounted page composer as the workbench. Only the facts belong to the board. */
function pageSample(way: ReturnType<typeof catalogBoardSay>) {
  const mode = { kind: "select", id: "way", label: way("workbench.catalog-board.line.page-way"), value: "look", icon: "message", options: [
    { value: "look", label: way("workbench.catalog-board.line.page-look") }, { value: "change", label: way("workbench.catalog-board.line.page-change") },
  ] } as const;
  return {
    labels: assistantComposerLabels(uiText.text, true), mode, destination: OWNER.workshop.name,
    placeholder: way("workbench.catalog-board.line.page-asks"), notice: way("workbench.catalog-board.line.page-holds"),
    requirement: { text: way("workbench.catalog-board.line.page-model"), label: uiText.text("common.recovery.open-model-settings") },
  };
}
export type PageSample = ReturnType<typeof pageSample>;

function pageInput(way: ReturnType<typeof catalogBoardSay>): string {
  const sample = pageSample(way);
  const first = renderComposer({ kind: "ai", labels: sample.labels, placeholder: sample.placeholder,
    receiver: { label: sample.destination, icon: "code", open: true }, controls: [sample.mode], add: false });
  return `<div class="bar-center mw-capsule" data-assistant-island data-receiver="page"><div class="assistant-composer" data-wl-page="${escapeHtml(JSON.stringify(sample))}">${first}</div></div>`;
}

const assistant = () => ({ name: uiText.text("workbench.assistant-dock.assistant") });

/** The input with the circle that says how things stand (decision 101), as a read leaves it; while something waits, with what the circle opens. */
function line(kind: "ok" | "wait" | "empty", page?: string): string {
  const e = events(), now = workState(kind === "wait" ? 3 : 0, kind === "empty" ? 0 : 2);
  const pop = `wl-pop-${page ? "page" : kind}`;
  const foot = `<div class="workbench-bar" data-work-bar${kind === "wait" ? " data-open" : ""}>${renderWorkLine({ slot: page ?? input() })}</div>`.replace('aria-controls="assistant-panel"', 'aria-controls="wl-dialog-0"')
    .replace('id="work-pop"', `id="${pop}"`).replace('aria-controls="work-pop"', `aria-controls="${pop}"`)
    .replace('data-state="idle"', `data-state="${now.state}"`).replace(icon("clock"), icon(now.glyph))
    .replaceAll(`"${escapeHtml(workState(0, 0).label)}"`, `"${escapeHtml(now.label)}"`);
  if (kind !== "wait") return foot;
  return foot.replace(/(data-work-pop[^>]*) hidden>/, "$1>").replace('aria-live="polite"></div>',
    `aria-live="polite">${renderStackCard({ id: e.talk.id, title: e.talk.title, owner: e.talk.owner, more: 2, ask: e.talk.note || e.talk.stateLabel })}</div>`);
}
const WORK_LIST_IDS = ["done", "now", "next"] as const;
const LIST_COUNTS = { done: 3, now: 2, next: 4 } as const;
const listName = (id: (typeof WORK_LIST_IDS)[number]) => uiText.text(LIST_WORD[id]);

/** One round in the dialog's thread, in the product's markup: what the person said, then the reply with what stands above and under it. */
function round(user: string, reply: string): string {
  return `<section class="assistant-round">${user ? `<div class="assistant-msg assistant-msg--user">${escapeHtml(user)}</div>` : ""}<div class="assistant-msg assistant-msg--assistant"><div class="work-reply-body">${reply}</div></div></section>`;
}

const p = (key: string) => `<p>${escapeHtml(uiText.text(key))}</p>`;
const button = (variant: "primary" | "secondary", key: string, attrs: Record<string, string> = {}) => renderButton({ variant, size: "sm", label: uiText.text(key), attrs });

/** The rounds of a conversation: work placed in each of the five ways, a task handing back, one that needs the person, one that failed. */
function replies(all = true): string {
  const e = events();
  const placed = round(uiText.text("workbench.work-line-specimens.user-ask"), p("workbench.work-line-specimens.assistant-ack")
    + renderReplyPlaced({ task: "t-fix", where: { kind: "new-event", name: e.fix.title } }) + renderReplyPlaced({ task: "t-notes", where: { kind: "none" } }));
  const more = round(uiText.text("workbench.work-line-specimens.user-ask-more"), p("workbench.work-line-specimens.assistant-ack-more")
    + renderReplyPlaced({ task: "t-quote", where: { kind: "supplement", name: e.quote.title } }) + renderReplyPlaced({ task: "t-links", where: { kind: "for-event", name: e.review.title } })
    + renderReplyPlaced({ task: "t-list", where: { kind: "other-item", name: uiText.text("workbench.work-line-specimens.roll-out-brand-guide") } }));
  const returned = round("", renderReplyReturned(e.fix.title) + p("workbench.work-line-specimens.returned-reply") + renderReplyCarried(1, 3));
  // A task that waits on the person: the platform's own row, no reply of the Assistant's (WLN-06); folded once it no longer waits.
  const waitingRow = (settled: boolean) => `<div class="assistant-waiting">${renderReplyWaiting({ key: "t-quote", task: uiText.text("workbench.work-line-specimens.compare-three-quotes"), event: e.quote.title, settled })}</div>`;
  const waiting = waitingRow(false);
  const failed = round("", renderReplyReturned(uiText.text("workbench.work-line-specimens.write-talk-outline"), true) + p("workbench.work-line-specimens.failed-reply")
    + `<div class="work-reply-actions">${button("secondary", "workbench.work-line-specimens.retry-this-step", { "data-task-control": "retry", "data-task": "t-talk" })}${button("secondary", "workbench.work-line-specimens.view-task", { "data-task-open": "t-talk" })}</div>`);
  return all ? placed + more + returned + waiting + failed + waitingRow(true) : placed + returned + waiting;
}

/** A decision a task asks for, as 该你做的 shows it. */
const decision = (ask: string, onPage = false) => renderTaskDecision({ id: "d-quote", task: "t-quote", ask, from: onPage ? uiText.text("workbench.work-line-specimens.compare-three-quotes") : "", why: onPage ? "" : uiText.text("workbench.work-line-specimens.quote-three-vendors"), changes: [], answers: ["approve", "revise", "reject"], lead: true, revising: false, busy: false });
/** The card with 该你做的 standing first: the part is served hidden and shown by the page once something asks. */
const asking = (card: string, asks: string) => card.replace("data-card-ask hidden>", "data-card-ask>").replace("data-card-decisions hidden></div>", `data-card-decisions>${asks}</div>`);

/** What is known about an event that waits for a decision: 该你做的, then 这件事现在怎样 with the task behind it. */
function eventCard(proposal: string): string {
  const t = tasks();
  return asking(renderEventCard({
    id: "quote", facts: uiText.text("workbench.work-line-specimens.registered-by-waiting", { plugin: OWNER.checklist.name }),
    body: `<div class="work-card-section"><h4>${escapeHtml(uiText.text("workbench.work-line-specimens.in-progress"))}</h4>${renderTaskRow({ id: t.quote.id, title: t.quote.title, ring: t.quote.ring, step: t.quote.step })}</div>`,
  }), decision(proposal));
}

/** Work that was asked for and is being done: the person's own words, then the task behind it with a sub-agent's step under it. */
function liveCard(): string {
  const t = tasks();
  return renderEventCard({
    id: "fix", facts: uiText.text("workbench.work-line-specimens.registered-by-in-progress", { plugin: uiText.text("workbench.assistant-dock.assistant") }),
    body: `<div class="work-card-quote">${escapeHtml(uiText.text("workbench.work-line-specimens.user-ask-fix"))}</div>`
      + `<div class="work-card-section"><h4>${escapeHtml(uiText.text("workbench.work-line-specimens.in-progress"))}</h4>${renderTaskRow(t.fix)}${renderTaskRow({ id: "s-shots", title: uiText.text("workbench.work-line-specimens.update-plan-screenshots"), ring: "running", step: assistant().name, level: 2, sub: "s-shots" })}</div>`,
  });
}

/** A result handed back for acceptance: a preview, where it came from, each requirement with the version it was checked against, and what can be done with it. */
function acceptanceCard(): string {
  return renderEventCard({
    id: "plan", facts: uiText.text("workbench.work-line-specimens.registered-by-to-accept", { plugin: OWNER.notebook.name }),
    body: `<div class="work-card-quote">${escapeHtml(uiText.text("workbench.work-line-specimens.plan-preview"))}</div>`
      + `<div class="work-card-source">${icon("note")}<span>${escapeHtml(uiText.text("workbench.work-line-specimens.plan-source"))}</span></div>`
      + `<div class="work-card-section"><h4>${escapeHtml(uiText.text("workbench.work-line-specimens.requirements-n-of-n"))}</h4>${renderTaskSteps([{ name: uiText.text("workbench.work-line-specimens.requirement-three-tiers"), at: "done", who: uiText.text("workbench.work-line-specimens.checked-third-version") }, { name: uiText.text("workbench.work-line-specimens.requirement-comparison-table"), at: "done", who: uiText.text("workbench.work-line-specimens.checked-third-version") },
        { name: uiText.text("workbench.work-line-specimens.requirement-faq"), at: "current", ring: "answer", who: uiText.text("workbench.work-line-specimens.needs-your-look") }])}</div>`
      + `<div class="work-card-actions">${button("primary", "workbench.work-line-specimens.accept", { "data-wl-accept": "" })}${button("secondary", "workbench.work-line-specimens.revise", { "data-wl-revise": "" })}${button("secondary", "workbench.work-line-specimens.review-item-by-item")}`
      + `${renderButton({ variant: "ghost", size: "sm", icon: "external", iconOnly: true, label: uiText.text("workbench.work-line-specimens.open-as-tab") })}${renderButton({ variant: "ghost", size: "sm", icon: "bookmark", iconOnly: true, label: uiText.text("workbench.work-line-specimens.put-on-shelf") })}</div>`,
  });
}

/** The page the platform draws for an event whose owner has no page: the owner's words and what is asked on the left, the three facts and the tasks on the right. */
function eventPage(proposal: string): string {
  const e = events(), t = tasks();
  return asking(renderEventPage({ id: "quote", place: uiText.text("workbench.work-line-specimens.website-revamp") }), decision(proposal, true))
    .replace("data-card-name></h2>", `data-card-name>${renderOwnerMark(e.quote.owner)}<strong>${escapeHtml(e.quote.title)}</strong></h2>`)
    .replace("data-card-own hidden></div>", `data-card-own>${renderCardOwn({ words: uiText.text("workbench.work-line-specimens.quote-three-vendors"), facts: [[uiText.text("workbench.work-line-specimens.fact-due"), uiText.text("workbench.work-line-specimens.fact-due-friday")]] })}</div>`)
    .replace("data-fact-owner></dd>", `data-fact-owner>${escapeHtml(OWNER.checklist.name)}</dd>`).replace("data-fact-state></dd>", `data-fact-state data-wing="next">${escapeHtml(uiText.text("workbench.work-line-specimens.state-wait"))}</dd>`)
    .replace("<div data-card-tasks hidden></div>", `<div class="work-card-section" data-card-tasks><h4>${escapeHtml(uiText.text("workbench.work-line-specimens.in-progress"))}</h4>${renderTaskRow({ id: t.quote.id, title: t.quote.title, ring: t.quote.ring, step: t.quote.step })}</div>`);
}

/** The rows of one list, as the page draws them: an event, the tasks done for it under it, a sub-agent's step one level further in. */
function listRows(id: (typeof WORK_LIST_IDS)[number], checking = false): string {
  const e = events(), t = tasks(), item = (event: LineEventView, under = "", suggested = false) => `<div class="work-list-item"${suggested ? " data-suggested" : ""}>${renderLineEvent(event)}${under}</div>`;
  const check = (row: TaskRowView): TaskRowView => checking ? { ...row, checking: true } : row;
  if (id === "done") return [e.plan, e.weekly, e.exported].map(event => item(event)).join("") + renderListEarlier(5);
  if (id === "next") return item(e.quote) + item(e.review) + item(e.upgrade) + item({ ...e.brand, suggestion: true }, "", true);
  return item({ ...e.fix, current: true }, renderTaskRow(check({ ...t.fix, level: 1 })) + renderTaskRow(check({ id: "s-shots", title: uiText.text("workbench.work-line-specimens.update-plan-screenshots"), ring: "running", step: assistant().name, level: 2, sub: "s-shots" })))
    + item(e.goal, renderTaskRow(check({ ...t.talk, level: 1 })))
    + renderListGroup(uiText.text("workbench.work-line.no-event")) + renderTaskRow(check(t.notes));
}

/** What goes with the next message, in the product's own strip above the composer (browser/assistant/context-strip.ts): the hand adds to it, nothing new is drawn. */
function handStrip(): string {
  const chip = (key: string) => `<span class="assistant-strip-chip" title="${uiText("workbench.assistant-context-strip.added")}"><span class="assistant-strip-label">${escapeHtml(uiText.text(key))}</span>`
    + `<button type="button" class="assistant-strip-act" aria-label="${escapeHtml(uiText.text("workbench.assistant-context-strip.leave-out-title", { title: uiText.text(key) }))}">×</button></span>`;
  return `<div class="assistant-context-strip" role="group" aria-label="${uiText("workbench.assistant-context-strip.going-send")}"><div class="assistant-strip-row">${chip("workbench.work-line-specimens.hand-shelf-item")}${chip("workbench.work-line-specimens.hand-idea")}${chip("workbench.work-line-specimens.hand-file")}</div></div>`;
}

function taskCard(): string {
  const e = events();
  return renderTaskCard({
    id: "t-fix", title: e.fix.title, owner: OWNER.workshop, ring: "running", state: uiText.text("workbench.work-line-specimens.in-progress-step-3"), who: uiText.text("workbench.work-line-specimens.coding-in-sandbox"),
    serves: uiText.text("workbench.work-line.placed-new-event", { name: e.fix.title }), returnsTo: e.talk.title,
    steps: [{ name: uiText.text("workbench.work-line-specimens.read-code-reproduce"), at: "done" }, { name: uiText.text("workbench.work-line-specimens.change-styles"), at: "done" }, { name: uiText.text("workbench.work-line-specimens.run-tests"), at: "current" }, { name: uiText.text("workbench.work-line-specimens.hand-back-result"), at: "todo" }],
    actions: renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.work-line.stop") }) + button("secondary", "workbench.work-line-specimens.add-note") + renderButton({ variant: "ghost", size: "sm", icon: "external", label: uiText.text("workbench.work-line-specimens.open-in-plugin", { plugin: OWNER.workshop.name }) }),
  });
}

/**
 * The conversation in the product's markup (assistant-dock.ts): the conversation column — one line that names what is talked
 * about and its three keys, then what was said — and the information column: its tabs, then what is known about the thing in
 * front or one of the three lists. `takes`: a page takes the words itself, so the column says so instead of repeating them.
 */
function dialog(kind: "new" | "list" | "event" | "takes" | "offline", proposal: string): string {
  const e = events(), onEvent = kind === "event", list = kind === "list" || kind === "offline" ? "now" : "";
  const key = (glyph: Parameters<typeof icon>[0], label: string) => `<button class="dock-window-action" type="button" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${icon(glyph)}</button>`;
  const head = `<header class="assistant-head"><span class="assistant-head-mark" aria-hidden="true">${onEvent ? renderOwnerMark(e.quote.owner) : icon("sparkles")}</span><h2 class="assistant-head-title">${escapeHtml(onEvent ? e.quote.title : uiText.text("workbench.assistant-tabs.new-work"))}</h2>`
    + `<span class="assistant-head-note">${escapeHtml(onEvent ? OWNER.checklist.name : uiText.text("workbench.work-line-specimens.website-revamp"))}</span>`
    + `<span class="assistant-head-actions">${key("maximize", uiText.text("workbench.assistant-dock.maximize"))}${key("more", uiText.text("workbench.assistant-dock.more"))}${key("chevron-down", uiText.text("workbench.assistant-dock.minimize"))}</span></header>`;
  const takes = `<p class="assistant-page-takes"><span>${escapeHtml(uiText.text("workbench.assistant-dock.page-takes-words"))}</span>${renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.assistant-dock.ask-assistant-instead") })}</p>`;
  const thread = `<div class="assistant-thread" role="log">${onEvent ? round(uiText.text("workbench.work-line-specimens.user-on-event"), p("workbench.work-line-specimens.assistant-on-event")) : replies(false)}</div>`;
  const tabs = WORK_LIST_IDS.reduce((html, id) => html.replace(new RegExp(`(data-info-tab="${id}"[^>]*>.*?<em data-n>)0`),
    (_, start: string) => start + LIST_COUNTS[id]), renderInfoTabs())
    .replaceAll('id="info-tab-', `id="${kind}-info-tab-`)
    .replaceAll('aria-controls="', `aria-controls="${kind}-`)
    .replace(/aria-selected="(true|false)" tabindex="-?\d" aria-controls="([a-z-]+)"/g, (_all, _was, controls: string) => `aria-selected="false" tabindex="-1" aria-controls="${controls}"`)
    .replace(`data-info-tab="${list || "info"}" aria-selected="false" tabindex="-1"`, `data-info-tab="${list || "info"}" aria-selected="true" tabindex="0"`);
  // Each conversation owns its tab targets even when all five examples are shown.
  const lists = renderInfoLists().replaceAll('id="work-lists', `id="${kind}-work-lists`)
    .replace('role="tabpanel" hidden>', `role="tabpanel"${list ? "" : " hidden"}>`)
    .replace("data-work-lists-title></small>", `data-work-lists-title>${list ? escapeHtml(listName(list)) : ""}</small>`)
    .replace("data-work-lists-sources></div>", `data-work-lists-sources>${kind === "offline" ? renderLineUnreadable("Feed") : ""}</div>`)
    .replace("data-work-lists-body></div>", `data-work-lists-body>${list ? `<div class="work-list" data-work-list-rows="${list}">${listRows(list, kind === "offline")}</div>` : ""}</div>`);
  // With no event in front (a new conversation) 信息 says how the place stands; with one, what is known about it.
  const place = `<div class="work-card work-place-card">${renderPlaceCard({ waiting: 2, counts: LIST_COUNTS, tasks: renderTaskRow(tasks().notes) })}</div>`;
  const info = `<div class="info-pane" id="${kind}-info-pane" role="tabpanel"${list ? " hidden" : ""}>${kind === "new" ? place : `<div class="assistant-event-card">${onEvent ? eventCard(proposal) : liveCard()}</div>`}</div>`;
  return `<div class="mw-wls__stage"><section class="assistant-panel" data-layout="split" data-side="open" aria-label="${uiText("workbench.assistant-dock.assistant")}"><div class="assistant-body">`
    + `<div class="assistant-main"${kind === "takes" ? " data-page-takes" : ""}>${head}${kind === "takes" ? takes : ""}${thread}</div>`
    + `<aside class="assistant-side" data-info="${list || "info"}" aria-label="${escapeHtml(uiText.text("workbench.assistant-dock.information"))}">${tabs}${info}${lists}</aside></div></section></div>`;
}

type Example = readonly [name: string, body: string];

/** Keep every original state available in the continuous view. The compact view changes the example in place. */
function specimen(id: string, title: string, note: string, samples: string | readonly Example[], initial = 0): string {
  const choices = typeof samples === "string" ? "" : `<div class="mw-wls__choices" role="group" aria-labelledby="nav-${id}">`
    + samples.map(([label], i) => `<button type="button" data-wl-choice="${i}" aria-pressed="${i === initial}" aria-controls="${id}-${i}">${escapeHtml(label)}</button>`).join("") + "</div>";
  const content = typeof samples === "string" ? samples : samples.map(([label, example], i) =>
    `<div id="${id}-${i}" data-wl-example="${i}"${i === initial ? "" : " hidden"}><h3>${escapeHtml(label)}</h3>${example}</div>`).join("");
  return `<section class="mw-wls__item" data-wl-specimen="${id}" aria-labelledby="nav-${id}">`
    + `<header class="mw-wls__heading"><h2 id="nav-${id}">${escapeHtml(title)}</h2>${choices}</header>`
    + `<p class="mw-wls__note">${escapeHtml(note)}</p><div class="mw-wls__stage">${content}</div></section>`;
}

export function renderWorkLineSpecimens(htmlLang: string): string {
  const text = catalogBoardSay(htmlLang);
  const e = events();
  const proposal = text("workbench.catalog-board.line.propose");
  const group = (...items: LineEventView[]) => items.map(event => {
    const button = renderLineEvent(event);
    // Keep unavailable items anonymous. The compact list below uses status only.
    return event.state === "denied" || event.state === "gone" ? button : button.replace('<span class="work-event-n">', renderOwnerMark(event.owner) + '<span class="work-event-n">');
  }).join("");
  const eventsOnLine = specimen("wl-event", text("workbench.catalog-board.line.events"), text("workbench.catalog-board.line.recent-note"), [
    [text("workbench.catalog-board.line.recent"), group(e.review, { ...e.fix, current: true }, { ...e.brand, fresh: true }, e.goal,
      { ...e.fix, id: "shots", title: text("workbench.catalog-board.line.screenshots"), owner: OWNER.notebook, kind: e.plan.kind, note: assistant().name }, e.upgrade)],
    [text("workbench.catalog-board.line.attention"), group(e.quote, e.talk, e.exported, e.merge)],
    [text("workbench.catalog-board.line.other"), group(e.plan, e.weekly, e.hidden) + renderLineUnreadable("Feed")],
  ]);
  const pile = (card: string) => `<div class="work-stack">${card}</div>`;
  const decisionCard = renderStackCard({ id: e.quote.id, title: e.quote.title, owner: e.quote.owner, more: 0,
    ask: text("workbench.catalog-board.line.question"), decision: { id: "d-quote", task: "t-quote", answers: ["approve", "reject"], busy: false } });
  // Put one copy of the temporary editor and receipt outside the examples.
  const revision = renderTaskDecision({ id: "preview", task: "preview", ask: proposal, changes: [], answers: [], lead: true, revising: true, busy: false });
  const controls = `<template data-wl-editor>${revision}</template>`
    + `<template data-wl-receipt><div class="mw-wls__answer"><span role="status" data-approve="${escapeHtml(text("workbench.catalog-board.line.approved"))}" data-reject="${escapeHtml(text("workbench.catalog-board.line.declined"))}"`
    + ` data-revise="${escapeHtml(text("workbench.catalog-board.line.revised"))}" data-accept="${escapeHtml(text("workbench.catalog-board.line.accepted"))}"></span>`
    + `<button type="button" data-wl-undo>${escapeHtml(text("workbench.catalog-board.line.undo"))}</button></div></template>`;
  const stack = specimen("wl-stack", text("workbench.catalog-board.line.stack"), uiText.text("workbench.work-line-specimens.stack-note"), [
    [text("workbench.catalog-board.line.single"), pile(decisionCard)],
    [text("workbench.catalog-board.line.multiple"), pile(renderStackCard({ id: e.talk.id, title: e.talk.title, owner: e.talk.owner, more: 2, ask: e.talk.note || e.talk.stateLabel }))],
    [text("workbench.catalog-board.line.review"), pile(renderStackLook({ n: 3, more: 0 }))],
  ]);
  const lists = specimen("wl-lists", text("workbench.catalog-board.line.lists"), text("workbench.catalog-board.line.list-note"), WORK_LIST_IDS.map(id => [
    listName(id), `<section class="work-lists"><div class="work-lists-body"><div class="work-list" data-wl-list="${id}">${listRows(id)}</div></div></section>`,
  ]), 1);
  const task = specimen("wl-task-panel", text("workbench.catalog-board.line.task"), uiText.text("workbench.work-line-specimens.task-panel-note"), taskCard());
  const reply = specimen("wl-reply", text("workbench.catalog-board.line.reply"), uiText.text("workbench.work-line-specimens.under-reply-note"), `<div class="mw-wls__thread assistant-thread">${replies()}</div>`);
  const named = (event: LineEventView, card: string) => card.replace("data-card-name></div>",
    `data-card-name>${renderOwnerMark(event.owner)}<strong>${escapeHtml(event.title)}</strong></div>`);
  const card = specimen("wl-event-card", text("workbench.catalog-board.line.card"), uiText.text("workbench.work-line-specimens.event-card-note"), [
    [text("workbench.catalog-board.line.active"), named(e.fix, liveCard())], [text("workbench.catalog-board.line.decision"), named(e.quote, eventCard(proposal))], [text("workbench.catalog-board.line.accept"), named(e.plan, acceptanceCard())],
  ], 2);
  const page = specimen("wl-event-page", text("workbench.catalog-board.line.page"), uiText.text("workbench.work-line-specimens.event-page-note"), `<div class="work-event-page-slot">${eventPage(proposal)}</div>`);
  const hand = specimen("wl-hand", text("workbench.catalog-board.line.hand"), uiText.text("workbench.work-line-specimens.hand-note"),
    `<div class="mw-wls__hand">${input({ over: handStrip(), to: assistant().name })}</div><button type="button" data-wl-restore hidden>${escapeHtml(text("workbench.catalog-board.line.restore"))}</button>`);
  const whole = specimen("wl-line", text("workbench.catalog-board.line.bar"), text("workbench.catalog-board.line.bar-note"), [
    [uiText.text("workbench.work-line-specimens.ok"), line("ok")], [text("workbench.catalog-board.line.inbox"), line("wait")], [text("workbench.catalog-board.line.quiet"), line("empty")],
    [text("workbench.catalog-board.line.takes"), line("empty", pageInput(text))],
  ], 1);
  const dialogs = specimen("wl-dialog", uiText.text("workbench.work-line-specimens.dialog-composed"), uiText.text("workbench.work-line-specimens.dialog-composed-note"), [
    [uiText.text("workbench.work-line-specimens.conversation-new"), dialog("new", proposal)], [text("workbench.catalog-board.line.list"), dialog("list", proposal)], [text("workbench.catalog-board.line.event"), dialog("event", proposal)],
    [text("workbench.catalog-board.line.takes"), dialog("takes", proposal)], [text("workbench.catalog-board.line.offline"), dialog("offline", proposal)],
  ]);
  return controls + eventsOnLine + stack + `<div class="mw-wls__pair">${lists}${task}</div>` + reply + card + page + hand + whole + dialogs;
}
