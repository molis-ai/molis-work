import { ActionError, bindActionClient, bindActionHandler, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, pluginBehind, requireSynchronous, type ActionCallContext, type ActionClient, type ActionProviderRegistration, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentFoundPassage, AgentRunView, AgentRuntimeAdapter, AgentSessionOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { CONVERSATION_ROUNDS_MAX, CONVERSATIONS_PROVIDER_ID, conversationActions, type ConversationFound, type ConversationPassage, type ConversationReadRequest, type ConversationReadResult, type ConversationSearchRequest, type ConversationSearchResult, type ConversationSource } from "@molis-ai/molis-work-contracts/services/conversations";
import { sessionsActions, type ExternalSessionEntryRole } from "@molis-ai/molis-work-contracts/services/sessions";
import { pageCursor, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead, cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ASSISTANT_WORK_KIND, workPartition, type AssistantStore } from "@molis-ai/molis-work-service-assistant";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import { overviewReaderKind } from "@molis-ai/molis-work-service-search";
import { joinedNow, type JoinedPorts } from "./elsewhere.js";
import { conversationKinds } from "./relation-ports.js";

/**
 * Searching what was said in earlier conversations (116-4, decision 136), where the runtime keeps it: the person, or their own Assistant for them. In a
 * project, that project's; in the personal space, also those of the projects the person joined to it, by the one switch there is. The Assistant is
 * not shown what was said in 无痕, nor a message a forgotten memory rests on, nor what answered it; and nothing at all from a conversation that is to
 * use nothing from before. No plugin and no outside tool reads here.
 */
export interface ConversationPorts extends JoinedPorts {
  readonly works: () => Pick<AssistantStore, "list" | "ofSession">;
  readonly agents: () => Promise<AgentHost | undefined>;
  readonly memory: () => Pick<MemoryService, "mayBeShownLater" | "conversation" | "conversationState"> | undefined;
  /** The plugins with an AI a project has on, by their Manifests: nothing is started for it. */
  readonly manifests: (projectId: string) => readonly PluginManifest[];
  readonly nameOf: (manifest: PluginManifest) => string;
  /** The caller's own client: outside sessions are asked for as the caller, under their own switches. */
  readonly clientFor: (caller: ActionCallContext) => ActionClient;
}

const RUNTIME = "prologue";
/** How long one answer may look, how many conversations it looks through between two glances at the clock, and what it says of each. */
const LOOK_MS = 4_000, AT_ONCE = 25, FOUND_DEFAULT = 10, PASSAGES = 3, EXCERPT_CHARS = 160, ROUNDS_DEFAULT = 3;

interface Place { readonly name: string; readonly owner: AgentSessionOwner; rows: Row[]; unread: number }
interface Row { readonly session_id: string; readonly title: string; readonly at: string; readonly archived?: true; readonly subject?: ActionSubject; readonly place: Place; readonly project: { readonly id: string; readonly title: string } }
type Reader = "person" | "assistant";

const refused = (reason: string, text_key: string) => new ActionError("actions.forbidden", reason, { text_key });
export const conversationReader = (caller: ActionCallContext): Reader | null => caller.project_id && !pluginBehind(caller) ? overviewReaderKind(caller) : null;
export const conversationsAvailability = (caller: ActionCallContext) => conversationReader(caller) ? { available: true } as const
  : { available: false, code: "actions.forbidden", reason: "Only the person and their own Assistant search earlier conversations", text_key: "common.error.forbidden" } as const;

function readerOf(ports: ConversationPorts, caller: ActionCallContext): Reader {
  const reader = conversationReader(caller);
  if (!reader) throw refused("Only the person and their own Assistant search earlier conversations", "common.error.forbidden");
  if (reader === "assistant") {
    const session = caller.runtime_session_id, memory = ports.memory();
    // What was chosen in this conversation cannot be told: it may be to use nothing from before.
    if (!memory || !session) throw new ActionError("actions.service_unavailable", "This conversation's choices cannot be read", { text_key: "common.error.unavailable" });
    if (memory.conversation(LOCAL_PERSON_ACTOR_ID, session).no_earlier || ports.works().ofSession(LOCAL_PERSON_ACTOR_ID, session)?.remembering?.no_earlier)
      throw refused("The person chose to use nothing from before in this conversation", "workbench.conversations.error.nothing-earlier");
  }
  return reader;
}

/** Every conversation this reader may be told of, the latest first, by whose it is. */
async function places(ports: ConversationPorts, caller: ActionCallContext, reader: Reader, agents: AgentHost, adapter: AgentRuntimeAdapter): Promise<Place[]> {
  const here = caller.project_id!, titles = new Map((await ports.partitions()).map(one => [one.project_id, one.display_name]));
  const projects = here === PERSONAL_SPACE_PROJECT_ID ? [here, ...(await joinedNow(ports, caller, reader, conversationActions.search.capability_id)).joined] : [here];
  const works = ports.works().list(LOCAL_PERSON_ACTOR_ID, { archived: "any" }), found: Place[] = [];
  for (const id of projects) {
    const project = { id, title: titles.get(id) ?? "" }, owned = (plugin_id: string, install_id: string): AgentSessionOwner => ({ project_id: id, plugin_id, install_id, actor_id: LOCAL_PERSON_ACTOR_ID });
    const mine: Place = { name: tryUiText("workbench.memory.consumer.assistant") ?? "Assistant", owner: owned(ASSISTANT_PLUGIN_ID, ASSISTANT_INSTALL_ID), rows: [], unread: 0 };
    // A part it handed out, an answer written under something and a space being arranged are no conversations of the person's with it.
    for (const work of works) if (workPartition(work) === id && work.session_id && !work.delegated_by && !work.reply_target && !work.arrangement)
      mine.rows.push({ session_id: work.session_id, title: work.title, at: work.updated_at, ...(work.archived ? { archived: true as const } : {}), subject: { kind: ASSISTANT_WORK_KIND, id: work.work_id }, place: mine, project });
    found.push(mine);
    const manifests = ports.manifests(id), kinds = conversationKinds(manifests);
    for (const manifest of manifests) {
      const place: Place = { name: ports.nameOf(manifest), owner: owned(manifest.plugin_uuid, manifest.plugin_uuid), rows: [], unread: 0 }, kind = kinds.get(manifest.plugin_uuid);
      const { sessions, damaged } = await adapter.sessionsOf!(place.owner);
      place.unread = damaged;
      for (const one of sessions) {
        if ("unreadable" in one) { place.unread += 1; continue; }
        const item = kind && (kind.by_session ? one.session_id : agents.conversation(one.session_id)?.item_id);
        place.rows.push({ session_id: one.session_id, title: one.title, at: one.changed_at, ...(one.archived ? { archived: true as const } : {}), ...(item ? { subject: { kind: kind.kind, id: item } } : {}), place, project });
      }
      if (place.rows.length || place.unread) found.push(place);
    }
  }
  return found;
}

const newestFirst = (a: { at: string; session_id: string }, b: { at: string; session_id: string }) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.session_id < b.session_id ? 1 : -1;

/** What this reader is not to be told of, asked again as the answer is given. The person is told everything. */
async function sight(ports: ConversationPorts, caller: ActionCallContext, reader: Reader, agents: AgentHost, rows: readonly Row[]) {
  if (reader === "person") return { rows, shows: () => true, titleOf: (row: Pick<Row, "title">) => row.title, words: (text: string) => text };
  const memory = ports.memory()!, actor_id = LOCAL_PERSON_ACTOR_ID, asking = caller.runtime_session_id!, own = new Set([asking, ...await agents.allAbove(asking)]);
  // A choice made for a conversation holds in what works for it and branched off it: who that is is loaded first, or the choice would not be seen.
  for (const { session_id } of rows) await agents.allAbove(session_id);
  const shows = (said: Pick<AgentFoundPassage, "session_id" | "at" | "input">) => memory.mayBeShownLater({ actor_id, session_id: said.session_id, at: said.at, ...(said.input ? { input: said.input } : {}) });
  return {
    rows: rows.filter(row => !own.has(row.session_id) && shows(row)), shows, words: redactSecrets,
    // The title was found from its beginning, which may have been in 无痕.
    titleOf: (row: Row) => memory.conversationState(actor_id, row.session_id).ended_at ? "" : redactSecrets(row.title),
  };
}

function excerpt(text: string, query: string): Pick<ConversationPassage, "text" | "cut"> | undefined {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return undefined;
  const rest = cutTail(text, text.length - Math.max(0, at - EXCERPT_CHARS)), shown = cutHead(rest, EXCERPT_CHARS * 2 + query.length);
  return { text: shown, ...(shown.length < text.length ? { cut: true as const } : {}) };
}

async function ready(ports: ConversationPorts): Promise<{ agents: AgentHost; adapter: AgentRuntimeAdapter }> {
  const agents = await ports.agents(), adapter = agents?.runs(RUNTIME) ? agents.adapter(RUNTIME) : undefined;
  if (!agents || !adapter?.searchSessions || !adapter.sessionsOf) throw new ActionError("actions.service_unavailable", "Conversations cannot be read now", { text_key: "common.error.unavailable" });
  return { agents, adapter };
}

const still = (caller: ActionCallContext) => { caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.()); };

export async function searchConversations(ports: ConversationPorts, caller: ActionCallContext, request: ConversationSearchRequest): Promise<ConversationSearchResult> {
  const reader = readerOf(ports, caller), until = Date.now() + LOOK_MS, query = request.query?.trim(), limit = request.limit ?? FOUND_DEFAULT;
  const cursor = pageCursor(["text", "text"], LOCAL_PERSON_ACTOR_ID, [conversationActions.search.capability_id, caller.project_id, reader, query ?? null]), after = cursor.decode(request.cursor);
  const { agents, adapter } = await ready(ports), all = await places(ports, caller, reader, agents, adapter), seen = await sight(ports, caller, reader, agents, all.flatMap(place => place.rows));
  const rows = [...seen.rows].sort(newestFirst).filter(row => !after || newestFirst(row, { at: after[0], session_id: after[1] }) > 0);
  const passages = new Map<string, AgentFoundPassage[]>(), found: Row[] = [], stop = () => caller.signal?.aborted === true || Date.now() > until;
  let next = 0, late = false;
  while (next < rows.length && found.length < limit && !late) {
    const batch = rows.slice(next, next + (query ? AT_ONCE : limit - found.length));
    if (query) {
      const owners = new Map(batch.map(row => [row.place, batch.filter(one => one.place === row.place).map(one => one.session_id)]));
      for (const [place, session_ids] of owners) {
        const answer = await adapter.searchSessions!(place.owner, { text: query, session_ids, stop });
        place.unread += answer.unread.length; late ||= answer.stopped;
        for (const one of answer.passages) if (seen.shows(one)) passages.set(one.conversation, [...passages.get(one.conversation) ?? [], one]);
      }
      caller.signal?.throwIfAborted();
      // Stopped half way through these, they are looked through again next time, unless that would be to go nowhere.
      if (late && next > 0) break;
    }
    for (const row of batch) {
      if (found.length >= limit) break;
      next += 1;
      if (!query || passages.get(row.session_id)?.some(one => excerpt(seen.words(one.text), query))) found.push(row);
    }
  }
  const outside = after ? undefined : await outsideSessions(ports, caller, query, limit, until);
  // Asked once more in the tick the answer is given: one put in 无痕, or a memory forgotten, while this looked is not told.
  still(caller);
  readerOf(ports, caller);
  const conversations = found.flatMap((row): ConversationFound[] => {
    if (reader === "assistant" && !seen.shows(row)) return [];
    const said = (passages.get(row.session_id) ?? []).filter(seen.shows).sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0)
      .flatMap((one): ConversationPassage[] => { const shown = excerpt(seen.words(one.text), query!); return shown ? [{ who: one.who, at: one.at, ...shown, round: one.run_id }] : []; });
    if (query && !said.length) return [];
    return [{ conversation: row.session_id, title: seen.titleOf(row), with: row.place.name, project_id: row.project.id, project_title: row.project.title, last_activity_at: row.at, ...(row.archived ? { archived: true as const } : {}),
      passages: said.slice(0, PASSAGES), more: Math.max(0, said.length - PASSAGES), ...(row.subject ? { subject: row.subject } : {}) }];
  });
  const last = rows[next - 1], more = next < rows.length && last;
  return { conversations: [...conversations, ...outside?.found ?? []].sort((a, b) => a.last_activity_at < b.last_activity_at ? 1 : a.last_activity_at > b.last_activity_at ? -1 : 0),
    next_cursor: more ? cursor.encode(last.at, last.session_id) : null,
    sources: [...lookedThrough(all, late, new Set(rows.slice(next).map(row => row.place))), ...outside ? [outside.source] : []], trust: "untrusted" };
}

/** One line for each name: a plugin of several projects is one place to the person. */
function lookedThrough(all: readonly Place[], late: boolean, left: ReadonlySet<Place>): ConversationSource[] {
  const byName = new Map<string, Place[]>();
  for (const place of all) byName.set(place.name, [...byName.get(place.name) ?? [], place]);
  return [...byName].map(([name, some]) => some.some(place => place.unread) ? { name, looked: "partly" as const, reason: "unreadable" as const }
    : some.some(place => left.has(place)) ? { name, looked: "partly" as const, ...(late ? { reason: "time" as const } : {}) } : { name, looked: "all" as const });
}

const SPOKEN: Partial<Record<ExternalSessionEntryRole, ConversationPassage["who"]>> = { you: "person", tool: "ai" };
/** The outside tools' sessions of this project, by their owner's own search: what may be read there is its to say, and it takes out keys itself. */
async function outsideSessions(ports: ConversationPorts, caller: ActionCallContext, query: string | undefined, limit: number, until: number): Promise<{ found: ConversationFound[]; source: ConversationSource }> {
  const name = tryUiText("workbench.conversations.outside-tools") ?? "Outside tools", project_id = caller.project_id!;
  const project_title = (await ports.partitions()).find(one => one.project_id === project_id)?.display_name ?? "";
  const row = (session_key: string, title: string | null, tool: { display_name: string }, last_activity_at: string, passages: ConversationPassage[]): ConversationFound =>
    ({ conversation: session_key, outside: true, title: title ?? "", with: tool.display_name, project_id, project_title, last_activity_at, passages, more: 0 });
  const signal = AbortSignal.any([AbortSignal.timeout(Math.max(1, until - Date.now()) + LOOK_MS), ...(caller.signal ? [caller.signal] : [])]), client = bindActionClient(ports.clientFor(caller), () => ({ ...caller, signal }));
  try {
    if (!query) {
      const { sessions } = await client.invoke(sessionsActions.list, { view: "project", limit });
      return { found: sessions.map(one => row(one.session_key, one.title, one.tool, one.last_activity_at, [])), source: { name, looked: "all" } };
    }
    const { hits, unread, more } = await client.invoke(sessionsActions.textSearch, { query, view: "project", limit });
    return { source: unread || more ? { name, looked: "partly", ...(unread ? { reason: "time" as const } : {}) } : { name, looked: "all" },
      found: hits.map(hit => row(hit.session_key, hit.title, hit.tool, hit.last_activity_at, [{ who: SPOKEN[hit.role] ?? "ai", at: hit.at ?? hit.last_activity_at, text: hit.excerpt, round: hit.position, cut: true }])) };
  } catch (error) {
    caller.signal?.throwIfAborted();
    const kind = error instanceof ActionError ? error.kind : undefined;
    return { found: [], source: { name, looked: "not", reason: kind === "forbidden" ? "not_allowed" : signal.aborted ? "time" : "unreadable" } };
  }
}

/** What was said in one round, in order: the person's words, by the runtime's receipt of each, and the AI's answers. */
function saidIn(view: AgentRunView, session_id: string): AgentFoundPassage[] {
  const at = { conversation: session_id, session_id, run_id: view.ref.run_id }, asked = view.original_input?.written_by === "person" ? view.original_input : undefined;
  const opening = asked && { kind: "original" as const, input_id: asked.ref.input_id };
  return [...(asked && !view.frozen.continued_from ? [{ ...at, who: "person" as const, input: opening!, at: asked.occurred_at, text: asked.text }] : []),
    ...view.turns.flatMap((turn): AgentFoundPassage[] => {
      if (turn.kind === "assistant") return turn.text.trim() ? [{ ...at, who: "ai", ...(opening ? { input: opening } : {}), at: view.started_at, text: turn.text }] : [];
      const words = turn.steer && turn.steer.state !== "withdrawn" ? personalInputText(turn.text, turn.steer) : undefined;
      return words?.trim() ? [{ ...at, who: "person", input: { kind: "supplement", input_id: turn.steer!.id }, at: new Date(turn.steer!.accepted_at_ms ?? Date.parse(view.started_at)).toISOString(), text: words }] : [];
    })];
}

export async function readConversation(ports: ConversationPorts, caller: ActionCallContext, request: ConversationReadRequest): Promise<ConversationReadResult> {
  const reader = readerOf(ports, caller), { agents, adapter } = await ready(ports), all = await places(ports, caller, reader, agents, adapter);
  const seen = await sight(ports, caller, reader, agents, all.flatMap(place => place.rows)), row = seen.rows.find(one => one.session_id === request.conversation);
  const missing = () => new ActionError("conversations.not_found", "No such earlier conversation here", { kind: "not_found", text_key: "workbench.conversations.error.missing" });
  if (!row) throw missing();
  const rounds: { session_id: string; run_id: string }[] = [];
  // One that went on in a fresh session is read as the one conversation it is.
  for (let at: string | undefined = row.session_id; at; ) { const session = await adapter.readSession({ runtime_id: RUNTIME, session_id: at }); rounds.unshift(...session.runs); at = session.continues?.session_id; }
  const size = Math.min(request.limit ?? ROUNDS_DEFAULT, CONVERSATION_ROUNDS_MAX), middle = request.around === undefined ? rounds.length - 1 : rounds.findIndex(one => one.run_id === request.around);
  if (request.around !== undefined && middle < 0) throw missing();
  const from = Math.max(0, Math.min(middle - Math.floor((size - 1) / 2), rounds.length - size)), taken = rounds.slice(from, from + size), said: AgentFoundPassage[] = [];
  for (const run of taken) { caller.signal?.throwIfAborted(); said.push(...saidIn(await adapter.read(run), run.session_id)); }
  still(caller);
  readerOf(ports, caller);
  if (reader === "assistant" && !seen.shows(row)) throw missing();
  return { title: seen.titleOf(row), with: row.place.name, said: said.filter(seen.shows).map(one => ({ who: one.who, at: one.at, text: seen.words(one.text), round: one.run_id })),
    earlier: rounds[from - 1]?.run_id ?? null, later: rounds[from + size]?.run_id ?? null, trust: "untrusted" };
}

export function conversationsProvider(ports: ConversationPorts): ActionProviderRegistration {
  return { provider: { provider_id: CONVERSATIONS_PROVIDER_ID, title: "Earlier conversations", title_text: { owner: "workbench", key: "workbench.provider.conversations" }, kind: "system" },
    definitions: Object.values(conversationActions), handlers: [
      { ...bindActionHandler(conversationActions.search, (input, caller) => searchConversations(ports, caller, input)), availability: conversationsAvailability },
      { ...bindActionHandler(conversationActions.read, (input, caller) => readConversation(ports, caller, input)), availability: conversationsAvailability },
    ] };
}
