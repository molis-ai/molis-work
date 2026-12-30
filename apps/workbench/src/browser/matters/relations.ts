import type { Relation, RelationEvidence, RelationKind, RelationMatter, RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { format, isCalendarDate, localDate, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type MatterKinView, type MatterLinkView, type MatterSceneView, renderMatterKin, renderSceneChoice } from "../../matters-parts.js";
import { dayWords } from "../../matters-words.js";
import type { MainlineViewResponse } from "../mainline-ui.js";
import type { MattersHost } from "./ports.js";

// How the person's matters bear on each other, as their page says it (122-3, specs/work-mainline/contract-design.md §11). The service finds them; here
// they are put in words. The page draws one at a time, between the two rows it is about; all of a matter's are at the end of what is in it.

/** What the person just answered, and can take back: `joined` is the matter that has both things now. */
export interface Passed { readonly relation: Relation; readonly joined?: string }
/** The relation the page draws. `a`, `b`: the two matters as they are listed, the one that goes first, or began, at the top. `passed`: it was just put away, and can be taken back. */
export interface Linked { readonly relation: Relation; readonly a: string; readonly b: string; readonly passed?: Pick<Passed, "joined"> }
type NameOf = (id: string) => string;

const asLinked = (relation: Relation, passed?: Passed): Linked => {
  const { a, b, kind, evidence } = relation, [first] = kind === "contention" ? evidence : [], began = first?.item_id === b.item_id ? [b, a] as const : [a, b] as const;
  return { relation, a: began[0].item_id, b: began[1].item_id, ...(passed ? { passed: passed.joined === undefined ? {} : { joined: passed.joined } } : {}) };
};
/** The two are not of one project: here they are only looked at, and what is done about one is done in its own. */
export const isAcross = ({ a, b }: Relation): boolean => a.project !== undefined || b.project !== undefined;
const sideOf = ({ a, b }: Relation, id: string): RelationMatter => a.item_id === id ? a : b;
/** What the page calls the two: its own by the names it has, another project's by the one that came with it. */
export const namesIn = (relation: Relation, nameOf: NameOf): NameOf => id => [relation.a, relation.b].find(one => one.item_id === id && one.project)?.title ?? nameOf(id);
export const otherOf = ({ a, b }: Linked, id: string): string => a === id ? b : a;
/** The same two as they stand once the person said who goes first, before the service has answered. */
export const asOrdered = ({ relation }: Linked, first: string): Linked => {
  const [a, b] = relation.a.item_id === first ? [relation.a, relation.b] : [relation.b, relation.a];
  const { read: _read, ...rest } = relation;
  return asLinked({ ...rest, kind: "order", state: "linked", a, b });
};

/**
 * The one the page draws: the one the person asked for or just put away, else what is for them to settle, else the order they gave last. Both matters
 * have to be open. What only goes by how things were changed before is no more than a hint: it is told in the matter, and drawn once they ask for it there.
 */
export const asksPerson = ({ kind, state, reason }: Relation): boolean => state === "open" && kind !== "related" && reason.code !== "goes_along";
export function linkedNow(found: RelationsFindResult | undefined, view: MainlineViewResponse, wanted: string, passed: Passed | undefined): Linked | undefined {
  // One of another project is told only while it is open there.
  const open = new Set(view.mainline.groups.flatMap(group => group.items.map(({ item_id }) => item_id))), shows = ({ a, b }: Relation) => [a, b].every(one => one.project || open.has(one.item_id));
  const all = (found?.relations ?? []).filter(shows);
  const one = all.find(({ relation_id }) => relation_id === wanted);
  if (one) return asLinked(one);
  if (passed && shows(passed.relation)) return asLinked(passed.relation, passed);
  const next = all.find(asksPerson) ?? all.filter(({ state, first_done }) => state === "linked" && !first_done).at(-1);
  return next && asLinked(next);
}

/** Where a name stands in a sentence, so it can be set apart in it. */
const SLOT = "\u0000";
const around = (words: string, name: string): MatterLinkView["words"] => { const [before = "", after = ""] = words.split(SLOT); return [before, name, after]; };

/** What came of two things that go together. */
const habitSettled = ({ reason }: Relation, joined: string | undefined, nameOf: NameOf): string => reason.code === "goes_along" ? t.text("workbench.matters.habit-skipped") : joined === undefined ? t.text("workbench.matters.across-dismissed") : t.text("workbench.matters.habit-joined", { name: nameOf(joined) });
/** What the page says of it in the row of `at`: the one that rests on the other is told that its source changed, the one that changed it who uses it. */
export function linkView({ relation, a, passed }: Linked, nameOf: NameOf, at = relation.b.item_id): MatterLinkView {
  const { relation_id: id, kind, reason } = relation, thing = reason.subject?.title ?? "";
  // The conversation that stopped for it is on its way again: there is nothing to take back.
  if (passed && wanted(relation)) return { id, words: around(t.text("workbench.matters.link-goes-on", { name: SLOT }), nameOf(wantsOf(relation)!.item_id)), settled: true };
  if (passed && relation.habit) return { id, undo: true, words: [habitSettled(relation, passed.joined, nameOf), "", ""] };
  if (relation.habit) return { id, words: around(t.text(reason.code !== "goes_along" ? "workbench.matters.link-together" : at === relation.b.item_id ? "workbench.matters.link-goes-along" : "workbench.matters.link-goes-other", { thing: SLOT }), relation.habit.things.find(one => one.item_id !== at)!.subject.title) };
  if (passed && isAcross(relation)) return { id, undo: true, words: [t.text("workbench.matters.across-dismissed"), "", ""] };
  if (passed) return { id, undo: true, words: [t.text(kind === "affected" ? "workbench.matters.link-checked" : "workbench.matters.link-none"), "", ""] };
  if (relation.read) return { id, suggested: true, words: ["", "", reason.words ?? ""] };
  if (kind === "order") return { id, order: true, words: around(t.text("workbench.matters.link-first", { name: SLOT }), nameOf(a)) };
  return { id, words: around(t.text(kind === "affected" ? at === relation.b.item_id ? "workbench.matters.link-basis" : "workbench.matters.link-basis-other" : wanted(relation) ? "workbench.matters.link-wants" : "workbench.matters.link-both", { thing: SLOT }), thing) };
}
/** One of the two has not changed it yet: it stopped, for the person to say which goes first. */
export const wantsOf = ({ evidence }: Relation): RelationEvidence | undefined => evidence.find(({ did }) => did === "wants");
const wanted = (relation: Relation): boolean => wantsOf(relation) !== undefined;
/** What it is called in a list, and who says so. */
export const linkWords = (relation: Relation, nameOf: NameOf): { title: string; from: string } => ({ title: relation.habit ? t.text("workbench.matters.rel-pair", { one: relation.habit.things[0].subject.title, other: relation.habit.things[1].subject.title }) : linkView({ relation, a: relation.a.item_id, b: relation.b.item_id }, nameOf).words.join(""),
  from: t.text(relation.read ? "workbench.matters.rel-suggested" : KIND[relation.kind]) });

/** When it was, as the person says it: also yesterday by name. */
function moment(at: string, now = new Date()): string {
  const dateOnly = isCalendarDate(at), day = dateOnly ? at : localDate(new Date(at)), apart = Math.round((Date.parse(day) - Date.parse(localDate(now))) / 86_400_000);
  return apart === -1 ? dateOnly ? t.text("workbench.matters.yesterday") : `${t.text("workbench.matters.yesterday")} ${format.date(at, "time")}` : dayWords(at, now);
}
export const markOf = ({ did, at }: RelationEvidence): string => did === "wants" ? t.text("workbench.matters.link-wants-mark") : at === undefined ? "" : did === "used" ? t.text("workbench.matters.link-used", { when: moment(at) }) : did === "changed" ? t.text("workbench.matters.link-changed", { when: moment(at) }) : "";
/** Who did it. A conversation goes by its name, or where that cannot be read by the matter it is in. */
function byWhom({ who, did, by, item_id }: RelationEvidence, nameOf: NameOf): string {
  if (who === "person") return t.text("workbench.matters.link-by-you");
  if (did === "wants") return by ? t.text("workbench.matters.link-wants-by-talk", { talk: by.title }) : t.text("workbench.matters.link-wants-by-matter", { name: nameOf(item_id) });
  if (did === "used") return by ? t.text("workbench.matters.link-used-by-talk", { talk: by.title }) : t.text("workbench.matters.link-used-by-matter", { name: nameOf(item_id) });
  return by ? t.text("workbench.matters.link-by-talk", { talk: by.title }) : t.text("workbench.matters.link-by-matter", { name: nameOf(item_id) });
}

const primary = (label: string, what: string) => renderButton({ variant: "primary", size: "sm", label, attrs: { "data-mt-scene": what } });
/** What an assistant read in both: under each name where it is written, across from it the words themselves. Settled, it says for how long. */
function readView(linked: Linked, read: NonNullable<Relation["read"]>, on: string, nameOf: NameOf): MatterSceneView {
  const { relation: { kind, reason }, a, b, passed } = linked, parts = new Map(read.parts.map(part => [part.item_id, part])), checks = kind === "affected";
  const names = [a, b].map(id => ({ id, name: nameOf(id), mark: t.text("workbench.matters.read-in", { thing: parts.get(id)!.subject.title }), on: id === on }));
  if (passed) return { label: linkView(linked, nameOf).words.join(""), names, caption: "", title: t.text(checks ? "workbench.matters.link-checked" : "workbench.matters.link-no-order"),
    says: [{ id: "", lines: [t.text("workbench.matters.read-settled")] }], actions: renderSceneChoice("unset", t.text("workbench.mainline.undo")) };
  const caption = t.text("workbench.matters.read-why", { words: reason.words ?? "" });
  return { label: caption, names, caption, reads: [a, b].map(id => { const { quote, mark } = parts.get(id)!; return { id, quote, mark }; }),
    says: checks ? [{ id: "", lines: [t.text("workbench.matters.read-goes")] }] : [a, b].map(id => ({ id, lines: [t.text("workbench.matters.link-choose", { name: nameOf(id), other: nameOf(otherOf(linked, id)) })] })),
    actions: checks ? primary(t.text("workbench.matters.link-open", { thing: parts.get(on)!.subject.title }), "thing") + renderSceneChoice("pass", t.text("workbench.matters.link-mark-checked"))
      : primary(t.text("workbench.matters.link-first", { name: nameOf(on) }), "choose") + renderSceneChoice("pass", t.text("workbench.matters.link-no-order")) };
}

/**
 * Two things that go together, each across from the matter it is in, with when they did. Used together, the other one may go into the matter that is looked
 * at as well; changed one after the other, there is the one that was not this time, to be looked at.
 */
function habitView(linked: Linked, { days, things, now }: NonNullable<Relation["habit"]>, on: string, nameOf: NameOf): MatterSceneView {
  const { relation: { reason }, a, b, passed } = linked, thingOf = (id: string) => things.find(one => one.item_id === id)!, said = linkView(linked, nameOf).words.join(""), names = [a, b].map(id => ({ id, name: nameOf(id), mark: "", on: id === on }));
  const kept = (id: string) => ({ thing: thingOf(otherOf(linked, id)).subject.title, name: nameOf(otherOf(linked, id)) });
  if (passed) return { label: said, names, caption: "", title: said, says: [{ id: "", lines: [reason.code === "goes_along" ? t.text("workbench.matters.habit-ends") : passed.joined === undefined ? t.text("workbench.matters.habit-never") : t.text("workbench.matters.habit-stays", kept(passed.joined))] }], actions: renderSceneChoice("unset", t.text("workbench.mainline.undo")) };
  if (now !== undefined) {
    // The first of the two was changed, and the other one was not this time, whichever stands at the top.
    const [first, then] = things, went = then.times.filter(at => at !== null).length, day = (at: string) => format.date(at, "month-day");
    return { label: said, names, caption: t.text("workbench.matters.habit-counted", { of: first.times.length, n: went, first: first.subject.title, then: then.subject.title }),
      reads: [a, b].map(id => { const { subject, times } = thingOf(id); return { id, quote: "", mark: subject.title, times: times.map((at, index) => at === null ? t.text("workbench.matters.habit-not", { day: day(first.times[index]!) }) : day(at)), not: new Set(times.flatMap((at, index) => at === null ? [index] : [])),
        now: id === first.item_id ? t.text("workbench.matters.link-changed", { when: moment(now) }) : t.text("workbench.matters.habit-not-yet") }; }),
      says: [{ id: "", lines: [t.text("workbench.matters.habit-check", { thing: then.subject.title })] }], actions: primary(t.text("workbench.matters.link-open", { thing: then.subject.title }), "thing") + renderSceneChoice("pass", t.text("workbench.matters.habit-skip")) };
  }
  return { label: said, names, caption: t.text("workbench.matters.habit-days", { days }), reads: [a, b].map(id => ({ id, quote: "", mark: thingOf(id).subject.title, times: thingOf(id).times.flatMap(at => at === null ? [] : [dayWords(at, new Date(), true)]) })),
    says: [a, b].map(id => ({ id, lines: [t.text("workbench.matters.habit-put", kept(id))] })), actions: primary(t.text("workbench.matters.habit-join", { name: nameOf(on) }), "join") + renderSceneChoice("pass", t.text("workbench.matters.across-dismiss")) };
}

/** Of two projects: each with the project and the thing it stands in. Who goes first is said within one project, so there is only to go there, or to have seen it. */
function acrossView(linked: Linked, read: NonNullable<Relation["read"]>, on: string, nameOf: NameOf): MatterSceneView {
  const { relation, a, b, passed } = linked, parts = new Map(read.parts.map(part => [part.item_id, part])), project = (id: string) => sideOf(relation, id).project, both = [a, b].every(project), said = { words: relation.reason.words ?? "" };
  const names = [a, b].map(id => { const thing = parts.get(id)!.subject.title, its = project(id); return { id, name: nameOf(id), mark: its ? t.text("workbench.matters.across-in", { project: its.title, thing }) : t.text("workbench.matters.read-in", { thing }), on: id === on }; });
  if (passed) return { label: linkView(linked, nameOf).words.join(""), names, caption: "", title: t.text("workbench.matters.across-dismissed"), says: [{ id: "", lines: [t.text("workbench.matters.read-settled")] }], actions: renderSceneChoice("unset", t.text("workbench.mainline.undo")) };
  const caption = t.text(both ? "workbench.matters.across-why" : "workbench.matters.read-why", said), its = project(on);
  return { label: caption, names, caption, reads: [a, b].map(id => { const { quote, mark } = parts.get(id)!; return { id, quote, mark }; }), says: [{ id: "", lines: [t.text(both ? "workbench.matters.across-goes" : "workbench.matters.read-goes")] }],
    actions: primary(its ? t.text("workbench.matters.away-go", { project: its.title }) : t.text("workbench.matters.link-open", { thing: parts.get(on)!.subject.title }), "thing") + renderSceneChoice("pass", t.text("workbench.matters.across-dismiss")) };
}

/** The two matters side by side and what the person can do about them. `on`: the one that is looked at. */
export function sceneView(linked: Linked, on: string, nameOf: NameOf): MatterSceneView {
  if (linked.relation.habit) return habitView(linked, linked.relation.habit, on, nameOf);
  if (linked.relation.read && isAcross(linked.relation)) return acrossView(linked, linked.relation.read, on, nameOf);
  if (linked.relation.read) return readView(linked, linked.relation.read, on, nameOf);
  const { relation: { kind, reason, evidence }, a, b } = linked, order = kind === "order", clash = kind === "contention", thing = reason.subject?.title, said = new Map(evidence.map(one => [one.item_id, one]));
  const mark = (id: string) => { const one = said.get(id); return order ? id === a ? t.text("workbench.matters.link-goes-first") : t.text("workbench.matters.when-after") : one ? markOf(one) : ""; };
  const who = (id: string) => { const one = said.get(id); return one ? [byWhom(one, nameOf)] : []; };
  return {
    label: linkView(linked, nameOf).words.join(""), names: [a, b].map(id => ({ id, name: nameOf(id), mark: mark(id), on: id === on })), ...(thing === undefined ? {} : { thing }),
    // An order made of what was read is about no one thing.
    ...(order && reason.code === "read" ? { title: t.text("workbench.matters.read-ordered") } : {}),
    caption: order ? reason.code === "read" ? "" : t.text("workbench.matters.link-title-order") : clash ? t.text(wanted(linked.relation) ? "workbench.matters.link-title-wants" : "workbench.matters.link-title-both") : t.text("workbench.matters.link-title-basis", { name: nameOf(b) }),
    says: order ? [{ id: "", lines: [t.text("workbench.matters.link-ordered", { first: nameOf(a), then: nameOf(b) })] }]
      : [a, b].map(id => ({ id, lines: [...who(id), clash ? t.text("workbench.matters.link-choose", { name: nameOf(id), other: nameOf(otherOf(linked, id)) }) : t.text("workbench.matters.link-check", { name: nameOf(b) })] })),
    actions: order ? renderSceneChoice("swap", t.text("workbench.matters.link-swap")) + renderSceneChoice("unset", t.text("workbench.matters.link-unset"))
      : clash ? primary(t.text("workbench.matters.link-first", { name: nameOf(on) }), "choose") + renderSceneChoice("pass", t.text("workbench.matters.link-no-order"))
        : primary(t.text("workbench.matters.link-open", { thing: thing ?? "" }), "thing") + renderSceneChoice("pass", t.text("workbench.matters.link-mark-checked")),
  };
}

const KIND = { order: "workbench.matters.rel-order", contention: "workbench.matters.rel-contention", affected: "workbench.matters.rel-affected", together: "workbench.matters.rel-together", related: "workbench.matters.rel-related" } as const satisfies Record<RelationKind, string>;

function kinRow(relation: Relation, id: string): MatterKinView["rows"][number] {
  const { kind, state, a, b, first_done } = relation, other = a.item_id === id ? b : a, name = other.project ? t.text("workbench.matters.across-named", { project: other.project.title, name: other.title }) : other.title, thing = relation.reason.subject?.title ?? "", first = a.item_id === id;
  const [mine, theirs] = relation.habit ? [id, other.item_id].map(at => relation.habit!.things.find(one => one.item_id === at)!.subject.title) : [];
  const words = mine !== undefined && theirs !== undefined ? t.text(relation.reason.code !== "goes_along" ? "workbench.matters.rel-together-with" : first ? "workbench.matters.rel-goes-other" : "workbench.matters.rel-goes-along", { mine, theirs, name }) : relation.read ? t.text("workbench.matters.rel-read", { name, words: relation.reason.words ?? "" }) : kind === "order" ? first && !first_done ? t.text("workbench.matters.link-ordered", { first: a.title, then: name }) : t.text(first_done ? "workbench.matters.rel-turn" : "workbench.matters.waits-for", { name })
    : kind === "contention" ? t.text("workbench.matters.rel-both", { other: name, thing })
    : kind === "affected" ? first ? t.text("workbench.matters.rel-basis-other", { name, thing }) : t.text("workbench.matters.rel-basis", { thing }) : t.text("workbench.matters.rel-uses", { name, thing });
  return { id: other.item_id, words, ...(state === "linked" ? { unlink: relation.relation_id } : {}), ...(state === "open" && kind !== "related" || state === "linked" && !first_done ? { link: relation.relation_id } : {}),
    kind: relation.read ? t.text("workbench.matters.rel-suggested") : kind === "order" ? t.text(state === "linked" ? "workbench.matters.rel-order-yours" : "workbench.matters.rel-order-board") : t.text(KIND[kind]) };
}

const act = (label: string, attrs: Record<string, string>) => renderButton({ variant: "ghost", size: "sm", label, attrs });
function kinNote(found: RelationsFindResult | undefined, failed: boolean): MatterKinView["note"] {
  const again = () => act(t.text("common.control.retry"), { "data-mt-rel-retry": "" });
  if (failed) return { words: t.text("workbench.matters.rel-failed"), action: again() };
  // What is of a project that is not open is said once, at the end of the page.
  const codes = new Map((found?.missing ?? []).filter(({ code }) => code !== "asleep").map(one => [one.code, one]));
  if (codes.has("off")) return { words: t.text("workbench.matters.rel-off"), action: act(t.text("workbench.matters.rel-turn-on"), { "data-mt-records": "" }) };
  if (codes.has("unread")) return { words: t.text("workbench.matters.rel-unread"), action: again() };
  const until = codes.get("expired")?.to ?? codes.get("lost")?.to;
  return until !== undefined ? { words: t.text("workbench.matters.rel-gap-until", { day: format.date(until, "date") }), action: "" } : codes.size ? { words: t.text("workbench.matters.rel-gap"), action: "" } : undefined;
}

/** What one matter has to do with the others, for the end of what is in it. */
export const matterKin = (found: RelationsFindResult | undefined, failed: boolean, id: string): string => {
  const note = kinNote(found, failed);
  return renderMatterKin({ rows: (found?.relations ?? []).filter(({ a, b }) => a.item_id === id || b.item_id === id).map(relation => kinRow(relation, id)), ...(note ? { note } : {}) });
};
/** The matter one waits for by the task board, where nobody put it there from here. */
export const boardWait = (found: RelationsFindResult | undefined, id: string): string | undefined => found?.relations.find(({ kind, state, b }) => kind === "order" && state === "fact" && b.item_id === id)?.a.title;

/** A conversation of the Assistant's, the one kind that stops before a change. */
const WORK = "assistant_work";
/** The conversation that stopped for it, to be let go on. */
export const stoppedFor = (relation: Relation): string | undefined => { const by = wantsOf(relation)?.by; return by?.kind === WORK ? by.id : undefined; };
/** Lets a burst of changes end first; what is in the way of the person is said soon enough. */
const SETTLES_MS = 700;
/** Reads them for a page in view, again after anything changed, one read at a time. */
/** What was found with a matter of a project that is not open now: whether it still stands is not known. */
export const asleepWords = (found: RelationsFindResult | undefined): string[] => (found?.missing ?? []).flatMap(({ code, projects = [] }) => code === "asleep" ? projects.map(({ title }) => t.text("workbench.matters.across-asleep", { project: title })) : []);
/** What is in other projects is read again as the person this often while the page is before them, and otherwise only when they press for something (S-mainline-own-line). */
const ACROSS_EVERY_MS = 60_000;
/**
 * `also`: those drawn by their id, wherever they are: they are read whatever else is told between the same two. `others`: the other projects whose matters
 * are on the page as well, so that one of its own is enough; empty without any. `shown`: that page is there: nowhere else is anything told of another project.
 */
export function createRelationReader(host: Pick<MattersHost, "call" | "view">, inView: () => boolean, changed: () => void, also: () => readonly string[] = () => [], others: () => string = () => "", shown: () => boolean = () => false) {
  let found: RelationsFindResult | undefined, failed = false, timer = 0, reading: Promise<void> | undefined, next: Promise<void> | undefined;
  /** Those with a matter of another project as they were last read, of which projects, whether it is time to read them again, and whether the last try failed. */
  let beyond: RelationsFindResult["across"], joined = "", due = true, every = 0, missed = false;
  /** One matter has nothing to do with another, but for the order it still stands in. */
  const several = () => { const { groups, orders } = host.view.read().mainline; return others() !== "" || orders.length > 0 || groups.reduce((sum, group) => sum + group.items.length, 0) > 1; };
  const once = async () => {
    let read: RelationsFindResult | undefined, broke = false;
    const ids = also(), theirs = others(), here = theirs !== "" && shown();
    // The person joined one, or took one out.
    if (theirs !== joined) { joined = theirs; due = true; }
    const across = here && due && !document.hidden, what = (one: RelationsFindResult | undefined) => JSON.stringify([one?.relations, one?.missing, one?.also, one?.free]);
    if (across) { due = false; clearTimeout(every); every = window.setTimeout(() => { due = true; later(); }, ACROSS_EVERY_MS); }
    if (ids.length || several()) try {
      read = await host.call<RelationsFindResult>("/api/mainline/relations/find", { ...(ids.length ? { also: ids } : {}), ...(across ? { across } : {}) });
      if (across) { beyond = read.across; missed = false; }
      // As they were last read, but for a project that was taken out since.
      const still = new Set(theirs.split(" ")), told = beyond?.relations.filter(({ a, b }) => [a, b].every(one => !one.project || still.has(one.project.project_id))) ?? [];
      if (here && beyond) read = { ...read, relations: [...read.relations, ...told], missing: [...read.missing, ...beyond.missing] };
    } catch { broke = true; missed ||= across; }
    const fails = broke || here && missed, same = fails === failed && (broke || what(read) === what(found));
    // What was read before stands until it is known better: a read that failed takes nothing off the page that a press may be on its way to.
    if (!broke) found = read;
    failed = fails;
    if (!same) changed();
  };
  /** Answers once a read that began after it was asked for is through, however much changes meanwhile. */
  const now = (): Promise<void> => {
    clearTimeout(timer); timer = 0;
    if (!reading) return reading = once().finally(() => { reading = undefined; });
    return next ??= reading.then(() => { next = undefined; return now(); });
  };
  const later = (): void => { if (inView() && !document.hidden) timer ||= window.setTimeout(() => { timer = 0; if (inView()) void now(); }, SETTLES_MS); };
  return {
    read: () => ({ found, failed }), now, later,
    /** They pressed for it: other projects are read again as well. */
    fresh(): Promise<void> { due = true; return now(); },
    of: (id: string): Relation | undefined => [...found?.relations ?? [], ...found?.also ?? []].find(relation => relation.relation_id === id),
    /** It was asked before a change, and nothing is in its way any more: the conversation that may go on. */
    free: (id: string): string | undefined => found?.free?.find(one => one.relation_id === id && one.by.kind === WORK)?.by.id,
  };
}
