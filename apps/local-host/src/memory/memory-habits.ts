import { LOCAL_PERSON_ACTOR_ID, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptNamed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { MemoryCardRead } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isMemorySessionBindingAction } from "@molis-ai/molis-work-contracts/services/memory";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import type { AssistantMemorySourcePort, MemoryService } from "@molis-ai/molis-work-service-memory";
import type { PreparedPrompt } from "@molis-ai/molis-work-service-prompts";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "../local-web-actions.js";
import type { HostPersonEntry } from "../project-host-ports.js";
import { pluginMemoryScene } from "./memory-plugin-scene.js";

/**
 * What the person said of how they like something named, for a call whose prompt declares the card (`PromptDeclaration.memory_cards`, 116-4). The
 * author only declares it; which conversation is being named, what the person chose for it and who may read the card are settled here, the same
 * for the platform's own prompts and every plugin's.
 */
export interface HabitsAsker { /** The plugin whose prompt it is; none for the Assistant's own. */ readonly plugin_id?: string; readonly project_id: string | null }
type Asked = HabitsAsker & { readonly cards: readonly MemoryCardRead[]; readonly names: PromptNamed };
const readers = homeBinding<(asked: Asked) => Promise<readonly string[]>>("memory-habits");

/** Asked before the call goes out. Whatever cannot be told or read gives nothing, and the name is found as before. */
export async function askHabits(home: string, prompt: PreparedPrompt, asker: HabitsAsker): Promise<void> {
  const { goes_by } = prompt;
  if (!goes_by) return;
  const lines = await Promise.resolve(readers.get(home)?.({ ...asker, ...goes_by }) ?? []).catch((error: unknown) => { hostLog.warn("memory", "habits_unread", error); return []; });
  prompt.withHabits(lines);
}

interface HabitsPorts {
  readonly home: string;
  readonly localHost: HostPersonEntry;
  readonly service: Pick<MemoryService, "habits">;
  readonly assistantSources?: Pick<AssistantMemorySourcePort, "choiceOf">;
  refreshProjects(): Promise<void>;
}

/** The conversation that is being named, by the runtime's id for it. `false`: it is one the person wants nothing from before in, or nobody can tell which it is. */
async function conversationNamed({ localHost, assistantSources }: HabitsPorts, { names, plugin_id, project_id }: Asked): Promise<{ session_id?: string } | false> {
  if (!plugin_id) {
    // The platform's own prompts name works of the Assistant's and nothing else.
    const choice = names.kind === "assistant_work" ? assistantSources?.choiceOf(LOCAL_PERSON_ACTOR_ID, names.id) : undefined;
    return !!choice && !choice.remembering?.no_earlier && (choice.session_id ? { session_id: choice.session_id } : {});
  }
  const reference = project_id ? localHost.projects().find(row => row.project_id === project_id && row.state !== "closing") : undefined;
  if (project_id && !reference) return false;
  const client = reference ? localHost.actionClient(reference) : localHost.homeActionClient(), context = await localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS);
  const views: readonly ActionView[] = await client.discover(context);
  const binds = views.filter(view => isMemorySessionBindingAction(view) && view.provider.plugin_id === plugin_id && view.action.subject_kinds.includes(names.kind));
  // Nothing of this kind is a conversation of the plugin's: an Issue, a document.
  if (!binds.length) return {};
  if (binds.length > 1) return false;
  const { runtime } = await client.invoke(context, actionReferenceOf(binds[0]!), { session_id: names.id }) as { runtime: { session_id: string } | null };
  return !!runtime && { session_id: runtime.session_id };
}

export function bindHabits(ports: HabitsPorts): () => void {
  return readers.bind(ports.home, async asked => {
    // A team's space sends to the team's model: what the person keeps for themselves does not go there.
    if (readStorageSpace(ports.home)?.kind === "team") return [];
    const conversation = await conversationNamed(ports, asked);
    if (!conversation) return [];
    await ports.refreshProjects();
    const { plugin_id, project_id, cards } = asked;
    return ports.service.habits({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, ...conversation, ...(plugin_id
      ? { consumer: "agent" as const, plugin_id, current_scene: pluginMemoryScene(plugin_id, undefined, project_id, ports.home) } : { consumer: "assistant" as const, current_scene: "assistant" as const }) },
      cards.map(card => `${card.provider_id}/${card.category_id}/${card.card_id}`));
  });
}
