import { type ActionCallContext, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptNamed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { MemoryCardRead } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isMemorySessionBindingAction } from "@molis-ai/molis-work-contracts/services/memory";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import type { AssistantMemorySourcePort, MemoryService } from "@molis-ai/molis-work-service-memory";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import type { PreparedPrompt } from "@molis-ai/molis-work-service-prompts";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { matchingActions } from "../local-host-project-line.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "../local-web-actions.js";
import type { HostPersonEntry } from "../project-host-ports.js";
import { pluginMemoryScene } from "./memory-plugin-scene.js";
import { bindNamedThings } from "./named-things.js";
import { titlesNow } from "./names-given.js";

/**
 * What the person said of how they like something named, for a call whose prompt declares the card (`PromptDeclaration.memory_cards`, 116-4). The
 * author only declares it; which conversation is being named, what the person chose for it and who may read the card are settled here, the same
 * for the platform's own prompts and every plugin's.
 */
export interface HabitsAsker {
  /** The plugin whose prompt it is; none for the Assistant's own. */
  readonly plugin_id?: string;
  readonly project_id: string | null;
  /** The call it is asked for in, as the Host bound it: another AI's conversation has choices of its own, and an outside tool reads only by its own switch. */
  readonly call?: Pick<ActionCallContext, "audience" | "principal" | "runtime_session_id">;
}
interface Asked extends HabitsAsker { readonly cards: readonly MemoryCardRead[]; readonly names: PromptNamed; readonly signal: AbortSignal }
type Habits = Awaited<ReturnType<MemoryService["habits"]>>;
const NONE: Habits = { lines: [], memory_ids: [], stand: () => true };
/** A name does not wait longer than this for them: it is found without. */
const HABITS_WAIT_MS = 1_500;
/** What a naming call had, and where what came of it is noted, unless it went out without; no `note` where nothing is kept of it. */
interface Found extends Habits { note?(name: string, without?: true): void }
const readers = homeBinding<(asked: Asked) => Promise<Found>>("memory-habits");

async function habitsFor(home: string, asked: Omit<Asked, "signal">, signal: AbortSignal | undefined): Promise<Found> {
  const read = readers.get(home);
  if (!read) return NONE;
  const enough = AbortSignal.timeout(HABITS_WAIT_MS), within = signal ? AbortSignal.any([signal, enough]) : enough;
  let stop = () => {};
  const stopped = new Promise<never>((_resolve, reject) => { stop = () => reject(within.reason); within.addEventListener("abort", stop, { once: true }); });
  try { return await Promise.race([read({ ...asked, signal: within }), stopped]); }
  catch (error) { signal?.throwIfAborted(); hostLog.warn("memory", "habits_unread", error); return NONE; }
  finally { within.removeEventListener("abort", stop); }
}

/**
 * Makes a call that may go by those words. `call` prepares its prompt, has it settled, and sends it. What cannot be told or read in time gives
 * nothing. Should the person take one back before the request goes out, it is not sent, and the call is made once more without any. One that had
 * already sent a request ends there: it is not paid for twice, nor its text said twice. The name that came of it (`nameIn`, told by the call which field
 * of a structured answer it is) is noted with the habits it went by.
 */
export async function goingByHabits<Result>(home: string, asker: HabitsAsker, call: (settle: (prompt: PreparedPrompt) => Promise<void>) => Promise<Result>, signal?: AbortSignal, nameIn?: (result: Result, field?: string) => string | undefined): Promise<Result> {
  let sent: PreparedPrompt | undefined, found: Found = NONE;
  const named = (result: Result, { note }: Found, without?: true): Result => {
    // The name is given whether or not it can be noted.
    try { const name = note && nameIn?.(result, sent?.goes_by?.names.field); if (name?.trim()) note!(name.trim(), without); } catch (error) { hostLog.warn("memory", "name_not_noted", error); }
    return result;
  };
  try {
    return named(await call(async prompt => {
      sent = prompt;
      if (!prompt.goes_by) return;
      found = await habitsFor(home, { ...asker, ...prompt.goes_by }, signal);
      prompt.withHabits(found.lines, found.stand);
    }), found);
  } catch (error) {
    signal?.throwIfAborted();
    if (!sent?.habits_gone) throw error;
    return named(await call(async prompt => prompt.withHabits([])), found, true);
  }
}
/** The name in a model's answer: the field that was named, or all of one that is plain words. A structured one that does not say which field it is tells no name. */
export const nameInAnswer = (value: unknown, text: string, field?: string): string | undefined => {
  if (field === undefined) return value === undefined ? text : undefined;
  const one = value && typeof value === "object" ? (value as Record<string, unknown>)[field] : undefined;
  return typeof one === "string" ? one : undefined;
};

/** The Assistant's work as it stands: its conversation, once it has one. `undefined`: 无痕 was turned on for it, or it is gone. */
function assistantPlace({ assistantSources }: Pick<HabitsPorts, "assistantSources">, workId: string): { session_id?: string } | undefined {
  let choice: ReturnType<AssistantMemorySourcePort["choiceOf"]> | undefined;
  try { choice = assistantSources?.choiceOf(LOCAL_PERSON_ACTOR_ID, workId); } catch { return undefined; }
  return !choice || choice.remembering?.incognito || choice.remembering?.ended_at ? undefined : choice.session_id ? { session_id: choice.session_id } : {};
}

interface HabitsPorts {
  readonly home: string;
  readonly localHost: HostPersonEntry;
  readonly service: Pick<MemoryService, "habits" | "noteName" | "dropName" | "nameGiven" | "renamed">;
  readonly assistantSources?: Pick<AssistantMemorySourcePort, "choiceOf">;
  refreshProjects(): Promise<void>;
}

/**
 * The conversation that is being named, by the runtime's id for it. `false`: it is one the person wants nothing from before in, or nobody can tell which it is.
 * `quiet`: 无痕 was chosen on the work, which may be before there is a conversation to keep that on.
 */
async function conversationNamed({ localHost, assistantSources }: HabitsPorts, { names, plugin_id, project_id, signal }: Asked): Promise<{ session_id?: string; quiet?: boolean } | false> {
  if (!plugin_id) {
    // The platform's own prompts name works of the Assistant's and nothing else.
    const choice = names.kind === "assistant_work" ? assistantSources?.choiceOf(LOCAL_PERSON_ACTOR_ID, names.id) : undefined;
    return !!choice && !choice.remembering?.no_earlier && { ...(choice.session_id ? { session_id: choice.session_id } : {}), quiet: Boolean(choice.remembering?.incognito || choice.remembering?.ended_at) };
  }
  const reference = project_id ? localHost.projects().find(row => row.project_id === project_id && row.state !== "closing") : undefined;
  if (project_id && !reference) return false;
  const client = reference ? localHost.actionClient(reference) : localHost.homeActionClient(), context = await localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS, signal);
  const binds = (await matchingActions(client, context, one => isMemorySessionBindingAction(one))).filter(view => view.provider.plugin_id === plugin_id && view.action.subject_kinds.includes(names.kind));
  // Nothing of this kind is a conversation of the plugin's: an Issue, a document.
  if (!binds.length) return {};
  if (binds.length > 1) return false;
  const { session_id, project_id: place, runtime } = await client.invoke(context, actionReferenceOf(binds[0]!), { session_id: names.id }) as { session_id: string; project_id: string; runtime: { session_id: string } | null };
  return !!runtime && session_id === names.id && place === project_id && { session_id: runtime.session_id };
}

const cardId = (card: MemoryCardRead) => `${card.provider_id}/${card.category_id}/${card.card_id}`;
/** Read once, this long after the person last changed it: a title is typed a letter at a time. */
const SETTLED_MS = 20_000, READ_MS = 5_000;
/** What the person makes of a name an AI gave: what the thing is called once they are done with it. Called otherwise by an AI since, it is no name of theirs to learn from. */
function watchRenames({ home, localHost, service }: HabitsPorts): () => void {
  const waiting = new Map<string, { timer: NodeJS.Timeout; by: "person" | "ai" }>(), over = new AbortController();
  const unbind = bindNamedThings(home, {
    gone: thing => service.dropName(thing),
    changed: (thing, by) => {
      if (!service.nameGiven(LOCAL_PERSON_ACTOR_ID, thing)) return;
      const key = JSON.stringify([thing.project_id, thing.by, thing.kind, thing.id]);
      const before = waiting.get(key), whose = before?.by === "ai" ? "ai" : by;
      clearTimeout(before?.timer);
      const timer = setTimeout(() => {
        waiting.delete(key);
        void localHost.quietly(() => withObservationSource("system_check", async () => {
          const title = (await titlesNow({ home, localHost }, thing.project_id, [thing], AbortSignal.any([over.signal, AbortSignal.timeout(READ_MS)]))).get(thing);
          if (!title || over.signal.aborted) return;
          if (whose === "person") service.renamed(LOCAL_PERSON_ACTOR_ID, thing, title); else if (!service.nameGiven(LOCAL_PERSON_ACTOR_ID, thing, title)) service.dropName(thing);
        })).catch(error => { if (!over.signal.aborted) hostLog.warn("memory", "rename_not_noted", error); });
      }, SETTLED_MS);
      timer.unref();
      waiting.set(key, { timer, by: whose });
    },
  });
  return () => { unbind(); over.abort(); for (const { timer } of waiting.values()) clearTimeout(timer); };
}

export function bindHabits(ports: HabitsPorts): () => void {
  const unwatch = watchRenames(ports), unbind = readers.bind(ports.home, async asked => {
    const { plugin_id, project_id, cards, names, call, signal } = asked;
    // A team's space sends to the team's model: what the person keeps for themselves does not go there.
    if (readStorageSpace(ports.home)?.kind === "team" || call?.audience === "mcp" || call?.principal?.kind === "mcp_client") return NONE;
    const conversation = await conversationNamed(ports, asked);
    if (!conversation) return NONE;
    const { quiet, ...place } = conversation;
    await ports.refreshProjects();
    signal.throwIfAborted();
    const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, signal, ...place, ...(plugin_id
      ? { consumer: "agent" as const, plugin_id, current_scene: pluginMemoryScene(plugin_id, undefined, project_id, ports.home) } : { consumer: "assistant" as const, current_scene: "assistant" as const }) }, asked_in = call?.runtime_session_id;
    const habits = await ports.service.habits(caller, { cards: cards.map(cardId), object_kind: names.kind, ...(asked_in ? { asked_in } : {}) });
    if (quiet || names.proposed) return habits;
    return { ...habits, note(name, without) {
      // Asked again as the name comes: 无痕 may have been turned on since, the conversation have begun, or the project be gone.
      const now = plugin_id ? {} : assistantPlace(ports, names.id);
      if (!now || project_id && project_id !== PERSONAL_SPACE_PROJECT_ID && !ports.localHost.projects().some(row => row.project_id === project_id && row.state !== "closing")) return;
      ports.service.noteName({ ...caller, ...now }, { name, by: plugin_id ?? null, project_id: project_id ?? PERSONAL_SPACE_PROJECT_ID, kind: names.kind, id: names.id }, without ? [] : habits.memory_ids, { ...(asked_in ? { asked_in } : {}), cards: cards.map(cardId) });
    } };
  });
  return () => { unbind(); unwatch(); };
}
