import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { MEMORY_EVERYWHERE } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { LocatedMemory } from "./formation.js";
import { keepGuess } from "./patterns.js";
import type { MemoryCaller } from "./support.js";

/**
 * What the person said of themselves when they first met the Assistant, kept whole because no model was there to sort it (117-6, decision 157 ②).
 * The first night there is one, it becomes a note for each thing said. The whole stays, switched off, so nothing they wrote is lost.
 */
const PROFILE = "introduction", WAITING = "waiting";
interface Waiting { readonly memory_id: string; readonly version: number }
export interface IntroductionNote { readonly text: string; readonly said: string }

export function createIntroduction(ports: Parameters<typeof keepGuess>[0] & {
  ledger: Pick<MemoryLedgerPort, "prefsNote" | "savePrefsNote" | "dropPrefsNote">;
  find(caller: MemoryCaller, memoryId: string): Promise<LocatedMemory | undefined>; switchOff(caller: MemoryCaller, memoryId: string): Promise<unknown>;
}) {
  const drop = (caller: MemoryCaller) => ports.ledger.dropPrefsNote(caller.actor_id, PROFILE, WAITING);
  return {
    async waits(caller: MemoryCaller, memoryId: string): Promise<void> {
      const found = await ports.find(caller, memoryId);
      if (found) ports.ledger.savePrefsNote(caller.actor_id, PROFILE, WAITING, { memory_id: memoryId, version: found.entry.version } satisfies Waiting);
    },
    /** `sort`: the model's, with each note's own passage; null when it could not say. Changed or forgotten by the person meanwhile, it is theirs as it is. */
    async takeApart(caller: MemoryCaller, cardId: string, sort: (introduction: string) => Promise<readonly IntroductionNote[] | null>): Promise<void> {
      const waiting = ports.ledger.prefsNote(caller.actor_id, PROFILE, WAITING) as Waiting | null;
      if (!waiting) return;
      const found = await ports.find(caller, waiting.memory_id);
      if (!found || found.entry.disabled || found.entry.tombstoned || found.entry.version !== waiting.version) return void drop(caller);
      const notes = await sort(found.entry.text);
      if (!notes) return;
      drop(caller);
      // One thing said is one note already.
      if (notes.length < 2) return;
      const at = new Date(found.entry.created_at_ms).toISOString(), why = tryUiText("workbench.memory.introduction.reason") ?? "Sorted from what you said of yourself";
      for (const { text, said } of notes)
        await keepGuess(ports, caller, { text, kind: "fact", space: MEMORY_EVERYWHERE, card_id: cardId, why, evidence: [{ kind: "said", text: said, at }], said: true });
      await ports.switchOff(caller, waiting.memory_id);
    },
  };
}
export type MemoryIntroduction = ReturnType<typeof createIntroduction>;
