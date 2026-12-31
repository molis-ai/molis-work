import { actionSubjectKey as keyOf, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ObjectTouch, ObjectTouches, ObjectView } from "@molis-ai/molis-work-contracts/services/relations";
import { localDate } from "@molis-ai/molis-work-plugin-sdk";
import type { BareHabitThing, FoundRelation } from "./relations.js";

// What goes together by habit though it is in two matters (122-3 ⑦, specs/work-mainline/contract-design.md §15 and §16): opened by the person in one
// sitting, or changed one after the other. Only computed: nothing is read or kept here. What is not sure is not said, since everything it says takes
// their attention.

/** This close together, two things were used in one sitting, and changes of one thing are one time it was changed. */
const WITHIN_MS = 30 * 60_000;
/** Passing by a tab on the way to another one is no use of it. */
const STAYS_SECONDS = 10;
const ON_DAYS = 3, SHOWN_DAYS = 3;

/** How many times before are looked at, in how many of them the other one went along, on how many days, and how likely chance alone may bring that about. */
const HABIT = { times: 5, along: 4, days: ON_DAYS, chance: .01 };
/** What there has to be of it in the last days for it to be worth looking further back. */
const TRACE: typeof HABIT = { times: 1, along: 1, days: 1, chance: Infinity };
/** For how long it is worth saying that this time it did not. */
const FRESH_MS = 3 * 24 * 3_600_000;
/** A command over more things than this puts things in order: it says nothing of which belong together. */
const AT_ONCE = 20;

/** `itself`: the object the matter is. It is no thing in it, and does not go into another one. */
export interface HabitMatter { readonly item_id: string; readonly things: readonly ActionSubject[]; readonly itself?: ActionSubject | undefined }
interface Used { readonly item_id: string; readonly subject: ActionSubject; readonly surface: string; /** The minutes it was before them, the earliest first. */ readonly minutes: readonly Minute[] }
/** `day`: the one on which that sitting began. Past midnight it is still the same evening. */
interface Minute { readonly at: number; readonly day: string }

/** Subjects held by a single active matter, counting distinct matters per subject (consistent with `relations.ts`). */
function soleHolders(matters: readonly HabitMatter[]): Map<string, string> {
  const by = new Map<string, Set<string>>();
  for (const { item_id, things } of matters) for (const subject of things) {
    const key = keyOf(subject), owners = by.get(key);
    if (owners) owners.add(item_id); else by.set(key, new Set([item_id]));
  }
  return new Map([...by].flatMap(([key, owners]) => owners.size === 1 ? [[key, [...owners][0]!]] : []));
}
function minutesOf(views: readonly ObjectView[]): Minute[] {
  const stays: { readonly minutes: number[]; seconds: number }[] = [];
  for (const { at, seconds } of views) {
    const minute = Date.parse(at), last = stays.at(-1);
    if (last && minute - last.minutes.at(-1)! <= WITHIN_MS) { last.minutes.push(minute); last.seconds += seconds; } else stays.push({ minutes: [minute], seconds });
  }
  return stays.flatMap(({ minutes, seconds }) => { const day = localDate(new Date(minutes[0]!)); return seconds >= STAYS_SECONDS ? minutes.map(at => ({ at, day })) : []; });
}
const daysOf = (minutes: readonly Minute[]): Set<string> => new Set(minutes.map(({ day }) => day));

/**
 * Two things, each in one open matter and not both in one, that the person had before them within half an hour on three days or more. On at least half
 * of the days they had either: what is open every day goes with everything, and says nothing. `views`: oldest first. `ignored`: what says nothing of
 * its matter, such as a conversation. The strongest first; of two matters, the one that is first in `matters` comes first.
 */
export function openedTogether(matters: readonly HabitMatter[], views: readonly ObjectView[], ignored: (subject: ActionSubject) => boolean): FoundRelation[] {
  const byId = new Map<string, Map<string, ObjectView[]>>();
  for (const view of views) {
    const surfaces = byId.get(view.id) ?? new Map<string, ObjectView[]>(), seen = surfaces.get(view.surface);
    if (seen) seen.push(view); else surfaces.set(view.surface, [view]);
    byId.set(view.id, surfaces);
  }
  const sole = soleHolders(matters), seen = new Set<string>();
  // The records say on which page of which plugin it stood, not what kind of object it is: whoever tells of it asks its owner whether that is where it opens.
  const used = matters.flatMap(({ item_id, things, itself }) => things.filter(subject => {
    const key = keyOf(subject);
    if (sole.get(key) !== item_id || seen.has(key) || ignored(subject) || Boolean(itself && keyOf(itself) === key)) return false;
    seen.add(key);
    return true;
  }).flatMap(subject =>
    [...byId.get(subject.id) ?? []].flatMap(([surface, views]): Used[] => { const minutes = minutesOf(views); return daysOf(minutes).size >= ON_DAYS ? [{ item_id, subject: { kind: subject.kind, id: subject.id }, surface, minutes }] : []; })));
  return used.flatMap((one, at) => used.slice(at + 1).flatMap(other => one.item_id === other.item_id ? [] : pairOf(one, other)))
    .sort((one, other) => other.habit!.days - one.habit!.days || (one.at < other.at ? 1 : -1));
}

function pairOf(a: Used, b: Used): FoundRelation[] {
  // Of each day, when the two came closest.
  const together = new Map<string, readonly [number, number]>();
  let near = 0;
  for (const { at, day } of a.minutes) {
    while (near + 1 < b.minutes.length && Math.abs(b.minutes[near + 1]!.at - at) <= Math.abs(b.minutes[near]!.at - at)) near += 1;
    const other = b.minutes[near]!.at, best = together.get(day), apart = Math.abs(other - at);
    if (apart <= WITHIN_MS && (!best || apart < Math.abs(best[1] - best[0]))) together.set(day, [at, other]);
  }
  if (together.size < ON_DAYS || together.size * 2 < new Set([...daysOf(a.minutes), ...daysOf(b.minutes)]).size) return [];
  const latest = [...together.values()].slice(-SHOWN_DAYS);
  const thing = ({ item_id, subject, surface }: Used, side: 0 | 1): BareHabitThing => ({ item_id, subject, surface, times: latest.map(minutes => new Date(minutes[side]).toISOString()) });
  const things = [thing(a, 0), thing(b, 1)] as const;
  return [{ kind: "together", code: "opened_together", a: a.item_id, b: b.item_id, evidence: [], rests_on: [keyOf(a.subject), keyOf(b.subject)].sort(), at: things[0].times.at(-1)!, habit: { days: together.size, things } }];
}

const dates = (times: readonly number[]): number => new Set(times.map(at => localDate(new Date(at)))).size;
interface Time { readonly from: number; to: number }
/** Whether there may be one, by what was done lately alone: a thing went along at least once, and was left behind now. Only then is there any reason to look far back. */
export const mayGoAlong = (matters: readonly HabitMatter[], recent: readonly ObjectTouch[], now: string, ignored: (subject: ActionSubject) => boolean): boolean => goesAlong(matters, { touches: recent, missing: [] }, recent, now, ignored, TRACE).length > 0;
/** The times a thing was changed. `changes`: the earliest first. */
function timesOf(changes: readonly number[]): Time[] {
  const times: Time[] = [];
  for (const at of changes) { const last = times.at(-1); if (last && at - last.to <= WITHIN_MS) last.to = at; else times.push({ from: at, to: at }); }
  return times;
}
/** How likely `least` or more of them come about, each by its own chance. */
function atLeast(least: number, chances: readonly number[]): number {
  let ways = [1];
  for (const chance of chances) ways = [...ways, 0].map((none, count) => none * (1 - chance) + (count ? ways[count - 1]! * chance : 0));
  return ways.slice(least).reduce((sum, way) => sum + way, 0);
}

/**
 * Of two things in two matters, the one that nearly always was changed when the other was, and this time was not: in four of the last five times, on three
 * days, and not because it is changed all the time anyway. It is said once half an hour has passed, for three days, and only as long as nothing at all was
 * done to it since half an hour before: a change may be on record without its version, and this time the other one may have come first. A time that a part of the records is missing of is not counted, neither way.
 * `touches`: the changes, as far back as there are; `recent`: all that was done lately. Oldest first.
 */
export function goesAlong(matters: readonly HabitMatter[], { touches, missing }: ObjectTouches, recent: readonly ObjectTouch[], now: string, ignored: (subject: ActionSubject) => boolean, least = HABIT): FoundRelation[] {
  const atOnce = new Map<string, number>(), callOf = ({ at, session }: ObjectTouch): string => JSON.stringify([at, session]);
  const changed = touches.filter(({ did }) => did === "changed");
  for (const touch of changed) atOnce.set(callOf(touch), (atOnce.get(callOf(touch)) ?? 0) + 1);
  const changes = new Map<string, number[]>(), latest = new Map<string, string>(), versions = new Map<string, string>();
  /** The half hours in which anything was changed, each from its first change on and not by the clock: the same habit counts the same at five to and at five past. */
  const halfHourOf = new Map<number, number>();
  let halfHours = 0, began = -Infinity;
  for (const { did, subject, at } of recent) if (did !== "used") latest.set(keyOf(subject), at);
  for (const touch of changed) {
    const key = keyOf(touch.subject), at = Date.parse(touch.at);
    if (touch.version !== undefined) versions.set(key, touch.version);
    if (atOnce.get(callOf(touch))! > AT_ONCE) continue;
    const own = changes.get(key); if (own) own.push(at); else changes.set(key, [at]);
    if (at - began >= WITHIN_MS) { began = at; halfHours += 1; }
    halfHourOf.set(at, halfHours);
  }
  const gaps = missing.map(({ from, to }) => ({ from: from === undefined ? -Infinity : Date.parse(from), to: to === undefined ? Infinity : Date.parse(to) })), whole = ({ from, to }: Time): boolean => gaps.every(gap => gap.to < from || gap.from > to + WITHIN_MS);
  const sole = soleHolders(matters), seen = new Set<string>(), today = Date.parse(now);
  const time = (at: number | undefined): string | null => at === undefined ? null : new Date(at).toISOString();
  const things = matters.flatMap(({ item_id, things }) => things.flatMap(subject => {
    const key = keyOf(subject);
    if (sole.get(key) !== item_id || seen.has(key) || ignored(subject) || !changes.has(key)) return [];
    seen.add(key);
    return [{ item_id, subject: { kind: subject.kind, id: subject.id }, key }];
  }));
  return things.flatMap(first => {
    const times = timesOf(changes.get(first.key)!), last = times.at(-1)!, before = times.slice(0, -1).filter(whole).slice(-HABIT.times);
    if (before.length < least.times || today - last.to < WITHIN_MS || today - last.to > FRESH_MS || !gaps.every(gap => gap.to < last.from)) return [];
    const since = time(last.from - WITHIN_MS)!;
    return things.flatMap((then): FoundRelation[] => {
      if (then.item_id === first.item_id || (latest.get(then.key) ?? "") >= since) return [];
      const own = changes.get(then.key)!, along = before.map(time => own.find(at => at >= time.from && at <= time.to + WITHIN_MS)), went = along.filter(at => at !== undefined);
      if (went.length < least.along || dates(went) < least.days) return [];
      // In how many of those half hours it was changed, for as many of them as each of the times took with the one after it.
      const share = new Set(own.map(at => halfHourOf.get(at))).size / halfHours, chances = before.map(({ from, to }) => 1 - (1 - share) ** (1 + (to - from) / WITHIN_MS));
      if (atLeast(went.length, chances) >= least.chance) return [];
      const version = versions.get(then.key);
      return [{ kind: "affected", code: "goes_along", a: first.item_id, b: then.item_id, evidence: [], rests_on: [first.key, then.key, time(last.from)!], at: time(last.to)!,
        habit: { days: dates(went), now: time(last.to)!, things: [{ item_id: first.item_id, subject: first.subject, times: before.map(({ from }) => time(from)) }, { item_id: then.item_id, subject: then.subject, ...(version === undefined ? {} : { version }), times: along.map(time) }] } }];
    });
  }).sort((one, other) => one.at < other.at ? 1 : -1);
}
