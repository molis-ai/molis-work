import { workPathOf, type WorkPath, type WorkPathAhead, type WorkPathNow, type WorkPathReason } from "@molis-ai/molis-work-contracts/services/work-line";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { format, localDate, t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MatterGroupView, MatterRowView, PathNowView, PathRowView } from "../../matters-parts.js";
import { groupDisplayName, itemDisplayTitle } from "../mainline-names.js";
import type { MainlineViewResponse } from "../mainline-ui.js";
import type { MattersLine } from "./ports.js";

export const subjectId = (subject: ActionSubject) => `${subject.kind}:${subject.id}`;
export const itemName = (view: MainlineViewResponse, id: string) => itemDisplayTitle(view.resolved[id], view.mainline.items.find(item => item.item_id === id)?.name);

/** The line of matters from what this window has read: the same rule the service runs for the Assistant. */
export function readPath(view: MainlineViewResponse, line: ReturnType<MattersLine["read"]>, now = new Date()): WorkPath {
  const path = workPathOf({ events: line.events, tasks: line.tasks, mainline: view.mainline,
    itemOf: subject => subject.kind === "work_item" ? subject.id : view.subject_items[subjectId(subject)] ?? view.task_items[subjectId(subject)]?.item_id,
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
