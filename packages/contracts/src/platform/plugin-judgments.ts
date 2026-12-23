import type { ActionAvailability, ActionReference, ExactActionReference, JudgmentUseResult } from "./actions.js";
import type { JudgmentRecord } from "../modules/functions.js";

/** The Manifest permissions that give a plugin `services.judgments`: asking a judgment, reading the ledger of its own uses, and writing to it. Declared and granted like any other; never implied by who published the plugin. */
export const PLUGIN_JUDGMENTS_USE_PERMISSION = "judgments:use";
export const PLUGIN_JUDGMENTS_READ_PERMISSION = "judgments:read";
export const PLUGIN_JUDGMENTS_WRITE_PERMISSION = "judgments:write";

/** One judgment a plugin records for a use it declares. The function key and the time are the platform's: the plugin names the function by its reference. */
export interface PluginJudgmentInput {
  readonly function: ActionReference;
  readonly subject: JudgmentRecord["subject"];
  readonly use_id: string;
  readonly provenance: NonNullable<JudgmentRecord["provenance"]>;
  readonly outcome: JudgmentRecord["outcome"];
  readonly suggested_behavior_ids: readonly string[];
  readonly error_code: string | null;
  /** The wording that answered, as `judge` returned it; the rule may have been edited since. */
  readonly config_hash?: string;
}

/** A rule the running action's caller can see, and whether it can be used for the use it was asked about. */
export interface PluginJudgmentRule {
  readonly reference: ExactActionReference;
  /** The rule's key when it is one of the person's judgment rules; null for a judgment another plugin provides. */
  readonly function_key: string | null;
  readonly title: string;
  readonly provider_title: string;
  /** The rule can answer here; `availability` says whether it can right now. */
  readonly fits: boolean;
  readonly availability: ActionAvailability;
}

/**
 * The judgments of the uses the plugin declares (`judgment_uses` in its Manifest), in the project the activation runs in (S-89, S-90).
 * Every method works on a use this Manifest declares and refuses any other (`plugin.judgment_use_not_declared`). Asking runs inside the
 * plugin's own running action as that action's original caller, never one the plugin passes.
 *
 * The ledger lives in the Home's Functions library, not in the project's: `record` commits there by itself and is not part of the
 * plugin's project transaction, so a caller records first and writes its own rows after. A row whose plugin rows did not follow is not
 * harmless: adopting one rechecks its `provenance`, which stops it only while the object is gone or changed, so do not take `latest()`
 * as proof that your own rows landed. A row belongs to the installation that recorded it: another plugin that declares the same use id
 * reads none of it, and it goes with the installation's data.
 */
export interface PluginJudgmentsClient {
  /** Whether this rule has what it needs to be asked now (`actions.model_required` when a model is missing), for an action's own availability. Needs `judgments:use`. */
  availability(rule: ActionReference): ActionAvailability;
  /** The judgments the caller may see, with how each fits this use. Needs `judgments:use`. */
  rules(useId: string): Promise<readonly PluginJudgmentRule[]>;
  /** What one rule is called and whether it can answer now, for showing a slot; also for one the caller may not list. Needs `judgments:use`. */
  describe(useId: string, rule: ActionReference): Promise<Pick<PluginJudgmentRule, "title" | "availability"> | null>;
  /** Refuses a rule that cannot serve this use for this caller now (`actions.judgment_incompatible`); ask before a slot is given it. Needs `judgments:use`. */
  check(useId: string, rule: ActionReference): Promise<void>;
  /**
   * Asks the rule about this content and waits for the answer. Only from a concurrent action; not from a query. With no model to ask it
   * throws `actions.model_required`. What the slot was may have changed meanwhile: read it again before using the answer (`sameSlotRule`).
   */
  judge(input: { readonly use_id: string; readonly rule: ActionReference; readonly content: string }): Promise<JudgmentUseResult & { readonly config_hash?: string }>;
  /** The newest judgment this installation recorded for each subject of one of its uses, in this project. Reads need `judgments:read`. */
  latest(useId: string): readonly JudgmentRecord[];
  /**
   * Records one judgment of one of this plugin's uses for a subject of this project. Needs `judgments:write`, and only from a concurrent
   * action that declares the permission, or a kept job.
   */
  record(input: PluginJudgmentInput): JudgmentRecord;
}
