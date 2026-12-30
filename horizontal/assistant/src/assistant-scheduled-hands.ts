import type { AssistantScheduledHand } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import type { AssistantStore } from "./assistant-store.js";

/** Whom the person chose to make the changes of one plugin's schedule, for the words it was set with: other words are another request, and nobody was chosen for that. */
export interface ScheduledHand { readonly hand_to: AssistantScheduledHand; readonly text: string }

/** Everything one project's schedules have here, which goes with the project. */
export const scheduledHandPrefix = (projectId: string): string => `scheduled-hand/${JSON.stringify(projectId)}/`;

/** Kept beside the Assistant's other choices of the person's. A plugin names only its own schedules, so one never reads or changes another's. */
export function scheduledHands(store: Pick<AssistantStore, "preferences">, actorId: string) {
  const key = (projectId: string, keeper: string, line: string) => scheduledHandPrefix(projectId) + JSON.stringify([keeper, line]);
  return {
    get(projectId: string, keeper: string, line: string): ScheduledHand | undefined {
      const row = store.preferences.get(actorId, key(projectId, keeper, line));
      return row === null ? undefined : JSON.parse(row) as ScheduledHand;
    },
    set(projectId: string, keeper: string, line: string, hand: ScheduledHand): void { store.preferences.set(actorId, key(projectId, keeper, line), JSON.stringify(hand)); },
    remove(projectId: string, keeper: string, line: string): void { store.preferences.remove(actorId, key(projectId, keeper, line)); },
  };
}
