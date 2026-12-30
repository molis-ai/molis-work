import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ObjectTouch, RelationEvidence, RelationKind, RelationReasonCode } from "@molis-ai/molis-work-contracts/services/relations";

// How open matters bear on each other (122-3, specs/work-mainline/contract-design.md §11), worked out from what was done to which object. Only
// computed: nothing is read or kept here, no plugin is known by name, and no text is looked at.

/** A conversation as far as this needs it: the one open matter it belongs to, and whether it still has something under way. */
export interface RelationConversation { readonly item_id?: string; readonly unfinished: boolean; /** What it is itself, where it has a name of its own. */ readonly conversation?: ActionSubject }
export interface RelationInput {
  /** The person's open matters, each with the things in it: what it holds and the object it is. */
  readonly matters: readonly { readonly item_id: string; readonly things: readonly ActionSubject[] }[];
  /** What was done to which object, oldest first; what a sub-task without a matter of its own did is its conversation's. */
  readonly touches: readonly ObjectTouch[];
  readonly conversations: ReadonlyMap<string, RelationConversation>;
  /** Conversations queued behind another one. */
  readonly waits: readonly { readonly session: string; readonly after: string }[];
  /** What a conversation stopped before changing, for the person to say which goes first. */
  readonly wants?: readonly { readonly session: string; readonly subject: ActionSubject; readonly at: string; /** It has gone on to something else since: what it did before says more of it. */ readonly past?: boolean }[];
  /** An object that says nothing about its matters, such as a conversation itself. */
  readonly ignored: (subject: ActionSubject) => boolean;
}
/** By reference, like everything that is kept of it. */
export type BareEvidence = Omit<RelationEvidence, "by"> & { readonly by?: ActionSubject };
/** One way two matters bear on each other. */
export interface BareRelation {
  readonly kind: RelationKind; readonly code: RelationReasonCode; readonly a: string; readonly b: string;
  readonly subject?: ActionSubject; readonly evidence: readonly BareEvidence[];
  /** The person had this thing go into that matter as well, where it was not before. */
  readonly joined?: { readonly item_id: string; readonly subject: ActionSubject };
  /** The other projects it is about, where it is of the personal space: told to the person alone, and gone with them. */
  readonly projects?: readonly string[];
}
/** What goes together by habit. Never kept. `now`: the first thing was changed then, and this time the second one was not. */
export interface BareHabit { readonly days: number; readonly things: readonly [BareHabitThing, BareHabitThing]; readonly now?: string }
/**
 * `times`: null where it was not, that time. `surface` and `version`: where the records say it was opened, and the version they saw last; what its owner
 * says now is held against them before anything is told.
 */
export interface BareHabitThing { readonly item_id: string; readonly subject: ActionSubject; readonly surface?: string; readonly version?: string; readonly times: readonly (string | null)[] }
/** `rests_on` is what it stands on: with the same, it is the same relation. `at`: when it came to be. */
export interface FoundRelation extends BareRelation { readonly rests_on: readonly string[]; readonly at: string; readonly habit?: BareHabit }

const keyOf = (subject: ActionSubject): string => JSON.stringify([subject.kind, subject.id]);
export const pairOf = (one: { readonly a: string; readonly b: string }): string => JSON.stringify([one.a, one.b].sort());

/** What made a difference to a thing, or was made with it. */
type Use = ObjectTouch & { readonly did: "changed" | "used" };
const isUse = (touch: ObjectTouch): touch is Use => touch.did !== "other";
/** What was done to one thing: by which matter's conversation, or by the person. */
interface Thing { readonly subject: ActionSubject; readonly key: string; readonly holders: readonly string[]; readonly touches: readonly Use[] }

/**
 * Every relation there is, the most pressing first: a wait, both changing one thing, a change under what the other made, both using one thing.
 * A pair may be found more than once; whoever shows it takes the first it may show.
 */
export function relationsAmong(input: RelationInput): FoundRelation[] {
  const open = new Set(input.matters.map(matter => matter.item_id)), things = thingsOf(input);
  const matterOf = (session: string | undefined): string | undefined => { const item = session === undefined ? undefined : input.conversations.get(session)?.item_id; return item !== undefined && open.has(item) ? item : undefined; };
  const waits = input.waits.flatMap(({ session, after }): FoundRelation[] => {
    const a = matterOf(after), b = matterOf(session);
    return a === undefined || b === undefined || a === b ? [] : [{ kind: "order", code: "waits", a, b, evidence: [{ who: "conversation", item_id: b, did: "waits" }], rests_on: [after, session], at: "" }];
  });
  const bySession = new Map<string, ObjectTouch[]>();
  for (const touch of input.touches) if (touch.session !== undefined) { const its = bySession.get(touch.session); if (its) its.push(touch); else bySession.set(touch.session, [touch]); }
  const latestFirst = (found: FoundRelation[]) => found.sort((one, other) => one.at < other.at ? 1 : one.at > other.at ? -1 : 0);
  return [...waits, ...latestFirst(things.flatMap(thing => bothChange(input, thing, matterOf, bySession))), ...latestFirst(things.flatMap(thing => basisChanged(input, thing, matterOf, bySession))),
    ...latestFirst(things.flatMap(thing => bothUse(input, thing, matterOf)))];
}

function thingsOf({ matters, touches, ignored }: RelationInput): Thing[] {
  const things = new Map<string, { subject: ActionSubject; holders: string[]; touches: Use[] }>();
  const thing = (subject: ActionSubject) => { const key = keyOf(subject); let found = things.get(key); if (!found) things.set(key, found = { subject: { kind: subject.kind, id: subject.id }, holders: [], touches: [] }); return found; };
  for (const { item_id, things: held } of matters) for (const subject of held) if (!ignored(subject)) { const { holders } = thing(subject); if (!holders.includes(item_id)) holders.push(item_id); }
  for (const touch of touches) if (isUse(touch) && !ignored(touch.subject)) thing(touch.subject).touches.push(touch);
  return [...things].map(([key, found]) => ({ key, ...found }));
}

const lastOf = <T>(all: readonly T[], is: (one: T) => boolean): T | undefined => { for (let at = all.length - 1; at >= 0; at -= 1) if (is(all[at]!)) return all[at]; return undefined; };
type MatterOf = (session: string | undefined) => string | undefined;
/** What each conversation did, oldest first. */
type BySession = ReadonlyMap<string, readonly ObjectTouch[]>;
/** The matter a change belongs to: its conversation's, or for the person's own the only one the thing is in. In several, it is not known whose. */
const changedFor = (touch: ObjectTouch, thing: Thing, matterOf: MatterOf) => touch.session === undefined ? thing.holders.length === 1 ? thing.holders[0] : undefined : matterOf(touch.session);
const said = ({ conversations }: Pick<RelationInput, "conversations">, { session, did, at }: Pick<Use, "session" | "at"> & { readonly did: Use["did"] | "wants" }, item_id: string): BareEvidence => {
  const by = session === undefined ? undefined : conversations.get(session)?.conversation;
  return { who: session === undefined ? "person" : "conversation", item_id, did, at, ...(by ? { by } : {}) };
};

/**
 * Two conversations with something under way changed it, each for its own matter; or one did, and the person changed it for another matter since it had
 * begun on something, or another one stopped before it would have.
 */
function bothChange(input: RelationInput, thing: Thing, matterOf: MatterOf, bySession: BySession): FoundRelation[] {
  const { conversations } = input;
  /** `changed`: it did, whether or not it wants to again. */
  const last = new Map<string, { item: string; changed: boolean; touch: Pick<Use, "session" | "at"> & { did: Use["did"] | "wants" } }>();
  for (const touch of thing.touches) {
    const item = touch.did === "changed" ? changedFor(touch, thing, matterOf) : undefined;
    if (item !== undefined && (touch.session === undefined || conversations.get(touch.session)!.unfinished)) last.set(touch.session ?? "", { item, changed: true, touch });
  }
  for (const { session, subject, at, past } of input.wants ?? []) {
    const before = last.get(session), item = keyOf(subject) === thing.key && (!before || !past && before.touch.at < at) ? matterOf(session) : undefined;
    if (item !== undefined) last.set(session, { item, changed: before?.changed ?? false, touch: { session, at, did: "wants" } });
  }
  const actors = [...last].sort(([one], [other]) => one < other ? -1 : 1), found: FoundRelation[] = [];
  for (const [at, [first, one]] of actors.entries()) for (const [second, other] of actors.slice(at + 1)) {
    if (one.item === other.item || !one.changed && !other.changed) continue;
    // The person sorts first (""): what they changed before the conversation first had or made anything is what it began from, or will.
    const begins = first === "" ? bySession.get(second)?.find(touch => touch.did !== "other")?.at : "";
    if (begins === undefined || one.touch.at < begins) continue;
    const [a, b] = one.item < other.item ? [one, other] : [other, one];
    found.push({ kind: "contention", code: "both_change", a: a.item, b: b.item, subject: thing.subject, evidence: [a, b].map(({ item, touch }) => said(input, touch, item)).sort(byTime),
      rests_on: [thing.key, first, second], at: one.touch.at > other.touch.at ? one.touch.at : other.touch.at });
  }
  return found;
}

/**
 * A conversation was given it, made something, and nothing was done since for that matter; then it was changed for another matter. Whether the conversation has
 * looked at it again by itself is not on record, so once it goes on at all after the change it is taken to have seen it.
 */
function basisChanged(input: RelationInput, thing: Thing, matterOf: MatterOf, bySession: BySession): FoundRelation[] {
  const given = new Map<string, Use>();
  for (const touch of thing.touches) if (touch.did === "used" && touch.session !== undefined) given.set(touch.session, touch);
  return [...given].flatMap(([session, basis]): FoundRelation[] => {
    const b = matterOf(session), change = lastOf(thing.touches, touch => touch.did === "changed" && touch.session !== session && touch.at > basis.at);
    const a = change && changedFor(change, thing, matterOf);
    if (b === undefined || !change || a === undefined || a === b || change.version !== undefined && change.version === basis.version) return [];
    const own = bySession.get(session)!.filter(touch => touch.at >= basis.at), made = own.some(touch => touch.did === "changed" && keyOf(touch.subject) !== thing.key);
    // Another conversation of the same matter that had it since has seen it too.
    if (!made || own.some(touch => touch.at > change.at) || thing.touches.some(touch => touch.at > change.at && matterOf(touch.session) === b)) return [];
    return [{ kind: "affected", code: "basis_changed", a, b, subject: thing.subject, evidence: [said(input, basis, b), said(input, change, a)], rests_on: [thing.key, session, change.version ?? change.at], at: change.at }];
  });
}

/** Both have it in them, or have a conversation that used or changed it. */
function bothUse(input: RelationInput, thing: Thing, matterOf: MatterOf): FoundRelation[] {
  const users = new Map<string, BareEvidence>(thing.holders.map(item_id => [item_id, { who: "matter", item_id, did: "holds" }]));
  for (const touch of thing.touches) { const item = matterOf(touch.session); if (item !== undefined) users.set(item, said(input, touch, item)); }
  const items = [...users.keys()].sort(), latest = thing.touches.at(-1)?.at ?? "";
  return items.flatMap((a, at) => items.slice(at + 1).map((b): FoundRelation => ({ kind: "related", code: "both_use", a, b, subject: thing.subject, evidence: [users.get(a)!, users.get(b)!], rests_on: [thing.key], at: latest })));
}

const byTime = (one: BareEvidence, other: BareEvidence): number => (one.at ?? "") < (other.at ?? "") ? -1 : (one.at ?? "") > (other.at ?? "") ? 1 : 0;
