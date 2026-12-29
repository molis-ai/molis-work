import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ObjectView } from "@molis-ai/molis-work-contracts/services/relations";
import { localDate } from "@molis-ai/molis-work-plugin-sdk";
import type { BareHabitThing, FoundRelation } from "./relations.js";

// What the person uses together though it is in two matters (122-3 ⑦, specs/work-mainline/contract-design.md §15), worked out from when each thing
// was before them. Only computed: nothing is read or kept here. What is not sure is not said, since everything it says takes their attention.

/** This close together, two things were used in one sitting. */
const WITHIN_MS = 30 * 60_000;
/** Passing by a tab on the way to another one is no use of it. */
const STAYS_SECONDS = 10;
const ON_DAYS = 3, SHOWN_DAYS = 3;

/** `itself`: the object the matter is. It is no thing in it, and does not go into another one. */
export interface HabitMatter { readonly item_id: string; readonly things: readonly ActionSubject[]; readonly itself?: ActionSubject | undefined }
interface Used { readonly item_id: string; readonly subject: ActionSubject; readonly surface: string; /** The minutes it was before them, the earliest first. */ readonly minutes: readonly Minute[] }
/** `day`: the one on which that sitting began. Past midnight it is still the same evening. */
interface Minute { readonly at: number; readonly day: string }

const keyOf = ({ kind, id }: ActionSubject): string => JSON.stringify([kind, id]);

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
 * its matter, such as a conversation. The strongest first.
 */
export function openedTogether(matters: readonly HabitMatter[], views: readonly ObjectView[], ignored: (subject: ActionSubject) => boolean): FoundRelation[] {
  const byId = new Map<string, Map<string, ObjectView[]>>();
  for (const view of views) {
    const surfaces = byId.get(view.id) ?? new Map<string, ObjectView[]>(), seen = surfaces.get(view.surface);
    if (seen) seen.push(view); else surfaces.set(view.surface, [view]);
    byId.set(view.id, surfaces);
  }
  const holders = new Map<string, number>();
  for (const { things } of matters) for (const subject of things) holders.set(keyOf(subject), (holders.get(keyOf(subject)) ?? 0) + 1);
  // The records say on which page of which plugin it stood, not what kind of object it is: whoever tells of it asks its owner whether that is where it opens.
  const used = matters.flatMap(({ item_id, things, itself }) => things.filter(subject => holders.get(keyOf(subject)) === 1 && !ignored(subject) && !(itself && keyOf(itself) === keyOf(subject))).flatMap(subject =>
    [...byId.get(subject.id) ?? []].flatMap(([surface, seen]): Used[] => { const minutes = minutesOf(seen); return daysOf(minutes).size >= ON_DAYS ? [{ item_id, subject: { kind: subject.kind, id: subject.id }, surface, minutes }] : []; })));
  return used.flatMap((one, at) => used.slice(at + 1).flatMap(other => one.item_id === other.item_id ? [] : pairOf(one.item_id < other.item_id ? one : other, one.item_id < other.item_id ? other : one)))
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
