import { actionErrorFromAvailability, type ActionReference, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind } from "./errors.js";
import type { PluginJudgmentInput, PluginJudgmentsClient } from "@molis-ai/molis-work-contracts/platform/plugin-judgments";

/** Refusals that say the rule was never asked, or was edited, swapped or withdrawn before its answer could be used. */
const NOT_ANSWERED: readonly string[] = ["actions.model_required", "actions.binding_invalid", "actions.judgment_deleted", "actions.provider_changed"];
/** Whether nothing came of asking that a record could hold (C-09), rather than a rule that was asked and failed. */
export const judgmentNotAnswered = (error: unknown): boolean => actionErrorKind(error) === "cancelled"
  || error instanceof Error && "code" in error && typeof error.code === "string" && NOT_ANSWERED.includes(error.code);

/**
 * Asks a rule about something the plugin will keep a record of. A rule that cannot be asked (no model, deleted, no longer fitting), one
 * edited while it answered or a call that was cancelled throws, and nothing is recorded; a rule that was asked and failed comes back as `needs_review` with its code,
 * because a person should look at what it was about. Read the slot again before recording the answer (`sameSlotRule`).
 */
export async function askForRecord(judgments: PluginJudgmentsClient, input: { readonly use_id: string; readonly rule: ExactActionReference; readonly content: string }, signal?: AbortSignal):
  Promise<Pick<PluginJudgmentInput, "outcome" | "suggested_behavior_ids" | "error_code" | "config_hash">> {
  const ready = judgments.availability(input.rule);
  if (!ready.available) throw actionErrorFromAvailability(ready);
  await judgments.check(input.use_id, input.rule);
  try {
    const { status, suggested_behavior_ids, config_hash } = await judgments.judge(input);
    return { outcome: status, suggested_behavior_ids: status === "ok" ? suggested_behavior_ids : [], error_code: null, ...(config_hash ? { config_hash } : {}) };
  } catch (error) {
    signal?.throwIfAborted();
    if (judgmentNotAnswered(error)) throw error;
    const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "actions.judgment_failed";
    return { outcome: "needs_review", suggested_behavior_ids: [], error_code: code };
  }
}

/** Whether what this rule answered may still be shown to the running action's caller. Having no model to ask again takes nothing back. */
export const ruleStillServes = async (judgments: PluginJudgmentsClient, useId: string, rule: ActionReference): Promise<boolean> => {
  const availability = (await judgments.describe(useId, rule))?.availability;
  return !!availability && (availability.available || availability.code === "actions.model_required");
};
