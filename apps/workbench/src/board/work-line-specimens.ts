import { catalogBoardSay } from "./board-text.js";
import { escapeHtml, icon, renderButton, renderComposer, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels, type WebLocale, renderCardOwn, renderEventCard, renderEventPage, renderInfoLists, renderInfoTabs, renderLineEvent, renderLineUnreadable, renderListEarlier, renderListGroup, renderOwnerMark, renderPlaceCard, renderReplyCarried, renderReplyPlaced, renderReplyReturned, renderReplyWaiting, renderStackCard, renderStackEmpty, renderStackLook, renderTaskCard, renderTaskDecision, renderTaskRow, renderTaskSteps, renderWorkLine, type LineEventState, type LineEventView, type LineOwnerView, type TaskRowView } from "@molis-ai/molis-work-app-workbench/board-parts";

/**
 * The component board's 事项线 section (specs/work-line §16, specs/screen-polish §4「底栏第十三版」): the parts of the foot and of
 * the Assistant's conversation, each in its states, then the foot and the conversation composed from them, as they are and
 * when something is wrong. The frame is the 工作台导航 frame with `?sheet=work-line` (navigation-specimens.ts): a workbench page
 * with the product sheet and the product renderers. The board's work-line-gallery-styles.ts previews a lighter treatment
 * of those parts, only in this frame. The data is a sample; nothing is read from a Home.
 */

const say = (key: string, values?: Record<string, string | number>) => uiText.text(`workbench.work-line-specimens.${key}`, values);
const nav = (key: string) => uiText.text(`workbench.navigation-specimens.${key}`);

// Made-up owners (44C, D8=A: the board names no real plugin).
const OWNER = {
  roadmap: { name: "Roadmap", glyph: "target", hue: "blue" }, notebook: { name: "Notebook", glyph: "note", hue: "cyan" },
  workshop: { name: "Workshop", glyph: "code", hue: "purple" }, digest: { name: "Digest", glyph: "rss", hue: "brown" },
  agenda: { name: "Agenda", glyph: "calendar", hue: "mint" }, checklist: { name: "Checklist", glyph: "list", hue: "green" },
} as const satisfies Record<string, LineOwnerView>;

/** The sample line: what happened, what is being worked on or waits, what comes next. One set of events and tasks for every specimen, so the counts agree. */
function events() {
  const event = (id: string, title: string, owner: LineOwnerView, kind: string, state: LineEventState, more: Partial<LineEventView> = {}): LineEventView =>
    ({ id, title, owner, kind: say(`kind-${kind}`), state, stateLabel: say(`state-${state || "not-started"}`), ...more });
  return {
    plan: event("plan", nav("revamp-plan"), OWNER.notebook, "document", "done"),
    weekly: event("weekly", nav("design-weekly-11-03"), OWNER.digest, "digest", "gone"),
    exported: event("export", say("export-revamp-plan"), OWNER.notebook, "document", "stopped"),
    merge: event("merge", say("merge-first-screen-branch"), OWNER.workshop, "change", "verify"),
    upgrade: event("upgrade", say("upgrade-dependencies"), OWNER.workshop, "change", "queued", { tasks: { count: 1, lead: "queued" } }),
    hidden: event("hidden", "", OWNER.roadmap, "goal", "denied"),
    goal: event("goal", nav("homepage-revamp-new-first-screen"), OWNER.roadmap, "goal", "running", { tasks: { count: 2, lead: "running" } }),
    fix: event("fix", nav("fix-first-screen-layout"), OWNER.workshop, "change", "running", { note: say("running-tests"), tasks: { count: 1, lead: "running" } }),
    quote: event("quote", say("reply-vendor-quote"), OWNER.checklist, "todo", "wait", { note: say("which-vendor"), tasks: { count: 1, lead: "answer" } }),
    talk: event("talk", say("draft-review-talk"), OWNER.notebook, "document", "failed", { note: say("model-unreachable"), tasks: { count: 1, lead: "failed" } }),
    review: event("review", say("friday-review"), OWNER.agenda, "meeting", "", { note: say("fri-15") }),
    brand: event("brand", nav("roll-out-brand-guide"), OWNER.roadmap, "goal", ""),
  };
}

function tasks() {
  const e = events();
  return {
    fix: { id: "t-fix", title: e.fix.title, ring: "running", step: say("step-running-tests"), control: "stop" } satisfies TaskRowView,
    notes: { id: "t-notes", title: say("tidy-interview-notes"), ring: "queued", step: say("step-queued-one-ahead"), control: "stop" } satisfies TaskRowView,
    quote: { id: "t-quote", title: say("compare-three-quotes"), ring: "answer", step: say("step-waiting-pick-vendor") } satisfies TaskRowView,
    talk: { id: "t-talk", title: say("write-talk-outline"), ring: "failed", step: say("step-failed-model-unreachable"), control: "retry" } satisfies TaskRowView,
    plan: { id: "t-plan", title: say("revamp-plan-second-draft"), ring: "done", step: say("step-handed-back-5m"), done: true } satisfies TaskRowView,
  };
}

/** The product's composer with its "send to" tag: the part of the bar the line stands around. */
function composer(to: { readonly name: string; readonly character?: boolean }): string {
  return `<div class="assistant-composer">${renderComposer({ kind: "ai", labels: assistantComposerLabels(uiText.text, true), placeholder: uiText.text("workbench.assistant-dock.ask-assistant-do-something"),
    receiver: { label: to.name, icon: to.character ? "user" : "sparkles", open: true } })}</div>`;
}

const assistant = () => ({ name: uiText.text("workbench.assistant-dock.assistant") });

/** The foot as the page draws it before its script runs (specs/screen-polish §4「底栏第十三版」), with the counts and the stack a read would give it. */
function line(kind: "ok" | "wait" | "empty"): string {
  const e = events();
  const foot = renderWorkLine({ slot: composer(assistant()) }).replaceAll('aria-controls="work-lists"', 'aria-controls="wl-dialog-1"').replace('aria-controls="assistant-panel"', 'aria-controls="wl-dialog-0"');
  if (kind === "empty") return foot.replaceAll(" data-zero ", " data-zero disabled ");
  const filled = WORK_LIST_IDS.reduce((html, id) => {
    const count = (n: number) => escapeHtml(uiText.text("workbench.work-line.list-count", { name: listName(id), n }));
    return html.replace(`data-work-list="${id}" data-zero`, `data-work-list="${id}"`)
      .replace(`aria-label="${count(0)}"`, `aria-label="${count(LIST_COUNTS[id])}"`)
      .replace(new RegExp(`(data-work-list="${id}"[^>]*>.*?<span data-n>)0`), (_, start: string) => start + LIST_COUNTS[id]);
  }, foot);
  if (kind === "wait") return filled.replace(renderStackEmpty(), renderStackCard({ id: e.talk.id, title: e.talk.title, owner: e.talk.owner, more: 2, ask: e.talk.note || e.talk.stateLabel }));
  return filled;
}
const WORK_LIST_IDS = ["done", "now", "next"] as const;
const LIST_COUNTS = { done: 3, now: 2, next: 4 } as const;
const listName = (id: (typeof WORK_LIST_IDS)[number]) => uiText.text(`workbench.work-line.list-${id}`);

/** One round in the dialog's thread, in the product's markup: what the person said, then the reply with what stands above and under it. */
function round(user: string, reply: string): string {
  return `<section class="assistant-round">${user ? `<div class="assistant-msg assistant-msg--user">${escapeHtml(user)}</div>` : ""}<div class="assistant-msg assistant-msg--assistant"><div class="work-reply-body">${reply}</div></div></section>`;
}

const p = (key: string) => `<p>${escapeHtml(say(key))}</p>`;
const button = (variant: "primary" | "secondary", key: string, attrs: Record<string, string> = {}) => renderButton({ variant, size: "sm", label: say(key), attrs });

/** The rounds of a conversation: work placed in each of the five ways, a task handing back, one that needs the person, one that failed. */
function replies(all = true): string {
  const e = events();
  const placed = round(say("user-ask"), p("assistant-ack")
    + renderReplyPlaced({ task: "t-fix", where: { kind: "new-event", name: e.fix.title } }) + renderReplyPlaced({ task: "t-notes", where: { kind: "none" } }));
  const more = round(say("user-ask-more"), p("assistant-ack-more")
    + renderReplyPlaced({ task: "t-quote", where: { kind: "supplement", name: e.quote.title } }) + renderReplyPlaced({ task: "t-links", where: { kind: "for-event", name: e.review.title } })
    + renderReplyPlaced({ task: "t-list", where: { kind: "other-item", name: nav("roll-out-brand-guide") } }));
  const returned = round("", renderReplyReturned(e.fix.title) + p("returned-reply") + renderReplyCarried(1, 3));
  // A task that waits on the person: the platform's own row, no reply of the Assistant's (WLN-06); folded once it no longer waits.
  const waitingRow = (settled: boolean) => `<div class="assistant-waiting">${renderReplyWaiting({ key: "t-quote", task: say("compare-three-quotes"), event: e.quote.title, settled })}</div>`;
  const waiting = waitingRow(false);
  const failed = round("", renderReplyReturned(say("write-talk-outline"), true) + p("failed-reply")
    + `<div class="work-reply-actions">${button("secondary", "retry-this-step", { "data-task-control": "retry", "data-task": "t-talk" })}${button("secondary", "view-task", { "data-task-open": "t-talk" })}</div>`);
  return all ? placed + more + returned + waiting + failed + waitingRow(true) : placed + returned + waiting;
}

/** A decision a task asks for, as 该你做的 shows it. */
const decision = (ask: string, onPage = false) => renderTaskDecision({ id: "d-quote", task: "t-quote", ask, from: onPage ? say("compare-three-quotes") : "", why: onPage ? "" : say("quote-three-vendors"), changes: [], answers: ["approve", "revise", "reject"], lead: true, revising: false, busy: false });
/** The card with 该你做的 standing first: the part is served hidden and shown by the page once something asks. */
const asking = (card: string, asks: string) => card.replace("data-card-ask hidden>", "data-card-ask>").replace("data-card-decisions hidden></div>", `data-card-decisions>${asks}</div>`);

/** What is known about an event that waits for a decision: 该你做的, then 这件事现在怎样 with the task behind it. */
function eventCard(proposal: string): string {
  const t = tasks();
  return asking(renderEventCard({
    id: "quote", facts: say("registered-by-waiting", { plugin: OWNER.checklist.name }),
    body: `<div class="work-card-section"><h4>${escapeHtml(say("in-progress"))}</h4>${renderTaskRow({ id: t.quote.id, title: t.quote.title, ring: t.quote.ring, step: t.quote.step })}</div>`,
  }), decision(proposal));
}

/** Work that was asked for and is being done: the person's own words, then the task behind it with a sub-agent's step under it. */
function liveCard(): string {
  const t = tasks();
  return renderEventCard({
    id: "fix", facts: say("registered-by-in-progress", { plugin: uiText.text("workbench.assistant-dock.assistant") }),
    body: `<div class="work-card-quote">${escapeHtml(say("user-ask-fix"))}</div>`
      + `<div class="work-card-section"><h4>${escapeHtml(say("in-progress"))}</h4>${renderTaskRow(t.fix)}${renderTaskRow({ id: "s-shots", title: say("update-plan-screenshots"), ring: "running", step: assistant().name, level: 2, sub: "s-shots" })}</div>`,
  });
}

/** A result handed back for acceptance: a preview, where it came from, each requirement with the version it was checked against, and what can be done with it. */
function acceptanceCard(): string {
  return renderEventCard({
    id: "plan", facts: say("registered-by-to-accept", { plugin: OWNER.notebook.name }),
    body: `<div class="work-card-quote">${escapeHtml(say("plan-preview"))}</div>`
      + `<div class="work-card-source">${icon("note")}<span>${escapeHtml(say("plan-source"))}</span></div>`
      + `<div class="work-card-section"><h4>${escapeHtml(say("requirements-n-of-n"))}</h4>${renderTaskSteps([{ name: say("requirement-three-tiers"), at: "done", who: say("checked-third-version") }, { name: say("requirement-comparison-table"), at: "done", who: say("checked-third-version") },
        { name: say("requirement-faq"), at: "current", ring: "answer", who: say("needs-your-look") }])}</div>`
      + `<div class="work-card-actions">${button("primary", "accept", { "data-wl-accept": "" })}${button("secondary", "revise", { "data-wl-revise": "" })}${button("secondary", "review-item-by-item")}`
      + `${renderButton({ variant: "ghost", size: "sm", icon: "external", iconOnly: true, label: say("open-as-tab") })}${renderButton({ variant: "ghost", size: "sm", icon: "bookmark", iconOnly: true, label: say("put-on-shelf") })}</div>`,
  });
}

/** The page the platform draws for an event whose owner has no page: the owner's words and what is asked on the left, the three facts and the tasks on the right. */
function eventPage(proposal: string): string {
  const e = events(), t = tasks();
  return asking(renderEventPage({ id: "quote", place: nav("website-revamp") }), decision(proposal, true))
    .replace("data-card-name></h2>", `data-card-name>${renderOwnerMark(e.quote.owner)}<strong>${escapeHtml(e.quote.title)}</strong></h2>`)
    .replace("data-card-own hidden></div>", `data-card-own>${renderCardOwn({ words: say("quote-three-vendors"), facts: [[say("fact-due"), say("fact-due-friday")]] })}</div>`)
    .replace("data-fact-owner></dd>", `data-fact-owner>${escapeHtml(OWNER.checklist.name)}</dd>`).replace("data-fact-state></dd>", `data-fact-state data-wing="next">${escapeHtml(say("state-wait"))}</dd>`)
    .replace("<div data-card-tasks hidden></div>", `<div class="work-card-section" data-card-tasks><h4>${escapeHtml(say("in-progress"))}</h4>${renderTaskRow({ id: t.quote.id, title: t.quote.title, ring: t.quote.ring, step: t.quote.step })}</div>`);
}

/** The rows of one list, as the page draws them: an event, the tasks done for it under it, a sub-agent's step one level further in. */
function listRows(id: (typeof WORK_LIST_IDS)[number], checking = false): string {
  const e = events(), t = tasks(), item = (event: LineEventView, under = "", suggested = false) => `<div class="work-list-item"${suggested ? " data-suggested" : ""}>${renderLineEvent(event)}${under}</div>`;
  const check = (row: TaskRowView): TaskRowView => checking ? { ...row, checking: true } : row;
  if (id === "done") return [e.plan, e.weekly, e.exported].map(event => item(event)).join("") + renderListEarlier(5);
  if (id === "next") return item(e.quote) + item(e.review) + item(e.upgrade) + item({ ...e.brand, suggestion: true }, "", true);
  return item({ ...e.fix, current: true }, renderTaskRow(check({ ...t.fix, level: 1 })) + renderTaskRow(check({ id: "s-shots", title: say("update-plan-screenshots"), ring: "running", step: assistant().name, level: 2, sub: "s-shots" })))
    + item(e.goal, renderTaskRow(check({ ...t.talk, level: 1 })))
    + renderListGroup(uiText.text("workbench.work-line.no-event")) + renderTaskRow(check(t.notes));
}

/** What goes with the next message, in the product's own strip above the composer (scripts/client/assistant-context-strip.ts): the hand adds to it, nothing new is drawn. */
function handStrip(): string {
  const chip = (key: string) => `<span class="assistant-strip-chip" title="${uiText("workbench.assistant-context-strip.added")}"><span class="assistant-strip-label">${escapeHtml(say(key))}</span>`
    + `<button type="button" class="assistant-strip-act" aria-label="${escapeHtml(uiText.text("workbench.assistant-context-strip.leave-out-title", { title: say(key) }))}">×</button></span>`;
  return `<div class="assistant-context-strip" role="group" aria-label="${uiText("workbench.assistant-context-strip.going-send")}"><div class="assistant-strip-row">${chip("hand-shelf-item")}${chip("hand-idea")}${chip("hand-file")}</div></div>`;
}

function taskCard(): string {
  const e = events();
  return renderTaskCard({
    id: "t-fix", title: e.fix.title, owner: OWNER.workshop, ring: "running", state: say("in-progress-step-3"), who: say("coding-in-sandbox"),
    serves: uiText.text("workbench.work-line.placed-new-event", { name: e.fix.title }), returnsTo: e.talk.title,
    steps: [{ name: say("read-code-reproduce"), at: "done" }, { name: say("change-styles"), at: "done" }, { name: say("run-tests"), at: "current" }, { name: say("hand-back-result"), at: "todo" }],
    actions: renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.work-line.stop") }) + button("secondary", "add-note") + renderButton({ variant: "ghost", size: "sm", icon: "external", label: say("open-in-plugin", { plugin: OWNER.workshop.name }) }),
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
  const dock = (name: string) => uiText.text(`workbench.assistant-dock.${name}`);
  const head = `<header class="assistant-head"><span class="assistant-head-mark" aria-hidden="true">${onEvent ? renderOwnerMark(e.quote.owner) : icon("sparkles")}</span><h2 class="assistant-head-title">${escapeHtml(onEvent ? e.quote.title : uiText.text("workbench.assistant-tabs.new-work"))}</h2>`
    + `<span class="assistant-head-note">${escapeHtml(onEvent ? OWNER.checklist.name : nav("website-revamp"))}</span>`
    + `<span class="assistant-head-actions">${key("maximize", dock("maximize"))}${key("more", dock("more"))}${key("chevron-down", dock("minimize"))}</span></header>`;
  const takes = `<p class="assistant-page-takes"><span>${escapeHtml(dock("page-takes-words"))}</span>${renderButton({ variant: "secondary", size: "sm", label: dock("ask-assistant-instead") })}</p>`;
  const thread = `<div class="assistant-thread" role="log">${onEvent ? round(say("user-on-event"), p("assistant-on-event")) : replies(false)}</div>`;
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
    + `<aside class="assistant-side" data-info="${list || "info"}" aria-label="${escapeHtml(dock("information"))}">${tabs}${info}${lists}</aside></div></section></div>`;
}

type Example = readonly [name: string, body: string];

/** Keep every original state available in the continuous view. The compact view changes the example in place. */
function specimen(id: string, title: string, note: string, samples: string | readonly Example[], initial = 0): string {
  const choices = typeof samples === "string" ? "" : `<div class="mw-wls__choices" role="group" aria-labelledby="nav-${id}">`
    + samples.map(([label], i) => `<button type="button" data-wl-choice="${i}" aria-pressed="${i === initial}" aria-controls="${id}-${i}">${escapeHtml(label)}</button>`).join("") + "</div>";
  const content = typeof samples === "string" ? samples : samples.map(([label, example], i) =>
    `<div id="${id}-${i}" data-wl-example="${i}"${i === initial ? "" : " hidden"}><h3>${escapeHtml(label)}</h3>${example}</div>`).join("");
  return `<section class="mw-navs__item" data-nav-specimen="${id}" aria-labelledby="nav-${id}">`
    + `<header class="mw-wls__heading"><h2 id="nav-${id}">${escapeHtml(title)}</h2>${choices}</header>`
    + `<p class="mw-navs__note">${escapeHtml(note)}</p><div class="mw-navs__stage">${content}</div></section>`;
}

export function renderWorkLineSpecimens(htmlLang: string): string {
  const text = catalogBoardSay(htmlLang);
  const label = (key: string) => text(`workbench.catalog-board.line.${key}`);
  const e = events();
  const proposal = label("propose");
  const group = (...items: LineEventView[]) => items.map(event => {
    const button = renderLineEvent(event);
    // Keep unavailable items anonymous. The compact list below uses status only.
    return event.state === "denied" || event.state === "gone" ? button : button.replace('<span class="work-event-n">', renderOwnerMark(event.owner) + '<span class="work-event-n">');
  }).join("");
  const eventsOnLine = specimen("wl-event", label("events"), label("recent-note"), [
    [label("recent"), group(e.review, { ...e.fix, current: true }, { ...e.brand, fresh: true }, e.goal,
      { ...e.fix, id: "shots", title: label("screenshots"), owner: OWNER.notebook, kind: e.plan.kind, note: assistant().name }, e.upgrade)],
    [label("attention"), group(e.quote, e.talk, e.exported, e.merge)],
    [label("other"), group(e.plan, e.weekly, e.hidden) + renderLineUnreadable("Feed")],
  ]);
  const pile = (card: string) => `<div class="work-stack">${card}</div>`;
  const decisionCard = renderStackCard({ id: e.quote.id, title: e.quote.title, owner: e.quote.owner, more: 0,
    ask: label("question"), decision: { id: "d-quote", task: "t-quote", answers: ["approve", "reject"], busy: false } });
  // Put one copy of the temporary editor and receipt outside the examples.
  const revision = renderTaskDecision({ id: "preview", task: "preview", ask: proposal, changes: [], answers: [], lead: true, revising: true, busy: false });
  const controls = `<template data-wl-editor>${revision}</template>`
    + `<template data-wl-receipt><div class="mw-wls__answer"><span role="status" data-approve="${escapeHtml(label("approved"))}" data-reject="${escapeHtml(label("declined"))}"`
    + ` data-revise="${escapeHtml(label("revised"))}" data-accept="${escapeHtml(label("accepted"))}"></span>`
    + `<button type="button" data-wl-undo>${escapeHtml(label("undo"))}</button></div></template>`;
  const stack = specimen("wl-stack", label("stack"), say("stack-note"), [
    [label("single"), pile(decisionCard)],
    [label("multiple"), pile(renderStackCard({ id: e.talk.id, title: e.talk.title, owner: e.talk.owner, more: 2, ask: e.talk.note || e.talk.stateLabel }))],
    [label("review"), pile(renderStackLook({ n: 3, more: 0 }))],
    [label("empty"), pile(renderStackEmpty())],
  ]);
  const lists = specimen("wl-lists", label("lists"), label("list-note"), WORK_LIST_IDS.map(id => [
    listName(id), `<section class="work-lists"><div class="work-lists-body"><div class="work-list" data-wl-list="${id}">${listRows(id)}</div></div></section>`,
  ]), 1);
  const task = specimen("wl-task-panel", label("task"), say("task-panel-note"), taskCard());
  const reply = specimen("wl-reply", label("reply"), say("under-reply-note"), `<div class="mw-wls__thread assistant-thread">${replies()}</div>`);
  const named = (event: LineEventView, card: string) => card.replace("data-card-name></div>",
    `data-card-name>${renderOwnerMark(event.owner)}<strong>${escapeHtml(event.title)}</strong></div>`);
  const card = specimen("wl-event-card", label("card"), say("event-card-note"), [
    [label("active"), named(e.fix, liveCard())], [label("decision"), named(e.quote, eventCard(proposal))], [label("accept"), named(e.plan, acceptanceCard())],
  ], 2);
  const page = specimen("wl-event-page", label("page"), say("event-page-note"), `<div class="work-event-page-slot">${eventPage(proposal)}</div>`);
  const hand = specimen("wl-hand", label("hand"), say("hand-note"),
    `<div class="mw-wls__hand">${handStrip()}${composer(assistant())}</div><button type="button" data-wl-restore hidden>${escapeHtml(label("restore"))}</button>`);
  const whole = specimen("wl-line", label("bar"), label("bar-note"), [
    [say("ok"), line("ok")], [label("inbox"), line("wait")], [label("quiet"), line("empty")],
  ], 1);
  const dialogs = specimen("wl-dialog", say("dialog-composed"), say("dialog-composed-note"), [
    [say("conversation-new"), dialog("new", proposal)], [label("list"), dialog("list", proposal)], [label("event"), dialog("event", proposal)],
    [label("takes"), dialog("takes", proposal)], [label("offline"), dialog("offline", proposal)],
  ]);
  return controls + eventsOnLine + stack + `<div class="mw-wls__pair">${lists}${task}</div>` + reply + card + page + hand + whole + dialogs;
}

export const workLineSpecimenTitle = () => say("work-line");

/** The section's entry in the board's index. */
export const renderWorkLineIndexLink = () => `<a href="#work-line" title="${escapeHtml(say("work-line"))}">${escapeHtml(say("work-line"))}</a>`;

/** The board's section: the frame above, in the board's language, at a fixed height that scrolls inside. */
export function renderWorkLineSection(lang: WebLocale): string {
  return `<section class="mw-catalog__section" id="work-line" data-primitive="work-line"><h2>${escapeHtml(say("work-line"))}</h2>`
    + `<p class="mw-nav-section__note">${escapeHtml(say("section-note"))}</p>`
    + `<iframe class="mw-nav-frame" data-nav-frame src="/__ui/catalog/navigation?lang=${lang}&amp;sheet=work-line" title="${escapeHtml(say("work-line-specimen"))}" loading="lazy"></iframe></section>`;
}
