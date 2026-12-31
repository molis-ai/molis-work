import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { conversationActions, CONVERSATIONS_FOUND_MAX, CONVERSATIONS_PROVIDER_ID, type ConversationSearchResult } from "@molis-ai/molis-work-contracts/services/conversations";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ASSISTANT_WORK_KIND, incognitoOnce, rememberingOf, type AssistantStore, type ToldNames } from "@molis-ai/molis-work-service-assistant";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import { owned } from "./conversations.js";
import { conversationKinds } from "./relation-ports.js";

/**
 * What the Assistant that asks may be told these conversations are called, by session. Asked as the round that asks, so what it may not be shown, or
 * whether it may be shown anything from before, is decided where a search for earlier conversations decides it (S-conversations-search). One that may
 * not be told is not in it and nothing says so, one that has no name yet is there without one; `unread` is that some could not be looked at, or not in time.
 */
export async function toldConversationNames(client: Pick<ActionClient, "invoke">, caller: ActionCallContext, sessions: readonly string[]): Promise<ToldNames> {
  const names = new Map<string, string>();
  let unread = false;
  for (let at = 0; at < sessions.length; at += CONVERSATIONS_FOUND_MAX) {
    let found: ConversationSearchResult;
    try {
      found = await client.invoke({ ...caller, query_only: true }, { capability_id: conversationActions.search.capability_id, provider_id: CONVERSATIONS_PROVIDER_ID },
        { of: sessions.slice(at, at + CONVERSATIONS_FOUND_MAX), from: "molis" }) as ConversationSearchResult;
    } catch (error) {
      caller.signal?.throwIfAborted();
      if (error instanceof ActionError && error.code === "actions.forbidden") return { names: new Map(), unread: false };
      if (error instanceof ActionError && error.code === "actions.service_unavailable") return { names, unread: true };
      throw error;
    }
    for (const { conversation, title, unnamed } of found.conversations) if (title || unnamed) names.set(conversation, title);
    unread ||= found.sources.some(source => source.reason === "unreadable");
    // Its time was up before it was through: the rest is not begun.
    if (found.next_cursor !== null) return { names, unread: true };
  }
  return { names, unread };
}

/** Something that stands on another project's line (`kind`), or only what is opened there. `surface`: whose page it opens on. `resting`: it stands there by its name alone. */
export interface LinePlace { readonly project_id: string; readonly id: string; readonly title: string; readonly resting: boolean; readonly kind?: string; readonly surface?: string }
export interface ToldConversations {
  /** What it may be called, asked as the answer is given: `null` where it is a conversation that may not be told, nothing where it is none. */
  name(place: LinePlace): string | null | undefined;
  /** It is not told because it could not be looked at. */
  unread(place: LinePlace): boolean;
}
interface NamesPorts {
  readonly works: () => Pick<AssistantStore, "list" | "get">;
  readonly memory: () => Pick<MemoryService, "conversationState"> | undefined;
  readonly agents: () => Promise<AgentHost | undefined>;
  /** Every plugin this Home knows, also one that is off or gone by now: what was kept of a line may be of it. */
  readonly manifests: () => readonly PluginManifest[];
  readonly clientFor: (caller: ActionCallContext) => Pick<ActionClient, "invoke">;
}
/** A conversation a place is of: the sessions it is kept in, what it is called there, and whether it may still be told. */
interface Talk { readonly sessions: readonly string[]; named(told: string, title: string): string; still(): boolean }
const me = LOCAL_PERSON_ACTOR_ID, keyOf = (project_id: string, plugin_id: string, id: string) => JSON.stringify([project_id, plugin_id, id]);

/**
 * The same for what stands on other projects' lines. A part the Assistant handed out has no conversation of the person's: it is told where the one it
 * is done for is. One of the Assistant's that rests goes by its name alone, so where that is only what the person wrote first there is none. One with a
 * plugin's AI goes by the name its plugin gives it, where that may be told. Nothing is opened or started for it.
 */
export function conversationNames(ports: NamesPorts) {
  return async (caller: ActionCallContext, asked: readonly LinePlace[]): Promise<ToldConversations> => {
    const manifests = ports.manifests(), known = new Set(manifests.map(({ plugin_uuid }) => plugin_uuid)), kinds = conversationKinds(manifests), byKind = new Map([...kinds].map(([plugin_id, { kind }]) => [kind, plugin_id]));
    /** Whose conversation it would be: the Assistant's, or a plugin's. `null`: of a plugin nobody knows any more, so nobody can say whether it is one. */
    const whose = ({ kind, surface }: LinePlace): string | null | undefined => {
      if (kind === undefined ? surface === "assistant" : kind === ASSISTANT_WORK_KIND) return ASSISTANT_PLUGIN_ID;
      const plugin_id = kind === undefined ? kinds.has(surface!) ? surface : undefined : byKind.get(kind);
      return plugin_id ?? (isUuid(surface) && !known.has(surface) ? null : undefined);
    };
    const placed = asked.flatMap(place => { const plugin_id = whose(place); return typeof plugin_id === "string" ? [{ ...place, plugin_id }] : []; });
    if (!placed.length) return { name: place => whose(place) === null ? null : undefined, unread: () => false };
    const talks = assistantTalks(ports, placed.filter(({ plugin_id }) => plugin_id === ASSISTANT_PLUGIN_ID)), theirs = placed.filter(({ plugin_id }) => plugin_id !== ASSISTANT_PLUGIN_ID);
    const { found, whole } = theirs.length ? await pluginTalks(ports, theirs) : { found: new Map<string, Talk>(), whole: () => true };
    for (const [key, talk] of found) talks.set(key, talk);
    const wanted = new Set(placed.flatMap(({ project_id, plugin_id, id }) => talks.get(keyOf(project_id, plugin_id, id))?.sessions ?? []));
    const { names, unread } = await toldConversationNames(ports.clientFor(caller), caller, [...wanted]);
    const talkAt = (place: LinePlace, plugin_id: string) => talks.get(keyOf(place.project_id, plugin_id, place.id)), isTold = ({ sessions }: Talk) => sessions.every(session => names.has(session));
    return {
      name: place => {
        const plugin_id = whose(place);
        if (typeof plugin_id !== "string") return plugin_id;
        const talk = talkAt(place, plugin_id);
        // What a plugin's page opens need not be a conversation: it is none where all of them were seen.
        if (!talk) return place.kind === undefined && plugin_id !== ASSISTANT_PLUGIN_ID && whole(place.project_id, plugin_id) ? undefined : null;
        return isTold(talk) && talk.still() ? talk.named(names.get(talk.sessions[0]!)!, place.title) || null : null;
      },
      unread: place => {
        const plugin_id = whose(place);
        if (typeof plugin_id !== "string") return false;
        const talk = talkAt(place, plugin_id);
        return talk ? unread && !isTold(talk) : plugin_id !== ASSISTANT_PLUGIN_ID && !whole(place.project_id, plugin_id);
      },
    };
  };
}

function assistantTalks({ works, memory }: NamesPorts, asked: readonly LinePlace[]): Map<string, Talk> {
  const talks = new Map<string, Talk>();
  if (!asked.length) return talks;
  const all = works().list(me, { archived: "any" }), known = new Map(all.map(work => [work.work_id, work]));
  for (const { project_id, id, resting } of asked) {
    const work = known.get(id), part = work?.delegated_by, talk = part ? all.find(one => !one.delegated_by && one.taskboard_id === part.taskboard_id) : work;
    const session = talk?.session_id ?? (talk?.executor.kind === "plugin" ? talk.executor.runtime_session_id : undefined);
    if (!work || !talk || !session || resting && talk.title_is_words) continue;
    talks.set(keyOf(project_id, ASSISTANT_PLUGIN_ID, id), { sessions: [session], named: told => part ? work.title : told, still: () => {
      try { return !incognitoOnce(rememberingOf(works().get(me, talk.work_id), memory(), me)); }
      catch (error) { if (error instanceof ActionError && error.code === "assistant.not_found") return false; throw error; }
    } });
  }
  return talks;
}

/** `whole`: every conversation with that plugin's AI there was seen, and what its plugin knows it by. */
async function pluginTalks({ agents, manifests, memory }: NamesPorts, asked: readonly (LinePlace & { readonly plugin_id: string })[]): Promise<{ found: Map<string, Talk>; whole(project_id: string, plugin_id: string): boolean }> {
  const host = await agents(), adapter = host?.runs("prologue") ? host.adapter("prologue") : undefined, sessionsOf = new Map<string, string[]>();
  if (!host || !adapter?.sessionsOf) return { found: new Map(), whole: () => false };
  const kinds = conversationKinds(manifests()), owners = new Map(asked.map(({ project_id, plugin_id }) => [keyOf(project_id, plugin_id, ""), owned(project_id, plugin_id)]));
  const { sessions, damaged } = await adapter.sessionsOf(...owners.values());
  const gaps = new Set<string>();
  for (const one of sessions) {
    const { owner: { project_id, plugin_id }, session_id } = one, id = "unreadable" in one ? undefined : kinds.get(plugin_id)?.by_session ? session_id : host.conversation(session_id)?.item_id;
    if (id === undefined) { gaps.add(keyOf(project_id, plugin_id, "")); continue; }
    const key = keyOf(project_id, plugin_id, id);
    sessionsOf.set(key, [...sessionsOf.get(key) ?? [], session_id]);
  }
  return { whole: (project_id, plugin_id) => damaged === 0 && !gaps.has(keyOf(project_id, plugin_id, "")), found: new Map([...sessionsOf].map(([key, sessions]) => [key, { sessions, named: (_told, title) => redactSecrets(title), still: () => sessions.every(session => !incognitoOnce(memory()?.conversationState(me, session))) }])) };
}
