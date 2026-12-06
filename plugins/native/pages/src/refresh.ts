import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { PAGES_FOLDER_KIND, PAGES_SUBJECT_KIND } from "./presentation.js";

export const PAGES_GENERATION_KIND = "pages_generation";
const destinations = {
  document: { kind: PAGES_SUBJECT_KIND, topics: ["self", "search"] },
  folder: { kind: PAGES_FOLDER_KIND, topics: ["view:directory"] },
  comments: { kind: PAGES_SUBJECT_KIND, topics: ["view:comments"] },
  generation: { kind: PAGES_GENERATION_KIND, topics: ["self"] },
} as const satisfies Record<string, { kind: string; topics: readonly InvalidateTopic[] }>;
type Change = keyof typeof destinations;
export type RecordChange = (change: Change, id: string) => void;

/** One collector per transaction. A rejected write discards it, including changes recorded before a later failure. */
export class PagesChanges {
  private readonly changed = new Map<Change, Set<string>>();
  readonly record: RecordChange = (change, id) => {
    const ids = this.changed.get(change) ?? new Set<string>();
    ids.add(id);
    this.changed.set(change, ids);
  };

  publish(ui: Pick<PluginUiClient, "invalidate"> | undefined, caller: Pick<ActionExecutionContext, "signal" | "assert_authority_current">): void {
    for (const [change, ids] of this.changed) {
      if (caller.signal?.aborted || !ui) return;
      const { topics, kind } = destinations[change];
      try {
        caller.assert_authority_current?.();
        ui.invalidate({ topics, subjects: Array.from(ids, id => ({ kind, id })) });
      } catch { return; } // The activation can end after commit. Keep the successful write's receipt.
    }
  }
}
