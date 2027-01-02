import { type ActionCallContext, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptNamed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { MemoryCardRead } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isMemorySessionBindingAction } from "@molis-ai/molis-work-contracts/services/memory";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import type { AssistantMemorySourcePort, MemoryService } from "@molis-ai/molis-work-service-memory";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import type { PreparedPrompt } from "@molis-ai/molis-work-service-prompts";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { matchingActions } from "../local-host-project-line.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "../local-web-actions.js";
import type { HostPersonEntry } from "../project-host-ports.js";
import { pluginMemoryScene } from "./memory-plugin-scene.js";
import { type AiWrote, bindNamedThings, type NamedThing, type ThingChange } from "./named-things.js";
import { calledNow, sessionNamed, writtenNow } from "./names-given.js";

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
  readonly service: Pick<MemoryService, "habits" | "keeps" | "noteName" | "dropName" | "nameGiven" | "renamed" | "textWritten" | "wroteText" | "laidOut" | "dropText">;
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
  const session_id = await sessionNamed(client, context, await matchingActions(client, context, one => isMemorySessionBindingAction(one)), { by: plugin_id, project_id, kind: names.kind, id: names.id });
  return session_id !== false && (session_id ? { session_id } : {});
}

const cardId = (card: MemoryCardRead) => `${card.provider_id}/${card.category_id}/${card.card_id}`;
/** Read once, this long after the person last changed it: a title is typed a letter at a time. What an AI wrote is read at once, before anybody goes on with it. */
const SETTLED_MS = 20_000, AI_SETTLED_MS = 500, READ_MS = 5_000;
type Watching = Pick<HabitsPorts, "home" | "localHost" | "service"> & { readonly over: AbortSignal; /** Nothing of a conversation that was ever in 无痕 is learned from. */ keeps(projectId: string | null, sessionId: string): boolean };
const keyOf = (thing: NamedThing) => JSON.stringify([thing.project_id, thing.by, thing.kind, thing.id]);

/** One look at each thing, `after` the last change of it, in the order asked. `take` collects what the changes told until then. */
function looks<Told>({ localHost, over }: Pick<Watching, "localHost" | "over">, after: number, look: (thing: NamedThing, told: Told, within: AbortSignal) => Promise<void>) {
  const waiting = new Map<string, { timer: NodeJS.Timeout; told: Told }>();
  return {
    drop(thing: NamedThing): void { const key = keyOf(thing); clearTimeout(waiting.get(key)?.timer); waiting.delete(key); },
    ask(thing: NamedThing, take: (before: Told | undefined) => Told): void {
      const key = keyOf(thing), before = waiting.get(key), told = take(before?.told);
      clearTimeout(before?.timer);
      const run = async () => {
        waiting.delete(key);
        await localHost.quietly(() => withObservationSource("system_check", () => look(thing, told, AbortSignal.any([over, AbortSignal.timeout(READ_MS)]))))
          .catch(error => { if (!over.aborted) hostLog.warn("memory", "change_not_noted", error); });
      };
      const timer = setTimeout(() => void run(), after);
      timer.unref();
      waiting.set(key, { timer, told });
    },
    stop() { for (const { timer } of waiting.values()) clearTimeout(timer); waiting.clear(); },
  };
}

/** What a thing an AI named is called once the person is done with it, unless it is a conversation that was ever in 无痕. Called otherwise by an AI since, it is no name of theirs to learn from. */
function watchNames({ home, localHost, service, over, keeps }: Watching) {
  const actor_id = LOCAL_PERSON_ACTOR_ID;
  return looks<ThingChange["by"]>({ localHost, over }, SETTLED_MS, async (thing, by, within) => {
    const now = await calledNow({ home, localHost }, thing, within);
    if (!now || over.aborted) return;
    const { title, session_id } = now;
    if (by === "person") { if (!session_id || keeps(thing.project_id, session_id)) service.renamed(actor_id, thing, title); } else if (!service.nameGiven(actor_id, thing, title)) service.dropName(thing);
  });
}

/** How the lines an AI wrote are laid out once the person is done with them (`horizontal/memory/src/layouts.ts`). What they keep from AI is not read at all. */
function watchTexts({ home, localHost, service, over }: Watching) {
  const actor_id = LOCAL_PERSON_ACTOR_ID, kept = (thing: NamedThing) => !!thing.project_id && localHost.search?.keptFromAi(thing.project_id, { kind: thing.kind, id: thing.id }) === true;
  const mine = looks<true>({ localHost, over }, SETTLED_MS, async (thing, _told, within) => {
    if (kept(thing)) return service.dropText(thing);
    const now = service.textWritten(actor_id, thing) ? await writtenNow({ home, localHost }, thing, within) : undefined;
    if (now && !over.aborted) service.laidOut(actor_id, thing, now);
  });
  const ais = looks<readonly AiWrote[]>({ localHost, over }, AI_SETTLED_MS, async (thing, wrote, within) => {
    if (kept(thing)) return service.dropText(thing);
    const now = await writtenNow({ home, localHost }, thing, within, wrote);
    if (!over.aborted) service.wroteText(actor_id, thing, now?.text, now?.did ?? [], now?.given);
  });
  return { mine, ais };
}

function watchThings({ home, localHost, service }: HabitsPorts): () => void {
  const closing = new AbortController(), over = closing.signal, actor_id = LOCAL_PERSON_ACTOR_ID;
  const keeps: Watching["keeps"] = (project_id, session_id) => service.keeps({ actor_id, project_id, session_id, consumer: "agent" });
  const names = watchNames({ home, localHost, service, over, keeps }), { mine, ais } = watchTexts({ home, localHost, service, over, keeps });
  const unbind = bindNamedThings(home, {
    gone: thing => { service.dropName(thing); service.dropText(thing); },
    synced: thing => { mine.drop(thing); if (service.textWritten(actor_id, thing)) ais.ask(thing, before => before ?? []); },
    changed: (thing, { by, text, session_id }) => {
      if (service.nameGiven(actor_id, thing)) names.ask(thing, before => before === "ai" ? "ai" : by);
      const told = text === "person" || text === "untold" || session_id && !keeps(thing.project_id, session_id) ? [] : [text];
      // Whatever an AI did, of its lines only those that stand after it are still held: what it laid out anew itself is not the person's doing.
      // What the person did just before can no longer be told from what the AI did, so it is not looked at.
      if (text !== "person") { mine.drop(thing); if (told.length || service.textWritten(actor_id, thing)) ais.ask(thing, before => [...before ?? [], ...told]); }
      else if (service.textWritten(actor_id, thing)) mine.ask(thing, () => true);
    },
  });
  return () => { unbind(); closing.abort(); for (const one of [names, mine, ais]) one.stop(); };
}

export function bindHabits(ports: HabitsPorts): () => void {
  const unwatch = watchThings(ports), unbind = readers.bind(ports.home, async asked => {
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
