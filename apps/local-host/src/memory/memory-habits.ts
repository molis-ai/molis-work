import { type ActionCallContext, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptNamed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { MemoryCardRead } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isMemorySessionBindingAction } from "@molis-ai/molis-work-contracts/services/memory";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import type { AssistantMemorySourcePort, MemoryService } from "@molis-ai/molis-work-service-memory";
import type { PreparedPrompt } from "@molis-ai/molis-work-service-prompts";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { matchingActions } from "../local-host-project-line.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "../local-web-actions.js";
import type { HostPersonEntry } from "../project-host-ports.js";
import { pluginMemoryScene } from "./memory-plugin-scene.js";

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
const NONE: Habits = { lines: [], stand: () => true };
/** A name does not wait longer than this for them: it is found without. */
const HABITS_WAIT_MS = 1_500;
const readers = homeBinding<(asked: Asked) => Promise<Habits>>("memory-habits");

async function habitsFor(home: string, asked: Omit<Asked, "signal">, signal: AbortSignal | undefined): Promise<Habits> {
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
 * already sent a request ends there: it is not paid for twice, nor its text said twice.
 */
export async function goingByHabits<Result>(home: string, asker: HabitsAsker, call: (settle: (prompt: PreparedPrompt) => Promise<void>) => Promise<Result>, signal?: AbortSignal): Promise<Result> {
  let sent: PreparedPrompt | undefined;
  try {
    return await call(async prompt => {
      sent = prompt;
      if (!prompt.goes_by) return;
      const { lines, stand } = await habitsFor(home, { ...asker, ...prompt.goes_by }, signal);
      prompt.withHabits(lines, stand);
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (!sent?.habits_gone) throw error;
    return call(async prompt => prompt.withHabits([]));
  }
}

interface HabitsPorts {
  readonly home: string;
  readonly localHost: HostPersonEntry;
  readonly service: Pick<MemoryService, "habits">;
  readonly assistantSources?: Pick<AssistantMemorySourcePort, "choiceOf">;
  refreshProjects(): Promise<void>;
}

/** The conversation that is being named, by the runtime's id for it. `false`: it is one the person wants nothing from before in, or nobody can tell which it is. */
async function conversationNamed({ localHost, assistantSources }: HabitsPorts, { names, plugin_id, project_id, signal }: Asked): Promise<{ session_id?: string } | false> {
  if (!plugin_id) {
    // The platform's own prompts name works of the Assistant's and nothing else.
    const choice = names.kind === "assistant_work" ? assistantSources?.choiceOf(LOCAL_PERSON_ACTOR_ID, names.id) : undefined;
    return !!choice && !choice.remembering?.no_earlier && (choice.session_id ? { session_id: choice.session_id } : {});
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

export function bindHabits(ports: HabitsPorts): () => void {
  return readers.bind(ports.home, async asked => {
    const { plugin_id, project_id, cards, names, call, signal } = asked;
    // A team's space sends to the team's model: what the person keeps for themselves does not go there.
    if (readStorageSpace(ports.home)?.kind === "team" || call?.audience === "mcp" || call?.principal?.kind === "mcp_client") return NONE;
    const conversation = await conversationNamed(ports, asked);
    if (!conversation) return NONE;
    await ports.refreshProjects();
    signal.throwIfAborted();
    return ports.service.habits({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, signal, ...conversation, ...(plugin_id
      ? { consumer: "agent" as const, plugin_id, current_scene: pluginMemoryScene(plugin_id, undefined, project_id, ports.home) } : { consumer: "assistant" as const, current_scene: "assistant" as const }) },
      { cards: cards.map(card => `${card.provider_id}/${card.category_id}/${card.card_id}`), object_kind: names.kind, ...(call?.runtime_session_id ? { asked_in: call.runtime_session_id } : {}) });
  });
}
