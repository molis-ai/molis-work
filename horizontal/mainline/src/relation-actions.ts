import { ActionError, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionSubject, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineErrors, WORK_ITEM_KIND, type WorkItem } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ObjectTouches, Relation, RelationDecideRequest, RelationDecideResult, RelationPart, RelationsFindRequest, RelationsFindResult, RelationSuggestRequest, RelationSuggestResult, RelationUndoRequest, RelationWithdrawRequest } from "@molis-ai/molis-work-contracts/services/relations";
import { actionErrorKind, resolveActionSubject, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { calledDone, readMainline, withMainlineStore, type MainlineItemPorts } from "./items.js";
import { dropLink, other, pluginBehind, readLinks, writeLink, type StoredLink } from "./links.js";
import { type Intent, keepIntent, type KeptIntent, readIntents } from "./intents.js";
import { type BareRelation, pairOf, relationsAmong, type FoundRelation, type RelationConversation } from "./relations.js";
import { dropSuggestion, type KeptSuggestion, type NewSuggestion, passageOf, type Quoted, readPassage, readSuggestions, type SaidPart, subjectKey as keyOf, type Suggestion, writeSuggestions } from "./suggestions.js";

/** One conversation, by what stands for it in a matter, the closest first: the matter it was opened in, or an object a matter may hold. `conversation`: the object it is itself. */
export interface RelationPlaces { readonly session: string; readonly conversation?: ActionSubject; readonly places: readonly { readonly subject?: ActionSubject; readonly item_id?: string }[] }
/** What the Host gives for finding relations. Each is asked for the caller's own project, and only for the person or their Assistant. */
export interface RelationPorts {
  /** What was done to which object since then, from the work records, under their own rules. `about`: to this one only, which is far less to read. */
  touches(caller: ActionCallContext, since: string, about?: ActionSubject): Promise<ObjectTouches>;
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

/** What a round that begins is recorded with. */
const SESSION_KIND = "agent_session", NO_MATTER = "";
/** The work line looks as far back. */
const LOOK_BACK_MS = 30 * 24 * 3_600_000;
const relationId = ({ kind, code, a, b, rests_on }: FoundRelation): string => sha256Json([kind, code, a, b, ...rests_on]).slice(0, 40);

/** `things`: what each matter has in it, a finished one's too. */
interface Matters { readonly items: ReadonlyMap<string, WorkItem>; readonly open: ReadonlySet<string>; readonly things: ReadonlyMap<string, readonly ActionSubject[]>; readonly links: readonly StoredLink[]; readonly suggestions: readonly Suggestion[] }
const mattersOf = (caller: ActionCallContext, ports: MainlineItemPorts): Matters => withMainlineStore(ports, caller, store => {
  const { items, groups } = store.read(), open = new Set(groups.flatMap(group => group.items.map(entry => entry.item_id)));
  return { items: new Map(items.map(item => [item.item_id, item])), open, links: readLinks(store.scope), suggestions: readSuggestions(store.scope, ports.now?.() ?? new Date().toISOString()),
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

/**
 * Every relation that stands now, for one caller's project, with what the person settled left out: an order they made stands for its pair. `asked`:
 * what conversations stopped for before a change and have not made yet; `past`: those of them where the conversation went on to something else.
 */
async function standing(caller: ActionCallContext, ports: MainlineItemPorts, relations: RelationPorts, since: string, about?: Intent): Promise<{ matters: Matters; found: FoundRelation[]; missing: ObjectTouches["missing"]; asked: readonly KeptIntent[]; past: ReadonlySet<string>; mine?: { root: string; item_id: string } }> {
  const matters = mattersOf(caller, ports), kept = withMainlineStore(ports, caller, store => readIntents(store.scope, since));
  if (matters.open.size < (about ? 1 : 2) && !kept.length) return { matters, found: [], missing: [], asked: [], past: new Set() };
  const [{ touches, missing }, waits] = await Promise.all([relations.touches(caller, since), relations.waits(caller)]);
  // Made since, it is no longer about to be. One that only went on may still be answered: the person may have said so in the conversation.
  const asked = kept.filter(one => !touches.some(({ session, subject, at, did }) => session === one.session && at > one.at && did === "changed" && keyOf(subject) === keyOf(one.subject)));
  const past = new Set(asked.flatMap(one => touches.some(({ session, subject, at }) => session === one.session && at > one.at && subject.kind === SESSION_KIND) ? [one.relation_id] : []));
  const wants: (Intent & { past?: boolean })[] = [...asked.filter(one => !(about && one.session === about.session && keyOf(one.subject) === keyOf(about.subject))).map(one => ({ ...one, past: past.has(one.relation_id) })), ...(about ? [about] : [])];
  const holders = new Map<string, string[]>(), finished = new Map<string, string[]>(), users = new Map<string, Set<string>>();
  for (const [item_id, held] of matters.things) for (const subject of held) { const by = matters.open.has(item_id) ? holders : finished; by.set(keyOf(subject), [...by.get(keyOf(subject)) ?? [], item_id]); }
  for (const { subject, session } of [...touches, ...wants]) if (session !== undefined) users.set(keyOf(subject), (users.get(keyOf(subject)) ?? new Set()).add(session));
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
  for (const { subject, session } of wants) changers.set(keyOf(subject), (changers.get(keyOf(subject)) ?? new Set()).add(rootOf(session)));
  // Whether it is still under way matters only where two of them changed one thing.
  const clashing = new Set([...changers.values()].flatMap(by => by.size > 1 ? [...by] : [])), active = await relations.underWay(caller, [...clashing].flatMap(root => [...of.get(root)?.parts ?? []]));
  const conversations = new Map([...of].map(([root, { parts, ...one }]): [string, RelationConversation] => [root, { ...one, unfinished: [...parts].some(part => active.has(part)) }]));
  // One without an open matter of its own stands as one for as long as it is asked about: it has to be put in one first.
  const loose = about && !matters.open.has(conversations.get(rootOf(about.session))?.item_id ?? NO_MATTER) ? rootOf(about.session) : undefined;
  if (loose !== undefined) conversations.set(loose, { ...conversations.get(loose), item_id: NO_MATTER, unfinished: true });
  const found = relationsAmong({ matters: [...(loose === undefined ? [] : [{ item_id: NO_MATTER, things: [] }]), ...[...matters.things].flatMap(([item_id, things]) => matters.open.has(item_id) ? [{ item_id, things }] : [])], conversations, waits: waits.map(({ session, after }) => ({ session: rootOf(session), after: rootOf(after) })),
    touches: done, wants: wants.map(one => ({ ...one, session: rootOf(one.session) })), ignored: subject => subject.kind === WORK_ITEM_KIND || kinds.has(subject.kind) });
  const mine = about && rootOf(about.session);
  return { matters, found, missing, asked, past, ...(mine === undefined ? {} : { mine: { root: mine, item_id: conversations.get(mine)?.item_id ?? NO_MATTER } }) };
}

/** One of the person's own calls or their Assistant's, never one with a plugin behind it: what the person is doing is not told to a plugin here (S-plugin-context). */
function assertNoPlugin(caller: ActionCallContext): void {
  if (pluginBehind(caller)) throw new ActionError("actions.forbidden", "Relations between work items are not given to plugins", { text_key: "common.error.forbidden" });
}

/** `said`: it is an assistant's, from what it read. */
interface Candidate { readonly relation_id: string; readonly link?: StoredLink; readonly said?: Suggestion; readonly one: BareRelation }

/**
 * What stands now, the most pressing first. An order the person made comes before anything else between the same two, and until the second one is
 * done nothing else is said of them. What an assistant read comes after what the platform saw happen. `all`: what is left out for that as well, and
 * what a conversation asked before it went on to something else: whoever was told of one by its id may still ask for it, and answer it.
 */
async function candidatesNow(caller: ActionCallContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts) {
  assertNoPlugin(caller);
  const now = ports.now?.() ?? new Date().toISOString(), since = new Date(Date.parse(now) - LOOK_BACK_MS).toISOString();
  const { matters, found, missing, asked, past } = await standing(caller, ports, relations, since), settled = new Set(matters.links.map(link => link.relation_id));
  const linked = new Set([...matters.links.flatMap(({ first, relation }) => first === null ? [] : [relation.a, relation.b]), ...matters.suggestions.flatMap(({ a, b }) => [a, b])]), { done } = await calledDone(caller, client, ports, [...linked].flatMap(id => matters.items.get(id) ?? []));
  const open = (id: string) => matters.open.has(id) && !done.has(id);
  const ordered = matters.links.filter(({ first, relation }) => first !== null && matters.items.has(first) && open(other(relation, first))), pairs = new Set(ordered.map(({ relation }) => pairOf(relation)));
  const all: Candidate[] = [...ordered.map(link => ({ relation_id: link.relation_id, link, one: link.relation })),
    ...found.map(one => ({ relation_id: relationId(one), one })).filter(({ relation_id }) => !settled.has(relation_id)),
    ...matters.suggestions.filter(said => !settled.has(said.relation_id) && open(said.a) && open(said.b))
      .map((said): Candidate => ({ relation_id: said.relation_id, said, one: { kind: said.kind, code: "read", a: said.a, b: said.b, evidence: [] } }))];
  return { matters, open, all, candidates: all.filter(({ link, relation_id, one }) => link || !pairs.has(pairOf(one)) && !(past.has(relation_id) && one.evidence.some(({ did }) => did === "wants"))), asked: asked.filter(one => !settled.has(one.relation_id)), past, since, missing };
}

export async function findRelations(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts, request: RelationsFindRequest): Promise<RelationsFindResult> {
  const { matters, open, all, candidates, asked, past, since, missing } = await candidatesNow(caller, client, ports, relations), pairs = new Map<string, Candidate[]>();
  if (request.item_id !== undefined && !matters.items.has(request.item_id)) throw mainlineErrors.item_missing("Mainline item not found", { key: "workbench.mainline.error.item-missing" });
  for (const candidate of candidates) {
    const { a, b, subject } = candidate.one;
    const about = candidate.said?.parts.map(part => part.subject) ?? (subject ? [subject] : []);
    if (request.item_id !== undefined && request.item_id !== a && request.item_id !== b || request.subject && !about.some(one => keyOf(one) === keyOf(request.subject!))) continue;
    pairs.set(pairOf(candidate.one), [...pairs.get(pairOf(candidate.one)) ?? [], candidate]);
  }
  const names = namesFor(caller, client, matters), told = await Promise.all([...pairs.values()].map(async between => {
    // Of a pair the first that may be told; the names of the others are not read.
    for (const candidate of between) { const relation = await tell(candidate, open, names); if (relation) return [relation]; }
    return [];
  }));
  const wanted = new Set(request.also), also = (await Promise.all(all.filter(({ relation_id }) => wanted.has(relation_id)).map(one => tell(one, open, names)))).flatMap(one => one ?? []);
  // Asked before a change, and nothing is in its way now: whoever is in the way of it would stop it again. Where a part of the records since it was asked is not there, that is not known.
  const over = asked.filter(({ relation_id, at }) => wanted.has(relation_id) && missing.every(({ to }) => to !== undefined && to <= at) && !past.has(relation_id) && !all.some(one => one.relation_id === relation_id)), { found: whose } = over.length ? await relations.conversations(caller, over.map(({ session }) => session)) : { found: new Map<string, readonly RelationPlaces[]>() };
  const free = (await Promise.all(over.map(async one => {
    const by = whose.get(one.session)?.find(at => at.session === one.session)?.conversation;
    return by && (caller.principal?.kind === "human" || await names.quietly(by)) && !await standsInTheWay(caller, client, ports, relations, since, one) ? [{ relation_id: one.relation_id, by }] : [];
  }))).flat();
  return { ...(request.also ? { also, free } : {}), relations: told.flat(), since, missing: [...missing, ...(names.failed() ? [{ code: "unread" as const }] : [])] };
}

type Names = ReturnType<typeof namesFor>;
/** What it read, as it stands there now: as long as both are still in their matters and say so, and the caller may read both. */
async function partsOf({ a, b, parts }: Suggestion, names: Names): Promise<[RelationPart, RelationPart] | undefined> {
  const told = await Promise.all(parts.map(async (part, at): Promise<RelationPart | undefined> => {
    const said = names.holds(at ? b : a, part.subject) ? await names.saying(part) : undefined;
    return said && { item_id: at ? b : a, subject: { ...part.subject, title: said.thing.title }, quote: said.quote, mark: said.mark, ...(said.thing.open ? { open: { surface: said.thing.open.surface, id: said.thing.open.id } } : {}) };
  }));
  return told[0] && told[1] ? [told[0], told[1]] : undefined;
}

async function tell({ relation_id, link, said, one }: Candidate, open: (item: string) => boolean, names: Names): Promise<Relation | undefined> {
  const [a, b] = link && link.first !== one.a ? [one.b, one.a] : [one.a, one.b], [first, second, about] = await Promise.all([names.matter(a), names.matter(b), one.subject && names.of(one.subject)]);
  // An order they made holds without the thing it was made about, and can only be taken back where it is seen.
  if (first === undefined || second === undefined || one.subject && about === undefined && !(link && names.mayOmit(one.subject))) return undefined;
  const parts = said && await partsOf(said, names);
  if (said && !parts) return undefined;
  return { relation_id, kind: link ? "order" : one.kind, a: { item_id: a, title: first }, b: { item_id: b, title: second }, reason: { code: one.code, ...(one.subject && about !== undefined ? { subject: { ...one.subject, title: about } } : {}), ...(said ? { words: said.words } : {}) }, ...(said && parts ? { read: { at: said.found_at, parts } } : {}),
    evidence: await Promise.all(one.evidence.map(async ({ by, ...said }) => { const title = by && await names.quietly(by); return { ...said, ...(by && title ? { by: { ...by, title } } : {}) }; })),
    found_by: one.code === "read" ? "assistant" : "platform", state: link ? "linked" : one.code === "waits" ? "fact" : "open", ...(link && !open(a) ? { first_done: true as const } : {}) };
}

/** Names as the caller may read them now, each read once and only when it is needed. What the caller cannot read, or the person keeps from AI when a model asks, has none. */
function namesFor(caller: ActionExecutionContext, client: ActionClient, { items, things }: Matters) {
  const read = new Map<string, Promise<ActionSubjectContext | undefined>>(), whole = new Map<string, Promise<ActionSubjectContext | undefined>>(), gone = new Set<string>(), aside = new Set<string>(), unsaid = new Set<SaidPart>();
  let directory: Promise<readonly ActionView[]> | undefined, failed = false, refused = false;
  const contextOf = (subject: ActionSubject, mode: "header" | "full"): Promise<ActionSubjectContext | undefined> => {
    const key = keyOf(subject), asked = mode === "full" ? whole : read, before = asked.get(key);
    if (before) return before;
    const context = (async () => {
      if (caller.kept_from_ai?.([subject]).length) return undefined;
      try { return (await resolveActionSubject(client, { ...caller, query_only: true }, subject, await (directory ??= Promise.resolve(client.discover(caller))), undefined, mode)).context; }
      catch (error) {
        caller.signal?.throwIfAborted();
        // Gone, or not the caller's to read: nothing is said of it. Anything else is a read that failed, and is said to be one.
        const kind = actionErrorKind(error);
        // Only its owner can say that it is gone. That nobody here reads it for the caller may as well be a permission they lack.
        if (kind === "not_found") { if ((error as { code?: string }).code !== "actions.subject_unavailable") gone.add(key); } else if (kind === "forbidden") refused = true; else if (!aside.has(key)) failed = true;
        return undefined;
      }
    })();
    asked.set(key, context);
    return context;
  };
  const of = async (subject: ActionSubject): Promise<string | undefined> => (await contextOf(subject, "header"))?.title;
  return { of, /** Whether it is in the matter. */ holds: (item: string, subject: ActionSubject) => things.get(item)?.some(one => keyOf(one) === keyOf(subject)) ?? false, whole: (subject: ActionSubject) => contextOf(subject, "full"),
    /** The sentence and the thing it is in, where that still says it. */
    saying: async (part: SaidPart): Promise<Quoted & { thing: ActionSubjectContext } | undefined> => {
      const thing = await contextOf(part.subject, "full"), said = thing && readPassage(thing.content, part.passage);
      if (thing && !said) unsaid.add(part);
      return thing && said && { ...said, thing };
    },
    /** Whether what was read there is over: the thing is gone, or says something else now. That the caller cannot read it is not that. */
    over: (part: SaidPart) => gone.has(keyOf(part.subject)) || unsaid.has(part), failed: () => failed, /** Something in it is not the caller's to read. */ refused: () => refused,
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
  const { matters, open, all } = await candidatesNow(caller, client, ports, relations), candidate = all.find(({ relation_id }) => relation_id === request.relation_id);
  const names = namesFor(caller, client, matters), one = candidate && await tell(candidate, open, names), first = request.choice === "first" ? request.first : null;
  if (!one && names.failed()) throw mainlineErrors.source_unavailable("What the relation is about cannot be read now", { key: "workbench.mainline.error.relation-unread" });
  const orders = one !== undefined && one.state !== "fact" && (one.kind === "contention" || one.kind === "order") && (first === one.a.item_id || first === one.b.item_id);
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

/** What an assistant says of two matters, held against the things themselves. `unread`: the matters something of which could not be read now. */
export interface MatterText { readonly item_id: string; /** Absent when it could not be read just now. */ readonly title?: string; readonly things: readonly { readonly subject: ActionSubject; readonly title: string; readonly content: string }[]; readonly unread: boolean }

/**
 * Every open matter with the text of what is in it, one after the other, as far as the person lets an AI have it. `caller` reads as the AI that is
 * given it would: what the person may open and a model may not be given (C-03) is not in it. A conversation is left out: it says how the work went,
 * and what it once said never changes.
 */
export async function readMatterTexts(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: Pick<RelationPorts, "conversations">, keptFromAi: (subject: ActionSubject) => boolean, reading: (item_id: string, at: number, of: number) => void): Promise<MatterText[]> {
  assertNoPlugin(caller);
  const matters = mattersOf(caller, ports), { done } = await calledDone(caller, client, ports, [...matters.open].flatMap(id => matters.items.get(id) ?? [])), open = [...matters.open].filter(id => !done.has(id) && !(matters.items.get(id)!.source && keptFromAi(matters.items.get(id)!.source!))), texts: MatterText[] = [], { kinds } = await relations.conversations(caller, []);
  for (const [at, item_id] of open.entries()) {
    caller.signal?.throwIfAborted();
    const names = namesFor(caller, client, matters);
    reading(item_id, at, open.length);
    const title = await names.matter(item_id), things = await Promise.all((matters.things.get(item_id) ?? []).filter(subject => !keptFromAi(subject) && subject.kind !== WORK_ITEM_KIND && !kinds.has(subject.kind)).map(names.whole));
    // It is the person who is told: also of what is there and not given to a model.
    const unread = names.failed() || names.refused();
    if (title !== undefined || unread) texts.push({ item_id, ...(title === undefined ? {} : { title }), unread, things: things.flatMap(thing => thing?.content.trim() ? [{ subject: thing.subject, title: thing.title, content: thing.content }] : []) });
  }
  return texts;
}

/** Keeps what was read, once each sentence was found in its thing. What no longer stands there of the earlier ones goes. */
async function keepSuggestions(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, said: readonly NewSuggestion[]): Promise<KeptSuggestion[]> {
  const matters = mattersOf(caller, ports), names = namesFor(caller, client, matters), before = new Map<string, readonly [string, string] | "gone">();
  for (const one of matters.suggestions) {
    const parts = await partsOf(one, names);
    if (parts) before.set(one.relation_id, [parts[0].quote, parts[1].quote]); else if (one.parts.some((part, at) => names.over(part) || !names.holds(at ? one.b : one.a, part.subject))) before.set(one.relation_id, "gone");
  }
  await caller.beforeEffect();
  return withMainlineStore(ports, caller, store => { const open = new Set(store.read().groups.flatMap(group => group.items.map(entry => entry.item_id))); return writeSuggestions(store.scope, said, new Set(readLinks(store.scope).map(link => link.relation_id)), id => before.get(id), item => open.has(item), ports.now?.() ?? new Date().toISOString(), () => store.moved()); });
}

const quoteMissing = (which: string) => mainlineErrors.quote_missing(`The quote of ${which} is not in that thing, or its mark is not in the quote`, { key: "common.error.invalid" });

export async function suggestRelation(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, request: RelationSuggestRequest): Promise<RelationSuggestResult> {
  assertNoPlugin(caller);
  const matters = mattersOf(caller, ports), names = namesFor(caller, client, matters), { a, b, kind } = request;
  for (const { item_id } of [a, b]) if (!matters.open.has(item_id)) throw mainlineErrors.item_missing("Mainline item not found", { key: "workbench.mainline.error.item-missing" });
  if (a.item_id === b.item_id || keyOf(a.subject) === keyOf(b.subject)) throw new ActionError("actions.input_invalid", "Name two different work items, and a different thing in each", { text_key: "common.error.invalid" });
  const parts = await Promise.all(([["a", a], ["b", b]] as const).map(async ([which, { item_id, subject, quote, mark }]): Promise<SaidPart> => {
    // What a matter says is what is in it: something found elsewhere says nothing about it.
    const thing = matters.things.get(item_id)?.some(one => keyOf(one) === keyOf(subject)) ? await names.whole(subject) : undefined;
    if (!thing) throw mainlineErrors.subject_unreadable(`The thing named in ${which} is not in that work item, or cannot be read`, { key: "workbench.mainline.error.subject-unreadable" });
    const passage = passageOf(thing.content, { quote, mark });
    if (!passage) throw quoteMissing(which);
    return { subject: { kind: subject.kind, id: subject.id }, passage };
  }));
  const [kept] = await keepSuggestions(caller, client, ports, [{ kind, words: request.words.trim(), a: a.item_id, b: b.item_id, parts: [parts[0]!, parts[1]!], quotes: [a.quote, b.quote] }]);
  if (!kept) throw mainlineErrors.item_missing("Mainline item not found", { key: "workbench.mainline.error.item-missing" });
  return { relation_id: kept.relation_id, state: kept.state };
}

/** What one reading of all of them came to: only what is written there word for word is kept. Answers how many of these the person is told now, as they are told everywhere. */
export async function keepRead(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts, texts: readonly MatterText[], found: readonly RelationSuggestRequest[]): Promise<number> {
  const within = new Map(texts.map(({ item_id, things }) => [item_id, things]));
  const said = found.flatMap(({ kind, words, a, b }): NewSuggestion[] => {
    if (a.item_id === b.item_id || keyOf(a.subject) === keyOf(b.subject) || !words.trim()) return [];
    const parts = [a, b].flatMap(({ item_id, subject, quote, mark }): SaidPart[] => {
      const thing = within.get(item_id)?.find(one => keyOf(one.subject) === keyOf(subject)), passage = thing && passageOf(thing.content, { quote, mark });
      return passage ? [{ subject: thing.subject, passage }] : [];
    });
    return parts.length === 2 ? [{ kind, words: words.trim(), a: a.item_id, b: b.item_id, parts: [parts[0]!, parts[1]!], quotes: [a.quote, b.quote] }] : [];
  });
  if (!said.length) return 0;
  // What else is told between the same two is read first: keeping them is the last thing done, so that stopped before it nothing is kept.
  const { relations: told } = await findRelations(caller, client, ports, relations, {}), kept = await keepSuggestions(caller, client, ports, said);
  const now = new Set(kept.flatMap(({ relation_id, replaced }) => [relation_id, ...replaced])), before = new Set(told.flatMap(({ relation_id, a, b }) => now.has(relation_id) ? [] : [pairOf({ a: a.item_id, b: b.item_id })]));
  return new Set(kept.flatMap(one => one.state === "open" && !before.has(pairOf(one)) ? [pairOf(one)] : [])).size;
}

export async function withdrawRelation(caller: ActionExecutionContext, ports: MainlineItemPorts, { relation_id }: RelationWithdrawRequest): Promise<RelationWithdrawRequest> {
  assertNoPlugin(caller);
  await caller.beforeEffect();
  if (!withMainlineStore(ports, caller, store => dropSuggestion(store.scope, relation_id, () => store.moved()))) throw mainlineErrors.relation_changed("Nothing was suggested under this id", { key: "workbench.mainline.error.relation-changed" });
  return { relation_id };
}

/** What stands in the way of this conversation changing this thing now: the order the person made (`link`), or else what they have not answered (`one`). */
async function standsInTheWay(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts, since: string, about: Intent): Promise<{ matters: Matters; mine: { root: string; item_id: string }; link?: StoredLink | undefined; one?: FoundRelation | undefined } | undefined> {
  const { matters, found, mine } = await standing(caller, ports, relations, since, about), key = keyOf(about.subject);
  if (!mine) return undefined;
  // Between two conversations: what the person changed themself, this one reads again and goes on.
  const clashes = found.filter(({ code, subject: about, rests_on }) => code === "both_change" && about && keyOf(about) === key && rests_on.includes(mine.root) && !rests_on.includes(""));
  const orders = matters.links.filter(({ first, relation: { a, b } }) => first !== null && (a === mine.item_id || b === mine.item_id));
  // An order they made about this thing holds until the first one is done, also while its conversation rests.
  const behind = orders.filter(({ first, relation }) => first !== mine.item_id && matters.open.has(first!) && (relation.subject !== undefined && keyOf(relation.subject) === key || clashes.some(one => pairOf(one) === pairOf(relation))));
  const unanswered = clashes.filter(one => matters.links.every(link => link.relation_id !== relationId(one)) && !orders.some(({ relation }) => pairOf(relation) === pairOf(one)));
  const { done } = await calledDone(caller, client, ports, [...new Set([...behind.map(({ first }) => first!), ...unanswered.map(one => other(one, mine.item_id))])].flatMap(id => matters.items.get(id) ?? []));
  const link = behind.find(({ first }) => !done.has(first!)), one = link ? undefined : unanswered.find(clash => !done.has(other(clash, mine.item_id)));
  return link || one ? { matters, mine, link, one } : undefined;
}

/**
 * What is in the way of a change a conversation is about to make: another one of the person's is changing the same thing, for another matter, and has
 * something under way, or the person put that matter first and it is not done. `unplaced`: this conversation is in no open matter, so neither can go
 * first. Otherwise `relation_id` is what the person is asked, kept as asked for, or with `first` the order they made. The names are left out where the
 * caller may not read them. Every one of the others has to have been answered: that one may go on says nothing of the next.
 */
export type InTheWay = { readonly unplaced: true } | { readonly relation_id: string; readonly first: boolean; readonly thing?: string; readonly other?: string; /** What the person is asked could not be kept; it is in the way all the same. */ readonly unkept?: unknown };
export async function inTheWay(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: RelationPorts, subject: ActionSubject): Promise<InTheWay | undefined> {
  const session = caller.runtime_session_id;
  if (pluginBehind(caller) || !session || subject.kind === WORK_ITEM_KIND) return undefined;
  const at = ports.now?.() ?? new Date().toISOString(), since = new Date(Date.parse(at) - LOOK_BACK_MS).toISOString(), intent: Intent = { session, subject: { kind: subject.kind, id: subject.id }, at };
  // Most changes are of a thing nobody else touched: only then is there anything more to look at.
  if (!(await relations.touches(caller, since, intent.subject)).touches.some(one => one.did === "changed" && one.session !== undefined && one.session !== session)) return undefined;
  const way = await standsInTheWay(caller, client, ports, relations, since, intent);
  if (!way) return undefined;
  const { matters, mine, link, one } = way;
  if (mine.item_id === NO_MATTER) return { unplaced: true };
  const relation_id = link?.relation_id ?? relationId(one!), names = namesFor(caller, client, matters), [thing, title] = await Promise.all([names.of(subject), names.matter(link?.first ?? other(one!, mine.item_id))]);
  let unkept: unknown;
  if (!link) {
    await caller.beforeEffect();
    try { withMainlineStore(ports, caller, store => keepIntent(store.scope, { ...intent, relation_id }, since, () => store.moved())); } catch (error) { unkept = error; }
  }
  return { relation_id, first: link !== undefined, ...(unkept === undefined ? {} : { unkept }), ...(thing === undefined ? {} : { thing }), ...(title === undefined ? {} : { other: title }) };
}
