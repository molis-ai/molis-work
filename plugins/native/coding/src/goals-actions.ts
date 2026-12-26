import { createActionDefinition, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionSchema, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";

// Goals' actions as Coding calls them (PG-111): by id and version, with the fields Coding reads. What a Goal is belongs to Goals;
// `tests/goals-contract-ownership.test.ts` holds each handle here to the action Goals registers, so a change there shows up as a red test.

/**
 * The handle Coding calls a Goals action by: its id and version, whether it reads or writes, and the one permission Coding's Manifest
 * declares for that (`goals:read`, `goals:write`). It is not Goals' contract: the Host resolves the registered action from the id and
 * version, and runs that action's own schema, audience and permission checks, so nothing here is checked in its place.
 */
const consumed = <O>() => <const S extends ActionSchema>(capability_id: string, operation: ActionShape, input_schema: S) =>
  createActionDefinition<InferActionInput<S>, O>(capability_id, operation, { title: capability_id, description: `Goals action ${capability_id}, called by Coding`,
    audiences: ["plugin"], subject_kinds: ["goal"], input_schema,
    permissions: [operation === "query" ? "goals:read" : "goals:write"] });

const text = { type: "string" } as const;
const goal = object({ goal_id: text });
export const GOALS_ACTIONS = {
  list: consumed<GoalDirectoryFacts>()("goals.list", "query", object({ limit: { type: "number" }, after_cursor: text }, ["limit"])),
  contract: consumed<{ goal: GoalFacts | null }>()("goals.contract.read", "query", goal),
  state: consumed<GoalStateFacts & { observed_event_cursor: number }>()("goals.state.read", "query", goal),
  progress: consumed<{ event_id: string; replayed: boolean }>()("goals.progress.record", "local_write", { type: "object" }),
  receipt: consumed<{ event_id: string; replayed: boolean } | null>()("goals.progress.receipt", "query", object({ goal_id: text, idempotency_key: text })),
};

/** One page of the project's Goals: the ids and titles Coding shows, and where the next page starts. */
export interface GoalDirectoryFacts {
  goals: { goal_id: string; title: string }[];
  next_cursor: string | null;
  observed_event_cursor: number;
}

/** The Goal facts Coding checks before it pins a Goal; the rest of the record travels with them unread. */
export interface GoalFacts {
  goal_id: string;
  project_id: string;
  title: string;
  trashed_at?: string | null;
  archived_at?: string | null;
  [field: string]: unknown;
}

/** The Goal's current state as Coding reads it: whose it is, how far its events have come, and the agreement version. */
export interface GoalStateFacts {
  goal_id: string;
  project_id: string;
  goal_event_cursor: number;
  agreement: { version: number; updated_at: string | null; updated_by_person: boolean; [field: string]: unknown };
  current_decisions?: readonly { recorded_at: string; [field: string]: unknown }[];
  [field: string]: unknown;
}

/** One of the Goal's requirements as the platform's requirement list words it (contract-design §10): what it asks, not whether it is met. */
export interface GoalRequirementTerms {
  id: string;
  version: number;
  statement: string;
  expected: string | null;
  requires_person: boolean;
}

/**
 * Read-only, scoped by the Host's project: the Goal, its state and its requirements as they were when Coding pinned them. The
 * requirements are the platform's (`acceptance.read@1` for the subject the state names); Goals' state only says where they came from.
 */
export interface GoalContextSnapshot {
  goal: GoalFacts;
  state: GoalStateFacts;
  requirements: GoalRequirementTerms[];
}
