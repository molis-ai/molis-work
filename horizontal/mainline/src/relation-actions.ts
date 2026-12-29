import { createHash } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineErrors, WORK_ITEM_KIND, type WorkItem } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ObjectTouches, Relation, RelationDecideRequest, RelationDecideResult, RelationsFindRequest, RelationsFindResult, RelationUndoRequest } from "@molis-ai/molis-work-contracts/services/relations";
import { actionErrorKind, resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { calledDone, readMainline, withMainlineStore, type MainlineItemPorts } from "./items.js";
import { dropLink, other, pluginBehind, readLinks, writeLink, type StoredLink } from "./links.js";
import { type BareRelation, pairOf, relationsAmong, type FoundRelation, type RelationConversation } from "./relations.js";

/** One conversation, by what stands for it in a matter, the closest first: the matter it was opened in, or an object a matter may hold. `conversation`: the object it is itself. */
export interface RelationPlaces { readonly session: string; readonly conversation?: ActionSubject; readonly places: readonly { readonly subject?: ActionSubject; readonly item_id?: string }[] }
/** What the Host gives for finding relations. Each is asked for the caller's own project, and only for the person or their Assistant. */
export interface RelationPorts {
  /** What was done to which object since then, from the work records, under their own rules. */
  touches(caller: ActionCallContext, since: string): Promise<ObjectTouches>;
  /**
   * Each of these conversations and then those it works for, the nearest first. `kinds`: the object kinds that are conversations. No plugin is
   * woken for it.
   */
  conversations(caller: ActionCallContext, sessions: readonly string[]): Promise<{ readonly found: ReadonlyMap<string, readonly RelationPlaces[]>; readonly kinds: ReadonlySet<string> }>;
  /** Which of these conversations still have something under way. */
  underWay(caller: ActionCallContext, sessions: readonly string[]): Promise<ReadonlySet<string>>;
  /** Conversations of the project that are queued behind another one. */
  waits(caller: ActionCallContext): Promise<readonly { readonly session: string; readonly after: string }[]>;
}

/** The work line looks as far back. */
const LOOK_BACK_MS = 30 * 24 * 3_600_000;
const keyOf = (subject: ActionSubject): string => JSON.stringify([subject.kind, subject.id]);
const relationId = ({ kind, code, a, b, rests_on }: FoundRelation): string => createHash("sha256").update(JSON.stringify([kind, code, a, b, ...rests_on])).digest("hex").slice(0, 40);

/** `things`: what each matter has in it, a finished one's too. */
interface Matters { readonly items: ReadonlyMap<string, WorkItem>; readonly open: ReadonlySet<string>; readonly things: ReadonlyMap<string, readonly ActionSubject[]>; readonly links: readonly StoredLink[] }
const mattersOf = (caller: ActionCallContext, ports: MainlineItemPorts): Matters => withMainlineStore(ports, caller, store => {
  const { items, groups } = store.read(), open = new Set(groups.flatMap(group => group.items.map(entry => entry.item_id)));
  return { items: new Map(items.map(item => [item.item_id, item])), open, links: readLinks(store.scope),
    things: new Map(items.map(item => [item.item_id, [...store.held(item.item_id), ...(item.source ? [item.source] : [])]])) };
});

/**
 * Whose a conversation is: the nearest that is in a matter says which, so a part with a matter of its own is not counted into another one, nor its
 * matter into the conversation it works for. Above it, one in the same matter is the same work; with no matter anywhere, it is the topmost.
 */
function belongsTo(chain: readonly RelationPlaces[], itemsOf: (at: RelationPlaces) => readonly string[]): { root: string; item_id?: string } {
  let root: string | undefined, item_id: string | undefined;
  for (const at of chain) {
    const items = itemsOf(at);
    if (!items.length) continue;
    // In several matters, it is not known whose.
    if (root !== undefined && (item_id === undefined || items.length !== 1 || items[0] !== item_id)) break;
    root = at.session;
    if (items.length === 1) item_id = items[0];
  }
  return { root: root ?? chain.at(-1)!.session, ...(item_id === undefined ? {} : { item_id }) };
}

/** Every relation that stands now, for one caller's project, with what the person settled left out: an order they made stands for its pair. */
async function standing(caller: ActionCallContext, ports: MainlineItemPorts, relations: RelationPorts, since: string): Promise<{ matters: Matters; found: FoundRelation[]; missing: ObjectTouches["missing"] }> {
  const matters = mattersOf(caller, ports);
  if (matters.open.size < 2) return { matters, found: [], missing: [] };
  const [{ touches, missing }, waits] = await Promise.all([relations.touches(caller, since), relations.waits(caller)]);
  const holders = new Map<string, string[]>(), finished = new Map<string, string[]>(), users = new Map<string, Set<string>>();
  for (const [item_id, held] of matters.things) for (const subject of held) { const by = matters.open.has(item_id) ? holders : finished; by.set(keyOf(subject), [...by.get(keyOf(subject)) ?? [], item_id]); }
  for (const { subject, session } of touches) if (session !== undefined) users.set(keyOf(subject), (users.get(keyOf(subject)) ?? new Set()).add(session));
  // Only a thing that two of them have or used can relate anything: whose conversation the others are is not asked. Once one was changed after an AI
  // was given it, whoever did anything since is: a sub-task may be how that conversation went on.
  const shared = [...users].filter(([key, by]) => by.size + (holders.get(key)?.length ?? 0) > 1), given = new Set<string>();
  let movedAt: string | undefined;
  for (const { subject, did, at } of touches) {
    if (did === "used") given.add(keyOf(subject));
    else if (did === "changed" && given.has(keyOf(subject))) { movedAt = at; break; }
  }
  const later = movedAt === undefined ? [] : touches.flatMap(touch => touch.session !== undefined && touch.at >= movedAt! ? [touch.session] : []);
  const { found: known, kinds } = await relations.conversations(caller, [...new Set([...shared.flatMap(([, by]) => [...by]), ...later, ...waits.flatMap(({ session, after }) => [session, after])])]);
  // A conversation in a matter that is done is still that one's, not its parent's.
  const itemsOf = ({ places }: RelationPlaces): readonly string[] => places.map(({ subject, item_id }) => item_id !== undefined ? [item_id] : subject ? holders.get(keyOf(subject)) ?? finished.get(keyOf(subject)) ?? [] : []).find(items => items.length) ?? [];
  const whose = new Map<string, string>(), of = new Map<string, { item_id?: string; conversation?: ActionSubject; parts: Set<string> }>();
  for (const [session, chain] of known) {
    const { root, item_id } = belongsTo(chain, itemsOf), conversation = chain.find(at => at.session === root)?.conversation;
    const one = of.get(root) ?? { ...(item_id === undefined ? {} : { item_id }), ...(conversation ? { conversation } : {}), parts: new Set<string>() };
    for (const at of chain) { one.parts.add(at.session); if (at.session === root) break; }
    whose.set(session, root); of.set(root, one);
  }
  const rootOf = (session: string): string => whose.get(session) ?? session;
  const done = touches.map(touch => touch.session === undefined ? touch : { ...touch, session: rootOf(touch.session) }), changers = new Map<string, Set<string>>();
  for (const { did, subject, session } of done) if (did === "changed") changers.set(keyOf(subject), (changers.get(keyOf(subject)) ?? new Set()).add(session ?? ""));
  // Whether it is still under way matters only where two of them changed one thing.
  const clashing = new Set([...changers.values()].flatMap(by => by.size > 1 ? [...by] : [])), active = await relations.underWay(caller, [...clashing].flatMap(root => [...of.get(root)?.parts ?? []]));
  const conversations = new Map([...of].map(([root, { parts, ...one }]): [string, RelationConversation] => [root, { ...one, unfinished: [...parts].some(part => active.has(part)) }]));
  const found = relationsAmong({ matters: [...matters.things].flatMap(([item_id, things]) => matters.open.has(item_id) ? [{ item_id, things }] : []), conversations, waits: waits.map(({ session, after }) => ({ session: rootOf(session), after: rootOf(after) })),
    touches: done, ignored: subject => subject.kind === WORK_ITEM_KIND || kinds.has(subject.kind) });
  return { matters, found, missing };
}

/** One of the person's own calls or their Assistant's, never one with a plugin behind it: what the person is doing is not told to a plugin here (S-plugin-context). */
function assertNoPlugin(caller: ActionCallContext): void {
  if (pluginBehind(caller)) throw new ActionError("actions.forbidden", "Relations between work items are not given to plugins", { text_key: "common.error.forbidden" });
}

interface Candidate { readonly relation_id: string; readonly link?: StoredLink; readonly one: BareRelation }

/** What stands now, the most pressing first. An order the person made comes before anything else between the same two, and until the second one is done nothing else is said of them. */
async function candidatesNow(caller: ActionCallContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts) {
  assertNoPlugin(caller);
  const now = ports.now?.() ?? new Date().toISOString(), since = new Date(Date.parse(now) - LOOK_BACK_MS).toISOString();
  const { matters, found, missing } = await standing(caller, ports, relations, since), settled = new Set(matters.links.map(link => link.relation_id));
  const linked = new Set(matters.links.flatMap(({ first, relation }) => first === null ? [] : [relation.a, relation.b])), { done } = await calledDone(caller, client, ports, [...linked].flatMap(id => matters.items.get(id) ?? []));
  const open = (id: string) => matters.open.has(id) && !done.has(id);
  const ordered = matters.links.filter(({ first, relation }) => first !== null && matters.items.has(first) && open(other(relation, first))), pairs = new Set(ordered.map(({ relation }) => pairOf(relation)));
  const candidates: Candidate[] = [...ordered.map(link => ({ relation_id: link.relation_id, link, one: link.relation })),
    ...found.map(one => ({ relation_id: relationId(one), one })).filter(({ relation_id, one }) => !settled.has(relation_id) && !pairs.has(pairOf(one)))];
  return { matters, open, candidates, since, missing };
}

export async function findRelations(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts, request: RelationsFindRequest): Promise<RelationsFindResult> {
  const { matters, open, candidates, since, missing } = await candidatesNow(caller, client, ports, relations), pairs = new Map<string, Candidate[]>();
  if (request.item_id !== undefined && !matters.items.has(request.item_id)) throw mainlineErrors.item_missing("Mainline item not found", { key: "workbench.mainline.error.item-missing" });
  for (const candidate of candidates) {
    const { a, b, subject } = candidate.one;
    if (request.item_id !== undefined && request.item_id !== a && request.item_id !== b || request.subject && (!subject || keyOf(subject) !== keyOf(request.subject))) continue;
    pairs.set(pairOf(candidate.one), [...pairs.get(pairOf(candidate.one)) ?? [], candidate]);
  }
  const names = namesFor(caller, client, matters), told = await Promise.all([...pairs.values()].map(async between => {
    // Of a pair the first that may be told; the names of the others are not read.
    for (const candidate of between) { const relation = await tell(candidate, open, names); if (relation) return [relation]; }
    return [];
  }));
  return { relations: told.flat(), since, missing: [...missing, ...(names.failed() ? [{ code: "unread" as const }] : [])] };
}

type Names = ReturnType<typeof namesFor>;
async function tell({ relation_id, link, one }: Candidate, open: (item: string) => boolean, names: Names): Promise<Relation | undefined> {
  const [a, b] = link && link.first !== one.a ? [one.b, one.a] : [one.a, one.b], [first, second, about] = await Promise.all([names.matter(a), names.matter(b), one.subject && names.of(one.subject)]);
  // An order they made holds without the thing it was made about, and can only be taken back where it is seen.
  if (first === undefined || second === undefined || one.subject && about === undefined && !(link && names.mayOmit(one.subject))) return undefined;
  return { relation_id, kind: link ? "order" : one.kind, a: { item_id: a, title: first }, b: { item_id: b, title: second }, reason: { code: one.code, ...(one.subject && about !== undefined ? { subject: { ...one.subject, title: about } } : {}) },
    evidence: await Promise.all(one.evidence.map(async ({ by, ...said }) => { const title = by && await names.quietly(by); return { ...said, ...(by && title ? { by: { ...by, title } } : {}) }; })),
    found_by: "platform", state: link ? "linked" : one.code === "waits" ? "fact" : "open", ...(link && !open(a) ? { first_done: true as const } : {}) };
}

/** Names as the caller may read them now, each read once and only when it is needed. What the caller cannot read, or the person keeps from AI when a model asks, has none. */
function namesFor(caller: ActionExecutionContext, client: ActionClient, { items }: Matters) {
  const read = new Map<string, Promise<string | undefined>>(), gone = new Set<string>(), aside = new Set<string>();
  let directory: Promise<readonly ActionView[]> | undefined, failed = false;
  const of = (subject: ActionSubject): Promise<string | undefined> => {
    const key = keyOf(subject), before = read.get(key);
    if (before) return before;
    const name = (async () => {
      if (caller.kept_from_ai?.([subject]).length) return undefined;
      try { return (await resolveActionSubject(client, { ...caller, query_only: true }, subject, await (directory ??= Promise.resolve(client.discover(caller))), undefined, "header")).context.title; }
      catch (error) {
        caller.signal?.throwIfAborted();
        // Gone, or not the caller's to read: nothing is said of it. Anything else is a read that failed, and is said to be one.
        const kind = actionErrorKind(error);
        // Only its owner can say that it is gone. That nobody here reads it for the caller may as well be a permission they lack.
        if (kind === "not_found") { if ((error as { code?: string }).code !== "actions.subject_unavailable") gone.add(key); } else if (kind !== "forbidden" && !aside.has(key)) failed = true;
        return undefined;
      }
    })();
    read.set(key, name);
    return name;
  };
  return { of, failed: () => failed,
    /** A name the relation stands without: that it could not be read is not said. */
    quietly: (subject: ActionSubject) => { if (!read.has(keyOf(subject))) aside.add(keyOf(subject)); return of(subject); },
    /** Whether an order may be told without what it is about: that is gone, or the person who made it asks. */
    mayOmit: (subject: ActionSubject) => caller.principal?.kind === "human" || gone.has(keyOf(subject)),
    matter: async (id: string): Promise<string | undefined> => { const item = items.get(id); return item?.source ? await of(item.source) : item?.name; } };
}

/** What the person had chosen to do first, when it is of this matter. */
async function chosenOf(item: string, caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, taskTable: Parameters<typeof readMainline>[4]): Promise<ActionSubject | null> {
  const { mainline: { first }, counts } = await readMainline(caller, client, ports, { counts: true }, taskTable ?? (async () => ({ tasks: [] })));
  if (!first) return null;
  const within = first.kind === WORK_ITEM_KIND ? first.id : [...counts?.subject_items ?? [], ...counts?.task_items ?? []].find(({ subject }) => keyOf(subject) === keyOf(first))?.item_id;
  return within === item ? first : null;
}

export async function decideRelation(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts, request: RelationDecideRequest, taskTable?: Parameters<typeof readMainline>[4]): Promise<RelationDecideResult> {
  const { matters, open, candidates } = await candidatesNow(caller, client, ports, relations), candidate = candidates.find(({ relation_id }) => relation_id === request.relation_id);
  const names = namesFor(caller, client, matters), one = candidate && await tell(candidate, open, names), first = request.choice === "first" ? request.first : null;
  if (!one && names.failed()) throw mainlineErrors.source_unavailable("What the relation is about cannot be read now", { key: "workbench.mainline.error.relation-unread" });
  const orders = (one?.kind === "contention" || one?.state === "linked") && (first === one.a.item_id || first === one.b.item_id);
  // Only what is still for the person to settle, and only an answer it can be given: nothing is asked about two matters that merely share something. An
  // order they made may be turned round, or put away as well: each goes its own way then, and it is not asked again. Taken back, it is.
  if (!candidate || !one || one.state !== "open" && one.state !== "linked" || one.kind === "related" || first === undefined || first !== null && !orders) {
    throw mainlineErrors.relation_changed("The relation no longer stands as it was shown", { key: "workbench.mainline.error.relation-changed" });
  }
  // What they say last holds: a matter they had chosen to do first now waits for the other one.
  const chosen = first === null ? null : await chosenOf(other(candidate.one, first), caller, client, ports, taskTable);
  await caller.beforeEffect();
  const { kind, code, a, b, subject, evidence } = candidate.one;
  withMainlineStore(ports, caller, store => writeLink(store.scope, one.relation_id, { kind, code, a, b, ...(subject ? { subject } : {}), evidence }, first, ports.now?.() ?? new Date().toISOString(), () => store.moved(chosen)));
  return { relation_id: one.relation_id, state: first === null ? "dismissed" : "linked" };
}

export async function undoRelation(caller: ActionExecutionContext, ports: MainlineItemPorts, request: RelationUndoRequest): Promise<RelationUndoRequest> {
  assertNoPlugin(caller);
  await caller.beforeEffect();
  withMainlineStore(ports, caller, store => dropLink(store.scope, request.relation_id, () => store.moved()));
  return { relation_id: request.relation_id };
}
