import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { conversationActions, CONVERSATIONS_FOUND_MAX, CONVERSATIONS_PROVIDER_ID, type ConversationSearchResult } from "@molis-ai/molis-work-contracts/services/conversations";
import { incognitoOnce, rememberingOf, type AssistantStore, type StoredWork, type ToldNames } from "@molis-ai/molis-work-service-assistant";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";

/**
 * What the Assistant that asks may be told these conversations are called, by session. Asked as the round that asks, so what it may not be shown, or
 * whether it may be shown anything from before, is decided where a search for earlier conversations decides it (S-conversations-search). One that may
 * not be told is not in it and nothing says so; `unread` is that some could not be looked at, or not in time.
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
    for (const { conversation, title } of found.conversations) if (title) names.set(conversation, title);
    unread ||= found.sources.some(source => source.reason === "unreadable");
    // Its time was up before it was through: the rest is not begun.
    if (found.next_cursor !== null) return { names, unread: true };
  }
  return { names, unread };
}

/** `still`: one that is named may be told now, asked with nothing awaited after it. */
export interface ToldConversations extends ToldNames { still(id: string): boolean }
/**
 * The same for conversations as another project's line has them, by the work. A part that was handed out has no conversation of the person's: it is told
 * where the one it is done for is. One that rests goes by its name alone, so where that is only what the person wrote first there is none.
 */
export function conversationNames({ works, memory, clientFor }: { readonly works: () => Pick<AssistantStore, "list" | "get">; readonly memory: () => Pick<MemoryService, "conversationState"> | undefined; readonly clientFor: (caller: ActionCallContext) => Pick<ActionClient, "invoke"> }) {
  return async (caller: ActionCallContext, asked: readonly { readonly id: string; readonly resting: boolean }[]): Promise<ToldConversations> => {
    const all = works().list(LOCAL_PERSON_ACTOR_ID, { archived: "any" }), known = new Map(all.map(work => [work.work_id, work]));
    const talks = new Map(asked.flatMap(({ id, resting }) => {
      const work = known.get(id), part = work?.delegated_by, talk = part ? all.find(one => !one.delegated_by && one.taskboard_id === part.taskboard_id) : work, session = talk && sessionOf(talk);
      return talk && session && !(resting && talk.title_is_words) ? [[id, { talk: talk.work_id, session }] as const] : [];
    }));
    const { names, unread } = await toldConversationNames(clientFor(caller), caller, [...new Set([...talks.values()].map(({ session }) => session))]);
    return { unread, names: new Map([...talks].flatMap(([id, { session }]) => { const name = names.get(session), work = known.get(id)!; return name ? [[id, work.delegated_by ? work.title : name] as const] : []; })),
      still: id => {
        try { return !incognitoOnce(rememberingOf(works().get(LOCAL_PERSON_ACTOR_ID, talks.get(id)!.talk), memory(), LOCAL_PERSON_ACTOR_ID)); }
        catch (error) { if (error instanceof ActionError && error.code === "assistant.not_found") return false; throw error; }
      } };
  };
}
const sessionOf = ({ session_id, executor }: StoredWork): string | undefined => session_id ?? (executor.kind === "plugin" ? executor.runtime_session_id : undefined);
