import { dateArg, escapeHtml as esc, icon, localDate, recurrenceTimingText, renderAlert, renderButton, renderEmpty, renderInput, renderPageHead, renderSkeleton, renderStateRing, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RecurrenceDraft } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import type { ScheduleItem, ScheduleRunView } from "../actions.js";

const uiText = globalThis.t;

/** A task being written: a new one (`id` null) or one being changed. */
export interface Draft {
  readonly id: string | null; title: string; instructions: string; mode: "once" | "repeat"; date: string; time: string; repeat: RecurrenceDraft;
  busy: boolean; error: unknown; invalid?: string;
  /** What the form held when it opened, to tell whether leaving it loses anything. */ opened: string;
}
export interface ScheduleState {
  load: "loading" | "ready" | "failed"; error: unknown; items: ScheduleItem[]; next: string | null; modelReady: boolean;
  /** What the side shows: a row's detail (read whole, runs and all, once it is open) or the form. */
  open: string | null; detail: ScheduleItem | null; draft: Draft | null;
}

const date = (at: string, style: Parameters<typeof dateArg>[1]): string => uiText.text("common.generated.formatted", { value: dateArg(at, style) });
/** A time to come or gone by, as short as it can be said: today's by the clock alone. */
export function whenLabel(at: string): string {
  const day = localDate(new Date(at)), time = date(at, "time"), away = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${localDate()}T12:00:00Z`)) / 86_400_000);
  return away === 0 ? uiText.text("schedule.when.today", { time }) : away === 1 ? uiText.text("schedule.when.tomorrow", { time }) : away === -1 ? uiText.text("schedule.when.yesterday", { time }) : date(at, "month-day-time");
}
/** Its rule or its one time, in words. */
export function timingLabel(item: Pick<ScheduleItem, "run_at" | "repeat">): string {
  if (!item.repeat) return uiText.text("schedule.when.once", { time: date(item.run_at!, "month-day-time") });
  return recurrenceTimingText(item.repeat);
}

const RUN: Record<ScheduleRunView["state"], { ring: StateRingState | null; key: `schedule.run.${"running" | "waiting" | "succeeded" | "failed" | "unknown" | "skipped" | "missed" | "gone"}` }> = {
  running: { ring: "running", key: "schedule.run.running" }, waiting: { ring: "answer", key: "schedule.run.waiting" }, succeeded: { ring: "done", key: "schedule.run.succeeded" }, failed: { ring: "failed", key: "schedule.run.failed" },
  unknown: { ring: "blocked", key: "schedule.run.unknown" }, skipped: { ring: null, key: "schedule.run.skipped" }, missed: { ring: null, key: "schedule.run.missed" }, gone: { ring: "done", key: "schedule.run.gone" },
};
const mark = (run: ScheduleRunView): string => { const { ring } = RUN[run.state]; return ring ? renderStateRing({ state: ring }) : icon("clock"); };
const reason = (run: ScheduleRunView): string => !run.problem ? "" : uiText.text(run.problem.text_key, run.problem.text_args);

const needsModel = (item: ScheduleItem, state: ScheduleState): boolean => item.kind === "task" && !state.modelReady && item.state === "on";
const lead = (item: ScheduleItem): string => icon(item.kind === "task" ? "sparkles" : "package");

function renderLast(item: ScheduleItem, state: ScheduleState): string {
  if (needsModel(item, state)) return `<span data-warn>${uiText("schedule.last.no-model")}</span>`;
  if (item.state === "review") return `${renderStateRing({ state: "blocked" })}<span data-warn>${uiText("schedule.last.review")}</span>`;
  const run = item.runs[0];
  if (!run) return `<span>${uiText("schedule.last.none")}</span>`;
  return `${mark(run)}<span>${esc(run.state === "running" || run.state === "waiting" ? uiText.text(RUN[run.state].key) : uiText.text("schedule.last.at", { time: date(run.due_at, "month-day"), result: uiText.text(RUN[run.state].key) }))}</span>`;
}
function renderRow(item: ScheduleItem, state: ScheduleState): string {
  const next = item.next_at ? whenLabel(item.next_at) : item.state === "paused" ? uiText.text("schedule.state.paused") : item.state === "ended" ? uiText.text("schedule.state.ended") : "";
  return `<li><button type="button" class="sch-row" data-schedule-row="${esc(item.id)}" aria-pressed="${state.open === item.id}"${item.next_at ? "" : " data-dimmed"}>
    <span class="sch-lead" aria-hidden="true">${lead(item)}</span>
    <span class="sch-name"><b>${esc(item.title)}</b><small>${esc(timingLabel(item))}</small></span>
    <span class="sch-last">${renderLast(item, state)}</span>
    <span class="sch-next">${esc(next)}</span>
  </button></li>`;
}

const addButton = (): string => renderButton({ label: uiText.text("schedule.action.new"), icon: "plus", variant: "primary", attrs: { "data-schedule-act": "new" } });
/** The page's head. It stays while the table under it is drawn again; with nothing yet, the empty page has the one button. */
export const renderHead = (state: ScheduleState): string => renderPageHead({ title: uiText.text("schedule.directory.name"),
  ...(state.items.length ? { count: state.next ? `${state.items.length}+` : String(state.items.length), actions: addButton() } : {}), more: { id: "schedule-page-more", help: true } });

/** Above the table while no model is chosen: how many of the Assistant's cannot run, which comes first, and the one way on. */
function renderNoModel(state: ScheduleState): string {
  const waiting = state.items.filter(item => needsModel(item, state));
  if (!waiting.length) return "";
  return `<section class="sch-nomodel" role="status"><div><b>${uiText("schedule.no-model.title", { count: waiting.length })}</b>
    <p>${uiText("schedule.no-model.next", { time: whenLabel(waiting[0]!.next_at!), title: uiText.text("common.punctuation.quoted", { value: waiting[0]!.title }) })}</p></div>
    ${renderButton({ label: uiText.text("schedule.no-model.choose"), variant: "primary", attrs: { "data-schedule-act": "model" } })}</section>`;
}

export function renderList(state: ScheduleState): string {
  if (state.load === "loading") return renderSkeleton();
  if (state.load === "failed") return `<p class="mw-action-status" role="alert" data-schedule-load-error></p>`;
  if (!state.items.length) return renderEmpty({ icon: "timer", title: uiText.text("schedule.list.empty-title"), body: uiText.text("schedule.list.empty-body"), action: addButton() });
  return `<p class="sch-lede">${uiText("schedule.page.lede")}</p>${renderNoModel(state)}
    <ul class="sch-rows">${state.items.map(item => renderRow(item, state)).join("")}</ul>
    ${state.next ? `<div class="sch-more">${renderButton({ label: uiText.text("schedule.list.more"), variant: "ghost", attrs: { "data-schedule-act": "more" } })}</div>` : ""}`;
}

const section = (title: string, body: string): string => `<section class="sch-part"><h3>${esc(title)}</h3>${body}</section>`;
const sideHead = (title: string): string => `<header class="sch-side-head"><h2>${esc(title)}</h2>${renderButton({ label: uiText.text("common.control.close"), icon: "x", iconOnly: true, variant: "ghost", attrs: { "data-schedule-act": "close" } })}</header>`;

function renderRun(run: ScheduleRunView): string {
  const why = reason(run), said = run.result ?? "";
  return `<li>${mark(run)}<time datetime="${esc(run.due_at)}">${esc(date(run.due_at, "month-day-time"))}</time><span>${uiText(RUN[run.state].key)}${why ? `<small>${esc(why)}</small>` : ""}${said ? `<small>${esc(said)}</small>` : ""}</span>${
    run.work_id && run.state !== "gone" ? renderButton({ label: uiText.text("schedule.run.open"), variant: "ghost", attrs: { "data-schedule-work": run.work_id } }) : ""}</li>`;
}

/** A timed operation whose last run may or may not have taken effect: what a choice would do is said before it is made. */
function renderReview(item: ScheduleItem): string {
  if (item.state !== "review") return "";
  const run = [...item.runs].reverse().find(entry => entry.state === "unknown");
  if (!run) return "";
  return `<div class="sch-review">${renderAlert({ tone: "warning", title: uiText.text("schedule.review.title", { time: date(run.due_at, "month-day-time") }), body: uiText.text("schedule.review.body"),
    actions: [{ label: uiText.text("schedule.review.skip"), variant: "secondary", attrs: { "data-schedule-recover": "skip", "data-due": run.due_at } }, { label: uiText.text("schedule.review.retry"), variant: "ghost", attrs: { "data-schedule-recover": "retry", "data-due": run.due_at } }] })}</div>`;
}

export function renderDetail(item: ScheduleItem, state: ScheduleState): string {
  const { operation } = item, input = operation && operation.input && typeof operation.input === "object" && Object.keys(operation.input).length ? JSON.stringify(operation.input, null, 2) : "";
  const next = item.next_at ? uiText.text("schedule.detail.next", { time: whenLabel(item.next_at) }) : item.state === "paused" ? uiText.text("schedule.state.paused") : item.state === "ended" ? uiText.text("schedule.state.ended") : uiText.text("schedule.detail.held");
  const change = operation ? "" : renderButton({ label: uiText.text("schedule.action.change"), variant: "ghost", attrs: { "data-schedule-act": "edit" } });
  const who = operation ? `<span>${esc(operation.plugin_title)}</span>` : `<span>${uiText("schedule.detail.assistant")}</span>${
    state.modelReady ? `<small>${uiText("schedule.detail.with-model")}</small>` : renderButton({ label: uiText.text("schedule.no-model.choose"), attrs: { "data-schedule-act": "model" } })}`;
  const after = operation ? uiText.text(operation.notify_done ? "schedule.detail.after-told" : "schedule.detail.after-quiet") : uiText.text("schedule.detail.after-task");
  const paused = item.state === "paused";
  return `${sideHead(item.title)}<div class="sch-side-body">
    ${renderReview(item)}
    ${section(uiText.text("schedule.detail.when"), `<div class="sch-line"><span><b>${esc(timingLabel(item))}</b><small>${esc(next)}</small></span>${change}</div>`)}
    ${section(uiText.text(operation ? "schedule.detail.what" : "schedule.detail.what-own-words"), operation ? `<p>${uiText("schedule.detail.operation", { plugin: operation.plugin_title, title: item.title })}</p>${input ? `<details><summary>${uiText("schedule.detail.operation-input")}</summary><pre>${esc(input)}</pre></details>` : ""}`
      : `<blockquote class="sch-said">${esc(item.instructions!)}</blockquote>`)}
    ${section(uiText.text("schedule.detail.who"), `<div class="sch-line">${who}</div>`)}
    ${section(uiText.text("schedule.detail.after"), `<p>${esc(after)}</p>`)}
    ${section(uiText.text("schedule.detail.runs"), item.runs.length ? `<ol class="sch-runs">${item.runs.map(renderRun).join("")}</ol>` : `<p class="sch-muted">${uiText("schedule.last.none")}</p>`)}
    </div><footer class="sch-side-foot"><p class="mw-action-status" role="alert" data-schedule-error hidden></p>
    ${operation ? "" : renderButton({ label: uiText.text("schedule.action.run-now"), icon: "play", variant: "secondary", attrs: { "data-schedule-act": "run" } })}
    ${item.state === "ended" ? "" : renderButton({ label: uiText.text(paused ? "schedule.action.turn-on" : "schedule.action.turn-off"), variant: paused ? "secondary" : "ghost", attrs: { "data-schedule-act": paused ? "on" : "off" } })}
    <span class="sch-grow"></span>${renderButton({ label: uiText.text("schedule.action.delete"), icon: "trash", variant: "ghost", attrs: { "data-schedule-act": "delete" } })}</footer>`;
}

export function renderForm(draft: Draft): string {
  const modes = (["repeat", "once"] as const).map(mode => `<button type="button" class="mw-toggle" aria-pressed="${draft.mode === mode}" data-schedule-mode="${mode}">${uiText(mode === "once" ? "schedule.form.once" : "schedule.form.repeat")}</button>`).join("");
  const when = draft.mode === "repeat" ? `<div data-schedule-recurrence></div>`
    : `<div class="sch-once">${renderInput({ type: "date", value: draft.date, attrs: { name: "date", "data-mw-date": true, min: localDate(), "aria-label": uiText.text("schedule.form.date") } })}${renderInput({ type: "time", value: draft.time, attrs: { name: "time", "data-mw-time": true, "aria-label": uiText.text("schedule.form.time") } })}</div>`;
  return `${sideHead(uiText.text(draft.id ? "schedule.form.edit-title" : "schedule.form.new-title"))}<form class="sch-side-body" data-schedule-form novalidate>
    <label class="sch-field"><span>${uiText("schedule.form.instructions")}</span><textarea class="mw-input" name="instructions" rows="3" placeholder="${uiText("schedule.form.instructions-placeholder")}">${esc(draft.instructions)}</textarea><small>${uiText("schedule.form.instructions-hint")}</small></label>
    <label class="sch-field"><span>${uiText("schedule.form.name")}</span>${renderInput({ value: draft.title, placeholder: uiText.text("schedule.form.name-placeholder"), attrs: { name: "title", autocomplete: "off" } })}</label>
    <div class="sch-field"><span>${uiText("schedule.detail.when")}</span><span class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("schedule.detail.when")}">${modes}</span></div>
    ${when}
    </form><footer class="sch-side-foot"><p class="mw-action-status" role="alert" data-schedule-error hidden></p>${renderButton({ label: uiText.text("schedule.form.save"), attrs: { "data-schedule-act": "save" } })}${renderButton({ label: uiText.text("schedule.action.cancel"), variant: "ghost", attrs: { "data-schedule-act": draft.id ? "back" : "close" } })}</footer>`;
}
