import { ActionError, actionErrorFromAvailability, type ActionReference, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind } from "./errors.js";
import type { PluginJudgmentInput, PluginJudgmentsClient } from "@molis-ai/molis-work-contracts/platform/plugin-judgments";

/** Refusals that say the rule was never asked, or no longer answers for this use: nothing came of it that a record could hold. */
const NOT_ANSWERED: readonly string[] = ["actions.model_required", "actions.binding_invalid", "actions.judgment_deleted"];

/**
 * Asks a rule about something the plugin will keep a record of. A rule that cannot be asked (no model, deleted, no longer fitting) or a
 * call that was cancelled throws, and nothing is recorded; a rule that was asked and failed comes back as `needs_review` with its code,
 * because a person should look at what it was about. Read the slot again before recording the answer (`sameSlotRule`).
 */
export async function askForRecord(judgments: PluginJudgmentsClient, input: { readonly use_id: string; readonly rule: ExactActionReference; readonly content: string }, signal?: AbortSignal):
  Promise<Pick<PluginJudgmentInput, "outcome" | "suggested_behavior_ids" | "error_code">> {
  const ready = judgments.availability(input.rule);
  if (!ready.available) throw actionErrorFromAvailability(ready);
  await judgments.check(input.use_id, input.rule);
  try {
    const { status, suggested_behavior_ids } = await judgments.judge(input);
    return { outcome: status, suggested_behavior_ids: status === "ok" ? suggested_behavior_ids : [], error_code: null };
  } catch (error) {
    signal?.throwIfAborted();
    const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "actions.judgment_failed";
    if (NOT_ANSWERED.includes(code) || actionErrorKind(error) === "cancelled") throw error;
    return { outcome: "needs_review", suggested_behavior_ids: [], error_code: code };
  }
}

/** Whether what this rule answered may still be shown to the running action's caller: the rule still serves the use, and they may use it. Having no model to ask again takes nothing back. */
export const ruleStillServes = (judgments: PluginJudgmentsClient, useId: string, rule: ActionReference): Promise<boolean> =>
  judgments.check(useId, rule).then(() => true, (error: unknown) => {
    if (error instanceof ActionError && actionErrorKind(error) !== "cancelled") return false;
    throw error;
  });
