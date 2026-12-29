/// <reference lib="dom" />
/**
 * The one editor of how something repeats, for every page that lets a person set it (batch 125, `docs/design/whole-product` 125-1): the rule
 * in a sentence, each part of it under that, and the next three dates. The page gives it a box and a value and reads the value back; where
 * the box sits and what "Done" does stay the page's. Its styles are `RECURRENCE_EDITOR_STYLES` (`/ui`), sent with the page that uses it.
 */
import { RECURRENCE_MAX_COUNT, type RecurrenceDay, type RecurrenceReading, type RecurrenceRule } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { composing } from "./browser.js";
import { firstDayOfWeek, isCalendarDate, localDate } from "./local-date.js";
import { clockInstant, nextRecurrenceDates, recurrenceProblem, type RecurrenceDate } from "./recurrence.js";
import { renderInput, renderSelect } from "./ui/field.js";
import { escapeHtml } from "./ui/html.js";
import { icon } from "./ui/state-ring.js";
import { activeUiIntlLocale, t } from "#ui-text";
import { dateArg, listArg } from "./ui/text-lookup.js";
import { recurrenceMonth, recurrenceNth, recurrenceTimingText, recurrenceWeekday, zoneName } from "./ui/recurrence-text.js";

/** What the editor holds. `time` null: the thing has no clock time of its own (an all-day entry). `time_zone` null follows this computer. */
export interface RecurrenceDraft { readonly rule: RecurrenceRule; readonly start: string; readonly time: string | null; readonly time_zone: string | null }

interface RecurrencePreview { readonly rule: RecurrenceRule; readonly start: string; readonly from?: string }

export interface RecurrenceEditorOptions {
  readonly value: RecurrenceDraft;
  readonly signal: AbortSignal;
  /** The page has its own field for the time, so the editor shows it in the sentence only. */
  readonly timeElsewhere?: boolean;
  /** Project the summary and dates together, leaving the draft and its original count intact for the write. */
  readonly preview?: (rule: RecurrenceRule) => RecurrencePreview | undefined;
  /** Reads one sentence into a rule. Left out when no model is set up: the line is then not drawn. */
  readonly read?: (text: string, signal: AbortSignal) => Promise<RecurrenceReading>;
  readonly onChange?: (value: RecurrenceDraft) => void;
}

export interface RecurrenceEditor {
  value(): RecurrenceDraft;
  /** Whether the rule has a time ahead: a page keeps "Done" off while it has none. */
  usable(): boolean;
  /** Takes what the page changed outside (its start date or its own time). What was typed in the sentence line stays. */
  set(value: Partial<Pick<RecurrenceDraft, "start" | "time">>): void;
}

type Unit = RecurrenceRule["unit"];
type End = keyof typeof END;
interface Fields {
  unit: Unit; every: number; weekdays: number[]; month: number; on: RecurrenceDay["on"]; date: number; nth: number; weekday: number; missing: "last" | "skip";
  end: End; until: string; count: string; start: string; time: string | null; zone: string | null;
}

const UNITS = { day: "common.recurrence.unit-day", week: "common.recurrence.unit-week", month: "common.recurrence.unit-month", quarter: "common.recurrence.unit-quarter", year: "common.recurrence.unit-year" } as const;
const EVERY = { day: "common.recurrence.every-days", week: "common.recurrence.every-weeks", month: "common.recurrence.every-months", quarter: "common.recurrence.every-quarters", year: "common.recurrence.every-years" } as const;
const ON = { date: "common.recurrence.day-date", last: "common.recurrence.day-last", weekday: "common.recurrence.day-weekday" } as const;
const END = { never: "common.recurrence.end-never", until: "common.recurrence.end-until", count: "common.recurrence.end-count", both: "common.recurrence.end-both" } as const;
const NTHS = [1, 2, 3, 4, 5, -1] as const;
const homeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
const weekDaysInOrder = (): number[] => {
  const first = firstDayOfWeek(activeUiIntlLocale());
  return Array.from({ length: 7 }, (_, index) => ((first - 1 + index) % 7) + 1);
};

/** Every part the form can show, filled from the start date where the rule leaves one out, so changing the unit begins on that day. */
function fieldsOf({ rule, start, time, time_zone }: RecurrenceDraft): Fields {
  const month = Number(start.slice(5, 7)), date = Number(start.slice(8)), weekday = new Date(`${start}T12:00:00Z`).getUTCDay() || 7, day = rule.day;
  const end: End = rule.until !== undefined && rule.count !== undefined ? "both"
    : rule.until !== undefined ? "until" : rule.count !== undefined ? "count" : "never";
  return {
    unit: rule.unit, every: rule.every, weekdays: [...(rule.weekdays ?? [weekday])], month: rule.month ?? month, on: day?.on ?? "date",
    date: day?.on === "date" ? day.date : date, nth: day?.on === "weekday" ? day.nth : Math.min(5, Math.ceil(date / 7)), weekday: day?.on === "weekday" ? day.weekday : weekday,
    missing: rule.missing ?? "last", end,
    until: rule.until ?? `${Number(start.slice(0, 4)) + 1}${start.slice(4) === "-02-29" ? "-02-28" : start.slice(4)}`, count: String(rule.count ?? 5), start, time, zone: time_zone,
  };
}

const monthly = (unit: Unit): boolean => unit === "month" || unit === "quarter" || unit === "year";
/** Whether some month the rule comes up in can lack the day it asks for. */
const mayMiss = (fields: Fields): boolean => monthly(fields.unit) && (fields.on === "weekday" ? fields.nth === 5
  : fields.on === "date" && fields.date > (fields.unit !== "year" ? 28 : new Date(Date.UTC(2027, fields.month, 0)).getUTCDate()));

function ruleOf(fields: Fields): RecurrenceRule {
  const day: RecurrenceDay = fields.on === "last" ? { on: "last" } : fields.on === "date" ? { on: "date", date: fields.date }
    : { on: "weekday", nth: fields.nth as (typeof NTHS)[number], weekday: fields.weekday };
  return {
    unit: fields.unit, every: fields.every,
    ...(fields.unit === "week" ? { weekdays: [...fields.weekdays].sort((a, b) => a - b) } : {}),
    ...(monthly(fields.unit) ? { day, ...(fields.missing === "skip" && mayMiss(fields) ? { missing: "skip" as const } : {}) } : {}),
    ...(fields.unit === "year" ? { month: fields.month } : fields.unit === "quarter" ? { month: (fields.month - 1) % 3 + 1 } : {}),
    ...(fields.end === "until" || fields.end === "both" ? { until: fields.until } : {}),
    ...(fields.end === "count" || fields.end === "both" ? { count: Number(fields.count) } : {}),
  };
}

const select = (name: string, label: string, value: string | number, options: ReadonlyArray<readonly [string | number, string]>): string => renderSelect({
  attrs: { "data-rec": name, "aria-label": label }, size: "sm",
  optionsHtml: options.map(([key, text]) => `<option value="${escapeHtml(String(key))}"${String(key) === String(value) ? " selected" : ""}>${escapeHtml(text)}</option>`).join(""),
});
const choices = (name: string, label: string, options: ReadonlyArray<readonly [string | number, string, boolean]>, className = ""): string =>
  `<span class="mw-toggle-group ${className}" data-slot="toggle-group" role="group" aria-label="${escapeHtml(label)}">${options.map(([key, text, on]) =>
    `<button type="button" class="mw-toggle" aria-pressed="${on}" data-rec="${name}" data-value="${escapeHtml(String(key))}">${escapeHtml(text)}</button>`).join("")}</span>`;
const row = (label: string, control: string): string => `<div class="mw-rec-row"><span>${escapeHtml(label)}</span><span>${control}</span></div>`;
const note = (glyph: "clock" | "sparkles" | "check", text: string): string => `<p class="mw-rec-note">${icon(glyph)}<span>${escapeHtml(text)}</span></p>`;

/** What happened to an occurrence whose month lacks the day asked for. */
function occurrenceNote({ date, moved, skipped }: RecurrenceDate, fields: Fields): string {
  const month = recurrenceMonth(Number(date.slice(5, 7)));
  if (moved) {
    return fields.on === "weekday" ? t.text("common.recurrence.moved-weekday", { month, nth: recurrenceNth(fields.nth), weekday: recurrenceWeekday(fields.weekday) })
      : t.text("common.recurrence.moved-date", { month, date: fields.date });
  }
  if (!skipped.length || fields.unit === "year") return "";
  return t.text("common.recurrence.skipped", { months: listArg(skipped.map(value => recurrenceMonth(Number(value.slice(5))))) });
}

function nextHtml(fields: Fields, series: RecurrencePreview | undefined): string {
  const today = localDate(new Date(), fields.zone ?? undefined), { time } = fields, ahead = ({ date }: RecurrenceDate) => time === null || Date.parse(clockInstant(date, time, fields.zone)) > Date.now();
  // Today's is still ahead only until its time.
  const from = series?.from ?? fields.start;
  const next = series ? nextRecurrenceDates(series.rule, series.start, today > from ? today : from, 4).filter(ahead).slice(0, 3) : [];
  if (!next.length) return `<p class="mw-rec-none">${t("common.recurrence.next-none")}</p>`;
  return `<ol class="mw-rec-next">${next.map(item => {
    const said = occurrenceNote(item, fields);
    return `<li><time datetime="${item.date}">${t("common.generated.formatted", { value: dateArg(item.date, fields.unit === "year" ? "date" : "weekday-month-day") })}</time>${said ? `<small>${escapeHtml(said)}</small>` : ""}</li>`;
  }).join("")}</ol>`;
}

/** `untimed`: the sentence named a clock time this editor does not set. */
type Said = { state: "idle" | "reading" | "done" | "untimed" | "failed" } | { state: "unclear"; part: string | null };
function saidHtml(said: Said): string {
  if (said.state === "reading") return note("sparkles", t.text("common.recurrence.say-reading"));
  if (said.state === "done") return note("check", t.text("common.recurrence.say-done"));
  if (said.state === "untimed") return note("check", t.text("common.recurrence.say-untimed"));
  if (said.state === "failed") return note("sparkles", t.text("common.recurrence.say-failed"));
  if (said.state === "unclear") return note("sparkles", said.part ? t.text("common.recurrence.say-unclear", { part: t.text("common.punctuation.quoted", { value: said.part }) }) : t.text("common.recurrence.say-unclear-whole"));
  return "";
}

function controlsHtml(fields: Fields, timeElsewhere: boolean): string {
  const text = (key: Parameters<typeof t.text>[0]) => t.text(key);
  const everyMost = Math.max(12, fields.every), month = fields.unit === "quarter" ? (fields.month - 1) % 3 + 1 : fields.month;
  const weekdays = weekDaysInOrder();
  const rows = [
    row(text("common.recurrence.field-often"), choices("unit", text("common.recurrence.field-often"), (Object.keys(UNITS) as Unit[]).map(unit => [unit, text(UNITS[unit]), unit === fields.unit]))),
    row(text("common.recurrence.field-every"), select("every", text("common.recurrence.field-every"), fields.every, Array.from({ length: everyMost }, (_, index) => [index + 1, t.text(EVERY[fields.unit], { count: index + 1 })]))),
  ];
  if (fields.unit === "week") {
    rows.push(row(text("common.recurrence.field-weekdays"), `<span class="mw-rec-week" role="group" aria-label="${t("common.recurrence.field-weekdays")}">${weekdays.map(day =>
      `<button type="button" class="mw-rec-day" aria-pressed="${fields.weekdays.includes(day)}" data-rec="weekdays" data-value="${day}" aria-label="${escapeHtml(recurrenceWeekday(day))}">${t("common.generated.formatted", { value: dateArg(`2024-01-0${day}`, "weekday-narrow") })}</button>`).join("")}</span>`));
  }
  if (monthly(fields.unit)) {
    const months: ReadonlyArray<readonly [number, string]> = fields.unit === "year" ? Array.from({ length: 12 }, (_, index) => [index + 1, recurrenceMonth(index + 1)])
      : [1, 2, 3].map(value => [value, recurrenceNth(value)]);
    if (fields.unit !== "month") rows.push(row(text("common.recurrence.field-month"), select("month", text("common.recurrence.field-month"), month, months)));
    const most = fields.unit === "year" ? new Date(Date.UTC(2028, fields.month, 0)).getUTCDate() : 31;
    rows.push(row(text("common.recurrence.field-day"), select("on", text("common.recurrence.field-day"), fields.on, (Object.keys(ON) as RecurrenceDay["on"][]).map(on => [on, text(ON[on])]))
      + (fields.on === "date" ? select("date", text("common.recurrence.field-date"), fields.date, Array.from({ length: most }, (_, index) => [index + 1, String(index + 1)])) : "")
      + (fields.on === "weekday" ? select("nth", text("common.recurrence.field-nth"), fields.nth, NTHS.map(nth => [nth, recurrenceNth(nth)]))
        + select("weekday", text("common.recurrence.field-weekday"), fields.weekday, weekdays.map(day => [day, recurrenceWeekday(day)])) : "")));
    if (mayMiss(fields)) {
      rows.push(row(text("common.recurrence.field-missing"), select("missing", text("common.recurrence.field-missing"), fields.missing, [
        ["last", text(fields.on === "weekday" ? "common.recurrence.missing-last-weekday" : "common.recurrence.missing-last")],
        ["skip", text(fields.unit === "year" ? "common.recurrence.missing-skip-year" : "common.recurrence.missing-skip")]])));
    }
  }
  if (fields.time !== null) {
    if (!timeElsewhere) rows.push(row(text("common.recurrence.field-time"), renderInput({ type: "time", size: "sm", value: fields.time, attrs: { "data-rec": "time", "data-mw-time": true, "aria-label": text("common.recurrence.field-time") } })));
    const zones = [...new Set([...(fields.zone ? [fields.zone] : []), homeZone()])];
    rows.push(row(text("common.recurrence.field-zone"), select("zone", text("common.recurrence.field-zone"), fields.zone ?? "", [["", text("common.recurrence.zone-follow")],
      ...zones.map(zone => [zone, t.text("common.recurrence.zone-fixed", { zone: zoneName(zone) })] as const)])));
  }
  rows.push(row(text("common.recurrence.field-end"), select("end", text("common.recurrence.field-end"), fields.end, (Object.keys(END) as End[]).map(end => [end, text(END[end])]))
    + (fields.end === "until" || fields.end === "both" ? renderInput({ type: "date", size: "sm", value: fields.until, attrs: { "data-rec": "until", "data-mw-date": true, min: fields.start, "aria-label": text("common.recurrence.end-date") } }) : "")
    + (fields.end === "count" || fields.end === "both" ? renderInput({ type: "number", size: "sm", value: fields.count, className: "mw-rec-count", attrs: { "data-rec": "count", min: 1, max: RECURRENCE_MAX_COUNT, step: 1, "aria-label": text("common.recurrence.end-times") } }) : "")));
  return rows.join("");
}

/** Draws the editor in `root` and keeps it there until `signal` aborts. */
export function mountRecurrenceEditor(root: HTMLElement, options: RecurrenceEditorOptions): RecurrenceEditor {
  const { signal, read, onChange, timeElsewhere = false } = options;
  let fields = fieldsOf(options.value), said: Said = { state: "idle" }, reading: AbortController | undefined;
  root.classList.add("mw-rec");
  root.innerHTML = `<div class="mw-rec-title" aria-live="polite" data-rec-title></div>
    ${read ? `<div class="mw-rec-say">${renderInput({ attrs: { "data-rec-say": true, "aria-label": t.text("common.recurrence.say-label"), autocomplete: "off" }, placeholder: t.text("common.recurrence.say-placeholder") })}<p class="mw-rec-hint">${t("common.recurrence.say-hint")}</p><div data-rec-said aria-live="polite"></div></div>` : ""}
    <div class="mw-rec-rows" data-rec-rows></div><div data-rec-zone></div>
    <h3 class="mw-rec-head">${t("common.recurrence.next")}</h3><div data-rec-next></div>`;
  const part = (name: string) => root.querySelector<HTMLElement>(`[data-rec-${name}]`)!;
  const draft = (): RecurrenceDraft => ({ rule: ruleOf(fields), start: fields.start, time: fields.time, time_zone: fields.zone });
  // A series can move its end with the occurrence. Check the fields before asking for the effective dates.
  const check = () => {
    const rule = ruleOf(fields), start = fields.start;
    const movingEnd = options.preview && rule.until !== undefined && isCalendarDate(rule.until);
    const issue = fields.time === "" ? "time" : recurrenceProblem(movingEnd ? { ...rule, until: undefined } : rule, start);
    if (issue && issue !== "never") return { issue, start };
    const preview = options.preview?.(rule) ?? { rule, start };
    return { preview, start: preview.start, issue: preview.rule === rule && preview.start === start && !movingEnd ? issue : recurrenceProblem(preview.rule, preview.start) };
  };
  const usable = () => check().issue === null;

  const paint = (redraw = true): void => {
    const { issue, preview, start } = check();
    part("title").textContent = issue === "time" ? t.text("common.recurrence.need-time")
      : issue === "until" ? t.text("common.recurrence.need-until", { start: dateArg(start, "date") })
      : issue === "count" ? t.text("common.recurrence.need-count", { max: RECURRENCE_MAX_COUNT })
      : !issue && preview ? recurrenceTimingText({ rule: preview.rule, time: fields.time }) : "";
    part("next").innerHTML = issue === "time" || issue === "until" || issue === "count" ? "" : nextHtml(fields, issue ? undefined : preview);
    if (read) part("said").innerHTML = saidHtml(said);
    if (!redraw) return;
    const rows = part("rows"), held = root.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    rows.innerHTML = controlsHtml(fields, timeElsewhere);
    window.molisEnhanceDateInputs?.(rows);
    part("zone").innerHTML = fields.time === null ? "" : note("clock", fields.zone === null ? t.text("common.recurrence.zone-follow-note") : t.text("common.recurrence.zone-fixed-note", { zone: zoneName(fields.zone) }));
    // The rows are drawn again under the person's hands: the control they were on keeps the focus.
    if (held?.dataset.rec && !held.isConnected) {
      const value = held.dataset.value === undefined ? "" : `[data-value="${CSS.escape(held.dataset.value)}"]`;
      rows.querySelector<HTMLElement>(`[data-rec="${CSS.escape(held.dataset.rec)}"]${value}`)?.focus({ preventScroll: true });
    }
  };
  // A reading belongs to the sentence and draft it started with. A later edit wins even when the reader ignores cancellation.
  const stopReading = () => {
    reading?.abort();
    reading = undefined;
    if (said.state !== "idle") {
      said = { state: "idle" };
      if (read) part("said").innerHTML = saidHtml(said);
    }
  };
  const change = (next: Partial<Fields>, redraw = true): void => {
    stopReading();
    fields = { ...fields, ...next };
    if (fields.unit === "year") fields.date = Math.min(fields.date, new Date(Date.UTC(2028, fields.month, 0)).getUTCDate());
    paint(redraw);
    onChange?.(draft());
  };
  const say = async (input: HTMLInputElement): Promise<void> => {
    const text = input.value;
    if (!read || !text.trim() || reading) return;
    const own = reading = new AbortController();
    said = { state: "reading" };
    paint();
    let answer: RecurrenceReading | null = null;
    try { answer = await read(text, AbortSignal.any([signal, own.signal])); } catch { /* said below: the sentence stays in the box */ }
    if (signal.aborted || own.signal.aborted) return;
    reading = undefined;
    if (answer?.rule) {
      const timed = answer.time !== null && fields.time !== null && !timeElsewhere;
      fields = fieldsOf({ rule: answer.rule, start: fields.start, time: timed ? answer.time : fields.time, time_zone: fields.zone });
      said = { state: answer.time !== null && !timed ? "untimed" : "done" };
      onChange?.(draft());
    } else said = answer ? { state: "unclear", part: answer.unclear } : { state: "failed" };
    paint();
  };

  root.addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("button[data-rec]") : null;
    if (!button) return;
    const value = button.dataset.value!;
    if (button.dataset.rec === "unit") change({ unit: value as Unit });
    else if (button.dataset.rec === "weekdays") {
      const day = Number(value), on = fields.weekdays.includes(day);
      // At least one day stays: a week with none would repeat on nothing.
      if (!on || fields.weekdays.length > 1) change({ weekdays: on ? fields.weekdays.filter(item => item !== day) : [...fields.weekdays, day] });
    }
  }, { signal });
  // Typing can precede a change event by an entire request. Keep the focused control and its uncommitted value in place.
  root.addEventListener("input", event => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement)) return;
    const name = field.dataset.rec;
    if (field.dataset.recSay !== undefined || name !== undefined) stopReading();
    // Losing focus is not required for a keyboard submit. Keep the control itself in place while it is incomplete.
    if ((name === "time" || name === "until" || name === "count") && (!field.value || !field.validity.valid || !usable())) change({ [name]: field.value }, false);
  }, { signal });
  root.addEventListener("change", event => {
    const control = event.target as HTMLInputElement | HTMLSelectElement, name = control.dataset.rec, value = control.value;
    if (name === "every" || name === "date" || name === "nth" || name === "weekday" || name === "month") change({ [name]: Number(value) });
    else if (name === "count" || name === "until" || name === "time") change({ [name]: value }, false);
    else if (name === "on") change({ on: value as RecurrenceDay["on"] });
    else if (name === "missing") change({ missing: value as Fields["missing"] });
    else if (name === "end") change({ end: value as End });
    else if (name === "zone") change({ zone: value || null });
  }, { signal });
  root.addEventListener("keydown", event => {
    if (event.key !== "Enter" || composing(event) || !(event.target instanceof HTMLInputElement) || event.target.dataset.recSay === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void say(event.target);
  }, { signal });
  signal.addEventListener("abort", () => reading?.abort(), { once: true });
  paint();
  return {
    value: draft, usable,
    set(value) {
      if ((value.start !== undefined && value.start !== fields.start) || (value.time !== undefined && value.time !== fields.time)) stopReading();
      fields = { ...fields, ...value };
      paint();
    },
  };
}
