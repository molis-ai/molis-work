import { workPathOf, type WorkPath, type WorkPathAhead, type WorkPathNow } from "@molis-ai/molis-work-contracts/services/work-line";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { addLocalDays, isCalendarDate, localDate, renderButton, t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  type Linkable, type MatterGroupView, type MatterRowView, type MatterThingView, type PathNowView, type PathRowView, type PathView,
  renderMatterDay, renderMatterThings,
} from "../../matters-parts.js";
import { dayWords, leadOf, otherMatter, ownReason, placeOf, sentences, titleOf, whyWords } from "../../matters-words.js";
import { groupDisplayName, itemDisplayTitle } from "../mainline-names.js";
import type { MainlineContentEntryView, MainlineViewResponse } from "../mainline-ui.js";
import type { WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";
import type { AwayMatters } from "./away.js";
import type { MattersLine } from "./ports.js";
import { type Linked, linkView, namesIn } from "./relations.js";

export { placeOf, titleOf };
export const EARLIER = 3;
/** How many of the conversations left open stand on the page before the person asks for the rest. */
const LEFT_OPEN = 5;

/** The step that was just answered: kept as it stood, since the line no longer has it. */
export interface Just { readonly step: WorkPathNow; readonly title: string; readonly undo?: () => void }
export interface SettledStep { readonly itemId?: string; readonly key: string; readonly title: string; readonly undo?: () => void }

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

export type ConversationChanges = Map<string, { open: boolean; after: number }>;

/** A read started before this write can still arrive. The next full read wins even if someone else has already changed it again. */
export function asSaid(line: ReturnType<MattersLine["read"]>, said: ConversationChanges): ReturnType<MattersLine["read"]> {
  if (!said.size) return line;
  for (const [id, change] of said) {
    if ((line.started !== undefined && line.started > change.after) || !line.events.some(event => event.id === id && event.left_open !== undefined)) said.delete(id);
  }
  return said.size ? { ...line, events: line.events.map(event => said.has(event.id) ? { ...event, left_open: said.get(event.id)!.open } : event) } : line;
}

/** The line of matters from what this window has read: the same rule the service runs for the Assistant. */
export function readPath(view: MainlineViewResponse, line: ReturnType<MattersLine["read"]>, now = new Date()): WorkPath {
  // A matter whose own plugin says it is done has nothing left to begin, and what waits for it has its turn.
  const path = workPathOf({ events: line.events, tasks: line.tasks, mainline: view.mainline, nameOf: id => itemName(view, id),
    itemOf: subject => matterOf(view, subject), finished: view.counts.done ?? [],
    completes: new Set(view.sources.filter(source => source.complete).map(source => source.kind)), putOffs: line.putOffs, now: now.toISOString(),
    dayOf: at => isCalendarDate(at) ? at : localDate(new Date(at)) });
  return { ...path, idle: path.idle.filter(id => (view.resolved[id]?.state ?? "ok") === "ok") };
}

export function whyOf(step: WorkPathNow, matter: string | undefined, view: MainlineViewResponse): string {
  const other = otherMatter(step.reason);
  return whyWords(step.reason, step.event?.summary, matter === titleOf(step) ? undefined : matter, other === undefined ? undefined : itemName(view, other), matter ?? titleOf(step));
}
/** The step is the matter itself: nothing of it stands on the line, and it comes up by an order the person gave. */
export const isMatter = (step: Pick<WorkPathNow, "subject">): boolean => step.subject.kind === "work_item";
export function sourceOf(step: Pick<WorkPathNow, "event" | "asks" | "title">, plugin: (surface: string) => string): PathNowView["source"] {
  const origin = step.asks[0]?.origin ?? step.event?.origin, place = placeOf(step);
  return origin && place ? { icon: origin.icon as PluginIconName, plugin: plugin(place.surface) || origin.title, title: place.title } : undefined;
}

/** What a matter waits for; where that one's plugin could not be asked whether it is done, that. */
const waitsWords = (view: MainlineViewResponse, then: string | undefined, first: string): string =>
  t.text(view.mainline.orders.some(order => order.first === first && order.then === then && order.first_unread) ? "workbench.matters.waits-unread" : "workbench.matters.waits-for", { name: itemName(view, first) });

export function aheadRow(step: WorkPathAhead, view: MainlineViewResponse): PathRowView {
  const { way } = step, matter = step.item_id && itemName(view, step.item_id);
  return { key: step.key, ...(step.item_id ? { itemId: step.item_id } : {}), title: matter || step.title, ...(way.code === "running" ? { running: true } : {}),
    when: way.code === "running" ? t.text("workbench.matters.when-done") : way.code === "paused" ? t.text("workbench.matters.when-you-say") : way.code === "after" ? t.text("workbench.matters.when-after") : way.at === null ? t.text("workbench.matters.when-changed") : dayWords(way.at),
    note: way.code === "running" ? t.text("workbench.matters.is-on-it", { who: way.who }) : way.code === "put_off" ? t.text("workbench.matters.you-put-off")
      : way.code === "after" ? waitsWords(view, step.item_id, way.first) : matter && matter !== step.title ? step.title : way.code === "dated" ? step.event?.origin.title ?? "" : step.event?.summary ?? "" };
}
/** What comes next once nothing is left for the person: whoever is still on something, then the nearest day. */
export function clearWords(path: WorkPath, view: MainlineViewResponse): string {
  const name = (step: WorkPathAhead) => step.item_id && itemName(view, step.item_id) || step.title;
  const running = path.ahead.find(step => step.way.code === "running"), dated = path.ahead.find(step => "at" in step.way && step.way.at !== null);
  return sentences([running && t.text("workbench.matters.clear-running", { title: name(running) }),
    dated && "at" in dated.way && t.text("workbench.matters.clear-next", { when: dayWords(dated.way.at!), title: name(dated) })].filter((part): part is string => Boolean(part)));
}

export type Arranged = "group" | "who" | "state";
/** What is going on with each open matter, from the same line. */
function standing(path: WorkPath, view: MainlineViewResponse): Map<string, Pick<MatterRowView, "state" | "note" | "meta"> & { who: string }> {
  const found = new Map<string, Pick<MatterRowView, "state" | "note" | "meta"> & { who: string }>();
  const put = (id: string | undefined, value: Pick<MatterRowView, "state" | "note" | "meta"> & { who: string }) => { if (id && !found.has(id)) found.set(id, value); };
  const done = { state: "done", note: "", meta: t.text("workbench.mainline.section-done"), who: "" } as const;
  for (const step of path.now) { const own = ownReason(step.reason); put(step.item_id, { state: "you", note: titleOf(step), meta: own && "at" in own ? dayWords(own.at) : "", who: own && "who" in own ? own.who : "" }); }
  for (const { way, item_id } of path.ahead) if (way.code === "after") put(item_id, { state: "", note: waitsWords(view, item_id, way.first), meta: "", who: "" });
  // A dated one stands with its day; what its owner says of it is that day once more.
  for (const step of path.ahead) {
    if (step.way.code === "running") put(step.item_id, { state: "running", note: step.title, meta: step.way.who, who: step.way.who });
    else put(step.item_id, { state: "", note: step.way.code === "dated" ? "" : step.event?.summary ?? "", meta: "at" in step.way && step.way.at ? dayWords(step.way.at) : "", who: "" });
  }
  for (const id of view.counts.done ?? []) put(id, done);
  return found;
}

export function listGroups(view: MainlineViewResponse, path: WorkPath, by: Arranged, ui: { open: string; editing: string; selected?: ReadonlySet<string>; plugin(surface: string): string; under(id: string): string | undefined; linked?: Linked | undefined; waits?(id: string): string | undefined; /** The matters listed after these. */ after?: readonly (string | undefined)[] }): MatterGroupView[] {
  const stands = standing(path, view);
  const row = (id: string, pinned: boolean): MatterRowView => {
    const item = view.resolved[id], stand = stands.get(id), gone = (item?.state ?? "ok") !== "ok", under = ui.under(id), waits = stand?.state === "you" ? undefined : ui.waits?.(id);
    return { id, title: itemName(view, id), gone, pinned, state: gone ? "" : stand?.state ?? "", note: waits !== undefined ? t.text("workbench.matters.waits-for", { name: waits }) : stand && stand.note !== itemName(view, id) ? stand.note : "", meta: stand?.meta ?? "",
      kind: item?.open && ui.plugin(item.open.surface) || item?.plugin_title || "", open: ui.open === id, ...(ui.selected ? { selected: ui.selected.has(id) } : {}), ...(under ? { under } : {}) };
  };
  const join = (groups: MatterGroupView[]): MatterGroupView[] => { const pair = pairing(ui.linked, view, [...groups.flatMap(group => group.rows.map(({ id }) => id)), ...ui.after ?? []]); return groups.map(group => ({ ...group, rows: group.rows.map(one => { const its = pair(one.id); return { ...one, ...its, ...(saysOrder(view, its) ? { note: "" } : {}) }; }) })); };
  if (by === "group") return join(view.mainline.groups.map(group => ({ id: group.group_id, name: groupDisplayName(group), own: true, editing: ui.editing === group.group_id, rows: group.items.map(entry => row(entry.item_id, entry.pinned)) })));
  const all = view.mainline.groups.flatMap(group => group.items), buckets = new Map<string, MatterRowView[]>();
  const me = t.text("workbench.matters.me"), states = { you: t.text("workbench.mainline.section-you"), running: t.text("workbench.mainline.section-now"), "": t.text("workbench.matters.not-moving"), done: t.text("workbench.mainline.section-done") };
  if (by === "state") for (const name of Object.values(states)) buckets.set(name, []);
  for (const entry of all) {
    const name = by === "who" ? stands.get(entry.item_id)?.who || me : states[stands.get(entry.item_id)?.state ?? ""];
    buckets.set(name, [...buckets.get(name) ?? [], row(entry.item_id, entry.pinned)]);
  }
  return join([...buckets].filter(([, rows]) => rows.length).map(([name, rows]) => ({ id: "by:" + name, name, own: false, rows })));
}

/** The words at the end of the later one already say what it waits for, unless whether that is done is not known. */
const saysOrder = (view: MainlineViewResponse, { pair, matter_id, link }: Linkable) => pair === "later" && link?.order === true && !view.mainline.orders.some(({ then, first_unread }) => then === matter_id && first_unread);

/** Which row stands for each matter, the first one it has on the page, and which are the two that are drawn together. With one of them not there, neither is. */
export function pairing(linked: Linked | undefined, view: MainlineViewResponse, matters: readonly (string | undefined)[]): (matter: string | undefined) => Linkable {
  const at = linked ? [linked.a, linked.b].map(id => matters.indexOf(id)) : [], taken = new Set<string>();
  const first = linked && at.every(one => one >= 0) ? at[0]! < at[1]! ? linked.a : linked.b : undefined;
  return matter => {
    if (matter === undefined || taken.has(matter)) return {};
    taken.add(matter);
    return first === undefined || matter !== linked!.a && matter !== linked!.b ? { matter_id: matter } : { pair: matter === first ? "first" : "later", matter_id: matter, link: linkView(linked!, namesIn(linked!.relation, id => itemName(view, id)), matter) };
  };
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
  id: string, events: readonly WorkLineEvent[], options: { expanded?: boolean; failed: boolean; hasStep: boolean; kin: string },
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
  readonly later?: string;
  detail(id: string, hasStep: boolean, foldable: boolean): string;
  readonly earlierOpen: boolean;
  /** Every conversation left open is shown, not only the latest. */
  readonly restingOpen?: boolean;
  readonly open: string;
  readonly settled: readonly SettledStep[];
  pluginTitle(surface: string): string;
  questions(asks: WorkPathNow["asks"]): string;
  /** The two matters the page draws together. */
  readonly linked: Linked | undefined;
  /** Another project's, on the personal space's line. */
  readonly away?: Pick<AwayMatters, "stage" | "row" | "matterOf" | "tell">;
}

/** The same clock on a collapsed step and on its question. A date-only reminder never invents a time. */
function stepTime(step: WorkPathNow): { menuTime?: string } {
  const own = ownReason(step.reason);
  const at = own && "at" in own ? own.at : own && "since" in own ? own.since : step.asks[0]?.updated_at ?? step.event?.occurred_at;
  return at ? { menuTime: dayWords(at, new Date(), true) } : {};
}

function projectNowView(step: WorkPathNow, input: PathProjectionInput): PathNowView {
  const { view, pluginTitle, detail, questions: renderQuestions } = input;
  const questions = step.asks.some(task => task.decisions.length) ? renderQuestions(step.asks) : "";
  const source = sourceOf(step, surface => placeName(pluginTitle, surface));
  const can = view.sources.some(one => one.complete && one.kind === step.subject.kind);
  const matter = step.item_id && itemName(view, step.item_id) || undefined;
  const go = source ? renderButton({ variant: questions ? "ghost" : "primary", size: "sm", label: t.text(can ? "workbench.matters.go-on" : "workbench.matters.go-look"), attrs: { "data-mt-go": step.key } }) : "";
  const pass = questions ? "" : can
    ? renderButton({ variant: go ? "secondary" : "primary", size: "sm", label: t.text("workbench.matters.is-done"), attrs: { "data-mt-finish": step.key } })
    : renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.matters.next-one"), attrs: { "data-mt-pass": step.key } });
  const there = questions ? undefined : renderButton({ variant: "primary", size: "sm", label: t.text(can ? "workbench.matters.done-next" : "workbench.matters.next-one"), attrs: { [can ? "data-mt-finish" : "data-mt-pass"]: step.key } });
  const who = step.asks[0]?.executor.label ?? "", lead = leadOf(step.reason), why = whyOf(step, matter, view);
  if (isMatter(step)) {
    // It shows what is in it, or the ways to begin. Whether it is done comes first where another one waits for that.
    const id = step.subject.id, begun = begunBefore(view, id), waited = step.reason.code === "waited", title = itemName(view, id);
    const done = begun || waited ? renderButton({ variant: begun && waited ? "primary" : "secondary", size: "sm", label: t.text("workbench.matters.is-done"), attrs: { "data-mt-done": id } }) : "";
    return { key: step.key, state: "now", ...stepTime(step), lead, why, title, canPutOff: true, actions: done + pass, matter: { id, title, detail: detail(id, false, false) } };
  }
  const after = [...(who && questions ? [t.text("workbench.matters.goes-on", { who, title: step.asks[0]!.title })] : []),
    // One that waits for another one as well does not come up yet; the one it is drawn together with says it there.
    ...view.mainline.orders.filter(({ first, then, first_done }) => first === step.item_id && !first_done && !(input.linked?.relation.kind === "order" && input.linked.a === first && input.linked.b === then) && !view.mainline.orders.some(other => other.then === then && other.first !== first && !other.first_done))
      .map(({ first, then }) => t.text("workbench.matters.link-ordered", { first: itemName(view, first), then: itemName(view, then) }))];
  return {
    key: step.key, state: "now", lead, why, title: titleOf(step), canPutOff: true,
    ...(step.item_id && matter ? { matter: { id: step.item_id, title: matter, detail: detail(step.item_id, true, true) } } : {}),
    ...stepTime(step),
    ...(questions ? { body: questions } : {}), ...(source ? { source } : {}),
    actions: questions ? "" : go + pass, ...(there ? { there } : {}),
    ...(after.length ? { after: { lead: t.text("workbench.matters.after"), rows: after } } : {}),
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

function laterTime(step: WorkPathAhead): { menuTime?: string } {
  return "at" in step.way && step.way.at ? { menuTime: dayWords(step.way.at, new Date(), true) } : {};
}

/** An upcoming step can be read before its turn. A deferred one stays deferred until explicitly resumed. */
function projectLaterView(step: WorkPathAhead, { view, detail }: PathProjectionInput): PathNowView {
  const { title, note, when } = aheadRow(step, view), id = step.item_id;
  const deferred = step.way.code === "put_off";
  const actions = deferred || placeOf(step) ? renderButton({ variant: "secondary", size: "sm",
    label: t.text(deferred ? "workbench.project-menu.resume" : "workbench.matters.go-look"), attrs: { [deferred ? "data-mt-resume" : "data-mt-revisit"]: step.key } }) : "";
  return {
    key: "ahead:" + step.key, state: "now", ...laterTime(step), lead: when ?? "", why: deferred ? step.title === title ? "" : step.title : note ?? "",
    title, canPutOff: false, actions,
    ...(id ? { matter: { id, title, detail: detail(id, true, true) } } : {}),
  };
}

export function buildPathView(input: PathProjectionInput): PathView {
  const { view, path: read, just, starting, earlierOpen, open, settled, detail } = input;
  const later = input.later ? read.ahead.find(step => step.key === input.later) : undefined;
  const now = just ? projectJustView(just, read) : later ? projectLaterView(later, input) : starting ? projectStartView(starting, input) : read.now[0] ? input.away?.stage(read.now[0]) ?? projectNowView(read.now[0], input) : undefined;
  const stage = just || later || starting ? undefined : read.now[0], rest = stage ? read.now.slice(1) : read.now;
  const quiet = read.idle.filter(id => id !== starting), still = [true, false].map(begun => quiet.filter(id => begunBefore(view, id) === begun));
  // A matter behind another one is one row, whatever is asked in it: it comes up as a whole.
  const waits = new Set<string>(), coming = read.ahead.filter(({ way, key, item_id = key }) => way.code !== "after" || !waits.has(item_id) && Boolean(waits.add(item_id)));
  // One of another project that is on no row of its own stands with what comes later: it is told of here.
  const besides = input.away?.tell(input.linked?.relation, "line") ?? [], idOf = (step: Pick<WorkPathNow, "key" | "item_id"> | undefined) => step && (step.item_id ?? input.away?.matterOf(step.key));
  const pair = pairing(input.linked, view, [idOf(stage), ...rest.map(idOf), ...coming.map(idOf), ...besides.map(idOf), ...still.flat()]);
  const paired = (id: string | undefined, title: string): Linkable & Pick<PathRowView, "of"> => { const it = pair(id), name = it.pair === undefined || it.matter_id === undefined ? "" : itemName(view, it.matter_id); return { ...it, ...(name && name !== title ? { of: name } : {}) }; };
  const nowPaired = now && stage ? pair(idOf(stage)) : {};
  // One whose turn has come says so where it stands, though something else is before the person.
  const next = rest.map(step => ({ key: step.key, ...stepTime(step), ...(step.item_id ? { itemId: step.item_id } : {}), title: titleOf(step), ...paired(idOf(step), titleOf(step)), ...(step.reason.code === "turn" ? { of: leadOf(step.reason) } : {}), ...input.away?.row(step.key) }));
  const ahead = coming.filter(step => step !== later).map(step => {
    const { note, ...row } = aheadRow(step, view), its = paired(idOf(step), row.title);
    // The words at its end say what it waits for.
    return { ...row, ...its, ...laterTime(step), note: saysOrder(view, its) ? "" : note ?? "", ...input.away?.row(step.key), ...(open === "ahead:" + step.key && step.item_id ? { open: true, inside: detail(step.item_id, false, false) } : {}) };
  });
  const resting = (ids: readonly string[]) => ids.map(id => ({ key: id, itemId: id, title: itemName(view, id), ...paired(id, itemName(view, id)) }));
  return {
    earlier: read.done.slice(0, earlierOpen ? undefined : EARLIER).map(event => {
      const id = matterOf(view, event.subject);
      return { key: event.id, ...(id && view.resolved[id]?.state === "ok" ? { itemId: id } : {}), when: dayWords(event.occurred_at), title: event.title, ...(event.left_open === false && !id ? { back: true as const } : {}) };
    }).reverse(),
    earlierMore: !earlierOpen && read.done.length > EARLIER,
    settled: settled.map(({ undo, ...row }) => ({ ...row, undo: Boolean(undo) })),
    ...(now ? { now: { ...now, ...nowPaired } } : {}),
    next,
    clear: clearWords(read, view),
    ahead: [...ahead, ...besides.map(one => ({ key: one.key, title: one.title, when: t.text("workbench.matters.not-moving"), ...paired(idOf(one), one.title), ...input.away?.row(one.key) }))],
    resting: [...resting(still[0]!), ...read.resting.slice(0, input.restingOpen ? undefined : LEFT_OPEN).map(({ key, title, event }) => ({ key, title, note: event?.summary ?? "", left: true as const }))],
    restingMore: input.restingOpen ? 0 : Math.max(0, read.resting.length - LEFT_OPEN),
    idle: resting(still[1]!),
  };
}
