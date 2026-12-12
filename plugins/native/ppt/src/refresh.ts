import type { ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PptStores } from "./store.js";
import { PPT_SUBJECT_KIND } from "./contract.js";

export const indexedTopics = ["self", "search"] as const;
export const afterWrite = { invalidates: [] } as const;

export function refreshMetadata<I, O>(definition: ActionDefinition<I, O>, metadata: Pick<ActionDefinition["action"], "invalidates" | "result_subject">): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, ...metadata } };
}

export function notify(stores: PptStores, caller: ActionExecutionContext, id: string, topics: readonly InvalidateTopic[] = indexedTopics): void {
  if (!stores.ui || caller.signal?.aborted) return;
  // The notice comes after the commit: once the caller's access has ended it is skipped, and the write and its result stand.
  try {
    caller.assert_authority_current?.();
    stores.ui.invalidate({ topics, subjects: [{ kind: PPT_SUBJECT_KIND, id }] });
  } catch { /* No notice for a caller whose access ended. */ }
}

/** Each of these commands affects one root object. Only a successful commit publishes the recorded change. */
export function notifyingWrite(stores: PptStores, topics: readonly InvalidateTopic[] = indexedTopics): PptStores["write"] {
  return async (caller, run) => {
    let changedId: string | undefined;
    const result = await stores.write(caller, store => run(store.recording(id => { changedId = id; })));
    if (changedId !== undefined) notify(stores, caller, changedId, topics);
    return result;
  };
}
