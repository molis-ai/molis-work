import type { ActionDefinition } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-input.js";
import { objectSchema } from "../platform/object-schema.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES } from "../platform/refresh.js";
import {
  EVALUATION_SETS,
  type EvaluationRoundDetail,
  type EvaluationRoundGetInput,
  type EvaluationRoundListInput,
  type EvaluationRoundRefInput,
  type EvaluationRoundStartInput,
  type EvaluationRoundView,
  type EvaluationSampleDraft,
  type EvaluationSampleDraftInput,
} from "./evaluation-tasks.js";
import type { EvaluationUnreadable } from "./evaluation-types.js";

const token = { type: "string", minLength: 1 } as const;
const count = { type: "integer", minimum: 1 } as const;

export const EVALUATION_MODEL_CHOICE_SCHEMA = objectSchema({ provider_id: token, model_id: token });
export const EVALUATION_JUDGE_OPTIONS_SCHEMA = objectSchema({ trials: count, swap_order: { type: "boolean" }, model: EVALUATION_MODEL_CHOICE_SCHEMA }, []);

const SCOPE_SCHEMA = { oneOf: [
  objectSchema({ kind: { const: "all" } }),
  objectSchema({ kind: { const: "set" }, set_id: { enum: EVALUATION_SETS } }),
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
