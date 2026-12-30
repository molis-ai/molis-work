import type { AutomaticRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { dateArg, escapeHtml as esc, icon, listArg, localDate, recurrenceTimingText, renderAlert, renderButton, renderEmpty, renderInput, renderPageHead, renderSkeleton, renderStateRing, type PluginIconName, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RecurrenceDraft } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import type { ScheduleItem, ScheduleRunView, ScheduleTaker } from "../manifest.js";
import type { ScheduleSentence } from "../sentence.js";

const uiText = globalThis.t;

/** A task being written: a new one (`id` null) or one being changed. */
export interface Draft {
  readonly id: string | null; title: string; instructions: string; mode: "once" | "repeat"; date: string; time: string; repeat: RecurrenceDraft;
  /** Whom the changes go to: a plugin and one of its folders, both empty while its times only read. */
  hand: { plugin_id: string; folder: string };
  busy: boolean; error: unknown; invalid?: string;
  /** What the form held when it opened, to tell whether leaving it loses anything. */ opened: string;
}
/** The one line a new task begins with, and what it was read as, which the person says yes to. */
export interface Sentence { text: string; read: ScheduleSentence | null; busy: boolean; error: unknown }
export interface ScheduleState {
  load: "loading" | "ready" | "failed"; error: unknown; items: ScheduleItem[]; next: string | null; modelReady: boolean;
  /** What others in the project run by themselves, and until when all of it is held back. */
  others: AutomaticRow[]; heldUntil: string | null; othersRead: boolean;
  /** Whose times could not be read; empty names when nobody could be asked. Null while all were. */
  unread: string[] | null;
  /** The row that is open (its `rowKey`); `detail` is one of Schedule's own, read whole, runs and all. */
  open: string | null; detail: ScheduleItem | null; draft: Draft | null; sentence: Sentence | null;
  /** Who can make changes here; null until it was read. `takersUnread`: it could not be. */
  takers: readonly ScheduleTaker[] | null; takersUnread: boolean;
  /** The task the person is being asked about, on the card at the head of the page. */
  asking: string | null;
}
export const takerOf = ({ takers }: Pick<ScheduleState, "takers">, plugin_id: string | undefined): ScheduleTaker | undefined => takers?.find(one => one.plugin_id === plugin_id);

const date = (at: string, style: Parameters<typeof dateArg>[1]): string => uiText.text("common.generated.formatted", { value: dateArg(at, style) });
const daysAway = (at: string): number => Math.round((Date.parse(`${localDate(new Date(at))}T12:00:00Z`) - Date.parse(`${localDate()}T12:00:00Z`)) / 86_400_000);
/** A time to come or gone by, as short as it can be said: today's by the clock alone. */
export function whenLabel(at: string): string {
  const away = daysAway(at), time = date(at, "time");
  return away === 0 ? uiText.text("schedule.when.today", { time }) : away === 1 ? uiText.text("schedule.when.tomorrow", { time }) : away === -1 ? uiText.text("schedule.when.yesterday", { time }) : date(at, "month-day-time");
}
/** Its rule or its one time, in words. */
export function timingLabel(item: Pick<ScheduleItem, "run_at" | "repeat">): string {
  if (!item.repeat) return uiText.text("schedule.when.once", { time: whenLabel(item.run_at!) });
  return recurrenceTimingText(item.repeat);
}
const every = (minutes: number): string => minutes % 60 ? uiText.text("schedule.when.every-minutes", { count: minutes }) : uiText.text("schedule.when.every-hours", { count: minutes / 60 });
function whenOf({ when }: AutomaticRow): string {
  return "at" in when ? timingLabel({ run_at: when.at, repeat: null }) : "rule" in when ? timingLabel({ run_at: null, repeat: when.rule }) : "every_minutes" in when ? every(when.every_minutes)
    : uiText.text("schedule.when.watches", { title: when.watches });
}

const RUN: Record<ScheduleRunView["state"], { ring: StateRingState | null; key: `schedule.run.${"running" | "waiting" | "succeeded" | "failed" | "missed" | "gone"}` }> = {
  running: { ring: "running", key: "schedule.run.running" }, waiting: { ring: "answer", key: "schedule.run.waiting" }, succeeded: { ring: "done", key: "schedule.run.succeeded" }, failed: { ring: "failed", key: "schedule.run.failed" },
  missed: { ring: null, key: "schedule.run.missed" }, gone: { ring: "done", key: "schedule.run.gone" },
};
const mark = (run: ScheduleRunView): string => { const { ring } = RUN[run.state]; return ring ? renderStateRing({ state: ring }) : icon("clock"); };
/** The same in a word or two, where a line has room for no more. */
const brief = ({ state }: ScheduleRunView): string => state === "missed" ? uiText.text("schedule.last.missed") : uiText.text(RUN[state === "gone" ? "succeeded" : state].key);
const reason = (run: ScheduleRunView): string => !run.problem ? "" : uiText.text(run.problem.text_key, run.problem.text_args);

// ---- The table -----------------------------------------------------------------------------------------------------------------

/** One line of the table, whoever's it is. */
interface Line {
  readonly key: string; readonly title: string; readonly group: Group; readonly when: string; readonly sort: string;
  readonly note: string; readonly warn: boolean; readonly who: string; readonly glyph: PluginIconName;
}
const GROUPS = ["ask", "today", "tomorrow", "later", "always", "off"] as const;
type Group = (typeof GROUPS)[number];
const GROUP_KEY = { ask: "schedule.group.ask", today: "schedule.group.today", tomorrow: "schedule.group.tomorrow", later: "schedule.group.later", always: "schedule.group.always", off: "schedule.group.off" } as const satisfies Record<Group, string>;
/** Another owner's row, by its source: two of them may use the same id. */
export const rowKey = (row: AutomaticRow): string => `${row.source.provider_id}:${row.id}`;
const byDay = (at: string): Group => { const away = daysAway(at); return away <= 0 ? "today" : away === 1 ? "tomorrow" : "later"; };
/** In a group of one day the clock is enough; further on the weekday comes with it, and past a week the date. */
const shortWhen = (at: string): string => { const away = daysAway(at); return away <= 1 ? date(at, "time") : away < 7 ? uiText.text("schedule.when.weekday", { day: date(at, "weekday"), time: date(at, "time") }) : date(at, "month-day-time"); };
const gone = (at: string, said: string): string => uiText.text("schedule.last.at", { time: daysAway(at) === 0 ? date(at, "time") : date(at, "month-day"), result: said });

const needsModel = (item: ScheduleItem, state: ScheduleState): boolean => !state.modelReady && item.state === "on";
function ownLine(item: ScheduleItem, state: ScheduleState): Line {
  const [last] = item.runs, asks = last?.state === "waiting", stuck = needsModel(item, state);
  const note = stuck ? uiText.text("schedule.last.no-model") : !last ? ""
    : last.state === "running" || last.state === "waiting" ? brief(last) : gone(last.due_at, brief(last));
  return { key: item.id, title: item.title, group: asks ? "ask" : item.next_at ? byDay(item.next_at) : "off", sort: item.next_at ?? item.updated_at,
    when: asks && last ? whenLabel(last.due_at) : item.next_at ? shortWhen(item.next_at) : item.state === "ended" ? uiText.text("schedule.state.ended") : uiText.text("schedule.state.paused"),
    note, warn: asks || stuck, who: uiText.text("schedule.detail.assistant"), glyph: "sparkles" };
}
const HOW = { running: "schedule.run.running", waiting: "schedule.run.waiting", done: "schedule.run.succeeded", failed: "schedule.run.failed" } as const;
function otherLine(row: AutomaticRow): Line {
  const { last, when } = row, always = "watches" in when || "every_minutes" in when, asks = row.state === "waiting";
  return { key: rowKey(row), title: row.title, sort: row.next_at ?? last?.at ?? "", group: asks ? "ask" : row.state === "off" ? "off" : always ? "always" : row.next_at ? byDay(row.next_at) : "off",
    when: asks && last ? whenLabel(last.at) : row.state === "off" ? uiText.text("schedule.state.paused") : "watches" in when ? uiText.text("schedule.when.on-change") : "every_minutes" in when ? every(when.every_minutes) : row.next_at ? shortWhen(row.next_at) : "",
    note: asks ? uiText.text("schedule.run.waiting") : !last ? "" : last.state === "running" ? uiText.text(HOW.running) : gone(last.at, uiText.text(HOW[last.state])),
    warn: asks, who: row.origin.title, glyph: (row.origin.icon ?? (row.origin.plugin_id ? "package" : "message")) as PluginIconName };
}
/** Every line in its order. The open one is there even when the table was read only as far as another page. */
function linesOf(state: ScheduleState): Line[] {
  const { items, detail } = state, own = detail && !items.some(item => item.id === detail.id) ? [...items, detail] : items;
  return [...own.map(item => ownLine(item, state)), ...state.others.map(otherLine)]
    .sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || (a.group === "ask" || a.group === "off" ? b.sort.localeCompare(a.sort) : a.sort.localeCompare(b.sort)) || a.title.localeCompare(b.title));
}

function renderLine(line: Line, state: ScheduleState): string {
  const opened = state.open === line.key;
  return `<li><button type="button" class="sch-row" data-schedule-row="${esc(line.key)}" aria-expanded="${opened}"${line.group === "off" || state.heldUntil && line.group !== "ask" ? " data-dimmed" : ""}>
    <span class="sch-when">${esc(line.when)}</span><b class="sch-title">${esc(line.title)}</b>
    <span class="sch-last"${line.warn ? " data-warn" : ""}>${esc(line.note)}</span>
    <span class="sch-who">${icon(line.glyph)}<span>${esc(line.who)}</span></span>
  </button>${opened ? `<div class="sch-open" data-schedule-slot></div>` : ""}</li>`;
}

const addButton = (): string => renderButton({ label: uiText.text("schedule.action.new"), icon: "plus", variant: "primary", attrs: { "data-schedule-act": "new" } });
const count = (state: ScheduleState): number => state.items.length + state.others.length;
/** The next eight in the morning, until when one press holds everything back. */
export function nextMorning(): string {
  const at = new Date();
  if (at.getHours() >= 8) at.setDate(at.getDate() + 1);
  at.setHours(8, 0, 0, 0);
  return at.toISOString();
}
/** The page's head. It stays while the table under it is drawn again; with nothing yet, the empty page has the one button. */
export function renderHead(state: ScheduleState): string {
  const total = count(state), some = Boolean(total || state.unread || state.heldUntil), hold = !some ? "" : renderButton({ label: state.heldUntil ? uiText.text("schedule.hold.release") : uiText.text("schedule.hold.until", { time: date(nextMorning(), "time") }), variant: "ghost", attrs: { "data-schedule-act": state.heldUntil ? "release" : "hold" } });
  return renderPageHead({ directory: true, title: uiText.text("schedule.directory.name"), ...(total ? { count: state.next ? `${total}+` : String(total) } : {}), ...(some ? { actions: hold + addButton() } : {}), more: { id: "schedule-page-more", help: true } });
}

/** Above the table while no model is chosen: how many of the Assistant's cannot run, which comes first, and the one way on. */
function renderNoModel(state: ScheduleState): string {
  const waiting = state.items.filter(item => needsModel(item, state));
  if (!waiting.length) return "";
  return `<section class="sch-notice" role="status"><div><b>${uiText("schedule.no-model.title", { count: waiting.length })}</b>
    <p>${uiText("schedule.no-model.next", { time: whenLabel(waiting[0]!.next_at!), title: uiText.text("common.punctuation.quoted", { value: waiting[0]!.title }) })}</p></div>
    ${renderButton({ label: uiText.text("schedule.no-model.choose"), variant: "primary", attrs: { "data-schedule-act": "model" } })}</section>`;
}
const renderHeld = (state: ScheduleState): string => !state.heldUntil ? "" : `<section class="sch-notice" role="status"><div><b>${uiText("schedule.hold.title", { time: whenLabel(state.heldUntil) })}</b><p>${uiText("schedule.hold.body")}</p></div></section>`;
const renderUnread = ({ unread }: ScheduleState): string => !unread ? "" : renderAlert({ tone: "warning", className: "sch-unread",
  title: unread.length ? uiText.text("schedule.unread.title", { names: uiText.text("common.generated.formatted", { value: listArg(unread) }) }) : uiText.text("schedule.unread.all"),
  body: uiText.text("schedule.unread.body"), actions: [{ label: uiText.text("schedule.unread.retry"), attrs: { "data-schedule-act": "again" } }] });

export function renderList(state: ScheduleState): string {
  if (state.load === "loading") return renderSkeleton();
  if (state.load === "failed") return `<p class="mw-action-status" role="alert" data-schedule-load-error></p>`;
  const lines = linesOf(state), unread = renderUnread(state);
  // Nothing is said to run by itself only once everyone was asked and answered.
  if (!lines.length) return renderHeld(state) + unread + (state.sentence || state.draft || state.unread ? "" : !state.othersRead ? renderSkeleton() : renderEmpty({ icon: "timer", title: uiText.text("schedule.list.empty-title"), body: uiText.text("schedule.list.empty-body"), ...(state.heldUntil ? {} : { action: addButton() }) }));
  return `${renderHeld(state)}${unread}${renderNoModel(state)}
    ${GROUPS.map(group => { const own = lines.filter(line => line.group === group); return own.length ? `<section class="sch-group"><h2>${uiText(GROUP_KEY[group])}</h2><ul class="sch-rows">${own.map(line => renderLine(line, state)).join("")}</ul></section>` : ""; }).join("")}
    ${state.next ? `<div class="sch-more">${renderButton({ label: uiText.text("schedule.list.more"), variant: "ghost", attrs: { "data-schedule-act": "more" } })}</div>` : ""}`;
}

// ---- A new one ------------------------------------------------------------------------------------------------------------------

/** The line a new task begins with. What it was read as stands under it until the person says yes; nothing is kept before that. */
export function renderSentence({ text, read, busy }: Sentence, state: Pick<ScheduleState, "takers">): string {
  const to = read?.hand_to && takerOf(state, read.hand_to.plugin_id);
  const how = !read ? "" : read.repeat ? timingLabel({ run_at: null, repeat: read.repeat }) : read.once ? timingLabel({ run_at: new Date(`${read.once.date}T${read.once.time}`).toISOString(), repeat: null }) : "";
  return `<form class="sch-sentence" data-schedule-sentence><label class="mw-input-group">${icon("timer")}<input class="mw-input" name="sentence" autocomplete="off" value="${esc(text)}" placeholder="${uiText("schedule.sentence.placeholder")}" aria-label="${uiText("schedule.action.new")}"${busy ? " readonly" : ""}></label>${
    renderButton({ label: uiText.text("schedule.sentence.close"), icon: "x", iconOnly: true, variant: "ghost", attrs: { "data-schedule-act": "close" } })}</form>
    ${read ? `<div class="sch-read"><p><b>${esc(read.title || read.instructions)}</b></p>${read.title && read.title !== read.instructions ? `<p>${esc(read.instructions)}</p>` : ""}<p class="sch-muted">${esc(how)} · ${to ? uiText("schedule.sentence.hands", { plugin: to.title }) : uiText("schedule.sentence.who")}</p>${read.unclear ? `<p class="sch-muted">${esc(read.unclear)}</p>` : ""}
      <div class="sch-acts">${renderButton({ label: uiText.text("schedule.sentence.yes"), variant: "primary", size: "sm", attrs: { "data-schedule-act": "yes" } })}${renderButton({ label: uiText.text("schedule.sentence.change"), variant: "ghost", size: "sm", attrs: { "data-schedule-act": "by-hand" } })}</div></div>`
      : `<p class="sch-muted sch-hint">${uiText(busy ? "schedule.sentence.reading" : "schedule.sentence.hint")} ${busy ? "" : renderButton({ label: uiText.text("schedule.sentence.by-hand"), variant: "link", size: "sm", attrs: { "data-schedule-act": "by-hand" } })}</p>`}
    <p class="mw-action-status" role="alert" data-schedule-error hidden></p>`;
}

// ---- One row, open --------------------------------------------------------------------------------------------------------------

function renderRun(run: ScheduleRunView): string {
  const why = reason(run);
  return `<li>${mark(run)}<time datetime="${esc(run.due_at)}">${esc(whenLabel(run.due_at))}</time><span>${uiText(RUN[run.state].key)}${why ? `<small>${esc(why)}</small>` : ""}${run.reply ? `<small>${esc(run.reply)}</small>` : ""}</span>${
    run.work_id && run.state !== "gone" ? renderButton({ label: uiText.text("schedule.run.open"), variant: "ghost", size: "sm", attrs: { "data-schedule-work": run.work_id } }) : ""}</li>`;
}

const act = (name: string, label: string, variant: "primary" | "secondary" | "ghost" = "secondary", glyph?: PluginIconName): string => renderButton({ label, variant, size: "sm", ...(glyph ? { icon: glyph } : {}), attrs: { "data-schedule-act": name } });
const problemSlot = `<p class="mw-action-status" role="alert" data-schedule-error hidden></p>`;

/** Who makes the changes, and what stands in the way of that; nothing for a task whose times only read. */
function renderHand({ id, hand_to }: ScheduleItem, state: Pick<ScheduleState, "takers" | "takersUnread" | "asking">): string {
  if (!hand_to || !state.takers && !state.takersUnread) return "";
  if (!state.takers) return `<p class="sch-muted">${uiText("schedule.hand.unread")}</p>`;
  const to = takerOf(state, hand_to.plugin_id), plugin = to?.title ?? "", folder = to?.folders.find(one => one.workspace_id === hand_to.folder);
  if (!to) return `<p class="sch-hand" data-warn>${uiText("schedule.hand.gone")}</p>`;
  if (to.problem) return `<p class="sch-hand" data-warn>${uiText("schedule.hand.stuck", { plugin })} ${esc(to.problem)}</p>`;
  if (hand_to.folder ? !folder : to.folders.length > 1) return `<p class="sch-hand" data-warn>${uiText("schedule.hand.no-folder", { plugin })}</p>`;
  if (state.asking === id) return `<p class="sch-hand" role="status">${uiText("schedule.hand.asking")}</p>`;
  if (!to.lets) return `<p class="sch-hand" data-warn>${uiText("schedule.hand.not-let", { plugin })} ${renderButton({ label: uiText.text("schedule.hand.let"), size: "sm", attrs: { "data-schedule-act": "let" } })}</p>`;
  return `<p class="sch-hand">${folder && to.folders.length > 1 ? uiText("schedule.hand.to-folder", { plugin, folder: folder.name }) : uiText("schedule.hand.to", { plugin })}</p>`;
}

export function renderDetail(item: ScheduleItem, state: Pick<ScheduleState, "takers" | "takersUnread" | "asking">): string {
  const paused = item.state === "paused";
  return `<p class="sch-muted">${esc(timingLabel(item))}</p>
    <blockquote class="sch-said">${esc(item.instructions)}</blockquote>${renderHand(item, state)}
    <ol class="sch-runs">${item.runs.length ? item.runs.map(renderRun).join("") : `<li class="sch-muted">${uiText("schedule.last.none")}</li>`}</ol>
    <p class="sch-muted">${uiText(item.hand_to ? "schedule.detail.after-handed" : "schedule.detail.after-task")}</p>${problemSlot}
    <div class="sch-acts">${act("run", uiText.text("schedule.action.run-now"), "secondary", "play")}${item.state === "ended" ? "" : act(paused ? "on" : "off", uiText.text(paused ? "schedule.action.turn-on" : "schedule.action.turn-off"))}${
      act("edit", uiText.text("schedule.action.change"), "ghost")}${act("delete", uiText.text("schedule.action.delete"), "ghost")}</div>`;
}
/** One of somebody else's: what it is, how it went, and where it is changed. Only stopping it is offered here, when its owner does. */
export function renderOther(row: AutomaticRow): string {
  const { last } = row, asks = row.state === "waiting";
  // How often it looks is on its row already; when it looks next is not.
  const when = "every_minutes" in row.when && row.next_at ? uiText.text("schedule.detail.next", { time: whenLabel(row.next_at) }) : whenOf(row);
  return `<p class="sch-muted">${esc(when)}</p>
    <ol class="sch-runs"><li${last ? "" : ` class="sch-muted"`}>${last ? `${renderStateRing({ state: ({ running: "running", waiting: "answer", done: "done", failed: "failed" } as const)[last.state] })}<time datetime="${esc(last.at)}">${esc(whenLabel(last.at))}</time><span>${uiText(HOW[last.state])}</span>` : uiText("schedule.last.none")}</li></ol>${problemSlot}
    <div class="sch-acts">${act("there", uiText.text(asks ? "schedule.other.look" : "schedule.other.open", { name: row.origin.title }), asks ? "primary" : "ghost")}${row.stop ? act("stop-other", uiText.text("schedule.action.turn-off")) : ""}</div>`;
}

/** Who makes the changes. Left out while nobody can and nobody was chosen: its times only read then, as the page says elsewhere. */
function renderHandField({ hand }: Draft, state: Pick<ScheduleState, "takers" | "takersUnread">): string {
  if (!state.takers) return state.takersUnread ? `<p class="sch-muted sch-prop-note">${uiText("schedule.hand.unread")}</p>` : "";
  const able = state.takers.filter(one => !one.problem || one.plugin_id === hand.plugin_id), to = takerOf(state, hand.plugin_id), folders = to?.folders ?? [];
  if (!able.length && !hand.plugin_id) return "";
  const option = (value: string, label: string, chosen: string): string => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${esc(label)}</option>`;
  const label = uiText("schedule.form.hand-to");
  return `<div class="sch-prop"><span class="sch-prop__name">${label}</span><div class="sch-prop__value"><select class="mw-select" name="hand" aria-label="${label}">${option("", uiText.text("schedule.form.hand-none"), hand.plugin_id)}${able.map(one => option(one.plugin_id, one.title, hand.plugin_id)).join("")}${hand.plugin_id && !to ? option(hand.plugin_id, uiText.text("schedule.form.hand-gone"), hand.plugin_id) : ""}</select>${
    folders.length > 1 ? `<select class="mw-select" name="folder" aria-label="${uiText("schedule.form.hand-folder")}">${folders.some(one => one.workspace_id === hand.folder) ? "" : option("", uiText.text("schedule.form.hand-folder-choose"), "")}${folders.map(one => option(one.workspace_id, one.name, hand.folder)).join("")}</select>` : ""}${
    to && !to.lets ? `<small>${uiText("schedule.form.hand-hint")}</small>` : ""}</div></div>`;
}

/** Writing it down: the name and the words are written straight onto the card, and when it runs and who makes changes stand under them as two lines. */
export function renderForm(draft: Draft, state: Pick<ScheduleState, "takers" | "takersUnread">): string {
  const modes = (["repeat", "once"] as const).map(mode => `<button type="button" class="mw-toggle" aria-pressed="${draft.mode === mode}" data-schedule-mode="${mode}">${uiText(mode === "once" ? "schedule.form.once" : "schedule.form.repeat")}</button>`).join("");
  const when = draft.mode === "repeat" ? `<details class="sch-repeat"${draft.id ? " open" : ""}>
      <summary><span data-schedule-timing aria-live="polite"></span>${icon("chevron-down")}</summary>
      <div data-schedule-recurrence></div></details>`
    : `<div class="sch-once">${renderInput({ type: "date", value: draft.date, attrs: { name: "date", "data-mw-date": true, min: localDate(), "aria-label": uiText.text("schedule.form.date") } })}${renderInput({ type: "time", value: draft.time, attrs: { name: "time", "aria-label": uiText.text("schedule.form.time") } })}</div>`;
  const name = uiText("schedule.form.name");
  return `<form class="sch-form" data-schedule-form novalidate aria-label="${uiText(draft.id ? "schedule.action.change" : "schedule.action.new")}">
    <div class="sch-write"><input class="sch-write__name" data-plain-field name="title" autocomplete="off" value="${esc(draft.title)}" placeholder="${name}" aria-label="${name}"><textarea class="sch-write__words" data-plain-field data-fit name="instructions" rows="3" placeholder="${uiText("schedule.form.instructions-placeholder")}" aria-label="${uiText("schedule.form.instructions")}">${esc(draft.instructions)}</textarea></div>
    <div class="sch-props"><div class="sch-prop"><span class="sch-prop__name">${uiText("schedule.detail.when")}</span><div class="sch-prop__value">${when}<span class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("schedule.detail.when")}">${modes}</span></div></div>
    ${renderHandField(draft, state)}</div>
    </form><div class="sch-acts" data-end>${problemSlot}${act("back", uiText.text("schedule.action.cancel"), "ghost")}${act("save", uiText.text("schedule.form.save"), "primary")}</div>`;
}
