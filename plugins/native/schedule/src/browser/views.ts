import type { AutomaticRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { dateArg, escapeHtml as esc, icon, listArg, localDate, recurrenceTimingText, renderAlert, renderButton, renderDirectoryViews, renderEmpty, renderMenuItem, renderInput, renderPageHead, renderSkeleton, renderStateRing, type PluginIconName, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RecurrenceDraft } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import type { ScheduleItem, ScheduleRunView, ScheduleTaker } from "../manifest.js";
import type { ScheduleSentence } from "../sentence.js";

const uiText = globalThis.t;

/** A task being written: a new one (`source` null) or one being changed. */
export interface Draft {
  readonly source: ScheduleItem | null; title: string; instructions: string; mode: "once" | "repeat"; date: string; time: string; repeat: RecurrenceDraft;
  hand: { plugin_id: string; folder: string };
  error: unknown; invalid?: string; recovered?: boolean; checking?: Partial<Draft["opened"]>;
  /** What the form held when it opened, to tell whether leaving it loses anything. */ opened: { title: string; instructions: string; timing: string; hand: string };
}
/** The one line a new task begins with, and what it was read as, which the person says yes to. */
export interface Sentence { text: string; read: ScheduleSentence | null; busy: boolean; error: unknown }
export interface ScheduleState {
  /** The folder shown at the last paint can differ from a newly read default. */
  shownFolder: string | null | undefined;
  takers: readonly ScheduleTaker[] | null; takersUnread: boolean; asking: string | null;
  load: "loading" | "ready" | "failed"; error: unknown; items: ScheduleItem[]; next: string | null; modelReady: boolean;
  /** What others in the project run by themselves, and until when all of it is held back. */
  others: AutomaticRow[]; heldUntil: string | null; othersRead: boolean;
  /** Whose times could not be read; empty names when nobody could be asked. Null while all were. */
  unread: string[] | null;
  filter: "all" | "assistant" | "other" | "off"; query: string; history: boolean; expanded: string | null; selected: string | null;
  /** An owned task id or another plugin’s row key. Only owned tasks have a full run history here. */
  open: string | null; detail: ScheduleItem | null; readError?: unknown; draft: Draft | null; sentence: Sentence | null;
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
export function whenOf({ when }: AutomaticRow): string {
  return "at" in when ? timingLabel({ run_at: when.at, repeat: null }) : "rule" in when ? timingLabel({ run_at: null, repeat: when.rule }) : "every_minutes" in when ? every(when.every_minutes)
    : "on_open" in when ? uiText.text("schedule.when.on-open-detail") : "awaits" in when ? uiText.text("schedule.when.awaits", { title: when.awaits }) : uiText.text("schedule.when.watches", { title: when.watches });
}

export const RUN: Record<ScheduleRunView["state"], { ring: StateRingState | null; key: `schedule.run.${"running" | "waiting" | "succeeded" | "failed" | "missed" | "gone"}` }> = {
  running: { ring: "running", key: "schedule.run.running" }, waiting: { ring: "answer", key: "schedule.run.waiting" }, succeeded: { ring: "done", key: "schedule.run.succeeded" }, failed: { ring: "failed", key: "schedule.run.failed" },
  missed: { ring: null, key: "schedule.run.missed" }, gone: { ring: "done", key: "schedule.run.gone" },
};
export const mark = (run: ScheduleRunView): string => { const { ring } = RUN[run.state]; return ring ? renderStateRing({ state: ring }) : icon("clock"); };
/** The same in a word or two, where a line has room for no more. */
const brief = ({ state }: ScheduleRunView): string => state === "missed" ? uiText.text("schedule.last.missed") : uiText.text(RUN[state].key);
export const reason = (run: ScheduleRunView): string => !run.problem ? "" : uiText.text(run.problem.text_key, run.problem.text_args);

interface Line {
  key: string; title: string; group: "ask" | "scheduled" | "always" | "off" | "awaits"; sort: string;
  when: string; note: string; status: string; symbol: string; warn: boolean; other: boolean; paused: boolean;
}
const priority = { ask: 0, scheduled: 1, always: 2, off: 3, awaits: 4 };
export const rowKey = (row: AutomaticRow): string => `${row.source.provider_id}:${row.id}`;
const needsModel = (item: ScheduleItem, state: ScheduleState): boolean => !state.modelReady && item.state === "on";
function ownLine(item: ScheduleItem, state: ScheduleState): Line {
  const [last] = item.runs, asks = last?.state === "waiting", stuck = needsModel(item, state), off = item.state !== "on";
  const inactive = item.needs_review ? uiText.text("schedule.setup.paused") : off ? uiText.text(item.state === "ended" ? "schedule.state.ended" : "schedule.state.paused") : "";
  const status = asks ? brief(last) : off ? inactive
    : stuck ? uiText.text("schedule.last.no-model") : last ? brief(last) : uiText.text("schedule.last.none");
  return { key: item.id, title: item.title, other: false, paused: item.state === "paused", group: asks ? "ask" : off ? "off" : "scheduled", sort: item.next_at ?? item.updated_at,
    when: item.next_at ? whenLabel(item.next_at) : asks ? inactive : "", note: item.repeat ? timingLabel(item) : uiText.text("schedule.form.once"),
    status, symbol: asks ? mark(last) : off ? icon("pause") : stuck ? icon("circle-alert") : last ? mark(last) : "", warn: asks || stuck || item.needs_review };
}
export const HOW = { running: "schedule.run.running", waiting: "schedule.run.waiting", done: "schedule.run.succeeded", failed: "schedule.run.failed", stopped: "schedule.run.stopped", unknown: "schedule.run.unknown" } as const;
function otherLine(row: AutomaticRow): Line {
  const { last, when } = row, awaits = "awaits" in when, always = "watches" in when || "every_minutes" in when || "on_open" in when, asks = row.state === "waiting", off = row.state === "off";
  return { key: rowKey(row), title: row.title, other: true, paused: off, sort: row.next_at ?? last?.at ?? row.since ?? "", group: awaits ? "awaits" : asks ? "ask" : off ? "off" : always ? "always" : "scheduled",
    when: off ? "" : "watches" in when ? uiText.text("schedule.when.on-change") : awaits ? row.since ? uiText.text("schedule.when.since", { time: whenLabel(row.since) }) : "" : "on_open" in when ? uiText.text("schedule.when.on-open") : "every_minutes" in when ? every(when.every_minutes) : row.next_at ? whenLabel(row.next_at) : whenOf(row),
    note: row.origin.title, status: awaits ? row.so_far ?? uiText.text("schedule.wait.nothing-yet") : asks ? uiText.text("schedule.run.waiting") : off ? uiText.text("schedule.state.paused") : last ? uiText.text(HOW[last.state]) : uiText.text("schedule.state.active"),
    warn: asks, symbol: off ? icon("pause") : asks ? renderStateRing({ state: "answer" }) : "" };
}

/** List, previous/next and the position picker always use the same filtered order. */
export function linesOf(state: ScheduleState): Line[] {
  const { items, detail, filter } = state, query = state.query.trim().toLocaleLowerCase();
  const own = items.map(item => item.id === detail?.id ? detail : item);
  if (detail && !own.includes(detail)) own.push(detail);
  return [...own.map(item => ownLine(item, state)), ...state.others.map(otherLine)]
    .filter(line => (filter === "all" || (filter === "off" ? line.paused : line.other === (filter === "other")))
      && (!query || line.title.toLocaleLowerCase().includes(query)))
    .sort((a, b) => priority[a.group] - priority[b.group] || (a.group === "ask" || a.group === "off" ? b.sort.localeCompare(a.sort) : a.sort.localeCompare(b.sort)) || a.title.localeCompare(b.title));
}
function renderLine(line: Line, state: ScheduleState): string {
  const who = line.other ? esc(line.note) : `${uiText("schedule.detail.assistant")} · ${esc(line.note)}`;
  return `<li><button type="button" class="sch-row" data-schedule-row="${esc(line.key)}" data-group="${line.group}"${state.selected === line.key ? ' aria-current="true"' : ""}${line.group === "off" || state.heldUntil && line.group !== "ask" ? " data-dimmed" : ""}>
    <span class="sch-name"><b class="sch-title">${esc(line.title)}</b><span class="sch-who">${who}</span></span>
    <span class="sch-when">${line.when ? icon("clock") + esc(line.when) : "—"}</span>
    <span class="sch-last"${line.warn ? " data-warn" : ""}>${line.symbol}${esc(line.status)}</span>
  </button></li>`;
}

const addButton = (): string => act("new", uiText.text("schedule.action.new"), "primary", "plus");
const count = (state: ScheduleState): number => state.items.length + state.others.length;
/** The next eight in the morning, until when one press holds everything back. */
export function nextMorning(): string {
  const at = new Date();
  if (at.getHours() >= 8) at.setDate(at.getDate() + 1);
  at.setHours(8, 0, 0, 0);
  return at.toISOString();
}
export function renderHead(state: ScheduleState): string {
  const total = count(state), some = Boolean(total || state.unread || state.heldUntil);
  const hold = !some || state.heldUntil ? "" : renderMenuItem({ label: uiText.text("schedule.hold.until", { time: date(nextMorning(), "time") }), iconName: "pause", attrs: { "data-schedule-act": "hold" } });
  const manual = some && state.modelReady ? renderMenuItem({ label: uiText.text("schedule.sentence.by-hand"), iconName: "edit", attrs: { "data-schedule-act": "manual" } }) : "";
  const search = total ? renderButton({ label: uiText.text("schedule.list.search"), icon: "search", iconOnly: true, variant: "ghost", attrs: { "data-schedule-act": "search" } }) : "";
  const labels = { all: uiText.text("schedule.filter.all"), assistant: uiText.text("schedule.detail.assistant"), other: uiText.text("schedule.filter.other"), off: uiText.text("schedule.state.paused") };
  return renderPageHead({ title: uiText.text("schedule.directory.name"), ...(total ? {
    count: state.next ? `${total}+` : String(total),
    search: { label: uiText.text("schedule.list.search"), attrs: { "data-schedule-search": true } },
    views: renderDirectoryViews({ label: uiText.text("schedule.filter.label"), choices: Object.entries(labels).map(([key, label]) => ({
      label, active: state.filter === key, attrs: { "data-schedule-filter": key },
    })) }),
  } : {}), ...(some ? { actions: search + addButton() } : {}), more: { id: "schedule-page-more", items: hold + manual, help: true } });
}

/** Above the table while no model is chosen: how many of the Assistant's cannot run, which comes first, and the one way on. */
export function renderNoModel(state: ScheduleState): string {
  const waiting = state.items.filter(item => needsModel(item, state));
  if (!waiting.length) return "";
  const next = waiting.reduce((a, b) => a.next_at! <= b.next_at! ? a : b);
  return `<section class="sch-notice" role="status"><div><b>${uiText("schedule.no-model.title", { count: waiting.length })}</b>
    <p>${uiText("schedule.no-model.next", { time: whenLabel(next.next_at!), title: uiText.text("common.punctuation.quoted", { value: next.title }) })}</p></div>
    ${act("model", uiText.text("schedule.no-model.choose"), "secondary")}</section>`;
}
export const renderHeld = (state: ScheduleState): string => !state.heldUntil ? "" : `<section class="sch-notice" role="status"><div><b>${uiText("schedule.hold.title", { time: whenLabel(state.heldUntil) })}</b><p>${uiText("schedule.hold.body")}</p></div>${act("release", uiText.text("schedule.hold.release"), "ghost")}</section>`;
export const renderUnread = ({ unread }: ScheduleState): string => !unread ? "" : renderAlert({ tone: "warning", className: "sch-unread",
  title: unread.length ? uiText.text("schedule.unread.title", { names: uiText.text("common.generated.formatted", { value: listArg(unread) }) }) : uiText.text("schedule.unread.all"),
  body: uiText.text("schedule.unread.body"), actions: [{ label: uiText.text("schedule.unread.retry"), attrs: { "data-schedule-act": "again" } }] });

export function renderList(state: ScheduleState): string {
  if (state.load === "loading") return renderSkeleton();
  if (state.load === "failed") return `<p class="mw-action-status" role="alert" data-schedule-load-error></p>`;
  const lines = linesOf(state), notices = renderHeld(state) + renderUnread(state);
  if (!count(state)) return notices + (state.sentence || state.draft || state.unread ? "" : !state.othersRead ? renderSkeleton() : renderEmpty({ icon: "timer", title: uiText.text("schedule.list.empty-title"), body: uiText.text("schedule.list.empty-body"), ...(state.heldUntil ? {} : { action: addButton() }) }));
  const partial = state.next && (state.query.trim() || state.filter !== "all");
  // What conversations wait for has no next time and is not turned off: it stands by itself, last.
  const timed = lines.filter(({ group }) => group !== "awaits"), awaited = lines.filter(({ group }) => group === "awaits"), list = (some: readonly Line[]) => `<ul class="sch-rows">${some.map(line => renderLine(line, state)).join("")}</ul>`;
  const rows = lines.length ? `${timed.length ? `<div class="sch-columns"><span>${uiText("schedule.list.task")}</span><span>${uiText("schedule.list.next")}</span><span>${uiText("schedule.list.status")}</span></div>
    ${list(timed)}` : ""}${awaited.length ? `<h2 class="sch-heading">${uiText("schedule.wait.heading")}</h2>${list(awaited)}` : ""}`
    : partial || state.unread || !state.othersRead ? "" : `<p role="status" class="sch-more sch-muted">${uiText("schedule.list.no-matches")}</p>`;
  return `${notices}${state.draft ? "" : renderNoModel(state)}${rows}
    ${state.next ? `<div class="sch-more">${partial ? `<p class="sch-muted">${uiText("schedule.list.partial")}</p>` : ""}${act("more", uiText.text("schedule.list.more"), "ghost")}</div>` : ""}`;
}

// ---- A new one ------------------------------------------------------------------------------------------------------------------

/** The line a new task begins with. What it was read as stands under it until the person says yes; nothing is kept before that. */
export function renderSentence({ text, read, busy }: Sentence, state: ScheduleState): string {
  const to = read?.hand_to && takerOf(state, read.hand_to.plugin_id);
  const how = !read ? "" : read.repeat ? timingLabel({ run_at: null, repeat: read.repeat }) : read.once ? timingLabel({ run_at: new Date(`${read.once.date}T${read.once.time}`).toISOString(), repeat: null }) : "";
  return `<form class="sch-sentence" data-schedule-sentence><label class="mw-input-group">${icon("timer")}<input class="mw-input" name="sentence" autocomplete="off" value="${esc(text)}" placeholder="${uiText("schedule.sentence.placeholder")}" aria-label="${uiText("schedule.action.new")}"${busy ? " readonly" : ""}></label>${
    read ? "" : renderButton({ label: uiText.text("schedule.sentence.next"), type: "submit", disabled: busy })}</form>
    ${read ? `<div class="sch-read"><p><b>${esc(read.title || read.instructions)}</b></p>${read.title && read.title !== read.instructions ? `<p>${esc(read.instructions)}</p>` : ""}<p class="sch-muted">${esc(how)} · ${to ? uiText("schedule.sentence.hands", { plugin: to.title }) : uiText("schedule.sentence.who")}</p>${read.unclear ? `<p class="sch-muted">${esc(read.unclear)}</p>` : ""}
      <div class="sch-acts">${act("yes", uiText.text("schedule.sentence.yes"), "primary")}${act("by-hand", uiText.text("schedule.sentence.change"), "ghost")}</div></div>`
      : `<p class="sch-muted sch-hint">${uiText(busy ? "schedule.sentence.reading" : "schedule.sentence.hint")} ${busy ? "" : act("by-hand", uiText.text("schedule.sentence.by-hand"), "link")}</p>`}
    ${problemSlot}`;
}

export const act = (name: string, label: string, variant: "primary" | "secondary" | "ghost" | "link" = "secondary", glyph?: PluginIconName): string => renderButton({ label, variant, size: "sm", ...(glyph ? { icon: glyph } : {}), attrs: { "data-schedule-act": name } });
export const problemSlot = `<p class="mw-action-status" role="alert" data-schedule-error hidden></p>`;

/** Who makes the changes. Left out while nobody can and nobody was chosen: its times only read then, as the page says elsewhere. */
function renderHandField({ hand }: Draft, state: Pick<ScheduleState, "takers" | "takersUnread">): string {
  if (!state.takers && !hand.plugin_id) return state.takersUnread ? `<p class="sch-muted">${uiText("schedule.hand.unread")}</p>` : "";
  const able = (state.takers ?? []).filter(one => !one.problem || one.plugin_id === hand.plugin_id), to = takerOf(state, hand.plugin_id), folders = to?.folders ?? [];
  if (!able.length && !hand.plugin_id) return "";
  const option = (value: string, label: string, chosen: string): string => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${esc(label)}</option>`;
  const label = uiText("schedule.form.hand-to");
  return `<div class="sch-field"><span>${label}</span><select class="mw-select" name="hand" aria-label="${label}">${option("", uiText.text("schedule.form.hand-none"), hand.plugin_id)}${able.map(one => option(one.plugin_id, one.title, hand.plugin_id)).join("")}${hand.plugin_id && !to ? option(hand.plugin_id, uiText.text("schedule.form.hand-gone"), hand.plugin_id) : ""}</select>${
    folders.length > 1 ? `<select class="mw-select" name="folder" aria-label="${uiText("schedule.form.hand-folder")}">${folders.some(one => one.workspace_id === hand.folder) ? "" : option("", uiText.text("schedule.form.hand-folder-choose"), "")}${folders.map(one => option(one.workspace_id, one.name, hand.folder)).join("")}</select>` : ""}${
    to && !to.lets && !to.problem ? `<small>${uiText("schedule.form.hand-hint")}</small>` : ""}</div>`;
}

export function renderForm(draft: Draft, state: ScheduleState): string {
  const modes = (["repeat", "once"] as const).map(mode => `<button type="button" class="mw-toggle" aria-pressed="${draft.mode === mode}" data-schedule-mode="${mode}">${uiText(mode === "once" ? "schedule.form.once" : "schedule.form.repeat")}</button>`).join("");
  const when = draft.mode === "repeat" ? `<details class="sch-repeat">
      <summary><span data-schedule-timing></span>${icon("chevron-down")}</summary>
      <div data-schedule-recurrence></div></details>`
    : `<div class="sch-once">${renderInput({ type: "date", value: draft.date, attrs: { name: "date", "data-mw-date": true, min: localDate(), "aria-label": uiText.text("schedule.form.date") } })}${renderInput({ type: "time", value: draft.time, attrs: { name: "time", "aria-label": uiText.text("schedule.form.time") } })}</div>`;
  const review = draft.source?.needs_review ? uiText("schedule.setup.review") : "";
  const notice = draft.recovered && draft.source ? uiText(draft.source.state === "paused" && !review ? "schedule.new.paused" : "schedule.new.review", { when: timingLabel(draft.source) }) : "";
  return `${notice || review ? `<p role="status" class="sch-muted">${notice} ${review}</p>` : ""}<form class="sch-form" data-schedule-form novalidate>
    <label class="sch-field"><span>${uiText("schedule.form.name")}</span>${renderInput({ value: draft.title, attrs: { name: "title", autocomplete: "off" } })}</label>
    <label class="sch-field"><span>${uiText("schedule.form.instructions")}</span><textarea class="mw-input" name="instructions" rows="3" placeholder="${uiText("schedule.form.instructions-placeholder")}">\n${esc(draft.instructions)}</textarea></label>
    <div class="sch-field"><span>${uiText("schedule.detail.when")}</span><span class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("schedule.detail.when")}">${modes}</span></div>
    ${when}
    ${renderHandField(draft, state)}
    </form>${problemSlot}<div class="sch-acts">${act("save", uiText.text(draft.recovered ? "schedule.new.confirm" : draft.source ? "schedule.form.save" : "schedule.sentence.yes"), "primary")}${act("back", uiText.text("schedule.action.cancel"), "ghost")}</div>`;
}
