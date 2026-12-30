import { ActionError, actionSubjectKey as keyOf, answersModel, pluginBehind, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionSubject, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { mainlineErrors, WORK_ITEM_KIND, type WorkItem } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ObjectTouches, ObjectView, RelationProject } from "@molis-ai/molis-work-contracts/services/relations";
import { actionErrorKind, errorCode, type Quoted, readPassage, resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { calledDone, type MainlineItemPorts, withMainlineStore } from "./items.js";
import { readLinks, type StoredLink } from "./links.js";
import { isAcross, readSuggestions, type SaidPart, type Suggestion } from "./suggestions.js";

// What the matters of one project are and what stands in them, as one caller may read it: finding how they bear on each other, checking them and
// looking at another project's from the personal space all read through here.

/** One conversation, by what stands for it in a matter, the closest first: the matter it was opened in, or an object a matter may hold. `conversation`: the object it is itself. */
export interface RelationPlaces { readonly session: string; readonly conversation?: ActionSubject; readonly places: readonly { readonly subject?: ActionSubject; readonly item_id?: string }[] }
/** What the Host gives for finding relations. Each is asked for the caller's own project, and only for the person or their Assistant. */
export interface RelationPorts {
  /** What was done to which object since then, from the work records, under their own rules. `about`: to this one only; `changed`: only the changes. Either is far less to read. */
  touches(caller: ActionCallContext, since: string, only?: { readonly about?: ActionSubject; readonly changed?: true }): Promise<ObjectTouches>;
  /**
   * Each of these conversations and then those it works for, the nearest first. `kinds`: the object kinds that are conversations. No plugin is
   * woken for it.
   */
  conversations(caller: ActionCallContext, sessions: readonly string[]): Promise<{ readonly found: ReadonlyMap<string, readonly RelationPlaces[]>; readonly kinds: ReadonlySet<string> }>;
  /** What the person had before them since then, for themself alone: whoever else asks is refused. */
  views(caller: ActionCallContext, since: string): Promise<readonly ObjectView[]>;
  /** Which of these conversations still have something under way. */
  underWay(caller: ActionCallContext, sessions: readonly string[]): Promise<ReadonlySet<string>>;
  /** Conversations of the project that are queued behind another one. */
  waits(caller: ActionCallContext): Promise<readonly { readonly session: string; readonly after: string }[]>;
  /**
   * The projects the person joined to their personal space, held open while `work` reads in them: there are any only in that space, and only for the
   * person themself. One that is not open is left asleep. `only`: just these. `model`: what is read goes to one, so what the person refused their
   * Assistant is not among them.
   */
  joined?<T>(caller: ActionExecutionContext, reading: { readonly only?: ReadonlySet<string>; readonly model?: true }, work: (projects: JoinedProjects) => Promise<T>): Promise<T>;
}
/** `caller`: the person, in that project, to look only. */
export interface MatterProject { readonly project: RelationProject; readonly caller: ActionExecutionContext; readonly client: ActionClient }
/** `refused`: open, and it did not answer. `withheld`: the person does not let their Assistant read there. `still`: which are joined as it is asked, and which of those the Assistant may not read. */
export interface JoinedProjects { readonly open: readonly MatterProject[]; readonly asleep: readonly RelationProject[]; readonly refused: readonly RelationProject[]; readonly withheld: readonly RelationProject[]; still(): Promise<{ readonly joined: ReadonlySet<string>; readonly withheld: ReadonlySet<string> }> }
/** Throws once one of those that are read, or said to be left out, is not joined any more: the check stops there, and nothing of it is kept or told (C-09). */
export async function assertStillJoined({ open, asleep, refused, still }: JoinedProjects): Promise<void> {
  const { joined: now } = await still();
  if ([...open.map(({ project }) => project), ...asleep, ...refused].some(({ project_id }) => !now.has(project_id))) throw mainlineErrors.relation_changed("A project that was read is not joined any more", { key: "workbench.mainline.error.check-left" });
}

/** `things`: what each matter has in it, a finished one's too. `across`: what was suggested of matters that are not all of this project. */
export interface Matters { readonly items: ReadonlyMap<string, WorkItem>; readonly open: ReadonlySet<string>; readonly things: ReadonlyMap<string, readonly ActionSubject[]>; readonly links: readonly StoredLink[]; readonly suggestions: readonly Suggestion[]; readonly across: readonly Suggestion[] }
export const mattersOf = (caller: ActionCallContext, ports: MainlineItemPorts): Matters => withMainlineStore(ports, caller, store => {
  const { items, groups } = store.read(), open = new Set(groups.flatMap(group => group.items.map(entry => entry.item_id))), said = readSuggestions(store.scope, ports.now?.() ?? new Date().toISOString());
  return { items: new Map(items.map(item => [item.item_id, item])), open, links: readLinks(store.scope), suggestions: said.filter(one => !isAcross(one)), across: said.filter(isAcross),
    things: new Map(items.map(item => [item.item_id, [...store.held(item.item_id), ...(item.source ? [item.source] : [])]])) };
});

/**
 * The open matters that their own plugins have not called done either: used before building holders or accepting a suggestion, so a plugin-done
 * matter never stops an open matter from being the sole holder of a thing or accepts a suggestion that would immediately render stale.
 */
export async function activeMatters(caller: ActionCallContext, client: ActionClient, ports: MainlineItemPorts, matters = mattersOf(caller, ports), only?: Iterable<string>): Promise<Matters> {
  const candidates = only ? [...new Set(only)].filter(id => matters.open.has(id)) : [...matters.open];
  const { done } = await calledDone(caller, client, ports, candidates.flatMap(id => matters.items.get(id) ?? []));
  if (!done.size) return matters;
  return { ...matters, open: new Set([...matters.open].filter(id => !done.has(id))) };
}

/** One of the person's own calls or their Assistant's, never one with a plugin behind it: what the person is doing is not told to a plugin here (S-plugin-context). */
export function assertNoPlugin(caller: ActionCallContext): void {
  if (pluginBehind(caller)) throw new ActionError("actions.forbidden", "Relations between work items are not given to plugins", { text_key: "common.error.forbidden" });
}

export type Names = ReturnType<typeof namesFor>;
/** Names as the caller may read them now, each read once and only when it is needed. What the caller cannot read, or the person keeps from AI when a model asks, has none. */
export function namesFor(caller: ActionExecutionContext, client: ActionClient, { items, things }: Matters) {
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
        if (kind === "not_found") { if (errorCode(error) !== "actions.subject_unavailable") gone.add(key); } else if (kind === "forbidden") refused = true; else if (!aside.has(key)) failed = true;
        return undefined;
      }
    })();
    asked.set(key, context);
    return context;
  };
  const of = async (subject: ActionSubject): Promise<string | undefined> => (await contextOf(subject, "header"))?.title;
  return { of, header: (subject: ActionSubject) => contextOf(subject, "header"), /** Whether it is in the matter. */ holds: (item: string, subject: ActionSubject) => things.get(item)?.some(one => keyOf(one) === keyOf(subject)) ?? false, whole: (subject: ActionSubject) => contextOf(subject, "full"),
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
    /** Whether an order may be told without what it is about: that is gone, or the person who made it asks directly (never for a model). */
    mayOmit: (subject: ActionSubject) => (!answersModel(caller) && Boolean(caller.principal && isDirectHuman(caller as PermissionCaller))) || gone.has(keyOf(subject)),
    matter: async (id: string): Promise<string | undefined> => { const item = items.get(id); return item?.source ? await of(item.source) : item?.name; } };
}

/** What stands in one matter, as far as an AI may have it. `unread`: something of it could not be read now, or is not given to a model. */
export interface MatterText { readonly item_id: string; /** Absent when it could not be read just now. */ readonly title?: string; /** The bound source object when this matter is one itself, so a check can re-check `kept_from_ai` even when its body is empty. */ readonly source?: ActionSubject; readonly project?: RelationProject; readonly things: readonly { readonly subject: ActionSubject; readonly title: string; readonly content: string }[]; readonly unread: boolean }

/**
 * Every open matter of a project, to be read one after the other with the text of what is in it, as far as the person lets an AI have it. `caller`
 * reads as the AI that is given it would: what the person may open and a model may not be given (C-03) is not in it. A conversation is left out: it
 * says how the work went, and what it once said never changes.
 */
export async function matterReader(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: Pick<RelationPorts, "conversations">, keptFromAi: (subject: ActionSubject) => boolean, project?: RelationProject): Promise<{ readonly item_ids: readonly string[]; read(item_id: string): Promise<MatterText | undefined> }> {
  assertNoPlugin(caller);
  const [matters, { kinds }] = await Promise.all([activeMatters(caller, client, ports), relations.conversations(caller, [])]);
  return {
    item_ids: [...matters.open].filter(id => !(matters.items.get(id)!.source && keptFromAi(matters.items.get(id)!.source!))),
    async read(item_id) {
      caller.signal?.throwIfAborted();
      const item = matters.items.get(item_id);
      if (item?.source && keptFromAi(item.source)) return undefined;
      const names = namesFor(caller, client, matters);
      const title = await names.matter(item_id), things = await Promise.all((matters.things.get(item_id) ?? []).filter(subject => !keptFromAi(subject) && subject.kind !== WORK_ITEM_KIND && !kinds.has(subject.kind)).map(names.whole));
      // It is the person who is told: also of what is there and not given to a model.
      const unread = names.failed() || names.refused();
      return title === undefined && !unread ? undefined : { item_id, ...(title === undefined ? {} : { title }), ...(item?.source ? { source: item.source } : {}), ...(project ? { project } : {}), unread, things: things.flatMap(thing => thing?.content.trim() ? [{ subject: thing.subject, title: thing.title, content: thing.content }] : []) };
    },
  };
}
