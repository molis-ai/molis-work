import { objectSchema } from "../platform/shared-helpers.js";
import type { EffectClass } from "../platform/permissions.js";
import type { ModelProviderCheckReason } from "./models.js";
import type { AgentStopCategory } from "./agent-host-runtime.js";
import type { OwnedTextRef } from "../platform/ui-surface-types.js";
import type { ObservationFailureClass, ObservationOutcome } from "./observation.js";
import type { EvaluationJudgeOptions, EvaluationRunUsage, EvaluationSamplePurpose, EvaluationUnknownReason, EvaluationVerdict, EvaluationUnreadable } from "./evaluation-types.js";
import type { ActionDefinition } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES } from "../platform/refresh.js";

// ── evaluation-tasks.ts ──

/** The sets the platform ships. A person's own questions belong to none. */
export const EVALUATION_SETS = ["board", "report", "tool", "proof", "documents", "time", "sources", "surfaces", "memory", "matters", "patterns", "mainline", "scenes", "corrections", "longmemeval", "studio"] as const;
export type EvaluationSetId = (typeof EVALUATION_SETS)[number];
/** Sets a round of everything leaves out, because one question of theirs takes as long as a whole set of the others: they are done when they are asked for. */
export const EVALUATION_SETS_APART: ReadonlySet<EvaluationSetId> = new Set(["studio"]);

/** Text the question hands the Assistant with the person's first words, as if the person had added it. */
export interface EvaluationMaterial {
  readonly title: string;
  readonly text: string;
}

/**
 * One answer a recorded capability gives. With `when`, only to a call whose input holds those values. Answers are used once each, in order;
 * `failure_class` alone is a call that failed, whose content nobody kept (S-18): the sort the work record gives a failed call, and the sort the
 * Assistant meets again.
 */
export interface EvaluationRecordedAnswer {
  readonly when?: Readonly<Record<string, string | number | boolean>>;
  readonly output?: unknown;
  readonly failure_class?: ObservationFailureClass;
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
export type EvaluationTaskStep = (
  | { readonly capability_id: string; readonly provider_id: string }
  /** Through a creation entry, as `EvaluationTask.creates` names it. */
  | { readonly creates: string }
) & { readonly input: Readonly<Record<string, unknown>> };

/** One message of an earlier conversation, exactly as written. `incognito`: said with the conversation made so; it is turned off again for the next one without it. */
export interface EvaluationEarlierTurn {
  readonly text: string;
  readonly incognito?: true;
}

/** A table the person hands over with their words, as a file of rows; the first row names the columns. */
export interface EvaluationMakeTable {
  readonly file_name: string;
  readonly rows: readonly (readonly (string | number)[])[];
}

/**
 * A plugin the person has made for them before they use it: one message to the Studio, as from its first page, and no other. The person takes the
 * Studio's own pick wherever it asks them to choose. What comes of it is installed in their own space, and `EvaluationTask.turns` are said there.
 */
export interface EvaluationMakeTask {
  readonly words: string;
  readonly tables?: readonly EvaluationMakeTable[];
  /** The language the person's workbench is in. */
  readonly locale: string;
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
  /**
   * Built-in plugins by what they make: the creation entry (`ActionIntake.intake_id`) one of them declares, as any plugin may. The platform's own
   * questions name none by its UUID.
   */
  readonly creates?: readonly string[];
  readonly setup?: readonly EvaluationTaskStep[];
  /**
   * Conversations the person had with the Assistant in this project before, oldest first. The same Assistant really has them, after `setup`, and
   * what the platform keeps of them is in place when the question is asked, in a conversation of its own.
   */
  readonly before?: readonly { readonly turns: readonly EvaluationEarlierTurn[] }[];
  /** The whole question is in the person's own space then, not in a project. */
  readonly make?: EvaluationMakeTask;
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
  /** Done by the plugin the question had made. */
  readonly made?: true;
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
 * How the making of a plugin ended. `made`: QA saw everything asked of it hold. `to_try`: what is left can only be tried by the person.
 * `unfinished`: the team stopped with something unchecked, wrong or still to be changed. `asked`: it needs an answer only the person has.
 * `timed_out`: it was still at work when the question's time was up.
 */
export const EVALUATION_MAKE_ENDS = ["made", "to_try", "unfinished", "asked", "timed_out"] as const;
export type EvaluationMakeEnd = (typeof EVALUATION_MAKE_ENDS)[number];

/** The plugin a question had made (`EvaluationTask.make`), by the Studio's own records and never by what anybody said of it. */
export interface EvaluationMade {
  readonly plugin_id: string;
  readonly name: string;
  readonly ended: EvaluationMakeEnd;
  /** It is in the person's space and runs. Absent: `problem` says why not. */
  readonly installed: boolean;
  readonly problem?: string;
  /** What the person will look for, with what QA last recorded on the last build; `null` is what nobody checked on it. */
  readonly requirements: readonly { readonly statement: string; readonly expected: string; readonly result: "passed" | "failed" | "unverifiable" | null; readonly evidence?: string }[];
  /** What the person was asked on the way, and what they answered. */
  readonly answered: readonly { readonly asked: string; readonly answer: string }[];
  /** Each build QA checked, in the order it did, by its last word on each requirement. More than one: it was sent back in between, which the person never sees and counts for nothing. */
  readonly checks: readonly { readonly passed: number; readonly failed: number; readonly unverifiable: number }[];
  /** Where it is not done: the creation assistant's own last words, and why its last round ended if not by itself. What the person would find in the Studio. */
  readonly last_said?: string;
  /** How the conversation stood when it was taken for over and the work was not done: what it waited for then, so that one taken for over too soon can be told. */
  readonly stood?: { readonly phase?: string; readonly recovery?: true; readonly resting?: true; readonly stopped?: true; readonly waits: readonly { readonly state: string; readonly goes_on?: string; readonly reason?: string }[] };
  readonly stopped?: { readonly category: AgentStopCategory; readonly model_failure?: ModelProviderCheckReason };
  readonly took_ms: number;
  /** What making it cost. The run's own `usage` is what using it cost. */
  readonly usage: EvaluationRunUsage;
}

/**
 * What a question's environment left behind, kept with the run because the environment and its records are gone. The evidence pointers of such a
 * run name records nobody can open any more; this is what they said.
 */
export interface EvaluationAnswer {
  readonly reply: string;
  readonly steps: readonly EvaluationStep[];
  readonly board: readonly EvaluationBoardTask[];
  /**
   * The person's memories whose words the model was handed while it answered, in the order they came: chosen before the round, still there from
   * an earlier one, or opened by the Assistant. How each got there is not told, so that rounds done with different ways of recalling compare.
   * Empty: none was. Absent: the environment did not say. `text` is as it stood before the question, absent for one noted since.
   */
  readonly memories?: readonly { readonly memory_id: string; readonly text?: string }[];
  /** What the platform kept of the earlier conversations (`EvaluationTask.before`), as it stood when the question was asked. Absent: there were none. */
  readonly kept?: readonly { readonly memory_id: string; readonly kind: string; readonly text: string; /** The last day it holds, on this computer's clock. */ readonly until?: string; /** Summed up at night, from memories that say this. */ readonly summed_up?: readonly string[] }[];
  /** Each message of the earlier conversations, in order: how the Assistant ended on it, and whether it was learned from. One left open on a card ends the question without a score. */
  readonly earlier?: readonly { readonly ended: EvaluationAnswerEnd; readonly learned: boolean }[];
  /** Looking for memories for a round failed, so that none given does not mean none was found to help. */
  readonly recall_failed?: true;
  /** Whether the conversation stays among the person's work, to go on with (`WorkEvent.left_open`). Absent: the question does not look at it, or the model did not say. */
  readonly left_open?: boolean;
  /** The names of the work items the conversation is in once it is answered. Absent: the question does not look at it, or it could not be read. */
  readonly in_items?: readonly string[];
  /**
   * From the person's first message until the Assistant stopped, as they would have waited. The work's records (`usage.elapsed_ms`) begin only
   * with the round, after what was done to prepare it. Absent: the environment did not say.
   */
  readonly took_ms?: number;
  /** The action behind each creation entry the question names (`EvaluationTask.creates`), which its rules look for. */
  readonly creators?: Readonly<Record<string, { readonly capability_id: string; readonly provider_id: string }>>;
  /** Present for a question that has a plugin made first. When that came to nothing the question ends there, and `reply` is empty. */
  readonly made?: EvaluationMade;
  readonly ended: EvaluationAnswerEnd;
  /** Why a round that ended `failed` stopped, as the Host classed it (`AgentRunView.stop_category`): out of turns, a guardrail, the runtime. */
  readonly stopped?: { readonly category: AgentStopCategory; readonly model_failure?: ModelProviderCheckReason };
}

/** Which questions a round does. `failed`: those a past round did not get right. */
export type EvaluationRoundScope =
  | { readonly kind: "all" }
  /** `sample_ids`: only these of the set. */
  | { readonly kind: "set"; readonly set_id: EvaluationSetId; readonly sample_ids?: readonly string[] }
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
  /** While it runs: when the question under way was begun. */
  readonly question_since?: string;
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
  /** What each expectation of a shipped question looks at, in the reader's language, by expectation ID. */
  readonly expectation_texts?: Readonly<Record<string, OwnedTextRef>>;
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
export const EVALUATION_ROUND_DIFFERENCES = ["model", "times", "judge", "rules", "questions"] as const;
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

// ── evaluation-round-actions.ts ──

const token = { type: "string", minLength: 1 } as const;
const count = { type: "integer", minimum: 1 } as const;

export const EVALUATION_MODEL_CHOICE_SCHEMA = objectSchema({ provider_id: token, model_id: token });
export const EVALUATION_JUDGE_OPTIONS_SCHEMA = objectSchema({ trials: count, swap_order: { type: "boolean" }, model: EVALUATION_MODEL_CHOICE_SCHEMA }, []);

const SCOPE_SCHEMA = { oneOf: [
  objectSchema({ kind: { const: "all" } }),
  objectSchema({ kind: { const: "set" }, set_id: { enum: EVALUATION_SETS }, sample_ids: { type: "array", minItems: 1, items: token } }, ["kind", "set_id"]),
  objectSchema({ kind: { const: "own" } }),
  objectSchema({ kind: { const: "failed" }, round_id: token }),
  objectSchema({ kind: { const: "samples" }, sample_ids: { type: "array", minItems: 1, items: token } }),
] } as const;

export interface EvaluationRoundListOutput extends EvaluationUnreadable {
  readonly rounds: readonly EvaluationRoundView[];
  readonly next_cursor: string | null;
}

/** Doing prepared questions over again, a round at a time, and making a question of work that was done. */
export const evaluationRoundActions = {
  roundsStart: {
    capability_id: "evaluation.rounds.start",
    operation: "command",
    action: {
      title: "Start a round of questions",
      description: "Have the Assistant do prepared questions one after another, each in a temporary environment that holds nothing of the person's, and score the answers. Returns at once; read progress with evaluation.rounds.get. Uses the person's own model.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationRoundStartInput>()(objectSchema({
        scope: SCOPE_SCHEMA,
        model: EVALUATION_MODEL_CHOICE_SCHEMA,
        times: count,
        judge: EVALUATION_JUDGE_OPTIONS_SCHEMA,
      }, ["scope"])),
      output_schema: { type: "object" },
    },
  } as ActionDefinition<EvaluationRoundStartInput, EvaluationRoundView>,

  roundsStop: {
    capability_id: "evaluation.rounds.stop",
    operation: "command",
    action: {
      title: "Stop a round of questions",
      description: "Stop after the question under way is dropped. Questions already done keep their results.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationRoundRefInput>()(objectSchema({ round_id: token })),
      output_schema: { type: "object" },
    },
  } as ActionDefinition<EvaluationRoundRefInput, EvaluationRoundView>,

  roundsResume: {
    capability_id: "evaluation.rounds.resume",
    operation: "command",
    action: {
      title: "Carry on with a stopped round",
      description: "Do the questions a stopped round had left, under the conditions it was started with.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationRoundRefInput>()(objectSchema({ round_id: token })),
      output_schema: { type: "object" },
    },
  } as ActionDefinition<EvaluationRoundRefInput, EvaluationRoundView>,

  roundsGet: {
    capability_id: "evaluation.rounds.get",
    operation: "query",
    action: {
      title: "Read a round of questions",
      description: "Read a round's progress, how each question went and the count for each set. With another round to compare, also list the questions whose result changed and what differs in how the two were run.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationRoundGetInput>()(objectSchema({ round_id: token, against: token }, ["round_id"])),
      output_schema: { type: "object" },
    },
  } as ActionDefinition<EvaluationRoundGetInput, EvaluationRoundDetail>,

  roundsList: {
    capability_id: "evaluation.rounds.list",
    operation: "query",
    action: {
      title: "List rounds of questions",
      description: "List past rounds, newest first, with their counts, model and cost.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationRoundListInput>()(objectSchema({ ...PAGE_REQUEST_PROPERTIES }, [])),
      output_schema: objectSchema({ rounds: { type: "array" }, next_cursor: NEXT_CURSOR_SCHEMA, unreadable_rows: count }, ["rounds", "next_cursor"]),
    },
  } as ActionDefinition<EvaluationRoundListInput, EvaluationRoundListOutput>,

  samplesDraft: {
    capability_id: "evaluation.samples.draft",
    operation: "query",
    action: {
      title: "Draft a question from finished work",
      description: "Read back from the work records what one Assistant round was given and what its tools returned, as the parts of a question. Says what is no longer kept. Saves nothing.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationSampleDraftInput>()(objectSchema({ project_id: token, run_id: token })),
      output_schema: objectSchema({ materials: { type: "array" }, capabilities: { type: "array" }, missing: { type: "array" } }),
    },
  } as ActionDefinition<EvaluationSampleDraftInput, EvaluationSampleDraft>,
};
