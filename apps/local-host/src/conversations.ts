import { ActionError, bindActionClient, bindActionHandler, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, requireSynchronous, type ActionCallContext, type ActionClient, type ActionProviderRegistration, type ActionSubject, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentFoundPassage, AgentRunView, AgentRuntimeAdapter, AgentSaidInput, AgentSessionOwner, AgentSessionRef, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { type AgentSaidAnswer, answerInputId } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { CONVERSATION_ROUNDS_MAX, CONVERSATIONS_FOUND_MAX, CONVERSATIONS_PROVIDER_ID, conversationActions, wordsAt, type ConversationFound, type ConversationPassage, type ConversationReadRequest, type ConversationReadResult, type ConversationSearchRequest, type ConversationSearchResult, type ConversationSource } from "@molis-ai/molis-work-contracts/services/conversations";
import { DISCUSSION_MESSAGE_KIND, type DiscussionLine, type DiscussionSearchResult, type DiscussionTalk } from "@molis-ai/molis-work-contracts/services/im";
import { EXTERNAL_SESSION_HISTORY_MAX, sessionsActions, type ExternalSessionEntryRole, type ExternalSessionSourceState, type ExternalSessionSourceSummary } from "@molis-ai/molis-work-contracts/services/sessions";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { pageCursor, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead, cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ASSISTANT_WORK_KIND, workPartition, type AssistantStore, type StoredWork } from "@molis-ai/molis-work-service-assistant";
import type { MemoryConversationState, MemoryService } from "@molis-ai/molis-work-service-memory";
import { conversationReader } from "./conversation-reader.js";
import { joinedNow, type JoinedPorts } from "./elsewhere.js";
import { discussionActions } from "./discussion-actions.js";
import { localizedToolName } from "./sessions-tool-name.js";
import { conversationKinds } from "./relation-ports.js";

/**
 * Searching what was said in earlier conversations (116-4, decision 136), where the runtime keeps it: the person, or their own Assistant for them. In a
 * project, that project's; in the personal space, also those of the projects the person joined to it, by the one switch there is. The Assistant is
 * not shown what was said in 无痕, nor a message a forgotten memory rests on, nor what answered it; and nothing at all from a conversation that is to
 * use nothing from before. No plugin and no outside tool reads here. The person's page also has what was said in discussions, and every project of theirs.
 */
export interface ConversationPorts extends JoinedPorts {
  readonly works: () => Pick<AssistantStore, "list" | "get" | "ofSession" | "carriedIn">;
  readonly agents: () => Promise<AgentHost | undefined>;
  readonly memory: () => Pick<MemoryService, "mayBeShownLater" | "forgottenFrom" | "conversation" | "conversationState"> | undefined;
  /** The plugins with an AI a project has on, by their Manifests: nothing is started for it. */
  readonly manifests: (projectId: string) => readonly PluginManifest[];
  readonly nameOf: (manifest: PluginManifest) => string;
  /** The caller's own client: outside sessions are asked for as the caller, under their own switches. */
  readonly clientFor: (caller: ActionCallContext) => ActionClient;
}

const RUNTIME = "prologue", me = LOCAL_PERSON_ACTOR_ID;
/** How long one answer may look, once it knows what there is, and what it says of each conversation. */
const LOOK_MS = 4_000, FOUND_DEFAULT = 10, PASSAGES = 3, EXCERPT_CHARS = 160, TITLE_CHARS = 200, ROUNDS_DEFAULT = 3;

interface Place { readonly name: string; readonly owner: AgentSessionOwner; unread: number; kept_here?: true }
/** `work`: the Assistant's work it is, or is carried for. */
interface Row { readonly talk?: DiscussionSearchResult["talks"][number]; readonly session_id: string; readonly title: string; readonly at: string; readonly archived?: true; readonly subject?: ActionSubject; readonly surface?: string; readonly work?: string; readonly place: Place; readonly project: { readonly id: string; readonly title: string } }
type Reader = "person" | "assistant";
type Said = Pick<AgentFoundPassage, "session_id" | "at" | "inputs">;

const refused = (reason: string, text_key: string) => new ActionError("actions.forbidden", reason, { text_key });
export const conversationsAvailability = (caller: ActionCallContext) => conversationReader(caller) ? { available: true } as const
  : { available: false, code: "actions.forbidden", reason: "Only the person and their own Assistant search earlier conversations", text_key: "common.error.forbidden" } as const;

function readerOf(ports: ConversationPorts, caller: ActionCallContext): Reader {
  const reader = conversationReader(caller);
  if (!reader) throw refused("Only the person and their own Assistant search earlier conversations", "common.error.forbidden");
  if (reader === "assistant") {
    const session = caller.runtime_session_id, memory = ports.memory();
    // What was chosen in this conversation cannot be told: it may be to use nothing from before.
    if (!memory || !session) throw new ActionError("actions.service_unavailable", "This conversation's choices cannot be read", { text_key: "common.error.unavailable" });
    if (memory.conversation(me, session).no_earlier || ports.works().ofSession(me, session)?.remembering?.no_earlier)
      throw refused("The person chose to use nothing from before in this conversation", "workbench.conversations.error.nothing-earlier");
  }
  return reader;
}

/** The projects whose conversations are looked through from here, as the switches stand now. The person may ask for all of theirs. */
async function projectsFrom(ports: ConversationPorts, caller: ActionCallContext, reader: Reader, asks: ExactActionReference, all = false): Promise<ReadonlySet<string>> {
  const here = caller.project_id!;
  if (all && reader !== "person") throw refused("Only the person asks for every project at once", "common.error.forbidden");
  if (all) return new Set([here, PERSONAL_SPACE_PROJECT_ID, ...(await ports.partitions()).map(one => one.project_id)]);
  return new Set([here, ...(here === PERSONAL_SPACE_PROJECT_ID ? (await joinedNow(ports, caller, reader, asks)).joined : [])]);
}

export const owned = (project_id: string, plugin_id: string, install_id = plugin_id): AgentSessionOwner => ({ project_id, plugin_id, install_id, actor_id: me });
const assistants = (project_id: string): Place => ({ name: tryUiText("workbench.memory.consumer.assistant") ?? "Assistant", owner: owned(project_id, ASSISTANT_PLUGIN_ID, ASSISTANT_INSTALL_ID), unread: 0 });
/** A part it handed out, an answer written under something and a look it took by itself are no conversations of the person's with it. What it wrote in a look is its own guess: another look must not find it as something that was said. */
const isTalk = (work: StoredWork) => Boolean(work.session_id) && !work.delegated_by && !work.reply_target && !work.look;

const PEOPLE = "discussion:";
/** What was said between people in these projects' discussions, by the discussions' own action, as the person. None where this Home keeps no discussions. */
async function discussionsIn(ports: ConversationPorts, caller: ActionCallContext, projects: ReadonlySet<string>, query: string | undefined, titles: ReadonlyMap<string, string>): Promise<{ places: Place[]; rows: Row[] }> {
  const place: Place = { name: tryUiText("workbench.provider.discussion") ?? "Discussion", owner: owned("", "discussion"), unread: 0 }, client = bindActionClient(ports.clientFor(caller), () => caller);
  if (!await client.discoverOne(discussionActions.search)) return { places: [], rows: [] };
  const { talks, unread, kept_here } = await client.invoke(discussionActions.search, { ...(query ? { query } : {}), project_ids: [...projects] }).catch((error): DiscussionSearchResult => { caller.signal?.throwIfAborted(); hostLog.warn("host", "discussion_unread", error); return { talks: [], unread: [...projects], kept_here: [] }; });
  place.unread = unread.length;
  if (kept_here.length) place.kept_here = true;
  const rows = talks.map((talk): Row => ({ talk, session_id: `${PEOPLE}${talk.project_id}:${talk.thread_id ?? ""}`, title: topicOf(talk.topic), at: talk.last_at, place, project: { id: talk.project_id, title: titles.get(talk.project_id) ?? "" },
    ...(talk.lines[0] ? { subject: { kind: DISCUSSION_MESSAGE_KIND, id: talk.lines[0].message_id } } : {}) }));
  return { places: rows.length || place.unread || place.kept_here ? [place] : [], rows };
}
const topicOf = (topic: DiscussionTalk["topic"]) => !topic ? tryUiText("workbench.discussion.main-title") ?? "" : topic.number ? tryUiText("workbench.discussion.numbered-topic", { number: topic.number, title: topic.title }) ?? topic.title : topic.title;
const lineSaid = ({ message_id, author, mine, at, text }: DiscussionLine): ConversationPassage => ({ who: mine ? "person" : "other", ...(mine ? {} : { by: author }), at, text, round: message_id });

/** Every conversation there is in these projects, by whose it is. */
async function conversationsIn(ports: ConversationPorts, projects: ReadonlySet<string>, agents: AgentHost, adapter: AgentRuntimeAdapter): Promise<{ places: Place[]; rows: Row[] }> {
  const titles = new Map((await ports.partitions()).map(one => [one.project_id, one.display_name])), works = ports.works().list(me, { archived: "any" });
  const carried = new Map(works.flatMap(({ executor, work_id }) => executor.kind === "plugin" && executor.runtime_session_id ? [[executor.runtime_session_id, work_id] as const] : []));
  const places: Place[] = [], rows: Row[] = [], plugins = new Map<string, { place: Place; kind: ReturnType<ReturnType<typeof conversationKinds>["get"]> }>();
  const keyOf = ({ project_id, plugin_id }: Pick<AgentSessionOwner, "project_id" | "plugin_id">) => JSON.stringify([project_id, plugin_id]), projectOf = (id: string) => ({ id, title: titles.get(id) ?? "" });
  for (const id of projects) {
    const place = assistants(id);
    places.push(place);
    for (const work of works) if (workPartition(work) === id && isTalk(work))
      rows.push({ session_id: work.session_id!, title: work.title, at: work.updated_at, ...(work.archived ? { archived: true as const } : {}), subject: { kind: ASSISTANT_WORK_KIND, id: work.work_id }, work: work.work_id, place, project: projectOf(id) });
    const manifests = ports.manifests(id), kinds = conversationKinds(manifests);
    for (const manifest of manifests) plugins.set(keyOf({ project_id: id, plugin_id: manifest.plugin_uuid }), { place: { name: ports.nameOf(manifest), owner: owned(id, manifest.plugin_uuid), unread: 0 }, kind: kinds.get(manifest.plugin_uuid) });
  }
  const { sessions, damaged } = await adapter.sessionsOf!(...[...plugins.values()].map(one => one.place.owner));
  for (const { place } of plugins.values()) place.unread = damaged;
  for (const one of sessions) {
    const { place, kind } = plugins.get(keyOf(one.owner))!, { session_id } = one;
    if (!places.includes(place)) places.push(place);
    if ("unreadable" in one) { place.unread += 1; continue; }
    const item = kind && (kind.by_session ? session_id : agents.conversation(session_id)?.item_id), work = carried.get(session_id);
    rows.push({ session_id, title: one.title, at: one.changed_at, ...(one.archived ? { archived: true as const } : {}), ...(item ? { subject: { kind: kind.kind, id: item }, surface: place.owner.plugin_id } : {}), ...(work ? { work } : {}), place, project: projectOf(place.owner.project_id) });
  }
  if (damaged) for (const { place } of plugins.values()) if (!places.includes(place)) places.push(place);
  return { places, rows };
}

const newestFirst = (a: { at: string; session_id: string }, b: { at: string; session_id: string }) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.session_id < b.session_id ? 1 : -1;

/** What this reader is not to be told of, asked by what stands as it is asked. The person is told everything. */
async function sight(ports: ConversationPorts, caller: ActionCallContext, reader: Reader, agents: AgentHost) {
  if (reader === "person") return { own: new Set<string>(), load: async () => {}, shows: () => true, titleOf: (row: Pick<Row, "title">): string | undefined => row.title, words: (text: string) => text };
  const memory = ports.memory()!, asking = caller.runtime_session_id!;
  /** A choice made before there was a conversation to keep it on is still on the work. One of a work that was deleted since cannot be told. */
  const chosen = ({ work }: Pick<Row, "work">) => {
    if (work === undefined) return undefined;
    try { return ports.works().get(me, work).remembering; } catch { return { incognito: true, no_earlier: false }; }
  };
  const shows = (row: Pick<Row, "work">, { session_id, at, inputs }: Said) => {
    const kept = chosen(row);
    return !kept?.incognito && !(kept?.ended_at && at < kept.ended_at) && memory.mayBeShownLater({ actor_id: me, session_id, at, inputs });
  };
  return {
    /** The conversation it asks from, and those that one works for. */
    own: new Set([asking, ...await agents.allAbove(asking)]), shows, words: redactSecrets,
    // A choice made for a conversation holds in what works for it and branched off it: who that is is read in first, or the choice would not be seen.
    load: (sessions: readonly string[]) => Promise.all(sessions.map(id => agents.loadAbove(id))).then(() => {}),
    // It was found from the whole of what was said, some of which may be kept back: then there is none to tell, which is not the same as having none.
    titleOf: (row: Pick<Row, "title" | "work">, sessions: readonly string[] | null): string | undefined => {
      const quiet = (kept: MemoryConversationState | undefined) => Boolean(kept?.incognito || kept?.ended_at);
      return !sessions || quiet(chosen(row)) || sessions.some(id => quiet(memory.conversationState(me, id))) || memory.forgottenFrom(me, sessions) ? undefined : cutHead(redactSecrets(row.title), TITLE_CHARS);
    },
  };
}

function excerpt(text: string, query: string): Pick<ConversationPassage, "text" | "cut"> | undefined {
  const place = wordsAt(text, query);
  if (!place) return undefined;
  const rest = cutTail(text, text.length - Math.max(0, place.at - EXCERPT_CHARS)), shown = cutHead(rest, EXCERPT_CHARS * 2 + place.end - place.at);
  return { text: shown, ...(shown.length < text.length ? { cut: true as const } : {}) };
}

async function ready(ports: ConversationPorts): Promise<{ agents: AgentHost; adapter: AgentRuntimeAdapter }> {
  const agents = await ports.agents(), adapter = agents?.runs(RUNTIME) ? agents.adapter(RUNTIME) : undefined;
  if (!agents || !adapter?.searchSession || !adapter.sessionsOf || !adapter.sessionOf) throw new ActionError("actions.service_unavailable", "Conversations cannot be read now", { text_key: "common.error.unavailable" });
  return { agents, adapter };
}

const still = (caller: ActionCallContext) => { caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.()); };

export async function searchConversations(ports: ConversationPorts, caller: ActionCallContext, request: ConversationSearchRequest): Promise<ConversationSearchResult> {
  const reader = readerOf(ports, caller), query = request.query?.trim(), of = request.of && new Set(request.of), limit = of?.size ?? request.limit ?? FOUND_DEFAULT, asks = { capability_id: conversationActions.search.capability_id, provider_id: CONVERSATIONS_PROVIDER_ID };
  const projects = await projectsFrom(ports, caller, reader, asks, request.all), outer = { limit, elsewhere: projects.size > 1, ...(request.all ? { all: true } : {}), ...(of ? { of } : {}) };
  if (request.from === "outside") {
    const { found, next, sources } = await outsideSessions(ports, caller, query, { ...outer, after: request.cursor ?? null });
    still(caller);
    readerOf(ports, caller);
    return { conversations: found, next_cursor: next, sources, trust: "untrusted" };
  }
  const cursor = pageCursor(["nullableText", "nullableText", "nullableText"], me, [asks.capability_id, caller.project_id, reader, query ?? null, request.from ?? null, request.all ?? false, request.of ?? null]);
  const after = cursor.decode(request.cursor);
  if (after && ((after[0] === null) !== (after[1] === null) || after[0] === null && after[2] === null))
    throw new ActionError("actions.input_invalid", "Invalid page cursor", { text_key: "common.error.invalid" });
  const afterMolis = after?.[0] !== null && after ? { at: after[0], session_id: after[1]! } : null, molisDone = Boolean(after && !afterMolis), afterOutside = after?.[2] ?? null;
  if (molisDone) {
    const outside = await outsideSessions(ports, caller, query, { ...outer, after: afterOutside });
    still(caller);
    readerOf(ports, caller);
    const nextOutside = outside.next && outside.next !== afterOutside ? outside.next : null;
    return { conversations: outside.found, next_cursor: nextOutside ? cursor.encode(null, null, nextOutside) : null, sources: outside.sources, trust: "untrusted" };
  }
  const { agents, adapter } = await ready(ports), all = await conversationsIn(ports, projects, agents, adapter), seen = await sight(ports, caller, reader, agents);
  const people = reader === "person" ? await discussionsIn(ports, caller, projects, query, new Map((await ports.partitions()).map(one => [one.project_id, one.display_name]))) : { places: [], rows: [] };
  const rows = [...all.rows, ...people.rows].sort(newestFirst).filter(row => !seen.own.has(row.session_id) && (!of || of.has(row.session_id)) && (!afterMolis || newestFirst(row, afterMolis) > 0));
  const passages = new Map<Row, readonly AgentFoundPassage[]>(), until = Date.now() + LOOK_MS;
  let next = 0, late = false;
  // One is always looked through to its end, however long that takes: the next answer goes on after it.
  const stop = () => caller.signal?.aborted === true || next > 0 && Date.now() > until;
  const lookThrough = async (row: Row): Promise<boolean> => {
    if (row.talk) { passages.set(row, []); return true; }
    // Who it answers to cannot be told, so neither can what was chosen for it.
    try { await seen.load([row.session_id]); } catch { row.place.unread += 1; return true; }
    if (!query) { if (seen.shows(row, lastOf(row))) passages.set(row, []); return true; }
    const { passages: said, unread, stopped } = await adapter.searchSession!(row.place.owner, { text: query, session_id: row.session_id, stop });
    if (stopped) return false;
    if (unread) row.place.unread += 1;
    const shown = said.filter(one => seen.shows(row, one) && excerpt(seen.words(one.text), query));
    if (shown.length) passages.set(row, shown);
    return true;
  };
  for (; next < rows.length && passages.size < limit; next += 1) if (stop() || !await lookThrough(rows[next]!)) { late = true; break; }
  caller.signal?.throwIfAborted();
  const whole = new Map(await Promise.all([...passages.keys()].map(async row => [row, reader === "person" ? null : await wholeOf(ports, adapter, seen.load, row)] as const)));
  const wantOutside = !request.from && !(of && passages.size >= of.size) && (!after || afterOutside !== null);
  const outside = !wantOutside ? undefined : await outsideSessions(ports, caller, query, { ...outer, after: afterOutside, ...(of ? { of: new Set([...of].filter(one => ![...passages.keys()].some(row => row.session_id === one))) } : {}) });
  // Asked once more as the answer is given: one put in 无痕, a memory forgotten or a project taken out while this looked is not told.
  const joined = await projectsFrom(ports, caller, reader, asks, request.all);
  still(caller);
  readerOf(ports, caller);
  const conversations = [...passages].flatMap(([row, said]): ConversationFound[] => {
    if (row.talk) return [{ conversation: row.session_id, discussion: true, title: row.title, with: row.place.name, project_id: row.project.id, project_title: row.project.title, last_activity_at: row.at,
      passages: query ? row.talk.lines.map(line => ({ ...lineSaid(line), ...excerpt(line.text, query) })) : [], more: query ? row.talk.more : 0, ...(row.subject ? { subject: row.subject } : {}) }];
    if (!joined.has(row.project.id) || !query && !seen.shows(row, lastOf(row))) return [];
    const shown = said.filter(one => seen.shows(row, one)).sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0)
      .flatMap((one): ConversationPassage[] => { const words = excerpt(seen.words(one.text), query!); return words ? [{ who: one.who, at: one.at, ...words, round: one.run_id }] : []; });
    if (query && !shown.length) return [];
    const title = seen.titleOf(row, whole.get(row)!);
    return [{ conversation: row.session_id, title: title ?? "", ...(title === "" ? { unnamed: true as const } : {}), with: row.place.name, project_id: row.project.id, project_title: row.project.title, last_activity_at: row.at, ...(row.archived ? { archived: true as const } : {}),
      passages: shown.slice(0, PASSAGES), more: Math.max(0, shown.length - PASSAGES), ...(row.subject ? { subject: row.subject } : {}), ...(row.surface ? { surface: row.surface } : {}) }];
  });
  const last = rows[next - 1], moreMolis = next < rows.length && last ? last : null, nextOutside = outside?.next && outside.next !== afterOutside ? outside.next : null;
  // Without words to look for, what it is called is all that is said of one: where that cannot be told, it was not read.
  if (!query && reader === "assistant") for (const [row, sessions] of whole) if (sessions === null) row.place.unread += 1;
  // Asked about these alone, what could not be read of others is no gap in the answer, unless one of these may be among it.
  const missing = of !== undefined && [...of].some(id => !all.rows.some(row => row.session_id === id)), asked = new Set(rows.map(row => row.place));
  const places = [...all.places.filter(place => joined.has(place.owner.project_id) && (!of || asked.has(place) || missing && place.unread > 0)), ...people.places];
  return { conversations: [...conversations, ...outside?.found ?? []].sort((a, b) => a.last_activity_at < b.last_activity_at ? 1 : a.last_activity_at > b.last_activity_at ? -1 : 0),
    next_cursor: moreMolis ? cursor.encode(moreMolis.at, moreMolis.session_id, nextOutside) : nextOutside ? cursor.encode(null, null, nextOutside) : null,
    sources: [...lookedThrough(places, late, new Set(rows.slice(next).map(row => row.place))), ...outside?.sources ?? []], trust: "untrusted" };
}

/** Its latest, where no words of it are looked at. */
const lastOf = ({ session_id, at }: Row): Said => ({ session_id, at, inputs: [] });
/**
 * Every session its title may have been found from: the conversation's own, and those of the works this one was handed on from, whose title came along.
 * With what was chosen for them read in; null where that cannot be told, and then the title is not told either.
 */
async function wholeOf(ports: ConversationPorts, adapter: AgentRuntimeAdapter, load: (sessions: readonly string[]) => Promise<void>, { session_id, work }: Pick<Row, "session_id" | "work">): Promise<readonly string[] | null> {
  try {
    const heads = [session_id], whole = new Set<string>();
    for (let at = work && ports.works().get(me, work).handoff?.source; at; ) { const { session_id: before, handoff } = ports.works().get(me, at); if (before) heads.push(before); at = handoff?.source; }
    for (const head of heads) {
      const sessions = (await adapter.sessionOf!(head))?.sessions;
      if (!sessions) return null;
      for (const one of sessions) whole.add(one);
    }
    await load([...whole]);
    return [...whole];
  } catch { return null; }
}

/** One line for each name: a plugin of several projects is one place to the person. */
function lookedThrough(all: readonly Place[], late: boolean, left: ReadonlySet<Place>): ConversationSource[] {
  const byName = new Map<string, Place[]>();
  for (const place of all) byName.set(place.name, [...byName.get(place.name) ?? [], place]);
  return [...byName].map(([name, some]) => some.some(place => place.unread) ? { name, looked: "partly" as const, reason: "unreadable" as const }
    : some.some(place => left.has(place)) ? { name, looked: "partly" as const, ...(late ? { reason: "time" as const } : {}) }
    : some.some(place => place.kept_here) ? { name, looked: "partly" as const, reason: "kept_here" as const } : { name, looked: "all" as const });
}

/** One that gives Molis no sessions is no gap in what was looked through: there is nothing the person could do about it. */
const UNREAD: ReadonlySet<ExternalSessionSourceState> = new Set(["reading", "needs_login", "version_unreadable", "failed"]);
const SPOKEN: Partial<Record<ExternalSessionEntryRole, ConversationPassage["who"]>> = { you: "person", tool: "ai" };
type Tool = ExternalSessionSourceSummary & { readonly unread?: number; readonly unreadable?: number };
/** What is so of each tool, by its own name: how much of it was looked through, and why not all. */
function toolLooked(tool: Tool, whole: boolean): ConversationSource {
  const at = { name: localizedToolName(tool.entry_id, tool.display_name), outside: tool.entry_id };
  if (tool.state === "not_allowed") return { ...at, looked: "not", reason: "not_allowed" };
  if (UNREAD.has(tool.state)) return { ...at, looked: tool.session_count ? "partly" : "not", reason: "unreadable" };
  if (tool.unread) return { ...at, looked: "partly", reason: "time", left: tool.unread };
  if (tool.unreadable) return { ...at, looked: "partly", reason: "unreadable" };
  return { ...at, looked: whole ? "all" : "partly", ...(tool.state === "complete" && !tool.session_count ? { empty: true as const } : {}) };
}
/**
 * The outside tools' sessions of the project asked from, or of every one for the person, by their owner's own search: what may be read there is
 * its to say, and it takes out keys itself. Those of the projects joined to the personal space are asked for there alone (`elsewhere`).
 */
async function outsideSessions(ports: ConversationPorts, caller: ActionCallContext, query: string | undefined, { limit, elsewhere, all = false, after = null, of }: { limit: number; elsewhere: boolean; all?: boolean; after?: string | null; of?: ReadonlySet<string> }): Promise<{ found: ConversationFound[]; next: string | null; sources: ConversationSource[] }> {
  const name = tryUiText("workbench.conversations.outside-tools") ?? "Outside tools", project_id = caller.project_id!, view = all ? "all" as const : "project" as const;
  const project_title = (await ports.partitions()).find(one => one.project_id === project_id)?.display_name ?? "";
  const row = (session_key: string, title: string | null, tool: { entry_id: string; display_name: string }, last_activity_at: string, passages: ConversationPassage[]): ConversationFound =>
    ({ conversation: session_key, outside: true, title: title ?? "", with: localizedToolName(tool.entry_id, tool.display_name), project_id, project_title: all ? "" : project_title, last_activity_at, passages, more: 0 });
  const looked = (tools: readonly Tool[], more: boolean): ConversationSource[] => {
    const whole = !more && (all || !elsewhere), given = tools.filter(tool => tool.state !== "unsupported");
    return given.length ? given.map(tool => toolLooked(tool, whole)) : [{ name, looked: whole ? "all" : "partly" }];
  };
  const signal = AbortSignal.any([AbortSignal.timeout(LOOK_MS * 2), ...(caller.signal ? [caller.signal] : [])]), client = bindActionClient(ports.clientFor(caller), () => ({ ...caller, signal }));
  try {
    if (of) {
      const found: ConversationFound[] = [], gaps = new Map<string, ConversationSource>(), until = Date.now() + LOOK_MS;
      let asked: string | null, next: string | null = null, sources: ConversationSource[];
      do {
        asked = next;
        const page: Awaited<ReturnType<typeof outsideSessions>> = await outsideSessions(ports, caller, query, { limit: CONVERSATIONS_FOUND_MAX, elsewhere, all, after: asked });
        found.push(...page.found.filter(one => of.has(one.conversation)));
        ({ next, sources } = page);
        for (const one of sources) if (one.reason === "time" || one.reason === "unreadable") gaps.set(one.outside ?? "", one);
      } while (next && next !== asked && found.length < of.size && Date.now() < until);
      // What one page could not look through, none of them did.
      return { found, next: null, sources: [...gaps.values(), ...sources.filter(one => !gaps.has(one.outside ?? ""))] };
    }
    if (!query) {
      const { sessions, sources, next_cursor } = await client.invoke(sessionsActions.list, { view, limit, cursor: after });
      return { found: sessions.map(one => row(one.session_key, one.title, one.tool, one.last_activity_at, [])), next: next_cursor, sources: looked(sources, Boolean(next_cursor)) };
    }
    const { hits, sources, next_cursor } = await client.invoke(sessionsActions.textSearch, { query, view, limit, cursor: after });
    return { sources: looked(sources, Boolean(next_cursor)), next: next_cursor,
      found: hits.map(hit => row(hit.session_key, hit.title, hit.tool, hit.last_activity_at, [{ who: SPOKEN[hit.role] ?? "ai", at: hit.at ?? hit.last_activity_at, text: hit.excerpt, round: hit.position, cut: true }])) };
  } catch (error) {
    caller.signal?.throwIfAborted();
    const kind = error instanceof ActionError ? error.kind : undefined;
    return { found: [], next: after, sources: [{ name, looked: "not", reason: kind === "forbidden" ? "not_allowed" : signal.aborted ? "time" : "unreadable" }] };
  }
}

/** How many entries of an outside session are read for each that is shown: the steps its tool took are among them, and left out. */
const STEPS_BETWEEN = 4;
/** An outside session read here, as its owner answers this caller. */
async function readOutside(ports: ConversationPorts, caller: ActionCallContext, { conversation, around, limit = ROUNDS_DEFAULT * 2 }: ConversationReadRequest): Promise<ConversationReadResult> {
  const { session, entries, older_cursor, newer_cursor } = await bindActionClient(ports.clientFor(caller), () => caller).invoke(sessionsActions.historyRead, { session_key: conversation, limit: Math.min(EXTERNAL_SESSION_HISTORY_MAX, limit * STEPS_BETWEEN), ...(around === undefined ? {} : { from: { around } }) });
  const spoken = entries.filter(one => SPOKEN[one.role] && one.text.trim()), asked = around === undefined ? entries.length : entries.findIndex(one => one.position === around);
  const middle = Math.max(0, spoken.filter(one => entries.indexOf(one) <= asked).length - 1), from = Math.max(0, Math.min(middle - Math.floor((limit - 1) / 2), spoken.length - limit));
  return { title: session.title ?? "", with: localizedToolName(session.tool.entry_id, session.tool.display_name),
    said: spoken.slice(from, from + limit).map((one): ConversationPassage => ({ who: SPOKEN[one.role]!, at: one.at ?? session.last_activity_at, text: one.text, round: one.position })),
    earlier: spoken[from - 1]?.position ?? (older_cursor ? entries[0]?.position ?? null : null), later: spoken[from + limit]?.position ?? (newer_cursor ? entries.at(-1)?.position ?? null : null), trust: "untrusted" };
}
/** A discussion, for the person alone. */
async function readDiscussion(ports: ConversationPorts, caller: ActionCallContext, { conversation, around, limit }: ConversationReadRequest): Promise<ConversationReadResult> {
  const [project_id = "", thread = ""] = conversation.startsWith(PEOPLE) ? conversation.slice(PEOPLE.length).split(":") : [];
  const { topic, lines, earlier, later } = await bindActionClient(ports.clientFor(caller), () => caller).invoke(discussionActions.around, { project_id, thread_id: thread || null, ...(around === undefined ? {} : { message_id: around }), ...(limit ? { limit } : {}) });
  return { title: topicOf(topic), with: tryUiText("workbench.provider.discussion") ?? "Discussion", said: lines.map(lineSaid), earlier, later, trust: "untrusted" };
}

/** What was said in one round, in order: the person's words, by the runtime's receipt of each, and the AI's answers. */
function saidIn(view: AgentRunView): AgentFoundPassage[] {
  const at = { session_id: view.ref.session_id, run_id: view.ref.run_id }, asked = view.original_input, began: AgentSaidInput[] = asked ? [{ session_id: asked.ref.session_id, kind: "original", input_id: asked.ref.input_id }] : [];
  const written = (said: readonly AgentSaidAnswer[] | undefined) => (said ?? []).map((one): AgentSaidInput => ({ session_id: at.session_id, kind: "answer", input_id: answerInputId(at.run_id, one) }));
  const added = view.turns.flatMap(({ steer, text, said }) => {
    const words = steer && steer.state !== "withdrawn" ? personalInputText(text, steer) : undefined;
    return steer && words?.trim() ? [{ id: steer.id, written: written(said), at: new Date(steer.accepted_at_ms ?? Date.parse(view.started_at)).toISOString(), text: words, input: { session_id: at.session_id, kind: "supplement", input_id: steer.id } as const }] : [];
  });
  const answers = [...began, ...added.flatMap(one => [one.input, ...one.written]), ...view.activity.flatMap(step => written(step.said))];
  return [...(asked?.written_by === "person" && !view.frozen.continued_from ? [{ ...at, who: "person" as const, inputs: began, at: asked.occurred_at, text: asked.text }] : []),
    ...view.turns.flatMap((turn): AgentFoundPassage[] => {
      if (turn.kind === "assistant") return turn.text.trim() ? [{ ...at, who: "ai", inputs: answers, at: view.started_at, text: turn.text }] : [];
      const words = added.find(one => one.id === turn.steer?.id);
      return words ? [{ ...at, who: "person", inputs: [words.input, ...words.written], at: words.at, text: words.text }] : [];
    })];
}

/** Whose this conversation is, where it is one that may be asked for here. */
function whoseIs(ports: ConversationPorts, projects: ReadonlySet<string>, { owner, session_id, title }: { owner: AgentSessionOwner; session_id: string; title: string }): { with: string; title: string; work?: string } | undefined {
  if (!projects.has(owner.project_id) || owner.actor_id !== me) return undefined;
  if (owner.plugin_id === ASSISTANT_PLUGIN_ID) {
    const work = ports.works().ofSession(me, session_id);
    return work && isTalk(work) ? { with: assistants(owner.project_id).name, title: work.title, work: work.work_id } : undefined;
  }
  const manifest = ports.manifests(owner.project_id).find(one => one.plugin_uuid === owner.plugin_id);
  const carried = ports.works().carriedIn(me, session_id);
  return manifest && { with: ports.nameOf(manifest), title, ...(carried ? { work: carried.work_id } : {}) };
}

export async function readConversation(ports: ConversationPorts, caller: ActionCallContext, request: ConversationReadRequest): Promise<ConversationReadResult> {
  const reader = readerOf(ports, caller);
  if (request.all && reader !== "person") throw refused("Only the person asks for every project at once", "common.error.forbidden");
  if (request.discussion && reader !== "person") throw refused("Only the person reads discussions here", "common.error.forbidden");
  if (request.outside || request.discussion) {
    const read = await (request.outside ? readOutside : readDiscussion)(ports, caller, request);
    still(caller);
    readerOf(ports, caller);
    return read;
  }
  const { agents, adapter } = await ready(ports), asks = { capability_id: conversationActions.read.capability_id, provider_id: CONVERSATIONS_PROVIDER_ID };
  const missing = () => new ActionError("conversations.not_found", "No such earlier conversation here", { kind: "not_found", text_key: "workbench.conversations.error.missing" });
  /** A record that cannot be read is not one that is not there. */
  const kept = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); }
    catch (error) { caller.signal?.throwIfAborted(); hostLog.warn("agent-host", "conversation_unread", error); throw new ActionError("actions.service_unavailable", "This conversation's record cannot be read", { text_key: "common.error.unavailable" }); }
  };
  const seen = await sight(ports, caller, reader, agents), one = seen.own.has(request.conversation) ? undefined : await kept(() => adapter.sessionOf!(request.conversation));
  const found = one && whoseIs(ports, await projectsFrom(ports, caller, reader, asks, request.all), one);
  if (!found) throw missing();
  const rounds: { session_id: string; run_id: string }[] = [];
  // One that went on in a fresh session is read as the one conversation it is, back to where its record can be read.
  let cut = false;
  for (let at: string | undefined = one.session_id; at; ) {
    const ref: AgentSessionRef = { runtime_id: RUNTIME, session_id: at };
    const session: AgentSessionView | undefined = await kept(() => adapter.readSession(ref)).catch(error => { if (ref.session_id === one.session_id) throw error; cut = true; return undefined; });
    rounds.unshift(...session?.runs ?? []);
    at = session?.continues?.session_id;
  }
  const size = Math.min(request.limit ?? ROUNDS_DEFAULT, CONVERSATION_ROUNDS_MAX), middle = request.around === undefined ? rounds.length - 1 : rounds.findIndex(round => round.run_id === request.around);
  if (request.around !== undefined && middle < 0) throw missing();
  const from = Math.max(0, Math.min(middle - Math.floor((size - 1) / 2), rounds.length - size)), said: AgentFoundPassage[] = [];
  for (const run of rounds.slice(from, from + size)) { caller.signal?.throwIfAborted(); said.push(...saidIn(await kept(() => adapter.read(run)))); }
  await kept(() => seen.load([one.session_id]));
  const whole = reader === "person" ? null : await wholeOf(ports, adapter, seen.load, { session_id: one.session_id, ...(found.work ? { work: found.work } : {}) });
  const projects = await projectsFrom(ports, caller, reader, asks, request.all);
  still(caller);
  readerOf(ports, caller);
  const now = whoseIs(ports, projects, one);
  if (!now || !seen.shows(now, { session_id: one.session_id, at: new Date().toISOString(), inputs: [] })) throw missing();
  return { title: seen.titleOf(now, whole) ?? "", with: now.with, said: said.filter(words => seen.shows(now, words)).map(words => ({ who: words.who, at: words.at, text: seen.words(words.text), round: words.run_id })),
    earlier: rounds[from - 1]?.run_id ?? null, later: rounds[from + size]?.run_id ?? null, ...(cut ? { beginning_unread: true as const } : {}), trust: "untrusted" };
}

export function conversationsProvider(ports: ConversationPorts): ActionProviderRegistration {
  return { provider: { provider_id: CONVERSATIONS_PROVIDER_ID, title: "Earlier conversations", title_text: { owner: "workbench", key: "workbench.provider.conversations" }, kind: "system" },
    definitions: Object.values(conversationActions), handlers: [
      { ...bindActionHandler(conversationActions.search, (input, caller) => searchConversations(ports, caller, input)), availability: conversationsAvailability },
      { ...bindActionHandler(conversationActions.read, (input, caller) => readConversation(ports, caller, input)), availability: conversationsAvailability },
    ] };
}
