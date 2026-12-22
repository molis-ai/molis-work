import assert from "node:assert/strict";
import { declaredUndo, type ActionDefinition, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";

/** The input an action's own declaration gives its undo for this answer, as whoever offers 「撤销」 reads it; `undo` is the command it must name. */
export function undoInput<I, O>(action: ActionDefinition<I, O>, undo: { capability_id: string }, output: O): never {
  const taken = declaredUndo({ ...action, provider: { provider_id: "owner" } } as unknown as ActionView, output);
  assert.equal(taken?.reference.capability_id, undo.capability_id, `${action.capability_id} names its undo`);
  return taken!.input as never;
}
