import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";

/** A model the person can pick for a round, as the page lists it. */
export interface CodingModelChoice { provider_id: string; model_id: string; label: string;
  /** The person marked this model as taking a reasoning effort; only then is one offered and sent. */
  reasoning_effort?: boolean;
  /** What the person marked in model settings: true sees pictures, false does not; absent when unmarked (decision 51: sent, with a note). */
  vision?: boolean }

/**
 * The models Coding offers, and whether one can run now: both come from `services.model` (PG-047), which holds the one list the
 * platform keeps for every plugin, so Coding has no list of its own to disagree with it (V-13). Coding declares `model:read` and
 * not `model:invoke`: it lists and checks models for the Agent runtime, which makes the call itself, and `complete()` stays
 * unavailable to it. A Host with no Home lends no model service; the list is then empty and no model can be chosen.
 */
export function codingModels(context: PluginStartContext) {
  const service = () => context.services?.model;
  const list = (): readonly CodingModelChoice[] => (service()?.choices() ?? []).map(({ provider_id, model_id, label, reasoning_effort, vision }) =>
    ({ provider_id, model_id, label, reasoning_effort, ...(vision === undefined ? {} : { vision }) }));
  return {
    list,
    /** A queued round and a round starting now use the same choice and keep the platform's refusal intact. */
    requireChoice(providerId: unknown, modelId: unknown): CodingModelChoice {
      const model = list().find(entry => entry.provider_id === providerId && entry.model_id === modelId);
      const state = model && service()?.availability(model);
      if (!model || !state) throw new ActionError("actions.model_required", "No model available for the round", { text_key: "common.error.model-required" });
      if (!state.available) throw actionErrorFromAvailability(state);
      return model;
    },
  };
}
