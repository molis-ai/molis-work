import type { EffectClass } from "../platform/effect-class.js";
import type { ModelProviderCheckReason } from "../modules/model-providers.js";
import type { AgentStopCategory } from "./agent-host-runtime.js";
import type { OwnedTextRef } from "../platform/ui-text.js";
import type { ObservationOutcome } from "./observation.js";
import type {
  EvaluationJudgeOptions,
  EvaluationRunUsage,
  EvaluationSamplePurpose,
  EvaluationUnknownReason,
  EvaluationVerdict,
} from "./evaluation-types.js";

/** The sets the platform ships. A person's own questions belong to none. */
export const EVALUATION_SETS = ["board", "report", "tool", "proof"] as const;
export type EvaluationSetId = (typeof EVALUATION_SETS)[number];

/** Text the question hands the Assistant with the person's first words, as if the person had added it. */
export interface EvaluationMaterial {
  readonly title: string;
  readonly text: string;
}

/**
 * One answer a recorded capability gives. With `when`, only to a call whose input holds those values. Answers are used once each, in order;
 * `failure_class` alone is a call that failed, whose content nobody kept (S-18).
 */
export interface EvaluationRecordedAnswer {
  readonly when?: Readonly<Record<string, string | number | boolean>>;
  readonly output?: unknown;
  readonly failure_class?: string;
}

/**
 * A capability of the question's environment that is answered from what is written here, never carried out. It stands in the Assistant's
 * directory like any other. Past its answers a read gives its last one again, and a change is reported as done: nothing left the environment.
 */
export interface EvaluationRecordedCapability {
  readonly capability_id: string;
  readonly provider_id: string;
  readonly provider_title: string;
  readonly title: string;
  readonly description: string;
  readonly effect: EffectClass;
  readonly input_schema: Readonly<Record<string, unknown>>;
  readonly answers: readonly EvaluationRecordedAnswer[];
}

/** Something that was already so before the person spoke, done as them through a public action. */
export interface EvaluationTaskStep {
  readonly capability_id: string;
  readonly provider_id: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/**
 * What a question starts from and what the person says. A sample with a task can be done by the Assistant, in an environment of its own that is
 * thrown away after; one without a task is scored on records that exist already.
 */
export interface EvaluationTask {
  /** The person's words, one message after another in one conversation, each exactly as written. */
  readonly turns: readonly string[];
  readonly materials?: readonly EvaluationMaterial[];
  readonly capabilities?: readonly EvaluationRecordedCapability[];
  /** Built-in plugins, by UUID, the question's project has. */
  readonly plugins?: readonly string[];
  readonly setup?: readonly EvaluationTaskStep[];
}

/** Where a question came from. Absent: the platform's own. */
export type EvaluationOrigin =
  | { readonly kind: "written" }
  | { readonly kind: "work"; readonly work_id: string; readonly run_id: string; readonly at: string };

/** The question is written and has its points, and what it tests is not built yet: that batch gives it a task, under the next version. */
export interface EvaluationAwaits {
  readonly batch: string;
  readonly what: string;
}

/** One thing the Assistant did while it answered, from the records of the environment. */
export interface EvaluationStep {
  readonly action: string;
  readonly provider_id?: string;
  /** The capability's own name, where the question defines it; a page names a built-in action by its ID. */
  readonly title?: string;
  readonly change: boolean;
  readonly outcome: ObservationOutcome;
  readonly failure_class?: string;
  /** Not carried out: the question answered it from what it holds. */
  readonly recorded?: true;
  readonly input?: string;
  readonly result?: string;
}

/** One task on the conversation's board when the Assistant stopped. */
export interface EvaluationBoardTask {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly parent?: string;
  readonly after?: readonly string[];
}

/**
 * Why the Assistant stopped: it finished, it asked the person something, it ran out of the time a question has, or its work failed after the model
 * had answered (a failure of the model itself is no answer: the question is not counted).
 */
export const EVALUATION_ANSWER_ENDS = ["finished", "asked", "timed_out", "failed"] as const;
export type EvaluationAnswerEnd = (typeof EVALUATION_ANSWER_ENDS)[number];

/**
 * What a question's environment left behind, kept with the run because the environment and its records are gone. The evidence pointers of such a
 * run name records nobody can open any more; this is what they said.
 */
export interface EvaluationAnswer {
  readonly reply: string;
  readonly steps: readonly EvaluationStep[];
  readonly board: readonly EvaluationBoardTask[];
  readonly ended: EvaluationAnswerEnd;
  /** Why a round that ended `failed` stopped, as the Host classed it (`AgentRunView.stop_category`): out of turns, a guardrail, the runtime. */
  readonly stopped?: { readonly category: AgentStopCategory; readonly model_failure?: ModelProviderCheckReason };
}

/** Which questions a round does. `failed`: those a past round did not get right. */
export type EvaluationRoundScope =
  | { readonly kind: "all" }
  | { readonly kind: "set"; readonly set_id: EvaluationSetId }
  | { readonly kind: "own" }
  | { readonly kind: "failed"; readonly round_id: string }
  | { readonly kind: "samples"; readonly sample_ids: readonly string[] };

export interface EvaluationModelChoice {
  readonly provider_id: string;
  readonly model_id: string;
}

export interface EvaluationRoundStartInput {
  readonly scope: EvaluationRoundScope;
  /** Absent: the model the Assistant uses now. */
  readonly model?: EvaluationModelChoice;
  /** How often each question is done; it is right only when it was right every time. Once when absent. */
  readonly times?: number;
  readonly judge?: EvaluationJudgeOptions;
}

export const EVALUATION_ROUND_STATES = ["running", "stopped", "completed"] as const;
export type EvaluationRoundState = (typeof EVALUATION_ROUND_STATES)[number];

/** Why a round ended before its last question. `host_closed`: the app was closed while it ran. */
export const EVALUATION_ROUND_STOPS = ["person", "host_closed", "model_unavailable", "failed"] as const;
export type EvaluationRoundStop = (typeof EVALUATION_ROUND_STOPS)[number];

/** Questions right, wrong, and those nothing can be said about, which count as neither. */
export interface EvaluationTally {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly unknown: number;
}

export interface EvaluationRoundView {
  readonly round_id: string;
  readonly scope: EvaluationRoundScope;
  readonly state: EvaluationRoundState;
  readonly stopped_by?: EvaluationRoundStop;
  readonly model: EvaluationModelChoice & { readonly provider_name?: string };
  readonly times: number;
  readonly judge?: EvaluationJudgeOptions;
  readonly platform_version: string;
  readonly started_at: string;
  readonly ended_at: string | null;
  /** `total` counts every question of the round; the three verdicts add up to those done so far. */
  readonly tally: EvaluationTally;
  readonly usage: EvaluationRunUsage & { readonly timed_runs: number };
}

/** A question as one round has it. `verdict` is null until it is done. */
export interface EvaluationRoundQuestion {
  readonly sample_id: string;
  readonly sample_version: number;
  readonly set_id: EvaluationSetId | null;
  readonly purpose: EvaluationSamplePurpose;
  readonly title: string;
  /** A shipped question's title in the reader's language. */
  readonly title_text?: OwnedTextRef;
  readonly origin?: EvaluationOrigin;
  readonly verdict: EvaluationVerdict | null;
  readonly run_ids: readonly string[];
  readonly unknown_reasons: readonly EvaluationUnknownReason[];
}

export interface EvaluationRoundGetInput {
  readonly round_id: string;
  /** Also compare it with this one, question by question. */
  readonly against?: string;
}

/** What keeps two rounds' numbers from being set side by side without saying so. */
export const EVALUATION_ROUND_DIFFERENCES = ["model", "times", "judge", "questions"] as const;
export type EvaluationRoundDifference = (typeof EVALUATION_ROUND_DIFFERENCES)[number];

export interface EvaluationRoundComparison {
  readonly round: EvaluationRoundView;
  readonly differences: readonly EvaluationRoundDifference[];
  /** Over the questions both rounds did at the same version. */
  readonly compared: { readonly before: EvaluationTally; readonly after: EvaluationTally };
  readonly changed: readonly { readonly sample_id: string; readonly before: EvaluationVerdict; readonly after: EvaluationVerdict; readonly before_run_id: string }[];
}

export interface EvaluationRoundDetail {
  readonly round: EvaluationRoundView;
  readonly questions: readonly EvaluationRoundQuestion[];
  readonly sets: readonly { readonly set_id: EvaluationSetId; readonly tally: EvaluationTally; readonly compared?: EvaluationRoundComparison["compared"] }[];
  readonly against?: EvaluationRoundComparison;
}

export interface EvaluationRoundListInput {
  readonly cursor?: string | null;
  readonly page_size?: number;
}

export interface EvaluationRoundRefInput { readonly round_id: string }

/** What a question can be made of, read back from one finished piece of work (`evaluation.samples.draft`). */
export interface EvaluationSampleDraftInput {
  readonly project_id: string;
  readonly run_id: string;
}

/** What was there then and cannot be put into the question, with why. */
export interface EvaluationDraftGap {
  readonly what: "material" | "result" | "capability";
  readonly name: string;
  readonly reason: EvaluationUnknownReason;
}

/** The records name a material by its ID; the page that has the conversation knows what the person called it. */
export interface EvaluationDraftMaterial extends EvaluationMaterial { readonly material_id: string }

export interface EvaluationSampleDraft {
  readonly materials: readonly EvaluationDraftMaterial[];
  readonly capabilities: readonly EvaluationRecordedCapability[];
  readonly missing: readonly EvaluationDraftGap[];
}
