import { workPathOf, type WorkPath, type WorkPathAhead, type WorkPathNow, type WorkPathReason } from "@molis-ai/molis-work-contracts/services/work-line";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { addLocalDays, format, localDate, renderButton, t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  type MatterGroupView, type MatterRowView, type MatterThingView, type PathNowView, type PathRowView, type PathView,
  renderMatterDay, renderMatterThings,
} from "../../matters-parts.js";
import { groupDisplayName, itemDisplayTitle } from "../mainline-names.js";
import type { MainlineContentEntryView, MainlineViewResponse } from "../mainline-ui.js";
import type { WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";
import type { MattersLine } from "./ports.js";

export const EARLIER = 3;

/** The step that was just answered: kept as it stood, since the line no longer has it. */
export interface Just { readonly step: WorkPathNow; readonly title: string; readonly undo?: () => void }
export interface SettledStep { readonly key: string; readonly title: string; readonly undo?: () => void }

export const subjectId = (subject: ActionSubject) => `${subject.kind}:${subject.id}`;
export const itemName = (view: MainlineViewResponse, id: string) => itemDisplayTitle(view.resolved[id], view.mainline.items.find(item => item.item_id === id)?.name);

function matterOf(view: MainlineViewResponse, subject: ActionSubject): string | undefined {
  const key = subjectId(subject);
  return subject.kind === "work_item" ? subject.id : view.subject_items[key] ?? view.task_items[key]?.item_id;
}

export function matterProgress(view: MainlineViewResponse, events: readonly WorkLineEvent[], id: string): WorkLineEvent[] {
  return events.filter(event => matterOf(view, event.subject) === id);
}

function progressState(event: WorkLineEvent): string {
  if (event.waiting) return t.text("workbench.mainline.section-you");
  if (event.summary) return event.summary;
  if (event.wing === "done" || event.line_state === "done" || event.line_state === "saved" || event.line_state === "round-ended") return t.text("workbench.mainline.section-done");
  if (event.tasks.running || event.line_state === "running" || event.line_state === "queued") return t.text("workbench.mainline.section-now");
  return t.text("workbench.mainline.section-next");
}

/** The line of matters from what this window has read: the same rule the service runs for the Assistant. */
export function readPath(view: MainlineViewResponse, line: ReturnType<MattersLine["read"]>, now = new Date()): WorkPath {
  const path = workPathOf({ events: line.events, tasks: line.tasks, mainline: view.mainline,
    itemOf: subject => matterOf(view, subject),
    completes: new Set(view.sources.filter(source => source.complete).map(source => source.kind)), putOffs: line.putOffs, now: now.toISOString(),
    dayOf: at => localDate(new Date(at)) });
  // A matter whose own plugin says it is done has nothing left to begin.
  return { ...path, idle: path.idle.filter(id => !view.resolved[id]?.presentation?.done && (view.resolved[id]?.state ?? "ok") === "ok") };
}

/** A day as the person says it: today and tomorrow by name, this week by its weekday, then the date; with the hour when it has one. */
export function dayWords(at: string, now = new Date()): string {
  const day = localDate(new Date(at)), today = localDate(now), apart = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000), when = new Date(at);
  const name = apart === 0 ? t.text("workbench.matters.today") : apart === 1 ? t.text("workbench.matters.tomorrow")
    : apart > 1 && apart < 7 ? format.date(at, "weekday") : format.date(at, "date");
  return when.getHours() || when.getMinutes() ? `${name} ${format.date(at, "time")}` : name;
}

const LEAD = { chosen: "workbench.matters.lead-chosen", asked: "workbench.matters.lead-decide", stuck: "workbench.matters.lead-look", overdue: "workbench.matters.lead-do", due: "workbench.matters.lead-do", arrived: "workbench.matters.lead-look" } as const;
export const leadOf = (reason: WorkPathReason) => t.text(LEAD[reason.code]);
export function whyOf(step: WorkPathNow, matter: string | undefined): string {
  const { reason } = step, said = reason.code === "asked" ? t.text("workbench.matters.why-asked", { who: reason.who })
    : reason.code === "stuck" ? t.text("workbench.matters.why-stuck", { who: reason.who }) : reason.code === "overdue" ? t.text("workbench.matters.why-overdue", { day: dayWords(reason.at) })
    : reason.code === "due" ? t.text("workbench.matters.why-due") : reason.code === "arrived" ? step.event?.summary || t.text("workbench.matters.why-arrived") : "";
  // Said unless the step itself reads the same: a conversation carries the name of the matter it was begun with.
  return matter && matter !== titleOf(step) ? [t.text("workbench.matters.of-matter", { name: matter }), said].filter(Boolean).join(" · ") : said;
}
/** One question is the step itself; several are listed under the name of what asks them. */
export const titleOf = (step: WorkPathNow) => {
  const asked = step.asks.flatMap(task => task.decisions);
  return asked.length === 1 && asked[0]!.ask.trim() ? asked[0]!.ask.trim() : step.title;
};
export const placeOf = (step: Pick<WorkPathNow, "event" | "asks">) => step.asks.find(task => task.open)?.open ?? step.event?.open ?? null;
export function sourceOf(step: Pick<WorkPathNow, "event" | "asks" | "title">, plugin: (surface: string) => string): PathNowView["source"] {
  const origin = step.asks[0]?.origin ?? step.event?.origin, place = placeOf(step);
  return origin && place ? { icon: origin.icon as PluginIconName, plugin: plugin(place.surface) || origin.title, title: place.title } : undefined;
}

export function aheadRow(step: WorkPathAhead, view: MainlineViewResponse): PathRowView {
  const { way } = step, matter = step.item_id && itemName(view, step.item_id);
  return { key: step.key, title: matter || step.title, ...(way.code === "running" ? { running: true } : {}),
    when: way.code === "running" ? t.text("workbench.matters.when-done") : way.code === "paused" ? t.text("workbench.matters.when-you-say") : way.at === null ? t.text("workbench.matters.when-changed") : dayWords(way.at),
    note: way.code === "running" ? t.text("workbench.matters.is-on-it", { who: way.who }) : way.code === "put_off" ? t.text("workbench.matters.you-put-off") : matter && matter !== step.title ? step.title : way.code === "dated" ? step.event?.origin.title ?? "" : step.event?.summary ?? "" };
}
/** What comes next once nothing is left for the person: whoever is still on something, then the nearest day. */
export function clearWords(path: WorkPath, view: MainlineViewResponse): string {
  const name = (step: WorkPathAhead) => step.item_id && itemName(view, step.item_id) || step.title;
  const running = path.ahead.find(step => step.way.code === "running"), dated = path.ahead.find(step => "at" in step.way && step.way.at !== null);
  return [running && t.text("workbench.matters.clear-running", { title: name(running) }),
    dated && "at" in dated.way && t.text("workbench.matters.clear-next", { when: dayWords(dated.way.at!), title: name(dated) })].filter(Boolean).join("");
}

export type Arranged = "group" | "who" | "state";
/** What is going on with each open matter, from the same line. */
function standing(path: WorkPath): Map<string, Pick<MatterRowView, "state" | "note" | "meta"> & { who: string }> {
  const found = new Map<string, Pick<MatterRowView, "state" | "note" | "meta"> & { who: string }>();
  const put = (id: string | undefined, value: Pick<MatterRowView, "state" | "note" | "meta"> & { who: string }) => { if (id && !found.has(id)) found.set(id, value); };
  for (const step of path.now) put(step.item_id, { state: "you", note: titleOf(step), meta: "at" in step.reason ? dayWords(step.reason.at) : "", who: "who" in step.reason ? step.reason.who : "" });
  // A dated one stands with its day; what its owner says of it is that day once more.
  for (const step of path.ahead) {
    if (step.way.code === "running") put(step.item_id, { state: "running", note: step.title, meta: step.way.who, who: step.way.who });
    else put(step.item_id, { state: "", note: step.way.code === "dated" ? "" : step.event?.summary ?? "", meta: "at" in step.way && step.way.at ? dayWords(step.way.at) : "", who: "" });
  }
  return found;
}

export function listGroups(view: MainlineViewResponse, path: WorkPath, by: Arranged, ui: { open: string; editing: string; selected?: ReadonlySet<string>; plugin(surface: string): string; under(id: string): string | undefined }): MatterGroupView[] {
  const stands = standing(path);
  const row = (id: string, pinned: boolean): MatterRowView => {
    const item = view.resolved[id], stand = stands.get(id), gone = (item?.state ?? "ok") !== "ok", under = ui.under(id);
    return { id, title: itemName(view, id), gone, pinned, state: gone ? "" : stand?.state ?? "", note: stand && stand.note !== itemName(view, id) ? stand.note : "", meta: stand?.meta ?? "",
      kind: item?.open && ui.plugin(item.open.surface) || item?.plugin_title || "", open: ui.open === id, ...(ui.selected ? { selected: ui.selected.has(id) } : {}), ...(under ? { under } : {}) };
  };
  if (by === "group") return view.mainline.groups.map(group => ({ id: group.group_id, name: groupDisplayName(group), own: true, editing: ui.editing === group.group_id, rows: group.items.map(entry => row(entry.item_id, entry.pinned)) }));
  const all = view.mainline.groups.flatMap(group => group.items), buckets = new Map<string, MatterRowView[]>();
  const me = t.text("workbench.matters.me"), states = { you: t.text("workbench.mainline.section-you"), running: t.text("workbench.mainline.section-now"), "": t.text("workbench.matters.not-moving") };
  if (by === "state") for (const name of Object.values(states)) buckets.set(name, []);
  for (const entry of all) {
    const name = by === "who" ? stands.get(entry.item_id)?.who || me : states[stands.get(entry.item_id)?.state ?? ""];
    buckets.set(name, [...buckets.get(name) ?? [], row(entry.item_id, entry.pinned)]);
  }
  return [...buckets].filter(([, rows]) => rows.length).map(([name, rows]) => ({ id: "by:" + name, name, own: false, rows }));
}

/** Whether making the matter one of that kind asks for a day first. One it was before is bound again as it is, with the day it has. */
export const asksDay = (view: MainlineViewResponse, id: string, kind: string): boolean =>
  Boolean(view.sources.find(source => source.kind === kind)?.date) && view.mainline.items.find(item => item.item_id === id)?.was?.kind !== kind;

/** The two places that are the platform's own are named by it, a plugin's page by the plugin. */
export const placeName = (pluginTitle: (surface: string) => string, surface: string | undefined): string =>
  surface === undefined ? "" : surface === "assistant" ? t.text("workbench.assistant-line.assistant") : surface === "discussion" ? t.text("workbench.provider.discussion") : pluginTitle(surface);

/** The object the matter is, when it is one of a plugin, then what is in it. */
export function matterThings(
  view: MainlineViewResponse,
  things: ReadonlyMap<string, readonly MainlineContentEntryView[]>,
  id: string,
): readonly MainlineContentEntryView[] | undefined {
  const inside = things.get(id), item = view.resolved[id];
  if (!inside || !item?.source) return inside;
  const own = subjectId(item.source);
  const open = item.open?.id ? { surface: item.open.surface, id: item.open.id, title: item.open.title } : null;
  return [
    { subject: item.source, origin: "association", removable: false, state: item.state, title: item.title, kind_label: "", plugin_title: item.plugin_title, open },
    ...inside.filter(entry => subjectId(entry.subject) !== own),
  ];
}

export function matterThingViews(
  view: MainlineViewResponse,
  things: ReadonlyMap<string, readonly MainlineContentEntryView[]>,
  pluginTitle: (surface: string) => string,
  id: string,
): MatterThingView[] | undefined {
  return matterThings(view, things, id)?.map(entry => ({
    key: subjectId(entry.subject),
    title: entry.state === "ok" ? entry.title : t.text(entry.state === "denied" ? "workbench.mainline.item-denied" : "workbench.mainline.item-missing"),
    plugin: placeName(pluginTitle, entry.open?.surface) || entry.plugin_title || "",
    gone: entry.state !== "ok",
    removable: entry.removable,
  }));
}

export function matterInside(
  view: MainlineViewResponse, things: ReadonlyMap<string, readonly MainlineContentEntryView[]>, pluginTitle: (surface: string) => string,
  id: string, events: readonly WorkLineEvent[], options: { expanded?: boolean; failed: boolean; hasStep: boolean },
): string {
  const progress = matterProgress(view, events, id).map(event => ({
    id: event.id, title: event.title, when: dayWords(event.occurred_at), state: progressState(event), canOpen: Boolean(event.open),
  }));
  return renderMatterThings(id, matterThingViews(view, things, pluginTitle, id), progress, options);
}

export function renderDayAsk(view: MainlineViewResponse, asked: { id: string; kind: string } | undefined, id: string): string {
  const source = asked?.id === id ? view.sources.find(one => one.kind === asked.kind) : undefined;
  if (!source) return "";
  const now = localDate(new Date());
  const days = [0, 1, 2].map(after => {
    const date = addLocalDays(now, after);
    return { date, label: dayWords(new Date(date + "T00:00").toISOString()) };
  });
  return renderMatterDay(id, source.kind, days, source.date === "optional");
}

/** Something is in it or it is an object of a plugin: it was begun, though nothing about it goes on now. */
const begunBefore = (view: MainlineViewResponse, id: string) =>
  Object.values(view.subject_items).includes(id) || view.mainline.items.some(item => item.item_id === id && item.source);

export interface PathProjectionInput {
  readonly view: MainlineViewResponse;
  readonly path: WorkPath;
  readonly just: Just | undefined;
  readonly starting: string;
  detail(id: string, hasStep: boolean, foldable: boolean): string;
  readonly earlierOpen: boolean;
  readonly open: string;
  readonly settled: readonly SettledStep[];
  pluginTitle(surface: string): string;
  questions(asks: WorkPathNow["asks"]): string;
}

function projectNowView(step: WorkPathNow, { view, pluginTitle, detail, questions: renderQuestions }: PathProjectionInput): PathNowView {
  const questions = step.asks.some(task => task.decisions.length) ? renderQuestions(step.asks) : "";
  const source = sourceOf(step, surface => placeName(pluginTitle, surface));
  const can = view.sources.some(one => one.complete && one.kind === step.subject.kind);
  const matter = step.item_id && itemName(view, step.item_id) || undefined;
  const go = source ? renderButton({ variant: questions ? "ghost" : "primary", size: "sm", label: t.text(can ? "workbench.matters.go-on" : "workbench.matters.go-look"), attrs: { "data-mt-go": step.key } }) : "";
  const pass = questions ? "" : can
    ? renderButton({ variant: go ? "secondary" : "primary", size: "sm", label: t.text("workbench.matters.is-done"), attrs: { "data-mt-finish": step.key } })
    : renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.matters.next-one"), attrs: { "data-mt-pass": step.key } });
  const there = questions ? undefined : renderButton({ variant: "primary", size: "sm", label: t.text(can ? "workbench.matters.done-next" : "workbench.matters.next-one"), attrs: { [can ? "data-mt-finish" : "data-mt-pass"]: step.key } });
  const at = "since" in step.reason ? step.reason.since : step.asks[0]?.updated_at;
  const who = step.reason.code === "asked" || step.reason.code === "chosen" && step.asks.length ? step.asks[0]!.executor.label : "";
  return {
    key: step.key, state: "now", lead: leadOf(step.reason), why: whyOf(step, matter), title: titleOf(step), canPutOff: true,
    ...(step.item_id && matter ? { matter: { id: step.item_id, title: matter, detail: detail(step.item_id, true, true) } } : {}),
    ...(at ? { when: localDate(new Date(at)) === localDate(new Date()) ? format.date(at, "time") : dayWords(at) } : {}),
    ...(questions ? { body: questions } : {}), ...(source ? { source } : {}),
    actions: questions ? "" : go + pass, ...(there ? { there } : {}),
    ...(who && questions ? { after: { lead: t.text("workbench.matters.after"), rows: [t.text("workbench.matters.goes-on", { who, title: step.asks[0]!.title })] } } : {}),
  };
}

function projectJustView({ step, title, undo }: Just, path: WorkPath): PathNowView {
  const on = path.ahead.find(one => one.key === step.key || one.item_id !== undefined && one.item_id === step.item_id);
  return {
    key: step.key, state: "just", lead: t.text(step.asks.length ? "workbench.matters.decided" : "workbench.matters.done"), why: "", title, canPutOff: false,
    actions: undo ? renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.mainline.undo"), attrs: { "data-mt-undo": step.key } }) : "",
    ...(on ? { after: { lead: t.text("workbench.matters.moving"), rows: [on.way.code === "running" ? t.text("workbench.matters.goes-on", { who: on.way.who, title: on.title }) : `${"at" in on.way && on.way.at ? dayWords(on.way.at) : ""} ${on.title}`.trim()] } } : {}),
  };
}

function projectStartView(id: string, { view, detail }: PathProjectionInput): PathNowView {
  const title = itemName(view, id);
  return {
    key: "idle:" + id, state: "now", lead: "", why: "", title, canPutOff: false, actions: "",
    matter: { id, title, detail: detail(id, false, true) },
  };
}

export function buildPathView(input: PathProjectionInput): PathView {
  const { view, path: read, just, starting, earlierOpen, open, settled, detail } = input;
  const now = just ? projectJustView(just, read) : starting ? projectStartView(starting, input) : read.now[0] ? projectNowView(read.now[0], input) : undefined;
  const rest = just || starting ? read.now : read.now.slice(1);
  const quiet = (begun: boolean) => read.idle.filter(id => id !== starting && begunBefore(view, id) === begun).map(id => ({ key: id, title: itemName(view, id) }));
  return {
    earlier: read.done.slice(0, earlierOpen ? undefined : EARLIER).map(event => ({ key: event.id, when: dayWords(event.occurred_at), title: event.title })).reverse(),
    earlierMore: !earlierOpen && read.done.length > EARLIER,
    settled: settled.map(one => ({ key: one.key, title: one.title, undo: Boolean(one.undo) })),
    ...(now ? { now } : {}),
    next: rest.map(step => ({ key: step.key, title: titleOf(step) })),
    clear: clearWords(read, view),
    ahead: read.ahead.map(step => ({ ...aheadRow(step, view), ...(open === "ahead:" + step.key && step.item_id ? { open: true, inside: detail(step.item_id, false, false) } : {}) })),
    resting: quiet(true),
    idle: quiet(false),
  };
}
