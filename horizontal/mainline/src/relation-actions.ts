import { createHash } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineErrors, WORK_ITEM_KIND, type WorkItem } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ObjectTouches, Relation, RelationDecideRequest, RelationDecideResult, RelationsFindRequest, RelationsFindResult, RelationUndoRequest } from "@molis-ai/molis-work-contracts/services/relations";
import { readable, withMainlineStore, type MainlineItemPorts } from "./items.js";
import { dropLink, other, readLinks, writeLink, type StoredLink } from "./links.js";
import { type BareRelation, pairOf, relationsAmong, type FoundRelation, type RelationConversation } from "./relations.js";

/** What the Host gives for finding relations. Each is asked for the caller's own project, and only for the person or their Assistant. */
export interface RelationPorts {
  /** What was done to which object since then, from the work records, under their own rules. */
  touches(caller: ActionCallContext, since: string): Promise<ObjectTouches>;
  /**
   * Of these conversations: what stands for each in a matter, itself first and then those it works for (`item_id` where it was opened in one), and
   * whether something of it is still under way. `kinds`: the object kinds that are conversations. No plugin is woken for it.
   */
  conversations(caller: ActionCallContext, sessions: readonly string[]): Promise<{ readonly found: ReadonlyMap<string, { readonly places: readonly { readonly subject?: ActionSubject; readonly item_id?: string }[]; readonly unfinished: boolean }>; readonly kinds: ReadonlySet<string> }>;
  /** Conversations of the project that are queued behind another one. */
  waits(caller: ActionCallContext): Promise<readonly { readonly session: string; readonly after: string }[]>;
}

/** The work line looks as far back. */
const LOOK_BACK_MS = 30 * 24 * 3_600_000;
const keyOf = (subject: ActionSubject): string => JSON.stringify([subject.kind, subject.id]);
const relationId = ({ kind, code, a, b, rests_on }: FoundRelation): string => createHash("sha256").update(JSON.stringify([kind, code, a, b, ...rests_on])).digest("hex").slice(0, 40);

interface Matters { readonly items: ReadonlyMap<string, WorkItem>; readonly open: ReadonlySet<string>; readonly things: ReadonlyMap<string, readonly ActionSubject[]>; readonly links: readonly StoredLink[] }
const mattersOf = (caller: ActionCallContext, ports: MainlineItemPorts): Matters => withMainlineStore(ports, caller, store => {
  const { items, groups } = store.read(), open = new Set(groups.flatMap(group => group.items.map(entry => entry.item_id)));
  return { items: new Map(items.map(item => [item.item_id, item])), open, links: readLinks(store.scope),
    things: new Map(items.filter(item => open.has(item.item_id)).map(item => [item.item_id, [...store.held(item.item_id), ...(item.source ? [item.source] : [])]])) };
});

/** Every relation that stands now, for one caller's project, with what the person settled left out: an order they made stands for its pair. */
async function standing(caller: ActionCallContext, ports: MainlineItemPorts, relations: RelationPorts, since: string): Promise<{ matters: Matters; found: FoundRelation[]; missing: ObjectTouches["missing"] }> {
  const matters = mattersOf(caller, ports);
  if (matters.open.size < 2) return { matters, found: [], missing: [] };
  const [{ touches, missing }, waits] = await Promise.all([relations.touches(caller, since), relations.waits(caller)]);
  const holders = new Map<string, string[]>(), users = new Map<string, Set<string>>();
  for (const [item_id, held] of matters.things) for (const subject of held) holders.set(keyOf(subject), [...holders.get(keyOf(subject)) ?? [], item_id]);
  for (const { subject, session } of touches) if (session !== undefined) users.set(keyOf(subject), (users.get(keyOf(subject)) ?? new Set()).add(session));
  // Only a thing that two of them have or used can relate anything: whose conversation the others are is not asked.
  const shared = [...users].filter(([key, by]) => by.size + (holders.get(key)?.length ?? 0) > 1).flatMap(([, by]) => [...by]);
  const { found: known, kinds } = await relations.conversations(caller, [...new Set([...shared, ...waits.flatMap(({ session, after }) => [session, after])])]);
  /** The matter it was opened in, else the only open one that has it; of one that works for another, that one's. In several, it is not known whose. */
  const conversations = new Map([...known].map(([session, { places, unfinished }]): [string, RelationConversation] => {
    const at = places.map(({ subject, item_id }) => item_id !== undefined ? [item_id] : subject ? holders.get(keyOf(subject)) ?? [] : []).find(items => items.length);
    return [session, { unfinished, ...(at?.length === 1 ? { item_id: at[0]! } : {}) }];
  }));
  const found = relationsAmong({ matters: [...matters.things].map(([item_id, things]) => ({ item_id, things })), touches, conversations, waits, ignored: subject => subject.kind === WORK_ITEM_KIND || kinds.has(subject.kind) });
  return { matters, found, missing };
}

/** One of the person's own calls or their Assistant's, never one with a plugin behind it: what the person is doing is not told to a plugin here (S-plugin-context). */
function assertNoPlugin(caller: ActionCallContext): void {
  if (caller.principal?.kind === "plugin" || caller.host_plugin || caller.delegated_by !== undefined || caller.enclosing_plugins?.length || caller.answers_plugins?.length) {
    throw new ActionError("actions.forbidden", "Relations between work items are not given to plugins", { text_key: "common.error.forbidden" });
  }
}

export async function findRelations(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts, request: RelationsFindRequest): Promise<RelationsFindResult> {
  assertNoPlugin(caller);
  const now = ports.now?.() ?? new Date().toISOString(), since = new Date(Date.parse(now) - LOOK_BACK_MS).toISOString();
  const { matters, found, missing } = await standing(caller, ports, relations, since);
  if (request.item_id !== undefined && !matters.items.has(request.item_id)) throw mainlineErrors.item_missing("Mainline item not found", { key: "workbench.mainline.error.item-missing" });
  const settled = new Set(matters.links.map(link => link.relation_id)), asked = (one: BareRelation) =>
    (request.item_id === undefined || one.a === request.item_id || one.b === request.item_id) && (!request.subject || one.subject !== undefined && keyOf(one.subject) === keyOf(request.subject));
  // An order the person made comes before anything found between the same two; it stands until the second one is done.
  const candidates = [...matters.links.filter(({ first, relation }) => first !== null && matters.items.has(first) && matters.open.has(other(relation, first))).map(link => ({ link, one: link.relation as BareRelation, id: link.relation_id })),
    ...found.map(one => ({ link: undefined, one: one as BareRelation, id: relationId(one) })).filter(({ id }) => !settled.has(id))].filter(({ one }) => asked(one));
  const titles = await titlesOf(caller, client, matters, candidates.map(({ one }) => one)), shown = new Map<string, Relation>();
  for (const { link, one, id } of candidates) {
    const [a, b] = link && link.first !== one.a ? [one.b, one.a] : [one.a, one.b], first = titles.matter(a), second = titles.matter(b), about = one.subject && titles.of(one.subject);
    if (shown.has(pairOf(one)) || first === undefined || second === undefined || one.subject && about === undefined) continue;
    shown.set(pairOf(one), { relation_id: id, kind: link ? "order" : one.kind, a: { item_id: a, title: first }, b: { item_id: b, title: second },
      reason: { code: one.code, ...(one.subject ? { subject: { ...one.subject, title: about! } } : {}) }, evidence: [...one.evidence], found_by: "platform",
      state: link ? "linked" : one.code === "waits" ? "fact" : "open", ...(link && !matters.open.has(a) ? { first_done: true as const } : {}) });
  }
  return { relations: [...shown.values()], since, missing: [...missing] };
}

/** Names as the caller may read them now. What it cannot read, or the person keeps from AI when a model asks, has none, and no relation about it is told. */
async function titlesOf(caller: ActionExecutionContext, client: ActionClient, { items }: Matters, found: readonly BareRelation[]) {
  const wanted = new Map<string, ActionSubject>(), want = (subject: ActionSubject | undefined) => { if (subject) wanted.set(keyOf(subject), subject); };
  for (const { a, b, subject } of found) { want(subject); want(items.get(a)?.source); want(items.get(b)?.source); }
  const kept = new Set((wanted.size ? caller.kept_from_ai?.([...wanted.values()]) ?? [] : []).map(keyOf)), titles = new Map<string, string>();
  const directory = wanted.size > kept.size ? await client.discover(caller) : [];
  await Promise.all([...wanted].filter(([key]) => !kept.has(key)).map(async ([key, subject]) => {
    const read = await readable(caller, client, subject, directory).catch(() => undefined);
    if (read) titles.set(key, read.title);
  }));
  const of = (subject: ActionSubject): string | undefined => titles.get(keyOf(subject));
  return { of, matter: (id: string): string | undefined => { const item = items.get(id); return item?.source ? of(item.source) : item?.name; } };
}

export async function decideRelation(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts, request: RelationDecideRequest): Promise<RelationDecideResult> {
  const { relations: told } = await findRelations(caller, client, ports, relations, {}), one = told.find(relation => relation.relation_id === request.relation_id);
  const first = request.choice === "first" ? request.first : null, orders = one?.kind === "contention" && (first === one.a.item_id || first === one.b.item_id);
  // Only what is still for the person to settle, and only an answer it can be given: nothing is asked about two matters that merely share something.
  if (!one || one.state !== "open" || one.kind === "related" || first === undefined || first !== null && !orders) {
    throw mainlineErrors.relation_changed("The relation no longer stands as it was shown", { key: "workbench.mainline.error.relation-changed" });
  }
  await caller.beforeEffect();
  const { kind, reason: { code, subject }, evidence, a, b } = one;
  withMainlineStore(ports, caller, store => writeLink(store.scope, one.relation_id, { kind, code, a: a.item_id, b: b.item_id, ...(subject ? { subject: { kind: subject.kind, id: subject.id } } : {}), evidence }, first,
    ports.now?.() ?? new Date().toISOString(), () => store.moved()));
  return { relation_id: one.relation_id, state: first === null ? "dismissed" : "linked" };
}

export async function undoRelation(caller: ActionExecutionContext, ports: MainlineItemPorts, request: RelationUndoRequest): Promise<RelationUndoRequest> {
  assertNoPlugin(caller);
  await caller.beforeEffect();
  withMainlineStore(ports, caller, store => dropLink(store.scope, request.relation_id, () => store.moved()));
  return { relation_id: request.relation_id };
}
