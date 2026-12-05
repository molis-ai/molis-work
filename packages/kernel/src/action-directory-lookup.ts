import type { ActionReference, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionCandidate, ambiguityError, sortedCandidates } from "./action-resolution.js";

export function actionKey(reference: ActionReference): string {
  return `${reference.capability_id}@${reference.version}`;
}

/**
 * One caller's directory looked up as `resolveAction` resolves the registry (batch 113 W1-f): a reference naming its provider finds that
 * row; one naming none finds the only row of that identity, and several providers name none of them (`actions.provider_ambiguous`).
 * A reference whose provider is gone gets a row that now has its identity (the first by provider id), so the caller's own provider check
 * says the provider changed instead of "not found", as `ActionService` does; it is never run in its place. The directory is indexed once,
 * on the first lookup.
 */
export function actionDirectoryLookup(directory: readonly ActionView[]): (reference: ActionReference) => ActionView | undefined {
  let byKey: Map<string, ActionView[]> | undefined;
  return reference => {
    if (!byKey) {
      byKey = new Map();
      for (const row of directory) {
        const rows = byKey.get(actionKey(row));
        if (rows) rows.push(row); else byKey.set(actionKey(row), [row]);
      }
    }
    const rows = byKey.get(actionKey(reference)) ?? [];
    if (reference.provider_id !== undefined) {
      return rows.find(row => row.provider.provider_id === reference.provider_id)
        ?? rows.reduce<ActionView | undefined>((first, row) => !first || row.provider.provider_id < first.provider.provider_id ? row : first, undefined);
    }
    if (rows.length > 1) throw ambiguityError(sortedCandidates(rows.map(row => actionCandidate(row.provider, row.action.description))));
    return rows[0];
  };
}
