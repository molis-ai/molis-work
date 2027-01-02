import type { AutomaticRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { escapeHtml as esc, icon, recurrenceTimingText, renderButton, renderDirectoryViews, renderMenu, renderMenuItem, renderSkeleton, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import type { ScheduleItem, ScheduleRunView } from "../manifest.js";
import { act, HOW, takerOf, linesOf, mark, problemSlot, reason, renderHeld, renderUnread, RUN, timingLabel, whenLabel, whenOf, type ScheduleState } from "./views.js";

const uiText = globalThis.t;
const fact = (glyph: PluginIconName, text: string) => `<span>${icon(glyph)}${esc(text)}</span>`;
const option = (name: string, label: string, glyph: PluginIconName) => renderMenuItem({
  label, iconName: glyph, danger: name === "delete", attrs: { "data-schedule-act": name },
});

function popover(id: string, label: string, items: string, more = false): string {
  return renderButton({ label, variant: "ghost", ...(more ? { icon: "more", iconOnly: true } : {}), attrs: {
    id: `${id}-button`, "data-anchored-menu": true, popovertarget: id, "aria-controls": id, "aria-haspopup": "menu", "aria-expanded": "false",
  } }) + renderMenu({ items, labelledBy: `${id}-button`, className: "mw-anchored-menu", attrs: { id, popover: "auto" } });
}

function toolbar(state: ScheduleState, actions: string, menu: string): string {
  const rows = linesOf(state), at = rows.findIndex(line => line.key === state.open);
  const step = (by: number, label: string) => renderButton({ label, variant: "ghost", icon: by < 0 ? "chevron-up" : "chevron-down", iconOnly: true, disabled: !rows[at + by],
    attrs: { title: label, "data-schedule-step": by } });
  const picker = at === -1 || rows.length < 2 ? "" : `<span class="sch-sep"></span>${step(-1, uiText.text("schedule.detail.prev"))}${
    popover("sch-picker", `${at + 1} / ${rows.length}${state.next ? "+" : ""}`, rows.map(line =>
      renderMenuItem({ label: line.title, checked: state.open === line.key, attrs: { "data-schedule-pick": line.key } })).join(""))
  }${step(1, uiText.text("schedule.detail.next-task"))}`;
  const back = uiText.text("schedule.detail.back");
  return `<header class="sch-bar"><nav>${renderButton({ label: back, variant: "ghost", icon: "chevron-left", attrs: { "data-schedule-act": "close", "aria-label": back } })}${picker}</nav>
    <div class="sch-actions">${actions}${menu ? popover("sch-options", uiText.text("common.presentation.more"), menu, true) : ""}</div></header>`;
}

function work(run: ScheduleRunView, primary = false): string {
  return run.work_id && run.state !== "gone" ? renderButton({ label: uiText.text("schedule.run.open"), variant: primary ? "primary" : "ghost",
    icon: primary ? "message" : "external", attrs: { "data-schedule-work": run.work_id } }) : "";
}
const status = (run: ScheduleRunView): string => `<span class="sch-status" data-status="${run.state}">${mark(run)}${uiText(RUN[run.state].key)}</span>`;
const time = (run: ScheduleRunView): string => `<time datetime="${esc(run.due_at)}">${esc(whenLabel(run.due_at))}</time>`;
function response(run: ScheduleRunView): string {
  const problem = reason(run);
  return (problem ? `<p class="sch-problem">${esc(problem)}</p>` : "") +
    (run.reply ? `<div class="sch-result mw-rich-text">${renderRichText(run.reply)}</div>` : "");
}

function results(state: ScheduleState, runs: ScheduleRunView[], promoted: boolean): string {
  const [last] = runs;
  if (!last) return `<p class="sch-result-empty sch-muted">${uiText("schedule.last.none")}</p>`;
  const tabs = renderDirectoryViews({ label: uiText.text("schedule.history.label"), choices: [
    { label: uiText.text("schedule.history.latest"), active: !state.history, attrs: { "data-schedule-act": "latest" } },
    { label: uiText.text("schedule.history.runs"), active: state.history, count: runs.length, attrs: { "data-schedule-act": "history" } },
  ] });
  const record = (run: ScheduleRunView): string => {
    const expanded = run.due_at === state.expanded;
    return `<li><button type="button" class="sch-run" data-schedule-expand="${esc(run.due_at)}" aria-expanded="${expanded}">${time(run)}${status(run)}${icon(expanded ? "chevron-down" : "chevron-right")}</button>
      ${expanded ? `<div class="sch-answer">${response(run)}${work(run)}</div>` : ""}</li>`;
  };
  return `<section class="sch-results"><div class="sch-tabs">${tabs}${state.history || promoted ? "" : work(last)}</div>
    <div aria-live="polite">${state.history ? `<ol class="sch-runs">${runs.map(record).join("")}</ol>`
      : `<div class="sch-stamp">${status(last)}${time(last)}</div>${response(last)}`}</div></section>`;
}

function handIn(state: ScheduleState, hand: NonNullable<ScheduleItem["hand_to"]>) {
  const to = takerOf(state, hand.plugin_id);
  const folder = hand.folder ? to?.folders.find(one => one.workspace_id === hand.folder) : to?.folders[0];
  return { to, folder, missing: hand.folder ? !folder : (to?.folders.length ?? 0) > 1 };
}

/** Undefined when not readable, null when no folder is needed. A single implicit folder can also change. */
export function reviewFolder(state: ScheduleState, item: ScheduleItem): string | null | undefined {
  if (!item.needs_review || !item.hand_to) return null;
  const { to, folder, missing } = handIn(state, item.hand_to);
  return !to || missing ? undefined : folder?.workspace_id ?? null;
}

/** Who makes the changes, and what stands in the way of that; nothing for a task whose times only read. */
function renderHand({ id, hand_to, needs_review }: ScheduleItem, state: ScheduleState): string {
  if (!hand_to || !state.takers && !state.takersUnread) return "";
  if (!state.takers) return `<p class="sch-muted">${uiText("schedule.hand.unread")}</p>`;
  const { to, folder, missing } = handIn(state, hand_to), plugin = to?.title ?? "";
  const warn = (body: string) => `<p class="sch-hand" data-warn>${body}</p>`;
  if (!to) return warn(uiText("schedule.hand.gone"));
  if (missing) return warn(uiText("schedule.hand.no-folder", { plugin }));
  const location = needs_review && folder ? fact("folder", folder.name) : "";
  if (to.problem) return warn(`${uiText("schedule.hand.stuck", { plugin })} ${esc(to.problem)} ${location}`);
  if (state.asking === id) return `<p class="sch-hand" role="status">${uiText("schedule.hand.asking")}</p>`;
  if (!to.lets) return warn(`${uiText("schedule.hand.not-let", { plugin })} ${needs_review ? location : act("let", uiText.text("schedule.hand.let"))}`);
  return `<p class="sch-hand">${folder && (needs_review || to.folders.length > 1) ? uiText("schedule.hand.to-folder", { plugin, folder: folder.name }) : uiText("schedule.hand.to", { plugin })}</p>`;
}

function own(state: ScheduleState, item: ScheduleItem): string {
  const [last] = item.runs, paused = item.state === "paused", waiting = last?.state === "waiting" && !!last.work_id && !paused;
  const edit = uiText.text("schedule.action.change"), run = uiText.text("schedule.action.run-now");
  const choose = !state.modelReady && !paused && !waiting;
  const primary = state.shownFolder === undefined ? act("reread", uiText.text("schedule.unread.retry"))
    : paused ? act("on", uiText.text("schedule.action.turn-on"), "primary", "play")
    : waiting ? work(last, true) : choose ? act("model", uiText.text("schedule.no-model.choose"), "primary") : act("run", run, "primary", "play");
  const menu = option("edit", edit, "edit") + (state.modelReady && !item.needs_review && (paused || waiting) ? option("run", run, "play") : "") +
    (item.state === "on" ? option("off", uiText.text("schedule.action.turn-off"), "pause") : "") +
    option("delete", uiText.text("schedule.action.delete"), "trash");
  // The next occurrence is in local time. Keep a rule's clock when its explicit zone can differ.
  const plan = item.next_at ? fact("clock", uiText.text("schedule.detail.next", { time: whenLabel(item.next_at) })) +
    (item.repeat ? fact("calendar", recurrenceTimingText({ ...item.repeat, time: item.repeat.time_zone ? item.repeat.time : null })) : fact("calendar", uiText.text("schedule.form.once")))
    : fact("pause", uiText.text(paused ? "schedule.state.paused" : "schedule.state.ended")) + fact("calendar", timingLabel(item));
  return `${toolbar(state, act("edit", edit, "ghost", "edit") + primary, menu)}
    ${renderHeld(state)}<h1>${esc(item.title)}</h1>
    <div class="sch-meta">${plan}${item.hand_to ? "" : fact("sparkles", uiText.text("schedule.detail.read-only"))}</div>${renderHand(item, state)}
    ${item.needs_review ? `<p class="sch-hand" data-warn role="status">${uiText("schedule.setup.review")}</p>` : ""}
    ${choose ? `<p class="sch-muted">${uiText("schedule.no-model.before-run")}</p>` : ""}
    <p class="sch-said">${esc(item.instructions)}</p>${problemSlot}${results(state, item.runs, waiting)}`;
}

/** What a conversation waits for: since when and what came of it so far, and the two things to do about it. */
const awaited = (state: ScheduleState, row: AutomaticRow): string => `${toolbar(state, (row.stop ? act("stop-other", uiText.text("schedule.wait.stop"), "ghost") : "") + act("there", uiText.text("schedule.run.open"), "primary", "message"), "")}${renderHeld(state)}${renderUnread(state)}
    <h1>${esc(row.title)}</h1><div class="sch-meta">${row.since ? fact("clock", uiText.text("schedule.when.since", { time: whenLabel(row.since) })) : ""}${fact("message", row.open.title)}</div>
    <p class="sch-said">${esc(whenOf(row))}</p>${problemSlot}
    <section class="sch-results"><h2>${uiText("schedule.list.status")}</h2><div class="sch-stamp"><span${row.state === "waiting" ? " data-warn" : ""}>${esc(row.so_far ?? uiText.text("schedule.wait.nothing-yet"))}</span></div></section>`;

export function renderDetail(state: ScheduleState, other?: AutomaticRow): string {
  if (!other) return state.detail ? own(state, state.detail) : toolbar(state, "", "") + renderSkeleton() + problemSlot;
  const { origin, last } = other;
  if ("awaits" in other.when) return awaited(state, other);
  const open = act("there", uiText.text("schedule.other.look"), "primary", "external");
  const menu = other.stop ? option("stop-other", uiText.text("schedule.other.stop"), "pause") : "";
  return `${toolbar(state, open, menu)}${renderHeld(state)}${renderUnread(state)}
    <h1>${esc(other.title)}</h1><div class="sch-meta">${fact("package", origin.title)}
    ${other.state === "off" ? fact("pause", uiText.text("schedule.state.paused")) : other.next_at ? fact("clock", uiText.text("schedule.detail.next", { time: whenLabel(other.next_at) })) : ""}</div>
    <p class="sch-said">${esc(whenOf(other))}</p>${problemSlot}
    <section class="sch-results"><h2>${uiText("schedule.list.status")}</h2><div class="sch-stamp">${last ? `${uiText(HOW[last.state])}<time datetime="${esc(last.at)}">${esc(whenLabel(last.at))}</time>` : uiText("schedule.last.none")}</div>
    <p class="sch-muted">${uiText("schedule.other.open", { name: origin.title })}</p></section>`;
}
