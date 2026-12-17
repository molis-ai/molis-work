import { actionErrorFromAvailability, type ActionAvailability, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ContextualCandidate, SurfaceFocus, SurfaceLanding } from "@molis-ai/molis-work-contracts/services/contextual";
import { contextualCandidates } from "@molis-ai/molis-work-kernel/contextual";
import { contextualErrors } from "./contextual-request.js";

/** Preserve a model refusal and its settings action. Other disabled offers keep the contextual conflict code. */
export function unavailableChoice(state?: ActionAvailability) {
  if (state && !state.available) {
    if (state.code === "actions.model_required") return actionErrorFromAvailability(state);
    if (state.text_key) return contextualErrors.unavailable("Contextual action unavailable", { key: state.text_key, args: state.text_args });
  }
  return contextualErrors.unavailable("Contextual action unavailable", { key: "workbench.contextual.error.unavailable" });
}

/**
 * The candidate the person chose: still offered for exactly this context and still available. Whatever acts on a choice (preparing
 * its input, drafting it) starts here, so a choice made on a context that has since moved on is refused the same way everywhere.
 */
export function chosenCandidate(views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string): ContextualCandidate {
  const candidate = contextualCandidates(views, focus, landing).find(item => item.key === key);
  if (!candidate) throw contextualErrors.stale("Action no longer offered for this selection", { key: "workbench.context-bus.action-no-longer-offered-what-have-open" });
  if (!candidate.available) {
    // Candidates carry only a display reason. Read the original refusal from this same directory snapshot.
    for (const ref of [candidate.source, candidate.action]) {
      const view = views.find(item => item.capability_id === ref.capability_id && item.provider.provider_id === ref.provider_id);
      if (view && !view.availability.available) throw unavailableChoice(view.availability);
    }
    throw unavailableChoice();
  }
  return candidate;
}

/**
 * The key of the creation entry a page names by the id its owner declared (`data-context-intake`), among what is offered for exactly
 * this context. One match only: two providers declaring the same id is not a name to guess between, unless the page also names the
 * plugin whose entry it is (`pluginId`).
 */
export function intakeKey(views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined, intakeId: string, pluginId?: string): string {
  const named = contextualCandidates(views, focus, landing).filter(item => item.origin === "intake" && item.offer_id === intakeId
    && (pluginId === undefined || views.some(({ capability_id, provider }) => provider.plugin_id === pluginId && provider.provider_id === item.action.provider_id && capability_id === item.action.capability_id)));
  if (named.length !== 1) throw contextualErrors.stale("Destination no longer resolves uniquely", { key: "workbench.contextual.error.destination-changed" });
  return named[0]!.key;
}
