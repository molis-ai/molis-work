import { ACTION_ERROR_TEXT_KEYS, ActionError, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PlanningGraphIssue } from "../contract/goals.js";
import { acknowledgementErrors } from "./event-acknowledgement-error-codes.js";
import { commandErrors } from "./command-error-codes.js";
import { eventErrors } from "./event-error-codes.js";
import { stateErrors } from "./state-error-codes.js";

export const goalErrors = { ...commandErrors, ...eventErrors, ...stateErrors, ...acknowledgementErrors };
export type GoalErrorCode = keyof typeof goalErrors;

/** Graph issues are also returned as data. A refusal names its own words without copying the graph's description. */
export const planningErrors = {
  "goals.planning.goal_missing": { message: "Relation refers to a missing goal", key: "goals.error.not-found" },
  "goals.planning.goal_trashed": { message: "Relation refers to a trashed goal", key: "goals.error.goal.trashed" },
  "goals.planning.relation_self_reference": { message: "A goal cannot link to itself", key: "goals.error.relation.self-reference" },
  "goals.planning.relation_duplicate": { message: "Duplicate active goal relation", key: "goals.error.relation.already-exists" },
  "goals.planning.part_of_cycle": { message: "Goal hierarchy contains a cycle", key: "goals.error.hierarchy-cycle" },
  "goals.planning.dependency_cycle": { message: "Goal dependencies contain a cycle", key: "goals.error.dependency-cycle" },
  "goals.planning.execution_cycle": { message: "Goal hierarchy and dependencies form an execution cycle", key: "goals.error.execution-cycle" },
} as const satisfies Record<PlanningGraphIssue["code"], { message: string; key: string }>;

/** The public relation hook can also return a platform refusal with its own classification. */
export function relationGraphError(issue: { code: string; message: string }): ActionError {
  const failure = Object.hasOwn(planningErrors, issue.code) ? planningErrors[issue.code as PlanningGraphIssue["code"]] : undefined;
  return new ActionError(issue.code, failure?.message ?? issue.message, {
    text_key: failure?.key ?? ACTION_ERROR_TEXT_KEYS[platformErrorKind(issue.code) ?? "invalid"],
  });
}
